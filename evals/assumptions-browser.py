"""用隔离 Chrome 验证个人假设库、逻辑节点覆写、视角切换、证伪反查与 v3 备份冲突回滚。不调用模型。"""
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory

from history_compat import SOURCE
from workbench import URL, chrome, settings, done, backups, recent
from playwright.sync_api import expect, sync_playwright

url = URL
root = Path(__file__).resolve().parents[1]
report = (root / "fixtures/逆风观察.txt").read_text().strip()
mock = json.loads((root / "fixtures/mock-outputs.json").read_text())
rubric_src = (root / "app/rubric.mjs").read_text()

# 通过临时页面直接调用项目模块构造一份完整的 candidate.2 审核记录写入 v2 IndexedDB，测试 v2 -> v3 升级
with sync_playwright() as p, TemporaryDirectory() as tmp:
    browser = chrome(p)
    context = browser.new_context(viewport={"width": 1440, "height": 960})
    page = context.new_page()
    page.goto(url)

    # 先通过页面模块构造并保存一条完整 quick 审核（含 3 节点推导图，L2 为 questionable）
    run_id = page.evaluate("""async ([report, source]) => {
      const { createRun, execute } = await import('./pipeline.mjs');
      const { save } = await import('./storage.mjs');
      const q = '样本没有覆盖港口仓库。';
      const run = createRun({ report, mode: 'quick', models: { default: 'mock' }, provider: 'https://fixture.example/chat/completions', maxCalls: 2 });
      const verdict = {
        brief: { tldr: '样本未覆盖港口，先观望等待更新。', question: '是否扩大采购？', thesis: '先观望。', stance: '观望', quote: q, bottom_line: '可采信观望框架。',
          common_sense: [{ point: '样本不全时先观望符合常识。', logicIds: ['L1', 'L3'] }],
          counter_intuitive: [{ kind: 'questionable', point: '默认港口与内陆走势一致。', why: '缺少港口数据支撑。', logicIds: ['L2'], findingIds: ['F1'] }] },
        author_theses: [{ assessment: '等待更全面样本。', quote: q }],
        findings: [{ id: 'F1', kind: 'potential_weakness', assessment: '样本局限', quote: q, materiality: 'moderate', impact: '限制外推' }],
        logic: [
          { id: 'L1', role: 'evidence', claim: '样本不含港口仓库', origin: 'author', quote: q, from: [], reliability: 'solid', reason: '作者自述', findingIds: ['F1'] },
          { id: 'L2', role: 'assumption', claim: '港口库存走势与内陆一致', origin: 'model', quote: null, from: [], reliability: 'questionable', reason: '未给出港口数据', findingIds: [] },
          { id: 'L3', role: 'conclusion', claim: '暂缓扩大采购', origin: 'author', quote: q, from: ['L1', 'L2'], reliability: 'plausible', reason: '合理观望', findingIds: [] }
        ],
        dimensions: [
          { key: 'decision', status: 'scored', score: 7, reason: '明确观望', quotes: [q], findingIds: [] },
          { key: 'logic', status: 'scored', score: 6, reason: '隐含前提待补', quotes: [q], findingIds: ['F1'] },
          { key: 'update', status: 'scored', score: 7, reason: '有更新条件', quotes: [q], findingIds: [] },
          { key: 'pricing', status: 'not_applicable', score: null, reason: '未涉及定价', quotes: [], findingIds: [] },
          { key: 'evidence', status: 'scored', score: 5, reason: '样本有限', quotes: [q], findingIds: ['F1'] }
        ],
        disagreements: [],
        candidates: []
      };
      await execute(run, { save:async () => {}, call: async () => ({ content: verdict, model: 'mock' }) });
      run.provider = source;
      await save(run);
      return run.id;
    }""", [report, SOURCE["provider"]])

    page.reload()
    recent(page)
    # 默认选中薄弱节点 L2（questionable），顶部最需警惕环节包含 L2
    expect(page.locator(".lweak")).to_contain_text("L2")
    expect(page.locator(".linspect")).to_contain_text("模型原判")
    expect(page.locator(".linspect")).to_contain_text("存疑")

    # 1. 用新建个人假设覆盖 L2 为可靠
    page.get_by_role("button", name="用个人假设覆盖此环").click()
    dlg = page.get_by_role("dialog")
    dlg.get_by_label("我的判断").select_option("solid")
    dlg.get_by_label("关联个人假设").select_option("__new__")
    dlg.get_by_label("新假设标题").fill("港口与内陆库存周期同步")
    dlg.get_by_label("核心依据").fill("过去 5 年高频库存相关性超过 0.85")
    dlg.get_by_label("证伪 / 失效条件").fill("若港口连续 4 周逆向累库则推翻")
    dlg.get_by_label("本节点补充说明").fill("结合个人跟踪数据，此假设可接受")
    dlg.get_by_role("button", name="应用个人判断").click()
    expect(dlg).to_have_count(0)

    # 个人视角即时重算：L2 变为可靠、顶部不再有薄弱环节、模型原判仍保留
    expect(page.locator(".lmode-bar")).to_contain_text("已覆写 1 环")
    expect(page.locator(".lweak")).to_contain_text("未发现通向结论的存疑或断裂环节")
    expect(page.locator('.lnode[data-id="L2"]')).to_contain_text("个人覆写")
    expect(page.locator('.lnode[data-id="L2"]')).to_contain_text("原判 存疑")
    expect(page.locator(".linspect")).to_contain_text("港口与内陆库存周期同步")

    # 2. 切回模型原判视角，L2 重新回到薄弱环节；再切回个人视角
    page.get_by_role("button", name="模型原判视角").click()
    expect(page.locator(".lweak")).to_contain_text("L2")
    page.get_by_role("button", name="个人假设视角").click()
    expect(page.locator(".lweak")).to_contain_text("未发现通向结论的存疑或断裂环节")

    # 3. 进入「个人假设」视图，把假设状态改为「已证伪」，验证顶栏提醒与反向追溯跳转
    page.locator("#assumptionsView").click()
    expect(page.locator(".assumption-card")).to_have_count(1)
    expect(page.locator(".assumption-card")).to_contain_text("引用 1 处节点")
    page.locator(".assumption-card").get_by_role("button", name="编辑 / 更新状态").click()
    dlg = page.get_by_role("dialog")
    dlg.get_by_label("当前状态").select_option("falsified")
    dlg.get_by_role("button", name="保存修改").click()
    expect(dlg).to_have_count(0)

    expect(page.locator("#assumptionsView")).to_contain_text("1 项待复核")
    expect(page.locator(".assumption-card")).to_contain_text("已证伪")
    page.locator(".assumption-card").get_by_role("button", name="回到研报节点").click()
    expect(page.locator("#workspace")).to_be_visible()
    expect(page.locator('.lnode[data-id="L2"]')).to_contain_text("假设已证伪")
    expect(page.locator(".linspect")).to_contain_text("已标记为「已证伪」")

    # 4. 导出 v3 备份并在全新浏览器上下文恢复 + 冲突回滚测试
    backups(page)
    with page.expect_download() as dl:
        page.locator("#backup").click()
    backup_path = Path(tmp) / "workspace-v3.json"
    dl.value.save_as(backup_path)
    data = json.loads(backup_path.read_text())
    assert data["version"] == 3 and len(data["assumptions"]) == 1 and len(data["overrides"]) == 1

    fresh = browser.new_page(viewport={"width": 1440, "height": 960})
    fresh.goto(url)
    backups(fresh)
    fresh.locator("#importFile").set_input_files(str(backup_path))
    expect(fresh.locator("#status")).to_contain_text("1 条个人假设")
    expect(fresh.locator("#status")).to_contain_text("1 条节点覆写")
    done(fresh)
    recent(fresh)
    expect(fresh.locator('.lnode[data-id="L2"]')).to_contain_text("假设已证伪")

    # 篡改假设标题后再次导入同一 ID 必须整批回滚
    tampered = json.loads(backup_path.read_text())
    tampered["assumptions"][0]["title"] += "（冲突修改）"
    settings(fresh)
    fresh.locator("#importFile").set_input_files({"name": "conflict-v3.json", "mimeType": "application/json",
        "buffer": json.dumps(tampered, ensure_ascii=False).encode()})
    expect(fresh.locator("#status")).to_contain_text("整批恢复已取消")

    # 5. 恢复模型原判后，覆写移除、薄弱环节恢复为 L2
    done(fresh)
    fresh.locator('.lnode[data-id="L2"]').click()
    fresh.get_by_role("button", name="恢复模型原判").click()
    expect(fresh.locator(".lweak")).to_contain_text("L2")
    expect(fresh.locator("#assumptionsView")).not_to_contain_text("待复核")

    browser.close()
    print("PASS · 个人假设库、节点覆写、个人/原判视角切换、证伪反查与 v3 备份冲突回滚")
