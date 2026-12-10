// 预设的机构级投研审核报告模板：接收结构化运行记录，填入各固定版块。
import { h, s, fmtMs, fmtDate, titleOf } from './dom.mjs';
import * as L from './labels.mjs';
import {usageLabel} from './progress.mjs';
import { logicMap } from './logic-map.mjs';
import {reviewHistory} from './validate.mjs';
import {unmatchedLabel,citationCounts} from './citations.mjs';

const scoreColor = v => v == null ? '#828B9C' : v >= 8 ? '#246A52' : v >= 6 ? '#B08D57' : v >= 4 ? '#B46916' : '#A63232';

function bandIndex(score) {
  if (score == null) return -1;
  if (score < 2) return 0;
  if (score < 4) return 1;
  if (score < 6) return 2;
  if (score < 8) return 3;
  if (score < 9) return 4;
  return 5;
}

// 五维雷达图 SVG
function radarChart(dimensions, dimMeta) {
  const cx = 140, cy = 138, R = 74, n = dimMeta.length;
  const pt = (i, ratio) => {
    const a = -Math.PI / 2 + (2 * Math.PI * i) / n;
    return [cx + Math.cos(a) * R * ratio, cy + Math.sin(a) * R * ratio];
  };
  const poly = pts => pts.map(p => p.map(v => v.toFixed(1)).join(',')).join(' ');
  const rings = [0.25, 0.5, 0.75, 1].map(r => s('polygon', { class: 'radar-ring', points: poly(dimMeta.map((_, i) => pt(i, r))) }));
  const axes = dimMeta.map((_, i) => {
    const [x, y] = pt(i, 1);
    return s('line', { class: 'radar-axis', x1: cx, y1: cy, x2: x.toFixed(1), y2: y.toFixed(1) });
  });
  const vals = dimMeta.map(([key]) => {
    const d = dimensions.find(x => x.key === key);
    return d?.status === 'scored' && Number.isFinite(d.score) ? d.score / 10 : null;
  });
  const dataPts = vals.map((v, i) => pt(i, v ?? 0));
  const dots = vals.map((v, i) => {
    const [x, y] = pt(i, v ?? 0);
    return s('circle', { class: v == null ? 'radar-dot na' : 'radar-dot', cx: x.toFixed(1), cy: y.toFixed(1), r: v == null ? 3 : 4 });
  });
  const shortNames = { decision: '决策价值', logic: '逻辑传导', update: '更新机制', pricing: '定价赔率', evidence: '证据质量' };
  const labels = dimMeta.map(([key, name], i) => {
    const [x, y] = pt(i, 1.32);
    const d = dimensions.find(x => x.key === key);
    const valText = d?.status === 'scored' ? String(d.score) : L.dimStatus[d?.status] || '—';
    return s('g', { class: 'radar-lbl' },
      s('text', { x: x.toFixed(1), y: (y - 3).toFixed(1), 'text-anchor': 'middle', class: 'radar-name' }, shortNames[key] || name.slice(0, 4)),
      s('text', { x: x.toFixed(1), y: (y + 11).toFixed(1), 'text-anchor': 'middle', class: 'radar-num' }, valText));
  });
  return s('svg', { class: 'radar-svg', viewBox: '0 0 280 272', role: 'img', 'aria-label': '五维评分分布图' },
    ...rings, ...axes,
    s('polygon', { class: 'radar-area', points: poly(dataPts) }),
    ...dots, ...labels);
}

// Choose one connected path to a conclusion. Truncation keeps adjacent edges intact.
export function mainChain(nodes = []) {
  const byId = new Map(nodes.map(node => [node.id, node]));
  const paths = new Map();
  function endingAt(node) {
    if (paths.has(node.id)) return paths.get(node.id);
    paths.set(node.id, []);
    const parents = (node.from || []).map(id => byId.get(id)).filter(Boolean);
    const best = parents.map(endingAt).sort((a,b) => b.length - a.length || weakness(b) - weakness(a))[0] || [];
    const path = [...best, node];
    paths.set(node.id, path);
    return path;
  }
  function weakness(path) {
    return path.reduce((weight,n) => weight + (n.reliability === 'broken' ? 4 : n.reliability === 'questionable' ? 2 : 0) + Number(n.origin === 'model'),0);
  }
  const conclusions = nodes.filter(n => n.role === 'conclusion');
  const path = (conclusions.length ? conclusions : nodes).map(endingAt)
    .sort((a,b) => b.length - a.length || weakness(b) - weakness(a))[0] || [];
  return path.slice(-5);
}

function createSourceViewer(report, images = []) {
  const textEl = h('div.source-text');
  const noteEl = h('span.source-note.mono');
  const figures = new Map();
  const gallery = images.length ? h('div.source-images', null,
    h('div.source-images-head', null, h('strong', null, `附带图片（${images.length} 张）`), h('span.fine', null, '点击图片可新开缩放对照')),
    h('div.source-fig-list', null, images.map((img, i) => {
      const fig = h('figure.source-fig', {dataset:{imageIndex:String(i)}},
        h('figcaption', null, h('span.mono.fig-tag', null, '图' + (i + 1)), ' ', img.name || ('附图 ' + (i + 1))),
        h('img', {src: img.dataUrl, alt: img.name || ('图' + (i + 1)), onclick: () => {
          const dialog = document.querySelector('#previewDialog');
          const previewImg = document.querySelector('#previewImage');
          const title = document.querySelector('#previewTitle');
          const zoom = document.querySelector('#previewZoom');
          if (dialog && previewImg) {
            if (title) title.textContent = `图${i + 1} · ${img.name || '附图'}`;
            if (zoom) zoom.value = 'fit';
            previewImg.src = img.dataUrl;
            dialog.showModal();
          }
        }}));
      figures.set(i, fig);
      return fig;
    }))) : null;
  const box = h('dialog.drawer.source-panel', {id:'sec-source', 'aria-labelledby':'sourceTitle'},
    h('header.dialog-head', null, h('h2', {id:'sourceTitle'}, images.length ? '原文与附图对照' : '原文对照'),
      h('button.btn-ghost.btn-sm', {type:'button', onclick:() => box.close()}, '关闭')),
    h('div.source-tools', null, noteEl, h('button.link-btn', {type:'button', onclick:() => renderText(null)}, '清除高亮')),
    gallery,
    report.trim() ? textEl : null);
  function renderText(loc) {
    figures.forEach(f => f.classList.remove('active-image'));
    textEl.replaceChildren();
    if (!loc) {
      const parts = [];
      if (report.length) parts.push(`原文共 ${report.length} 字符`);
      if (images.length) parts.push(`附图 ${images.length} 张`);
      noteEl.textContent = (parts.join(' · ') || '无正文文本') + ' · 点击已核验引文即可定位';
      textEl.textContent = report;
      return;
    }
    if (loc.repairType === 'image') {
      textEl.textContent = report;
      const fig = figures.get(loc.imageIndex);
      noteEl.textContent = `图片引证 · ${loc.imageLabel || ('图' + (loc.imageIndex + 1))} · 请对照下方原图核验`;
      if (fig) {
        fig.classList.add('active-image');
        requestAnimationFrame(() => fig.scrollIntoView({behavior:'instant', block:'center'}));
      }
      return;
    }
    const {start, end} = loc;
    const pageLabel = loc.pageStart ? (loc.crossPage ? `第 ${loc.pageStart}–${loc.pageEnd} 页 · ` : `第 ${loc.pageStart} 页 · `) : '';
    noteEl.textContent = pageLabel + `UTF-16 区间 [${start}, ${end}) · 长度 ${end - start} 字符`;
    const mark = h('mark.source-mark', null, report.slice(start, end));
    textEl.append(report.slice(0, start), mark, report.slice(end));
    requestAnimationFrame(() => mark.scrollIntoView({behavior:'instant',block:'center'}));
  }
  function highlight(q) {
    if (!box.open) box.showModal();
    renderText(q);
  }
  renderText(null);
  return { box, highlight };
}

export function renderReport(run, {
  isPreview = false,
  onResume,
  onRetryQuick,
  developer = false,
  progress = null,
  onExitPreview,
  onReuse,
  onDownload,
  candidateActions,
  canResume = false,
  historicalSource = false,
  busy = false,
  overrides = [],
  assumptions = [],
  onOverride,
  onClearOverride,
  onOpenAssumption,
  focusNodeId = null,
  mapState = null,
} = {}) {
  run = reviewHistory(run);
  const root = h('div.dossier');
  const completed = run.status === 'complete';
  const verdict = run.attempts.find(a => ['judge', 'quick'].includes(a.stage) && a.status === 'ok');
  const curate = run.attempts.find(a => ['curator', 'quick'].includes(a.stage) && a.status === 'ok');
  const source = createSourceViewer(run.report, run.images || []);
  root.showSource = source.highlight;
  const quoteBox = (attempt,path,label = '原文引证') => {
    const missing = attempt.checked.unmatchedQuotes.find(l=>l.path === path);
    if (missing) return h('blockquote.qbox.quote-warning',{title:path+' · '+missing.reason},
      h('strong',null,unmatchedLabel),h('p',null,'模型返回 · '+missing.quote));
    const loc = attempt.checked.locations.find(l=>l.path === path);
    if (!loc) throw Error('缺少引文检查记录 · '+path);
    const isImage = loc.repairType === 'image';
    const text = isImage ? loc.quote : '「' + run.report.slice(loc.start,loc.end) + '」';
    const tag = isImage
      ? `图片引证 · ${loc.imageLabel} · 点击查看原图`
      : label + (loc.repaired ? ' · 排版对齐' : '') + ' · 点击定位';
    return h('blockquote.qbox',{
      class: isImage ? 'qbox-image' : '',
      role:'button',tabindex:0,dataset:{citationPath:path},title:isImage ? '点击在右侧查看对应原图' : '点击在原文中定位此句',
      onclick:()=>source.highlight(loc),
      onkeydown:e=>{ if (['Enter',' '].includes(e.key)) { e.preventDefault(); source.highlight(loc); } },
    },h('span.qbox-tag.mono',null,tag),
      h('p',null,text));
  };

  const totalMs = run.attempts.reduce((sum, a) => sum + (a.elapsedMs || 0), 0);
  const actualModels = [...new Set(run.attempts.map(a => a.actualModel || a.model).filter(Boolean))];
  const button = (label, action, cls = 'btn-ghost btn-sm') => h('button', {type:'button', class:cls, onclick:action}, label);
  const more = h('details.report-more', null, h('summary.btn-ghost.btn-sm', null,'更多'),
    h('div.more-body', null,
      onReuse && !historicalSource ? button('用此原文新建审核', onReuse) : null,
      isPreview ? button('退出预览', onExitPreview) : null,
      h('p', null,'模型 · ' + (actualModels.join(' / ') || Object.values(run.models || {}).join(' / ') || '—')),
      h('p', null,'耗时 · ' + fmtMs(totalMs)), h('p', null,'Token · ' + usageLabel(run.attempts)),
      run.documentSource?.summary ? h('p', null,run.documentSource.summary) : null,
      developer ? h('p.meta-chip',null,run.promptVersion + ' · ' + run.rubric.version) : null));
  root.append(h('header.dossier-head', null,
    h('div', null,h('h1.dossier-title', {tabindex:-1},run.documentSource?.name || titleOf(run.report) || (run.images?.length ? `附图审阅（${run.images.length} 张）` : '审阅报告')),
      h('div.dh-sub', null, fmtDate(run.createdAt,true), ' · ', L.modeNames[run.mode],
        run.images?.length ? ` · 含 ${run.images.length} 张多模态附图` : null,
        isPreview ? h('span.pill-demo',null,run.provider === 'mock' ? '示例预览 · 模拟数据' : '文件预览 · 只读') : null)),
    h('div.read-actions', null, button(run.images?.length ? '原文与附图' : '原文对照', () => source.highlight(null)), button('导出', onDownload), more)));
  // 未完成状态提示（严禁将未完成流程伪装成完整审核）
  if (progress) root.append(progress);
  else if (!completed || !verdict) {
    const failed = [...run.attempts].reverse().find(a => a.status === 'failed' || a.status === 'interrupted');
    root.append(h('section.rcard.incomplete-card', null,
      h('span.eyebrow.mono', null, '未完成记录'),
      h('h3', null, '本次审核尚未完成，暂不出具完整裁决'),
      h('p', null, failed
        ? `中断于「${(L.stageInfo[failed.stage] || [failed.stage])[0]}」：${failed.error || '未收到结果'}`
        : '所有必需阶段完成并通过引文与结构校验后，将在此生成完整审核报告。'),
      canResume && onResume ? h('button.btn-gold.resume-stage', { type: 'button', disabled: busy, onclick: onResume }, run.mode === 'quick' ? '重新运行快速审核' : '继续未完成阶段') : null,
      !canResume && run.mode === 'quick' && onRetryQuick ? button('重新运行快速审核',onRetryQuick,'btn-gold') :
        !canResume && onReuse ? button('用此原文新建审核', onReuse) : null));
  }

  if (historicalSource) root.append(h('p.fine', null,
    '此记录的模型来源只供查阅。', completed && onReuse ? button('用此原文新建审核', onReuse) : null));

  // —— 2. 完整审核正文（严格按预设模板填入结构化字段） ——
  if (completed && verdict) {
    const out = verdict.output;
    const checked = verdict.checked;
    const counts = (curate ?? verdict).checked.reportCounts;
    const countsLine = c => '已核验 '+c.verified+'/'+c.total+' 条引文，'+c.unmatched+' 条需人工核对';
    const detail = c => '精确 '+c.exact+' · 排版对齐 '+c.repaired+' · 重复字段 '+c.duplicates;
    root.append(h('div.citation-summary',null,h('strong',null,countsLine(counts)),h('span',null,detail(counts))));
    if (run.mode === 'deep') {
      const debate = citationCounts(run.attempts.filter(a=>a.status === 'ok' && !a.checked.reportCounts).map(a=>a.checked),run.report);
      root.append(h('p.fine',null,'辩论阶段 · '+countsLine(debate)+' · '+detail(debate)));
    }
    const contribs = out.findings.filter(x => x.kind === 'valuable_contribution');
    const issues = out.findings.filter(x => x.kind !== 'valuable_contribution');
    const sevOrder = { critical: 0, major: 1, moderate: 2, minor: 3 };
    issues.sort((a, b) => (sevOrder[a.materiality] ?? 9) - (sevOrder[b.materiality] ?? 9));

    const tabLabels = ['逻辑与疑点拆解','评分与对抗详情','知识与观点提取'];
    const panels = tabLabels.map((_,i) =>
      h('section.tab-panel', {id:'report-panel-' + i,role:'tabpanel','aria-labelledby':'report-tab-' + i}));
    const tabs = h('nav.read-tabs', {role:'tablist','aria-label':'报告内容'});
    function activate(i) {
      panels.forEach((panel,j) => {
        panel.hidden = i !== j;
        tabs.children[j].setAttribute('aria-selected',String(i === j));
        tabs.children[j].tabIndex = i === j ? 0 : -1;
      });
    }
    tabLabels.forEach((label,i) => tabs.append(
      h('button', {type:'button',role:'tab',id:'report-tab-' + i,'aria-controls':panels[i].id,onclick:() => activate(i),
        onkeydown:e => {
          const next = {ArrowRight:(i+1)%3,ArrowLeft:(i+2)%3,Home:0,End:2}[e.key];
          if (next != null) { e.preventDefault(); activate(next); tabs.children[next].focus(); }
        }},label)));
    function jump(i, selector) {
      activate(i);
      const target = panels[i].querySelector(selector);
      target?.scrollIntoView({block:'center'});
      if (target) { target.tabIndex = -1; target.focus({preventScroll:true}); }
    }
    const brief = out.brief;
    const bIdx = bandIndex(checked.overall);
    const candidates = curate?.output?.candidates || [];
    const jumpToNode = id => {
      activate(0);
      root.selectLogicNode?.(id);
      jump(0, '.linspect');
    };
    const jumpToFinding = fid => {
      const selector = '#finding-' + CSS.escape(fid);
      const row = panels[0].querySelector(selector);
      if (row) row.open = true;
      jump(0, selector);
    };
    const hasGuide = Array.isArray(brief?.common_sense) || Array.isArray(brief?.counter_intuitive);
    const commonItems = brief?.common_sense || [];
    const counterItems = brief?.counter_intuitive || [];
    const weakCount = issues.filter(f => ['confirmed_defect','potential_weakness'].includes(f.kind)).length;

    // —— 首屏核心：速读导览卡（先读懂文章讲什么 + 常识/反常识对照，再决定是否细看逻辑） ——
    const guideCard = h('section.rcard.guide-card', {id:'sec-brief'},
      h('div.tldr-block', null,
        h('span.eyebrow.mono', null, 'SPEED READ · 一两句话读懂这篇在讲什么'),
        h('h2.tldr-text', null, brief?.tldr || brief?.thesis || out.author_theses?.[0]?.assessment || '历史审核记录'),
        brief ? h('div.guide-meta', null,
          h('div.gm-item', null, h('span.gm-label', null, '核心问题'), h('span', null, brief.question)),
          h('div.gm-item', null, h('span.gm-label', null, '作者立场'), h('span', null, brief.stance)),
          brief.tldr && brief.thesis && brief.thesis !== brief.tldr
            ? h('div.gm-item', null, h('span.gm-label', null, '核心论点'), h('span', null, brief.thesis)) : null) : null,
        brief ? quoteBox(verdict, 'brief.quote', '核心结论原文') : null),

      hasGuide ? h('div.guide-split', null,
        h('div.guide-col.guide-common', null,
          h('div.gc-head', null,
            h('div', null,
              h('span.eyebrow.mono', null, 'ALIGNED WITH COMMON SENSE'),
              h('h3', null, '与常识一致 · 基础脉络')),
            h('span.count-badge.mono', null, String(commonItems.length))),
          h('p.fine.gc-desc', null, '先锚定文章里符合基本常识、站得住脚的背景与铺垫'),
          commonItems.length ? h('ul.guide-list', null, commonItems.map(item =>
            h('li.guide-item', null,
              h('p.gi-point', null, item.point),
              item.logicIds?.length ? h('div.guide-jumps', null, item.logicIds.map(id =>
                button('定位 ' + id, () => jumpToNode(id), 'jump-chip mono'))) : null)))
            : h('p.empty-sm', null, '本文以反直觉论断或局部观察为主，未单列常规常识铺垫。')),

        h('div.guide-col.guide-counter', null,
          h('div.gc-head', null,
            h('div', null,
              h('span.eyebrow.mono', null, 'COUNTER-INTUITIVE & RED FLAGS'),
              h('h3', null, '违背常识 · 洞见与警报')),
            h('span.count-badge.mono', null, String(counterItems.length))),
          h('p.fine.gc-desc', null, '区分「值得细看的反共识洞见」与「违背常理的可疑跳跃」'),
          counterItems.length ? h('ul.guide-list', null, counterItems.map(item =>
            h('li.guide-item', {class: 'ci-' + item.kind},
              h('div.gi-top', null,
                h('span.ci-badge', {class: 'ci-' + item.kind}, item.kind === 'insight' ? '反共识洞见 · 值得细看' : '违背常理 · 需警惕'),
                h('strong.gi-point', null, item.point)),
              h('p.gi-why', null, item.why),
              (item.logicIds?.length || item.findingIds?.length) ? h('div.guide-jumps', null,
                (item.logicIds || []).map(id => button('看推导 ' + id, () => jumpToNode(id), 'jump-chip mono')),
                (item.findingIds || []).map(fid => button('看疑点 ' + fid, () => jumpToFinding(fid), 'jump-chip jump-finding mono'))) : null)))
            : h('p.empty-sm', null, '本文整体处于常规认知框架内，未发现显著违背常识的论断或跳跃。')))
        : h('p.fine.legacy-guide-note', null, '此历史记录由旧版引擎生成，暂不含「常识 / 反常识」速读对照；可在右上角「更多 → 用此原文新建审核」重新生成。'),

      h('div.guide-verdict-bar', null,
        h('div.verdict-main', null,
          h('span.eyebrow', null, '审阅定性 · 值不值得回头细看'),
          h('p.verdict-bottom', null, brief?.bottom_line || '此记录未包含审阅定性。')),
        h('div.verdict-score', null,
          h('strong', null, checked.overall == null ? '—' : checked.overall.toFixed(1)), ' / 10',
          h('small', null, run.rubric.bands[bIdx] || L.dimStatus[checked.status])),
        h('div.verdict-counts', null,
          out.logic?.length ? button('↓ 细看推导逻辑图（' + out.logic.length + ' 环）', () => jump(0, '#sec-logic'), 'btn-gold-outline btn-xs') : null,
          button('研究贡献 ' + contribs.length, () => jump(0,'.pillar-contrib'),'link-btn'),
          button('疑点与断裂 ' + weakCount, () => jump(0,'.pillar-issues'),'link-btn'),
          button('可沉淀观点 ' + candidates.length, () => jump(2,'#sec-knowledge'),'link-btn'))));

    root.append(guideCard);
    const chain = mainChain(out.logic);
    if (chain.length || out.author_theses?.length) {
      root.append(h('section.rcard.framework',null,
        h('div.fw-head', null, h('h3', null, '主干推导骨架'),
          h('span.fine', null, '点击任意环节直接定位到下方推导图与依据')),
        chain.length ? h('div.main-chain',null,chain.map(n => button(n.id + (n.origin === 'model' ? ' · 模型补出前提' : '') + ' · ' + n.claim, () => {
          jumpToNode(n.id);
        },'chain-node r-' + n.reliability + (n.origin === 'model' ? ' inferred' : '')))) : null,
        out.author_theses?.length ? h('details.fw-theses',null,h('summary',null,`展开作者逐条判断（${out.author_theses.length} 条）`),out.author_theses.map((a,i) =>
          h('div',null,h('p',null,a.assessment),quoteBox(verdict,'author_theses['+i+'].quote')))) : null));
    }
    root.append(tabs,...panels);
    activate(0);
    // 版块 B：核心推导逻辑与逐环审查
    if (out.logic?.length) {
      const mapEl = logicMap(out.logic, {
        findings: out.findings,
        quote: id => quoteBox(verdict,'logic['+out.logic.findIndex(n=>n.id===id)+'].quote'),
        overrides,
        assumptions,
        onOverride,
        onClearOverride,
        onOpenAssumption,
        isPreview,
        initialSelected: focusNodeId,
        initialState: mapState,
      });
      root.selectLogicNode = id => mapEl.selectNode?.(id);
      panels[0].append(h('section.rcard', { id: 'sec-logic' },
        h('div.sec-head', null,
          h('div', null, h('span.eyebrow.mono', null, 'LOGIC TOPOLOGY & LINK AUDIT'), h('h2', null, '核心推导逻辑与逐环可靠性审查')),
          h('span.fine', null, '允许并列链条与条件分支 · 支持个人假设覆写与原判对照')),
        mapEl));
    }

    function findingsCard(title, rows, cls) {
      return h('section.rcard.' + cls, null,h('h3',null,title),
        rows.length ? rows.sort((a,b) => (sevOrder[a.materiality] ?? 9) - (sevOrder[b.materiality] ?? 9)).map(f => {
          const nodes = (out.logic || []).filter(n => n.findingIds.includes(f.id));
          return h('details.finding-row', {id:'finding-' + f.id},
            h('summary',null,h('span.kind-tag',null,L.kinds[f.kind]?.[0]), ' ', f.assessment,
              f.materiality ? h('small',null,L.materiality[f.materiality]?.[0]) : null),
            h('p',null,f.impact),quoteBox(verdict,'findings['+out.findings.indexOf(f)+'].quote'),nodes.map(n => button('定位 ' + n.id,() => {
              root.selectLogicNode(n.id); jump(0,'.linspect');
            })));
        }) : h('p.empty',null,'本次未列出相关条目。'));
    }
    panels[0].append(h('div.pillars',{id:'sec-findings'},findingsCard('研究贡献',contribs,'pillar-contrib'),
      findingsCard('审核发现与缺陷分级',issues,'pillar-issues')));
    root.addEventListener('click',e => {
      const link = e.target.closest('a[href^="#finding-"]');
      if (!link) return;
      e.preventDefault();
      const selector = '#' + CSS.escape(link.hash.slice(1));
      const row = panels[0].querySelector(selector);
      if (row) { row.open = true; jump(0,selector); }
    });
    // 版块 D：五维评分与锚点（保留回归测试所需标题格式「综合评分 · ...」）
    const scoreHeadingText = '综合评分 · ' + (checked.overall ?? '无法给出') + '（' + (L.dimStatus[checked.status] || checked.status) + '）';
    const dimRows = run.rubric.dimensions.map(([id, name, baseW, anchor]) => {
      const d = out.dimensions.find(x => x.key === id);
      const eff = checked.effectiveWeights.find(x => x.key === id)?.weight;
      const scored = d.status === 'scored';
      const pct = scored ? Math.max(0, Math.min(100, d.score * 10)) : 0;
      return h('details.dim-card', { class: 'ds-' + d.status },
        h('summary.dim-top', null,
          h('div', null,
            h('span.dim-name', null, name),
            h('span.dim-anchor', null, anchor)),
          h('div.dim-right', null,
            h('span.dim-score.mono', { style: scored ? `color:${scoreColor(d.score)}` : '' }, scored ? d.score.toFixed(1) : L.dimStatus[d.status]),
            h('span.dim-w.mono', null, eff ? `有效权重 ${(eff * 100).toFixed(1)}%` : `基准权重 ${baseW}%`))),
        h('div.dim-bar', null, h('i', { style: `width:${pct}%;background:${scored ? scoreColor(d.score) : '#D5D0C5'}` })),
        h('p.dim-reason', null, d.reason),
        d.findingIds.length ? h('div.dim-refs', null, h('span.mono', null, '关联发现'),
          d.findingIds.map(fid => h('a.ref-chip.mono', { href: '#finding-' + fid }, fid))) : null,
        d.quotes.length ? h('div.dim-quotes', null, d.quotes.map((_,j) => quoteBox(verdict,'dimensions['+out.dimensions.indexOf(d)+'].quotes['+j+']','评分依据'))) : null);
    });

    const bandStrip = h('div.bands', null, run.rubric.bands.map((text, i) =>
      h('div.band-item', { class: i === bIdx ? 'active' : '' }, text)));

    panels[1].append(h('section.rcard', { id: 'sec-scores' },
      h('div.sec-head', null,
        h('div', null, h('span.eyebrow.mono', null, 'MULTI-DIMENSIONAL RUBRIC'), h('h3', null, scoreHeadingText)),
        h('span.fine', null, '评分仅为辅助工具，不自动决定知识取舍')),
      h('div.score-layout', null,
        h('div.radar-wrap', null, radarChart(out.dimensions, run.rubric.dimensions), h('details',null,h('summary',null,'六档评分标准'),bandStrip)),
        h('div.dim-list', null, dimRows))));

    // 版块 E：保留的分歧
    panels[1].prepend(h('section.rcard.disagree-card', null,
      h('div.sec-head', null,
        h('div', null, h('span.eyebrow.mono', null, 'UNRESOLVED DISAGREEMENTS'), h('h3', null, '保留的分歧')),
        h('span.fine', null, '不强求达成虚假共识')),
      out.disagreements.length
        ? h('ul.disagree-list', null, out.disagreements.map(d => h('li', null, d)))
        : h('p.empty', null, '本次未列出未决分歧。')));

    // 版块 F：深度对抗实录（仅 deep 模式）
    if (run.mode === 'deep') {
      const getOk = st => run.attempts.find(a => a.stage === st && a.status === 'ok');
      const adv = getOk('advocate'), cha = getOk('challenger'), advR = getOk('advocate_reply'), chaR = getOk('challenger_reply');
      const colCard = (title, tag, cls, attempt, isReply) => {
        const key = isReply ? 'responses' : 'claims';
        const items = attempt?.output[key];
        return h('div.debate-col', { class: cls },
        h('div.dc-head', null, h('span.mono', null, tag), h('h4', null, title)),
        items?.length ? items.map((it,i) => h('div.dc-item', null,
          isReply ? h('span.pos-tag', { class: 'p-' + it.position }, L.positions[it.position] || it.position) : null,
          h('p', null, it.assessment),
          quoteBox(attempt,key+'['+i+'].quote')))
          : h('p.empty', null, '本阶段未列出条目。'));
      };

      panels[1].append(h('section.rcard', { id: 'sec-debate' },
        h('div.sec-head', null,
          h('div', null, h('span.eyebrow.mono', null, 'ADVERSARIAL TRANSCRIPT'), h('h2', null, '对抗实录 · 独立盲审与交叉质询')),
          h('span.fine', null, '首轮完全隔离，次轮交换回应')),
        h('details.debate-round', null,
          h('summary.round-lbl.mono', null, 'ROUND 01 · 独立盲审（互不可见）'),
          h('div.debate-grid', null,
            colCard('研究辩护者', 'ADVOCATE', 'side-adv', adv, false),
            colCard('红队挑战者', 'CHALLENGER', 'side-cha', cha, false))),
        h('details.debate-round', null,
          h('summary.round-lbl.mono', null, 'ROUND 02 · 交叉回应与立场修正'),
          h('div.debate-grid', null,
            colCard('辩护者回应', 'ADVOCATE REPLY', 'side-adv', advR, true),
            colCard('挑战者回应', 'CHALLENGER REPLY', 'side-cha', chaR, true)))));
    }

    // 版块 G：待选择的知识候选（严格区分作者明示条件与模型补充）
    panels[2].append(h('section.rcard', { id: 'sec-knowledge' },
      h('div.sec-head', null,
        h('div', null, h('span.eyebrow.mono', null, 'KNOWLEDGE CANDIDATES'), h('h3', null, '本次提取的观点与方法')),
        h('span.fine', null, isPreview ? '当前为只读预览。' : '采纳后可在收藏与跟踪中查看。')),
      candidates.length ? h('div.kgrid', null, candidates.map((c, index) => h('article.kcard', null,
        h('div.kc-top', null,
          h('span.ktype-tag', null, L.candidateTypes[c.type] || c.type),
          h('span.mono.kc-code', null, c.type)),
        h('p.kc-claim', null, c.claim),
        quoteBox(curate,'candidates['+index+'].quote','作者原文'),
        h('div.kc-split', null,
          h('div.kc-box.author', null,
            h('span.mono', null, '作者明示条件（原文）'),
            c.conditions.length ? h('ul', null, c.conditions.map((_,j) => h('li',null,quoteBox(curate,'candidates['+index+'].conditions['+j+']','明示条件')))) : h('p.empty-sm', null, '未列出')),
          h('div.kc-box.model', null,
            h('span.mono', null, '模型补充条件 / 解释（非作者表述）'),
            c.inferences.length ? h('ul', null, c.inferences.map(x => h('li', null, x))) : h('p.empty-sm', null, '无'))),
        candidateActions?.(c, index))))
        : h('p.empty', null, '本次未提取知识候选。')));
  }

  // —— 3. 原文对照区 ——
  root.append(source.box);

  // —— 4. 阶段执行审计轨迹与原始 JSON ——
  if (!developer) return root;
  const trace = h('section.rcard.trace-card', null,
    h('div.sec-head', null,
      h('div', null, h('span.eyebrow.mono', null, 'EXECUTION AUDIT TRAIL'), h('h3', null, '阶段调用轨迹与原始输出')),
      h('span.fine', null, `共 ${run.attempts.length} 次尝试`)),
    run.attempts.length ? run.attempts.map((a, idx) => {
      const [label] = L.stageInfo[a.stage] || [a.stage];
      const rawVisible = completed || !['quick','judge'].includes(a.stage);
      return h('details.attempt-row', { class: 'st-' + a.status },
        h('summary', null,
          h('span.mono.at-idx', null, '#' + (idx + 1)),
          h('span.at-stage', null, label),
          h('span.at-st', { class: 'st-' + a.status }, L.attemptStatus[a.status] || a.status),
          h('span.mono.at-meta', null, [a.actualModel || a.model, a.elapsedMs != null ? fmtMs(a.elapsedMs) : '—', usageLabel([a])].filter(Boolean).join(' · '))),
        a.error ? h('p.at-err', null, '错误：' + a.error) : null,
        a.status === 'failed' && Object.hasOwn(a, 'rawOutput')
          ? h('div', null, h('p.fine', null, '未通过校验的模型原始返回'), h('pre.json-pre', null, JSON.stringify(a.rawOutput, null, 2)))
          : rawVisible ? h('pre.json-pre', null, JSON.stringify(a, null, 2)) : null);
    }) : h('p.empty', null, '尚未产生模型调用记录。'));
  more.lastElementChild.append(trace, h('details',null,h('summary',null,'完整审核 JSON'),h('pre.json-pre',null,JSON.stringify(run,null,2))));

  return root;
}
