// 冒烟测试：主进程按域拆分后的 IPC 注册完整性、无重复通道以及与 preload 通道一致性
import { ipcMain } from 'electron'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { registerIpc } from '../../src/main/ipc/index.ts'

const assert = (cond: boolean, msg: string): void => {
  if (!cond) {
    console.error('FAIL:', msg)
    process.exit(1)
  }
  console.log('PASS:', msg)
}

const stubIpcMain = ipcMain as unknown as {
  _handlers: Map<string, (...args: unknown[]) => unknown>
  removeHandler: (channel: string) => void
}

registerIpc()
const registered = new Set(stubIpcMain._handlers.keys())
assert(registered.size > 0, `registers main IPC handlers (${registered.size} channels)`)

const preloadDir = join(process.cwd(), 'src', 'preload')
const preloadChannels = new Set<string>()
for (const file of readdirSync(preloadDir)) {
  if (!file.endsWith('.ts')) continue
  const preloadSrc = readFileSync(join(preloadDir, file), 'utf-8')
  for (const match of preloadSrc.matchAll(/ipcRenderer\.invoke\(\s*['"]([^'"]+)['"]/g)) {
    preloadChannels.add(match[1])
  }
}
assert(preloadChannels.size > 0, `extracts preload invoke channels (${preloadChannels.size} channels)`)

const missingInMain = [...preloadChannels].filter((ch) => !registered.has(ch))
const unusedInPreload = [...registered].filter((ch) => !preloadChannels.has(ch))

assert(missingInMain.length === 0, `every preload channel has a main handler (missing: ${missingInMain.join(', ') || 'none'})`)
assert(unusedInPreload.length === 0, `no orphaned main IPC handlers (unused: ${unusedInPreload.join(', ') || 'none'})`)

let duplicateThrew = false
try {
  registerIpc()
} catch {
  duplicateThrew = true
}
assert(duplicateThrew, 'rejects duplicate IPC channel registration')

// 校验 docs:rotatePdfPage 通道参数合法性（docId、页码、0/90/180/270 枚举）
const rotateHandler = stubIpcMain._handlers.get('docs:rotatePdfPage')
assert(typeof rotateHandler === 'function', 'registers docs:rotatePdfPage handler')

const expectThrows = async (fn: () => unknown, label: string): Promise<void> => {
  let threw = false
  try {
    await fn()
  } catch {
    threw = true
  }
  assert(threw, label)
}

await expectThrows(
  () => rotateHandler!({}, { docId: '../bad', page: 1, rotation: 90 }),
  'docs:rotatePdfPage rejects invalid docId'
)
await expectThrows(
  () => rotateHandler!({}, { docId: 'doc_1', page: 0, rotation: 90 }),
  'docs:rotatePdfPage rejects page <= 0'
)
await expectThrows(
  () => rotateHandler!({}, { docId: 'doc_1', page: 1, rotation: 45 }),
  'docs:rotatePdfPage rejects non-cardinal rotation angle (45)'
)
await expectThrows(
  () => rotateHandler!({}, { docId: 'doc_1', page: 1, rotation: '90' }),
  'docs:rotatePdfPage rejects string rotation angle'
)

for (const ch of registered) {
  stubIpcMain.removeHandler(ch)
}

console.log('\nALL IPC SMOKE TESTS PASSED')
