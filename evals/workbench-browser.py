"""Exercise the static workbench with synthetic clipboard, OCR and API responses."""
import json
import os
import re
from pathlib import Path

from playwright.sync_api import expect, sync_playwright
from workbench import URL, chrome, custom, done, settings

ROOT = Path(__file__).resolve().parents[1]
fixture = json.loads((ROOT / "fixtures/preview-quick.mock.json").read_text())
dest = os.getenv("THESISLAB_SCREENSHOTS")
key = "fixture-page-memory-only"
model_url = "https://api.deepseek.com/chat/completions"


def shot(page, name):
    if dest:
        Path(dest).mkdir(exist_ok=True, parents=True)
        page.screenshot(path=Path(dest) / (name + ".png"), animations="disabled")


def import_states(browser):
    page = browser.new_page()
    page.clock.install()
    page.goto(URL)
    page.evaluate("import('./ui.mjs').then(()=>true)")
    requests = []
    def model(route):
        requests.append(route.request.post_data_json)
        route.fulfill(json={"choices":[{"message":{"content":json.dumps(fixture["attempts"][0]["output"])}}]})
    page.route("http://localhost:11434/v1/chat/completions",model)
    custom(page,base="http://localhost:11434/v1")
    node = page.locator
    page.evaluate("""() => {
      const normal = window.fetch;
      window.reads = [];
      window.fetch = (url, opts) => {
        if (!url.startsWith('/_thesislab/import/')) return normal(url, opts);
        if (url.endsWith('/session')) return Promise.resolve(Response.json({token:'fixture'}));
        // Deliberately resolve even after abort to exercise late response handling.
        return new Promise(resolve => reads.push({signal:opts.signal, name:opts.body.name,
          finish:(data,status) => resolve(Response.json(data,{status}))}));
      };
    }""")
    def choose(picker, *names):
        page.evaluate("window.beforeChoice = reads.length")
        node(picker).set_input_files([{"name": name, "mimeType":"application/octet-stream",
                                       "buffer":b"fixture"} for name in names])

    def pending(name):
        page.wait_for_function("n => reads.length > beforeChoice && reads.at(-1)?.name === n", arg=name)

    def finish(data, status=200):
        page.evaluate("([data, status]) => reads.at(-1).finish(data, status)", [data, status])

    def state(value):
        expect(node("#dropZone")).to_have_attribute("data-state", value)

    state("empty")
    width = node("#dropZone").bounding_box()["width"]
    for name, action, reason in [("cancel.pdf", "cancel", "已取消"), ("failure.png", "error", "损坏"),
                                 ("timeout.pdf", "timeout", "超时"), ("blank.pdf", "blank", "没有可用正文")]:
        choose("#textFile", name)
        pending(name)
        state("parsing_initial")
        assert node("#dropZone").bounding_box()["width"] == width
        for selector in ("#material", "#report", "#charCount", "#auditActions", "#dropIntro"):
            expect(node(selector)).to_be_hidden()
        expect(node("#readFile")).to_have_text(name + " · 7 B")
        expect(node("#cancelRead")).to_be_visible()
        assert "0 字" not in node("#form").inner_text() and "%" not in node("#initialRead").inner_text()
        if action == "cancel":
            node("#cancelRead").click()
        elif action == "timeout":
            # Playwright fast-forwards the actual browser-side 130 s deadline.
            page.clock.fast_forward(130_001)
        elif action == "error":
            finish({"error": "损坏"}, 422)
        else:
            finish({"text":"【第 1 页】", "pages":1, "characters":0})
        state("empty")
        if action in ("cancel", "timeout"):
            assert page.evaluate("reads.at(-1).signal.aborted")
            finish({"text":"迟到正文"})
            expect(node("#report")).to_have_value("")
        if action == "cancel":
            expect(node("#fileStatus")).to_contain_text(reason)
        else:
            expect(node("#importError")).to_be_visible()
            for fragment in (name, reason, "重试"):
                expect(node("#importError")).to_contain_text(fragment)
            node("#importError button").click()
            expect(node("#importError")).to_be_hidden()
    assert not requests and not node("#report").input_value()
    print("PASS initial PDF/image visibility, cancellation, timeout, empty text, errors and late responses")

    choose("#textFile", "blank.pdf")
    pending("blank.pdf")
    body = "【第 1 页】\n\n市场最关心的问题集中于三点。"
    finish({"text":body, "pages":3, "characters":13, "ocrPages":2, "detail":"稀疏页面"})
    state("staged")
    expect(node("#materialSummary")).to_have_text("1 份 PDF · 3 页 · 13 字")
    expect(node("#sparseWarning")).to_contain_text("blank.pdf")
    expect(node("#sourceChips")).to_contain_text("blank.pdf · 3 页 · 13 字 · 含 2 页 OCR")
    assert 220 <= node("#report").bounding_box()["height"] <= 240
    node("#expandDraft").click()
    expect(node("#expandDraft")).to_have_text("收起预览")
    assert abs(node("#report").bounding_box()["height"] - page.viewport_size["height"] * .55) <= 1
    node("#expandDraft").click()
    expect(node("#expandDraft")).to_have_attribute("aria-expanded", "false")

    choose("#addFiles", "failed.pdf", "skip.png", "good.png")
    pending("failed.pdf")
    expect(node("#sourceChips .pending")).to_have_count(3)
    node("#sourceChips").get_by_role("button", name="取消读取 skip.png").click()
    expect(node("#sourceChips .pending")).to_have_count(2)
    expect(node("#report")).to_have_value(body)
    for button in ("#start", "#deepStart"):
        expect(node(button)).to_be_disabled()
    expect(node("#pendingHint")).to_be_visible()
    page.keyboard.press("Meta+Enter")
    page.evaluate("document.querySelector('#form').requestSubmit()")
    expect(node("#settings")).to_be_hidden()
    expect(node("#status")).to_contain_text("正在读取")
    finish({"error":"读取失败"}, 422)
    pending("good.png")
    expect(node("#sourceChips .pending")).to_have_count(1)
    finish({"text":"图片内容", "detail":"OCR", "characters":4, "width":1, "height":1, "slices":1})
    expect(node("#previewList button")).to_have_count(1)
    expect(node("#sourceChips .pending")).to_have_count(0)
    expect(node("#importError")).to_contain_text("failed.pdf")
    expect(node("#materialSummary")).to_contain_text("1 张图")
    for button in ("#start", "#deepStart"):
        expect(node(button)).to_be_enabled()
    value = node("#report").input_value()
    assert value.startswith(body) and value.endswith("图片内容")
    choose("#addFiles", "cancel-append.pdf")
    pending("cancel-append.pdf")
    expect(node("#previewList button")).to_be_visible()
    node("#sourceChips").get_by_role("button", name="取消读取 cancel-append.pdf").click()
    assert page.evaluate("reads.at(-1).signal.aborted")
    finish({"text":"late"})
    expect(node("#report")).to_have_value(value)
    expect(node("#deepStart")).to_be_enabled()
    # Cancel the active member of a batch, release it after the next upload starts.
    choose("#addFiles", "active.pdf", "long.pdf")
    pending("active.pdf")
    node("#sourceChips").get_by_role("button", name="取消读取 active.pdf").click()
    pending("long.pdf")
    page.evaluate("reads.at(-2).finish({text:'过期的正文'}, 200)")
    full_text = "研" * 41280
    finish({"text":full_text, "pages":17, "characters":41280, "ocrPages":0, "detail":"文字层"})
    expect(node("#sourceChips")).to_contain_text("long.pdf · 17 页 · 41,280 字")
    expect(node("#sourceChips")).not_to_contain_text("active.pdf")
    expect(node("#sparseWarning")).not_to_contain_text("long.pdf")
    assert node("#report").input_value().endswith(full_text)
    node("#clearMaterial").click()
    state("empty")
    node("#enterText").click()
    state("staged")
    expect(node("#report")).to_be_focused()
    node("#report").fill("手工输入")
    choose("#addFiles", "discard.pdf")
    pending("discard.pdf")
    node("#report").fill("")
    state("empty")
    finish({"text":"stale"})
    expect(node("#report")).to_have_value("")
    assert not requests
    node("#enterText").click()
    node("#report").fill(fixture["report"])
    choose("#addFiles","first.pdf","second.pdf")
    pending("first.pdf")
    page.evaluate("document.querySelector('#form').requestSubmit()")
    page.keyboard.press("Meta+Enter")
    finish({"text":"合成追加甲","pages":1,"characters":5})
    pending("second.pdf")
    finish({"text":"合成追加乙","pages":1,"characters":5})
    expect(node("#sourceChips .pending")).to_have_count(0)
    draft=node("#report").input_value()
    assert draft.count("合成追加甲")==draft.count("合成追加乙")==1 and draft.index("合成追加甲")<draft.index("合成追加乙")
    assert not requests
    page.evaluate("""() => { const form=document.querySelector('#form');
      form.requestSubmit(); form.requestSubmit();
      document.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',metaKey:true,bubbles:true}));
    }""")
    expect(node("#report-tab-0")).to_be_visible()
    assert len(requests)==1
    print("PASS staged PDF metadata, sparse warning, editor size, partial batch, pending submit guards, append cancel and manual clear")
    page.close()


with sync_playwright() as tools:
    browser = chrome(tools)
    import_states(browser)
    page = browser.new_page(viewport={"width":1440, "height":900}, device_scale_factor=2)
    fetches = []
    page.on("request", lambda req: fetches.append(req.url) if req.resource_type in ("fetch", "xhr") else None)
    page.goto(URL)
    settings(page)
    expect(page.locator("#provider")).to_have_value("deepseek")
    expect(page.locator("#provider option")).to_have_text(["DeepSeek 官方 API", "其他 OpenAI 兼容 API / 本地模型"])
    expect(page.locator("#key")).to_have_value("")
    expect(page.locator("#deepModel")).to_be_visible()
    if dest:
        shot(page, "settings-deepseek")
    done(page)
    settings(page)
    assert fetches == [], fetches
    page.close()
    page = browser.new_page(viewport={"width": 1440, "height": 960})
    errors, external, ocr, calls = [], [], [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.route("**/unreadable/**", lambda r: (external.append(r.request.url), r.abort()))
    page.goto(URL)
    page.wait_for_function("document.querySelector('#disclosure').textContent.includes('deepseek.com')")
    shot(page, "01-首页")
    expect(page.locator("#dropZone")).to_be_visible()
    assert 260 <= page.locator("#dropZone").bounding_box()["height"] <= 320
    # Static text input uses no bridge. Check static binary imports preserve the draft.
    page.locator("#textFile").set_input_files({"name": "种子.md", "mimeType": "text/markdown", "buffer": "仓储样本".encode()})
    expect(page.locator("#report")).to_have_value("仓储样本")
    page.locator("#imageFiles").set_input_files({"name": "截图.png", "mimeType": "image/png", "buffer": b"fixture"})
    expect(page.locator("#fileStatus")).to_contain_text("本机文本提取服务")
    expect(page.locator("#report")).to_have_value("仓储样本")

    page.route("**/_thesislab/import/session", lambda r: r.fulfill(json={"token": "local-fixture"}))
    def read_image(route):
        ocr.append(route.request.post_data_buffer)
        route.fulfill(json={"text": "样本报价持平。" if len(ocr) == 1 else "样本到货量增加。",
                            "detail": "合成截图 OCR 提字", "width": 240, "height": 70, "slices": 1, "characters": 7})
    page.route("**/_thesislab/import/png", read_image)
    page.evaluate("""() => {
      function sample(label) {
        const canvas = document.createElement('canvas');
        canvas.width=240; canvas.height=70;
        const pen=canvas.getContext('2d');
        pen.fillStyle='#f2ebdf'; pen.fillRect(0,0,240,70); pen.fillStyle='#473a2a';
        pen.font='21px sans-serif'; pen.fillText(label,16,44); return canvas.toDataURL('image/png');
      }
      const one=sample('样本报价持平'), two=sample('到货量增加');
      const dt=new DataTransfer();
      dt.setData('text/plain','两处样本仓库的观察');
      dt.setData('text/html','<p>富文本副本</p><img src="'+one+'"><img src="'+two+'"><img src="https://assets.example/unreadable/image"><iframe src="/unreadable/frame"></iframe><script>window.pasteRan=true</script>');
      const bytes = Uint8Array.from(atob(one.split(',')[1]), c => c.charCodeAt(0));
      dt.items.add(new File([bytes],'仓库截图.png',{type:'image/png'}));
      window.pasteFixture = (target,transfer) => {
        const e=new ClipboardEvent('paste',{clipboardData:transfer,bubbles:true,cancelable:true});
        target.dispatchEvent(e); return e.defaultPrevented;
      };
      // A clipboard rendition can include different ancillary bytes for the same pixels.
      const alt=new Uint8Array(bytes.length+1); alt.set(bytes);
      const html=dt.getData('text/html').replace(one,'data:image/png;base64,'+btoa(String.fromCharCode(...alt)));
      dt.setData('text/html',html);
      window.pasteFixture(document.body,dt);
    }""")
    expect(page.locator("#imageCount")).to_contain_text("2 张图片已提字")
    expect(page.locator("#externalImages")).to_contain_text("1 张外部图片")
    body = page.locator("#report").input_value()
    assert "仓储样本" in body and "两处样本仓库的观察" in body and "富文本副本" not in body
    assert len(set(ocr)) == len(ocr) == 2 and not external and not page.evaluate("!!window.pasteRan")
    page.evaluate("""() => {
      const html=new DataTransfer(); html.setData('text/html','<p>到货复核</p><p>第三周</p>');
      pasteFixture(document.body,html);
      const dt=new DataTransfer(); dt.items.add(new File(['补充记录'],'笔记.txt'));
      document.querySelector('.topbar').dispatchEvent(new DragEvent('drop',{dataTransfer:dt,bubbles:true,cancelable:true}));
    }""")
    page.wait_for_function("document.querySelector('#report').value.includes('补充记录')")
    assert "到货复核\n第三周" in page.locator("#report").input_value()
    assert page.locator("#runCount").text_content() == "0"
    shot(page, "02-材料确认")
    page.get_by_role("button", name="移除 仓库截图.png").click()
    assert "样本报价持平。" not in page.locator("#report").input_value()
    expect(page.locator("#previewList img")).to_have_count(1)
    page.evaluate("""async () => {
      const thumb=document.querySelector('#previewList img');
      const file=await (await fetch(thumb.src)).blob();
      const src=await new Promise(resolve=>{const reader=new FileReader();
        reader.onload=()=>resolve(reader.result); reader.readAsDataURL(file);});
      const dt=new DataTransfer(); dt.setData('text/html','<img src="'+src+'">');
      pasteFixture(document.body,dt);
    }""")
    expect(page.locator("#imageCount")).to_contain_text("2 张图片已提字")
    assert len(ocr) == 3
    page.keyboard.press("Meta+Enter")
    expect(page.locator("#settings")).to_be_visible()
    expect(page.locator("#key")).to_be_focused()
    shot(page, "03-无桥设置")
    # A paste event targeting settings must retain browser input behavior.
    assert not page.evaluate("""() => { const dt=new DataTransfer(); dt.setData('text/plain','test');
      return pasteFixture(document.querySelector('#key'),dt); }""")
    page.locator("#key").fill(key)
    page.locator("#provider").select_option("api")
    expect(page.locator("#key")).to_have_value("")
    page.locator("#base").fill("https://one.example/v1")
    page.locator("#key").fill(key)
    page.locator("#base").fill("https://two.example/v1")
    expect(page.locator("#key")).to_have_value("")
    page.locator("#provider").select_option("deepseek")
    page.locator("#key").fill(key)
    done(page)
    page.locator("#report").fill(fixture["report"])
    def model(route):
        assert route.request.headers["authorization"] == "Bearer " + key
        assert route.request.post_data_json["model"] == "deepseek-flash"
        calls.append(route.request.url)
        output = json.dumps(fixture["attempts"][0]["output"], ensure_ascii=False)
        chunks = [{"choices":[{"delta":{"reasoning_content":"分析中"}}]},
                  {"choices":[{"delta":{"content":output},"finish_reason":"stop"}]},
                  {"choices":[],"usage":{"prompt_tokens":21,"completion_tokens":34,"prompt_cache_hit_tokens":4}}]
        stream = "".join("data: " + json.dumps(c, ensure_ascii=False) + "\r\n\r\n" for c in chunks)
        route.fulfill(content_type="text/event-stream", body=stream + "data: [DONE]\r\n\r\n")
    page.route(model_url, model)
    page.keyboard.press("Meta+Enter")
    expect(page.locator("#sec-brief")).to_be_visible()
    assert calls == [model_url]
    backup = page.evaluate("""async () => (await import('./backup.mjs')).exportBackup(...await (await import('./storage.mjs')).snapshot())""")
    assert key not in json.dumps(backup) and backup["runs"][0]["maxCalls"] == 3
    assert backup["runs"][0]["attempts"][0]["usage"]["cached_input_tokens"] == 4
    assert key not in page.evaluate("JSON.stringify([localStorage,sessionStorage])")
    assert page.locator(".trace-card,.meta-chip,.pbar").count() == 0
    shot(page, "04-审核报告")
    page.get_by_role("button", name="仅薄弱争议").click()
    page.get_by_role("button", name="逐环清单", exact=True).click()
    expect(page.locator(".lcanvas")).to_be_hidden()
    expect(page.locator(".lstep:visible").first).to_be_visible()
    page.locator(".lstep.r-broken").first.click()
    page.get_by_role("button", name="逻辑图", exact=True).click()
    expect(page.locator(".lnode.selected")).to_have_class(re.compile("r-broken"))
    page.locator(".linspect").scroll_into_view_if_needed()
    shot(page, "05-薄弱环节")
    page.locator(".framework .qbox").first.click()
    expect(page.locator(".source-mark")).to_be_visible()
    shot(page, "06-原文对照")
    page.keyboard.press("Escape")
    expect(page.locator(".framework .qbox").first).to_be_focused()
    page.get_by_role("tab", name="评分与对抗详情").click()
    expect(page.locator(".dim-card")).to_have_count(5)
    page.locator(".dim-card > summary").first.click()
    page.get_by_role("tab", name="知识与观点提取").click()
    expect(page.locator(".kcard").first).to_be_visible()
    page.set_viewport_size({"width":390,"height":844})
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    page.get_by_role("button",name="原文对照",exact=True).click()
    expect(page.locator("#sec-source")).to_be_visible()
    assert page.locator("#sec-source").bounding_box()["width"] <= 390
    shot(page, "07-窄屏原文")
    page.keyboard.press("Escape")
    page.locator("#openHistory").click()
    page.locator("#historySearch").fill("不存在的字段")
    expect(page.locator("#historyList .hcard")).to_have_count(0)
    page.locator("#historySearch").fill("")
    page.locator("#historyFilter").select_option("complete")
    expect(page.locator("#historyList .hcard")).to_have_count(1)
    page.reload()
    settings(page)
    expect(page.locator("#key")).to_have_value("")
    # Stop an in-flight request through the live panel and retry the saved run.
    done(page)
    page.locator("#enterText").click()
    page.locator("#report").fill(fixture["report"])
    custom(page, base="http://localhost:11434/v1")
    page.evaluate("""() => {
      const normal=window.fetch;
      window.fetch=(url,options) => {
        if (!String(url).includes('localhost:11434')) return normal(url,options);
        window.pendingAudit=true;
        return new Promise((resolve,reject) => options.signal.addEventListener('abort',() =>
          reject(new DOMException('Stopped','AbortError')),{once:true}));
      };
      window.restoreFetch=() => { window.fetch=normal; };
    }""")
    page.locator("#start").click()
    page.wait_for_function("window.pendingAudit === true")
    page.set_viewport_size({"width":1440,"height":960})
    shot(page, "08-审核进行中")
    page.locator("#stop").click()
    expect(page.locator("#status")).to_contain_text("已停止")
    expect(page.locator("#livePanel")).to_have_count(0)
    page.evaluate("restoreFetch()")
    page.route("http://localhost:11434/v1/chat/completions", lambda r: r.fulfill(json={
      "choices":[{"message":{"content":json.dumps(fixture["attempts"][0]["output"])}}]}))
    page.locator(".resume-stage").click()
    expect(page.locator("#sec-brief")).to_be_visible()
    page.locator("#newAudit").click()
    expect(page.locator("#dropIntro")).to_be_visible()
    assert page.locator("#report").input_value() == ""
    assert not errors, errors
    browser.close()
    print("PASS · static detection, mixed and HTML paste, deduplication, offline import, append, removal, keyboard, DeepSeek SSE, volatile Key, tabs, responsive drawer and history")
