# 预印本雷达 · PreprintRadar

在 **28 个预印本平台和开放仓库**中检索论文。把常用检索式存成兴趣主题，按计划收取新论文，挑选后导出 PDF 或参考文献。

[打开网页版](https://felixjiashengfu.github.io/PreprintRadar/) · [下载 Windows 版](https://github.com/FelixJiashengFu/PreprintRadar/releases/latest/download/PreprintRadar.exe) · [版本说明与校验文件](https://github.com/FelixJiashengFu/PreprintRadar/releases/latest)

![检索论文、查看各来源的匹配数并导出引用](docs/search.png)

## 从一次搜索开始

1. 在「搜索」输入 `"CO2 reduction" (catal* OR electrochem*) -review`，选择 ChemRxiv 和 arXiv，设定时间范围。点开「本次检索」查看每个来源的匹配数与耗时。某个来源出错时，可单独重试，已加载的论文会保留。
2. 跨页勾选感兴趣的论文，点底部的「已选」核对清单。点「引用」下载 **BibTeX** 或 **RIS** 文件，或选「合并 PDF」。当前页面内切换推荐、搜索、收藏会保留选择，刷新页面会清空选择。
3. 想持续跟踪时，点「保存为兴趣主题」。也可用「AI × 化学」「有机合成方法学」等模板，或直接订阅 arXiv 分类。在主题编辑器里预览最近 7 天的匹配结果。
4. 用「只看未读」浏览新推荐。点「相关 / 不相关」提供反馈。在「收藏」按题名、作者、DOI、编号、来源或年份筛选。

**检索范围**取决于上游元数据和接口。搜索按页取回候选，再做本地严格匹配与排序。计数指本次实际检查的记录，无法代表平台全部命中数。出现「部分」时，尝试缩短时间范围或细化关键词。桌面和网页使用不同的 arXiv 接口，收录时间和排序可能有差异。

## v1.2.0 升级与迁移

- **Windows** 请先从托盘退出旧版本，再启动新版 EXE。沿用 `%LOCALAPPDATA%\PreprintRadar` 下的数据库和设置。若更换 EXE 路径，建议在设置中重新开启开机自启。发布包未作代码签名，可用 PowerShell 的 `Get-FileHash .\PreprintRadar.exe -Algorithm SHA256` 与发布页校验文件比对。
- **主题备份** 在「兴趣主题」点「备份主题」保存 JSON，在另一端点「导入主题」。同名、同关键词、同来源和分类的项目会跳过，新增主题默认暂停，确认后再开启。文件只含主题定义，不含收藏、PDF、推荐记录或本机路径。分享前请检查关键词。
- **引用导出** 可在两端使用。BibTeX 适合 LaTeX / Overleaf，RIS 可导入 Zotero、EndNote 等。导出内容来自预印本元数据，请核对作者、版本和 DOI。
- **PDF 和简报** 同名文件会自动编号。一次 PDF 任务最多选择 200 篇，超限会明确提示。缺失或损坏的全文会在合并文件中保留占位页和链接。每日简报会统计所有命中来源，正文最多列出 30 篇。

![兴趣主题、备份和导入](docs/topics.png)

## 覆盖的预印本平台

| 学科 | 来源 |
|---|---|
| 综合 | Research Square、Preprints.org、SSRN、Authorea、OSF Preprints、Qeios、SciELO Preprints、Cambridge Open Engage |
| 理工 | arXiv、ChemRxiv、Beilstein Archives、ECSarXiv、engrXiv |
| 生命与医学 | bioRxiv、medRxiv、JMIR Preprints、EcoEvoRxiv、agriRxiv、SportRxiv |
| 地球与环境 | EarthArXiv、ESS Open Archive、PaleorXiv |
| 社会科学 | SocArXiv、PsyArXiv、EdArXiv、MetaArXiv |
| 人文与传播 | Knowledge Commons、MediArXiv |

默认选择 arXiv、ChemRxiv、bioRxiv、Research Square、Preprints.org 和 Beilstein Archives。桌面版通过 arXiv 官方接口检索 arXiv，网页版通过 DataCite 检索。Knowledge Commons 也使用 DataCite，其余来源使用 Crossref。部分记录没有摘要或可下载的全文。

## 桌面版和网页版

| | 桌面版（Windows） | 网页版 |
|---|---|---|
| 搜索 28 个来源 | ✅ | ✅ |
| 兴趣主题、相关度排序、收藏 | ✅ | ✅（保存在你的浏览器里） |
| 定时推荐 | 程序在托盘里就会运行，可开机自启 | 只在网页开着时运行，关掉后再打开会补上 |
| 通知 | Windows 通知 | 浏览器通知 |
| 合并 PDF 里的全文 | 可直接下载或已手动补齐的 PDF | 尝试下载 arXiv 全文，其余给出链接 |
| 主题备份、BibTeX 和 RIS | ✅ | ✅ |
| 每日简报 | 每天定时写成 HTML 文件 | — |

## 桌面版使用

1. 双击 **`PreprintRadar.exe`**（不需要安装；数据存放在 `%LOCALAPPDATA%\PreprintRadar`）。
2. 在「推荐」页点一个模板（例如「AI × 化学」「有机合成方法学」），或者自定义主题。保存几秒后开始第一次推荐。
3. 勾选文章，在底部点 **「合并 PDF」**；每批推荐旁边也有「导出本批PDF」。
4. 在「设置」里修改推荐频率、每次篇数、导出文件夹、推荐后自动导出、通知、开机自启、每日简报。

关闭窗口后程序还在右下角托盘里（红色“雷达”印章图标）。左键单击打开窗口，右键可以「立即推荐一次 / 暂停自动推荐 / 退出」。再次双击 exe 只会打开已经在运行的那一个。

## 每日简报

「设置 → 每日简报」默认打开：每天 **08:40**（可改时间、可关掉）把**上一次简报之后**新推荐的论文（首次回看 24 小时，后续最多回看 14 天）整理成一份 HTML，写进导出文件夹，文件名形如 `简报 2026-10-26 0840.html`；没有新推荐的那天不写文件。电脑关机错过了时间，开机后会补上。

- 一页内容：本期多少篇、各平台分布，然后按相关度排序列出最多 30 篇，每篇有题名、作者、平台与编号、命中关键词、所属主题和一段摘要节选。
- 用浏览器打开后按 **Ctrl+P**（或点右上角的「打印 / 另存为 PDF」）就能存成 A4 PDF，自带版式；合并/逐篇 PDF 与简报都记在「导出记录」里。
- 想立刻看一看，在设置里点「现在生成一份」。

## 关键词语法

| 写法 | 含义 |
|---|---|
| `machine learning` | 空格 = 且：两个词都要出现 |
| `"C-H activation"` | 引号 = 完整短语（C–H、C-H、CH 的写法都能匹配） |
| `photoredox, electrosynthesis` | 逗号、`OR`、换行 = 或 |
| `catal*` | 星号 = 前缀（catalyst、catalysis、catalytic…） |
| `-review` 或 `NOT review` | 排除 |
| `ti:perovskite`、`au:Kulik` | 只在标题 / 作者里找 |
| `(MOF, COF) "water harvesting"` | 括号组合 |

单复数自动匹配，化学式里的上下标也能识别（`"CO2 reduction"` 能匹配 CO₂ reduction）。还可以用 `-"machine learning"` 排除短语，用 `-(review OR survey)` 排除一组关键词。编辑主题时会实时显示程序是怎么理解表达式的，「预览」可以先看看最近 7 天会推荐哪些文章。

## 全文需要手动下载时

桌面版会尝试直接下载 arXiv、bioRxiv、medRxiv、Research Square、Preprints.org、Beilstein Archives 和 EarthArXiv 的全文。部分网站需要在浏览器中完成下载。开启相关设置后，手动导出时最多自动打开前 10 篇，程序会在下载文件夹中等候最多 5 分钟。可以提前结束等待，或将下载好的 PDF 拖到论文卡片上。自动导出不会打开浏览器。

## 数据与隐私

- 桌面版的数据都在本机：`%LOCALAPPDATA%\PreprintRadar`（数据库、PDF 缓存、日志）。网页版使用当前浏览器的本地存储。清除网站数据会清空本地记录。网页版通常保留最近 60 批推荐，空间不足时会缩减历史批次，保留已收藏或评分的论文。
- 检索时会向 arXiv、Crossref 或 DataCite 发送必要的查询参数。下载全文时会请求对应网站。程序按主机限速，检索超时后会取消仍在排队的工作。
- 桌面版的本地服务只监听 `127.0.0.1`，并校验请求来源；它信任 Windows 证书库，所以在 Norton 之类扫描 HTTPS 的杀毒软件或公司代理下也能联网。

## 卸载桌面版

1. 托盘图标右键 →「退出」。
2. 删除 `PreprintRadar.exe` 和 `%LOCALAPPDATA%\PreprintRadar`。
3. 开过开机自启的话：在设置里关掉，或删除 `shell:startup` 里的 `PreprintRadar.lnk`。
4. （可选）删除通知注册项：`reg delete "HKCU\Software\Classes\AppUserModelId\PreprintRadar.App" /f`

## 开发

使用 [Deno](https://deno.com) 2.9.9。Windows 版的托盘、通知和浏览器打印依赖 Windows 环境。

```bash
deno install --frozen
deno task check    # lint、桌面和网页类型检查、离线测试
deno task dev      # 运行桌面版源码（加 --port=8799 --no-window --no-tray --data=<目录> 可隔离测试）
deno task test     # 单元测试
deno task web      # 构建网页版到 site/（推送到 main 后 GitHub Actions 自动发布到 Pages）
deno task build    # 打包 dist/PreprintRadar.exe
deno task icon     # 由 web/icon.svg 生成图标
```

| 文件 | 作用 |
|---|---|
| `src/engine.ts` | 抓取、匹配、打分、搜索——桌面版和网页版共用 |
| `src/sources/` | `registry.ts` 平台清单；`crossref.ts` 26 个 Crossref 来源；`arxiv.ts` arXiv API；`datacite.ts` 网页版的 arXiv；`repository.ts` Knowledge Commons |
| `src/query.ts`、`src/rank.ts` | 关键词语法（解析、本地匹配、翻译成各平台查询）与打分 |
| `src/main.ts`、`src/server.ts`、`src/db.ts` | 桌面版：本地服务、SQLite、调度、托盘、通知 |
| `src/brief.ts` | 桌面版：每日简报的窗口计算、写文件与调度 |
| `src/exporter.ts`、`src/templates.ts`、`src/pdftext.ts` | 桌面版 PDF：下载缓存、合并、目录页与书签 |
| `src/web/` | 网页版：在浏览器里实现同一套 `/api/*`、localStorage 存储、浏览器内导出 |
| `web/` | 界面（原生 JS，两端共用，含筛选、引用与主题迁移） |

## 品牌 · Brand

“预印本雷达 / PreprintRadar”名称与“雷达”朱印图标归 Jiasheng Fu 所有，保留所有权利；未经许可不得用于其他产品或服务。
The PreprintRadar name and its vermilion seal icon belong to Jiasheng Fu; all rights reserved.
