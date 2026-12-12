# ThesisLab 工程 SPEC · MacBook 前端交接版

长期研究原则见 RESEARCH_RULES.md v0.2。正式 Rubric 的变更由项目所有者决定。本文件记录 EXP-001 的工程验收范围。docs/SPEC-P0.snapshot.md 是本机 spec.rtf 的文本快照。公开工作台按本文件约定运行。

## 本轮前端交付

为 MacBook 上的个人投研工作台重建交互界面。用户应当能从一篇报告进入审核，判断哪些贡献值得保留、哪些缺陷会改变决策，并逐条检查原文和双方回应。先读 [研究规则 v0.2](RESEARCH_RULES.md)。本轮前端对接下列已实现能力；候选工作台可独立收藏观点、追加人工观察。跨报告聚合、自动市场跟踪与 Rubric 晋升属于后续研究工作。

### Mac 服务与入口校验

本机启动器从 `app/` 提供工作台，监听回环。健康接口 `GET /_thesislab/health` 返回 `local-import-v1`。文件导入通过 `/_thesislab/import/session` 获取令牌，再将原始字节提交至同源格式端点。转换使用独立临时目录，超时会回收转换进程组。

`THESISLAB_PUBLIC_ORIGIN` 可添加一个 HTTPS 来源。静态资源和导入接口都校验 Host，公网入口默认要求 Access 身份头，部署端由 cloudflared 验证 JWT。每个来源有独立的导入令牌。接口 GET 检查提供的 Origin，POST 必须携带匹配的 Origin。浏览器对同源导入携带站点凭据并拒绝重定向，模型请求使用 `credentials: 'omit'`。

### 入口与用户路径

本机工作台的默认地址为 `http://127.0.0.1:43174/`。纯静态部署也可粘贴正文，直接使用浏览器调用模型。

| 用户操作 | 页面应提供的信息或反馈 |
|---|---|
| 准备原文 | 粘贴正文、本机提取文件文字，或从 P0 v1 备份中选一篇报告。保留提交时的正文快照；只有正文仍与来源完全一致时保留可选的 `sourceReportId`。 |
| 发起审核 | 选择 DeepSeek 官方 API 或其他 OpenAI 兼容 API / 本地模型，然后选择快审或深审。页面显示数据发送目的地。Key 仅保存在当前页内存，切换供应商、主机或刷新时清空。 |
| 查看进度与恢复 | 显示当前阶段、每次尝试、已用调用数和上限，允许停止。显示失败原因和已完成阶段。刷新后按原服务地址、原角色模型和剩余预算继续，运行间通过独立 ID 区分。 |
| 阅读结果 | 先展示作者观点的模型提炼及原句，然后分别展示研究贡献、缺陷分类与影响、逐维理由、争议、候选知识。深审可展开独立分析、双方回应和裁决。知识候选中的作者条件与模型补充需要分别标明。 |
| 回顾与备份 | 可选历史运行，查看版本、模型、各阶段耗时及可得用量，导出单条 JSON 或全库备份。同 ID 同内容允许重复恢复，同 ID 异内容须整批回滚。 |

### 本机文件与截图导入

审核表单支持文字和图片混合粘贴，保留可编辑的正文。上传图片可多选，正文框接收文件拖放。追加队列跨批次保持顺序，每次成功写入先在正文触发 `input`，再冒泡 `documentimported`（`name`、`summary`）。单文档替换需确认，编辑、取消或选择新的替换文件会使过期结果失效。审核与备份沿用 `documentSource.name` 和 `documentSource.summary` 记录成功来源。预览条显示原图定向尺寸、切片数、识别字数。原生对话框可缩放及滚动，清除预览会释放当前页的图片 URL。

图片经过 ImageIO 真实类型及 5000 万像素校验后读取定向首帧，支持 PNG、JPEG、WebP、HEIC/HEIF、TIFF 和 GIF。宽度上限 2600 px，高度超过 2800 px 的原图按缩放后的坐标纵向切片（2200 px、重叠 200 px），普通图整图识别。Vision accurate 使用系统支持的简体中文、繁体中文和英语。识别框映射到全图，只在相邻片交叠区域核对同一位置的重复或截断行。同文不同位置分别保留。多栏布局、符号和数字需人工对照。

导入端点限工作台同源，需会话令牌及二进制 POST，单槽忙时返回 409。每份输入上限 16 MiB，上传与提取时限分别为 20 和 100 秒。临时文件由服务回收，1 MiB UTF-8 正文上限同时约束提取和追加。图像及预览留在当前页面内存，模型只接收审核所需的文字；存储结构与备份版本见下表。

### 前端调用与状态

`app/index.html`、`app/ui.mjs` 和 `app/style.css` 是当前可运行的界面参考。新界面复用以下 ES 模块，保持本机启动器与回归测试的正常入口。

| 模块 | 调用约定 |
|---|---|
| `pipeline.mjs` | `createRun({report, mode, models, provider, maxCalls})` 创建运行。先保存，再在该运行的独占 Web Lock 内执行 `execute(run, {call, save, signal, onProgress})`。传入同一 AbortController 的 signal。续跑在锁内从库中重读记录。 |
| `adapter.mjs` | `endpoint(base)` 生成 HTTPS 或本机 HTTP 的规范化完成端点。仅允许使用支持的 API 端点执行，续跑还要求地址与原记录一致。其他来源的历史记录通过原合同读取和校验，可用原文创建独立审核。 |
| `prompts.mjs`、`rubric.mjs`、`validate.mjs` | 引擎负责消息隔离、角色顺序、输出校验、引文定位、推导图无环校验与分数计算。当前提示词版本为 `research-review-candidate.4`，旧版 `candidate.1` 至 `candidate.3` 可按原版本校验、恢复和阅读。仅同版本可续跑。快审为 1 步，深审依次为 `advocate → challenger → advocate_reply → challenger_reply → judge → curator`。 |
| `storage.mjs`、`backup.mjs`、`assumptions.mjs`、`assumptions-ui.mjs` | IndexedDB `thesislab-research-experiments` v5 包含 `runs`、`items`、 `assumptions`（个人假设库）与 `overrides`（逻辑节点个人覆写）。模型原判与个人覆写严格分离存储，不改动 `runs` 与评分。全库使用同一事务快照导出 v3 `exportBackup(runs, items, assumptions, overrides)`，恢复兼容 v1 / v2 / v3 并按 `stable` 冲突回滚。P0 的 `legacyReports(data)` 只读取原文列表。 |
| `report.mjs`、`reading-guide.mjs`、`logic-map.mjs`、`dom.mjs`、`labels.mjs`、`sample-preview.mjs` | 预设结构化报告模板（一页结论、交互式推导逻辑图与逐环审查、研究贡献与缺陷分级双栏、五维雷达图与权重卡片、对抗实录、知识候选、可点击定位的原文对照区）及纯本地手写演示预览。 |

快审和深审的默认调用上限分别为 3 和 8，可选范围从各自的阶段数到 12，重试也计入预算。运行的 `status` 有 `ready / running / incomplete / complete`，每次尝试另有 `running / ok / failed / interrupted`。刷新后可能读到遗留的 running 快照；只有所有必需阶段完成且运行状态为 complete 才呈现完整审核。预算耗尽时保留已有记录。仅展示历史或预览日志时不发起模型请求。

### 运行时进度与用量

首次 IndexedDB 提交完成即在历史首位显示活动记录。活动任务与所选历史独立，顶栏可从收藏或任一记录返回，停止由活动任务的 AbortController 处理。活动卡按秒计时。每次调用先持久化预算预留；最终校验与写入全部完成才展示 100%，此前最高 95%。

进度按已成功阶段与当前阶段出现、完成的顶层板块计算。快审跟踪 brief、author_theses、logic、findings、dimensions、disagreements、candidates，裁决阶段为前六项，两次盲审跟踪 claims，双方回应跟踪 responses，知识提炼跟踪 candidates。数组计数只纳入完整元素。五维评分有固定分母 5，推导节点数由正文决定。

浏览器使用 SSE 接收状态、正文和供应商用量。兼容 API 明确拒绝流参数时可退回普通 JSON。

每次尝试按实际发送的 messages JSON 和收到的文本计算 Unicode 字符与 UTF-8 字节数，并据此估算 Token（字节数除以 3 向上取整）。attempt.sizes 保存字符数、字节数与明确标注的 estimatedTokens，attempt.usage 只保存供应商实际返回的规范化字段 prompt_tokens、completion_tokens、total_tokens 及可选 cached_input_tokens，缺失用量为 null。有实测输入和输出时可相加得总量。缓存输入是输入的子集。汇总按尝试分别取值，保留每个方向的实测、估算及未知覆盖情况。旧备份可缺少 sizes 或分项用量。

### 已完成结果的读取

- 快审从成功的 `quick` 尝试读裁决和候选；深审从成功的 `judge` 读裁决，从 `curator` 读候选。双方回应的 `position` 可为保留、撤回、修正或仍有争议。
- `candidate.2` 裁决输出新增 `brief`（`question / thesis / stance / quote / bottom_line`）与 `logic[]`（`id / role / claim / origin / quote / from / reliability / reason / findingIds`）。`origin: "author"` 须逐字定位原文，`origin: "model"` 为模型补出的隐含前提且 `quote` 为 `null`；`from` 须引用已有节点且无环。`candidate.1` 旧记录在界面中自动降级为只读展示，不伪造逻辑图。
- `candidate.4` 速读使用 `brief.tldr`、`quote`、`takeaway`、`doubt`、`watch`、`bottom_line` 与 `checks`。借鉴点和疑点通过 `findingId` 指向对应类型的发现。复核建议 `watch.text` 属于模型，关联的 `watch.logicId` 只能指向作者明示的条件节点，缺失时填 `null`。任一栏目可留空。页面也能从已核查的发现和条件中直接摘录。
- `checks[]` 将每条判断绑定到唯一的 `logicId`。相对参照的方向 `relation` 和文内证据支持程度 `support` 分开评估，分别说明参照来源与内容（`basis`、`reference`）和证据理由（`reason`）。参照不明、证据待核或关联引文失配的判断单列。无须填满四格，直觉不影响评分。旧版 `candidate.3` 的原有分类仍可展开查看，无须重跑。
- 每条尝试的 `output` 是模型输出，`checked` 是程序校验结果。五维配置取该运行的 `rubric.dimensions` 快照。总分读 `checked.overall`，实际权重读 `checked.effectiveWeights`。遇到 `insufficient_material` 隐藏完整总分，`not_applicable` 按有效维度重算，全部不适用时总分为 null。零分可正常显示。
- `findings[].kind` 区分贡献、确认缺陷、疑点、固有限制和改进建议。严重程度使用 `materiality`，判断影响使用 `impact`。
- 审核、收藏与高亮共用正文的 UTF-16 半开区间。定位优先取首次逐字匹配，找不到时在**不跳过任何正文字符**的前提下，处理连续排版空白/换行（含相邻条目间的空行）和白名单内的标点全半角等价。英文词或数字之间的分隔必须保留。`checked.locations` 记录模型引文及 `start`、`end`，通过 `report.slice(start, end)` 可看到提交时的实际字符。
- 已解析的模型 JSON 若未通过校验，失败尝试以 `rawOutput` 保留原始返回，可在阶段调用轨迹中展开。引文错误同时列出字段路径及引文片段，审核保持未完成。
- `elapsedMs` 单位为毫秒，`usage: null` 表示服务商未提供用量。P0 日志使用原版的 `result` 结构。单次运行 JSON、全库备份和 P0 备份各有不同格式。

### 离线联调与验收

使用[合成历史存档及其格式说明](experiments/logs/EXP-001/README.md)联调实际模型输出。优先用深审记录检查长引文、交叉回应和知识候选，再用中断快照检查无最终结果的页面。日志位于静态站点根目录之外，可通过本地测试夹具读取。全库恢复兼容 v1 审核备份，v2 同时包含 runs 和 items。

在仓库根目录运行 `node --test evals/engine.test.mjs`。启动本机工作台后运行 `python3 evals/browser-regression.py`，用隔离的 Chrome 和模拟服务覆盖 P0 选文、六阶段 BYOK、第四步失败后刷新继续、导出、恢复与冲突回滚。页面结构调整时同步维护测试定位器，保留行为断言。历史实验、原文引文和正式评分版本按研究规则管理。

## 基线与差异

| 项目 | Mac 发行包实测或静态检查 | 本轮验收 |
|---|---|---|
| 审核目标 | P0 对交易与策略做一次红队审核，已有实务推断保护和可为空的假说候选 | 分开呈现研究贡献、缺陷和知识候选，允许观望及多个并列判断 |
| 打分 | p0-knowledge-1.0 与 p0-1.0-equal 按五项等权计算，要求全部给分 | 候选版按规则第 4 节设置权重、现实锚点及三种维度状态，显示实际权重，材料不足隐藏总分 |
| 证据 | 基线用提交正文校验逐字引文，区分 author 和 inference | 每条引文有可复查的正文位置，保留作者表述与模型解释，外部数据默认未核验 |
| 缺陷和贡献 | 单线逻辑节点、维度批注与 challenges 没有统一的重要性字段 | 发现分类、影响范围、投资判断影响、去重引用及独立贡献区 |
| 流程 | 一次模型请求，模型、Rubric 快照和 Prompt 版本随审核保存 | 快速及一次交叉挑战的深度模式。先盲审，后各自回应，再由 Judge 裁决，Curator 提取零到多条候选 |
| 持久化 | thesislab-knowledge IndexedDB v1，备份包含 reports、audits、theses、observations、notes | 实验运行独立存储，记录输入、版本、模型、耗时、可得 token 和各阶段结果。失败可恢复 |
| 运行环境 | 原版 P0 使用独立知识库 | 浏览器直连模型 API，本机服务可提取 PDF、Word 和图片文字。 |
| 评测 | 发布包中没有测试样本、人工标签或回归运行器 | 先测确定性工程行为，再用真实报告做人工盲评与回归；两种结论分开记录 |

## 本轮冻结条件

实验编号 EXP-001。单次候选快审与深审共用同一评分合同。双方首次分析只见相同正文与标准；两份回应都只见相同的首轮记录；Judge 见原文和全部辩论；Curator 见原文和最终审核。各阶段使用新请求。缺引文、错引文、维度不全、未完成必需阶段均不可成为完整结果。原文定位不证明市场事实。候选知识保留在本次运行中，入库需用户自主选择。

工程测试可使用完全合成文本和模拟模型。研究有效性必须记录原始材料、盲评依据、模型配置、重复次数和局限。测试结果不能自动触发正式版本晋升。
