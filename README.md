# ThesisLab · 投研逻辑审核工作台

> [!NOTE]
> **公开测试版（Public Beta · `v0.1.0-beta.1`）**  
> 本项目目前处于早期公开测试阶段，界面交互、评估 Rubric 与模型适配仍在持续演进。所有审核结果仅供投研逻辑辅助核验与复盘参考，**不构成任何投资建议**。

**[在线示例（免 API Key）](https://mlinearalgebra-sudo.github.io/ThesisLab/)** · **[提交试用反馈或 Bug（GitHub Issues）](https://github.com/mlinearalgebra-sudo/ThesisLab/issues/new/choose)**<br>
点「查看示例报告」即可浏览模拟审核。试用后，欢迎告诉我们你审了哪类报告、哪一环判断错了、还想要什么。公开提交前请将原文和截图脱敏。

ThesisLab helps you trace an investment report from its evidence to its conclusions.<br>
Open the [demo](https://mlinearalgebra-sudo.github.io/ThesisLab/), select “查看示例报告” and click a quotation to check it against the source. No API key is needed.<br>
To review your own report, configure a model and paste the text. PDF and Word imports and local OCR require the companion macOS service.<br>
During a review, the model service you choose receives the report text, intermediate results and any images you opt to send.<br>
Review history stays in your browser. Your API key is held in page memory only. The results are not investment advice.

**ThesisLab** 是一个 **Local-First（本地优先）、零构建依赖** 的投研研报逻辑审核工作台。

它不是又一个“把研报压成三行摘要”的 AI 总结器，而是面向真实投研阅读动线设计的**逻辑审计与观点追踪工具**：
- **先读四问**，快速了解作者主张、可借鉴的方法、关键疑点和复核条件。点击「常识与证据」中的判断，核对具体参照和文内依据。
- **再拆细节**：通过交互式 **DAG 推导拓扑图** 逐环核验前提、推论与隐含假设，并支持用**个人假设覆写**模型原判、实时重算结论健康度；
- **句句可查**：所有引文经由**全阶段预审器**做 UTF-16 原文定位核验，点击任意引文右侧滑出「原文对照」抽屉高亮原句；无法精确匹配的引文绝不造假，而是标黄交由人工核对；
- **长期复盘**　审核记录、收藏与跟踪保存在当前浏览器的 IndexedDB，可整库导出备份。真实审核会把正文、阶段材料及你选择直传的图片发往配置的模型服务，API Key 仅保存在当前页面内存中。

![ThesisLab 审阅报告全览](docs/assets/preview.png)

---

## 核心特性与界面预览

### 1. 极简全宽工作台：拖拽、粘贴即解析
在静态网页上可以粘贴正文、导入 TXT / Markdown，或选择图片直传给支持视觉的模型。导入 PDF / Word 或使用本机 OCR 提字，需要启动配套的 macOS 服务。确认材料后可选择快速审核或六阶段深度审核。

![全宽拖拽与粘贴首页](docs/assets/home.png)

### 2. 三层渐进审阅 + 右侧「原文对照」抽屉
- **逻辑与疑点拆解**：左画布交互式 DAG 逻辑图（支持 `逻辑图` / `逐环清单`、`模型原判` / `个人假设`、`全部` / `仅薄弱争议` 切换），右面板节点检查器联动呈现原判、隐含前提、关联缺陷与个人覆写入口。
- **原文对照抽屉**：点击报告任意引文，右侧滑出原文抽屉并精准高亮 UTF-16 原文区间，左看逻辑、右核原文，不打断阅读上下文。

![右侧原文对照抽屉与 UTF-16 引文高亮](docs/assets/drawer.png)

### 3. 五维评分、保留分歧与对抗实录
评分仅为辅助工具，不自动决定知识取舍；保留未决分歧，不强求达成虚假共识。深度审核模式执行**研究辩护者 vs 红队挑战者**首轮独立盲审、次轮交叉回应、独立裁决与知识提炼六阶段完整流程。

![五维评分雷达图与保留的分歧](docs/assets/scores.png)

### 4. 观点与方法提取 + 个人假设库
严格区分**作者明示条件（原文）**与**模型补充条件 / 解释（非作者表述）**。每条候选均可单独「收藏」或「跟踪」进入复盘清单；顶栏「个人假设」库支持维护长期投研前提并在历史研报节点间反向追溯。

![观点与方法提取卡片](docs/assets/knowledge.png)

---

## 快速上手（零构建 · 纯静态运行）

无需 Node 打包或前端构建，直接用任意静态 HTTP 服务启动 `app/` 目录即可（也可直接部署到 GitHub Pages / Cloudflare Pages 等静态 HTTPS 托管平台）：

```sh
git clone https://github.com/mlinearalgebra-sudo/ThesisLab.git
cd ThesisLab
python3 -m http.server 43174 --bind 127.0.0.1 --directory app
```

用浏览器打开 **`http://127.0.0.1:43174/`**（也可直接打开 [仓储笔记速读示例](http://127.0.0.1:43174/#demo)，无需 API Key）。

### 配置模型 API（支持 DeepSeek 与任意 OpenAI 兼容服务）

点击右上角齿轮 **⚙ 设置**，默认已预置 **DeepSeek 官方 API**：

![DeepSeek 与三方 API 设置弹窗](docs/assets/settings-deepseek.png)

1. **DeepSeek 官方 API（开箱预设）**：
   - 预设地址：`https://api.deepseek.com`
   - 模型选项：默认 `deepseek-flash`，另提供 `deepseek-v4-pro` 及历史别名 `deepseek-chat` / `deepseek-reasoner`（截至 2026-12-01，DeepSeek 官方快速入门列出 `deepseek-flash` 与 `deepseek-v4-pro`，旧名停用公告见 [DeepSeek 文档](https://api-docs.deepseek.com/) · [停用公告](https://api-docs.deepseek.com/zh-cn/news/news260424/)）。
   - 填入你的 DeepSeek API Key 即可开审。
2. **其他 OpenAI 兼容 API / 本地模型（Ollama / vLLM 等）**：
   - 选择「其他 OpenAI 兼容 API / 本地模型」，填写 `Base URL`、模型名及服务要求的 Key（深度模式可展开「分角色模型」为不同角色指定模型）。
   - 目标服务须允许浏览器从当前工作台来源发起跨域请求（CORS）。
3. **隐私与数据存储说明**：
   - 开始审核后，正文、阶段材料与选择直传的图片由浏览器发往你在设置中确认的模型服务；
   - **API Key 仅保存在当前页面内存中，不写入 IndexedDB、localStorage 或导出备份**，刷新、切换供应商或更换主机后自动清空；
   - 所有审核记录、收藏、跟踪观察、个人假设与节点覆写仅保存在当前浏览器来源的 IndexedDB，可在设置中随时执行整库备份与跨浏览器恢复（支持 v1 / v2 / v3 备份与冲突整批回滚）。

---

## macOS 本机文档与图片 OCR 提字（可选增强）

纯静态网页版可直接导入 TXT / Markdown 或粘贴图文。默认图片分析方式为「直接发给多模态模型」，可在设置中选择「仅本机 OCR 提字」。如需导入 **PDF（含扫描页 / 混合页）、Word（DOCX / DOC）** 或使用本机图片 OCR，可启动 macOS 上的 Ruby + Swift 文档提取服务。

```sh
./mac/run-service.sh
# 或在 Finder 中双击根目录的「打开审核实验.command」
```

- **本机文档与图片提取**：
  - PDF / 图片基于 macOS 原生 PDFKit、Vision OCR 与 Swift 命令行工具实现，内置**斜水印孤立残字降噪**与**中英文自然段智能重排**（保留页码、标题、列表、表格结构，消除断句硬换行）；
  - 支持 PNG / JPEG / WebP / HEIC / HEIF / TIFF / GIF，长截图自动切片去重并支持点击缩略图放大对照原图；
  - 单文件上限 16 MiB，图片上限 5000 万像素，PDF 上限 100 页，提取正文上限 1 MiB（UTF-8）；
  - OCR 模式下，审核使用提取后的文本。粘贴网页图文时，已启动的本机服务会自动向外部图片站点请求图片，支持使用标准端口的公网 HTTP/HTTPS 地址。
- **自建公网反向代理（可选）**：
  - 服务只监听 `127.0.0.1`。通过 Cloudflare Tunnel 自托管时，设置 `THESISLAB_PUBLIC_ORIGIN` 指定公网来源，并在 Cloudflare Access 上启用身份验证。服务默认要求请求带有 Access 身份头，身份验证和可信身份头的注入由前置代理负责。

---

## 工程设计亮点与研究契约

- **全阶段预审与引文防伪机制（[app/citations.mjs](app/citations.mjs) / [app/validate.mjs](app/validate.mjs)）**：
  - 每个 LLM 阶段输出先经预审器做严格结构校验与引文对齐（支持跨 `【第 N 页】` 与合法排版对齐，但严禁改数字、丢负号/会计括号负值、改单位或省略号跳句）；
  - 单条非关键引文失配不再炸毁整篇报告，而是降级标黄提醒人工核对；独立引文失配率 ≥ 1/3 或核心结论失去原文支撑时阻断，防止模型幻觉混过关。
- **研究规则与数据合同**：
  - 详见 [SPEC.md](SPEC.md)、[RESEARCH_RULES.md](RESEARCH_RULES.md) 与 [evals/README.md](evals/README.md)。

---

## 回归验证与持久化测试样例库

仓库内置持久化脱敏回归样例库（[evals/cases/](evals/cases/)，覆盖引文预审 `CIT-01..06`、PDF 版面与水印降噪 `PDF-01..03`、上传三态 `UPL-01..03`、核心工作流与备份 `CORE-01..04` 共 16 组验收用例）及统一回归入口：

```sh
# 运行全量回归门禁（自动启停隔离测试服务）
./evals/run-regression.sh --all

# 运行单个专项用例（例如引文失配标黄告警）
./evals/run-regression.sh --case CIT-03

# 单独运行引擎单元测试
node --test evals/engine.test.mjs
```

运行浏览器与 PDF 导入回归需本地准备 Node.js、Python 3、Playwright、Chrome（可用 `THESISLAB_TEST_CHROMIUM` 指定路径），以及 macOS 下的 Pillow、PyMuPDF 与 Swift 命令行工具。详细用例矩阵与命令见 [evals/README.md](evals/README.md)。

---

## 项目目录速览

```text
app/          纯原生 ES Modules 前端工作台（无构建依赖，可直接静态部署）
mac/          可选 macOS 本地文档提取服务：Swift PDFKit/Vision OCR 与 Word 转换
evals/        单元测试、浏览器端到端回归与持久化脱敏样例库（evals/cases/）
fixtures/     离线示例与合成测试夹具
docs/         设计记录与界面预览截图（docs/assets/）
SPEC.md       产品与数据结构契约说明
RESEARCH_RULES.md  投研审阅原则与评估标准
```

---

## 开源许可

本项目采用 [MIT License](LICENSE) 开源（Copyright © 2026 doujiang2333）。
