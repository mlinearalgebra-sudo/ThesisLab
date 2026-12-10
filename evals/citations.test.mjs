import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {citationLocator} from '../app/citations.mjs';
import {precheck,reviewHistory,validateLegacy} from '../app/validate.mjs';
import {createRun,execute} from '../app/pipeline.mjs';
import {exportBackup,readBackup} from '../app/backup.mjs';
import {makeItem} from '../app/knowledge.mjs';
import {rubric} from '../app/rubric.mjs';

const id=process.argv[2];
const read=name=>JSON.parse(readFileSync(new URL('cases/citations/'+id+'/'+name,import.meta.url)));
const input=read('input/scenario.json'), expected=read('expected.json');
const candidate=quote=>({type:'research_method',claim:'合成观点',quote,conditions:[],inferences:[]});
const claim=quote=>({assessment:'合成判断',quote});
function decision(quote) {
  return {brief:{tldr:'样本观察与观望框架。',question:'问题',thesis:'结论',stance:'观望',quote,bottom_line:'复核数据',
    common_sense:[{point:'基础常识。',logicIds:['L1']}],counter_intuitive:[]},logic:[
    {id:'L1',role:'conclusion',origin:'author',claim:'观望',quote,from:[],findingIds:[],reason:'披露',reliability:'solid'}],
    findings:[],author_theses:[],disagreements:[],
    dimensions:rubric.dimensions.map(([key])=>({key,status:'scored',score:5,reason:'合成',quotes:[quote],findingIds:[]}))};
}
const runFor=(report,mode='quick')=>createRun({report,mode,maxCalls:mode==='quick'?2:8,models:{default:'fixture'},provider:'https://fixture.example/chat/completions'});
const save=async()=>{};
const exact=(source,q)=>citationLocator(source)(q);
if (id==='CIT-01') {
  const loc=exact(input.report,input.quote);
  assert.equal(loc.repairType,expected.repairType);
  assert.equal(input.report.slice(loc.start,loc.end),expected.source);
  assert.equal(loc.pageStart,expected.page);
  for (const ch of ['证','执','元','亿','吨','%','.','-','+','5','甲']) {
    const source='行业研判依据\n'+ch+'\n数据验证完成。';
    assert.ok(exact(source,'行业研判依据数据验证完成。').reason,ch);
    assert.equal(exact(source,ch).repairType,'exact');
  }
  assert.equal(exact(input.report,'证据与执行，-1.5 万元。').repairType,'exact');
  assert.equal(exact(input.report.replaceAll('    ',''),input.quote).repairType,'isolated-line');
  for (const unit of ['元','吨','万','亿']) {
    const repeated=input.report.replaceAll('    证','    '+unit);
    assert.ok(exact(repeated,input.quote).reason);
  }
  assert.equal(exact('价格为＋42．9％','价格为+42.9%').repairType,'layout');
  assert.ok(exact('变化-12.4%','12.4%').reason);
  assert.ok(exact('变化− 12.4%','12.4%').reason);
  assert.ok(exact('变化12.4 ％','变化12.4').reason);
  assert.ok(exact('变化+12.4%','12').reason);
} else if (id==='CIT-02') {
  const find=citationLocator(input.report), loc=find(input.quote);
  assert.equal(loc.start,expected.start); assert.equal(loc.end,expected.end);
  assert.equal(loc.pageStart,1); assert.equal(loc.pageEnd,2); assert.ok(loc.crossPage && loc.repaired);
  assert.equal(find('排版证据。').pageStart,expected.exactPage);
  assert.match(find('重复短句。').reason,/多页/);
  assert.equal(find(input.hint).pageStart,2);
  assert.ok(find('【第 9 页】重复短句。').reason);
  assert.ok(exact('【第 1 页】\nNET\n【第 2 页】\nINCOME','NETINCOME').reason);
  const run=runFor(input.report);
  const raw={...decision(input.hint),candidates:[candidate(input.quote)]};
  await execute(run,{save,call:async()=>({content:raw})});
  const item=makeItem(run,0);
  assert.equal(item.quoteStart,loc.start); assert.equal(item.quoteEnd,loc.end);
  const backup=JSON.parse(JSON.stringify(exportBackup([run],[item],[],[])));
  assert.deepEqual(readBackup(backup),[run]);
  assert.equal(backup.items[0].evidence[0].source,expected.source);
} else if (id==='CIT-04') {
  const {bad,same,distinct}=input.missingVariants;
  const valid=['现金流持平。','各项已复核。','存货下降。','规模平稳。'];
  const rawFor=(count,extras)=>({...decision(valid[0]),author_theses:[...valid.slice(1,count),...extras].map(claim),candidates:[]});
  const report=valid.join('\n');
  const warning=precheck('quick',rawFor(4,[bad,...same]),report).checked;
  assert.deepEqual([warning.reportCounts.unmatched,warning.reportCounts.total],[1,5]);
  assert.deepEqual(warning.unmatchedQuotes.map(q=>[q.path,q.quote]),[bad,...same].map((q,i)=>['author_theses['+(i+3)+'].quote',q]));
  assert.equal(precheck('quick',rawFor(3,[bad,...same]),report).checked.reportCounts.total,4);
  assert.throws(()=>precheck('quick',rawFor(2,[bad,...same]),report),/1\/3/);
  for (const other of distinct) assert.throws(()=>precheck('quick',rawFor(4,[bad,other]),report),/2\/6/,other);
  const verdict=precheck('judge',{...decision(valid[0]),author_theses:[...valid.slice(1),bad].map(claim)},report).checked;
  const aggregate=precheck('curator',{candidates:[candidate(same[0])]},report,undefined,[verdict]).checked;
  assert.deepEqual([aggregate.reportCounts.unmatched,aggregate.reportCounts.total],[1,5]);
  for (const [full,short] of input.sentenceVariants) {
    const second='另有业务已披露。', source='📑 '+full+'\n'+second;
    const raw={...decision(full),candidates:[candidate(second),candidate(short),candidate('虚构条目。')]};
    assert.throws(()=>precheck('quick',raw,source),err=>{
      const checked=err.diagnostics;
      assert.match(err.message,/1\/3/);
      assert.equal(checked.reportCounts.verified,2);
      const primary=checked.locations.find(l=>l.path==='brief.quote');
      const variant=checked.locations.find(l=>l.path==='candidates[1].quote');
      assert.equal(primary.start,3);
      assert.deepEqual([variant.start,variant.end,primary.end],[3,3+short.length,3+full.length]);
      assert.equal(source.slice(variant.start,variant.end),short);
      return true;
    });
  }
  const amounts=input.distinct;
  const semantic=precheck('judge',{...decision(amounts[0]),author_theses:amounts.map(claim)},amounts.join('\n'));
  assert.equal(semantic.checked.counts.verified,3);
  const repeated='【第 1 页】\n库存持平。\n【第 2 页】\n库存持平。';
  const pages=precheck('judge',{...decision('【第 1 页】库存持平。'),
    author_theses:['【第 1 页】库存持平','【第 2 页】库存持平','【第 2 页】库存持平。'].map(claim)},repeated);
  assert.equal(pages.checked.counts.verified,2);
  assert.deepEqual(pages.checked.locations.filter(l=>l.path.startsWith('author_theses')).map(l=>l.pageStart),[1,2,2]);
  for (const [i,[bad,total]] of input.rates.entries()) {
    const qs=Array.from({length:total},(_,j)=>'样本分项'+j+'已披露。');
    const report=qs.slice(bad).join('\n')||'空白对照。', core=qs.at(-1);
    const raw={...decision(core),candidates:qs.map(candidate)};
    raw.author_theses=Array.from({length:16},()=>claim(core));
    if (bad) raw.candidates.push(candidate(qs[0]));
    const run=runFor(report);
    const action=execute(run,{save,call:async()=>({content:raw})});
    if (expected.complete[i]) await action; else await assert.rejects(action);
    assert.equal(run.status,expected.complete[i]?'complete':'incomplete');
    const attempt=run.attempts[0], checked=attempt.checked??attempt.diagnostics;
    assert.equal(checked.reportCounts.total,total); assert.equal(checked.reportCounts.unmatched,bad);
    if (bad) assert.ok(checked.unmatchedQuotes.filter(u=>u.quote===qs[0]).length>=2);
  }
  const source='库存持平。采购更新。运价披露。', raw=decision('库存持平。');
  raw.author_theses=[claim('采购更新。'),claim('运价披露。'),claim('失配甲')];
  const deep=runFor(source,'deep'), calls=[];
  let retry=false;
  async function call({stage,messages}) {
    calls.push(stage);
    if (stage==='judge') {
      assert.match(messages[1].content,/无原文背书/);
      assert.ok(!messages[1].content.includes('辩论错引'));
      return {content:raw};
    }
    if (stage==='curator') {
      assert.ok(!messages[1].content.includes('失配甲'));
      return {content:{candidates:[candidate(retry?'库存持平。':'失配乙')]}};
    }
    const items=[claim('库存持平。'),claim('辩论错引')];
    return {content:stage.endsWith('reply')?{responses:items.map(c=>({...c,position:'retain'}))}:{claims:items}};
  }
  await assert.rejects(execute(deep,{call,save}),/2\/5/);
  const restored=readBackup(JSON.parse(JSON.stringify(exportBackup([deep]))))[0];
  retry=true;
  await execute(restored,{call,save});
  assert.equal(restored.status,'complete');
  assert.deepEqual(calls,['advocate','challenger','advocate_reply','challenger_reply','judge','curator','curator']);
  assert.equal(restored.attempts.at(-1).checked.reportCounts.total,4);
  const empty=precheck('curator',{candidates:[]},source);
  assert.equal(empty.checked.reportCounts.total,0);
  const totals=precheck('curator',{candidates:[candidate('新失配')]},source,undefined,
    [precheck('judge',{...decision('库存持平。'),author_theses:[claim('采购更新。'),claim('运价披露。')]},source).checked]);
  assert.equal(totals.checked.reportCounts.unmatched,1);
  assert.equal(totals.checked.reportCounts.total,4);
  const padded='\n  '+source+'\n', paddedRaw=decision('库存持平。');
  paddedRaw.author_theses=[claim(' 库存持平。'),claim('  库存持平。')];
  assert.equal(precheck('judge',paddedRaw,padded).checked.reportCounts.total,1);
  const checkpoint=structuredClone(restored);
  checkpoint.status='running';
  let saved;
  await execute(checkpoint,{call:assert.fail,save:async r=>{saved=structuredClone(r);}});
  assert.equal(saved.status,'complete');
  assert.deepEqual(readBackup(exportBackup([saved])),[saved]);
  // Legacy first-hit positions cannot resolve a repeated short quote across two pages.
  const old=runFor('【第 1 页】\n重复短句。\n【第 2 页】\n重复短句。','deep');
  for (const stage of ['advocate','challenger','advocate_reply','challenger_reply','judge','curator']) {
    const raw=stage==='judge'?decision('重复短句。'):stage==='curator'?{candidates:[candidate('重复短句。')]}:
      stage.endsWith('reply')?{responses:[]}:{claims:[]};
    old.attempts.push({stage,model:'fixture',status:'ok',output:raw,checked:validateLegacy(stage,raw,old.report)});
  }
  old.status='complete';
  const upgraded=reviewHistory(readBackup(exportBackup([old]))[0]);
  assert.equal(upgraded.status,'incomplete'); assert.equal(upgraded.attempts[4].status,'failed');
  assert.equal(upgraded.attempts[5].status,'superseded');
  assert.deepEqual(readBackup(exportBackup([upgraded])),[upgraded]);
} else if (id==='CIT-05') {

  const fromBrowser=read('input/browser-retry-v2.json');
  for (const change of [
    v=>v.items[0].candidate.claim='已篡改的观点',
    v=>v.items[0].candidate.inferences=['虚构的推断'],
    v=>v.items[0].evidence[0].reason='伪造的原因',
    v=>v.runs[0].attempts[0].rawOutput.candidates[0].quote='另一个原句',
    v=>{v.items[0].sourceAttempt=1; v.items[0].evidenceVersion=3;},
    v=>{v.runs[0].attempts[0].diagnostics.precheckVersion=3;},
  ]) {
    const forged=structuredClone(fromBrowser);
    change(forged);
    assert.throws(()=>readBackup(forged),/备份无效/);
  }
  const [retried]=readBackup(fromBrowser);
  const kept=fromBrowser.items[0], fresh=makeItem(retried,0);
  assert.equal(retried.status,'complete');
  assert.deepEqual(retried.attempts.map(a=>a.status),['failed','ok']);
  assert.deepEqual([kept.sourceAttempt,kept.candidate.quote,kept.quoteStart],[0,'200万元',null]);
  assert.deepEqual([fresh.sourceAttempt,fresh.candidate.quote,fresh.quoteStart],[1,'1,200万元',14]);
  assert.notEqual(kept.id,fresh.id);
  const both=exportBackup([retried],[kept,fresh],[],[]);
  const round=structuredClone(both);
  readBackup(round);
  assert.deepEqual(round,both);
  const wrongOrigin=structuredClone(both);
  wrongOrigin.items[0].sourceAttempt=1;
  assert.throws(()=>readBackup(wrongOrigin),/收藏快照与候选不符/);
  const noRecord=structuredClone(both);
  noRecord.runs[0].attempts.shift();
  assert.throws(()=>readBackup(noRecord),/备份无效/);
  const historical=read('input/precheck-v1.json');
  assert.equal(historical.runs[0].status,'complete');
  assert.equal(historical.items[0].quoteStart,16);
  const edited=structuredClone(historical);
  edited.runs[0].attempts[0].checked.locations[0].start++;
  assert.throws(()=>readBackup(edited),/原文不符/);
  const [migrated]=readBackup(historical);
  assert.equal(migrated.status,'incomplete');
  assert.equal(migrated.attempts[0].diagnostics.precheckVersion,3);
  assert.equal(historical.items[0].quoteStart,null);
  assert.ok(historical.items[0].evidence[0].reason);
  assert.deepEqual(readBackup(structuredClone(historical)),[migrated]);
  for (const {source,whole,aligned,reject} of input.amounts) {
    const locate=citationLocator(source), complete=locate(whole);
    assert.ok(Number.isSafeInteger(complete.start),whole);
    if (!complete.crossPage) assert.equal(source.slice(complete.start,complete.end),whole);
    if (aligned) {
      const alt=locate(aligned);
      assert.equal(alt.repairType,'layout');
      assert.deepEqual([alt.start,alt.end],[complete.start,complete.end]);
    }
    for (const bad of reject) {
      assert.ok(locate(bad).reason,source+' / '+bad);
      const run=runFor(source);
      let checkpoint;
      await assert.rejects(execute(run,{save:async r=>{checkpoint=structuredClone(r);},
        call:async()=>({content:{...decision(bad),candidates:[]}})}),/核心结论/);
      assert.equal(checkpoint.status,'incomplete');
      assert.equal(checkpoint.attempts[0].diagnostics.locations.length,0);
      assert.equal(readBackup(exportBackup([checkpoint]))[0].status,'incomplete');
    }
  }
  for (const [source,quote,span] of input.separate) {
    const loc=exact(source,quote);
    assert.deepEqual([loc.start,loc.end],[source.lastIndexOf(span),source.lastIndexOf(span)+span.length],source);
  }
  for (const [source,q] of input.pairs) {
    const {output,checked}=precheck('advocate',{claims:[claim(q)]},source);
    assert.equal(checked.locations.length,expected.matched,q);
    assert.deepEqual(checked.unmatchedQuotes.map(v=>[v.path,v.quote]),[['claims[0].quote',q]]);
    assert.equal(output.claims[0].quote,null);
  }
  const quotes=['样本甲','样本乙','样本丙','样本丁'], source=quotes.join('。');
  const base={...decision(quotes[0]),candidates:quotes.map(candidate)};
  for (const [change,pattern] of [[v=>v.brief.quote='证据失配',/核心结论/],
      [v=>delete v.brief,/字段/],[v=>delete v.logic,/字段/],[v=>delete v.dimensions,/字段/],
      [v=>v.brief.bottom_line=' ',/审核结论/],[v=>v.dimensions[0].score=10.1,/分数/],
      [v=>{v.logic.push({...v.logic[0],id:'L2',from:['L1']}); v.logic[0].from=['L2'];},/循环/],
      [v=>v.logic[0].origin='model',/隐含前提/]]) {
    const raw=structuredClone(base); change(raw);
    await assert.rejects(execute(runFor(source),{save,call:async()=>({content:raw})}),pattern);
  }
  await assert.rejects(execute(runFor(source),{save,call:async()=>({content:'{'})}),/quick/);
  for (const stage of ['advocate','challenger','advocate_reply','challenger_reply','judge','curator'])
    assert.throws(()=>precheck(stage,base,source),/字段/);
  base.logic[0].findingIds=['missing'];
  base.dimensions[0].findingIds=['missing2'];
  const result=precheck('quick',base,source);
  assert.deepEqual(result.output.logic[0].findingIds,[]);
  assert.deepEqual(result.checked.removedReferences.map(r=>r.path),['logic[0].findingIds[0]','dimensions[0].findingIds[0]']);
} else if (id==='CIT-06') {
  const body=input.line.repeat(Math.floor(input.bytes/Buffer.byteLength(input.line)));
  const source='【第 1 页】\n'+body+'期末仓储记录\n【第 2 页】\n仍在等待核实。';
  const started=performance.now(); let reference;
  for (let i=0;i<input.runs;i++) {
    const checked=precheck('advocate',{claims:['期末仓储记录仍在等待核实。','不存在的证据','观察记录'].map(claim)},source).checked;
    assert.equal(checked.locations[0].pageEnd,2);
    assert.equal(source.slice(checked.locations[0].start,checked.locations[0].end),'期末仓储记录\n【第 2 页】\n仍在等待核实。');
    assert.equal(checked.unmatchedQuotes[0].path,'claims[1].quote');
    if (reference) assert.deepEqual(checked,reference); else reference=checked;
  }
  const ms=performance.now()-started,rssMiB=process.resourceUsage().maxRSS/1024;
  console.log(JSON.stringify({bytes:Buffer.byteLength(source),runs:input.runs,ms,rssMiB,budget:[expected.ms,expected.rssMiB]}));
  assert.ok(ms<expected.ms && rssMiB<expected.rssMiB);
} else throw Error('unknown citation case '+id);
console.log('PASS '+id);
