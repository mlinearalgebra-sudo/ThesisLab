"""在独立临时浏览器上下文里验证 BYOK、断点恢复、结构化逻辑图、原文定位和备份。所有模型请求均被离线夹具接管。"""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from workbench import URL, chrome, settings, done, backups, recent, custom
from playwright.sync_api import sync_playwright

url = URL
endpoint = 'http://localhost:11434/v1/chat/completions'
fixture = (Path(__file__).resolve().parents[1] / 'fixtures/逆风观察.txt').read_text().strip()
quote = '样本没有覆盖港口仓库。'
keys = ['decision', 'logic', 'update', 'pricing', 'evidence']
roles = ['advocate', 'challenger', 'advocate_reply', 'challenger_reply', 'judge', 'curator']
stages = [*roles[:4], *roles[3:]]
calls = []

def reply(route):
    stage = stages[len(calls)]
    payload = route.request.post_data_json
    data = json.loads(payload['messages'][1]['content'])
    assert data['report'] == fixture and '人工偏好' not in str(data)
    assert route.request.headers['authorization'] == 'Bearer mock-test-key'
    calls.append(stage)
    if len(calls) == 4:
        route.fulfill(status=503, body='Mock interruption')
        return
    if stage == 'judge':
        result = {
            'brief': {
                'tldr': '样本未覆盖港口仓库，先观望等后续数据更新。',
                'quote': quote,
                'bottom_line': '材料不足，仅保留范围披露。',
                'takeaway': None, 'doubt': None, 'watch': None, 'checks': [],
            },
            'author_theses': [{'assessment': '作者披露样本范围。', 'quote': quote}],
            'logic': [
                {'id': 'L1', 'role': 'evidence', 'claim': '样本未覆盖港口仓库', 'origin': 'author', 'quote': quote,
                 'from': [], 'reliability': 'solid', 'reason': '作者明确披露', 'findingIds': []},
                {'id': 'L2', 'role': 'assumption', 'claim': '港口与样本仓库可能存在分化', 'origin': 'model', 'quote': None,
                 'from': [], 'reliability': 'questionable', 'reason': '隐含前提待验证', 'findingIds': []},
                {'id': 'L3', 'role': 'conclusion', 'claim': '暂缓扩大采购', 'origin': 'author', 'quote': quote,
                 'from': ['L1', 'L2'], 'reliability': 'plausible', 'reason': '结论谨慎相称', 'findingIds': []},
            ],
            'findings': [],
            'disagreements': [],
            'dimensions': [{'key': k, 'score': None, 'status': 'insufficient_material', 'reason': '缺材料',
                            'quotes': [], 'findingIds': []} for k in keys],
        }
    elif stage == 'curator':
        result = {'candidates': []}
    elif stage.endswith('reply'):
        result = {'responses': [{'position': 'revise', 'assessment': '接受范围限制', 'quote': quote}]}
    else:
        result = {'claims': [{'assessment': '覆盖有限', 'quote': quote}]}
    route.fulfill(json={'model': 'mock', 'usage': {'total_tokens': 10},
                        'choices': [{'message': {'content': json.dumps(result, ensure_ascii=False)}}]})

def upload(locator, name, data):
    locator.set_input_files({'name': name, 'mimeType': 'application/json', 'buffer': json.dumps(data, ensure_ascii=False).encode()})

with sync_playwright() as tools, TemporaryDirectory() as tmp:
    browser = chrome(tools)
    page = browser.new_page(viewport={'width': 1440, 'height': 960})
    page.route(endpoint, reply)
    page.goto(url)
    page.evaluate("import('./ui.mjs').then(()=>true)")
    assert page.get_by_role('link', name='打开原版 P0', exact=False).count() == 0
    for filename, content in [('笔记.md', '# 测试研报\n\n![图](example.png)'), ('正文.txt', '第二份研报')]:
        if page.locator('#report').input_value():
            page.once('dialog', lambda dialog: dialog.accept())
        page.locator('#textFile').set_input_files({'name': filename, 'mimeType': 'text/plain', 'buffer': content.encode()})
        page.wait_for_function("document.querySelector('#report').value === " + json.dumps(content))
    assert calls == [] and page.locator('.hcard').count() == 0

    # 1. 验证离线示例预览（不写入 IndexedDB、不发请求）
    page.locator('#demoBtn').click()
    page.wait_for_function("document.querySelector('#result').textContent.includes('核心推导逻辑')")
    assert page.locator('.lnode').count() == 9
    assert page.locator('.brief-answers .answer').count() == 3
    assert '作者条件' in page.locator('.answer-watch').inner_text()
    assert '模型建议' in page.locator('.answer-watch').inner_text()
    assert page.locator('.check-choice').count() == 4
    assert page.locator('.evidence-matrix').evaluate('(el) => el.getBoundingClientRect().bottom < innerHeight')
    for node, relation, support in [('L3','符合直觉','充分'),('L8','符合直觉','不足'),
                                    ('L9','反直觉','不足'),('L1','反直觉','充分')]:
        page.locator(f'.check-choice[data-node="{node}"]').click()
        detail = page.locator('.check-detail')
        assert relation in detail.inner_text() and support in detail.inner_text()
        assert page.locator('.check-choice[aria-pressed=true]').count() == 1
        assert detail.locator('.source-link').count() == int(node != 'L8')
    assert '模型假设' in detail.inner_text()
    detail.locator('.source-link').click()
    assert '本周运输费上涨' in page.locator('mark.source-mark').inner_text()
    page.keyboard.press('Escape')
    page.locator('.answer-doubt button').click()
    assert page.locator('#finding-F4').evaluate('(row) => row.open')
    page.locator('.answer-watch button').click()
    assert 'L5' in page.locator('.linspect .li-eyebrow').inner_text()
    page.set_viewport_size({'width':390,'height':844})
    assert page.locator('#sec-brief').evaluate('(el) => el.getBoundingClientRect().bottom + scrollY < innerHeight')
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    page.set_viewport_size({'width':1440,'height':960})
    page.locator('.lnode[data-id="L9"]').click()
    assert '推导断裂' in page.locator('.linspect').inner_text()
    page.locator('.qbox').first.click()
    assert page.locator('mark.source-mark').is_visible()
    assert page.locator('#historyList .hcard').count() == 0
    assert page.locator('#deleteRun').is_hidden()

    # 2. 验证旧库选文 + BYOK 六阶段 + 第四步中断并恢复
    legacy = {'schemaVersion': 1, 'audits': [{'judgment': '人工偏好'}],
              'reports': [{'id': 'p0-report', 'title': '仓储笔记', 'text': fixture}]}
    page.keyboard.press('Escape')
    settings(page)
    page.get_by_text('从旧版备份取出研报正文').click()
    upload(page.locator('#legacyFile'), 'old.json', legacy)
    page.locator('#legacyReports').select_option('p0-report')
    custom(page, key='mock-test-key')
    page.locator('#deepStart').click()
    page.wait_for_function("document.querySelector('#status').textContent.includes('503')")
    assert '本次审核尚未完成' in page.locator('#result').inner_text()

    page.reload()
    recent(page)
    custom(page, key='mock-test-key')
    page.locator('.resume-stage').click()
    page.wait_for_function("document.querySelector('#status').textContent === '已保存'")
    assert calls == stages
    page.locator('#report-tab-1').click()
    assert page.get_by_role('heading', name='综合评分 · 无法给出', exact=False).is_visible()
    page.locator('#report-tab-0').click()
    assert page.get_by_role('heading', name='研究贡献').is_visible()
    page.locator('#report-tab-2').click()
    assert page.get_by_role('heading', name='本次提取的观点与方法').is_visible()
    assert page.locator('.lnode').count() == 3

    # 3. 验证全库导出、隔离导入与冲突整批回滚
    backups(page)
    with page.expect_download() as downloaded:
        page.locator('#backup').click()
    output = Path(tmp) / 'backup.json'
    downloaded.value.save_as(output)
    data = json.loads(output.read_text())
    run, = data['runs']
    assert run['status'] == 'complete' and run['sourceReportId'] == 'p0-report'
    assert len(run['attempts']) == 7 and run['attempts'][3]['status'] == 'failed'
    assert 'mock-test-key' not in output.read_text() and '人工偏好' not in output.read_text()

    clean = browser.new_page(viewport={'width': 1440, 'height': 960})
    clean.goto(url)
    backups(clean)
    upload(clean.locator('#importFile'), 'backup.json', data)
    clean.wait_for_function("document.querySelector('#status').textContent.includes('已核对并合并')")
    clean.reload()
    recent(clean)
    clean.locator('#sec-brief').wait_for()

    # 4. 验证 EXP-001 candidate.1 历史存档离线预览兼容
    exp1 = Path(__file__).resolve().parents[1] / 'evals/cases/core/CORE-04/input/candidate-1/deep.json'
    clean.locator('#openHistory').click()
    clean.locator('#previewFile').set_input_files(str(exp1))
    clean.wait_for_function("document.querySelector('#result').textContent.includes('此历史记录')")
    assert clean.locator('.pill-demo').inner_text() == '文件预览 · 只读'
    assert clean.locator('#deleteRun').is_hidden()
    clean.locator('.report-more > summary').click()
    clean.get_by_role('button', name='退出预览').click()
    clean.locator('#sec-brief').wait_for()
    clean.locator('.pill-demo').wait_for(state='detached')

    # 5. 验证同 ID 冲突整批回滚
    clean.reload()
    backups(clean)
    new = dict(run, id='00000000-0000-4000-8000-000000000001')
    conflicting = dict(run, createdAt='2026-11-01T00:00:00Z')
    upload(clean.locator('#importFile'), 'conflict.json', {**data, 'runs': [new, conflicting]})
    clean.wait_for_function("document.querySelector('#status').textContent.includes('相同') || document.querySelector('#status').textContent.includes('整批恢复已取消')")
    clean.reload()
    recent(clean)
    clean.locator('#openHistory').click()
    clean.locator('#download:enabled').wait_for()
    assert clean.locator('#historyList .hcard').count() == 1
    clean.once('dialog', lambda dialog: dialog.dismiss())
    clean.locator('#deleteRun').click()
    assert clean.locator('#historyList .hcard').count() == 1
    clean.evaluate("""id => { navigator.locks.request('thesislab-research-' + id, () =>
      new Promise(done => { window.unlockHistory = done; })); }""", run['id'])
    clean.wait_for_function("typeof window.unlockHistory === 'function'")
    clean.once('dialog', lambda dialog: dialog.accept())
    clean.locator('#deleteRun').click()
    clean.wait_for_function("document.querySelector('#status').textContent.includes('另一标签页')")
    clean.evaluate("window.unlockHistory()")
    clean.once('dialog', lambda dialog: dialog.accept())
    clean.locator('#deleteRun').click()
    clean.wait_for_function("document.querySelector('#runCount').textContent === '0'")
    clean.reload()
    clean.locator('#demoBtn').wait_for()
    assert clean.locator('#historyList .hcard').count() == 0

    # Hold a real ReadableStream between chunks to inspect the UI before and after navigation.
    live = browser.new_page()
    live.goto(url)
    history = json.loads((Path(__file__).resolve().parents[1] / 'fixtures/preview-quick.mock.json').read_text())
    mock_stages = json.loads((Path(__file__).resolve().parents[1] / 'fixtures/mock-outputs.json').read_text())['stages']
    live_output = {**mock_stages['judge'], **mock_stages['curator']}
    live.evaluate("""async run => { await (await import('./storage.mjs')).save(run); }""", history)
    live.reload()
    live.locator('.recent-row').wait_for()
    live.evaluate(r"""result => {
      const original = window.fetch;
      window.fetch = (url, options) => {
        if (!String(url).includes('localhost:11434')) return original(url,options);
        if (window.fixtureCalled) throw Error('duplicate fixture call');
        window.fixtureCalled = true;
        const json = JSON.stringify({logic:result.logic,...result});
        const cut = json.indexOf(JSON.stringify(result.logic[0])) + JSON.stringify(result.logic[0]).length;
        return new Response(new ReadableStream({start(controller) {
          const emit = chunk => controller.enqueue(new TextEncoder().encode('data: '+JSON.stringify(chunk)+'\n\n'));
          const piece = content => emit({choices:[{delta:{content}}]});
          piece(json.slice(0,cut));
          window.finishFixture = () => {
            piece(json.slice(cut));
            emit({usage:{prompt_tokens:112,completion_tokens:42,prompt_tokens_details:{cached_tokens:21}},choices:[]});
            controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n')); controller.close();
          };
        }}),{headers:{'content-type':'text/event-stream'}});
      };
    }""", live_output)
    custom(live)
    live.locator('#enterText').click()
    live.locator('#report').fill(history['report'])
    live.locator('#start').click()
    live.wait_for_function("document.querySelector('#livePanel')?.textContent.includes('推导节点 · 生成中 1')")
    assert live.locator('.hcard').count() == 2
    active_id = live.locator('.hcard').first.get_attribute('data-id')
    assert active_id != history['id']
    live.locator('#openHistory').click()
    initial_badge = live.locator('#historyList .hc-live').inner_text()
    live.wait_for_function("text => document.querySelector('#historyList .hc-live').textContent !== text", arg=initial_badge)
    assert live.locator('#deleteRun').is_hidden() and live.locator('#resume').is_hidden()
    assert '估算' in live.locator('#livePanel').inner_text() and live.locator('#start').is_disabled()
    live.locator('.hcard').last.click()
    live.locator('#sec-brief').wait_for()
    assert live.locator('#livePanel').count() == 0
    live.locator('#libraryView').click()
    live.locator('#backToActive').click()
    assert live.locator('#livePanel').is_visible()
    live.locator('#openHistory').click()
    live.locator('.hcard').last.click()
    live.locator('#sec-brief').wait_for()
    live.evaluate('window.finishFixture()')
    live.wait_for_function("!document.querySelector('#start').disabled")
    live.locator('#openHistory').click()
    assert live.locator('.hcard.active').get_attribute('data-id') == history['id']
    live.locator('.hcard').first.click()
    live.wait_for_function("id => document.querySelector('.hcard.active').dataset.id === id", arg=active_id)
    live.locator('#sec-brief').wait_for()
    assert live.locator('.pbar').count() == 0
    actual = live.evaluate("async id => (await (await import('./storage.mjs')).get(id)).attempts[0].usage", active_id)
    assert actual == {'prompt_tokens':112,'completion_tokens':42,'total_tokens':154,'cached_input_tokens':21}
    assert live.locator('.trace-card').count() == 0
    settings(live)
    live.locator('#developer').check()
    done(live)
    live.locator('.report-more > summary').click()
    assert '112 实测' in live.locator('.trace-card').inner_text()
    print('PASS · 即时历史、每秒耗时、切换与返回、增量节点计数、阶段与累计 Token、实测用量落盘')

    # A submitted soft wrap survives citation, collection, and return to source.
    citations = browser.new_page()
    citations.goto(url)
    original = '沪\n指：“变化 42.9％”'
    submitted = history['report'] + '\n\n📈' + original
    result = json.loads(json.dumps(live_output))
    result['candidates'][0]['quote'] = '沪指:"变化42.9%"'
    citations.route(endpoint, lambda route: route.fulfill(json={'model':'fixture','choices':[
        {'message':{'content':json.dumps(result, ensure_ascii=False)}}]}))
    custom(citations, model='fixture')
    citations.locator('#enterText').click()
    citations.locator('#report').fill(submitted)
    citations.locator('#start').click()
    citations.locator('#report-tab-2').click()
    candidate = citations.locator('#sec-knowledge .kcard').first
    candidate.locator('.qbox').first.click()
    assert citations.locator('mark.source-mark').text_content() == original
    citations.locator('#sec-source[open] .dialog-head button').click()
    candidate.get_by_role('button', name='收藏', exact=True).click()
    candidate.get_by_role('button', name='已收藏 · 查看').click()
    card = citations.locator('.library-card').first
    card.get_by_text('查看来源与条件').click()
    start, end = [len(s.encode('utf-16-le')) // 2 for s in (submitted[:-len(original)], submitted)]
    assert f'正文位置 {start}–{end}' in card.inner_text()
    card.get_by_role('button', name='回到审核原文').click()
    assert citations.locator('mark.source-mark').text_content() == original

    # An altered number stays failed after reload. Only the expanded trace
    # exposes its JSON, rendered as text, without rendering a verdict.
    citations.locator('#sec-source[open] .dialog-head button').click()
    citations.locator('.report-more > summary').click()
    citations.locator('.more-body').get_by_role('button', name='用此原文新建审核').click()
    result['candidates'][0]['quote'] = '沪指:"变化42.8%"'
    result['brief']['quote'] = result['candidates'][0]['quote']
    result['candidates'][0]['claim'] = '<b>原始返回示例</b>'
    citations.locator('#start').click()
    citations.locator('.incomplete-card').wait_for()
    citations.reload()
    recent(citations)
    failure = citations.locator('.incomplete-card')
    failure.wait_for()
    assert 'brief.quote' in failure.inner_text() and '核心结论' in failure.inner_text()
    assert failure.get_by_role('button',name='重新运行快速审核').is_visible()
    assert citations.locator('#sec-brief').count() == 0
    settings(citations)
    citations.locator('#developer').check()
    done(citations)
    citations.locator('.report-more > summary').click()
    raw = citations.locator('.attempt-row .json-pre')
    assert raw.is_hidden()
    citations.locator('.attempt-row summary').click()
    assert json.loads(raw.inner_text()) == result and raw.locator('b').count() == 0
    print('PASS · OCR 引文高亮、收藏返回、改数字精确报错与重载后展开原始 JSON')
    browser.close()
    print('PASS · 离线示例 / 逻辑图与定位 / 旧库选文 / BYOK 六阶段 / 中断恢复 / V1 兼容 / 备份与冲突回滚')
