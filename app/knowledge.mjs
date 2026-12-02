import { titleOf } from './dom.mjs';
import { candidateTypes } from './labels.mjs';
import {citationLocator,precheckVersion} from './citations.mjs';
import { reviewHistory } from './validate.mjs';

export const reviewStates = ['待观察', '观察中', '获得支持', '受到挑战', '已证伪', '已失效'];
export function localDate(date = new Date()) {
  return [date.getFullYear(), String(date.getMonth()+1).padStart(2,'0'), String(date.getDate()).padStart(2,'0')].join('-');
}
function candidateSnapshot(report,index,candidate,lookup) {
  const evidence = [];
  function collect(field,quote) {
    const path = 'candidates['+index+'].'+field;
    const record = lookup(path,quote);
    if (!record) throw Error('收藏引文缺少核验记录 · '+path);
    if (record.reason) {
      evidence.push({...record,path});
      return record.quote;
    }
    const source = report.slice(record.start,record.end);
    evidence.push({...record,path,source});
    return source;
  }
  const quote = collect('quote',candidate.quote);
  const conditions = candidate.conditions.map((q,j)=>collect('conditions['+j+']',q));
  const range = evidence[0];
  return {candidate:{...structuredClone(candidate),quote,conditions}, evidence, quoteStart:range.start ?? null,
    page:range.pageStart ?? null, ...(range.end === undefined ? {} : {quoteEnd:range.end})};
}

export function checkedCandidate(run,index,stage) {
  const stored = stage?.output.candidates[index];
  if (!stored) throw Error('收藏候选缺少审核记录');
  const records = [...stage.checked.unmatchedQuotes,...stage.checked.locations];
  return candidateSnapshot(run.report,index,stored,path=>records.find(e=>e.path===path));
}

export function makeItem(run,index) {
  const {attempts} = reviewHistory(run);
  const sourceAttempt = attempts.findIndex(a=>['quick','curator'].includes(a.stage) && a.status==='ok');
  const stage = attempts[sourceAttempt];
  const retry = attempts.slice(0,sourceAttempt).some(a=>a.stage===stage?.stage);
  return {
    id: `${run.id}:${index}`+(retry ? '@'+sourceAttempt : ''), runId: run.id, index, sourceAttempt, evidenceVersion:precheckVersion, savedAt: new Date().toISOString(),
    title: run.documentSource?.name || titleOf(run.report),sourceReportId: run.sourceReportId || '',
    runDate: run.createdAt, sample: run.provider === 'mock',readSummary: run.documentSource?.summary || '',
    ...checkedCandidate(run,index,stage),archived:false,reviews:[],
  };
}

export function upgradeItem(item,run,revision) {
  if (item.evidence || !run) return item;
  const locate = citationLocator(run.report,revision);
  const {quoteEnd,...old} = item;
  return {...old,...candidateSnapshot(run.report,item.index,item.candidate,(_,quote)=>({quote,...locate(quote)}))};
}
const text = v => typeof v === 'string';
const filled = v => text(v) && !!v.trim();
const timestamp = v => filled(v) && Number.isFinite(Date.parse(v));
function day(v) {
  if (!text(v) || !/^\d{4}-\d\d-\d\d$/.test(v)) return false;
  const date = new Date(v + 'T00:00:00Z');
  return !Number.isNaN(+date) && date.toISOString().startsWith(v);
}
function validEvidence(x) {
  if (!Array.isArray(x.evidence)) return x.evidence === undefined && Number.isSafeInteger(x.quoteStart) && x.quoteStart >= 0;
  const c = x.candidate;
  if (!Array.isArray(c?.conditions) || x.evidence.length !== c.conditions.length+1) return false;
  return x.evidence.every((e,i) => {
    const q = i ? c.conditions[i-1] : c.quote;
    if (e?.path !== 'candidates['+x.index+'].'+(i ? 'conditions['+(i-1)+']' : 'quote') || !text(e.quote)) return false;
    if ('reason' in e) return filled(e.reason) && e.quote === q && !('source' in e || 'start' in e || 'end' in e) &&
      (i>0 || (x.quoteStart === null && x.page === null && x.quoteEnd === undefined));
    const page = n => n === null || (Number.isSafeInteger(n) && n>0);
    return filled(e.source) && e.source === q && Number.isSafeInteger(e.start) && e.start>=0 &&
      e.end === e.start+q.length && page(e.pageStart) && page(e.pageEnd) && e.crossPage === (e.pageStart !== e.pageEnd) &&
      ['exact','layout','page-break','isolated-line'].includes(e.repairType) && e.repaired === (e.repairType !== 'exact') &&
      (i>0 || (x.quoteStart === e.start && x.quoteEnd === e.end && x.page === e.pageStart));
  });
}
export function validItem(x) {
  const c = x?.candidate;
  if (!x || !filled(x.runId) || !Number.isSafeInteger(x.index) || x.index<0) return false;
  const base = `${x.runId}:${x.index}`;
  const bound = Number.isSafeInteger(x.sourceAttempt) && x.sourceAttempt>=0 && x.evidenceVersion===precheckVersion && Array.isArray(x.evidence);
  return (bound || (x.sourceAttempt===undefined && x.evidenceVersion===undefined)) &&
    (x.id===base || (bound && x.id===base+'@'+x.sourceAttempt)) &&
    timestamp(x.savedAt) && timestamp(x.runDate) && filled(x.title) && text(x.sourceReportId) && text(x.readSummary) &&
    validEvidence(x) && (x.page === null || (Number.isSafeInteger(x.page) && x.page > 0)) &&
    (x.quoteEnd === undefined || (Number.isSafeInteger(x.quoteEnd) && x.quoteEnd > x.quoteStart)) &&
    typeof x.sample === 'boolean' && typeof x.archived === 'boolean' &&
    c && Object.hasOwn(candidateTypes,c.type) && filled(c.claim) && (x.evidence ? text(c.quote) : filled(c.quote)) &&
    Array.isArray(c.conditions) && c.conditions.every(x.evidence ? text : filled) && Array.isArray(c.inferences) && c.inferences.every(filled) &&
    Array.isArray(x.reviews) && x.reviews.every(r => r && day(r.date) && timestamp(r.createdAt) && filled(r.id) &&
      reviewStates.includes(r.state) && filled(r.watch) && (r.due === '' || day(r.due)) && text(r.note) && text(r.evidence)) &&
    new Set(x.reviews.map(r => r.id)).size === x.reviews.length;
}
