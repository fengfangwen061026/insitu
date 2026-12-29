import { build, stop } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const appDir = resolve(import.meta.dirname, '..')
const smokeDir = join(appDir, 'tests', 'smoke')
const electronStub = join(appDir, 'tests', 'helpers', 'electron-stub.mjs')
const suffix = '.smoke.ts'

const suites = readdirSync(smokeDir)
  .filter((file) => file.endsWith(suffix))
  .sort()
  .map((file) => ({
    name: file.slice(0, -suffix.length),
    entry: join(smokeDir, file),
    outName: `${file.slice(0, -'.ts'.length)}.mjs`
  }))

const suiteByName = new Map(suites.map((s) => [s.name, s]))
const requested = process.argv.slice(2)
const unknown = requested.filter((name) => !suiteByName.has(name))

if (unknown.length > 0) {
  console.error(`未知冒烟测试：${unknown.join(', ')}。可选：${suites.map((s) => s.name).join(', ')}`)
  process.exit(1)
}

const targets = requested.length > 0
  ? [...new Set(requested)].map((name) => suiteByName.get(name))
  : suites

if (targets.length === 0) {
  console.error(`未在 ${smokeDir} 找到任何 *${suffix} 文件`)
  process.exit(1)
}

const bundleOutDir = mkdtempSync(join(tmpdir(), 'bilingual-reader-smoke-'))
try {
  // 直接调用 esbuild Node API，避免 Windows Node 22 下 execFileSync 执行 .cmd 报 EINVAL
  await build({
    entryPoints: targets.map((s) => s.entry),
    bundle: true,
    platform: 'node',
    format: 'esm',
    tsconfig: join(appDir, 'tsconfig.node.json'),
    alias: {
      electron: electronStub,
      '@renderer': join(appDir, 'src', 'renderer', 'src')
    },
    outdir: bundleOutDir,
    outExtension: { '.js': '.mjs' },
    absWorkingDir: appDir,
    logLevel: 'info'
  })

  for (const suite of targets) {
    console.log(`\n=== [smoke:${suite.name}] ===`)
    execFileSync(process.execPath, [join(bundleOutDir, suite.outName)], {
      cwd: appDir,
      stdio: 'inherit'
    })
  }

  if (requested.length === 0 && existsSync(join(appDir, 'cloud', 'package.json'))) {
    console.log('\n=== [cloud:test] ===')
    execFileSync('npm', ['test'], {
      cwd: join(appDir, 'cloud'),
      stdio: 'inherit',
      shell: process.platform === 'win32'
    })
  }
} finally {
  await stop()
  rmSync(bundleOutDir, { recursive: true, force: true })
}

console.log(`\n✓ 全部 ${targets.length} 组冒烟测试通过：${targets.map((s) => s.name).join(', ')}`)
