// 推导逻辑图：分层 DAG 布局 + SVG 连线 + 环节检查器 + 个人假设覆写视角 + 逐环审查列表。
import { h, s, fmtDate } from './dom.mjs';
import * as L from './labels.mjs';
import { applyOverrides, assumptionStateLabels } from './assumptions.mjs';

const colors = { solid: '#2F7A5B', plausible: '#4A78A8', unverified: '#868B94', questionable: '#C17A1A', broken: '#B23B3B' };
const rank = r => L.reliabilityOrder.indexOf(r);
const relOf = n => n.effectiveReliability || n.reliability;

export function analyze(nodes) {
  const byId = new Map(nodes.map(n => [n.id, n]));
  const children = new Map(nodes.map(n => [n.id, []]));
  nodes.forEach(n => n.from.forEach(p => children.get(p)?.push(n.id)));
  const reach = (id, dir, acc = new Set()) => {
    for (const x of dir === 'up' ? byId.get(id).from : children.get(id)) if (!acc.has(x)) { acc.add(x); reach(x, dir, acc); }
    return acc;
  };
  const counts = Object.fromEntries(L.reliabilityOrder.map(k => [k, 0]));
  nodes.forEach(n => counts[relOf(n)]++);
  const feedsConclusion = n => n.role === 'conclusion' || [...reach(n.id, 'down')].some(id => byId.get(id).role === 'conclusion');
  const weak = nodes.filter(n => ['broken', 'questionable'].includes(relOf(n)) && feedsConclusion(n))
    .sort((a, b) => rank(relOf(b)) - rank(relOf(a)));
  const hidden = nodes.filter(n => n.origin === 'model');
  const conclusions = nodes.filter(n => n.role === 'conclusion');
  return { byId, children, reach, counts, weak, hidden, conclusions };
}

function layout(nodes, A) {
  const lvl = new Map();
  const depth = id => {
    if (lvl.has(id)) return lvl.get(id);
    const n = A.byId.get(id);
    const d = n.from.length ? 1 + Math.max(...n.from.map(depth)) : 0;
    lvl.set(id, d);
    return d;
  };
  nodes.forEach(n => depth(n.id));
  let max = Math.max(0, ...lvl.values());
  if (max === 0 && nodes.some(n => n.role !== 'conclusion') && nodes.some(n => n.role === 'conclusion')) max = 1;
  // 汇点（尤其是结论）对齐到最右列，便于从左到右阅读。
  nodes.forEach(n => { if (!A.children.get(n.id).length && (n.from.length || n.role === 'conclusion')) lvl.set(n.id, max); });
  const cols = Array.from({ length: max + 1 }, () => []);
  nodes.forEach(n => cols[lvl.get(n.id)].push(n));
  const pos = new Map();
  const index = () => cols.forEach(c => c.forEach((n, i) => pos.set(n.id, (i + 0.5) / c.length)));
  const bary = (n, ids) => ids.length ? ids.reduce((sum, id) => sum + pos.get(id), 0) / ids.length : pos.get(n.id);
  index();
  for (let k = 0; k < 3; k++) {
    for (let c = 1; c <= max; c++) { cols[c].sort((a, b) => bary(a, a.from) - bary(b, b.from)); index(); }
    for (let c = max - 1; c >= 0; c--) { cols[c].sort((a, b) => bary(a, A.children.get(a.id)) - bary(b, A.children.get(b.id))); index(); }
  }
  return cols.filter(c => c.length);
}

const short = (t, n = 16) => t.length > n ? t.slice(0, n) + '…' : t;

export function logicMap(rawNodes, {
  findings = [],
  quote,
  overrides = [],
  assumptions = [],
  onOverride,
  onClearOverride,
  onOpenAssumption,
  isPreview = false,
  initialSelected = null,
  initialState = null,
} = {}) {
  const uid = 'lm' + Math.random().toString(36).slice(2, 8);
  const root = h('div.lmap');
  let viewMode = initialState?.viewMode || 'personal';
  let selected = initialSelected || initialState?.selected;
  let display = initialState?.display || 'map';
  let weakOnly = initialState?.weakOnly || false;
  root.viewState = () => ({viewMode, selected, display, weakOnly});
  let observer = null;
  let selectFn = () => {};

  const relBadge = r => h('span.rel-badge', { class: 'r-' + r }, h('i.rel-dot'), L.reliability[r][0]);

  function overrideTag(n) {
    if (!n.isOverridden) return null;
    if (n.assumptionAlert === 'falsified') return h('span.tag-override.alert-falsified', null, '⚠ 假设已证伪');
    if (n.assumptionAlert === 'uncertain') return h('span.tag-override.alert-uncertain', null, '⚠ 假设待复核');
    return h('span.tag-override', null, '个人覆写');
  }

  function renderMap() {
    observer?.disconnect();
    observer = null;
    const nodes = applyOverrides(rawNodes, overrides, assumptions, viewMode);
    const A = analyze(nodes);
    const cols = layout(nodes, A);
    const cards = new Map();
    const overrideCount = overrides.filter(o => A.byId.has(o.nodeId)).length;
    const alertCount = applyOverrides(rawNodes, overrides, assumptions, 'personal')
      .filter(n => n.assumptionAlert === 'falsified' || n.assumptionAlert === 'uncertain').length;

    if (!selected || !A.byId.has(selected)) {
      selected = (A.weak[0] ?? A.conclusions[0] ?? nodes[0]).id;
    }

    const chip = n => h('button.chip', { type: 'button', class: 'r-' + relOf(n), onclick: () => select(n.id) },
      h('i.rel-dot'), n.id + ' ' + short(n.claim));

    // —— 视角切换栏 ——
    const modeBar = h('div.lmode-bar', null,
      h('div.lmode-tabs', { role: 'group', 'aria-label': '推导图视角切换' },
        h('button.lmode-btn', {
          type: 'button',
          'aria-pressed': String(viewMode === 'personal'),
          class: viewMode === 'personal' ? 'active' : '',
          onclick: () => { if (viewMode !== 'personal') { viewMode = 'personal'; renderMap(); } },
        }, overrideCount ? `个人假设视角（已覆写 ${overrideCount} 环）` : '个人假设视角'),
        h('button.lmode-btn', {
          type: 'button',
          'aria-pressed': String(viewMode === 'model'),
          class: viewMode === 'model' ? 'active' : '',
          onclick: () => { if (viewMode !== 'model') { viewMode = 'model'; renderMap(); } },
        }, '模型原判视角')),
      h('div.lmode-info', null,
        alertCount ? h('span.lmode-alert', null, `⚠ ${alertCount} 处覆写所引假设已证伪或待复核`) : null,
        h('span.fine', null, viewMode === 'personal' && overrideCount
          ? '当前按个人覆写重算链路与结论健康度，不改动模型原始评分。'
          : '点击任意节点可用个人假设覆写评级，不改动模型原判。')));

    // —— 概览 ——
    const total = nodes.length;
    const bar = h('div.lsum-bar', null, L.reliabilityOrder.filter(k => A.counts[k]).map(k =>
      h('i', { class: 'r-' + k, style: `flex:${A.counts[k]}`, title: `${L.reliability[k][0]} ${A.counts[k]}` })));
    const legend = h('div.lsum-legend', null, L.reliabilityOrder.map(k =>
      h('span', { class: 'r-' + k + (A.counts[k] ? '' : ' zero'), title: L.reliability[k][1] }, h('i.rel-dot'), L.reliability[k][0], h('b.mono', null, String(A.counts[k])))));
    const summary = h('div.lsummary', null,
      h('div.lsum-top', null,
        h('div.lsum-total', null, h('b.mono', null, String(total)), h('span', null, '个推导环节')),
        h('div.lsum-meta', null,
          h('span', null, '结论 ', h('b.mono', null, String(A.conclusions.length))),
          h('span', null, '隐含前提（模型补出） ', h('b.mono', null, String(A.hidden.length))),
          overrideCount ? h('span', null, '个人覆写 ', h('b.mono', null, String(overrideCount))) : null)),
      bar, legend,
      h('div.lsum-guide', null, L.reliabilityOrder.map(k =>
        h('div.lg-row', null, h('span.rel-badge', { class: 'r-' + k }, h('i.rel-dot'), L.reliability[k][0]), h('span', null, L.reliability[k][1])))));

    const health = h('div.lhealth', null, A.conclusions.map(c => {
      const up = [...A.reach(c.id, 'up')].map(id => A.byId.get(id));
      const cRel = relOf(c);
      const worst = up.reduce((w, n) => rank(relOf(n)) > rank(w) ? relOf(n) : w, cRel);
      const doubtful = up.filter(n => rank(relOf(n)) >= rank('questionable')).length;
      return h('div.lhealth-item', { class: 'r-' + cRel, role: 'button', tabindex: 0, onclick: () => select(c.id), onkeydown: e => e.key === 'Enter' && select(c.id) },
        h('div.lh-label.mono', null, 'CONCLUSION · ' + c.id),
        h('p.lh-claim', null, c.claim),
        h('div.lh-foot', null, relBadge(cRel), overrideTag(c),
          h('span.lh-up', null, up.length ? `上游 ${up.length} 环 · ${doubtful ? doubtful + ' 环存疑或不成立' : '无存疑环节'}` : '无上游支撑'),
          worst !== cRel && rank(worst) >= rank('questionable') ? h('span.lh-worst', { class: 'r-' + worst }, '最弱 ' + L.reliability[worst][0]) : null));
    }));

    const weak = A.weak.length ? h('div.lweak', null,
      h('div.lweak-head', null, h('span.mono', null, 'WEAKEST LINKS'), h('b', null, viewMode === 'personal' && overrideCount ? '个人视角下仍需警惕的环节' : '最需要警惕的环节')),
      A.weak.map(n => h('div.lweak-item', { class: 'r-' + relOf(n), role: 'button', tabindex: 0, onclick: () => select(n.id), onkeydown: e => e.key === 'Enter' && select(n.id) },
        h('span.mono.lw-id', null, n.id),
        h('div', null,
          h('p.lw-claim', null, n.claim),
          h('p.lw-reason', null, n.isOverridden && n.override?.note ? `个人说明：${n.override.note}` : n.reason)),
        relBadge(relOf(n)))))
      : h('div.lweak.calm', null, h('div.lweak-head', null, h('span.mono', null, 'WEAKEST LINKS'), h('b', null, viewMode === 'personal' && overrideCount ? '个人视角下未发现通向结论的存疑或断裂环节' : '未发现通向结论的存疑或断裂环节')));

    // —— 图 ——
    const svgEl = s('svg', { class: 'ledges', 'aria-hidden': 'true' });
    const grid = h('div.lgrid', { style: `--cols:${cols.length}` }, svgEl);
    cols.forEach((col, i) => grid.append(h('div.lcol-head.mono', null,
      cols.length === 1 ? '论点' : i === 0 ? '依据 · 事实与前提' : i === cols.length - 1 ? '结论' : `推论 · 第 ${i} 层`)));
    cols.forEach(col => grid.append(h('div.lcol', null, col.map(n => {
      const r = relOf(n);
      const c = h('div.lnode', {
        class: `r-${r} o-${n.origin} role-${n.role}` + (n.isOverridden ? ' overridden' : '') + (n.assumptionAlert ? ' has-alert-' + n.assumptionAlert : ''),
        role: 'button', tabindex: 0, dataset: { id: n.id },
        onclick: () => select(n.id), onkeydown: e => e.key === 'Enter' && select(n.id),
        onmouseenter: () => focus(n.id), onmouseleave: () => focus(selected),
      },
        h('div.lnode-top', null,
          h('span.lnode-id.mono', null, n.id),
          h('span.lnode-role', null, L.nodeRoles[n.role]),
          n.origin === 'model' ? h('span.tag-model', null, '隐含前提') : null,
          overrideTag(n)),
        h('div.lnode-claim', null, n.claim),
        h('div.lnode-foot', null,
          h('i.rel-dot'),
          h('span', null, L.reliability[r][0]),
          n.isOverridden && r !== n.reliability ? h('span.lnode-orig', null, '原判 ' + L.reliability[n.reliability][0]) : null,
          n.findingIds.length ? h('span.lnode-f.mono', null, n.findingIds.join(' ')) : null));
      cards.set(n.id, c);
      return c;
    }))));

    function defs() {
      return s('defs', {}, ...L.reliabilityOrder.map(r => s('marker', { id: `${uid}-${r}`, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' },
        s('path', { d: 'M0,1 L9,5 L0,9 z', fill: colors[r] }))));
    }
    function draw() {
      const g = grid.getBoundingClientRect();
      if (!g.width) return;
      svgEl.setAttribute('width', grid.scrollWidth);
      svgEl.setAttribute('height', grid.scrollHeight);
      svgEl.replaceChildren(defs());
      for (const n of nodes) for (const p of n.from) {
        if (cards.get(p).hidden || cards.get(n.id).hidden) continue;
        const a = cards.get(p).getBoundingClientRect(), b = cards.get(n.id).getBoundingClientRect();
        const x1 = a.right - g.left, y1 = a.top + a.height / 2 - g.top;
        const x2 = b.left - g.left - 2, y2 = b.top + b.height / 2 - g.top;
        const dx = Math.max(28, (x2 - x1) / 2);
        const r = relOf(n);
        svgEl.append(s('path', { d: `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`, class: `ledge r-${r}`,
          'data-from': p, 'data-to': n.id, 'marker-end': `url(#${uid}-${r})` }));
        if (['broken', 'questionable'].includes(r)) {
          const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
          svgEl.append(s('g', { class: `lmark r-${r}`, 'data-from': p, 'data-to': n.id },
            s('circle', { cx: mx, cy: my, r: 8 }),
            s('text', { x: mx, y: my + 3.5, 'text-anchor': 'middle' }, r === 'broken' ? '×' : '?')));
        }
      }
      focus(selected);
    }
    observer = new ResizeObserver(() => draw());
    observer.observe(grid);

    function focus(id) {
      grid.classList.toggle('focusing', !!id);
      if (!id) {
        cards.forEach(c => c.classList.remove('on'));
        svgEl.querySelectorAll('[data-from]').forEach(e => e.classList.remove('on'));
        return;
      }
      const rel = new Set([id, ...A.reach(id, 'up'), ...A.reach(id, 'down')]);
      cards.forEach((c, k) => c.classList.toggle('on', rel.has(k)));
      svgEl.querySelectorAll('[data-from]').forEach(e => e.classList.toggle('on', rel.has(e.dataset.from) && rel.has(e.dataset.to)));
    }

    // —— 检查器 ——
    const inspector = h('aside.linspect', { 'aria-live': 'polite' });
    function renderOverrideBox(n) {
      const rawNode = rawNodes.find(x => x.id === n.id) || n;
      if (n.override) {
        const a = n.assumption;
        const aStatus = a ? assumptionStateLabels[a.status] : (n.override.assumptionId ? '假设已移除' : null);
        return h('div.li-override.has-override', { class: n.assumptionAlert ? 'alert-' + n.assumptionAlert : '' },
          h('div.li-ov-top', null,
            h('span.mono', null, 'PERSONAL OVERRIDE · 个人判断'),
            relBadge(n.override.userReliability)),
          n.assumptionAlert === 'falsified'
            ? h('p.li-ov-warn.as-falsified', null, '⚠ 所引个人假设已标记为「已证伪」，建议复核或恢复模型原判。')
            : n.assumptionAlert === 'uncertain'
              ? h('p.li-ov-warn.as-uncertain', null, '⚠ 所引个人假设当前为「存疑复核中」。')
              : null,
          n.override.assumptionId ? h('div.li-ov-assumption', null,
            h('span.fine', null, '引用个人假设：'),
            a && onOpenAssumption
              ? h('button.link-btn', { type: 'button', onclick: () => onOpenAssumption(a.id) }, a.title)
              : h('span', null, n.override.assumptionTitle || '已引用假设'),
            aStatus ? h('span.as-pill.sm', { class: a ? 'as-' + a.status : '' }, aStatus) : null) : null,
          n.override.note ? h('p.li-ov-note', null, n.override.note) : null,
          h('p.fine', null, `更新于 ${fmtDate(n.override.updatedAt, true)}` + (viewMode === 'model' ? '（当前处于「模型原判视角」，未计入上方链路）' : '')),
          !isPreview && onOverride ? h('div.li-ov-actions', null,
            h('button.btn-gold-outline.btn-xs', { type: 'button', onclick: () => onOverride(rawNode, n.override) }, '编辑覆写'),
            onClearOverride ? h('button.btn-ghost.btn-xs', { type: 'button', onclick: () => onClearOverride(rawNode) }, '恢复模型原判') : null) : null);
      }
      return h('div.li-override', null,
        h('div.li-ov-top', null, h('span.mono', null, 'PERSONAL OVERRIDE · 个人假设覆写')),
        !isPreview && onOverride
          ? h('div.li-ov-actions', null,
            h('button.btn-gold-outline.btn-sm', { type: 'button', onclick: () => onOverride(rawNode, null) }, '用个人假设覆盖此环'))
          : h('p.fine', null, '离线只读预览不支持保存个人覆写。'));
    }

    function renderInspector(id) {
      const n = A.byId.get(id);
      const parents = n.from.map(x => A.byId.get(x));
      const kids = A.children.get(id).map(x => A.byId.get(x));
      const linked = findings.filter(f => n.findingIds.includes(f.id));
      inspector.replaceChildren(...[
        h('div.li-eyebrow.mono', null, 'INSPECT · ' + n.id),
        h('div.li-head', null, h('span.li-role', null, L.nodeRoles[n.role]),
          h('span.li-origin', { class: n.origin === 'model' ? 'model' : '' }, n.origin === 'model' ? '模型补出' : '作者原文')),
        h('p.li-claim', null, n.claim),
        h('div.li-rel', { class: 'r-' + n.reliability },
          h('div.li-rel-top', null,
            h('span.mono.fine', null, '模型原判'),
            relBadge(n.reliability),
            h('span.li-scope', null, n.from.length ? '评价：由前提推出这一步' : '评价：事实或前提本身')),
          h('p', null, n.reason)),
        renderOverrideBox(n),
        n.origin === 'author' ? quote(n.id) : h('p.li-model', null, '作者没有写出这一前提，但推导成立需要依赖它。这是模型的补充，不是作者表述。'),
        parents.length ? h('div.li-links', null, h('span.label', null, '由以下环节推出'), h('div.chips', null, parents.map(chip))) : null,
        kids.length ? h('div.li-links', null, h('span.label', null, '支撑以下环节'), h('div.chips', null, kids.map(chip))) : null,
        linked.length ? h('div.li-links', null, h('span.label', null, '关联审核发现'), linked.map(f =>
          h('a.li-finding', { href: '#finding-' + f.id }, h('span.mono', null, f.id), h('span', null, L.kinds[f.kind][0] + (f.materiality ? ' · ' + L.materiality[f.materiality][0] : '')), h('p', null, f.assessment)))) : null,
      ].filter(Boolean));
    }

    function select(id) {
      if (!A.byId.has(id)) return;
      if (cards.get(id).hidden) { selected = id; weakOnly = false; renderMap(); return; }
      selected = id;
      cards.forEach((c, k) => c.classList.toggle('selected', k === id));
      steps.querySelectorAll('.lstep').forEach(r => r.classList.toggle('selected', r.dataset.id === id));
      renderInspector(id);
      focus(id);
    }
    selectFn = select;

    // —— 逐环审查 ——
    const ordered = cols.flat();
    const steps = h('div.lsteps', null, ordered.map(n => {
      const r = relOf(n);
      return h('div.lstep', {
        class: `r-${r} o-${n.origin}` + (n.isOverridden ? ' overridden' : ''), dataset: { id: n.id }, role: 'button', tabindex: 0,
        onclick: () => { select(n.id); stageEl.scrollIntoView({ behavior: 'smooth', block: 'center' }); },
        onkeydown: e => e.key === 'Enter' && select(n.id),
      },
        h('span.lstep-id.mono', null, n.id),
        h('div.lstep-main', null,
          h('div.lstep-claim', null, n.claim, n.origin === 'model' ? h('span.tag-model', null, '隐含前提') : null, overrideTag(n)),
          h('div.lstep-from', null, n.from.length ? '由 ' + n.from.join(' + ') + ' 推出 · ' + L.nodeRoles[n.role] : '起点 · ' + L.nodeRoles[n.role]),
          h('p.lstep-reason', null, n.isOverridden && n.override?.note ? `个人说明：${n.override.note}（模型原判：${n.reason}）` : n.reason)),
        h('div.lstep-badges', null,
          relBadge(r),
          n.isOverridden && r !== n.reliability ? h('span.fine', null, '原判 ' + L.reliability[n.reliability][0]) : null));
    }));

    const disputed = n => ['broken','questionable'].includes(relOf(n)) || n.origin === 'model' || n.assumptionAlert
      || n.findingIds.some(id => findings.some(f => f.id === id && ['confirmed_defect','potential_weakness'].includes(f.kind)));
    const visible = nodes.filter(n => !weakOnly || disputed(n));
    if (weakOnly) {
      for (const n of nodes) {
        cards.get(n.id).hidden = !disputed(n);
        steps.querySelector('[data-id="' + CSS.escape(n.id) + '"]').hidden = !disputed(n);
      }
      if (!visible.some(n => n.id === selected)) selected = visible[0]?.id;
    }
    const toggle = (label, pressed, action) => h('button.lmode-btn',{type:'button','aria-pressed':String(pressed),
      class:pressed ? 'active' : '', onclick:action},label);
    const controls = h('div.map-tools',null,
      h('div.lmode-tabs',{'aria-label':'呈现方式'},...['map','list'].map((v,i) => toggle(['逻辑图','逐环清单'][i],display === v,() => { display = v; renderMap(); }))),
      h('div.lmode-tabs',{'aria-label':'环节范围'},...[false,true].map(v => toggle(v ? '仅薄弱争议' : '全部环节',weakOnly === v,() => { weakOnly = v; renderMap(); }))));
    const stageEl = h('div.lstage', null,
      h('div',null, h('div.lcanvas',{hidden:display !== 'map'},grid),h('div',{hidden:display !== 'list'},steps),
        !visible.length ? h('p.empty',null,'本次没有符合筛选的环节。') : null), inspector);
    root.replaceChildren(modeBar,controls,stageEl,
      h('details.logic-summary',null,h('summary',null,'可靠性分布、薄弱环节与结论健康度'),h('div.ltop', null, summary, weak),health));
    select(selected);
  }

  renderMap();
  root.selectNode = id => { selectFn(id); };
  return root;
}
