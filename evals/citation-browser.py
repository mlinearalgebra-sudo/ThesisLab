"""Browser path for quote cards, source drawers, IDB snapshots and actual backup controls."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import sys

from playwright.sync_api import expect, sync_playwright
from history_compat import historical_source
from workbench import URL, backups, chrome, custom, done, recent, settings

here=Path(__file__).resolve().parent
case_id=sys.argv[1]
case=next((here/"cases").glob("*/"+case_id))
scenario=json.loads((case/"input/scenario.json").read_text())
expected=json.loads((case/"expected.json").read_text())
fixture=json.loads((here.parent/"fixtures/preview-quick.mock.json").read_text())
mock_stages=json.loads((here.parent/"fixtures/mock-outputs.json").read_text())["stages"]
warning="⚠ 未精确匹配原文 · 请人工核对"


def result(core,candidates=()):
    raw=json.loads(json.dumps({**mock_stages["judge"],**mock_stages["curator"]}))
    raw["brief"]["quote"]=core
    raw["brief"].update(takeaway=None,doubt=None,watch=None,checks=[])
    raw["author_theses"]=[]
    raw["findings"]=[]
    raw["logic"]=[dict(raw["logic"][0],role="conclusion",quote=core,findingIds=[])]
    raw["logic"][0]["from"]=[]
    for d in raw["dimensions"]:
        d.update(quotes=[core],findingIds=[])
    raw["candidates"]=[{"type":"research_method","claim":"合成观察","quote":q,"conditions":cs,"inferences":[]} for q,cs in candidates]
    return raw


def restore(page,backup):
    backups(page)
    page.locator("#importFile").set_input_files({"name":"synthetic.json","mimeType":"application/json",
        "buffer":json.dumps(backup,ensure_ascii=False).encode()})
    expect(page.locator("#status")).to_contain_text("已核对并合并")
    done(page)


def export(page):
    backups(page)
    with page.expect_download() as download:
        page.locator("#backup").click()
    path=Path(temp)/"workbench.json"
    download.value.save_as(path)
    data=json.loads(path.read_text())
    done(page)
    return data


def historical_retry(browser):
    page=browser.new_page()
    page.goto(URL)
    legacy=json.loads((case/"input/precheck-v1.json").read_text())
    endpoint="http://localhost:11434/v1/chat/completions"
    # Add a genuine condition to the old candidate. The retried candidate at the same
    # index will cite a different condition, so looking up its current DOM card is wrong.
    legacy=page.evaluate("""async data=>{
        const {precheck}=await import('./validate.mjs'), {checkedCandidate}=await import('./knowledge.mjs'), {promptVersion}=await import('./prompts.mjs');
        const run=data.runs[0], a=run.attempts[0], raw=structuredClone(a.output);
        run.promptVersion=promptVersion;
        raw.brief={tldr:'合成速读。',quote:raw.brief.quote,bottom_line:raw.brief.bottom_line,takeaway:null,doubt:null,watch:null,checks:[]};
        run.report+='另有独立预算450万元。';
        raw.candidates[0].conditions=['450万元'];
        Object.assign(a,precheck('quick',raw,run.report,run.promptVersion,[],1));
        Object.assign(data.items[0],checkedCandidate(run,0,a));
        return data;
    }""",legacy)
    legacy["runs"][0]["provider"]=endpoint
    restore(page,legacy)
    page.locator("#libraryView").click()
    kept=page.locator(".library-card")
    kept.get_by_role("button",name="开始跟踪").click()
    page.get_by_label("观察什么").fill("保留原收藏的跟踪")
    page.get_by_role("button",name="保存跟踪").click()
    expect(kept).to_contain_text("观察中")
    before=export(page)["items"][0]
    page.reload()
    custom(page,model="fixture",base="http://localhost:11434/v1")
    recent(page)
    fixed=result("1,200万元",[("1,200万元",["1,200万元"])])
    calls=[]
    def reply(route):
        calls.append(route.request.url)
        route.fulfill(json={"choices":[{"message":{"content":json.dumps(fixed,ensure_ascii=False)}}]})
    page.route(endpoint,reply)
    page.get_by_role("button",name="重新运行快速审核").click()
    page.locator("#report-tab-2").click()
    current=page.locator(".kcard").first
    current.get_by_role("button",name="收藏",exact=True).click()
    expect(current.get_by_role("button",name="已收藏 · 查看")).to_be_visible()
    saved=export(page)
    assert len(calls)==1 and saved["runs"][0]["status"]=="complete"
    assert len(saved["items"])==2 and before in saved["items"]
    assert {i["sourceAttempt"] for i in saved["items"]}=={0,1}
    target=browser.new_page()
    target.goto(URL)
    restore(target,saved)
    target.reload()
    target.locator("#libraryView").click()
    old=target.locator(".library-card").filter(has_text="报告净利润")
    old.get_by_text("查看来源与条件").click()
    expect(old).to_contain_text(warning)
    expect(old).to_contain_text("保留原收藏的跟踪")
    old.get_by_role("button",name="定位条件 1").click()
    expect(target.locator("mark.source-mark")).to_have_text("450万元")
    target.keyboard.press("Escape")
    target.locator("#libraryView").click()
    if not old.get_by_role("button",name="回到审核原文").is_visible():
        old.get_by_text("查看来源与条件").click()
    old.get_by_role("button",name="回到审核原文").click()
    expect(target.locator("mark.source-mark")).to_have_count(0)
    expect(target.locator("#status")).to_contain_text("收藏引文未精确匹配原文")
    target.locator('[data-citation-path="candidates[0].quote"]').click()
    expect(target.locator("mark.source-mark")).to_have_text("1,200万元")
    target.keyboard.press("Escape")
    assert export(target)==saved
    target.close()
    page.close()

    # The original c29f5a3 browser export had no explicit source-attempt binding.
    recovered=browser.new_page()
    recovered.goto(URL)
    restore(recovered,json.loads((case/"input/browser-retry-v2.json").read_text()))
    actual=export(recovered)
    assert actual["runs"][0]["status"]=="complete"
    assert actual["items"][0]["sourceAttempt"]==0 and actual["items"][0]["quoteStart"] is None
    assert actual["items"][0]["evidence"][0]["quote"]=="200万元"
    # Restoring split run/item transfers and then the original combined v3 backup
    # must resolve to the same immutable item. A real observation conflict rolls back
    # a new run in that same import.
    recovered.reload()
    damaged=json.loads((case/"input/browser-retry-v2.json").read_text())
    only_items={**damaged,"runs":[]}
    restore(recovered,only_items)
    assert export(recovered)==actual
    conflict=json.loads(json.dumps(actual))
    conflict["items"][0]["archived"]=True
    added=json.loads(json.dumps(actual["runs"][0]))
    added["id"]="00000000-0000-4000-8000-000000000303"
    conflict["runs"].append(added)
    backups(recovered)
    recovered.locator("#importFile").set_input_files({"name":"synthetic-conflict.json","mimeType":"application/json",
        "buffer":json.dumps(conflict,ensure_ascii=False).encode()})
    expect(recovered.locator("#settingsStatus")).to_contain_text("整批恢复已取消")
    done(recovered)
    assert export(recovered)==actual
    recovered.close()


with sync_playwright() as p, TemporaryDirectory() as temp:
    browser=chrome(p)
    page=browser.new_page()
    page.goto(URL)
    requests=[]
    if case_id=="CORE-04":
        historical_source(browser, URL, seed=False)
        print("PASS historical reuse on static site")
        legacy=json.loads((here.parent/"evals/cases/core/CORE-04/input/candidate-1/quick-cli.json").read_text())
        for version in scenario["versions"]:
            fresh=browser.new_page()
            fresh.goto(URL)
            backup={"format":"thesislab-experiments","version":version,"runs":[legacy]}
            if version>=2:
                c=legacy["attempts"][-1]["output"]["candidates"][0]
                prefix=legacy["report"].split(c["quote"])[0]
                backup["items"]=[{"id":legacy["id"]+":0","runId":legacy["id"],"index":0,
                    "savedAt":legacy["createdAt"],"runDate":legacy["createdAt"],"title":"历史合成收藏",
                    "candidate":c,"quoteStart":len(prefix.encode("utf-16-le"))//2,"page":None,
                    "sourceReportId":"","readSummary":"","sample":True,"archived":False,"reviews":[]}]
            if version>=3:
                backup.update(assumptions=[],overrides=[])
            restore(fresh,backup)
            recent(fresh)
            expect(fresh.get_by_role("tab")).to_have_count(3)
            after=export(fresh)
            assert after["version"]==3 and len(after["runs"])==expected["restored"]
            if version>=2:
                assert after["items"][0]["evidence"][0]["source"]==c["quote"]
                assert after["items"][0]["quoteStart"]==backup["items"][0]["quoteStart"]
            target=browser.new_page()
            target.goto(URL)
            restore(target,after)
            assert export(target)==after
            target.close()
            fresh.close()
    elif case_id=="CIT-05":
        amount=scenario["amounts"][0]
        bad=amount["reject"][0]
        raw=result(bad)
        def respond(route):
            requests.append(route.request.url)
            route.fulfill(json={"choices":[{"message":{"content":json.dumps(raw,ensure_ascii=False)}}]})
        page.route("http://localhost:11434/v1/chat/completions",respond)
        custom(page,model="fixture",base="http://localhost:11434/v1")
        page.locator("#enterText").click()
        page.locator("#report").fill(amount["source"])
        page.locator("#start").click()
        retry=page.get_by_role("button",name="重新运行快速审核")
        expect(retry).to_be_visible()
        expect(page.locator("body")).to_contain_text("核心结论")
        expect(page.locator("#report-tab-0, mark.source-mark")).to_have_count(0)
        failed=export(page)["runs"][0]
        assert failed["status"]=="incomplete" and failed["attempts"][0]["diagnostics"]["locations"]==[]
        raw=result(amount["whole"])
        retry.click()
        core=page.locator('[data-citation-path="brief.quote"]')
        core.click()
        expect(page.locator("mark.source-mark")).to_have_text(amount["whole"])
        expect(page.locator(".citation-summary")).to_contain_text("1/1")
        assert len(requests)==2

        legacy=json.loads((case/"input/precheck-v1.json").read_text())
        # Exercise an existing v3 IndexedDB and an actual v3 JSON backup in separate profiles.
        for existing in (True,False):
            fresh=browser.new_page()
            if existing:
                fresh.route("**/seed-db",lambda route:route.fulfill(content_type="text/html",body="<title>Seed</title>"))
                fresh.goto(URL+"seed-db")
                fresh.evaluate("""data=>new Promise((resolve,reject)=>{
                    const open=indexedDB.open('thesislab-research-experiments',3);
                    open.onupgradeneeded=()=>{
                        for(const name of ['runs','items','assumptions','overrides']){
                            const store=open.result.createObjectStore(name,{keyPath:'id'});
                            for(const row of data[name])store.add(row);
                        }
                    };
                    open.onsuccess=()=>{open.result.close();resolve()};
                    open.onerror=()=>reject(open.error);
                })""",legacy)
            fresh.goto(URL)
            if not existing:
                restore(fresh,legacy)
            saved=export(fresh)
            assert saved["runs"][0]["status"]=="incomplete" and saved["items"][0]["quoteStart"] is None
            assert saved["items"][0]["evidence"][0]["quote"]==bad
            fresh.locator("#libraryView").click()
            kept=fresh.locator(".library-card")
            kept.get_by_text("查看来源与条件").click()
            expect(kept).to_contain_text(warning)
            expect(kept).not_to_contain_text("正文位置")
            fresh.close()
        historical_retry(browser)
    elif case_id=="CORE-01":
        base="https://model.example/v1"
        endpoint=base+"/chat/completions"
        settings(page)
        page.locator("#provider").select_option(expected["provider"])
        page.locator("#base").fill(base)
        page.locator("#key").fill("synthetic-session-sentinel")
        page.locator("#model").fill("ep-synthetic")
        done(page)
        page.locator("#enterText").click()
        page.locator("#report").fill(fixture["report"])
        def mock(route):
            requests.append(route.request.post_data_json["model"])
            assert route.request.headers["authorization"]=="Bearer synthetic-session-sentinel"
            route.fulfill(json={"choices":[{"message":{"content":json.dumps({**mock_stages["judge"],**mock_stages["curator"]})}}]})
        page.route(endpoint,mock)
        page.locator("#start").click()
        expect(page.locator("#report-tab-0")).to_be_visible()
        assert requests==["ep-synthetic"]
        assert "synthetic-session-sentinel" not in json.dumps(export(page))
        assert "synthetic-session-sentinel" not in page.evaluate("JSON.stringify([localStorage,sessionStorage])")
        page.reload()
        settings(page)
        expect(page.locator("#key")).to_have_value("")
        expect(page.locator("#provider")).to_have_value("api")
    else:
        if case_id=="CIT-03":
            core,*rest=scenario["sentences"]
            report="\n".join(scenario["sentences"])
            raw=result(core,[(scenario["missing"],[rest[1],scenario["missing"].removesuffix("。")]),(rest[0],[rest[2]])])
        elif case_id in ("CIT-01","CIT-02"):
            report=scenario["report"]
            raw=result(scenario.get("hint",scenario["quote"]),[(scenario["quote"],[])])
        else:
            raise ValueError(case_id)
        if case_id=="CIT-02":
            # HTML textareas canonicalize CRLF on entry. Keep original JS input for a historical import.
            page.evaluate("""async ([report,raw])=>{
              const {execute,createRun}=await import('./pipeline.mjs');
              const {save}=await import('./storage.mjs');
              await execute(createRun({report,mode:'quick',models:{default:'fixture'},maxCalls:1,provider:'https://fixture.example/chat/completions'}),
                {save,call:async()=>({content:raw})});
            }""",[report,raw])
            page.reload()
            recent(page)
        else:
            def reply(route):
                requests.append(route.request.url)
                route.fulfill(json={"choices":[{"message":{"content":json.dumps(raw,ensure_ascii=False)}}]})
            page.route("http://localhost:11434/v1/chat/completions",reply)
            custom(page,model="fixture",base="http://localhost:11434/v1")
            page.locator("#enterText").click()
            page.locator("#report").fill(report)
            page.locator("#start").click()
        expect(page.locator("#report-tab-0")).to_be_visible()
        page.locator("#report-tab-2").click()
        card=page.locator(".kcard").first
        if case_id=="CIT-03":
            expect(page.locator(".citation-summary")).to_contain_text("已核验 4/5 条引文，1 条需人工核对")
            expect(page.get_by_role("tab")).to_have_count(expected["tabs"])
            for i in range(3):
                page.locator("#report-tab-"+str(i)).click()
                expect(page.locator("#report-panel-"+str(i))).to_be_visible()
            assert len(requests)==expected["calls"]
            expect(card.locator(".quote-warning")).to_have_count(2)
            for box in card.locator(".quote-warning").all():
                expect(box).to_contain_text(warning)
                assert box.get_attribute("role") is None
                box.click()
                expect(page.locator(".source-mark")).to_have_count(0)
            card.locator(".qbox[role=button]").click()
            expect(page.locator("mark")).to_have_text(rest[1])
            page.keyboard.press("Escape")
        else:
            card.locator(".qbox").click()
            assert page.locator("mark.source-mark").text_content()==expected["source"]
            page.keyboard.press("Escape")
        card.get_by_role("button",name="收藏",exact=True).click()
        card.get_by_role("button",name="已收藏 · 查看").click()
        kept=page.locator(".library-card").first
        kept.get_by_role("button",name="开始跟踪").click()
        page.get_by_label("观察什么").fill("更新合成数据")
        page.get_by_role("button",name="保存跟踪").click()
        expect(kept).to_contain_text("观察中")
        page.reload()
        recent(page)
        saved=export(page)
        run=saved["runs"][0]
        assert run["status"]=="complete" and len(run["attempts"])==1
        stage=run["attempts"][0]
        if case_id=="CIT-03":
            assert stage["rawOutput"]==raw and stage["output"]["candidates"][0]["quote"] is None
            assert [(u["path"],u["quote"]) for u in stage["checked"]["unmatchedQuotes"]]==[
                (expected["path"],scenario["missing"]),("candidates[0].conditions[1]",scenario["missing"].removesuffix("。"))]
            assert saved["items"][0]["quoteStart"] is None
        fresh=browser.new_page()
        fresh.goto(URL)
        restore(fresh,saved)
        fresh.reload()
        fresh.locator("#libraryView").click()
        lib=fresh.locator(".library-card")
        lib.get_by_text("查看来源与条件").click()
        if case_id=="CIT-03":
            expect(lib).to_contain_text(warning)
            expect(lib).not_to_contain_text("正文位置")
        lib.get_by_role("button",name="回到审核原文").click()
        if case_id=="CIT-03":
            expect(fresh.locator("mark.source-mark")).to_have_count(0)
            expect(fresh.locator(".citation-summary")).to_contain_text("4/5")
        else:
            assert fresh.locator("mark.source-mark").text_content()==expected["source"]
            if case_id=="CIT-02":
                expect(fresh.locator(".source-note")).to_contain_text(f'[{expected["start"]}, {expected["end"]})')
            fresh.keyboard.press("Escape")
        assert export(fresh)==saved
    browser.close()
print("PASS",case_id)
