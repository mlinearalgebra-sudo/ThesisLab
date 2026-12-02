import {h, fmtMs} from './dom.mjs';
import {plans} from './prompts.mjs';
import {sections, usageLabel} from './progress.mjs';
import {stageInfo} from './labels.mjs';

const labels = {brief:'一页结论', author_theses:'作者判断', logic:'推导节点', findings:'研究发现',
  dimensions:'评分维度', disagreements:'分歧', candidates:'知识候选', claims:'论据', responses:'回应'};

export function livePhase(run) {
  const plan = plans[run.mode];
  const done = run.attempts.filter(a => a.status === 'ok').length;
  const index = Math.min(done,plan.length - 1);
  const stage = plan[index];
  return {done,stage,total:plan.length,name:(run.mode === 'quick' ? '快审 ' : '深审 ') +
    (index + 1) + '/' + plan.length + ' · ' + stageInfo[stage][0]};
}

function sizeSummary(attempts) {
  return ['input','output'].map((side,i) => {
    const known = attempts.map(a => a.sizes?.[side]).filter(Boolean);
    const size = known.reduce((s,v) => ({chars:s.chars + v.chars,bytes:s.bytes + v.bytes}),{chars:0,bytes:0});
    return (i ? '出 ' : '入 ') + size.chars + ' 字符 / ' + size.bytes + ' B' +
      (known.length < attempts.length ? '（部分未知）' : '');
  }).join(' · ');
}

export function livePanel(run, event, elapsed) {
  const phase = livePhase(run);
  const attempts = run.attempts.slice();
  if (event) attempts[event.index] = {...attempts[event.index],sizes:event.sizes,usage:event.usage};
  const current = attempts.filter(a => a.stage === phase.stage);
  const blocks = event?.stage === phase.stage ? event.blocks : null;
  const part = blocks ? (blocks.complete.length + blocks.seen.length) / (2 * blocks.total) : 0;
  const percent = Math.min(95,Math.floor(100 * (phase.done + part) / phase.total));
  const attempt = current.at(-1);
  const startedAt = attempt?.status === 'running' && event ? attempt.startedAt : null;
  return h('section.rcard.live-panel',{id:'livePanel'},
    h('h2',null,phase.name),
    h('p.mono',null,'已完成阶段 ' + phase.done + '/' + phase.total + ' · 已调用 ' + attempts.length + ' 次' +
      ' · 总耗时 ' + fmtMs(elapsed) + (startedAt ? ' · 本阶段本次 ' + fmtMs(Date.now()-Date.parse(startedAt)) : '')),
    h('progress',{value:percent,max:100,'aria-label':'审核进度'}), h('b.mono',null,' '+percent+'%'),
    h('p',null,event?.status || '准备审核', blocks?.current ? ' · 当前板块 ' + labels[blocks.current] : ''),
    h('div.live-blocks',null,sections[phase.stage].map(key => {
      const count = blocks?.counts[key] ?? (key === 'dimensions' ? 0 : null);
      const mark = blocks?.complete.includes(key) ? '完成' : blocks?.seen.includes(key) ? '生成中' : '待生成';
      return h('span',null,labels[key]+' · '+mark+(count == null ? '' : ' '+count+(key === 'dimensions' ? '/5' : '')));
    })),
    sections[phase.stage].includes('logic') ? h('p.fine',null,'推导节点按研报长度和推导结构生成。') : null,
    h('p',null,'当前阶段 Token · '+usageLabel(current),h('br'),sizeSummary(current)),
    h('p',null,'审核累计 Token · '+usageLabel(attempts),h('br'),sizeSummary(attempts)));
}

