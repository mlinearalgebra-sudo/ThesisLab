# ThesisLab · 投研逻辑审核工作台

**[打开《仓储笔记》示例 · 免 API Key](https://mlinearalgebra-sudo.github.io/ThesisLab/#demo)**　·　[审核自己的报告](https://mlinearalgebra-sudo.github.io/ThesisLab/)　·　[反馈或报错](https://github.com/mlinearalgebra-sudo/ThesisLab/issues/new/choose)

ThesisLab 帮你从研报结论回到原文，逐步检查证据、推论和隐含假设。你可以保留值得借鉴的研究方法，跟踪哪些新信息会改变判断。

**成交单从 40 笔增到 44 笔，需求量也增长了 10% 吗？** 《仓储笔记》只给出了笔数。如果买家把一笔大单拆成几笔小单，总采购量可能没变。打开示例，在「常识与证据」里点选「成交笔数多了，需求量也会增加」，看看这一步推论缺少什么证据。

[![《仓储笔记》速读四问与常识、证据对照。选中的判断符合直觉，但缺少每笔采购量的数据。](docs/assets/preview.png)](https://mlinearalgebra-sudo.github.io/ThesisLab/#demo)

> **公开测试版 · Public Beta**　本页介绍 `main` 分支。示例使用手写模拟数据，不调用模型，也不会写入审核历史。审核结果仅供研究与复盘参考，不构成投资建议。

<details>
<summary>English quick start</summary>

ThesisLab helps you check how an investment report gets from evidence to conclusions. [Open the interactive sample](https://mlinearalgebra-sudo.github.io/ThesisLab/#demo) and click **查看原句** to locate the original passage. The example uses synthetic data and requires no API key.

To review your own report, [open the workbench](https://mlinearalgebra-sudo.github.io/ThesisLab/), choose DeepSeek or an OpenAI-compatible endpoint in **设置**, paste the report and select **开始审核**. The interface is in Chinese. PDF and Word imports, local OCR and retrieval of externally linked images require the optional macOS service.

Your selected model service receives the report, intermediate results and any images you send directly. History stays in this browser. The API key stays in page memory. Reviews are for research only and do not constitute investment advice.

</details>

## 跟着示例读一遍

速读卡围绕四个问题展开。

| 速读四问 | 《仓储笔记》里的回答 |
| --- | --- |
| 作者在说什么？ | 运费上涨，两处仓库报价持平。作者建议先观望。 |
| 值得借鉴什么？ | 先记录抗跌信号，等它持续一段时间再判断趋势。 |
| 哪里最值得怀疑？ | 新增 4 笔成交，文中没有交代买家身份，却把全国新增需求归给了长期买家。 |
| 什么会改变判断？ | 作者要等到货和报价更新。模型建议观察到货增加后报价是否下跌。 |

点「查看原句」回到作者的原话。带箭头的标题可以跳到对应的审核发现或推导节点。卡片分别标注「作者条件」与「模型建议」。

### 常识与证据

先看一句话为什么符合或违背直觉，再看原文的证据能支持多强的结论。试着在[示例](https://mlinearalgebra-sudo.github.io/ThesisLab/#demo)里点选下面两条判断。

| 判断 | 直觉的参照 | 文内证据 |
| --- | --- | --- |
| 运费上涨，两处仓库的报价却持平 | **反直觉**。假设仓库会把新增运费转给客户，报价理应上涨。 | **支持充分**。原文记录了这两处仓库本周的报价变化。谁承担了新增运费仍待查。 |
| 成交笔数多了，需求量也会增加 | **符合直觉**。如果每笔采购量稳定，总量会随笔数上升。 | **支持不足**。原文缺少每笔采购量，无法排除拆单。 |

每条判断都会说明参照来自哪里，例如文中预期、经济机制或模型假设。参照不明或证据待核的条目列在「待辨别」。**文内支持充分只说明原文能支撑这句话。** 工作台不会联网核实行情或市场共识。

### 沿着推导找原句

1. 选中「成交笔数多了，需求量也会增加」，点 **看推导 L8**，查看模型补出的隐含前提，以及它影响了哪条结论。
2. 回到「常识与证据」，选中「凭两处样本就能断定全国需求来源」，点 **查看原句**。右侧会高亮作者关于长期买家的断言。即使把笔数增幅从原文的约 9% 修正为 10%，仍然无法确定买家是谁。

<details>
<summary>查看推导图与原文对照截图</summary>

![推导图中选定的 L8 是模型补出的前提，右侧列出它影响的结论与关联缺陷](docs/assets/logic.png)

![原文对照抽屉高亮了关于全国新增需求来自长期买家的断言](docs/assets/drawer.png)

</details>

### 留下值得复查的判断

在自己的审核记录中，可以把研究方法加入「收藏」，把有待验证的观点加入「跟踪」，后续手动追加观察。也可以在「个人假设」里调整某个前提的可靠性，切回「模型原判视角」比较两种判断。示例为只读预览。

<details>
<summary>查看五维评分与观点提取截图</summary>

「评分与对抗详情」展示各维度的分数与依据。深度审核还保留双方回应和未解决的分歧。

![五维评分和各项理由，示例中的定价维度标为不适用](docs/assets/scores.png)

「知识与观点提取」把作者明示的条件与模型补充的解释分开，便于决定哪些内容值得跟踪。

![两张观点与方法卡片，分别标注作者原文、明示条件和模型补充](docs/assets/knowledge.png)

</details>

## 审核自己的报告

1. 打开[工作台](https://mlinearalgebra-sudo.github.io/ThesisLab/)，点右上角 **设置**，选择模型来源并填写所需信息。
2. 粘贴正文、拖入文件或直接粘贴截图。核对正文、附图缩略图和发送目标。使用支持图片的模型时，也可以只提交图片。
3. 点 **开始审核** 做一次快速审核，或选 **深度审核**。深审由辩护者和挑战者各自审阅，再交叉回应，最后独立裁决并提取观点，共六个阶段。直传的图片会随各阶段请求一同发送。

### 选模型

公开版提供两个入口。

| 模型来源 | 设置方式 | 图片支持 |
| --- | --- | --- |
| DeepSeek 官方 API | 填写 DeepSeek API Key，预设地址为 `https://api.deepseek.com` | 默认 `deepseek-flash` 支持图文。`deepseek-v4-pro` 仅支持文本。 |
| 其他 OpenAI 兼容 API / 本地模型 | 填写 Base URL、模型名及服务所需的 Key。地址填到 API 根路径，例如 `http://localhost:11434/v1` | 取决于服务和模型是否支持 `image_url`。服务需允许浏览器跨域请求（CORS）。 |

深审可展开「分角色模型」。使用 DeepSeek 直传图片时，各角色都应使用 Flash。若要用 Pro 读截图，可在 macOS 本机服务中先选「仅本机 OCR 提字」，再导入图片。详见 [DeepSeek 官方模型表](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)。

<details>
<summary>查看导入首页和模型设置截图</summary>

![首页支持选择文件、上传图片和直接粘贴正文](docs/assets/home.png)

<img src="docs/assets/settings-deepseek.png" width="490" alt="公开版 DeepSeek 模型设置，默认选择 deepseek-flash，API Key 留空">

</details>

### 选导入方式

| 材料 | 在线工作台或自建静态网页 | macOS 本机服务 |
| --- | --- | --- |
| 粘贴正文、TXT、Markdown | 支持 | 支持 |
| 粘贴、上传或拖入截图 | 直传给视觉模型 | 可直传，也可用 OCR 提字 |
| 网页或公众号中的外链图片 | 请另行粘贴截图或上传原图 | 粘贴时自动尝试读取公网图片，缺失的图片可用截图补上 |
| PDF、扫描页、Word（DOCX / DOC） | 可先复制正文或粘贴截图 | 支持文件导入，扫描页使用 OCR |

长截图可自动分段，一次审核最多直传 **12 张**，分段也计入数量。点报告中的 `【图1】` 等图片引文可以对照原图，图中数值仍需人工核实。文档导入单文件上限为 16 MiB，PDF 最多 100 页，提取正文最多 1 MiB。

## 在本机运行

前端使用原生 ES Modules，无需安装 npm 依赖或打包。先取得代码，再从以下两种方式中选一种。

```sh
git clone https://github.com/mlinearalgebra-sudo/ThesisLab.git
cd ThesisLab
```

如果只需要静态网页，用 Python 3 启动本地服务器即可。

```sh
python3 -m http.server 43174 --bind 127.0.0.1 --directory app
```

如果需要 PDF、Word、OCR 或外链图片读取，请在 macOS 上使用配套服务。它依赖系统 Ruby 和 Xcode 命令行工具。

```sh
./mac/run-service.sh
```

也可以在 Finder 中双击 `打开审核实验.command` 启动 macOS 服务。两种服务默认使用同一端口，切换前按 `Ctrl+C` 停止原服务。

启动后打开 [本机工作台](http://127.0.0.1:43174/) 或 [本机示例](http://127.0.0.1:43174/#demo)。GitHub Pages 上的页面无法使用你刚启动的本机导入服务。

## 数据去向与备份

- **开始审核时**，浏览器会把正文、阶段材料和选择直传的图片发给配置的模型服务。导入敏感材料前，请先确认你有权向该服务发送这些内容。
- **粘贴网页图文时**，macOS 服务可能在开始审核前就向原图片站点发起请求。只想保留文字时，可以先粘贴为纯文本。
- **API Key** 仅保存在当前页面内存中。刷新页面、切换模型来源或更换服务来源后需要重新填写。备份不含 API Key。
- **审核记录、附图、收藏、跟踪和个人假设** 保存在当前浏览器的 IndexedDB。在线版和本机版分别存储。换浏览器或清理数据前，请在「设置 → 整库备份与恢复」导出备份，妥善保管其中的原文和图片。支持恢复 v1、v2、v3 备份。

## 开发与验证

[研究规则](RESEARCH_RULES.md) · [工程说明与自托管配置](SPEC.md) · [回归用例与环境要求](evals/README.md)

- [速读卡与常识判断](app/reading-guide.mjs) 使用快审或深审已有的审核结果，不额外调用模型。旧版记录保留原有判断。
- [引文定位](app/citations.mjs) 和[审核校验](app/validate.mjs) 会核对引文位置、数字及符号。非关键引文无法定位时会提示人工核对。核心引文失配，或独立引文失配比例达到三分之一时，会阻断相应审核。
- [回归样例库](evals/cases/) 包含 16 组用例，覆盖引文、PDF、文件上传和核心工作流。全量回归需要 macOS，测试使用模拟模型响应。

```sh
node --test evals/engine.test.mjs
./evals/run-regression.sh --case CIT-03
./evals/run-regression.sh --all
```

## 反馈与许可

欢迎[提交试用反馈](https://github.com/mlinearalgebra-sudo/ThesisLab/issues/new?template=feedback.yml)或[报告 Bug](https://github.com/mlinearalgebra-sudo/ThesisLab/issues/new?template=bug.yml)。最好附上脱敏后的原句、你认为有问题的推导，以及你会怎样判断。请勿上传 API Key、未公开的研报或完整备份。

[MIT License](LICENSE) · Copyright © 2026 doujiang2333
