"""Use a disposable browser profile to test saved theses and observations. No model calls."""
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory

from workbench import URL, chrome, backups, recent
from playwright.sync_api import expect, sync_playwright

url = URL
root = Path(__file__).resolve().parents[1]
run = json.loads((root / "evals/cases/core/CORE-04/input/candidate-1/deep.json").read_text())
with sync_playwright() as p, TemporaryDirectory() as tmp:
    browser = chrome(p)
    context = browser.new_context()
    page = context.new_page()
    page.route("**/seed", lambda r: r.fulfill(content_type="text/html", body="seed"))
    page.goto(url + "seed")
    page.evaluate("""run => new Promise((resolve,reject) => {
      const req=indexedDB.open('thesislab-research-experiments',1);
      req.onupgradeneeded=()=>req.result.createObjectStore('runs',{keyPath:'id'});
      req.onerror=()=>reject(req.error);
      req.onsuccess=()=>{const tx=req.result.transaction('runs','readwrite');tx.objectStore('runs').add(run);
        tx.oncomplete=()=>{req.result.close();resolve()};};
    })""", run)
    page.goto(url)
    recent(page)
    page.locator("#report-tab-2").click()
    cards = page.locator(".kcard")
    expect(cards.first).to_be_visible()
    cards.first.get_by_role("button", name="收藏", exact=True).click()
    expect(cards.first.get_by_text("已收藏 · 查看")).to_be_visible()
    cards.nth(1).get_by_role("button", name="开始跟踪").click()
    dlg = page.get_by_role("dialog")
    dlg.get_by_label("观察什么").fill("跟踪两处报价及到货量")
    dlg.get_by_label("我的初始判断").fill("样本小，先观察")
    dlg.get_by_role("button", name="保存跟踪").click()
    expect(dlg).to_have_count(0)
    page.reload()
    page.locator("#libraryView").click()
    expect(page.locator(".library-card")).to_have_count(2)
    page.locator(".library-card").first.get_by_text("查看来源与条件").click()
    page.get_by_role("button", name="回到审核原文").click()
    expect(page.locator("mark.source-mark")).to_be_visible()
    page.keyboard.press("Escape")
    page.locator("#libraryView").click()
    page.locator("#libraryFilter").select_option("tracked")
    card = page.locator(".library-card")
    expect(card).to_have_count(1)

    other = context.new_page()
    other.goto(url)
    other.locator("#libraryView").click()
    other.locator("#libraryFilter").select_option("tracked")
    other.get_by_role("button", name="追加观察").click()
    card.get_by_role("button", name="追加观察").click()
    dlg.get_by_label("这次观察到了什么").fill("到货量与报价分化")
    dlg.get_by_label("证据来源").fill("仓库周报")
    dlg.get_by_label("当前判断").select_option("受到挑战")
    dlg.get_by_label("下次复核日期").fill("2026-11-15")
    dlg.get_by_role("button", name="保存观察").click()
    expect(card).to_contain_text("受到挑战")
    other.get_by_label("这次观察到了什么").fill("另一次旧稿")
    other.get_by_role("button", name="保存观察").click()
    expect(other.get_by_role("dialog")).to_contain_text("其他页面更新")
    other.close()
    card.get_by_text("观察记录（2）").click()
    expect(card).to_contain_text("到货量与报价分化")
    expect(card).to_contain_text("仓库周报")
    card.get_by_role("button", name="归档", exact=True).click()
    expect(card).to_have_count(0)
    page.locator("#libraryFilter").select_option("archived")
    card.get_by_role("button", name="恢复条目").click()
    expect(card).to_have_count(0)

    page.locator("#auditView").click()
    def delete(dialog):
        assert "2 条观点" in dialog.message
        dialog.accept()
    page.once("dialog", delete)
    page.locator("#openHistory").click()
    page.locator("#deleteRun").click()
    expect(page.locator("#runCount")).to_have_text("0")
    backups(page)
    with page.expect_download() as downloaded:
        page.locator("#backup").click()
    filename = Path(tmp) / "library.json"
    downloaded.value.save_as(filename)
    data = json.loads(filename.read_text())
    assert data["version"] == 3 and data["runs"] == [] and len(data["items"]) == 2 and data["assumptions"] == [] and data["overrides"] == []

    fresh = browser.new_page()
    fresh.goto(url)
    backups(fresh)
    fresh.locator("#importFile").set_input_files(str(filename))
    expect(fresh.locator("#status")).to_contain_text("2 条收藏")
    fresh.reload()
    fresh.locator("#libraryView").click()
    fresh.locator("#libraryFilter").select_option("tracked")
    kept = fresh.locator(".library-card")
    kept.get_by_text("查看来源与条件").click()
    expect(kept.locator("blockquote")).to_have_text(run["attempts"][-1]["output"]["candidates"][1]["quote"])
    kept.get_by_text("观察记录（2）").click()
    expect(kept).to_contain_text("样本小，先观察")
    expect(kept).to_contain_text("到货量与报价分化")
    fresh.locator("#auditView").click()
    backups(fresh)
    data["runs"] = [run]
    data["items"][0]["title"] += "（冲突快照）"
    fresh.locator("#importFile").set_input_files({"name":"conflict.json", "mimeType":"application/json",
        "buffer":json.dumps(data,ensure_ascii=False).encode()})
    expect(fresh.locator("#status")).to_contain_text("整批恢复已取消")
    fresh.reload()
    expect(fresh.locator("#runCount")).to_have_text("0")
    fresh.locator("#libraryView").click()
    expect(fresh.locator(".library-card")).to_have_count(2)
    expect(fresh.locator("#libraryList")).not_to_contain_text("冲突快照")
    browser.close()
    print("PASS · 旧库升级、收藏与跟踪、并发追加、归档恢复、删审核保留来源、跨库备份与复核时间线")
