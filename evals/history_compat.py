"""Exercise the same historical reviews through JSON restore and existing IndexedDB."""
from copy import deepcopy
import json
from pathlib import Path

from playwright.sync_api import expect
from workbench import backups, custom, done, settings

HERE = Path(__file__).resolve().parent
SOURCE = json.loads((HERE / "cases/core/CORE-04/input/historical-source.json").read_text())


mock_stages = json.loads((HERE.parent / "fixtures/mock-outputs.json").read_text())["stages"]
mock_quick_output = {**mock_stages["judge"], **mock_stages["curator"]}


def historical_source(browser, url, *, seed):
    completed = json.loads((HERE.parent / "fixtures/preview-quick.mock.json").read_text())
    completed.update(provider=SOURCE["provider"], models={"quick": SOURCE["model"]})
    completed["attempts"][0].update(model=SOURCE["model"], actualModel=SOURCE["model"])
    partial = dict(completed, id=SOURCE["partialId"], status="incomplete", attempts=[
        {"stage":"quick", "status":"failed", "model":SOURCE["model"], "error":"合成中断", "elapsedMs":5}])
    backup = dict(format="thesislab-experiments", version=3, runs=[completed,partial],
                  items=[], assumptions=[], overrides=[])
    page = browser.new_page()
    calls = []
    local = "http://localhost:11434/v1/chat/completions"

    def route_request(route):
        req = route.request
        if req.resource_type in ("fetch", "xhr"):
            calls.append(req.url)
            if req.url == local:
                assert "authorization" not in req.headers
                assert json.loads(req.post_data_json["messages"][1]["content"])["report"] == partial["report"]
                return route.fulfill(json={"choices":[{"message":{"content":json.dumps(mock_quick_output)}}]})
            return route.abort()
        if req.url.startswith(url):
            return route.continue_()
        return route.abort()

    page.route("**/*", route_request)
    page.route(url+"seed-profile", lambda route: route.fulfill(content_type="text/html", body="seed"))
    page.goto(url+"seed-profile")
    page.evaluate("source => localStorage.setItem('thesislab.provider', source)", SOURCE["provider"])
    if seed:
        page.evaluate("""data => new Promise((resolve,reject) => {
          const req = indexedDB.open('thesislab-research-experiments',3);
          req.onupgradeneeded = () => {
            for (const name of ['runs','items','assumptions','overrides']) {
              const store = req.result.createObjectStore(name,{keyPath:'id'});
              for (const row of data[name]) store.add(row);
            }
          };
          req.onsuccess = () => { req.result.close(); resolve(); };
          req.onerror = () => reject(req.error);
        })""", backup)
    page.goto(url)
    settings(page)
    expect(page.locator("#provider")).to_have_value("deepseek")
    expect(page.locator("#provider option")).to_have_count(2)
    assert page.evaluate("localStorage.getItem('thesislab.provider')") is None
    done(page)

    def upload(data, message):
        backups(page)
        page.locator("#importFile").set_input_files({"name":"synthetic.json","mimeType":"application/json",
                                                     "buffer":json.dumps(data).encode()})
        expect(page.locator("#settingsStatus")).to_contain_text(message)
        done(page)

    if not seed:
        upload(backup, "已核对并合并 2 条审核")
    damaged = deepcopy(backup)
    damaged["runs"][0]["attempts"][0]["checked"]["overall"] = 99
    upload(damaged, "备份无效")
    page.reload()

    def read_run(record):
        page.locator("#openHistory").click()
        page.locator(f'.hcard[data-id="{record["id"]}"]').click()
        expect(page.get_by_text("此记录的模型来源只供查阅。")).to_be_visible()

    read_run(completed)
    with page.expect_download() as dl:
        page.get_by_role("button",name="导出",exact=True).click()
    exported = json.loads(dl.value.path().read_text())
    assert exported["id"] == completed["id"] and exported["provider"] == completed["provider"]
    assert exported["report"] == completed["report"] and exported["models"] == completed["models"]
    assert exported["attempts"][0]["rawOutput"] == completed["attempts"][0]["output"]
    page.locator('[data-citation-path="brief.quote"]').first.click()
    expect(page.locator("mark.source-mark")).to_have_text(completed["attempts"][0]["output"]["brief"]["quote"])
    page.keyboard.press("Escape")

    read_run(partial)
    expect(page.get_by_role("button",name="重新运行快速审核")).to_have_count(0)
    # Exercise the separate history drawer handler even if a stale UI fired it.
    page.locator("#resume").dispatch_event("click")
    expect(page.locator("#status")).to_contain_text("原文新建审核")
    page.get_by_role("button",name="用此原文新建审核").click()
    expect(page.locator("#report")).to_have_value(partial["report"])
    custom(page, model="synthetic", base="http://localhost:11434/v1")
    assert calls == [], calls
    page.locator("#start").click()
    expect(page.locator("#report-tab-0")).to_be_visible()
    assert calls == [local], calls
    backups(page)
    with page.expect_download() as dl:
        page.locator("#backup").click()
    rows = json.loads(dl.value.path().read_text())["runs"]
    assert completed in rows and partial in rows and len(rows) == 3
    fresh, = [r for r in rows if r["id"] not in (completed["id"], partial["id"])]
    assert fresh["provider"] == local and fresh["status"] == "complete" and fresh["report"] == partial["report"]
    page.close()
