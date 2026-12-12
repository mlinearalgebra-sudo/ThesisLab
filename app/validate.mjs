import {citationLocator, citationCounts, precheckVersion, setField} from './citations.mjs';
import { rubric } from './rubric.mjs';
import { plans,promptVersion } from './prompts.mjs';

function check(ok, msg) { if (!ok) throw new Error(msg); }
function list(value, label) { check(Array.isArray(value), label + ' 必须是数组'); return value; }
function line(value, label) { check(typeof value === 'string' && value.trim(), label + ' 缺少文字'); }
function choice(value, allowed, label) { check(allowed.includes(value), label + ' 无效'); }
function fields(obj, keys) {
  check(obj && typeof obj === 'object' && !Array.isArray(obj) &&
    Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj, k)), '字段应为 ' + keys.join(', '));
}
const kinds = ['confirmed_defect','potential_weakness','inherent_limitation','improvement_suggestion','valuable_contribution'];
const types = ['market_prediction','investment_thesis','pricing_mechanism','research_method','trading_principle'];
export const nodeRoles = ['evidence','assumption','inference','conclusion','condition'];
export const reliabilities = ['solid','plausible','unverified','questionable','broken'];

// Each replacement occupies one UTF-16 unit. All unlisted characters stay literal.
const punctuation = new Map(Object.entries({
  '％':'%', '：':':', '；':';', '，':',', '（':'(', '）':')', '？':'?', '！':'!',
  '“':'"', '”':'"', '‘':"'", '’':"'", '—':'-', '–':'-',
}));
const asciiWord = /[A-Za-z0-9]/;
const layoutSpace = /[ \t\r\n\u00a0\u3000]/;

function normalizeLayout(text, offsets) {
  const chars = [];
  let i = 0;
  while (i < text.length) {
    const start = i;
    let char = text[i++];
    if (layoutSpace.test(char)) {
      while (i < text.length && layoutSpace.test(text[i])) i++;
      if (asciiWord.test(text.charAt(start - 1)) && asciiWord.test(text.charAt(i))) char = ' ';
      else continue;
    }
    chars.push(punctuation.get(char) ?? char);
    offsets?.push(start);
  }
  return chars.join('');
}

function quoteLocator(report) {
  let normalized;
  const offsets = [];
  return quote => {
    if (typeof quote !== 'string' || !quote.trim()) return null;
    const exact = report.indexOf(quote);
    if (exact >= 0) return {start:exact, end:exact + quote.length};
    normalized ??= normalizeLayout(report, offsets);
    const needle = normalizeLayout(quote);
    const match = normalized.indexOf(needle);
    if (match < 0 || !needle.length) return null;
    return {start:offsets[match], end:offsets[match + needle.length - 1] + 1};
  };
}

export function legacyLocateQuote(report, quote, options) {
  return quoteLocator(report, options)(quote);
}

// 速读只指向本次审核已有的发现和节点，不再制造一套独立引文。
function checkGuide(b, out, dropRef) {
  const nodes = new Map(out.logic.map(n => [n.id, n]));
  const findings = new Map(out.findings.map(f => [f.id, f]));
  function discard(path, value, reason) {
    if (!dropRef) throw Error(reason);
    dropRef(path, value, reason);
  }
  for (const [key, allowed] of [['takeaway',['valuable_contribution']], ['doubt',['confirmed_defect','potential_weakness']]]) {
    const item = b[key];
    if (item === null) continue;
    fields(item, ['text','findingId']);
    line(item.text, '速读内容');
    line(item.findingId, '速读发现编号');
    if (!allowed.includes(findings.get(item.findingId)?.kind))
      discard('brief.' + key, item.findingId, '速读关联发现不存在或类型不符');
  }
  if (b.watch !== null) {
    fields(b.watch, ['text','logicId']);
    line(b.watch.text, '复核条件');
    if (b.watch.logicId !== null) {
      line(b.watch.logicId, '复核条件编号');
      const node = nodes.get(b.watch.logicId);
      if (node?.role !== 'condition' || node.origin !== 'author')
        discard('brief.watch', b.watch.logicId, '作者复核条件须关联原文明示的条件节点');
    }
  }
  const seenIds = new Set(), seenPoints = new Set();
  for (const [i,item] of list(b.checks,'常识与证据').entries()) {
    fields(item, ['logicId','point','relation','basis','reference','support','reason']);
    line(item.logicId,'常识判断节点');
    line(item.point,'待辨别的判断');
    line(item.reference,'常识参照');
    line(item.reason,'证据分析');
    choice(item.relation,['aligned','surprising','unclear'],'与参照的关系');
    choice(item.basis,['principle','mechanism','industry','report','hypothesis','unknown'],'参照类型');
    choice(item.support,['sufficient','limited','unclear'],'文内支持程度');
    const point = item.point.normalize('NFKC').trim().replace(/[。.!！]+$/u,'');
    const path = 'brief.checks[' + i + ']';
    if (!nodes.has(item.logicId)) discard(path,item.logicId,'常识判断引用了不存在的逻辑节点');
    else if (seenIds.has(item.logicId) || seenPoints.has(point)) discard(path,item.logicId,'同一判断只可列一次');
    else {
      seenIds.add(item.logicId);
      seenPoints.add(point);
    }
  }
}

// 用记录创建时的版本校验，历史报告沿用当时的常识分类。
export function validateLegacy(stage, out, report, version = promptVersion, options) {
  const structured = version !== 'research-review-candidate.1';
  const oldGuide = version === 'research-review-candidate.3';
  const newGuide = version === 'research-review-candidate.4';
  const imageCount = options?.imageCount || 0;
  const locations = [];
  const findQuote = quoteLocator(report, options);
  function locate(q, path) {
    if (options?.visitQuote) return options.visitQuote(q,path);
    if (imageCount > 0 && typeof q === 'string') {
      const m = q.trim().match(/^【图[ \t]*(\d+)[ \t]*】\s*([\s\S]+)$/u);
      if (m) {
        const idx = Number(m[1]);
        check(idx >= 1 && idx <= imageCount && m[2].trim(), '引用的图片编号超出附带图片数量（' + path + '）');
        locations.push({quote:q, imageIndex:idx - 1, imageLabel:'图' + idx, start:0, end:0, repairType:'image'});
        return;
      }
    }
    const range = findQuote(q);
    if (!range) {
      const chars = Array.from(typeof q === 'string' ? q : '');
      const excerpt = chars.slice(0, 40).join('') + (chars.length > 40 ? '…' : '');
      throw Error('引文无法在提交正文中逐字定位（' + path + '：「' + excerpt + '」）');
    }
    locations.push({quote:q, ...range});
  }
  function assessment(item, path) { line(item.assessment, '模型判断'); locate(item.quote, path + '.quote'); }
  if (stage === 'advocate' || stage === 'challenger' || stage.endsWith('_reply')) {
    const reply = stage.endsWith('_reply');
    const key = reply ? 'responses' : 'claims';
    fields(out,[key]);
    for (const [i,item] of list(out[key], key).entries()) {
      fields(item, reply ? ['position','assessment','quote'] : ['assessment','quote']);
      assessment(item, key + '[' + i + ']');
      if (reply) choice(item.position, ['retain','retract','revise','unresolved'], '立场');
    }
    return {locations};
  }
  const verdict = ['judge','quick'].includes(stage);
  const curate = ['curator','quick'].includes(stage);
  check(verdict || curate, '未知审核角色');
  const verdictKeys = ['author_theses','findings','dimensions','disagreements', ...(structured ? ['brief','logic'] : [])];
  fields(out,[...(verdict ? verdictKeys : []), ...(curate ? ['candidates'] : [])]);
  if (curate) for (const [i,c] of list(out.candidates, '知识候选').entries()) {
    fields(c, ['type','claim','quote','conditions','inferences']);
    const path = 'candidates[' + i + ']';
    choice(c.type,types,'知识类型'); line(c.claim, '作者观点提炼'); locate(c.quote, path + '.quote');
    list(c.conditions,'作者条件').forEach((q,j) => locate(q, path + '.conditions[' + j + ']'));
    list(c.inferences,'模型推断').forEach(x => line(x,'推断'));
  }
  if (!verdict) return {locations};
  for (const [i,item] of list(out.author_theses, '作者论点').entries()) {
    fields(item,['assessment','quote']); assessment(item, 'author_theses[' + i + ']');
  }
  const ids = new Set();
  for (const [i,f] of list(out.findings, '发现').entries()) {
    fields(f, ['id','kind','assessment','quote','materiality','impact']);
    line(f.id,'发现编号'); check(!ids.has(f.id), '发现编号重复'); ids.add(f.id);
    choice(f.kind,kinds,'发现类型'); assessment(f, 'findings[' + i + ']'); line(f.impact,'对投资判断的影响');
    if (['confirmed_defect','potential_weakness'].includes(f.kind)) choice(f.materiality,['minor','moderate','major','critical'],'问题重要性');
    else check(f.materiality === null, '此类发现无缺陷严重度');
  }
  if (structured) {
    const b = out.brief;
    if (newGuide) {
      fields(b, ['tldr','quote','takeaway','doubt','watch','bottom_line','checks']);
      line(b.tldr,'一句话速读');
    } else {
      fields(b, ['question','thesis','stance','quote','bottom_line', ...(oldGuide ? ['tldr','common_sense','counter_intuitive'] : [])]);
      if (oldGuide) line(b.tldr,'一句话速读');
      line(b.question,'作者问题'); line(b.thesis,'核心结论'); line(b.stance,'作者立场');
    }
    line(b.bottom_line,'审核结论');
    locate(b.quote, 'brief.quote');
    const logicNodes = list(out.logic, '推导逻辑');
    checkLogic(logicNodes, ids, locate, options?.cleanRefs);
    if (newGuide) checkGuide(b,out,options?.dropRef);
    if (oldGuide) {
      const logicIds = new Set(logicNodes.map(n => n.id));
      for (const [i, item] of list(b.common_sense, '常识脉络').entries()) {
        fields(item, ['point','logicIds']);
        line(item.point, '常识脉络');
        const refs = list(item.logicIds, '常识关联节点');
        if (options?.cleanRefs) options.cleanRefs(refs, logicIds, 'brief.common_sense[' + i + '].logicIds', '逻辑节点编号不存在');
        else refs.forEach(id => check(logicIds.has(id), '常识脉络引用了不存在的逻辑节点'));
      }
      for (const [i, item] of list(b.counter_intuitive, '反常识部分').entries()) {
        fields(item, ['kind','point','why','logicIds','findingIds']);
        choice(item.kind, ['insight','questionable'], '反常识类型');
        line(item.point, '反常识论断');
        line(item.why, '反常识分析');
        const lRefs = list(item.logicIds, '反常识关联节点');
        if (options?.cleanRefs) options.cleanRefs(lRefs, logicIds, 'brief.counter_intuitive[' + i + '].logicIds', '逻辑节点编号不存在');
        else lRefs.forEach(id => check(logicIds.has(id), '反常识部分引用了不存在的逻辑节点'));
        const fRefs = list(item.findingIds, '反常识关联发现');
        if (options?.cleanRefs) options.cleanRefs(fRefs, ids, 'brief.counter_intuitive[' + i + '].findingIds');
        else fRefs.forEach(id => check(ids.has(id), '反常识部分引用了不存在的发现'));
      }
    }
  }
  list(out.disagreements,'分歧').forEach(x => line(x,'分歧'));
  const dims = list(out.dimensions,'评分维度');
  check(dims.length === rubric.dimensions.length, '评分维度不完整');
  const used = [];
  let total = 0;
  let weight = 0;
  let insufficient = false;
  for (const [key,,w] of rubric.dimensions) {
    const d = dims.find(x => x.key === key);
    fields(d, ['key','status','score','reason','quotes','findingIds']);
    choice(d.status,['scored','not_applicable','insufficient_material'],'评分状态');
    line(d.reason,'评分理由');
    list(d.quotes,'评分引文').forEach((q,j) => locate(q, 'dimensions[' + dims.indexOf(d) + '].quotes[' + j + ']'));
    const refs = list(d.findingIds,'相关发现');
    if (options?.cleanRefs) options.cleanRefs(refs,ids,'dimensions[' + dims.indexOf(d) + '].findingIds');
    else refs.forEach(id => check(ids.has(id),'引用了不存在的发现'));
    if (d.status === 'scored') {
      check(Number.isFinite(d.score) && d.score >= 0 && d.score <= 10 && Number.isInteger(d.score * 10) && d.quotes.length, '分数或评分引文无效');
      used.push({key, weight: w}); weight += w; total += d.score * w;
    } else {
      check(d.score === null,'无法评分的维度必须使用 null');
      if (d.status === 'insufficient_material') insufficient = true;
    }
  }
  return {locations, overall: insufficient || !weight ? null : Math.round(total / weight * 10) / 10,
    status: insufficient ? 'insufficient_material' : weight ? 'scored' : 'not_applicable',
    effectiveWeights: used.map(x => ({key:x.key, weight:x.weight / weight}))};
}

// 推导图：节点可多源、多链；来源必须存在且无环；隐含前提不得冒充原文。
function checkLogic(nodes, findingIds, locate, cleanRefs) {
  check(nodes.length, '推导逻辑不能为空');
  const byId = new Map();
  for (const [i,n] of nodes.entries()) {
    fields(n, ['id','role','claim','origin','quote','from','reliability','reason','findingIds']);
    line(n.id,'逻辑节点编号'); check(!byId.has(n.id), '逻辑节点编号重复'); byId.set(n.id, n);
    choice(n.role, nodeRoles, '逻辑节点角色');
    line(n.claim, '逻辑节点提炼');
    choice(n.origin, ['author','model'], '逻辑节点来源');
    if (n.origin === 'author') locate(n.quote, 'logic[' + i + '].quote');
    else check(n.quote === null, '模型补出的隐含前提不得填写原文引文');
    choice(n.reliability, reliabilities, '可靠性评级');
    line(n.reason, '评级理由');
    const refs = list(n.findingIds, '节点关联发现');
    if (cleanRefs) cleanRefs(refs,findingIds,'logic[' + i + '].findingIds');
    else refs.forEach(id => check(findingIds.has(id), '逻辑节点引用了不存在的发现'));
    list(n.from, '推导来源');
    check(new Set(n.from).size === n.from.length, '推导来源重复');
  }
  for (const n of nodes) for (const id of n.from)
    check(typeof id === 'string' && byId.has(id) && id !== n.id, '推导来源引用了不存在的节点');
  check(nodes.some(n => n.role === 'conclusion'), '推导逻辑缺少结论节点');
  const state = new Map();
  const visit = id => {
    check(state.get(id) !== 1, '推导逻辑存在循环');
    if (state.get(id) === 2) return;
    state.set(id, 1);
    byId.get(id).from.forEach(visit);
    state.set(id, 2);
  };
  nodes.forEach(n => visit(n.id));
}

// The strict schema walker above also verifies pre-precheck backups in their original format.
export function precheck(stage, raw, report, version = promptVersion, priorReports = [], revision = precheckVersion, imageCount = 0) {
  check(stage === 'quick' || plans.deep.includes(stage), '未知审核角色');
  const output = structuredClone(raw);
  const checked = {precheckVersion:revision, locations:[], unmatchedQuotes:[], removedReferences:[]};
  const find = citationLocator(report,revision,imageCount);
  function visitQuote(quote,path) {
    check(typeof quote === 'string', path + ' 引文必须为字符串');
    const result = find(quote);
    if (result.reason) {
      checked.unmatchedQuotes.push({path,quote,reason:result.reason});
      setField(output,path,null);
    } else if (result.repairType === 'image') {
      checked.locations.push({path,quote,...result});
    } else {
      checked.locations.push({path,quote,...result});
      setField(output,path,report.slice(result.start,result.end));
    }
  }
  function cleanRefs(refs,ids,path,reason = '发现编号不存在') {
    refs.forEach((id,i) => {
      line(id,path+'['+i+']');
      if (!ids.has(id)) checked.removedReferences.push({path:path+'['+i+']',value:id,reason});
    });
    setField(output,path,refs.filter(id=>ids.has(id)));
  }
  function dropRef(path,value,reason) {
    checked.removedReferences.push({path,value,reason});
    setField(output,path,null);
  }
  const {locations, ...scores} = validateLegacy(stage,raw,report,version,{visitQuote,cleanRefs,dropRef,imageCount});
  if (output.brief?.checks) output.brief.checks = output.brief.checks.filter(Boolean);
  Object.assign(checked,scores);
  checked.counts = citationCounts([checked],report,revision);
  if (['judge','curator','quick'].includes(stage)) {
    checked.reportCounts = citationCounts([...priorReports,checked],report,revision);
    const {total,unmatched} = checked.reportCounts;
    const core = checked.unmatchedQuotes.find(u=>u.path === 'brief.quote');
    if (core || (total && 3*unmatched >= total)) {
      const issue = core ?? checked.unmatchedQuotes[0];
      const why = core ? '核心结论失去原文证据' : '独立引文失配达三分之一';
      const error = Error(why+'（'+unmatched+'/'+total+'） · '+issue.path+' · '+issue.reason);
      error.diagnostics = checked;
      throw error;
    }
  }
  return {output,checked};
}

export function validate(stage,out,report,version,options) {
  return precheck(stage,out,report,version,options?.priorReports,undefined,options?.imageCount || 0).checked;
}

export function locateQuote(report,quote,options) {
  const result = citationLocator(report)(quote,options?.page);
  return result.reason ? null : result;
}

export function downstream({output,checked}) {
  if (!checked.unmatchedQuotes.length) return output;
  const clean = structuredClone(output);
  for (const {path} of checked.unmatchedQuotes) setField(clean,path,{status:'无原文背书，已隔离'});
  return clean;
}

// Upgrade in memory on historical reads. Original backups can still be authenticated using
// the old checks. The next checkpoint writes the upgraded representation atomically.
export function reviewHistory(run,recheck = false) {
  if (!run) return run;
  const plan = plans[run.mode];
  const ok = run.attempts.filter(a=>a.status === 'ok');
  check(plan && ok.every((a,i)=>a.stage === plan[i]), '成功检查点与阶段顺序不一致');
  const complete = ok.length === plan.length;
  const needsCheck = ok.some(a=>recheck || a.checked?.precheckVersion !== precheckVersion);
  if (!needsCheck && complete === (run.status === 'complete')) return run;
  const history = structuredClone(run), reports = [];
  if (complete) history.status = 'complete';
  else if (history.status === 'complete') history.status = 'incomplete';
  let invalidatedBy = null;
  for (const [index,a] of history.attempts.entries()) {
    if (invalidatedBy !== null) {
      a.previousStatus = a.status;
      a.status = 'superseded';
      a.invalidatedBy = invalidatedBy;
      continue;
    }
    if (a.status !== 'ok') continue;
    const raw = a.rawOutput ?? a.output;
    try {
      const reviewed = precheck(a.stage,raw,run.report,run.promptVersion,reports,undefined,run.images?.length || 0);
      if (!a.checked?.precheckVersion || reviewed.checked.unmatchedQuotes.length || reviewed.checked.removedReferences.length ||
          reviewed.checked.locations.some(l=>l.repairType !== 'image' && l.quote !== run.report.slice(l.start,l.end))) a.rawOutput = raw;
      if (a.checked?.precheckVersion !== precheckVersion) a.previousPrecheckVersion ??= a.checked?.precheckVersion ?? 0;
      Object.assign(a,reviewed);
      if (a.stage === 'judge') reports.push(a.checked);
    } catch (err) {
      a.previousPrecheckVersion = a.checked?.precheckVersion ?? 0;
      a.status = 'failed';
      a.error = err.message;
      a.rawOutput = raw;
      if (err.diagnostics) a.diagnostics = err.diagnostics;
      delete a.output;
      delete a.checked;
      invalidatedBy = index;
      history.status = 'incomplete';
    }
  }
  return history;
}
