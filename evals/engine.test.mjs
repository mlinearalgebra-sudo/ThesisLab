import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {readNative} from '../app/document-import.mjs';
import {rubric} from '../app/rubric.mjs';
import {plans} from '../app/prompts.mjs';
import {validateLegacy as validate, legacyLocateQuote as locateQuote, precheck} from '../app/validate.mjs';
import {makeItem, validItem} from '../app/knowledge.mjs';
import {makeAssumption, validAssumption, makeOverride, validOverride, applyOverrides, assumptionAlerts} from '../app/assumptions.mjs';
import {analyze} from '../app/logic-map.mjs';
import {createRun,execute} from '../app/pipeline.mjs';
import {normalizeUsage, textSize, tokenSummary, sectionScanner} from '../app/progress.mjs';
import {apiAdapter,endpoint} from '../app/adapter.mjs';
const report = readFileSync(new URL('../fixtures/逆风观察.txt',import.meta.url),'utf8').trim();
const mock = JSON.parse(readFileSync(new URL('../fixtures/mock-outputs.json',import.meta.url),'utf8')).stages;
const quote = '样本没有覆盖港口仓库。';
const newRun = (mode='deep',maxCalls=8) => createRun({report,mode,models:{default:'fixture',challenger:'second-model'},provider:'https://fixture.example/chat/completions',maxCalls});
function verdict(){
  return {brief:{tldr:'样本未覆盖港口，先观望等数据更新。',quote,bottom_line:'可采信观望框架。',
      takeaway:null,doubt:null,watch:{text:'补充港口仓库后再核对。',logicId:null},
      checks:[{logicId:'L2',point:'港口价格走势一致',relation:'unclear',basis:'unknown',
        reference:'文中没有提供港口基准。',support:'limited',reason:'样本不含港口。'}]},
    author_theses:[{assessment:'等待更全面样本。',quote}],findings:[
    {id:'F1',kind:'inherent_limitation',assessment:'覆盖有限。',quote,materiality:null,impact:'限定外推范围。'}],
    logic:[{id:'L1',role:'evidence',claim:'样本不含港口',origin:'author',quote,from:[],reliability:'solid',reason:'作者自述',findingIds:['F1']},
      {id:'L2',role:'assumption',claim:'隐含前提',origin:'model',quote:null,from:[],reliability:'questionable',reason:'未写明',findingIds:[]},
      {id:'L3',role:'conclusion',claim:'暂缓采购',origin:'author',quote,from:['L1','L2'],reliability:'plausible',reason:'相称',findingIds:[]}],
    dimensions:rubric.dimensions.map(([key],i) => ({key,status:'scored',score:[10,8,6,4,2][i],
      reason:'测试用分数',quotes:[quote],findingIds:['F1']})),disagreements:[]};
}
function output(stage){
  if (stage === 'quick') return {...verdict(),candidates:[]};
  if (stage === 'judge') return verdict();
  if (stage === 'curator') return {candidates:[]};
  const item = {assessment:stage,quote};
  return stage.endsWith('_reply') ? {responses:[{...item,position:'revise'}]} : {claims:[item]};
}
const skip = (d,status) => Object.assign(d,{status,score:null,quotes:[]});
test('加权得分 6.3；同一数字在基线等权为 6.0',() => {
  assert.equal(validate('judge',verdict(),report).overall,6.3);
  assert.equal(verdict().dimensions.reduce((s,d)=>s+d.score,0)/5,6);
});
test('不适用按剩余权重重算，且披露实际权重',() => {
  const v=verdict(); skip(v.dimensions[3],'not_applicable');
  const c=validate('judge',v,report);
  assert.equal(c.overall,Math.round((250+160+120+40)/85*10)/10);
  assert.equal(c.effectiveWeights[0].weight,25/85); assert.equal(c.effectiveWeights.length,4);
});
test('材料不足、全部不适用均无总分；真实零分仍是零',() => {
  const v=verdict(); skip(v.dimensions[0],'insufficient_material');
  assert.equal(validate('judge',v,report).overall,null);
  v.dimensions.forEach(d=>skip(d,'not_applicable')); assert.equal(validate('judge',v,report).status,'not_applicable');
  const v2=verdict(); v2.dimensions.forEach(d=>d.score=0); assert.equal(validate('judge',v2,report).overall,0);
});
test('精确 UTF-16 位置可还原引文；错引会拒绝',() => {
  const v=verdict(); const text='📑'+report;
  for(const x of validate('judge',v,text).locations) assert.equal(text.slice(x.start,x.end),x.quote);
  v.dimensions[1].quotes=['样本已覆盖港口仓库。']; assert.throws(()=>validate('judge',v,text),/定位/);
});
test('精确出现优先，排版回退返回 UTF-16 原文范围，保留引文与备份位置结构', () => {
  const original = '沪\n指：\u3000“变化 42.9％”\t（确认），\u00a0PE\n20！';
  const q = '沪指:"变化42.9%"(确认),PE 20!';
  const prefix = '📑摘要\n\n';
  const source = prefix + original + '后记';
  const expected = {start:prefix.length,end:prefix.length + original.length};
  assert.deepEqual(locateQuote(source, '  ' + q + '\t'), expected);
  assert.equal(source.slice(expected.start, expected.end), original);
  assert.deepEqual(validate('advocate',{claims:[{assessment:'观察',quote:q}]},source).locations,
    [{quote:q,...expected}]);
  const both = source + '\n\n' + q + q;
  assert.deepEqual(locateQuote(both,q), {start:source.length+2,end:source.length+2+q.length});
  for (const [source,q] of [['📚𠀀\r\n字','📚𠀀字'],['甲；乙？“丙”‘丁’—戊–己','甲;乙?"丙"\'丁\'-戊-己'],
    ['“PE\u00a0 \t20”','"PE 20"'],['a\r\nb','a b'],['涨 幅 + 5','涨幅+5'],
    ['第一，海外。\n\n第二，国内。','第一，海外。 第二，国内。'],['第一，海外。\r\n \t\r\n第二，国内。','第一，海外。\n\n第二，国内。']]) {
    assert.deepEqual(locateQuote(source,q),{start:0,end:source.length});
  }
});

test('限定排版回退不接受改字、词序、改数字、英文粘连或省略号跳句', () => {
  for (const [source,q] of [['上涨42.9％','上张42.9%'],['上涨42.9％','上涨42.8%'],
    ['上涨42.9％','上涨42。9%'],['先观察后判断','先判断后观察'],['10 20','1020'],
    ['PE\n20','PE20'],['PE\n\n20','PE20'],['10\t20％','1020%'],['PE20％','PE 20%'],['NET INCOME','NETINCOME'],
    ['Ａ股','A股'],['PE：20','pe:20'],['A中间有文字B','A...B'],['A中间有文字B','A…B'],
    ['甲\n\n中间有文字\n\n乙','甲乙'],['甲，乙','甲乙'],['甲\u200b乙','甲乙'],
    ['没有预期词',''],['空白','\n\t']]) {
    assert.equal(locateQuote(source,q),null,JSON.stringify([source,q]));
  }
});

test('连续跨空行原文可定位并按原区间恢复备份，改字仍被拒绝', async () => {
  const run = newRun('quick',1);
  const original = '上段原文。\n\n下段原文。';
  run.report += '\n\n' + original;
  const start = run.report.indexOf(original);
  const data = output('quick');
  data.candidates = [{type:'research_method',claim:'历史收藏',quote:original,conditions:[],inferences:[]}];
  const checked = validate('quick',data,run.report);
  assert.deepEqual(checked.locations.find(l => l.quote === original),{quote:original,start,end:start+original.length});
  run.status = 'complete';
  run.attempts = [{stage:'quick',model:'fixture',status:'ok',output:data,checked}];
  assert.deepEqual(readBackup(exportBackup([run])),[run]);
  assert.equal(makeItem(run,0,data.candidates[0]).quoteStart,start);
  run.report = run.report.replace(original,'上段原文。\n\n下段改文。');
  assert.throws(()=>readBackup(exportBackup([run])),/定位/);
});

test('定位失败披露原数组的字段路径，片段最多取 40 个 Unicode 字符', () => {
  const bad = '未找到' + '📑'.repeat(38) + '隐藏的末尾';
  const expected = '「' + '未找到' + '📑'.repeat(37) + '…」';
  const cases = [
    ['judge','brief.quote',v=>v.brief.quote=bad],['judge','logic[2].quote',v=>v.logic[2].quote=bad],
    ['judge','findings[0].quote',v=>v.findings[0].quote=bad],
    ['judge','author_theses[0].quote',v=>v.author_theses[0].quote=bad],
    ['judge','dimensions[1].quotes[1]',v=>{v.dimensions.reverse(); v.dimensions[1].quotes.push(bad);}],
    ['curator','candidates[0].quote',v=>v.candidates[0].quote=bad],
    ['curator','candidates[0].conditions[0]',v=>v.candidates[0].conditions=[bad]],
    ['challenger','claims[0].quote',v=>v.claims[0].quote=bad],
    ['advocate_reply','responses[0].quote',v=>v.responses[0].quote=bad],
  ];
  for (const [stage,path,change] of cases) {
    const data = output(stage);
    if (stage === 'curator') data.candidates = [{type:'research_method',claim:'观点',quote,conditions:[],inferences:[]}];
    change(data);
    assert.throws(()=>validate(stage,data,report), e=>e.message === '引文无法在提交正文中逐字定位（'+path+'：'+expected+'）');
  }
});

test('经排版定位的收藏保留原文区间、PDF 页码，并能恢复收藏和审核记录', async () => {
  const run = newRun('quick',1);
  const prefix = '【第 1 页】\n测试\n\n【第 2 页】\n';
  const original = '样本没\n有覆盖港口仓库。';
  run.report = prefix + original;
  run.documentSource = {name:'测试.pdf',summary:'文字层与 OCR'};
  const data = output('quick');
  const c = {type:'research_method',claim:'观察',quote,conditions:[quote],inferences:[]};
  data.candidates.push(c);
  await execute(run,{save:async()=>{},call:async()=>({content:data})});
  const item = makeItem(run,0,c);
  assert.ok(validItem(item));
  assert.equal(item.page,2);
  assert.equal(item.quoteStart,prefix.length);
  assert.equal(run.report.slice(item.quoteStart,item.quoteEnd),original);
  const backup = JSON.parse(JSON.stringify(exportBackup([run],[item])));
  assert.deepEqual(readBackup(backup),[run]);
  assert.deepEqual(backup.items,[item]);
});

test('仅已解析且校验失败的返回进入 rawOutput，失败记录按原样备份并可续跑', async () => {
  const run = newRun('quick',2), invalid = output('quick');
  invalid.logic[2].quote = '模型改写了这里。';
  let snapshot;
  const save = async value => { snapshot = structuredClone(value); };
  await assert.rejects(execute(run,{save,call:async()=>({content:JSON.stringify(invalid)})}),/logic\[2\]\.quote/);
  assert.equal(snapshot.status,'incomplete');
  const [attempt] = snapshot.attempts;
  assert.equal(attempt.status,'failed');
  assert.deepEqual(attempt.rawOutput,invalid);
  assert.ok(!Object.hasOwn(attempt,'output') && !Object.hasOwn(attempt,'checked'));
  for (const items of [undefined,[]]) {
    const restored = readBackup(JSON.parse(JSON.stringify(exportBackup([snapshot],items))));
    assert.deepEqual(restored,[snapshot]);
  }
  await execute(run,{save,call:async()=>({content:output('quick')})});
  assert.equal(run.status,'complete');
  assert.equal(run.attempts[1].rawOutput,undefined);
  const unparsed = newRun('quick',1);
  await assert.rejects(execute(unparsed,{save,call:async()=>({content:'{'})}));
  assert.equal(unparsed.attempts[0].rawOutput,undefined);
});
test('拒绝重复或缺失维度、越界分数、未知发现和无影响说明的缺陷',() => {
  for (const change of [
    v=>v.dimensions[1].key='decision',v=>v.dimensions.pop(),v=>v.dimensions[1].score=11,
    v=>v.dimensions[1].findingIds=['F2'],v=>v.findings[0].impact=' ',v=>v.findings[0].kind='confirmed_defect',
    v=>v.findings.push(v.findings[0]),v=>v.overall_score=10
  ]) {const v=verdict();change(v);assert.throws(()=>validate('judge',v,report));}
});
test('一页结论需要可定位的核心原句和审核结论',() => {
  for (const change of [v=>delete v.brief,v=>v.brief.quote='作者从未写过的话',v=>v.brief.bottom_line=' ',v=>v.brief.extra='x'])
    {const v=verdict();change(v);assert.throws(()=>validate('judge',v,report));}
});
test('推导图：来源须存在且无环，隐含前提不得冒充原文，至少一个结论',() => {
  for (const [change,msg] of [
    [v=>v.logic[2].from=['L9'],/不存在的节点/],
    [v=>{v.logic[0].from=['L3'];},/循环/],
    [v=>v.logic[2].from=['L3'],/不存在的节点/],
    [v=>v.logic[1].quote=quote,/隐含前提/],
    [v=>v.logic[0].quote='港口仓库全部覆盖',/定位/],
    [v=>v.logic[2].role='inference',/结论/],
    [v=>v.logic[0].reliability='likely',/可靠性/],
    [v=>v.logic[0].findingIds=['F9'],/不存在的发现/],
    [v=>v.logic.push({...v.logic[0]}),/重复/],
    [v=>v.logic[2].from=['L1','L1'],/重复/],
    [v=>v.logic=[],/不能为空/],
  ]) {const v=verdict();change(v);assert.throws(()=>validate('judge',v,report),msg);}
  const c=validate('judge',verdict(),report);
  assert.ok(c.locations.some(l=>l.quote===quote));
});
test('手写模拟输出符合当前合同',() => {
  assert.equal(validate('judge',mock.judge,report).overall,Math.round((7*25+5.5*20+7*20+4.5*20)/85*10)/10);
  validate('curator',mock.curator,report);
  for (const s of ['advocate','challenger','advocate_reply','challenger_reply']) validate(s,mock[s],report);
});
test('知识候选区分作者条件与模型补充，引文不匹配会拒绝',() => {
  const c={type:'research_method',claim:'观察抗跌',quote,conditions:[quote],inferences:['可另查库存']};
  assert.equal(validate('curator',{candidates:[c]},report).locations.length,2);
  c.conditions=c.inferences; assert.throws(()=>validate('curator',{candidates:[c]},report),/定位/);
});
test('一次盲审、一次交叉、一次裁决及提炼，输入隔离与独立模型可追溯',async () => {
  const run=newRun(); const calls=[];
  await execute(run,{save:async()=>{},call:async req=>{
    const data=JSON.parse(req.messages[1].content); assert.equal(data.report,report);
    calls.push({stage:req.stage, keys:Object.keys(data).sort(), model:req.model});
    return {content:output(req.stage),model:'served',usage:{total_tokens:13}};
  }});
  assert.equal(run.status,'complete'); assert.deepEqual(calls.map(x=>x.stage),plans.deep);
  assert.deepEqual(calls[0].keys,['report']); assert.deepEqual(calls[1].keys,['report']);assert.equal(calls[1].model,'second-model');
  assert.deepEqual(calls[2].keys,['advocate','challenger','report']); assert.deepEqual(calls[3].keys,calls[2].keys);
  assert.deepEqual(calls[4].keys,['advocate','advocate_reply','challenger','challenger_reply','report']);
  assert.deepEqual(calls[5].keys,['judgment','report']);
  assert.ok(run.attempts.every(a=>a.actualModel==='served' && a.elapsedMs>=0 && a.usage.total_tokens===13));
});
test('失败审查未完成，恢复只重试失败阶段，并保存失败记录',async () => {
  let snapshot; const save=async r=>{snapshot=structuredClone(r);};
  let n=0;
  await assert.rejects(execute(newRun(),{save,call:async({stage})=>({content:++n===4 ? 'invalid JSON':output(stage)})}));
  assert.equal(snapshot.status,'incomplete'); assert.equal(snapshot.attempts.length,4);
  const retry=[];
  await execute(snapshot,{save,call:async({stage})=>{retry.push(stage);return {content:output(stage)};}});
  assert.deepEqual(retry,['challenger_reply','judge','curator']);assert.equal(snapshot.attempts.length,7);
  assert.equal(snapshot.attempts[3].status,'failed');assert.equal(snapshot.status,'complete');
});
test('刷新后预留调用仍计入预算，不会导致自动重试',async()=>{
  const r=newRun('quick',1);r.attempts=[{stage:'quick',status:'running'}];r.status='running';
  await assert.rejects(execute(r,{save:async()=>{},call:assert.fail}),/预算/);
  assert.equal(r.status,'incomplete');assert.equal(r.attempts[0].status,'interrupted');
});
test('快审只有一次请求，完成后再执行不重发，不兼容版本拒绝续跑',async()=>{
  const r=newRun('quick',1); const save=async()=>{};
  await execute(r,{save,call:async()=>({content:output('quick')})});
  assert.equal(r.status,'complete');assert.equal(r.attempts.length,1);
  await execute(r,{save,call:assert.fail});r.flowVersion='old';
  await assert.rejects(execute(r,{save,call:assert.fail}),/引擎/);
  const old=newRun('quick',1); old.promptVersion='research-review-candidate.1';
  await assert.rejects(execute(old,{save,call:assert.fail}),/引擎/);
});
test('API 地址不接受 URL 凭据、参数或远程明文',()=>{
  for(const url of ['https://user:pass@a','https://a?key=1','http://remote.test/v1']) assert.throws(()=>endpoint(url));
  assert.equal(endpoint('http://localhost:11434/v1/'),'http://localhost:11434/v1/chat/completions');
});
import {readBackup,exportBackup,legacyReports} from '../app/backup.mjs';
test('备份往返重新核对分数与引文；拒绝重复、篡改和伪完成',async()=>{
  const r = newRun('quick',1);
  await execute(r,{save:async()=>{},call:async()=>({content:output('quick')})});
  assert.deepEqual(readBackup(exportBackup([r])),[r]);
  assert.throws(()=>readBackup(exportBackup([r,r])),/ID/);
  for (const change of [x=>x.attempts.pop(),x=>x.attempts[0].checked.overall=9,x=>x.report='另一个原文',
    x=>x.attempts[0].output.logic[0].quote='港口仓库全部覆盖',x=>x.promptVersion='research-review-candidate.0']) {
    const bad = structuredClone(r); change(bad); assert.throws(()=>readBackup(exportBackup([bad])));
  }
});
test('candidate.1 历史运行仍可按原版本校验恢复（EXP-001 存档）',()=>{
  const dir = new URL('./cases/core/CORE-04/input/candidate-1/',import.meta.url);
  const runs = ['deep.json','quick-cli.json','quick-browser.json','quick-interrupted.json']
    .map(f=>JSON.parse(readFileSync(new URL(f,dir),'utf8')));
  assert.equal(readBackup(exportBackup(runs)).length,4);
  const deep = runs[0]; const judge = deep.attempts.find(a=>a.stage==='judge');
  assert.equal(judge.checked.overall,6);
  assert.throws(()=>validate('judge',judge.output,deep.report),/字段/);
});
test('原版备份只取所选报告原文、标题和 ID，隔离历史审核和用户观点',()=>{
  const doc={id:'123',title:'合成',text:report};
  assert.deepEqual(legacyReports({schemaVersion:1,reports:[{...doc,notes:'个人偏好'}],audits:[{score:1}]}),[doc]);
});

test('增量 JSON 仅识别合同顶层字段，跨块转义、嵌套及完整数组项', () => {
  const scan = sectionScanner('quick');
  const brief = {title:'"logic":[1] \\ }\n',logic:[3],nest:[{other:42}]};
  for (const c of '{"brief":'+JSON.stringify(brief)+',"lo\\u0067ic":[') scan(c);
  assert.deepEqual(scan(''),{seen:['brief','logic'],complete:['brief'],current:'logic',counts:{logic:0},total:7});
  scan('{"from":[{"title":"}],\\"logic\\":"}],"n":34');
  assert.equal(scan('').counts.logic,0);
  assert.equal(scan('}').counts.logic,1);
  assert.equal(scan(',[],false,34,"x","",null]').counts.logic,7);
  assert.equal(scan(',"logic":[{},{}],"findings":[]}').counts.logic,7);
  for (const stage of [...plans.deep,'quick']) {
    const track = sectionScanner(stage), data = output(stage);
    for (const c of JSON.stringify(data)) track(c);
    const state = track('');
    assert.deepEqual(new Set(state.complete),new Set(Object.keys(data)));
    for (const [key,items] of Object.entries(data)) if (Array.isArray(items))
      assert.equal(state.counts[key],items.length);
  }
});

test('用量分项替换估算，逐次汇总，缓存不重复加总', () => {
  assert.deepEqual(textSize('A研😀'),{chars:3,bytes:8,estimatedTokens:3});
  assert.deepEqual(normalizeUsage({input_tokens:10,output_tokens:3,cached_input_tokens:8}),
    {prompt_tokens:10,completion_tokens:3,cached_input_tokens:8,total_tokens:13});
  assert.deepEqual(normalizeUsage({prompt_tokens:0}),{prompt_tokens:0});
  assert.equal(normalizeUsage({completion_tokens:-1,reasoning:5}),null);
  const attempts = [{usage:{prompt_tokens:0},sizes:{output:{bytes:8}}},{usage:{completion_tokens:2}}];
  assert.equal(tokenSummary(attempts,'input'),'0 实测 + 1 次未知');
  assert.equal(tokenSummary(attempts,'output'),'2 实测 + 3 估算');
});

test('预留后上报每次实际消息大小，收到内容后计算进展，落盘失败不完成',async () => {
  const run = newRun('quick'), events = [];
  const content = JSON.stringify(output('quick'));
  let committed;
  await assert.rejects(execute(run,{
    save:async snap => { if (snap.status === 'complete') throw Error('disk'); committed = structuredClone(snap); },
    onProgress:e => events.push(e),
    call:async req => {
      assert.deepEqual(events[0].sizes.input,textSize(JSON.stringify(req.messages)));
      assert.equal(committed.attempts.length,1);
      for (const text of content) req.onProgress({text});
      return {content,usage:{input_tokens:42,output_tokens:11}};
    },
  }),/disk/);
  assert.deepEqual(events.at(-1).sizes.output,textSize(content));
  assert.equal(events.at(-1).blocks.complete.length,7);
  assert.notEqual(run.status,'complete');
  assert.equal(committed.attempts[0].status,'running');
  assert.deepEqual(run,committed);
});

test('SSE 按字节拆包、UTF-8、CRLF、多行 data、尾部用量及 DONE', async t => {
  const chunks = [
    ': ping','',
    'data: {"choices":[{"delta":{"reasoning_content":"内部推理"}}]}','',
    'data: {"model":"served",','data: "choices":[{"index":0,"delta":{"content":"观😀"}}]}','',
    'data: {"choices":[{"delta":{"content":"察"},"finish_reason":"stop"}]}','',
    'data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":4,"prompt_tokens_details":{"cached_tokens":7}}}','',
    'data: [DONE]','','',
  ].join('\r\n');
  t.mock.method(globalThis,'fetch',async (_,req) => {
    assert.deepEqual(JSON.parse(req.body).stream_options,{include_usage:true});
    assert.equal(JSON.parse(req.body).stream,true);
    return new Response(new ReadableStream({start(c) {
      for (const byte of new TextEncoder().encode(chunks)) c.enqueue(Uint8Array.of(byte));
      c.close();
    }}),{headers:{'content-type':'text/event-stream'}});
  });
  const events = [];
  const result = await apiAdapter('https://mock','')({model:'mock',messages:[],onProgress:e => events.push(e)});
  assert.equal(result.content,'观😀察');
  assert.ok(events.some(event => event.status === '模型正在分析'));
  assert.doesNotMatch(JSON.stringify(events),/内部推理/);
  assert.deepEqual(events.filter(e => e.text).map(e => e.text),['观😀','察']);
  assert.deepEqual(result.usage,{prompt_tokens:12,completion_tokens:4,total_tokens:16,cached_input_tokens:7});
});

test('普通 JSON 单次消费；仅显式拒绝流设置才降级；流中断禁止重放',async t => {
  const bodies = [];
  const json = {model:'mock',choices:[{message:{content:'abc'}}]};
  let responses = [];
  t.mock.method(globalThis,'fetch',async (_,req) => {
    bodies.push(JSON.parse(req.body)); return responses.shift();
  });
  const call = () => apiAdapter('https://mock','')({model:'mock',messages:[]});
  responses = [Response.json(json)];
  assert.equal((await call()).content,'abc');
  assert.equal(bodies.length,1);
  responses = [new Response('unknown field stream_options',{status:422}),Response.json(json)];
  assert.equal((await call()).content,'abc');
  assert.equal(bodies.length,3);
  assert.equal(bodies[2].stream,undefined);
  responses = [Response.json({error:{param:'model',message:'unknown model'},request:{stream:true,stream_options:{include_usage:true}}},{status:400})];
  await assert.rejects(call(),/400/);
  responses = [new Response('data: {"choices":[{"delta":{"content":"abc"}}]}\n\n',{headers:{'content-type':'text/event-stream'}})];
  await assert.rejects(call(),/中断/);
  assert.equal(bodies.length,5);
});

test('快审与深审的预算下界、上界及持久化预留失败', async () => {
  for (const [mode,minimum] of [['quick',1],['deep',6]]) {
    for (const max of [minimum-1,13,minimum+.5]) assert.throws(() => newRun(mode,max),/上限/);
    for (const max of [minimum,12]) assert.equal(newRun(mode,max).maxCalls,max);
  }
  const run = newRun('quick',1);
  await assert.rejects(execute(run,{call:assert.fail,save:async () => { throw Error('disk'); }}),/disk/);
  assert.equal(run.attempts.length,0);
  assert.equal(run.status,'ready');
});

test('中断保留已收到的实测分项，继续时分别统计两次尝试', async () => {
  const run = newRun('quick',2), save = async () => {};
  const controller = new AbortController();
  await assert.rejects(execute(run,{save,signal:controller.signal,call:async ({onProgress,signal}) => {
    onProgress({text:'{"logic":[',usage:{input_tokens:31}});
    controller.abort();
    signal.throwIfAborted();
  }}));
  assert.deepEqual(run.attempts[0].usage,{prompt_tokens:31});
  await execute(run,{save,call:async () => ({content:output('quick'),usage:{input_tokens:41,output_tokens:11}})});
  assert.equal(run.status,'complete');
  assert.equal(tokenSummary(run.attempts,'input'),'72 实测');
  assert.equal(tokenSummary(run.attempts,'output'),'11 实测 + 4 估算');
});

test('旧模型来源在落盘和请求前停止，可读的原始快照保持一致', async () => {
  const dir = new URL('./cases/core/CORE-04/input/candidate-1/',import.meta.url);
  const old = JSON.parse(readFileSync(new URL('quick-interrupted.json',dir),'utf8'));
  const original = structuredClone(old);
  await assert.rejects(execute(old,{save:assert.fail,call:assert.fail}),/原文新建审核/);
  assert.deepEqual(old, original);
});

test('导入桥区分公网 Access 过期、静态页面与用户取消，固定同源凭据', async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis,'location');
  Object.defineProperty(globalThis,'location',{configurable:true,value:new URL('https://example.test')});
  t.after(() => {
    if (previous) Object.defineProperty(globalThis,'location',previous);
    else delete globalThis.location;
  });
  let response;
  t.mock.method(globalThis,'fetch', async (url,opts) => {
    assert.equal(url,'/_thesislab/import/session');
    assert.equal(opts.credentials,'same-origin');
    assert.equal(opts.redirect,'error');
    return response();
  });
  const call = signal => readNative(new Blob(['x']),'png',signal);
  for (const [reply,error] of [
    [() => { throw new TypeError('redirect'); }, /刷新页面重新登录/],
    [() => new Response('<html>login</html>',{headers:{'Content-Type':'text/html; charset=UTF-8'}}), /刷新页面重新登录/],
    [() => new Response('not found',{status:404,headers:{'Content-Type':'text/html'}}), /未连接 Mac 桥接服务/],
    [() => new Response('static'), /未连接 Mac 桥接服务/],
    [() => Response.json({error:'此公网入口需经 Cloudflare Access 鉴权访问。'},{status:403}), /HTTP 403.*Cloudflare Access/],
  ]) {
    response = reply;
    await assert.rejects(call(),error);
  }
  response = () => { throw new DOMException('stopped','AbortError'); };
  await assert.rejects(call(AbortSignal.abort()),{name:'AbortError'});
});

test('个人假设库与逻辑节点覆写：不篡改原判、重算薄弱环节、标记证伪并支持 v3 备份往返', async () => {
  const run = newRun('quick',1);
  await execute(run,{save:async()=>{},call:async()=>({content:output('quick')})});
  const nodes = run.attempts[0].output.logic;
  const target = nodes[1]; // L2 questionable
  assert.equal(target.reliability,'questionable');

  const a = makeAssumption({title:'核心前提成立',rationale:'已用高频数据交叉验证',falsification:'若库存连续三周上升则证伪'});
  assert.ok(validAssumption(a));
  assert.throws(() => makeAssumption({title:' ',rationale:'无标题'}));
  assert.throws(() => makeOverride({run,node:target,userReliability:'solid',note:' '}));

  const ov = makeOverride({run,node:target,userReliability:'solid',note:'个人复核通过',assumption:a});
  assert.ok(validOverride(ov));

  const personal = applyOverrides(nodes,[ov],[a],'personal');
  const modelView = applyOverrides(nodes,[ov],[a],'model');
  assert.equal(target.reliability,'questionable'); // 原始节点不可被篡改
  assert.equal(personal[1].effectiveReliability,'solid');
  assert.equal(modelView[1].effectiveReliability,'questionable');
  assert.equal(analyze(personal).weak.length,0);
  assert.equal(analyze(modelView).weak.length,1);

  const falsified = {...a,status:'falsified'};
  const alerted = applyOverrides(nodes,[ov],[falsified],'personal');
  assert.equal(alerted[1].assumptionAlert,'falsified');
  assert.equal(assumptionAlerts([falsified],[ov]).flagged.length,1);

  const v3 = exportBackup([run],[],[falsified],[ov]);
  assert.equal(v3.version,3);
  assert.deepEqual(readBackup(JSON.parse(JSON.stringify(v3))),[run]);

  const badA = structuredClone(v3); badA.assumptions[0].status = 'unknown';
  assert.throws(() => readBackup(badA),/个人假设/);
  const badO = structuredClone(v3); badO.overrides[0].id = 'wrong';
  assert.throws(() => readBackup(badO),/覆写/);
});

test('DeepSeek 官方根路径、v1、余额和鉴权错误', async t => {
  for (const base of ['https://api.deepseek.com','https://api.deepseek.com/v1']) {
    assert.equal(endpoint(base + '/'),base + '/chat/completions');
  }
  let status = 401;
  t.mock.method(globalThis,'fetch', async () => new Response('synthetic',{status}));
  const call = apiAdapter(endpoint('https://api.deepseek.com'),'');
  await assert.rejects(call({messages:[],model:'deepseek-chat'}),/401.*API Key/);
  status = 402;
  await assert.rejects(call({messages:[],model:'deepseek-reasoner'}),/402.*余额/);
});

test('主链只选择真实父子边，保留分支、短链与缺字段历史的语义', async () => {
  const {mainChain} = await import('../app/report.mjs');
  const nodes = [
    {id:'A'}, {id:'B',from:['A']}, {id:'C',from:['B']}, {id:'D',from:['C']},
    {id:'E',from:['D']}, {id:'side',reliability:'broken'},
    {id:'end',role:'conclusion',from:['E','side']},
  ];
  assert.deepEqual(mainChain(nodes).map(n => n.id),['B','C','D','E','end']);
  assert.deepEqual(mainChain([nodes[0]]),[nodes[0]]);
  assert.deepEqual(mainChain(),[]);
});

test('candidate.4 分开判断直觉和文内证据，无参照或无可复核判断时允许留空', () => {
  const v = verdict();
  const item = v.brief.checks[0];
  for (const relation of ['aligned','surprising','unclear']) {
    for (const support of ['sufficient','limited','unclear']) {
      Object.assign(item,{basis:relation === 'unclear' ? 'unknown' : 'hypothesis',relation,support});
      assert.equal(validate('judge',v,report).overall,6.3);
    }
  }
  for (const [key,value] of [['support','verified'],['relation','consensus'],['basis','market'],['reason',''],['reference',' ']]) {
    const dirty = structuredClone(v);
    dirty.brief.checks[0][key] = value;
    assert.throws(() => validate('judge',dirty,report));
  }
  v.brief.checks = [];
  v.brief.watch = null;
  assert.equal(validate('judge',v,report).overall,6.3);
});

test('速读剔除重复判断、错误关联和冒充作者条件的模型前提，备份保留原始输出', async () => {
  const v=structuredClone(mock.judge);
  const b=v.brief;
  b.takeaway.findingId='F4';
  b.doubt.findingId='F99';
  b.watch.logicId='L8';
  b.checks.push({...b.checks[0],logicId:'L5',point:b.checks[0].point+'。'},
    {...b.checks[0],point:'重复节点',relation:'aligned'}, {...b.checks[0],logicId:'L999'});
  assert.throws(()=>validate('judge',v,report),/速读关联/);
  const run=newRun('quick',1);
  await execute(run,{save:async()=>{},call:async()=>({content:{...v,candidates:[]}})});
  const a=run.attempts[0];
  assert.equal(a.checked.removedReferences.length,6);
  assert.deepEqual(a.output.brief.checks,mock.judge.brief.checks);
  for (const key of ['watch','takeaway','doubt']) assert.equal(a.output.brief[key],null);
  assert.deepEqual(a.rawOutput.brief,b);
  assert.deepEqual(readBackup(JSON.parse(JSON.stringify(exportBackup([run])))),[run]);
});

test('candidate.3 速读导览校验（tldr / 常识 / 反常识类型与关联清理）并兼容 candidate.2 历史记录', () => {
  const version='research-review-candidate.3';
  function oldVerdict() {
    return {...verdict(),brief:{tldr:'速读。',question:'是否扩大采购？',thesis:'先观望。',stance:'观望',quote,bottom_line:'可采信观望框架。',
      common_sense:[{point:'样本不全时先观望符合常识。',logicIds:['L1','L3']}],
      counter_intuitive:[{kind:'questionable',point:'隐含前提未验证。',why:'需要后续数据验证。',logicIds:['L2'],findingIds:['F1']}]}};
  }
  for (const change of [
    v => v.brief.tldr = ' ',
    v => v.brief.counter_intuitive[0].kind = 'invalid',
    v => v.brief.common_sense[0].logicIds = ['L999'],
    v => v.brief.counter_intuitive[0].findingIds = ['F999'],
  ]) {
    const v = oldVerdict();
    change(v);
    assert.throws(() => validate('judge', v, report, version));
  }
  // precheck 会清理无效的 logicIds/findingIds 而不炸毁报告
  const dirty = oldVerdict();
  dirty.brief.common_sense[0].logicIds = ['L1', 'L999'];
  dirty.brief.counter_intuitive[0].findingIds = ['F1', 'F999'];
  const cleaned = precheck('judge', dirty, report, version);
  assert.deepEqual(cleaned.output.brief.common_sense[0].logicIds, ['L1']);
  assert.deepEqual(cleaned.output.brief.counter_intuitive[0].findingIds, ['F1']);
  assert.equal(cleaned.checked.removedReferences.length, 2);

  const run=newRun('quick',1);
  run.promptVersion=version;
  const raw={...oldVerdict(),candidates:[]};
  run.attempts=[{stage:'quick',status:'ok',model:run.models.quick,...precheck('quick',raw,report,version)}];
  run.status='complete';
  assert.deepEqual(readBackup(JSON.parse(JSON.stringify(exportBackup([run])))),[run]);

  // candidate.2 历史五字段 brief 仍能通过原版本校验
  const v2 = verdict();
  v2.brief = {question:'是否扩大采购？',thesis:'先观望。',stance:'观望',quote,bottom_line:'可采信观望框架。'};
  assert.equal(validate('judge', v2, report, 'research-review-candidate.2').overall, 6.3);
});

test('多模态纯图片审核：构造 image_url 消息、支持【图N】引证、备份往返与纯文本模型 400 提示', async t => {
  const pngDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const run = createRun({
    report: '',
    images: [{id:'图1', name:'营收走势.png', dataUrl:pngDataUrl, mimeType:'image/png', width:800, height:600}],
    mode: 'quick',
    models: {default: 'gemini-vision'},
    provider: 'https://fixture.example/chat/completions',
    maxCalls: 3,
  });
  let sentMessages = null;
  const imgQuote = '【图1】2025Q3 营收柱状图显示同比增长 42%';
  const imgOutput = {
    brief: {
      tldr: '图表显示公司 2025Q3 营收同比高增 42%，但未给出利润与现金流佐证。',
      quote: imgQuote,
      bottom_line: '可作为跟踪线索，不可单独用于追高。',
      takeaway:null, doubt:null, watch:{text:'核对现金流。',logicId:null},
      checks:[{logicId:'L1',point:'单季营收同比增长 42%',relation:'unclear',basis:'unknown',
        reference:'附图缺少历年对照。',support:'sufficient',reason:'图中明确标注 42%。'}],
    },
    author_theses: [{assessment:'2025Q3 营收同比增 42%。', quote:imgQuote}],
    logic: [{id:'L1', role:'conclusion', claim:'单季营收大幅加速', origin:'author', quote:imgQuote, from:[], reliability:'unverified', reason:'来自单张图表', findingIds:[]}],
    findings: [],
    dimensions: rubric.dimensions.map(([key]) => ({key, status:'scored', score:6, reason:'仅图表', quotes:[imgQuote], findingIds:[]})),
    disagreements: [],
    candidates: [],
  };
  await execute(run, {
    save: async () => {},
    call: async req => {
      sentMessages = req.messages;
      return {content: JSON.stringify(imgOutput), model: 'gemini-vision'};
    },
  });
  assert.equal(run.status, 'complete');
  assert.ok(Array.isArray(sentMessages[1].content));
  assert.ok(sentMessages[1].content.some(p => p.type === 'image_url' && p.image_url.url === pngDataUrl));
  assert.equal(run.attempts[0].checked.reportCounts.unmatched, 0);
  assert.ok(run.attempts[0].checked.locations.every(l => l.repairType === 'image' && l.imageIndex === 0));
  // 备份与恢复往返校验
  const restored = readBackup(JSON.parse(JSON.stringify(exportBackup([run]))));
  assert.equal(restored.length, 1);
  assert.equal(restored[0].images[0].dataUrl, pngDataUrl);

  // 纯文本模型返回 400 不支持 image_url 时给出中文提示
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({error:{message:'image_url is not supported by this model'}}), {status:400}));
  const call = apiAdapter(endpoint('https://api.deepseek.com'), 'sk-test');
  await assert.rejects(call({messages: sentMessages, model:'deepseek-chat'}), /不支持图片输入/);
});
