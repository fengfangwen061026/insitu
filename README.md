<div align="center">

<img src="resources/icon.png" width="108" height="108" alt="原页 · Insitu Logo" />

# 原页 · Insitu

**为英文论文、技术手册与长篇电子书打造的 AI 双语精读桌面客户端**

<p>
  <strong>简体中文</strong> · <a href="./README.en.md">English</a>
</p>

PDF 原位译文排版 · 全篇预读术语定位 · 语境化查词与单词本 · 划词问 AI · 知识库逐节导读

<p>
  <img src="https://img.shields.io/badge/Electron-33-47848F?style=flat-square&logo=electron&logoColor=white" alt="Electron 33" />
  <img src="https://img.shields.io/badge/Vue-3.5-4FC08D?style=flat-square&logo=vuedotjs&logoColor=white" alt="Vue 3.5" />
  <img src="https://img.shields.io/badge/TypeScript-5.6-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript 5.6" />
  <img src="https://img.shields.io/badge/Platform-macOS%20%7C%20Windows%20%7C%20Linux-8B4A2B?style=flat-square" alt="macOS Windows Linux" />
  <img src="https://img.shields.io/badge/LLM-OpenAI%20Compatible-10A37F?style=flat-square" alt="OpenAI Compatible" />
  <a href="https://www.byoaik.com/tools/insitu/"><img src="https://img.shields.io/badge/BYOAIK-Runtime%20Verified%20Grade%20A%20(90%2F97)-2E7D32?style=flat-square" alt="BYOAIK Runtime Verified Grade A" /></a>
</p>

<p>
  <a href="https://fengfuwan.com/products/insitu/">产品官网</a> ·
  <a href="#界面实拍">界面实拍</a> ·
  <a href="#为什么选择原页">设计理念</a> ·
  <a href="#核心特性">核心特性</a> ·
  <a href="#安装与快速开始">安装指南</a> ·
  <a href="#快捷键与交互">快捷键</a> ·
  <a href="#本地数据与隐私">数据与隐私</a> ·
  <a href="#本地开发与构建">开发与构建</a>
</p>

</div>

---

## 为什么选择原页

原页 · Insitu 是 **[半个工作室（Half Studio）](https://fengfuwan.com/studio/)** 出品的本地优先软件之一，官方产品页位于 [fengfuwan.com/products/insitu/](https://fengfuwan.com/products/insitu/)（[English Page](https://fengfuwan.com/en/products/insitu/)）。桌面核心应用以 Apache-2.0 开源；商业化服务与云端能力可独立提供。

精读英文论文、教材或长篇文档时，常见的痛点往往是割裂的：翻译工具破坏了 PDF 原有的图表与版式、直译导致专业术语前后不一、查词与提问不得不在浏览器和笔记软件之间反复切换。

**原页 · Insitu** 将「导入预读 → 对照精读 → 查词沉淀 → 划词深挖 → 系统导读」整合进一个**本地优先（Local-First）**的桌面工作台：

- **先懂全文，再动笔翻译**：导入时先由 LLM 执行全篇速读，提炼文档领域、受众、风格、大纲与术语表，再注入每段翻译与查词请求，避免术语前后割裂。
- **保留原版视觉信息**：PDF 原位译文复用原始 Canvas 渲染，保留全部插图、图表与公式，通过纯函数排版引擎与画布局部背景采样将译文自然放回原坐标。
- **读、查、问、记闭环**：阅读页内置语境查词与划词问 AI 悬浮窗，书架侧栏提供知识库导读助手，查过的词按文件夹自动归档至单词本，导读进度以 Markdown 落盘可续可查。
- **本地优先、模型自选**：全部文档、译文、词条与对话历史以可读 JSON / Markdown 存储在本地，不经任何中转服务器；支持任意 OpenAI 兼容 API（含云端模型与本地模型）。

---

## 界面实拍

以下均为 **原页 · Insitu（`v1.0.5` 同款暖棕三套纸感主题）**（**宣纸 `#8B4A2B`** / **羊皮 `#8B4A2B`** / **墨夜 `#CF9168`**）在 *3D Gaussian Splatting (SIGGRAPH 2023)* 上的实机运行截图：

<p align="center">
  <img src="docs/screenshots/dual-pane-paper.webp" width="100%" alt="宣纸主题双栏原位对照 — 3D Gaussian Splatting 第 1 页" />
  <br />
  <em>宣纸主题（#8B4A2B）：顶刊首页 6 联暗底图签原位翻译、双栏同步对照与页边 arXiv 标记无损保留</em>
</p>

<p align="center">
  <img src="docs/screenshots/tables-sampling-sepia.webp" width="100%" alt="羊皮主题复杂热力表原位翻译 — 3D Gaussian Splatting 第 8 页" />
  <br />
  <em>羊皮主题（#8B4A2B）：Table 1 多级合并表头与红/橙/黄热力单元格、Fig. 6 图内标注与 Table 2 精准原位还原</em>
</p>

<p align="center">
  <img src="docs/screenshots/workbench-sepia.webp" width="49%" alt="羊皮主题文库书架与知识库逐节导读" />
  <img src="docs/screenshots/dual-pane-ink.webp" width="49%" alt="墨夜暖棕主题双栏阅读" />
  <br />
  <em>左：书架工作台与知识库逐节导读（精确到页码/段号引用） · 右：墨夜暖棕主题（#CF9168）沉浸双栏精读</em>
</p>

<p align="center">
  <img src="docs/screenshots/flashcard-ink.webp" width="76%" alt="墨夜暖棕主题键盘闪卡复习" />
  <br />
  <em>墨夜暖棕主题持久化闪卡复习（支持 Space 翻面与 1–4 / ← → 四档间隔评分，词本支持 CSV / Markdown / Anki / Obsidian 导出）</em>
</p>

---

## 核心特性

### 1. 多格式导入与全篇预读
- **支持格式（20 类）**：多选或拖拽导入 `.pdf`、Word（`.docx` / `.doc`）、PowerPoint（`.pptx` / `.ppt`）、Excel（`.xlsx` / `.xls`）、`.epub`、`.md` / `.markdown`、`.txt`、`.html`、`.rtf`、OpenDocument（`.odt` / `.odp` / `.ods`）、`.csv` / `.tsv`、Apple iWork（`.pages` / `.key` / `.numbers`）及常见图片。
- **智能解析与内置格式转换**：
  - Office / 富文本 / 表格 / 图片由内置解析器与 Electron 无头打印引擎自动转为带版式的 PDF 参与原位阅读，支持魔数嗅探纠正后缀与实际内容不符的文件；
  - `MD` / `TXT` 自动合并过短碎片、按句末边界切分超长段落；`EPUB` 自动解包并沿 OPF `spine` 顺序提取正文；
  - `PDF` 自动提取坐标、字号、粗体与版面类型，跳过公式、页码与页眉页脚；支持三端扫描页与图内文字 OCR（**macOS** 零依赖原生 Swift **Vision OCR**、**Windows 10/11** 零依赖原生 **WinRT OCR**、**Linux** 及回退支持 **Tesseract + Poppler**），并内置扫描件歪页保守自动转正与手动旋转。
- **高容错翻译与缓存加速引擎**：先生成全篇文档定位与术语表，随后按页批量翻译图内短标签，再逐段翻译正文并实时落盘；`v1.0.3` 强化了提示词前缀与查词本地缓存加速、单段瞬时错误自动重试，连续失败自动暂停并支持**断点续翻**、**单段重译**与 **PDF 版面重建**。

### 2. PDF 原位译文 & 双栏精读
- **PDF 三种视图与高清流畅交互**：默认**左右双栏对照**（左原版 PDF + 右原位译文），支持一键切换为单栏**原位译文**或**原版 PDF**；`v1.0.3` 进一步优化零卡顿缩放、高速双栏严格单调同步滚动与 Windows 高 DPI PDF 超采样渲染，点击文本框联动高亮。
- **六级自适应原位排版引擎**：结合 Canvas 2D 真实字宽测量与同页障碍检测，依次尝试「原字号适配 → 紧缩行距 → 缩放字号 → 向下占用空白 → 向右扩展 → 最小字号兜底」，避免译文重叠与畸形换行。
- **画布局部背景色采样**：在原英文框外沿采样 RGBA 像素并通过量化众数聚类避开墨迹干扰，还原浅色卡片、深色标题栏等真实底色，自动匹配高对比度译文字色。
- **普通文档双栏对照**：左英右中对照、段落锚点平滑同步滚动、**句子级联动高亮**（兼容无逐句数据的文档自动回退段落级）、悬停单段重译，精准持久化阅读百分比与上次阅读位置。

### 3. 划词问 AI & 三级语境化查词
- **划词问 AI 悬浮窗（Selection Ask）**：在普通文档或 PDF（含文本层）划选任意原文/译文，一键呼出可拖拽、可缩放的问答悬浮窗；自动携带文档简介、领域定位、术语表与**整页（含跨页）上下文**，内置针对选中片段与整页内容的快捷提问，支持多轮连续追问。
- **三级语境化查词**：
  - 触发方式：左栏双击、Alt+单击（macOS 为 Option+单击）、macOS 触控板重按（Force Click）、PDF 选段底部取词托盘、顶栏快捷查词输入；
  - 查词链路：`本地兜底词典` → `单词本已有缓存` → `LLM 结合文档定位、术语表与所在原句给出精炼释义与例句`；
  - 查词结果自动收录至单词本并关联当前文档与所属文件夹。

### 4. AI 知识库助手（问答 & 逐节导读）
- **三级知识范围**：自由切换「当前文档 / 指定文件夹 / 全部知识库」，支持跨文档词元检索（中英文分词 + 2-gram）与显式段号/页码定位（`§N` / `第N段` / `p.N` / `第N页`），回复附带来源摘要与可点击的文档引用。
- **双模式流式对话**：支持「快速问答」与「逐节导读」双模式；SSE 实时流式输出，支持随时中止与重试。
- **状态化导读进度**：单文档导读每轮自动持久化「已读章节 / 疑问清单 / 下次起点 / 对话日志」至本地 Markdown 文件，侧栏进度抽屉可随时查看、消解疑问或重置进度。

### 5. 文件夹绑定单词本 & 闪卡复习
- **多单词本与文件夹绑定**：支持新建自定义单词本并绑定一个或多个书架文件夹；文档移动文件夹后，对应词条归属自动同步；支持手动添词、编辑词条与一键 AI 补全音标/释义/例句。
- **多维检索与导出**：按关键词、所属文件夹、来源文档、掌握状态筛选词条，一键导出 **CSV**、**Markdown**、**Anki** 或 **Obsidian**。
- **持久化闪卡复习**：支持四档间隔复习评分（`1/← 忘记`、`2 困难`、`3/→ 记得`、`4 简单`），**持久化记录**掌握状态、累计复习次数与最近复习时间，全程支持键盘快捷键操作。

### 6. 书架工作台 & 出版级阅读美学
- **高效书架管理**：支持文件夹新建 / 重命名 / 删除、文档检索、实时导入与翻译进度展示，以及多选批量移动与拖拽归类。
- **三套纸感主题与版式定制**：内置 **宣纸**（温润象牙白 · 日间精读）、**羊皮**（复古棉纸感 · 柔和护眼）、**墨夜**（深邃炭黑纸 · 沉浸夜读），支持典雅衬线 / 现代无衬线字体切换、14–22px 字号滑块与三档行距调节，偏好设置页提供实时双语排版预览。

---

## 平台支持矩阵

核心业务逻辑为全 TypeScript 实现，提供三平台原生安装包。各平台能力差异如下：

| 能力 | macOS（Apple Silicon / Intel） | Windows（x64） | Linux（x64） |
| :--- | :---: | :---: | :---: |
| 预构建安装包 | `.dmg`（`arm64` / `x64`） | NSIS `.exe`（`x64`） | `.AppImage`（`x64`） |
| 窗口标题栏与主题同步 | 隐藏标题栏内嵌红绿灯 + 原生暗色同步 | 原生 `titleBarOverlay` 融合三主题配色 | 桌面原生标题栏 + 隐藏菜单条 + 原生暗色同步 |
| 双栏精读 & PDF 原位译文 | ✅ | ✅ | ✅ |
| 扫描 PDF / 图内文字 OCR | ✅ 原生 Vision（兜底 Tesseract） | ✅ 原生 WinRT OCR（兜底 Tesseract） | ✅ Tesseract + `pdftoppm`（可选安装） |
| 语境查词触发 | 双击 / Option+单击 / Force Click / 选段取词 / 快捷输入 | 双击 / Alt+单击 / 选段取词 / 快捷输入 | 双击 / Alt+单击 / 选段取词 / 快捷输入 |
| API Key 加密存储 | Electron `safeStorage`（Keychain）<sup>*</sup> | Electron `safeStorage`（DPAPI）<sup>*</sup> | Electron `safeStorage`（Secret Service / KWallet）<sup>*</sup> |
| 网络代理与本地导出 | 自动继承系统代理 + 原生保存对话框 | 自动继承系统代理 + 原生保存对话框 | 自动继承系统代理 + 原生保存对话框 |
| 自动检查更新 | ✅ 自动匹配架构并下载安装包 | ✅ 自动匹配架构并下载安装包 | ✅ 自动匹配架构并下载（自动赋 `+x`） |

> <sup>*</sup> 未正式签名的 macOS 构建会自动跳过 Keychain（避免每次更新反复弹出系统密码框）并回落至 `0600` 受限权限本地文件；未启用密钥环的 Linux 桌面同样自动回落并在设置页明确提示。正式签名构建自动启用 Keychain。

---

## 安装与快速开始

### 1. 下载预构建安装包（推荐）

前往本仓库右侧 **[Releases](https://github.com/fengfuwan/insitu/releases/latest)** 页面（或[官网产品下载页](https://fengfuwan.com/products/insitu/#download)）下载对应系统与架构的最新正式版（`v1.0.5`）安装包（同步附带 `SHA256SUMS.txt` 校验文件）：

| 平台与架构 | 安装包命名规则 |
| :--- | :--- |
| macOS（Apple Silicon / M 系列） | `insitu-<version>-mac-arm64.dmg` |
| macOS（Intel） | `insitu-<version>-mac-x64.dmg` |
| Windows（x64） | `insitu-<version>-win-x64.exe` |
| Linux（x64） | `insitu-<version>-linux-x86_64.AppImage` |

<details>
<summary><strong>首次打开提示（未签名构建必读）</strong></summary>

- **macOS**：将应用拖入 `/Applications` 后，若系统提示「无法验证开发者」或「已损坏」，请在「系统设置 → 隐私与安全性」点击 **仍要打开**，或在终端执行一次清除隔离属性命令：
  ```bash
  xattr -cr "/Applications/原页.app"
  ```
- **Windows**：若出现 Windows Defender SmartScreen 提示，点击 **更多信息 → 仍要运行** 即可。
- **Linux**：赋予可执行权限后直接运行：
  ```bash
  chmod +x insitu-*-linux-x86_64.AppImage
  ./insitu-*-linux-x86_64.AppImage
  ```

</details>

### 2. 启用 AI 翻译与伴读（二选一）

- **方式 A：官方云端托管积分（开箱即用，免配置密钥）**
  - 打开应用，点击右上角「登录领 300 积分」（或进入「设置 → 账号与积分」），使用邮箱验证码一键登录即可领取 **300 体验积分**（约可翻译 3 万英文词，3 天有效，同设备仅首次发放）；按需支持支付宝充值（永不过期并永久解锁多格式双语导出）。
- **方式 B：开源 BYOK（自带任意 OpenAI 兼容接口，永久免费）**
  1. 进入「设置 → 账号与积分」切换为 **开源 BYOK**，再进入「设置 → AI 模型与翻译」。
  2. 填写或直接选用内置预设（DeepSeek、OpenAI、OpenRouter、硅基流动、智谱 GLM、Kimi、通义千问、本机 Ollama 或 LM Studio）与 **API Key**，保存并点击 **测试连接**。

回到 **书架** 导入英文 `.pdf` / `.epub` / `.md` / `.txt` 等 20 类文档即可开始双语精读。

### 3. 自动更新

客户端内置三档更新策略（可在「设置 → 客户端更新」随时切换）：

- **自动下载并更新**：后台自动静默下载并校验 `SHA256SUMS.txt`，退出应用时自动完成更新（也可随时点击顶栏立即重启更新）。
- **自动下载，手动更新**（默认）：后台自动静默下载并校验安装包，就绪后在顶栏亮起「重启更新」，由你手动触发安装。
- **仅手动更新**：关闭后台自动检查与静默下载，仅在你主动点击检查/更新时拉取安装包。

官网发行版与 GitHub Releases 发行版采用独立渠道更新源：GitHub Releases 安装包始终通过 GitHub Releases 拉取更新，官网安装包通过官方发行渠道更新，全程通过 HTTPS 传输并强制校验 `SHA256SUMS.txt`。

---

## 快捷键与交互

| 场景 | 操作 / 快捷键 | 说明 |
| :--- | :--- | :--- |
| **普通文档阅读** | 左栏 **双击** 或 **Alt+单击**（macOS `Option+单击`） | 触发三级语境查词并自动收录至单词本 |
| **普通文档阅读** | 左栏触控板 **Force Click**（macOS） | 重按英文单词直接查词 |
| **普通文档阅读** | 划选左栏句子 / 点击右栏译句 | 触发中英句子级双向联动高亮 |
| **PDF 阅读** | 点击任意段落文本框 | 在底部展开英文原段取词托盘，单击单词即可查词 |
| **全局阅读器** | 划选任意原文或译文 | 弹出浮条，一键「问 AI」或复制到剪贴板 |
| **阅读器浮层** | `Esc` | 依次关闭查词浮窗 / 快捷查词 / 版式浮层 / 划词问 AI 窗口 |
| **书架批量管理** | `⌘A` / `Ctrl+A`（多选模式下） / `Esc` | 全选当前可见文档 / 退出多选或关闭确认弹窗 |
| **单词本闪卡复习** | `Space` 或 `Enter` | 翻转当前单词卡片 |
| **单词本闪卡复习** | `→` / `←` / `Esc` | 标记「认识」 / 标记「不认识（3 题后重现）」 / 退出复习 |
| **AI 问答输入框** | `Enter` / `Shift+Enter` | 发送消息（兼容 IME 选词回车） / 换行 |

---

## 本地数据与隐私

> **独立运行态审计（[BYOAIK Runtime Verified ✓](https://www.byoaik.com/tools/insitu/)）**：第三方 BYOK 隐私审计目录 BYOAIK 于 `2026-12-31` 对 `Insitu v1.0.5` 进行了两次实机无痕网络探针抓取（[完整探针记录 `observations/insitu.json`](https://github.com/ShekharBhardwaj/byoaik-probe/blob/main/observations/insitu.json)），授予 **Grade A（密钥处理 `90/100` · 可验证性 `97/100`）**，证实 BYOK 模式下 API Key 仅直连所选模型商（`api.openai.com`）、零统计遥测主机请求。

所有数据默认完全保存在本机 Electron `userData` 目录，格式透明、易于备份与迁移：

| 平台 | 默认数据目录 |
| :--- | :--- |
| **macOS** | `~/Library/Application Support/insitu/` |
| **Windows** | `%APPDATA%\insitu\` |
| **Linux** | `~/.config/insitu/` |

目录内文件说明：

```text
insitu/
├── settings.json                       # LLM 配置与加密后的 API Key
└── data/
    ├── docs/{docId}.json               # 文档元数据、文档定位与术语表、双语段落对与阅读进度
    ├── folders.json                    # 书架文件夹配置
    ├── words.json                      # 单词本词条与复习掌握记录
    ├── wordbooks.json                  # 自定义单词本及文件夹绑定关系
    └── .doc-tutor/
        ├── 进度-{docId}.md             # 单文档 doc-tutor 导读进度（已读章节 / 疑问 / 下次起点）
        ├── 进度.md                     # 全局导读进度
        └── sessions/{scopeKey}.json    # 按作用域隔离的 AI 助手会话历史
```

---

## 本地开发与构建

### 环境要求
- **Node.js 22+** 与 **npm**
- **macOS 扫描 PDF OCR（可选）**：需本机已安装 Xcode Command Line Tools（提供 `swiftc`）

### 开发与校验

```bash
npm install
npm run dev                           # 启动 Electron + Vite 开发模式
npm run typecheck                     # 主进程/预加载 + 渲染进程类型检查
npm run test:smoke                    # 运行全部冒烟测试
npm run build                         # 构建 out/ 产物
```

### 本地多平台打包

```bash
npm run build:mac                     # macOS dmg（arm64 + x64，输出至 dist/）
npm run build:win                     # Windows NSIS 安装包（x64）
npm run build:linux                   # Linux AppImage（x64）
npm run build:all                     # 一次打包三平台
```

---

## 参与贡献

欢迎通过 Issue 反馈问题或提交 Pull Request 改进功能：

1. Fork 本仓库并从 `main` 切出特性分支（如 `feat/your-feature`）。
2. 涉及核心解析、排版、更新器或存储逻辑时请同步补充 `tests/smoke/*.smoke.ts`。
3. 提交前确保 `npm run typecheck`、`npm run test:smoke` 与 `npm run build` 全部通过，并在 PR 中说明变更动机与验证结果。
