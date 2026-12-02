import { titleOf } from './dom.mjs';
import { reliabilities } from './validate.mjs';

export const assumptionStates = ['active', 'uncertain', 'falsified', 'archived'];
export const assumptionStateLabels = {
  active: '生效中',
  uncertain: '存疑复核中',
  falsified: '已证伪',
  archived: '已归档',
};

const text = v => typeof v === 'string';
const filled = v => text(v) && !!v.trim();
const timestamp = v => filled(v) && Number.isFinite(Date.parse(v));

export function makeAssumption({ id = crypto.randomUUID(), title, rationale, falsification = '', status = 'active', createdAt, updatedAt } = {}) {
  const now = new Date().toISOString();
  const item = {
    id,
    title: String(title || '').trim(),
    rationale: String(rationale || '').trim(),
    falsification: String(falsification || '').trim(),
    status,
    createdAt: createdAt || now,
    updatedAt: updatedAt || now,
  };
  if (!validAssumption(item)) throw Error('请填写假设标题与核心依据。');
  return item;
}

export function validAssumption(x) {
  return Boolean(
    x && filled(x.id) && filled(x.title) && filled(x.rationale) && text(x.falsification) &&
    assumptionStates.includes(x.status) && timestamp(x.createdAt) && timestamp(x.updatedAt)
  );
}

export function makeOverride({ run, node, userReliability, note = '', assumption = null, createdAt, updatedAt }) {
  const now = new Date().toISOString();
  const item = {
    id: `${run.id}:${node.id}`,
    runId: run.id,
    nodeId: node.id,
    runTitle: run.documentSource?.name || titleOf(run.report),
    runDate: run.createdAt,
    nodeClaim: node.claim,
    modelReliability: node.reliability,
    userReliability,
    note: String(note || '').trim(),
    assumptionId: assumption?.id ?? null,
    assumptionTitle: assumption?.title ? String(assumption.title).trim() : '',
    createdAt: createdAt || now,
    updatedAt: updatedAt || now,
  };
  if (!validOverride(item)) throw Error('请选择个人判断，并关联个人假设或填写覆写理由。');
  return item;
}

export function validOverride(x) {
  return Boolean(
    x && filled(x.runId) && filled(x.nodeId) && x.id === `${x.runId}:${x.nodeId}` &&
    filled(x.runTitle) && timestamp(x.runDate) && filled(x.nodeClaim) &&
    reliabilities.includes(x.modelReliability) && reliabilities.includes(x.userReliability) &&
    text(x.note) && (x.assumptionId === null || filled(x.assumptionId)) && text(x.assumptionTitle) &&
    (x.assumptionId !== null || filled(x.note)) &&
    timestamp(x.createdAt) && timestamp(x.updatedAt)
  );
}

// 绝不修改原始模型节点对象，返回带个人视角有效评级的只读视图数组。
export function applyOverrides(nodes, overrides = [], assumptions = [], viewMode = 'personal') {
  const byNode = overrides instanceof Map ? overrides : new Map(overrides.map(o => [o.nodeId, o]));
  const byAssumption = assumptions instanceof Map ? assumptions : new Map(assumptions.map(a => [a.id, a]));
  return nodes.map(n => {
    const override = byNode.get(n.id) || null;
    const assumption = override?.assumptionId ? byAssumption.get(override.assumptionId) || null : null;
    const activeOverride = viewMode === 'personal' ? override : null;
    const effectiveReliability = activeOverride ? activeOverride.userReliability : n.reliability;
    const assumptionAlert = activeOverride && assumption && ['falsified', 'uncertain', 'archived'].includes(assumption.status)
      ? assumption.status
      : null;
    return {
      ...n,
      override,
      assumption,
      isOverridden: Boolean(activeOverride),
      effectiveReliability,
      assumptionAlert,
    };
  });
}

// 统计与个人假设相关的待复核提醒（已证伪或存疑复核中，且仍有研报节点依赖它）。
export function assumptionAlerts(assumptions = [], overrides = []) {
  const counts = new Map();
  for (const o of overrides) {
    if (o.assumptionId) counts.set(o.assumptionId, (counts.get(o.assumptionId) || 0) + 1);
  }
  const flagged = [];
  for (const a of assumptions) {
    const refs = counts.get(a.id) || 0;
    if (refs > 0 && (a.status === 'falsified' || a.status === 'uncertain')) flagged.push({ assumption: a, refs });
  }
  return { counts, flagged };
}
