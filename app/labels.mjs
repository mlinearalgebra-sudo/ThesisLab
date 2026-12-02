// 界面用中文标签。键与 validate.mjs / prompts.mjs 的合同保持一致。
export const stageInfo = {
  quick: ['快速审核', '一次请求完成理解、逐环审查、评分与知识提炼'],
  advocate: ['辩护者 · 盲审', '还原作者问题与推导链，构建最强合理论证'],
  challenger: ['挑战者 · 盲审', '逐环检查事实、推导、隐含前提与竞争解释'],
  advocate_reply: ['辩护者回应', '审查挑战者是否过度扣分'],
  challenger_reply: ['挑战者回应', '审查辩护者是否高估贡献'],
  judge: ['裁决者', '核对原文，绘制推导图，裁定发现与评分'],
  curator: ['知识提炼者', '从原文与裁决中提取可复用的知识候选'],
};
export const modeNames = { quick: '快速审核', deep: '深度对抗' };
export const runStatus = { ready: '待开始', running: '进行中', incomplete: '审核未完成', complete: '审核完成' };
export const attemptStatus = { running: '进行中', ok: '成功', failed: '失败', interrupted: '已中断', superseded: '原阶段依赖失效' };
export const kinds = {
  confirmed_defect: ['确认缺陷', 'defect'],
  potential_weakness: ['潜在疑点', 'doubt'],
  inherent_limitation: ['固有限制', 'limit'],
  improvement_suggestion: ['改进建议', 'suggest'],
  valuable_contribution: ['研究贡献', 'contrib'],
};
export const materiality = {
  minor: ['轻微', 1, '不实质影响主要判断'],
  moderate: ['局部', 2, '削弱部分论据'],
  major: ['重大', 3, '明显削弱重要投资判断'],
  critical: ['根本', 4, '核心投资逻辑无法成立'],
};
export const reliability = {
  solid: ['可靠', '成立，强度与证据相称'],
  plausible: ['合理', '合理推测，证据有限但相容'],
  unverified: ['待核验', '依赖未独立核验的数据'],
  questionable: ['存疑', '存在实质疑虑或竞争解释'],
  broken: ['不成立', '推导断裂或结论超出证据'],
};
export const reliabilityOrder = ['solid', 'plausible', 'unverified', 'questionable', 'broken'];
export const nodeRoles = {
  evidence: '事实 / 数据',
  assumption: '前提假设',
  inference: '中间推论',
  conclusion: '结论 / 决策',
  condition: '更新 / 失效条件',
};
export const positions = { retain: '保留', retract: '撤回', revise: '修正', unresolved: '仍有争议' };
export const candidateTypes = {
  market_prediction: '市场预测',
  investment_thesis: '投资假说',
  pricing_mechanism: '定价机制',
  research_method: '研究方法',
  trading_principle: '交易原则',
};
export const dimStatus = { scored: '已评分', not_applicable: '不适用', insufficient_material: '材料不足' };
