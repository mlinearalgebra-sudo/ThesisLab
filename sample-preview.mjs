// 离线演示样例生成（纯本地手写模拟数据，不发起任何模型请求，也不写入 IndexedDB）。
import { simulateRun } from './pipeline.mjs';

const sampleReport = [
  '仓储笔记（合成测试）',
  '本周运输费上涨，但两处样本仓库的成交报价仍持平。逆风中的抗跌可列为观察项，还不能据此认定趋势反转。',
  '样本没有覆盖港口仓库。等后续到货和报价一起更新，再决定是否扩大采购。',
  '成交单从40笔增加到44笔，增幅约为9%。因此可以确定，全国全部新增需求都来自长期买家。',
].join('\n');

const stages = {
  advocate: {
    claims: [
      { assessment: '作者要回答的是运费上涨背景下仓储价格是否企稳反转、现在是否应扩大采购。推导链为：逆风报价持平 → 列为观察项而非反转 → 披露样本缺口 → 待更新数据再定采购。结论强度与局部观察相称。', quote: '逆风中的抗跌可列为观察项，还不能据此认定趋势反转。' },
      { assessment: '作者主动披露样本未覆盖港口仓库，并把扩大采购挂钩到可观察的更新条件，这是一条有决策增量的条件框架。', quote: '样本没有覆盖港口仓库。等后续到货和报价一起更新，再决定是否扩大采购。' },
      { assessment: '成交笔数归因一段属于原文硬伤，辩护方不为其补证；但它与前两段的观望框架相互独立，不应连带否定。', quote: '因此可以确定，全国全部新增需求都来自长期买家。' },
    ],
  },
  challenger: {
    claims: [
      { assessment: '40 到 44 笔的增幅应为 10%，原文写约 9%，属于算术误差，但方向不变。', quote: '成交单从40笔增加到44笔，增幅约为9%。' },
      { assessment: '成交笔数不等于需求量，样本仓库无法外推全国，原文也没有买家结构数据，“全部来自长期买家”的确定性归因无法由文内证据推出。', quote: '因此可以确定，全国全部新增需求都来自长期买家。' },
      { assessment: '两处样本仓库报价持平也可能来自报价粘性或成交稀疏，竞争解释未被讨论；因作者已降格为观察项，影响受控。', quote: '本周运输费上涨，但两处样本仓库的成交报价仍持平。' },
    ],
  },
  advocate_reply: {
    responses: [
      { position: 'retain', assessment: '接受全国归因缺陷，但其影响限于需求来源判断，不改变暂缓扩大采购的主结论，重要性应评为重大而非根本。', quote: '等后续到货和报价一起更新，再决定是否扩大采购。' },
      { position: 'revise', assessment: '报价粘性的竞争解释成立，修正为：抗跌信号需结合成交量一并观察。', quote: '逆风中的抗跌可列为观察项' },
    ],
  },
  challenger_reply: {
    responses: [
      { position: 'retain', assessment: '辩护者对观望框架的评价合理，未高估。', quote: '还不能据此认定趋势反转。' },
      { position: 'unresolved', assessment: '全国归因若被读者直接用于扩大采购，影响接近根本；其重要性在重大与根本之间仍有争议。', quote: '因此可以确定，全国全部新增需求都来自长期买家。' },
    ],
  },
  judge: {
    brief: {
      tldr: '运费上涨，两处仓库的报价却没变。作者建议先观望，暂缓扩大采购。',
      quote: '逆风中的抗跌可列为观察项，还不能据此认定趋势反转。',
      takeaway: { text: '看到价格没跌，先记录这个信号。等它持续一段时间，再判断趋势是否反转。', findingId: 'F1' },
      doubt: { text: '新增 4 笔成交，原文没交代买家身份，无法据此断定全国新增需求都来自长期买家。', findingId: 'F4' },
      watch: { text: '如果到货量一增加，报价就下跌，之前的抗跌可能只是货源偏少。', logicId: 'L5' },
      bottom_line: '可以沿用作者的观望方法。判断需求来源，还得补上买家结构数据。',
      checks: [
        { logicId: 'L1', point: '运费上涨，两处仓库的报价却持平', relation: 'surprising', basis: 'hypothesis', reference: '假设仓库把新增运费转给客户，报价就会随运费上涨。', support: 'sufficient', reason: '原文只记录了本周两处仓库的报价变化，能支持这次局部观察。谁承担了新增运费，文中没有交代。' },
        { logicId: 'L3', point: '一周报价持平，还不能确认趋势反转', relation: 'aligned', basis: 'principle', reference: '判断趋势需要跨期观察。一次报价持平，可能只是短期波动。', support: 'sufficient', reason: '观察只覆盖一周、两处仓库，且缺少港口样本。作者将结论限定在继续观察，符合材料范围。' },
        { logicId: 'L8', point: '成交笔数多了，需求量也会增加', relation: 'aligned', basis: 'mechanism', reference: '如果平均每笔的采购量保持稳定，成交笔数增加就意味着总成交量上升。', support: 'limited', reason: '原文只给出 40 笔和 44 笔。若买家分拆订单，每笔采购量变小，总量可能持平甚至下降。' },
        { logicId: 'L9', point: '凭两处样本就能断定全国需求来源', relation: 'surprising', basis: 'principle', reference: '要把买家构成外推到全国，样本需要有代表性，还得能识别买家类型。', support: 'limited', reason: '样本没有覆盖港口仓库，也没有买家分类数据。即使把增幅改为 10%，仍推不出新增需求来自谁。' }
      ],
    },
    author_theses: [
      { assessment: '运费上涨期间样本仓库报价持平，可视为价格韧性的观察信号，但尚不构成趋势反转。', quote: '本周运输费上涨，但两处样本仓库的成交报价仍持平。逆风中的抗跌可列为观察项，还不能据此认定趋势反转。' },
      { assessment: '样本没有覆盖港口仓库，作者决定等到货与报价更新后再评估采购。', quote: '样本没有覆盖港口仓库。等后续到货和报价一起更新，再决定是否扩大采购。' },
      { assessment: '成交笔数增加被用来断言全国新增需求全部来自长期买家。', quote: '成交单从40笔增加到44笔，增幅约为9%。因此可以确定，全国全部新增需求都来自长期买家。' },
    ],
    logic: [
      { id: 'L1', role: 'evidence', claim: '运费上涨期间，两处样本仓库的成交报价持平', origin: 'author', quote: '本周运输费上涨，但两处样本仓库的成交报价仍持平。', from: [], reliability: 'unverified', reason: '市场数据未独立核验；报价持平也可能源于报价粘性或成交稀疏。', findingIds: ['F5'] },
      { id: 'L2', role: 'assumption', claim: '两处样本仓库的报价能大致反映所关注市场的价格状态', origin: 'model', quote: null, from: [], reliability: 'questionable', reason: '作者自己披露样本不含港口仓库，代表性有限，这是推导依赖却未写明的前提。', findingIds: ['F5'] },
      { id: 'L3', role: 'inference', claim: '逆风中的抗跌值得列为观察项，但不能认定趋势反转', origin: 'author', quote: '逆风中的抗跌可列为观察项，还不能据此认定趋势反转。', from: ['L1', 'L2'], reliability: 'solid', reason: '推断强度被主动降格为观察项，与局部证据相称，清晰区分了见底与反转。', findingIds: ['F1'] },
      { id: 'L4', role: 'evidence', claim: '样本没有覆盖港口仓库', origin: 'author', quote: '样本没有覆盖港口仓库。', from: [], reliability: 'solid', reason: '作者自我披露的样本边界，可直接采信。', findingIds: ['F2'] },
      { id: 'L5', role: 'condition', claim: '到货与报价更新后再决定是否扩大采购', origin: 'author', quote: '等后续到货和报价一起更新', from: ['L4'], reliability: 'solid', reason: '给出了可观察的更新条件；不同数据组合如何调整判断尚未展开。', findingIds: ['F2', 'F6'] },
      { id: 'L6', role: 'conclusion', claim: '暂不扩大采购，待复核后再决定', origin: 'author', quote: '再决定是否扩大采购。', from: ['L3', 'L5'], reliability: 'solid', reason: '观望结论由观察项与更新条件共同支撑，属于合理的条件性决策。', findingIds: ['F1', 'F2'] },
      { id: 'L7', role: 'evidence', claim: '成交单由 40 笔增至 44 笔，作者称增幅约 9%', origin: 'author', quote: '成交单从40笔增加到44笔，增幅约为9%。', from: [], reliability: 'questionable', reason: '按原文数字增幅应为 10%，存在轻微算术误差；笔数本身未独立核验。', findingIds: ['F3'] },
      { id: 'L8', role: 'assumption', claim: '成交笔数增加等同于需求增加，且样本可外推至全国', origin: 'model', quote: null, from: [], reliability: 'broken', reason: '笔数不等于需求量，样本也未覆盖港口，外推至全国没有依据。', findingIds: ['F4'] },
      { id: 'L9', role: 'conclusion', claim: '全国全部新增需求都来自长期买家', origin: 'author', quote: '因此可以确定，全国全部新增需求都来自长期买家。', from: ['L7', 'L8'], reliability: 'broken', reason: '原文没有任何买家结构数据，“全部”“可以确定”的强度远超证据，推导断裂。', findingIds: ['F4'] },
    ],
    findings: [
      { id: 'F1', kind: 'valuable_contribution', assessment: '把逆风中的报价持平列为观察项，并明确不等于趋势反转，区分了见底与反转。', quote: '逆风中的抗跌可列为观察项，还不能据此认定趋势反转。', materiality: null, impact: '提供可跨资产复用的观察方法，避免过早按反转扩大采购。' },
      { id: 'F2', kind: 'valuable_contribution', assessment: '主动披露样本缺口，并把采购决策挂钩到可观察的更新条件。', quote: '样本没有覆盖港口仓库。等后续到货和报价一起更新，再决定是否扩大采购。', materiality: null, impact: '将当前判断收窄为暂缓扩大采购，并明确何时重新评估。' },
      { id: 'F3', kind: 'confirmed_defect', assessment: '40 到 44 笔的增幅应为 10%，原文写约 9%。', quote: '成交单从40笔增加到44笔，增幅约为9%。', materiality: 'minor', impact: '修正数值即可，方向不变，不影响采购复核安排。' },
      { id: 'F4', kind: 'confirmed_defect', assessment: '以样本成交笔数断言全国全部新增需求来自长期买家，缺少从笔数到需求、从样本到全国、从成交到买家类别的任何论证。', quote: '因此可以确定，全国全部新增需求都来自长期买家。', materiality: 'major', impact: '该归因不能作为扩大采购或判断需求结构的依据；观望主结论不受影响。' },
      { id: 'F5', kind: 'potential_weakness', assessment: '报价持平可能来自报价粘性或成交稀疏，原文未讨论这一竞争解释，待核验。', quote: '两处样本仓库的成交报价仍持平。', materiality: 'moderate', impact: '削弱抗跌信号的强度，需结合成交量一并判断。' },
      { id: 'F6', kind: 'improvement_suggestion', assessment: '可补充港口仓库报价与买家结构数据，并说明不同数据组合下采购判断如何调整。', quote: '等后续到货和报价一起更新，再决定是否扩大采购。', materiality: null, impact: '使更新条件从“何时复核”细化到“如何调整”。' },
    ],
    dimensions: [
      { key: 'decision', status: 'scored', score: 7, reason: '给出暂缓扩大采购的理由与复核时点，能直接指导当前行动；全国需求归因不可用，限制了更大范围的判断价值。', quotes: ['等后续到货和报价一起更新，再决定是否扩大采购。'], findingIds: ['F1', 'F2', 'F4'] },
      { key: 'logic', status: 'scored', score: 5.5, reason: '观望链条边界清楚；需求归因链条断裂，存在从笔数到需求、从样本到全国的两处跳跃。', quotes: ['逆风中的抗跌可列为观察项，还不能据此认定趋势反转。', '因此可以确定，全国全部新增需求都来自长期买家。'], findingIds: ['F4'] },
      { key: 'update', status: 'scored', score: 7, reason: '到货与报价共同更新是可观察的复核条件，但不同结果如何调整判断未展开。', quotes: ['等后续到货和报价一起更新'], findingIds: ['F2', 'F6'] },
      { key: 'pricing', status: 'not_applicable', score: null, reason: '笔记聚焦现货采购节奏，不涉及资产定价预期与赔率，本维度不适用。', quotes: [], findingIds: [] },
      { key: 'evidence', status: 'scored', score: 4.5, reason: '报价观察与结论强度相称；需求归因属于推测冒充事实，且存在轻微算术误差。', quotes: ['成交单从40笔增加到44笔，增幅约为9%。'], findingIds: ['F3', 'F4', 'F5'] },
    ],
    disagreements: [
      '全国需求归因若被读者直接用于扩大采购，影响可能接近根本；本次按重大处理，因观望主结论不依赖该归因。',
    ],
  },
  curator: {
    candidates: [
      { type: 'research_method', claim: '逆风中的抗跌可作为观察信号，但需与趋势反转区分', quote: '逆风中的抗跌可列为观察项，还不能据此认定趋势反转。', conditions: ['还不能据此认定趋势反转。'], inferences: ['应同时观察成交量，排除报价粘性造成的假抗跌。'] },
      { type: 'trading_principle', claim: '样本未覆盖关键渠道时，推迟扩大头寸，待补齐数据后复核', quote: '样本没有覆盖港口仓库。等后续到货和报价一起更新，再决定是否扩大采购。', conditions: ['等后续到货和报价一起更新'], inferences: ['可预先写明不同数据组合下的加仓、维持与放弃条件。'] },
    ],
  },
};

let cached;
export async function buildDemoRun() {
  if (cached) return cached;
  const run = await simulateRun({ report: sampleReport, mode: 'deep', models: { default: 'mock-handwritten' }, maxCalls: 8 }, stages);
  run.id = '00000000-0000-4000-8000-00000000de12';
  run.createdAt = '2026-11-26T15:00:00.000Z';
  for (const a of run.attempts) a.elapsedMs = 0;
  cached = run;
  return cached;
}
