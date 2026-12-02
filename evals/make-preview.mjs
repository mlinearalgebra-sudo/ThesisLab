// 用手写模拟输出生成可离线预览的运行记录（不调用模型）。node evals/make-preview.mjs
import {readFile,writeFile} from 'node:fs/promises';
import {simulateRun} from '../app/pipeline.mjs';
const root = new URL('../fixtures/',import.meta.url);
const report = (await readFile(new URL('逆风观察.txt',root),'utf8')).trim();
const {stages} = JSON.parse(await readFile(new URL('mock-outputs.json',root),'utf8'));
const outputs = {...stages,quick:{...stages.judge,...stages.curator}};
for (const mode of ['deep','quick']) {
  const run = await simulateRun({report,mode,models:{default:'mock-handwritten'},maxCalls:mode === 'deep' ? 8 : 3},outputs);
  let t = Date.parse('2026-11-26T15:00:00Z');
  run.createdAt = new Date(t).toISOString();
  for (const a of run.attempts) { a.startedAt = new Date(t).toISOString(); a.elapsedMs = 0; t += 1000; }
  run.note = '手写模拟输出，仅供界面预览，不是模型结果。';
  const file = new URL(`preview-${mode}.mock.json`,root);
  await writeFile(file,JSON.stringify(run,null,2)+'\n');
  console.log(file.pathname,run.status);
}
