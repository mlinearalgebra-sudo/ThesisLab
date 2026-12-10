import {supportsProvider} from './adapter.mjs';
import { plans, promptVersion, flowVersion, messages } from './prompts.mjs';
import { rubric } from './rubric.mjs';
import { precheck, downstream, reviewHistory } from './validate.mjs';
import {sectionScanner, textSize, normalizeUsage, estimateTokens} from './progress.mjs';

export function createRun({report = '', images = [], mode, models, provider, maxCalls}) {
  const hasImages = Array.isArray(images) && images.length > 0;
  if ((!report.trim() && !hasImages) || !Object.hasOwn(plans, mode)) throw Error('请选择模式并填写原文或添加图片');
  const plan = plans[mode];
  if (!Number.isInteger(maxCalls) || maxCalls < plan.length || maxCalls > 12) throw Error('调用上限应在所需阶段数与 12 之间');
  const selected = Object.fromEntries(plan.map(stage => {
    const model = models[stage] || models.default;
    if (!model?.trim()) throw Error('请填写模型名称');
    return [stage, model.trim()];
  }));
  const run = {id: crypto.randomUUID(), createdAt: new Date().toISOString(), mode, report, provider, maxCalls,
    models: selected, rubric: structuredClone(rubric), promptVersion, flowVersion, status:'ready', attempts:[]};
  if (hasImages) run.images = images.map((img, i) => ({
    id: img.id || '图' + (i + 1),
    name: img.name || '附图' + (i + 1),
    dataUrl: img.dataUrl,
    mimeType: img.mimeType || 'image/jpeg',
    width: img.width || 0,
    height: img.height || 0,
  }));
  return run;
}

// 调用者须独占本次运行。每次请求前先持久化预留次数，刷新或断网也不会绕过预算。
export async function execute(run, options) {
  if (!supportsProvider(run.provider)) throw Error('此审核的模型来源只供查阅，请用此原文新建审核。');
  return runStages(run, options);
}

// An offline example consumes only the supplied stage values, with no I/O callbacks.
export async function simulateRun(options, outputs) {
  const run = createRun({...options, provider:'mock'});
  return runStages(run, {save:async () => {}, call:async ({stage,model}) => ({content:outputs[stage], model})});
}

async function runStages(run, {call, save, signal, onProgress}) {
  if (run.promptVersion !== promptVersion || run.rubric.version !== rubric.version || run.flowVersion !== flowVersion)
    throw Error('此记录需用创建时的审核引擎恢复');
  const previousStatus = run.status;
  Object.assign(run,reviewHistory(run,true));
  if (run.status === 'complete') {
    if (previousStatus !== 'complete') await save(run);
    return run;
  }
  const reports = [];
  const results = {};
  for (const attempt of run.attempts) {
    if (attempt.status === 'ok') {
      results[attempt.stage] = downstream(attempt);
      if (attempt.stage === 'judge') reports.push(attempt.checked);
    }
    if (attempt.status === 'running') { attempt.status = 'interrupted'; attempt.error = '上次请求未收到并持久化结果'; }
  }
  for (const stage of plans[run.mode]) {
    if (Object.hasOwn(results,stage)) continue;
    if (run.attempts.length >= run.maxCalls || signal?.aborted) {
      run.status = 'incomplete';
      await save(run);
      throw Error(signal?.aborted ? '审核已停止，可继续剩余阶段' : '本次运行调用预算已用完');
    }
    const attempt = {stage, model: run.models[stage], startedAt: new Date().toISOString(), status:'running',
      usage:null, elapsedMs:null, actualModel:null};
    const request = messages(stage,run.report,results,run.images || []);
    const scan = sectionScanner(stage);
    const sizePayload = run.images?.length
      ? request.map(m => Array.isArray(m.content) ? {...m, content: m.content.map(p => p.type === 'image_url' ? {type:'image_url', image_url:{url:'[image]'}} : p)} : m)
      : request;
    attempt.sizes = {input:textSize(JSON.stringify(sizePayload)), output:textSize('')};
    let blocks = scan(''), status = '等待模型输出', highSurrogate = false;
    const update = event => {
      if (event.status) status = event.status;
      if (event.text) {
        const size = textSize(event.text);
        // Two separately encoded replacement characters become one UTF-8 scalar.
        if (highSurrogate && /^[\uDC00-\uDFFF]/.test(event.text)) { size.bytes -= 2; size.chars--; }
        highSurrogate = /[\uD800-\uDBFF]$/.test(event.text);
        attempt.sizes.output.bytes += size.bytes;
        attempt.sizes.output.chars += size.chars;
        attempt.sizes.output.estimatedTokens = estimateTokens(attempt.sizes.output.bytes);
        blocks = scan(event.text);
        status = '已收到模型输出';
      }
      if (event.usage) attempt.usage = normalizeUsage(event.usage);
      onProgress?.({stage, index:run.attempts.length - 1, status, blocks, sizes:structuredClone(attempt.sizes), usage:attempt.usage});
    };
    const previousStatus = run.status;
    run.status = 'running';
    run.attempts.push(attempt);
    try { await save(run); }
    catch (error) {
      run.attempts.pop();
      run.status = previousStatus;
      throw error;
    }
    const reservation = structuredClone(attempt);
    const started = performance.now();
    try {
      update({});
      signal?.throwIfAborted();
      const response = await call({stage, model:attempt.model, messages:request, signal, onProgress:update});
      if (!attempt.sizes.output.bytes) update({text:typeof response.content === 'string' ? response.content : JSON.stringify(response.content)});
      attempt.usage = normalizeUsage(response.usage) ?? attempt.usage;
      signal?.throwIfAborted();
      attempt.actualModel = response.model ?? null;
      const output = typeof response.content === 'string' ? JSON.parse(response.content) : response.content;
      try {
        const reviewed = precheck(stage,output,run.report,run.promptVersion,reports,undefined,run.images?.length || 0);
        if (reviewed.checked.unmatchedQuotes.length || reviewed.checked.removedReferences.length ||
            reviewed.checked.locations.some(l=>l.repairType !== 'image' && l.quote !== run.report.slice(l.start,l.end))) attempt.rawOutput = output;
        Object.assign(attempt,reviewed,{status:'ok'});
        results[stage] = downstream(reviewed);
        if (stage === 'judge') reports.push(reviewed.checked);
      } catch (error) {
        attempt.rawOutput = output;
        if (error.diagnostics) attempt.diagnostics = error.diagnostics;
        throw error;
      }
    } catch (err) {
      attempt.status = 'failed';
      attempt.error = err.message;
      run.status = 'incomplete';
    }
    attempt.elapsedMs = Math.round(performance.now() - started);
    const finished = attempt.status === 'ok' && stage === plans[run.mode].at(-1);
    const savedStatus = finished ? 'complete' : run.status;
    try { await save({...run,status:savedStatus}); }
    catch (error) {
      run.attempts[run.attempts.length - 1] = reservation;
      run.status = 'running';
      throw error;
    }
    run.status = savedStatus;
    if (attempt.status === 'failed') throw Error(stage + ' · ' + attempt.error);
  }
  return run;
}
