import {plans,promptVersion,legacyPromptVersions,flowVersion} from './prompts.mjs';
import {rubric} from './rubric.mjs';
import {precheckVersion} from './citations.mjs';
import {validateLegacy,legacyLocateQuote,precheck,reviewHistory} from './validate.mjs';
import {validItem,upgradeItem} from './knowledge.mjs';
import {validAssumption,validOverride} from './assumptions.mjs';

export function stable(value) {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+stable(value[k])).join(',') + '}';
  return JSON.stringify(value);
}
export function exportBackup(runs, items, assumptions, overrides) {
  if (items === undefined) return {format:'thesislab-experiments',version:1,runs};
  if (assumptions === undefined && overrides === undefined) return {format:'thesislab-experiments',version:2,runs,items};
  return {format:'thesislab-experiments',version:3,runs,items,assumptions:assumptions || [],overrides:overrides || []};
}
function requireValue(ok, message) { if (!ok) throw Error('备份无效 · ' + message); }
function replay(run,attempt,revision,judge) {
  const raw=attempt.rawOutput ?? attempt.output;
  const imageCount = run.images?.length || 0;
  if (revision===0) return validateLegacy(attempt.stage,raw,run.report,run.promptVersion,{imageCount});
  requireValue(Number.isInteger(revision) && revision>=1 && revision<=precheckVersion,'预审版本');
  const reports=[];
  if (attempt.stage==='curator' && judge) {
    reports.push(precheck('judge',judge.rawOutput ?? judge.output,run.report,run.promptVersion,[],revision,imageCount).checked);
  }
  return precheck(attempt.stage,raw,run.report,run.promptVersion,reports,revision,imageCount);
}

export function readBackup(data) {
  requireValue(data?.format === 'thesislab-experiments' && [1,2,3].includes(data.version) && Array.isArray(data.runs),'格式或版本');
  if (data.version >= 2) {
    requireValue(Array.isArray(data.items) && data.items.every(validItem), '观点或复核记录');
    requireValue(new Set(data.items.map(x=>x.id)).size === data.items.length, '重复观点');
  }
  if (data.version === 3) {
    requireValue(Array.isArray(data.assumptions) && data.assumptions.every(validAssumption), '个人假设记录');
    requireValue(new Set(data.assumptions.map(x=>x.id)).size === data.assumptions.length, '重复个人假设');
    requireValue(Array.isArray(data.overrides) && data.overrides.every(validOverride), '逻辑节点覆写记录');
    requireValue(new Set(data.overrides.map(x=>x.id)).size === data.overrides.length, '重复节点覆写');
  }
  const ids = new Set();
  for (const r of data.runs) {
    requireValue(r && typeof r.id === 'string' && /^[0-9a-f-]{36}$/i.test(r.id) && !ids.has(r.id),'运行 ID');
    ids.add(r.id);
    if (r.documentSource !== undefined)
      requireValue(typeof r.documentSource?.name === 'string' && typeof r.documentSource.summary === 'string','文件来源');
    if (r.images !== undefined) {
      requireValue(Array.isArray(r.images) && r.images.every(img =>
        img && typeof img.name === 'string' && typeof img.dataUrl === 'string' && /^data:image\//i.test(img.dataUrl)),'附图格式');
    }
    requireValue(typeof r.createdAt === 'string' && Number.isFinite(Date.parse(r.createdAt)) &&
      typeof r.report === 'string' && (r.report.trim() || (Array.isArray(r.images) && r.images.length > 0)) && typeof r.provider === 'string','原文或运行元数据');
    requireValue(Object.hasOwn(plans,r.mode) && [promptVersion,...legacyPromptVersions].includes(r.promptVersion) && r.flowVersion === flowVersion &&
      stable(r.rubric) === stable(rubric),'需用创建备份时的研究版本恢复');
    const stages = plans[r.mode];
    requireValue(stages.every(stage=>typeof r.models?.[stage] === 'string' && r.models[stage].trim()) &&
      Number.isInteger(r.maxCalls) && r.maxCalls >= stages.length && r.maxCalls <= 12 &&
      Array.isArray(r.attempts) && r.attempts.length <= r.maxCalls,'模型或预算');
    let next = 0;
    let judge;
    function authenticatePrior(a) {
      if (a.previousPrecheckVersion===undefined) return;
      const previous=a.previousPrecheckVersion, current=(a.checked ?? a.diagnostics)?.precheckVersion;
      requireValue(Number.isInteger(previous) && previous>=0 && previous<current,'历史预审版本');
      replay(r,a,previous,judge);
    }
    function authenticate(a) {
      authenticatePrior(a);
      if (a.checked?.precheckVersion) {
        const actual = replay(r,a,a.checked.precheckVersion,judge);
        requireValue(stable(actual.checked) === stable(a.checked) && stable(actual.output) === stable(a.output),'预审、分数或引文位置与原文不符');
      } else {
        const actual = validateLegacy(a.stage,a.output,r.report,r.promptVersion,{imageCount:r.images?.length || 0});
        requireValue(stable(actual) === stable(a.checked),'分数或引文位置与原文不符');
      }
    }
    for (const [index,a] of r.attempts.entries()) {
      if (a.status === 'superseded') {
        const prior = r.attempts[a.invalidatedBy];
        requireValue(Number.isInteger(a.invalidatedBy) && a.invalidatedBy >= 0 && a.invalidatedBy < index &&
          prior?.status === 'failed' && prior.stage === stages[next] && stages.indexOf(a.stage) > next &&
          a.model === r.models[a.stage] && ['ok','failed','interrupted','running'].includes(a.previousStatus),'历史阶段依赖');
        if (a.previousStatus === 'ok') {
          if (prior.stage === 'judge') judge = prior;
          authenticate(a);
          if (a.stage === 'judge') judge = a;
        }
        continue;
      }
      requireValue(next < stages.length && a.stage === stages[next] && a.model === r.models[a.stage] &&
        ['running','ok','failed','interrupted'].includes(a.status),'阶段记录');
      if (a.status === 'ok') {
        authenticate(a);
        if (a.stage === 'judge') judge = a;
        next++;
      } else if (a.diagnostics) {
        authenticatePrior(a);
        let actual;
        try { replay(r,a,a.diagnostics.precheckVersion,judge); }
        catch (err) { actual = err.diagnostics; }
        requireValue(actual && stable(actual) === stable(a.diagnostics),'失败诊断与原文不符');
      }
    }
    requireValue(['ready','running','complete','incomplete'].includes(r.status) && (r.status === 'complete') === (next === stages.length),'完成状态');
  }
  const byId = new Map(data.runs.map(run=>[run.id,run]));
  if (data.version >= 2) {
    const items = data.items.map(item=>linkedItem(item,byId.get(item.runId)));
    const origins = items.filter(i=>i.sourceAttempt !== undefined).map(i=>JSON.stringify([i.runId,i.sourceAttempt,i.index]));
    requireValue(new Set(origins).size === origins.length,'重复收藏来源');
    data.items = items;
  }
  data.runs = data.runs.map(upgradePrecheckedRun);
  return data.runs;
}
export function upgradePrecheckedRun(run) {
  return run?.attempts.some(a=>a.status === 'ok' && a.checked?.precheckVersion && a.checked.precheckVersion < precheckVersion) ? reviewHistory(run) : run;
}

function savedCandidateAttempt(run,index) {
  const attempt = run.attempts[index];
  if (!['quick','curator'].includes(attempt.stage)) return false;
  if (attempt.status === 'ok' || (attempt.status === 'superseded' && attempt.previousStatus === 'ok')) return true;
  if (attempt.status !== 'failed' || !attempt.diagnostics || !attempt.rawOutput) return false;
  // Precheck v2 exports recorded a downgraded v1 success as a failed attempt with its
  // original output and new diagnostics. Reproduce eligibility under the old contract.
  const previous = attempt.previousPrecheckVersion ??
    ({1:0,2:1}[attempt.diagnostics.precheckVersion]);
  if (!Number.isInteger(previous) || previous < 0 || previous >= attempt.diagnostics.precheckVersion) return false;
  try {
    const judge=run.attempts.slice(0,index).findLast(a=>a.stage==='judge' && (a.status==='ok' || a.previousStatus==='ok'));
    if (attempt.stage==='curator' && !judge) return false;
    replay(run,attempt,previous,judge);
    return true;
  } catch { return false; }
}

export function linkedItem(item,run) {
  if (!run) return item;
  const original = item.evidence ? {...item.candidate,quote:item.evidence[0].quote,
    conditions:item.evidence.slice(1).map(e=>e.quote)} : item.candidate;
  // Indexes are stage-local. Compare the complete original candidate, including
  // conditions and inferences, before checking every stored evidence field.
  const candidates = [];
  for (const [index,a] of run.attempts.entries()) {
    if (item.sourceAttempt !== undefined && item.sourceAttempt !== index) continue;
    const raw = a.rawOutput ?? a.output;
    if (stable(raw?.candidates?.[item.index]) !== stable(original) || !savedCandidateAttempt(run,index)) continue;
    candidates.push(index);
  }
  requireValue(candidates.length>0,'收藏快照与候选不符');
  // For an unversioned legacy key, use the attempt that existed when the user saved
  // the item if identical candidates occurred more than once.
  const eligible = candidates.length===1 ? candidates : candidates.filter(index=>{
    const a=run.attempts[index], later=run.attempts.slice(index+1).find(next=>next.stage===a.stage);
    return Date.parse(a.startedAt)<=Date.parse(item.savedAt) && (!later || Date.parse(item.savedAt)<Date.parse(later.startedAt));
  });
  requireValue(eligible.length===1,'收藏来源尝试无法唯一确认');
  const sourceAttempt=eligible[0], attempt=run.attempts[sourceAttempt];
  if (run.attempts.slice(0,sourceAttempt).some(a=>a.stage===attempt.stage) && attempt.startedAt) {
    requireValue(Date.parse(item.savedAt)>=Date.parse(attempt.startedAt),'收藏早于来源尝试');
  }
  const snapshot = {...item,evidence:undefined,candidate:original,sourceAttempt,evidenceVersion:precheckVersion};
  const current = upgradeItem(snapshot,run);
  if (!item.evidence) {
    const loc = legacyLocateQuote(run.report,original.quote);
    let page = null;
    if (loc && /\.pdf$/i.test(run.documentSource?.name || '')) {
      for (const m of run.report.slice(0,loc.start).matchAll(/^【第 (\d+) 页】$/gm)) page=Number(m[1]);
    }
    requireValue(loc && loc.start===item.quoteStart && loc.end===(item.quoteEnd ?? item.quoteStart+original.quote.length) &&
      page===item.page,'旧收藏位置与审核原文不符');
    return current;
  }
  // Old unversioned snapshots normally share the stage's checker. Superseded
  // snapshots may already have been re-evaluated by a subsequent database upgrade.
  const revision = attempt.checked?.precheckVersion ?? attempt.diagnostics?.precheckVersion;
  const versions = [item.evidenceVersion ?? revision ?? 1];
  if (item.evidenceVersion === undefined) {
    if (!revision || attempt.status==='superseded') versions.push(2);
    if (attempt.previousPrecheckVersion>0) versions.push(attempt.previousPrecheckVersion);
    else if (attempt.status==='failed' && revision===2) versions.push(1);
  }
  const matches = versions.some(version=>{
    const expected = version === precheckVersion ? current : upgradeItem(snapshot,run,version);
    return stable(expected.evidence)===stable(item.evidence) && stable(expected.candidate)===stable(item.candidate);
  });
  requireValue(matches,'收藏快照与审核原文不符');
  return current;
}
export function legacyReports(data) {
  requireValue(data?.schemaVersion === 1 && Array.isArray(data.reports),'需要原版 P0 知识库备份');
  return data.reports.map(({id,title,text})=>{
    requireValue([id,title,text].every(s=>typeof s === 'string' && s.trim()),'原版研报字段');
    return {id,title,text};
  });
}
