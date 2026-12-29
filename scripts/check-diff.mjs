import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { basename, extname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const CODE_EXTENSIONS = new Set(['.ts', '.tsx', '.vue', '.js', '.mjs', '.css', '.html', '.md', '.py', '.sh'])
const STATIC_SMOKE_ALLOWLIST = new Set([
  'app-icon.smoke.ts',
  'copy-hygiene.smoke.ts',
  'icon-registry.smoke.ts',
  'ipc.smoke.ts',
  'motion.smoke.ts',
  'scoped-css.smoke.ts'
])

const CLEAN_IPC_DEAD_FALLBACK_RE = /\bcleanIpcError\s*\([^)]*\)\s*(?:\|\||\?\?)/
const CHINESE_ERROR_REGEX_RE =
  /\/[^/\n]*(?:积分不足|未配置|鉴权失败|认证失败|接口地址无效|待确认|确认中|勿重复下单|重试恢复|账号与积分)[^/\n]*\/[a-z]*\.test\s*\(/
const CHINESE_ERROR_PREFIX_RE = /\.startsWith\(\s*['"]AI 模型未配置/
const SMOKE_READ_CALL_RE = /^(?!\s*\/\/)[^'"`]*\breadFileSync\s*\(/
const SMOKE_SRC_REF_RE = /['"]src\/|['"]src['"]|\.vue['"`]/

function parseNumstat(output) {
  const stats = new Map()
  for (const rawLine of output.split('\n')) {
    const line = rawLine.trim()
    if (!line) continue
    const parts = line.split('\t')
    if (parts.length < 3 || parts[0] === '-' || parts[1] === '-') continue
    const added = Number(parts[0])
    const deleted = Number(parts[1])
    const file = parts.slice(2).join('\t')
    if (Number.isFinite(added) && Number.isFinite(deleted)) {
      stats.set(file, { added, deleted })
    }
  }
  return stats
}

function checkAddedLine(file, lineNo, text, errors, smokeState) {
  const isSrcCode =
    (file.startsWith('src/') || file.startsWith('scripts/github-overlay/src/')) &&
    (file.endsWith('.ts') || file.endsWith('.vue'))

  if (isSrcCode) {
    if (CLEAN_IPC_DEAD_FALLBACK_RE.test(text)) {
      errors.push(`${file}:${lineNo}: cleanIpcError 永不返回空串，请通过第二参数传入 fallback，勿使用 || / ?? 死分支`)
    }
    if (CHINESE_ERROR_REGEX_RE.test(text) || CHINESE_ERROR_PREFIX_RE.test(text)) {
      errors.push(`${file}:${lineNo}: 禁止用中文报错文案正则或前缀驱动控制流，请使用 @shared/appErrors 的结构化 AppErrorCode`)
    }
  }

  if (
    file.startsWith('tests/smoke/') &&
    file.endsWith('.smoke.ts') &&
    !STATIC_SMOKE_ALLOWLIST.has(basename(file))
  ) {
    if (SMOKE_READ_CALL_RE.test(text)) {
      if (SMOKE_SRC_REF_RE.test(text)) {
        errors.push(`${file}:${lineNo}: 非专项静态检查套件禁止在冒烟测试中用 readFileSync 匹配源码字面量，请改为测试真实行为`)
        smokeState.pendingReadLine = 0
      } else {
        smokeState.pendingReadLine = text.includes(')') ? 0 : lineNo
      }
    } else if (smokeState.pendingReadLine > 0) {
      if (lineNo - smokeState.pendingReadLine <= 3 && SMOKE_SRC_REF_RE.test(text)) {
        errors.push(`${file}:${smokeState.pendingReadLine}: 非专项静态检查套件禁止在冒烟测试中用 readFileSync 匹配源码字面量，请改为测试真实行为`)
        smokeState.pendingReadLine = 0
      } else if (text.includes(')') || lineNo - smokeState.pendingReadLine > 3) {
        smokeState.pendingReadLine = 0
      }
    }
  }
}

export function analyzeDiff({ fullNumstat, ignoreWsNumstat, unifiedDiff, untrackedFiles = [] }) {
  const errors = []
  const warnings = []
  const fullStats = parseNumstat(fullNumstat)
  const ignoreWsStats = parseNumstat(ignoreWsNumstat)

  let meaningfulFiles = 0
  let meaningfulLines = 0

  for (const [file, full] of fullStats) {
    const nonWs = ignoreWsStats.get(file) ?? { added: 0, deleted: 0 }
    const totalChanged = full.added + full.deleted
    const nonWsChanged = nonWs.added + nonWs.deleted
    if (nonWsChanged > 0) {
      meaningfulFiles++
      meaningfulLines += nonWsChanged
    }
    if (!CODE_EXTENSIONS.has(extname(file))) continue
    // 仅针对既有文件的改动检测纯空白/缩进噪声（纯新增或纯删除文件不计入）
    if (full.added === 0 || full.deleted === 0) continue
    const wsOnly = Math.max(0, totalChanged - nonWsChanged)
    if ((wsOnly >= 20 && wsOnly / totalChanged >= 0.3) || wsOnly >= 40) {
      errors.push(`${file}: 含 ${wsOnly} 行纯空白/缩进改动（总 diff ${totalChanged} 行），请还原无关格式化 diff`)
    }
  }

  let currentFile = ''
  let currentLine = 0
  let smokeState = { pendingReadLine: 0 }
  for (const rawLine of unifiedDiff.split('\n')) {
    if (rawLine.startsWith('+++ b/')) {
      currentFile = rawLine.slice(6).trim()
      currentLine = 0
      smokeState = { pendingReadLine: 0 }
      continue
    }
    if (rawLine.startsWith('+++ /dev/null')) {
      currentFile = ''
      smokeState = { pendingReadLine: 0 }
      continue
    }
    const hunk = rawLine.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/)
    if (hunk) {
      currentLine = Number(hunk[1])
      smokeState = { pendingReadLine: 0 }
      continue
    }
    if (!currentFile || rawLine.startsWith('diff --git ') || rawLine.startsWith('--- ')) continue
    if (rawLine.startsWith('+')) {
      checkAddedLine(currentFile, currentLine, rawLine.slice(1), errors, smokeState)
      currentLine++
    } else if (!rawLine.startsWith('-')) {
      currentLine++
    }
  }

  for (const entry of untrackedFiles) {
    const lines = entry.content.split('\n')
    const fileSmokeState = { pendingReadLine: 0 }
    meaningfulFiles++
    meaningfulLines += lines.length
    for (let i = 0; i < lines.length; i++) {
      checkAddedLine(entry.file, i + 1, lines[i], errors, fileSmokeState)
    }
  }

  if (meaningfulFiles > 15 || meaningfulLines > 800) {
    warnings.push(
      `当前改动规模较大（${meaningfulFiles} 个文件，${meaningfulLines} 行有效变更），推送前请确认单 PR 聚焦单一主题并复核 Anti-bloat 清单`
    )
  }

  return { errors, warnings, meaningfulFiles, meaningfulLines }
}

function runGit(args) {
  return execFileSync('git', args, { encoding: 'utf-8', maxBuffer: 20 * 1024 * 1024 })
}

function resolveBaseCommit(explicitBase) {
  const candidates = explicitBase ? [explicitBase] : ['origin/main', 'main', 'HEAD']
  for (const ref of candidates) {
    try {
      const target = ref === 'HEAD' ? 'HEAD' : runGit(['merge-base', ref, 'HEAD']).trim()
      if (target) return { ref, commit: target }
    } catch {
      // 尝试下一个可用基准引用
    }
  }
  throw new Error('无法解析 git 对比基准，请通过 --base <ref> 指定')
}

function main() {
  const baseIdx = process.argv.indexOf('--base')
  const explicitBase = baseIdx >= 0 ? process.argv[baseIdx + 1] : undefined
  const { ref, commit } = resolveBaseCommit(explicitBase)

  const fullNumstat = runGit(['diff', '--no-renames', '--numstat', commit])
  const ignoreWsNumstat = runGit(['diff', '--no-renames', '-w', '--numstat', commit])
  const unifiedDiff = runGit(['diff', '--no-renames', '--unified=0', commit])
  const untrackedPaths = runGit(['ls-files', '--others', '--exclude-standard'])
    .split('\n')
    .map((line) => line.trim())
    .filter((file) => file && CODE_EXTENSIONS.has(extname(file)))
  const untrackedFiles = untrackedPaths.map((file) => ({
    file,
    content: readFileSync(file, 'utf-8')
  }))

  const result = analyzeDiff({ fullNumstat, ignoreWsNumstat, unifiedDiff, untrackedFiles })
  for (const warn of result.warnings) {
    console.warn(`WARN: ${warn}`)
  }
  if (result.errors.length > 0) {
    for (const err of result.errors) {
      console.error(`FAIL: ${err}`)
    }
    console.error(`\n✗ diff 自检未通过（基准 ${ref}）：发现 ${result.errors.length} 项反膨胀/格式噪声问题`)
    process.exit(1)
  }
  console.log(
    `✓ diff 自检通过（基准 ${ref}：${result.meaningfulFiles} 个文件，${result.meaningfulLines} 行有效变更）`
  )
}

if (
  process.argv[1] &&
  basename(process.argv[1]) === 'check-diff.mjs' &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main()
}
