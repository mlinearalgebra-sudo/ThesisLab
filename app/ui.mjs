import {reviewHistory} from './validate.mjs';
import { promptVersion } from './prompts.mjs';
import { createRun, execute } from './pipeline.mjs';
import { apiAdapter, endpoint, supportsProvider } from './adapter.mjs';
import { stable, exportBackup, readBackup, legacyReports } from './backup.mjs';
import { all, get, save, remove, restore, snapshot, allItems, allOverrides } from './storage.mjs';
import { setupLibrary } from './library.mjs';
import { setupAssumptions } from './assumptions-ui.mjs';
import { setupDocumentImport } from './document-import.mjs';
import { h, fmtDate, fmtMs, titleOf } from './dom.mjs';
import * as L from './labels.mjs';
import {livePanel,livePhase} from './live-panel.mjs';
import { renderReport } from './report.mjs';
import { buildDemoRun } from './sample-preview.mjs';

const el = id => document.getElementById(id);
function switchView(view) {
  el('workspace').hidden = view !== 'audit';
  el('backToActive').hidden = !activeTask || (view === 'audit' && current?.id === activeTask.run.id);
  el('library').hidden = view !== 'library';
  el('assumptions').hidden = view !== 'assumptions';
  el('newAudit').hidden = view === 'audit' && !current && !previewRun;
  el('auditView').setAttribute('aria-pressed', String(view === 'audit'));
  el('libraryView').setAttribute('aria-pressed', String(view === 'library'));
  el('assumptionsView').setAttribute('aria-pressed', String(view === 'assumptions'));
  window.scrollTo(0, 0);
}
const library = setupLibrary(async (item,record) => {
  const run = await get(item.runId);
  if (!run) throw Error('原审核已移除，条目中保留了采纳时的引文。');
  const view = render(run);
  el('report-tab-2')?.click();
  if (record?.reason) {
    setStatus('收藏引文未精确匹配原文 · 请人工核对');
  } else if (record && run.report.slice(record.start,record.end)===record.source) {
    view.showSource(record);
  }
}, switchView);
const assumptionsUI = setupAssumptions({
  switchView,
  openRunNode: async (runId, nodeId) => {
    const run = await get(runId);
    if (!run) throw Error('原审核已移除，条目中保留了覆写快照。');
    switchView('audit');
    render(run, { focusNodeId: nodeId });
    el('result').querySelector('#sec-logic')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  },
  onDataChanged: (focusRunId, focusNodeId) => {
    if (current && (!focusRunId || current.id === focusRunId)) {
      render(current, { refresh: true, focusNodeId });
    }
  },
});
el('auditView').onclick = () => switchView('audit');
el('libraryView').onclick = async () => {
  el('libraryList').replaceChildren();
  switchView('library');
  try { await library.refresh(); } catch (error) { el('libraryStatus').textContent = error.message; }
};
el('assumptionsView').onclick = async () => {
  switchView('assumptions');
  try { await assumptionsUI.refresh(); } catch (error) { el('assumptionsStatus').textContent = error.message; }
};
document.addEventListener('storageupgradeblocked', () => {
  el('upgradeAlert').hidden = false;
  setStatus(el('upgradeAlert').textContent, 'err');
});
const roleNames = {
  advocate: '辩护者', challenger: '挑战者', judge: '裁决者', curator: '知识提炼者',
};

function configureRoleModels(kind) {
  const roles = el('roles');
  if (roles.dataset.provider === kind) return;
  roles.dataset.provider = kind;
  roles.replaceChildren(...Object.entries(roleNames).map(([id, name]) =>
    h('label.field', null, h('span', null, name),
      kind === 'deepseek'
        ? h('select', {id}, h('option', {value:''}, '跟随默认模型'),
          [...el('deepModel').options].map(opt => h('option', {value:opt.value}, opt.value)))
        : h('input', {id, placeholder:'默认模型'}))));
}

const deepseekBase = 'https://api.deepseek.com';
const localBase = 'http://localhost:11434/v1';
const settings = el('settings');
const historyDrawer = el('historyDrawer');
let boundOrigin = null;
function provider() {
  const kind = el('provider').value;
  if (kind === 'deepseek') return endpoint(deepseekBase);
  if (kind === 'api') return endpoint(el('base').value);
  throw Error('请选择模型来源。');
}
function keyOrigin() {
  try { return new URL(provider()).origin; } catch { return null; }
}
function clearKey() {
  el('key').value = '';
  boundOrigin = null;
}
function updateDisclosure() {
  const route = '由浏览器直接发送至 ' + (keyOrigin() || '待配置的服务地址');
  const multimodal = el('imageMode').value === 'multimodal';
  el('destination').textContent = (multimodal ? '本次审核正文、附图和阶段材料' : '本次审核正文和阶段材料') + route + '。';
  el('disclosure').textContent = '仅供研究参考。' + (multimodal ? '正文、附图与阶段材料' : '正文与阶段材料') + route + '，结果保存在此浏览器。' +
    (multimodal ? '图片直接由多模态模型分析（无需本机 OCR 服务）；PDF/Word 仍使用本机文本提取服务。'
      : (location.protocol === 'https:' ? '导入的 PDF、Word 和图片会发送到本站的文本提取服务。' : '文档与图片提字使用本机服务。'));
}
function configureProvider() {
  const kind = el('provider').value;
  configureRoleModels(kind);
  el('baseField').hidden = kind !== 'api';
  el('customModel').hidden = kind !== 'api';
  el('deepModelField').hidden = kind !== 'deepseek';
  el('key').placeholder = kind === 'deepseek' ? '请输入 DeepSeek API Key' : '本地服务可留空';
  updateDisclosure();
}
function openSettings() {
  el('settingsStatus').textContent = '';
  if (!settings.open) settings.showModal();
}
el('openSettings').onclick = openSettings;
el('openHistory').onclick = el('allHistory').onclick = () => {
  el('historyStatus').textContent = '';
  historyDrawer.showModal();
};
document.querySelectorAll('[data-close]').forEach(button => button.onclick = () => button.closest('dialog').close());
el('base').value = localStorage.getItem('thesislab.base') || localBase;
el('model').value = localStorage.getItem('thesislab.model') || '';
const savedModel = localStorage.getItem('thesislab.deepModel');
if ([...el('deepModel').options].some(option => option.value === savedModel)) el('deepModel').value = savedModel;
else if (savedModel) localStorage.setItem('thesislab.deepModel', el('deepModel').value);
const savedProvider = localStorage.getItem('thesislab.provider');
if (savedProvider === 'api') el('provider').value = savedProvider;
else if (savedProvider && savedProvider !== 'deepseek') localStorage.removeItem('thesislab.provider');
clearKey();
el('provider').onchange = () => {
  clearKey();
  localStorage.setItem('thesislab.provider', el('provider').value);
  configureProvider();
};
el('base').oninput = () => {
  if (keyOrigin() !== boundOrigin) clearKey();
  localStorage.removeItem('thesislab.base');
  if (keyOrigin()) localStorage.setItem('thesislab.base', el('base').value);
  updateDisclosure();
};
el('model').onchange = () => localStorage.setItem('thesislab.model', el('model').value);
el('deepModel').onchange = () => localStorage.setItem('thesislab.deepModel', el('deepModel').value);
const savedImageMode = localStorage.getItem('thesislab.imageMode');
if (['multimodal', 'ocr'].includes(savedImageMode)) el('imageMode').value = savedImageMode;
el('imageMode').onchange = () => {
  localStorage.setItem('thesislab.imageMode', el('imageMode').value);
  updateDisclosure();
};
el('key').oninput = () => { boundOrigin = keyOrigin(); };
el('developer').checked = localStorage.getItem('thesislab.developer') === 'true';
el('developer').onchange = () => {
  localStorage.setItem('thesislab.developer', String(el('developer').checked));
  if (current || previewRun) render(current || previewRun, {refresh:true, isPreview:!!previewRun});
};
configureProvider();

el('enterText').onclick = () => { importer.openEditor(); updateDraftSource(); };
let documentSource;
function updateDraftSource() {
  const legacy = el('legacyReports').selectedOptions[0];
  const source = documentSource?.name || (legacy?.value ? legacy.textContent : '直接输入');
  el('draftSource').textContent = el('sourceChips').childElementCount ? '' : source + ' · ';
}
el('report').addEventListener('documentimported', event => {
  const {name, summary} = event.detail;
  if (importer.mode() === 'append') {
    const legacy = el('legacyReports').selectedOptions[0];
    const earlier = documentSource?.name || (legacy?.value && legacy.textContent) || '已有草稿';
    documentSource = {name: earlier + '、' + name,
      summary: (documentSource?.summary || earlier + '。') + ' ' + name + '：' + summary};
  } else {
    documentSource = {name, summary};
  }
  reusedSource = null;
  el('legacyReports').value = '';
  updateDraftSource();
});
el('report').addEventListener('beforeinput', () => {
  const box = el('report');
  if (box.selectionStart === 0 && box.selectionEnd === box.value.length) {
    documentSource = null;
    el('legacyReports').value = '';
    reusedSource = null;
  }
});
el('report').oninput = () => {
  if (!el('report').value.trim()) documentSource = null;
  if (!importer.mode() && documentSource && !documentSource.edited) {
    documentSource = {...documentSource,edited:true,summary:documentSource.summary + ' 正文经手工编辑。'};
  }
  el('charCount').textContent = '正文 ' + [...el('report').value].length.toLocaleString('en-US') + ' 字';
  updateDraftSource();
};

let controller = null;
let current = null; // Selected persisted record.
let activeTask = null; // Independent of the report or library currently on screen.
let records = [];
let frame;
function elapsed() {
  return activeTask.priorMs + performance.now() - activeTask.start;
}
function refreshLive() {
  frame = null;
  if (!activeTask) return;
  const {run,event} = activeTask;
  const node = el('livePanel');
  if (node && current?.id === run.id) node.replaceWith(livePanel(run,event,elapsed()));
  for (const badge of document.querySelectorAll('.hc-live')) badge.textContent = livePhase(run).name + ' · ' + fmtMs(elapsed());
}
function scheduleLive() {
  if (!frame) frame = requestAnimationFrame(refreshLive);
}
function remember(run) {
  records = [run,...records.filter(r => r.id !== run.id)];
  activeTask.run = run;
}

let previewRun = null;
let previousRecordId;
let selectionVersion = 0;

function setStatus(msg, tone = 'idle') {
  el('status').textContent = msg || '';
  el('status').className = tone;
  if (settings.open) el('settingsStatus').textContent = msg || '';
  if (historyDrawer.open) el('historyStatus').textContent = msg || '';
}

function render(run, { isPreview = false, refresh = false, focusNodeId = null } = {}) {
  if (!refresh) selectionVersion++;
  if (!isPreview) previousRecordId = run?.id;
  current = isPreview ? null : run;
  previewRun = isPreview ? run : null;
  const result = el('result');
  const mapState = refresh ? result.querySelector('.lmap')?.viewState() : null;
  const previousTab = refresh && !focusNodeId ? result.querySelector('[role="tab"][aria-selected="true"]')?.id : null;
  result.querySelectorAll('dialog[open]').forEach(dialog => dialog.close());
  result.replaceChildren();
  if (!refresh) {
    if (historyDrawer.open) historyDrawer.close();
    switchView('audit');
  }
  el('home').hidden = !!run;
  el('newAudit').hidden = !run && !el('workspace').hidden;
  result.hidden = !run;
  const selected = run;
  const supported = supportsProvider(run?.provider);
  const canResume = !isPreview && supported && run.promptVersion === promptVersion && run.id !== activeTask?.run.id && run.status !== 'complete' && run.attempts.length < run.maxCalls;
  el('resume').disabled = !canResume || !!controller;
  el('resume').hidden = !canResume;
  el('resume').textContent = run?.mode === 'quick' ? '重新运行快速审核' : '继续未完成阶段';
  el('download').disabled = !selected;
  el('deleteRun').hidden = !current || current.id === activeTask?.run.id;

  // 同步卡片选中态
  el('historyList').querySelectorAll('.hcard').forEach(c =>
    c.classList.toggle('active', !isPreview && selected && c.dataset.id === selected.id));

  if (!selected) return;
  if (!refresh) window.scrollTo({top:0,behavior:'instant'});
  const running = activeTask && selected.id === activeTask.run.id && selected.status !== 'complete';
  const progress = running ? h('section.audit-skeleton', {'aria-label':'审核进行中'},
    livePanel(activeTask.run,activeTask.event,elapsed()),
    h('button.btn-danger-outline', {id:'stop', type:'button', onclick:() => controller?.abort()}, '停止审核'),
    h('div.skeleton-lines',{'aria-hidden':'true'},h('i'),h('i'),h('i'))) : null;
  result.append(renderReport(selected, {
    progress,
    isPreview, developer:el('developer').checked,
    onExitPreview: () => history(previousRecordId),
    candidateActions: isPreview ? null : (candidate,index) => library.candidateActions(selected,candidate,index),
    canResume, historicalSource:!isPreview && !supported, busy:!!controller,
    overrides: isPreview ? [] : assumptionsUI.getOverridesForRun(selected.id),
    assumptions: assumptionsUI.getAssumptionsList(),
    onOverride: (node, existing) => assumptionsUI.openOverrideDialog(selected, node, existing),
    onClearOverride: node => handle(() => assumptionsUI.clearOverride(selected, node))(),
    onOpenAssumption: id => assumptionsUI.showAssumption(id),
    focusNodeId, mapState,
    onReuse: run.id !== activeTask?.run.id ? () => reuseReport(run) : null,
    onResume: () => handle(() => runAudit(current, false))(),
    onRetryQuick: !isPreview && supported && !controller ? handle(async () => {
      reuseReport(run);
      await submitAudit('quick');
    }) : null,
    onDownload: () => download(selected, (selected.id || 'audit') + '.json'),
  }));
  if (previousTab) el(previousTab)?.click();
  if (!refresh) result.querySelector('.dossier-title')?.focus({preventScroll:true});
  return result.firstElementChild;
}

let reusedSource;
function reuseReport(run) {
  reusedSource = run.sourceReportId ? {id: run.sourceReportId, text: run.report} : null;
  el('legacyReports').value = '';
  importer.reset(run.report, Boolean(run.documentSource));
  el('report').value = run.report;
  if (run.images?.length) importer.setImages(run.images);
  el('report').dispatchEvent(new Event('input'));
  documentSource = run.documentSource;
  updateDraftSource();
  render(null);
  el('report').focus();
  setStatus(run.images?.length ? '已填入原文与附图，请核对后开始审核。' : '已填入原文，请核对后开始审核。');
}

function clearDraft() {
  el('report').value = '';
  importer.reset();
  el('charCount').textContent = '正文 0 字';
  el('legacyReports').value = '';
  documentSource = reusedSource = null;
  setStatus('');
  render(null);
  el('enterText').focus();
}
el('newAudit').onclick = el('clearMaterial').onclick = clearDraft;

function renderHistoryList(runs, selectedId) {
  el('runCount').textContent = String(runs.length);

  const list = el('historyList');
  list.replaceChildren();
  const recent = el('recentList');
  recent.replaceChildren();
  if (!runs.length) {
    recent.append(h('p.fine',null,'完成首次审核后，可在这里继续阅读。'));
    list.append(h('p.empty-sm', null, '暂无本地审核记录，可在上方发起或加载离线示例。'));
    return;
  }
  const query = el('historySearch').value.trim().toLowerCase();
  const filter = el('historyFilter').value;
  for (const r of runs) {
    const verdict = r.attempts.find(a => ['judge', 'quick'].includes(a.stage) && a.status === 'ok');
    const score = r.status === 'complete' && verdict ? verdict.checked?.overall : null;
    const card = h('button.hcard', {
      type: 'button', dataset: { id: r.id }, class: r.id === selectedId ? 'active' : '',
      onclick: handle(async () => {
        const version = ++selectionVersion;
        const record = activeTask?.run.id === r.id ? activeTask.run : await get(r.id);
        if (version === selectionVersion) render(record);
      }),
    },
      h('div.hc-top', null,
        h('span.hc-title', null, r.documentSource?.name || titleOf(r.report) || (r.images?.length ? `附图审阅（${r.images.length} 张）` : '未命名审核')),
        h('span.hc-score.mono', { class: score != null ? 'has' : '' }, score != null ? score.toFixed(1) : '—')),
      h('div.hc-meta.mono', null,
        h('span.hc-st', { class: 'st-' + r.status }, activeTask?.run.id === r.id ? '进行中' : L.runStatus[r.status] || r.status),
        h('span', null, L.modeNames[r.mode] || r.mode),
        activeTask?.run.id === r.id ? h('span.hc-live',null,livePhase(r).name + ' · ' + fmtMs(elapsed())) : h('span', null, fmtDate(r.createdAt))));
    if (recent.children.length < 5) {
      const row = card.cloneNode(true);
      row.classList.remove('hcard');
      row.classList.add('recent-row');
      row.onclick = () => card.click();
      recent.append(row);
    }
    if (((r.documentSource?.name || '') + ' ' + r.report).toLowerCase().includes(query)
        && (!filter || (filter === 'complete') === (r.status === 'complete'))) list.append(card);
  }
  if (!list.childElementCount) list.append(h('p.fine',null,'没有匹配的审核。'));
}

el('historySearch').oninput = el('historyFilter').onchange = () => renderHistoryList(records, current?.id);
async function history(id) {
  const runs = (await all()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  records = runs;
  if (activeTask) remember(activeTask.run);
  const picked = records.find(r => r.id === id) || null;
  renderHistoryList(records, picked?.id);
  render(picked);
}

async function runAudit(run, fresh) {
  if (!supportsProvider(run?.provider)) throw Error('此审核的模型来源只供查阅，请用此原文新建审核。');
  if (!readyForAudit()) return;
  if (fresh && importer.isPending()) return;
  if (controller) throw Error('已有审核正在运行');
  const url = provider();
  const key = keyOrigin() === boundOrigin ? el('key').value : '';
  if (url !== run.provider) throw Error('继续审核需使用原服务地址：' + run.provider);
  controller = new AbortController();
  el('start').disabled = true;
  let timer;
  el('deepStart').disabled = true;
  setStatus('审核中', 'busy');
  try {
    await navigator.locks.request('thesislab-research-' + run.id, { ifAvailable: true }, async lock => {
      if (!lock) throw Error('此审核已在另一个标签页中运行');
      const active = fresh ? run : await get(run.id);
      if (!active) throw Error('这条审核记录已删除。');
      if (active.provider !== url) throw Error('继续审核需使用原服务地址。');
      if (fresh) await save(active);
      activeTask = {run:active,event:null,start:performance.now(),
        priorMs:active.attempts.reduce((sum,a) => sum + (a.elapsedMs || 0),0)};
      remember(structuredClone(active));
      renderHistoryList(records,active.id);
      render(activeTask.run);
      timer = setInterval(scheduleLive,1000);
      await execute(active, {
        call:apiAdapter(url, key),
        signal: controller.signal,
        onProgress: event => { activeTask.event = event; scheduleLive(); },
        save: async state => {
          await save(state);
          activeTask.event = null;
          remember(structuredClone(state));
          if (current?.id === state.id) render(state,{refresh:true});
          scheduleLive();
        },
      });
    });
    setStatus('已保存', 'ok');
  } finally {
    clearInterval(timer);
    cancelAnimationFrame(frame);
    frame = null;
    controller = null;
    activeTask = null;
    el('start').disabled = el('deepStart').disabled = importer.isPending();
    el('backToActive').hidden = true;
    records.sort((a,b) => b.createdAt.localeCompare(a.createdAt));
    renderHistoryList(records,current?.id);
    if (current?.id === run.id) render(records.find(r => r.id === run.id) || current,{refresh:true});
    else if (current) {
      el('resume').disabled = el('resume').hidden;
      const resumeStage = el('result').querySelector('.resume-stage');
      if (resumeStage) resumeStage.disabled = false;
    }
  }
}

const handle = fn => async e => {
  e?.preventDefault();
  try { await fn(); }
  catch (err) { setStatus(err.message, 'err'); }
};

function readyForAudit() {
  const kind = el('provider').value;
  const missing = kind === 'deepseek' && (!el('key').value.trim() || keyOrigin() !== boundOrigin) ? 'key'
    : kind === 'api' && !keyOrigin() ? 'base' : null;
  if (missing) {
    openSettings();
    el('settingsStatus').textContent = missing === 'key' ? '请填写本次审核使用的 API Key。' : '请输入有效的服务地址。';
    el(missing).focus();
    return false;
  }
  return true;
}
async function submitAudit(mode) {
  if (importer.isPending()) throw Error('正在读取所选文件，请在正文就绪后开始审核。');
  const attachedImages = importer.images();
  if (!el('report').value.trim() && !attachedImages.length) { el('enterText').click(); return; }
  if (!readyForAudit() || importer.isPending()) return;
  const kind = el('provider').value;
  const models = {default: kind === 'deepseek' ? el('deepModel').value : el('model').value};
  if (!models.default.trim()) { openSettings(); el('model').focus(); el('settingsStatus').textContent = '请填写模型名称。'; return; }
  if (mode === 'deep') {
    for (const role of Object.keys(roleNames)) models[role] = el(role).value.trim() || models.default;
    models.advocate_reply = models.advocate;
    models.challenger_reply = models.challenger;
  }
  const run = createRun({report:el('report').value, images:attachedImages, mode, models, provider:provider(), maxCalls: mode === 'deep' ? 8 : 3});
  if (kind === 'deepseek' && attachedImages.length && Object.values(run.models).includes('deepseek-v4-pro')) {
    openSettings();
    el('settingsStatus').textContent = 'deepseek-v4-pro 仅支持文本。请将使用图片的模型改为 deepseek-flash，或切换到 OCR 后重新导入图片。';
    if (mode === 'deep') el('roleOptions').open = true;
    el('deepModel').focus();
    return;
  }
  const origin = originals.find(r => r.id === el('legacyReports').value && r.text === run.report);
  if (origin) run.sourceReportId = origin.id;
  else if (reusedSource?.text === run.report) run.sourceReportId = reusedSource.id;
  if (documentSource) run.documentSource = {...documentSource};
  else if (attachedImages.length && !run.report.trim()) {
    run.documentSource = {
      name: attachedImages.length === 1 ? attachedImages[0].name : `${attachedImages[0].name} 等 ${attachedImages.length} 张图`,
      summary: `共 ${attachedImages.length} 张图片，直接发送给多模态模型分析。`,
    };
  }
  await runAudit(run, true);
}
el('form').onsubmit = e => handle(() => submitAudit(e.submitter?.value || 'quick'))(e);
document.addEventListener('keydown', e => {
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.repeat && !el('home').hidden && !el('workspace').hidden && !document.querySelector('dialog[open]')) {
    e.preventDefault();
    el('start').click();
  }
});

el('resume').onclick = handle(() => runAudit(current, false));
el('backToActive').onclick = () => {
  if (!activeTask) return;
  el('auditView').click();
  render(activeTask.run);
  el('result').scrollIntoView({block:'start'});
};

el('deleteRun').onclick = handle(async () => {
  const run = current;
  if (!run || activeTask?.run.id === run.id) return;
  const [items, ovs] = await Promise.all([allItems(), allOverrides()]);
  const linked = items.filter(item => item.runId === run.id);
  const linkedOv = ovs.filter(o => o.runId === run.id);
  const retainedParts = [];
  if (linked.length) retainedParts.push('已采纳的 ' + linked.length + ' 条观点及其观察记录');
  if (linkedOv.length) retainedParts.push(linkedOv.length + ' 条个人节点覆写快照');
  const retained = retainedParts.length ? retainedParts.join('以及 ') + '会保留。' : '';
  if (!confirm('删除《' + (run.documentSource?.name || titleOf(run.report)) + '》在 ' + fmtDate(run.createdAt, true) + ' 的这次审核？这会移除本次正文快照和审核结果。' + retained)) return;
  await navigator.locks.request('thesislab-research-' + run.id, { ifAvailable: true }, async lock => {
    if (!lock) throw Error('这条记录正在另一标签页中审核，完成或停止后可删除。');
    await remove(run.id);
  });
  await Promise.all([library.refresh(), assumptionsUI.refresh()]);
  await history();
  setStatus('已删除所选审核。', 'ok');
});

function download(data, name) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

el('download').onclick = () => {
  const target = current || previewRun;
  if (target) download(target, (target.id || 'audit') + '.json');
};

el('backup').onclick = handle(async () => download(exportBackup(...await snapshot()), 'thesislab-workspace-' + Date.now() + '.json'));

el('importFile').onchange = handle(async () => {
  const file = el('importFile').files[0];
  el('importFile').value = '';
  if (!file) return;
  const data = JSON.parse(await file.text());
  const runs = readBackup(data);
  const items = data.version >= 2 ? data.items : [];
  const assumptions = data.version === 3 ? data.assumptions : [];
  const overrides = data.version === 3 ? data.overrides : [];
  await restore(runs, (a, b) => stable(a) === stable(b), items, assumptions, overrides);
  await Promise.all([library.changed(), assumptionsUI.changed(false)]);
  await history();
  const extra = data.version === 3 ? '、' + assumptions.length + ' 条个人假设、' + overrides.length + ' 条节点覆写' : '';
  setStatus('已核对并合并 ' + runs.length + ' 条审核、' + items.length + ' 条收藏与跟踪' + extra + '。', 'ok');
});

// 离线只读预览单个运行 JSON（如 EXP-001 归档或预览样例），不写入 IndexedDB
el('previewFile').onchange = handle(async () => {
  const file = el('previewFile').files[0];
  el('previewFile').value = '';
  if (!file) return;
  const data = JSON.parse(await file.text());
  if (Array.isArray(data?.runs) && data.runs.length !== 1)
    throw Error('这是整库备份，请使用「恢复工作台备份」。');
  const run = data?.runs?.[0] || data;
  if (!run || !Array.isArray(run.attempts) || typeof run.report !== 'string') {
    throw Error('此文件不是单次审核运行记录（支持 candidate.1 / candidate.2 / candidate.3 / candidate.4 运行 JSON）');
  }
  readBackup(exportBackup([run]));
  render(reviewHistory(run), { isPreview: true });
  setStatus('已离线加载预览（未写入本地库）：' + file.name, 'ok');
});

async function loadDemo() {
  const demo = await buildDemoRun();
  render(demo, { isPreview: true });
  setStatus('');
}

el('demoBtn').onclick = handle(loadDemo);
const importer = setupDocumentImport({
  isHome: () => !el('home').hidden && !el('workspace').hidden && !document.querySelector('dialog[open]'),
  onPending: pending => { el('start').disabled = el('deepStart').disabled = pending || Boolean(controller); },
  onRemove: source => { documentSource = source; updateDraftSource(); },
  getImageMode: () => el('imageMode').value,
});

let originals = [];
el('legacyFile').onchange = handle(async () => {
  const file = el('legacyFile').files[0];
  el('legacyReports').disabled = true;
  originals = [];
  el('legacyReports').replaceChildren(h('option', { value: '' }, '请选择原文'));
  if (!file) return;
  originals = legacyReports(JSON.parse(await file.text()));
  el('legacyReports').append(...originals.map(r => h('option', { value: r.id }, r.title)));
  el('legacyReports').disabled = false;
});
el('legacyReports').onchange = () => {
  const original = originals.find(r => r.id === el('legacyReports').value);
  if (original) {
    settings.close();
    render(null);
    documentSource = null;
    el('report').value = original.text;
    importer.reset();
    el('report').dispatchEvent(new Event('input'));
  }
};

handle(async () => {
  await Promise.all([library.refresh(), assumptionsUI.refresh()]);
  await history();
  if (location.hash === '#demo') await loadDemo();
})();
