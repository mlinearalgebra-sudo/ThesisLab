# EXP-001 · 原始模型运行日志

2026-11-26，输入为仓库内的[合成仓储笔记](../../../fixtures/逆风观察.txt)，送审时去除了首尾空白。下表五份 JSON 逐字节归档自本机原始记录。候选快照现供兼容性测试使用。实验条件、版本和结果解释见[本轮实验记录](../../EXP-001.md)。

| 日志 | 观察结果 | 时间 | 前端可用内容 |
|---|---|---:|---|
| [原版 P0](p0.json) | 完成，3.9 | 60.5 秒 | 原版合同、逐维批注和候选；综合分由原版界面计算 |
| [候选快审 · 命令行](../../../evals/cases/core/CORE-04/input/candidate-1/quick-cli.json) | 完成，5.9 | 46.1 秒 | 一个成功尝试中的作者论点、分类发现、五维评分和知识候选 |
| [候选快审 · 浏览器](../../../evals/cases/core/CORE-04/input/candidate-1/quick-browser.json) | 完成，5.9 | 45.8 秒 | 实际从浏览器 IndexedDB 导出的单次运行 |
| [候选深审](../../../evals/cases/core/CORE-04/input/candidate-1/deep.json) | 完成，6.0 | 172.0 秒 | 六个阶段的输出、引文定位、裁决及知识提炼 |
| [首次快审 · 中断快照](../../../evals/cases/core/CORE-04/input/candidate-1/quick-interrupted.json) | 用户暂停时的检查点 | 未记录 | 原始状态为 running，只有预留的调用，没有可用的模型回复或综合分 |

前四条进入完成结果的比较。各阶段的模型、Prompt、Rubric、流程版本和可得的执行信息以各原始文件实际记录的字段为准。CLI 未提供 token 用量。P0 的字段在顶层和 `result` 下，候选方案在 `attempts[]` 下记录阶段详情。

可在此目录执行 `shasum -a 256 -c SHA256SUMS` 校验原始快照。真实研报及个人运行仍保存在被 Git 忽略的 `private/`。后续实验用新的实验编号归档。
