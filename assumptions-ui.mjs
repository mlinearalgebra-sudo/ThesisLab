import { h, fmtDate } from './dom.mjs';
import * as L from './labels.mjs';
import {
  assumptionStates, assumptionStateLabels,
  makeAssumption, makeOverride, assumptionAlerts,
} from './assumptions.mjs';
import {
  allAssumptions, allOverrides, runIds,
  updateAssumption, saveOverrideWithOptionalAssumption, removeOverride,
} from './storage.mjs';

const el = id => document.getElementById(id);
const button = (label, action, style = 'btn-ghost') => h('button.' + style + '.btn-sm', { type: 'button', onclick: action }, label);
const field = (label, input) => h('label.field', null, h('span', null, label), input);

export function setupAssumptions({ switchView, openRunNode, onDataChanged }) {
  let assumptions = new Map();
  let overrides = [];
  let sources = new Set();
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('thesislab-knowledge') : null;

  function getForRun(runId) {
    return overrides.filter(o => o.runId === runId);
  }
  function getAssumptionsList() {
    return [...assumptions.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  function getOverridesForRun(runId) {
    return overrides.filter(o => o.runId === runId);
  }

  async function refresh() {
    const [aRows, oRows, ids] = await Promise.all([allAssumptions(), allOverrides(), runIds()]);
    assumptions = new Map(aRows.map(a => [a.id, a]));
    overrides = oRows;
    sources = new Set(ids);
    const { flagged } = assumptionAlerts(aRows, oRows);
    const activeCount = aRows.filter(a => a.status !== 'archived').length;
    const btn = el('assumptionsView');
    if (btn) {
      btn.textContent = flagged.length
        ? '个人假设 · ' + flagged.length + ' 项待复核'
        : activeCount ? '个人假设 (' + activeCount + ')' : '个人假设';
      btn.classList.toggle('has-alert', flagged.length > 0);
    }
    if (el('assumptions') && !el('assumptions').hidden) list();
  }

  async function changed(notifyRender = true, focusRunId = null, focusNodeId = null) {
    await refresh();
    channel?.postMessage('assumptions-changed');
    if (notifyRender) onDataChanged?.(focusRunId, focusNodeId);
  }

  if (channel) {
    channel.onmessage = event => {
      if (event.data !== 'assumptions-changed') return;
      refresh().then(() => onDataChanged?.(null, null)).catch(error => {
        if (el('assumptionsStatus')) el('assumptionsStatus').textContent = error.message;
      });
    };
  }

  function showAssumption(id) {
    const item = assumptions.get(id);
    if (item && el('assumptionsFilter')) {
      el('assumptionsFilter').value = item.status === 'archived' ? 'archived' : 'active_all';
    }
    switchView('assumptions');
    list();
    const card = document.getElementById('assumption-' + id);
    card?.focus({ preventScroll: true });
    card?.scrollIntoView({ block: 'start' });
  }

  function openAssumptionDialog(existing = null) {
    const title = h('input', { type: 'text', required: true, placeholder: '一句话核心假设，如：2026 年美联储不再重启加息', value: existing?.title || '' });
    const rationale = h('textarea', { required: true, rows: 3, placeholder: '你支持这条假设的核心逻辑或实证依据是什么？' }, existing?.rationale || '');
    const falsification = h('textarea', { rows: 2, placeholder: '什么新数据或事件出现时，你会推翻这条假设？（选填）' }, existing?.falsification || '');
    const status = h('select', null, assumptionStates.map(s => h('option', { value: s }, assumptionStateLabels[s])));
    status.value = existing?.status || 'active';
    const feedback = h('p.form-error', { role: 'status' });
    const submit = h('button.btn-gold', { type: 'submit' }, existing ? '保存修改' : '保存假设');

    const form = h('form', null,
      h('h2', null, existing ? '编辑个人假设' : '新建个人假设'),
      field('核心假设', title),
      field('我的核心依据', rationale),
      field('证伪 / 失效条件（选填）', falsification),
      field('当前状态', status),
      feedback,
      h('div.item-actions', null, submit, button('取消', () => dialog.close())));

    const dialog = h('dialog.watch-dialog', { 'aria-label': existing ? '编辑个人假设' : '新建个人假设' }, form);
    dialog.onclose = () => dialog.remove();
    form.onsubmit = async event => {
      event.preventDefault();
      submit.disabled = true;
      feedback.textContent = '';
      try {
        const id = existing?.id || crypto.randomUUID();
        const now = new Date().toISOString();
        await updateAssumption(id, stored => {
          if (existing && stored && stored.updatedAt !== existing.updatedAt) {
            throw Error('这条假设已在其他标签页更新，请关闭后重新打开。');
          }
          return makeAssumption({
            id,
            title: title.value,
            rationale: rationale.value,
            falsification: falsification.value,
            status: status.value,
            createdAt: stored?.createdAt || existing?.createdAt || now,
            updatedAt: now,
          });
        });
        await changed(true);
        if (el('assumptionsStatus')) el('assumptionsStatus').textContent = existing ? '已更新个人假设。' : '已新建个人假设。';
        dialog.close();
      } catch (error) {
        feedback.textContent = error.message;
      } finally {
        submit.disabled = false;
      }
    };
    document.body.append(dialog);
    dialog.showModal();
  }

  function openOverrideDialog(run, node, existing = null) {
    const suggested = existing?.userReliability
      || (['questionable', 'unverified', 'broken'].includes(node.reliability) ? 'solid' : 'questionable');
    const relSelect = h('select', null, L.reliabilityOrder.map(r =>
      h('option', { value: r }, `${L.reliability[r][0]} — ${L.reliability[r][1]}`)));
    relSelect.value = suggested;

    const listItems = getAssumptionsList().filter(a => a.status !== 'archived' || a.id === existing?.assumptionId);
    const assumptionSelect = h('select', null,
      h('option', { value: '' }, '不关联假设（仅本篇单次覆写）'),
      h('option', { value: '__new__' }, '＋ 新建并沉淀为个人假设'),
      ...listItems.map(a => h('option', { value: a.id }, `[${assumptionStateLabels[a.status]}] ${a.title}`)));
    assumptionSelect.value = existing?.assumptionId || '';

    const newTitle = h('input', { type: 'text', placeholder: '一句话核心假设，如：国内财政政策维持托底' });
    const newRationale = h('textarea', { rows: 2, placeholder: '你认同该假设的核心逻辑或依据' });
    const newFalsification = h('textarea', { rows: 2, placeholder: '什么信号出现会推翻此假设？（选填）' });
    const newBox = h('div.new-assumption-box', { hidden: true },
      field('新假设标题', newTitle),
      field('核心依据', newRationale),
      field('证伪 / 失效条件（选填）', newFalsification));

    const note = h('textarea', { rows: 3, placeholder: '说明为什么在这个节点采用你的判断（未关联个人假设时必填）' }, existing?.note || '');
    const syncFields = () => {
      const creating = assumptionSelect.value === '__new__';
      newBox.hidden = !creating;
      newTitle.required = newRationale.required = creating;
      note.required = assumptionSelect.value === '';
    };
    assumptionSelect.onchange = syncFields;
    syncFields();

    const feedback = h('p.form-error', { role: 'status' });
    const submit = h('button.btn-gold', { type: 'submit' }, existing ? '保存覆写' : '应用个人判断');

    const form = h('form', null,
      h('h2', null, existing ? '编辑节点个人判断' : '用个人假设覆盖此环'),
      h('p.watch-claim', null, `${node.id} · ${node.claim}`),
      h('p.fine', null, `模型原判：${L.reliability[node.reliability][0]}（个人覆写不会修改模型原始评分与原文证据）`),
      field('我的判断', relSelect),
      field('关联个人假设', assumptionSelect),
      newBox,
      field('本节点补充说明', note),
      feedback,
      h('div.item-actions', null, submit, button('取消', () => dialog.close())));

    const dialog = h('dialog.watch-dialog.override-dialog', { 'aria-label': '个人假设覆盖节点' }, form);
    dialog.onclose = () => dialog.remove();
    form.onsubmit = async event => {
      event.preventDefault();
      submit.disabled = true;
      feedback.textContent = '';
      try {
        const now = new Date().toISOString();
        let linked = null;
        let createdAssumption = null;
        if (assumptionSelect.value === '__new__') {
          createdAssumption = makeAssumption({
            title: newTitle.value,
            rationale: newRationale.value,
            falsification: newFalsification.value,
            status: 'active',
            createdAt: now,
            updatedAt: now,
          });
          linked = createdAssumption;
        } else if (assumptionSelect.value) {
          linked = assumptions.get(assumptionSelect.value) || null;
          if (!linked) throw Error('所选个人假设不存在，请重新选择。');
        }
        const override = makeOverride({
          run,
          node,
          userReliability: relSelect.value,
          note: note.value,
          assumption: linked,
          createdAt: existing?.createdAt || now,
          updatedAt: now,
        });
        await saveOverrideWithOptionalAssumption(override, createdAssumption);
        await changed(true, run.id, node.id);
        dialog.close();
      } catch (error) {
        feedback.textContent = error.message;
      } finally {
        submit.disabled = false;
      }
    };
    document.body.append(dialog);
    dialog.showModal();
  }

  async function clearOverride(run, node) {
    await removeOverride(`${run.id}:${node.id}`);
    await changed(true, run.id, node.id);
  }

  function card(a) {
    const linked = overrides
      .filter(o => o.assumptionId === a.id)
      .sort((x, y) => y.runDate.localeCompare(x.runDate));
    const needsReview = linked.length > 0 && (a.status === 'falsified' || a.status === 'uncertain');
    const archiveBtn = button(a.status === 'archived' ? '恢复生效' : '归档', async () => {
      try {
        await updateAssumption(a.id, stored => ({
          ...stored,
          status: stored.status === 'archived' ? 'active' : 'archived',
          updatedAt: new Date().toISOString(),
        }));
        await changed(true);
        if (el('assumptionsStatus')) {
          el('assumptionsStatus').textContent = a.status === 'archived' ? '已恢复为生效中。' : '已归档，可在“已归档”中找回。';
        }
      } catch (error) {
        if (el('assumptionsStatus')) el('assumptionsStatus').textContent = error.message;
      }
    });

    const refList = linked.length
      ? h('ul.ref-override-list', null, linked.map(o => h('li.ref-override-row', null,
        h('div.ref-ov-head', null,
          h('b', null, o.runTitle),
          h('span.mono.fine', null, `${o.nodeId} · ${fmtDate(o.runDate, true)}`),
          h('span.ov-diff', null, `${L.reliability[o.modelReliability][0]} → ${L.reliability[o.userReliability][0]}`)),
        h('p.ref-ov-claim', null, o.nodeClaim),
        o.note ? h('small', null, '节点说明：' + o.note) : null,
        sources.has(o.runId)
          ? button('回到研报节点', async () => {
            try { await openRunNode(o.runId, o.nodeId); }
            catch (error) { if (el('assumptionsStatus')) el('assumptionsStatus').textContent = error.message; }
          })
          : h('small.fine', null, '原审核已移除（保留覆写快照）'))))
      : h('p.empty-sm', null, '尚无研报节点引用此假设。打开任意已完成审核的推导逻辑图，点选节点即可引用。');

    return h('article.rcard.library-card.assumption-card', { id: 'assumption-' + a.id, class: 'as-' + a.status, tabindex: -1 },
      h('div.lib-tags', null,
        h('span.as-pill', { class: 'as-' + a.status }, assumptionStateLabels[a.status]),
        h('span.mono', null, `引用 ${linked.length} 处节点`),
        h('span.fine', null, '更新于 ' + fmtDate(a.updatedAt, true))),
      h('h3', null, a.title),
      needsReview ? h('p.as-alert-banner', { class: 'as-' + a.status },
        a.status === 'falsified'
          ? `⚠ 此假设已标记为「已证伪」，仍有 ${linked.length} 处历史研报节点曾依赖它，建议逐一复核。`
          : `⚠ 此假设处于「存疑复核中」，影响 ${linked.length} 处历史研报节点。`) : null,
      h('div.watch-plan', null,
        h('b', null, '核心依据'),
        h('p', null, a.rationale),
        a.falsification ? h('small', null, '证伪 / 失效条件：' + a.falsification) : null),
      h('details', { open: needsReview || linked.length > 0 && linked.length <= 3 },
        h('summary', null, `依赖此假设的研报节点（${linked.length}）`),
        refList),
      h('div.item-actions', null,
        button('编辑 / 更新状态', () => openAssumptionDialog(a), 'btn-gold-outline'),
        archiveBtn));
  }

  function list() {
    const filter = el('assumptionsFilter')?.value || 'active_all';
    const order = { falsified: 0, uncertain: 1, active: 2, archived: 3 };
    const visible = getAssumptionsList().filter(a => {
      if (filter === 'active_all') return a.status !== 'archived';
      return a.status === filter;
    }).sort((a, b) => (order[a.status] - order[b.status]) || b.updatedAt.localeCompare(a.updatedAt));

    const container = el('assumptionsList');
    if (!container) return;
    container.replaceChildren(...visible.map(card));
    if (!visible.length) {
      container.append(h('p.empty', null, filter === 'active_all'
        ? '还没有个人假设。点右上角「新建个人假设」，或在审核报告的推导逻辑图中覆盖任意节点时沉淀你的核心假设。'
        : '当前筛选下没有个人假设。'));
    }
  }

  if (el('assumptionsFilter')) el('assumptionsFilter').onchange = list;
  if (el('newAssumptionBtn')) el('newAssumptionBtn').onclick = () => openAssumptionDialog(null);

  return {
    refresh,
    changed,
    list,
    showAssumption,
    openAssumptionDialog,
    openOverrideDialog,
    clearOverride,
    getForRun,
    getOverridesForRun,
    getAssumptionsList,
    getAllOverrides: () => overrides,
  };
}
