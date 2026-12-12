// 速读和参照对照只读本次裁决，保留与原文、逻辑图、审核发现的关联。
import {h, s} from './dom.mjs';
import {kinds} from './labels.mjs';

const icons = {
  thesis: 'M3 5c3-1 6-1 9 1 3-2 6-2 9-1v14c-3-1-6-1-9 1-3-2-6-2-9-1z M12 6v14',
  takeaway: 'M9 17h6 M10 21h4 M9 14c0-2-4-3-4-7a7 7 0 0 1 14 0c0 4-4 5-4 7z',
  doubt: 'M10.5 3.7a1.7 1.7 0 0 1 3 0l8.1 14.2a1.7 1.7 0 0 1-1.5 2.6H3.9a1.7 1.7 0 0 1-1.5-2.6z M12 9v4.5 M12 17v.1',
  watch: 'M12 3a9 9 0 1 0 9 9 M12 7a5 5 0 1 0 5 5 M12 12l9-9 M17 3v4h4',
  matrix: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  jump: 'M5 19 18 6 M6 6h12v12',
};
function icon(name) {
  return s('svg', {viewBox:'0 0 24 24', width:18, height:18, fill:'none', stroke:'currentColor',
    'stroke-linecap':'round','stroke-linejoin':'round','stroke-width':1.75,'aria-hidden':'true'}, s('path',{d:icons[name]}));
}

const basisLabels = {
  principle:'逻辑与统计', mechanism:'经济机制', industry:'行业经验', report:'文中预期',
  hypothesis:'模型假设', unknown:'参照不明',
};
const relationLabels = {aligned:'符合直觉', surprising:'反直觉', unclear:'参照待定'};
const supportLabels = {sufficient:'文内支持充分', limited:'文内支持不足', unclear:'证据待核'};

function evidenceMatrix(out, {quote, jumpToNode, jumpToFinding, button}) {
  const detail = h('div.check-detail', {id:'check-detail','aria-live':'polite','aria-atomic':'true'});
  const choices = new Map();
  const byId = new Map(out.logic.map((node,i) => [node.id,{node,i}]));
  const rows = out.brief.checks.map(item => {
    const {node,i} = byId.get(item.logicId);
    const missing = node.origin === 'author' && !node.quote;
    return {...item, node, i, missing,
      relation:item.basis === 'unknown' ? 'unclear' : item.relation,
      support:missing ? 'unclear' : item.support};
  });
  const heading = h('div.check-head', null, h('h2', {id:'checks-title'}, icon('matrix'), '常识与证据'),
    h('span', null, '点选判断，查看参照和证据。市场共识未经核验。'));
  const section = h('section.rcard.evidence-matrix', {'aria-labelledby':'checks-title'}, heading);
  if (!rows.length) {
    section.append(h('p.empty',null,'本次没有可对照的判断。'));
    return section;
  }

  function select(item) {
    choices.forEach((btn,row) => btn.setAttribute('aria-pressed', String(item === row)));
    const {node,i,missing} = item;
    const findings = out.findings.filter(f => node.findingIds.includes(f.id));
    detail.replaceChildren(
      h('div.check-status',null,h('span', null,relationLabels[item.relation]),
        h('span', {class:'support-' + item.support},supportLabels[item.support])),
      h('h3',null,item.point),
      h('dl',null,
        h('dt',null,'参照'),h('dd',null,h('strong',null,basisLabels[item.basis]+' · '),item.reference),
        h('dt',null,'证据'),h('dd',null,missing ? '关联引文未能定位，请先核对原文。' : item.reason)),
      h('div.check-links',null,
        node.origin === 'author' && !missing ? quote('logic['+i+'].quote') : null,
        button('看推导 '+node.id, () => jumpToNode(node.id),'guide-link'),
        findings.map(f => button(kinds[f.kind][0]+' '+f.id, () => jumpToFinding(f.id),'guide-link'))));
  }
  function choice(item) {
    const btn = h('button.check-choice', {type:'button','aria-controls':detail.id, dataset:{node:item.logicId},
      onclick:() => {
        select(item);
        if (matchMedia('(max-width: 900px)').matches && detail.getBoundingClientRect().bottom > innerHeight)
          detail.scrollIntoView({block:'nearest'});
      }},
      h('span.check-kind',null, item.node.origin === 'model' ? '隐含前提' : '作者表述',
        item.relation === 'unclear' || item.support === 'unclear'
          ? ' · '+relationLabels[item.relation]+' · '+supportLabels[item.support] : ''),
      h('span',null,item.point));
    choices.set(item,btn);
    return btn;
  }
  const pending = rows.filter(r => r.relation === 'unclear' || r.support === 'unclear');
  const grid = h('div.check-grid',null);
  if (pending.length < rows.length) {
    grid.append(h('table', {'aria-label':'按直觉与文内证据对照判断'},
      h('thead',null,h('tr',null,h('td'),['sufficient','limited'].map(support =>
        h('th',{scope:'col',class:'support-'+support},supportLabels[support])))),
      h('tbody',null,['aligned','surprising'].map(relation =>
        h('tr',null,h('th',{scope:'row'},relationLabels[relation]), ['sufficient','limited'].map(support => {
          const items = rows.filter(r => r.relation === relation && r.support === support);
          return h('td',null,items.length ? items.map(choice) : h('span.check-empty',null,'暂无判断'));
        }))))));
  }
  if (pending.length) grid.append(h('div.check-pending',null,h('h3',null,'待辨别'),pending.map(choice)));
  select(rows[0]);
  section.append(h('div.check-layout',null,grid,detail));
  return section;
}

// 旧数据只有单轴描述。保留原判与原有跳转，不从旧标签猜测证据强度。
function historicalBrief(brief, {button,jumpToNode,jumpToFinding}) {
  if (!brief) return h('p.old-brief',null,'此历史记录未包含常识与证据的对照。速读内容摘自原有的作者判断和审核发现。');
  const group = (title,items) => items?.length ? h('div',null,h('strong',null,title),
    items.map(it => h('p',null,it.point, it.why ? ' '+it.why : '',
      it.logicIds.map(id => button('看推导 '+id,() => jumpToNode(id),'guide-link')),
      it.findingIds?.map(id => button('看发现 '+id,() => jumpToFinding(id),'guide-link'))))) : null;
  return h('details.old-brief',null,h('summary',null,'此历史记录沿用旧版审核标准，展开查看当时的判断'),
    h('p',null,brief.question,' ',brief.thesis,' ',brief.stance),
    group('常识脉络',brief.common_sense),
    group('原记录中的洞见',brief.counter_intuitive?.filter(item => item.kind === 'insight')),
    group('原记录中的疑点',brief.counter_intuitive?.filter(item => item.kind === 'questionable')));
}

export function readingGuide(out, actions) {
  const {quote, jumpToNode, jumpToFinding, links} = actions;
  const b = out.brief;
  const legacy = !b?.checks;
  const findings = out.findings;
  const contribution = findings.find(f => f.kind === 'valuable_contribution');
  const issue = actions.issues.find(f => ['confirmed_defect','potential_weakness'].includes(f.kind));
  const condition = out.logic?.find(n => n.role === 'condition' && n.origin === 'author' && n.quote);
  // 速读引用被清理时仍展示可追溯的发现，避免把缺少速读文案误读为没有疑点。
  const fromFinding = f => f && {text:f.assessment, findingId:f.id};
  const takeaway = b?.takeaway ?? fromFinding(contribution);
  const doubt = b?.doubt ?? fromFinding(issue);
  const watch = b?.watch ?? (condition && {text:condition.claim, logicId:condition.id});

  function answer(key, label, item, empty) {
    const target = item?.findingId || item?.logicId;
    const action = target ? () => item.findingId ? jumpToFinding(target) : jumpToNode(target) : null;
    const source = item?.findingId ? findings.find(f => f.id === target) : out.logic?.find(n => n.id === target);
    const watchAdvice = key === 'watch' && b?.watch;
    return h('div.answer', {class:'answer-'+key},
      h('h3',null,icon(key), action ? h('button', {type:'button', onclick:action, title:'查看依据 '+target},label,icon('jump')) : label,
        key === 'watch' && item ? h('span.advice-tag',null,watchAdvice ? '模型建议' : '作者条件') : null),
      h('p',{class:!item ? 'answer-empty' : ''},item?.text || empty),
      watchAdvice && source?.quote ? h('small',null,'作者条件 · '+source.claim) : null,
      source && !source.quote ? h('small.answer-warning',null,'引文待核对') : null);
  }
  const card = h('section.rcard.guide-card',{id:'sec-brief','aria-label':'速读'},
    h('div.brief-lead',null,
      h('div.brief-kicker',null,icon('thesis'),'作者在说什么',
        b ? quote('brief.quote') : out.author_theses.length ? quote('author_theses[0].quote') : null),
      h('h2.tldr-text',null,b?.tldr || b?.thesis || out.author_theses[0]?.assessment || '历史审核记录')),
    h('div.brief-answers',null,
      answer('takeaway','值得借鉴什么',takeaway,'本次未单列可复用的方法。'),
      answer('doubt','哪里最值得怀疑',doubt,'本次未列出实质疑点。'),
      answer('watch','什么会改变判断',watch,'未列出具体复核条件。')),
    b ? h('div.guide-verdict-bar',null,h('strong',null,'审阅结论'),h('p',null,b.bottom_line),links) : links,
    legacy ? historicalBrief(b,actions) : null);
  return legacy ? [card] : [card,evidenceMatrix(out,actions)];
}
