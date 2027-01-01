<div align="center">

<img src="resources/icon.png" width="108" height="108" alt="Insitu · 原页 Logo" />

# Insitu · 原页

**A local-first AI bilingual reading workbench for academic papers, engineering manuals, and long-form books**

<p>
  <a href="./README.md">简体中文</a> · <strong>English</strong>
</p>

In-Situ PDF Typesetting · Full-Document Glossary Pre-Read · Contextual Lookup & Flashcards · Selection Ask AI · Stateful Guided Reading

<p>
  <img src="https://img.shields.io/badge/License-Apache--2.0-007447?style=flat-square" alt="Apache-2.0 License" />
  <img src="https://img.shields.io/badge/Electron-33-47848F?style=flat-square&logo=electron&logoColor=white" alt="Electron 33" />
  <img src="https://img.shields.io/badge/Vue-3.5-4FC08D?style=flat-square&logo=vuedotjs&logoColor=white" alt="Vue 3.5" />
  <img src="https://img.shields.io/badge/TypeScript-5.6-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript 5.6" />
  <img src="https://img.shields.io/badge/Platform-macOS%20%7C%20Windows%20%7C%20Linux-8B4A2B?style=flat-square" alt="macOS Windows Linux" />
  <img src="https://img.shields.io/badge/LLM-OpenAI%20Compatible-10A37F?style=flat-square" alt="OpenAI Compatible" />
  <a href="https://www.byoaik.com/tools/insitu/"><img src="https://img.shields.io/badge/BYOAIK-Runtime%20Verified%20Grade%20A%20(90%2F97)-2E7D32?style=flat-square" alt="BYOAIK Runtime Verified Grade A" /></a>
</p>

<p>
  <a href="https://fengfuwan.com/en/products/insitu/">Official Product Page</a> ·
  <a href="#screenshots">Screenshots</a> ·
  <a href="#why-insitu">Why Insitu</a> ·
  <a href="#core-features">Core Features</a> ·
  <a href="#installation--quick-start">Quick Start</a> ·
  <a href="#keyboard-shortcuts">Shortcuts</a> ·
  <a href="#local-data--privacy">Data & Privacy</a> ·
  <a href="#local-development--build">Development</a>
</p>

</div>

---

## Why Insitu

**Insitu (原页)** is a local-first desktop app by **[Half Studio (半个工作室)](https://fengfuwan.com/en/studio/)**. Full release details, real captures, and downloads live at **[fengfuwan.com/en/products/insitu/](https://fengfuwan.com/en/products/insitu/)** ([中文官网](https://fengfuwan.com/products/insitu/)). The desktop core is open-source under **Apache-2.0**; optional managed cloud capabilities are offered separately.

Named after the academic Latin phrase *in situ* ("in its original place"), Insitu addresses the recurring friction of deep-reading English papers, textbooks, and technical manuals: translation tools break original charts and tables, isolated paragraph translation causes terminology drift, and looking up words or asking questions forces constant switching between reader, browser, and note apps.

**Insitu (原页)** unifies **Import & Pre-Read → Dual-Pane Reading → Contextual Lookup → Selection Ask AI → Guided Study** inside one **local-first** desktop workbench:

- **Understand the full document before translating line one**: On import, an LLM pre-reads the document to extract domain context, audience, style, outline, and a unified glossary, injecting them into every translation and lookup call so technical terms stay consistent from page one to the appendix.
- **Preserve original visual context**: In-situ PDF translation reuses the original PDF canvas to keep every figure, chart, and math equation intact, placing translations cleanly back onto their exact coordinates through pure-function layout and local background sampling.
- **Complete read-lookup-ask-review loop**: Contextual word lookup, a draggable Selection Ask AI float, and a scoped knowledge-base tutor live right beside the text; looked-up words archive automatically into folder-bound wordbooks, and tutoring progress persists as plain Markdown.
- **Local-first, bring your own model**: Every document, translation, vocabulary entry, and conversation log is stored locally in human-readable JSON / Markdown with zero relay in BYOK mode—compatible with any OpenAI-compatible cloud API or local **Ollama** server.

---

## Screenshots

Real captures of **Insitu (`v1.0.5` unified warm-brown paper UI)** across all three themes (**Xuan Paper `#8B4A2B`**, **Parchment `#8B4A2B`**, and **Ink Night `#CF9168`**) running on *3D Gaussian Splatting (SIGGRAPH 2023)*:

<p align="center">
  <img src="docs/screenshots/dual-pane-paper.webp" width="100%" alt="Insitu Xuan Paper theme dual-pane in-situ PDF translation on 3D Gaussian Splatting page 1" />
  <br />
  <em>Xuan Paper theme (#8B4A2B): side-by-side dual-pane spread with dark figure captions, two-column prose, and arXiv margin stamp preserved intact</em>
</p>

<p align="center">
  <img src="docs/screenshots/tables-sampling-sepia.webp" width="100%" alt="Insitu Parchment theme heatmap tables and Fig. 6 labels on 3D Gaussian Splatting page 8" />
  <br />
  <em>Parchment theme (#8B4A2B): vector table cell locking and 32-point local background sampling across Table 1 heatmaps, Fig. 6 labels, and Table 2</em>
</p>

<p align="center">
  <img src="docs/screenshots/workbench-sepia.webp" width="49%" alt="Insitu Parchment theme library shelf and section-by-section guided reading assistant" />
  <img src="docs/screenshots/dual-pane-ink.webp" width="49%" alt="Insitu Ink Night warm-brown dark theme dual-pane reading" />
  <br />
  <em>Left: Library shelf with clickable page/paragraph guided reading citations · Right: Ink Night warm-brown dark theme (#CF9168)</em>
</p>

<p align="center">
  <img src="docs/screenshots/flashcard-ink.webp" width="76%" alt="Insitu Ink Night theme keyboard flashcard review" />
  <br />
  <em>Ink Night persistent flashcard review (Space to flip, 1–4 / ← → four-tier recall grading; export wordbooks to CSV, Markdown, Anki, or Obsidian)</em>
</p>

---

## Core Features

### 1. 20-Format Import & Full-Document Pre-Read
- **20 supported formats**: Import via drag-and-drop or multi-select across `.pdf`, Word (`.docx` / `.doc`), PowerPoint (`.pptx` / `.ppt`), Excel (`.xlsx` / `.xls`), `.epub`, `.md` / `.markdown`, `.txt`, `.html`, `.rtf`, OpenDocument (`.odt` / `.odp` / `.ods`), `.csv` / `.tsv`, Apple iWork (`.pages` / `.key` / `.numbers`), and common images.
- **Built-in conversion & zero-Python 3-OS OCR**:
  - Office, rich-text, spreadsheet, and image files convert automatically into layout-preserving PDFs via built-in parsers and Electron headless printing, with magic-byte sniffing to recover misnamed extensions.
  - `MD` / `TXT` automatically merges tiny fragments and splits oversized blocks along sentence boundaries; `EPUB` extracts chapters strictly in OPF `spine` order.
  - `PDF` extracts coordinates, font sizes, bold weights, and layout roles (including vector table cell locking) while skipping math formulas, page numbers, and running headers/footers. Scanned pages and embedded diagram labels use zero-Python OS-native OCR (**macOS** native Swift **Vision OCR**, **Windows 10/11** native **WinRT OCR**, and **Linux** / fallback **Tesseract + Poppler**), paired with conservative scan auto-deskew and manual page rotation.
- **Resilient translation & caching pipeline**: Builds the full-document profile and glossary first, batches in-figure short labels per page, then translates body paragraphs with live local persistence; `v1.0.3` adds prompt-prefix & local lookup caching, automatic retry on transient failures, checkpoint resume, single-paragraph retranslation, and PDF layout rebuild.

### 2. In-Situ PDF Typesetting & Dual-Pane Study
- **Three PDF view modes & crisp smooth interaction**: Default **side-by-side dual pane** (original PDF left, in-situ translation right) with one-click toggle to single-pane in-situ or original PDF; `v1.0.3` adds zero-lag zoom, hardened fast dual-pane scroll sync, Windows HiDPI PDF supersampling, and click-to-highlight linkage.
- **Six-level adaptive in-situ typesetter**: Combines real Canvas 2D text width measurement and same-page obstacle detection, stepping cleanly through `fit → tight line-height → shrink font → expand down → expand right → min floor` to eliminate overlaps and awkward line breaks.
- **Local canvas background sampling**: Samples 32 perimeter RGBA pixels outside each English box with quantized mode clustering to ignore ink strokes and borders, restoring tinted cards, colored heatmap cells, and dark figure banners with automatic high-contrast text ink.
- **Dual-pane reading for flowing documents**: Side-by-side layout with smooth paragraph-anchor sync scrolling, **sentence-level linked highlighting** (gracefully falling back to paragraph level when per-sentence spans are absent), hover retranslation, and persisted reading position.

### 3. Selection Ask AI & 3-Tier Contextual Lookup
- **Selection Ask float**: Highlight any original or translated span in standard documents or PDFs (including text and OCR layers) to summon a draggable, resizable Q&A float preloaded with document summary, domain glossary, and **full-page (including cross-page) context**, supporting multi-turn follow-ups.
- **3-tier contextual word lookup**:
  - Triggers: double-click, `Alt+Click` (`Option+Click` on macOS), macOS trackpad Force Click, PDF bottom word tray, or top-bar quick lookup.
  - Resolution chain: `Local fallback dictionary` → `Wordbook cache` → `Context-aware LLM definition with source sentence`.
  - Looked-up terms archive automatically into the folder-bound wordbook with source paper attribution.

### 4. AI Knowledge Base Assistant & Stateful Guided Reading
- **Three knowledge scopes**: Switch between **Current Document / Selected Folder / Entire Library**, backed by bilingual token + 2-gram retrieval and explicit paragraph/page addressing (`§N` / `p.N`), with clickable source citations.
- **Dual streaming modes**: Toggle between **Quick Q&A** and structured section-by-section **Guided Reading** over SSE, with abort and retry support.
- **Stateful Markdown progress**: Automatically persists covered sections, open questions, next resume point, and dialogue logs into local Markdown files so you can pick up long papers across sessions.

### 5. Folder-Bound Wordbooks & Persistent Flashcards
- **Folder-bound custom wordbooks**: Bind each custom wordbook to one or more shelf folders (moving a document updates its wordbook automatically); supports manual entry, editing, and one-click AI completion for phonetics, meanings, and example sentences.
- **Multi-facet search & export**: Filter by keyword, folder, source paper, or mastery status, and export cleanly to **CSV**, **Markdown**, **Anki**, or **Obsidian**.
- **Spaced keyboard flashcard review**: Four-tier recall grading (`1/← Again`, `2 Hard`, `3/→ Good`, `4 Easy`) that persists mastery state, review count, and schedule locally with full keyboard control.

### 6. Library Shelf & Editorial Reading Themes
- **Focused shelf management**: Create, rename, and organize folders, search documents, monitor live import/translation progress, and drag-and-drop or multi-select batch move papers.
- **Three paper-inspired themes**: **Xuan Paper** (warm ivory daylight), **Parchment** (soft sepia), and **Ink Night** (deep charcoal dark), with serif/sans toggle, 14–22px font slider, three line-height presets, and live bilingual typography preview.

---

## Platform Support Matrix

Core logic is implemented in TypeScript with native prebuilt installers across all three desktop platforms:

| Capability | macOS (Apple Silicon / Intel) | Windows (x64) | Linux (x64) |
| :--- | :---: | :---: | :---: |
| Prebuilt Installers | `.dmg` (`arm64` / `x64`) | NSIS `.exe` (`x64`) | `.AppImage` (`x64`) |
| Window Chrome & Theme Sync | Hidden title bar with inset traffic lights + native dark sync | Native `titleBarOverlay` matched to all 3 themes | Native title bar + hidden menu bar + native dark sync |
| Dual-Pane & In-Situ PDF | Yes | Yes | Yes |
| Scanned PDF / Figure OCR | Native Vision (Tesseract fallback) | Native WinRT OCR (Tesseract fallback) | Tesseract + `pdftoppm` (optional) |
| Contextual Lookup Triggers | Double-click / Option+Click / Force Click / Word Tray / Quick Input | Double-click / Alt+Click / Word Tray / Quick Input | Double-click / Alt+Click / Word Tray / Quick Input |
| Encrypted API Key Storage | Electron `safeStorage` (Keychain)<sup>*</sup> | Electron `safeStorage` (DPAPI)<sup>*</sup> | Electron `safeStorage` (Secret Service / KWallet)<sup>*</sup> |
| System Proxy & Local Export | Inherits OS proxy + native Save dialog | Inherits OS proxy + native Save dialog | Inherits OS proxy + native Save dialog |
| Automatic Update Checks | Architecture match + installer download | Architecture match + installer download | Architecture match + auto `+x` |

> <sup>*</sup> Unsigned macOS builds automatically skip Keychain (preventing repeated OS password prompts across updates) and fall back to a `0600`-restricted local file; Linux desktops without an active keyring fall back gracefully with an explicit notice in Settings. Signed builds enable Keychain automatically.

---

## Installation & Quick Start

### 1. Download Prebuilt Installers (Recommended)

Download the latest official release (`v1.0.5`) for your OS and CPU architecture from **[GitHub Releases](https://github.com/fengfuwan/insitu/releases/latest)** or the **[official download page](https://fengfuwan.com/en/products/insitu/#download)** (accompanied by `SHA256SUMS.txt`):

| Platform & Architecture | Installer Filename |
| :--- | :--- |
| macOS (Apple Silicon / M-series) | `insitu-<version>-mac-arm64.dmg` |
| macOS (Intel) | `insitu-<version>-mac-x64.dmg` |
| Windows (x64) | `insitu-<version>-win-x64.exe` |
| Linux (x64) | `insitu-<version>-linux-x86_64.AppImage` |

<details>
<summary><strong>First-launch notice (unsigned independent builds)</strong></summary>

- **macOS**: After dragging the app into `/Applications`, if macOS warns about an unverified developer, open **System Settings → Privacy & Security → Open Anyway**, or clear quarantine once in Terminal:
  ```bash
  xattr -cr "/Applications/原页.app"
  ```
- **Windows**: In Windows Defender SmartScreen, click **More info → Run anyway**.
- **Linux**: Grant executable permission and launch directly:
  ```bash
  chmod +x insitu-*-linux-x86_64.AppImage
  ./insitu-*-linux-x86_64.AppImage
  ```

</details>

### 2. Enable AI Translation & Study Assistant (Two Options)

- **Option A — Official Managed Cloud Credits (Zero API Key Setup)**:
  - Open the app, click **Sign in for 300 free credits** (or open **Settings → Account & Credits**), and sign in with email verification to receive **300 trial credits** (~30K English words, valid 3 days, first sign-in per device). Optional pay-as-you-go packs are available via Alipay (paid credits never expire and permanently unlock official multi-format bilingual export).
- **Option B — Open-Source BYOK (Any OpenAI-Compatible API, Free Forever)**:
  1. Switch to **Open-Source BYOK** in **Settings → Account & Credits**, then open **Settings → AI Models & Translation**.
  2. Pick a built-in preset (DeepSeek, OpenAI, OpenRouter, SiliconFlow, Zhipu GLM, Moonshot Kimi, Alibaba Qwen, local Ollama, or LM Studio) or enter any OpenAI-compatible **Base URL**, **Model**, and **API Key**, save, and click **Test Connection**.

Return to the **Shelf** and drop in `.pdf`, `.epub`, `.md`, `.txt`, or any of the 20 supported formats to begin reading.

### 3. Automatic Updates

Insitu provides three update modes (configurable anytime under **Settings → Client Updates**):

- **Auto download & install**: Silently downloads and verifies `SHA256SUMS.txt` in the background, installing automatically on quit (or immediately via the header button).
- **Auto download, manual install** (default): Silently downloads and verifies the installer in the background, then lights up a **Restart to Update** button in the top bar for you to apply at will.
- **Manual only**: Disables background checks and downloads; fetches updates only when you click check/update.

Official website builds and GitHub Releases builds use separate release channels: GitHub Releases installers always pull updates from GitHub Releases, while official website installers pull updates from the official release channel over HTTPS, with mandatory `SHA256SUMS.txt` verification on every channel.

---

## Keyboard Shortcuts

| Context | Action / Shortcut | Description |
| :--- | :--- | :--- |
| **Flowing Docs** | Left pane **Double-click** or `Alt+Click` (`Option+Click` on macOS) | Trigger 3-tier contextual lookup and save to wordbook |
| **Flowing Docs** | Left pane trackpad **Force Click** (macOS) | Instant contextual lookup on English word |
| **Flowing Docs** | Select source sentence / click translated sentence | Bidirectional sentence-level highlight |
| **PDF Reader** | Click any paragraph box | Open bottom English word tray for single-click lookup |
| **Global Reader** | Select any original or translated text | Pop up action bar to **Ask AI** or copy |
| **Reader Overlays** | `Esc` | Dismiss lookup popover / quick lookup / typography / Selection Ask |
| **Shelf Batch Mode** | `⌘A` / `Ctrl+A` · `Esc` | Select all visible documents / exit multi-select or close dialog |
| **Flashcard Review** | `Space` or `Enter` | Flip current flashcard |
| **Flashcard Review** | `→` / `←` / `Esc` | Mark mastered / requeue (+3 cards) / exit review |
| **AI Composer** | `Enter` / `Shift+Enter` | Send message (IME-safe) / insert newline |

---

## Local Data & Privacy

> **Independent Runtime Audit ([BYOAIK Runtime Verified ✓](https://www.byoaik.com/tools/insitu/))**: On `2026-12-31`, BYOAIK executed two live runtime network probes against `Insitu v1.0.5` ([raw probe log `observations/insitu.json`](https://github.com/ShekharBhardwaj/byoaik-probe/blob/main/observations/insitu.json)) and awarded **Grade A (`90/100` key handling · `97/100` verifiability)**, confirming the API key went exclusively to the configured provider (`api.openai.com`) with zero analytics or telemetry hosts contacted.

All user files stay locally inside Electron's `userData` directory in transparent, easy-to-backup plain formats:

| OS | Default Data Directory |
| :--- | :--- |
| **macOS** | `~/Library/Application Support/insitu/` |
| **Windows** | `%APPDATA%\insitu\` |
| **Linux** | `~/.config/insitu/` |

```text
insitu/
├── settings.json                       # LLM configuration & encrypted API keys
└── data/
    ├── docs/{docId}.json               # Document metadata, profile & glossary, bilingual pairs, progress
    ├── folders.json                    # Shelf folders
    ├── words.json                      # Vocabulary entries & flashcard mastery history
    ├── wordbooks.json                  # Custom wordbooks & folder bindings
    └── .doc-tutor/
        ├── 进度-{docId}.md             # Per-document doc-tutor progress (covered / questions / next start)
        ├── 进度.md                     # Global doc-tutor progress
        └── sessions/{scopeKey}.json    # Scoped AI assistant chat history
```

---

## Local Development & Build

### Prerequisites
- **Node.js 22+** and **npm**
- **macOS scanned PDF OCR (optional)**: Xcode Command Line Tools (`swiftc`)

### Development & Verification

```bash
npm install
npm run dev                           # Launch Electron + Vite dev server
npm run typecheck                     # Main/preload + renderer type checks
npm run test:smoke                    # Run all smoke tests
npm run build                         # Build out/ bundles
```

### Multi-Platform Packaging

```bash
npm run build:mac                     # macOS dmg (arm64 + x64)
npm run build:win                     # Windows NSIS installer (x64)
npm run build:linux                   # Linux AppImage (x64)
npm run build:all                     # Package all three platforms
```

---

## Contributing

Issues and pull requests are welcome:

1. Fork this repository and create a feature branch from `main` (e.g. `feat/your-feature`).
2. Add or update `tests/smoke/*.smoke.ts` whenever modifying core parsing, layout, updater, or storage logic.
3. Verify `npm run typecheck`, `npm run test:smoke`, and `npm run build` all pass before submitting a clear, concise PR.

Licensed under [Apache-2.0](./LICENSE). Published by [Half Studio](https://fengfuwan.com/en/studio/).
