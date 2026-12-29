// 冒烟测试：防止 Vue <style scoped> 中误用 :global(ancestor) .child 导致样式泄漏到 :root
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

const assert = (cond: boolean, msg: string): void => {
  if (!cond) {
    console.error('FAIL:', msg)
    process.exit(1)
  }
  console.log('PASS:', msg)
}

function collectVueFiles(dir: string): string[] {
  const result: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      result.push(...collectVueFiles(full))
    } else if (entry.isFile() && entry.name.endsWith('.vue')) {
      result.push(full)
    }
  }
  return result
}

const repoRoot = process.cwd()
const rendererSrc = join(repoRoot, 'src', 'renderer', 'src')
const vueFiles = collectVueFiles(rendererSrc)
assert(vueFiles.length > 0, `found ${vueFiles.length} Vue SFC files under src/renderer/src`)

// 1. 禁止任何 Vue <style scoped> 块在 :global(...) 后接本地子选择器（@vue/compiler-sfc 会裁掉后续子选择器并泄漏到全局祖先）
const badGlobalRules: string[] = []
for (const file of vueFiles) {
  const source = readFileSync(file, 'utf-8')
  for (const match of source.matchAll(/<style\b[^>]*\bscoped\b[^>]*>([\s\S]*?)<\/style>/gi)) {
    const css = match[1]
    if (/:global\([^)]+\)\s*[^\s,{]+/.test(css)) {
      badGlobalRules.push(relative(repoRoot, file))
    }
  }
}
assert(
  badGlobalRules.length === 0,
  badGlobalRules.length === 0
    ? 'no Vue <style scoped> block combines :global(...) with a trailing local selector'
    : `found broken :global(...) scoped selector in: ${badGlobalRules.join(', ')}`
)

// 2. 校验 main.css 主题变量定义（PDF 护眼滤镜与导览遮罩色仅通过 CSS 变量传递，不把 filter/fill 施加到 :root）
const mainCss = readFileSync(join(rendererSrc, 'styles', 'main.css'), 'utf-8')
assert(mainCss.includes('--pdf-surface-filter: none;'), 'main.css defines default --pdf-surface-filter on :root')
assert(
  /:root\[data-theme='ink'\]\[data-pdf-dark='dim'\]\s*\{[^}]*--pdf-surface-filter:\s*brightness\(0\.84\)\s+contrast\(0\.95\);/.test(
    mainCss
  ),
  'main.css defines dim --pdf-surface-filter token for ink theme'
)
assert(
  /:root\[data-theme='ink'\]\[data-pdf-dark='invert'\]\s*\{[^}]*--pdf-surface-filter:\s*invert\(0\.88\)\s+hue-rotate\(180deg\);/.test(
    mainCss
  ),
  'main.css defines invert --pdf-surface-filter token for ink theme'
)
assert(
  mainCss.includes('--tour-backdrop-fill: rgba(20, 18, 15, 0.56);') &&
    mainCss.includes('--tour-backdrop-fill: rgba(0, 0, 0, 0.72);'),
  'main.css defines light and ink --tour-backdrop-fill tokens'
)

// 3. 校验 PdfInplacePage.vue 与 FirstRunTour.vue 正确消费对应 CSS 变量
const pdfPageVue = readFileSync(join(rendererSrc, 'components', 'pdf', 'PdfInplacePage.vue'), 'utf-8')
assert(
  /\.pdf-surface\s*\{[^}]*filter:\s*var\(--pdf-surface-filter,\s*none\);/.test(pdfPageVue),
  'PdfInplacePage.vue applies var(--pdf-surface-filter, none) directly to .pdf-surface'
)

const tourVue = readFileSync(join(rendererSrc, 'components', 'onboarding', 'FirstRunTour.vue'), 'utf-8')
assert(
  /\.tour-backdrop-fill\s*\{[^}]*fill:\s*var\(--tour-backdrop-fill,\s*rgba\(20,\s*18,\s*15,\s*0\.56\)\);/.test(
    tourVue
  ),
  'FirstRunTour.vue applies var(--tour-backdrop-fill) directly to .tour-backdrop-fill'
)

// 4. 校验三套纸色主题（宣纸 / 羊皮 / 墨夜）统一采用焦赭暖棕品牌强调色，不再回退至旧版蓝色系
assert(
  /:root,\s*:root\[data-theme='paper'\]\s*\{[^}]*--accent:\s*#8b4a2b;/.test(mainCss),
  'main.css paper theme uses warm terracotta accent (#8b4a2b)'
)
assert(
  /:root\[data-theme='sepia'\]\s*\{[^}]*--accent:\s*#8b4a2b;/.test(mainCss),
  'main.css sepia theme uses warm terracotta accent (#8b4a2b)'
)
assert(
  /:root\[data-theme='ink'\]\s*\{[^}]*--accent:\s*#cf9168;/.test(mainCss),
  'main.css ink theme uses warm bronze accent (#cf9168)'
)
assert(
  !mainCss.includes('#2b4c7e') && !mainCss.includes('#7ca3dc') && !pdfPageVue.includes('#2b4c7e'),
  'main.css and PdfInplacePage.vue no longer contain legacy indigo/steel-blue accents'
)

const prefsStoreSource = readFileSync(join(rendererSrc, 'stores', 'preferences.ts'), 'utf-8')
assert(
  !prefsStoreSource.includes('#2B4C7E') &&
    !prefsStoreSource.includes('#7CA3DC') &&
    prefsStoreSource.includes("accent: '#8B4A2B'") &&
    prefsStoreSource.includes("accent: '#CF9168'"),
  'THEME_META accents align with unified warm brown palette across paper/sepia/ink'
)

// 5. 校验 Windows 平台默认中文字体回落避免 SimSun，并恢复 ClearType 原生文本渲染
const win32Block = mainCss.match(/:root\[data-platform='win32'\]\s*\{([^}]*)\}/)?.[1] ?? ''
const win32ZhSerif = win32Block.match(/--font-zh-serif:\s*([^;]+);/)?.[1] ?? ''
assert(
  win32ZhSerif.includes("'Microsoft YaHei UI'") &&
    win32ZhSerif.includes("'Microsoft YaHei'") &&
    !win32ZhSerif.includes('SimSun'),
  'main.css Windows --font-zh-serif falls back to Microsoft YaHei instead of SimSun'
)
assert(
  /:root\[data-platform='win32'\]\s+body\s*\{[^}]*-webkit-font-smoothing:\s*auto;[^}]*text-rendering:\s*auto;/.test(
    mainCss
  ),
  'main.css preserves native DirectWrite ClearType text rendering on Windows'
)

console.log('\nALL SCOPED CSS SMOKE TESTS PASSED')
