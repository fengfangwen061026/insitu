// 冒烟测试：按域拆分后的 AppIcon 图标注册表完整性与全仓库静态图标名引用校验
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { ACTION_ICONS } from '../../src/renderer/src/components/icons/actions.ts'
import { ICON_REGISTRY } from '../../src/renderer/src/components/icons/index.ts'
import { NAVIGATION_ICONS } from '../../src/renderer/src/components/icons/navigation.ts'
import { READER_AND_THEME_ICONS } from '../../src/renderer/src/components/icons/readerAndTheme.ts'

function collectVueFiles(dir: string): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...collectVueFiles(full))
    else if (entry.isFile() && entry.name.endsWith('.vue')) out.push(full)
  }
  return out
}

// 1. 子域注册表无重名覆盖，全部图标均为非空有效 SVG 原语
const navKeys = Object.keys(NAVIGATION_ICONS)
const actionKeys = Object.keys(ACTION_ICONS)
const readerKeys = Object.keys(READER_AND_THEME_ICONS)
const totalSubKeys = navKeys.length + actionKeys.length + readerKeys.length
const registryKeys = Object.keys(ICON_REGISTRY)
assert.equal(registryKeys.length, totalSubKeys, 'domain icon registries must not have duplicate keys')
assert.ok(registryKeys.length >= 50, `expected >= 50 registered icons, got ${registryKeys.length}`)

for (const [name, shapes] of Object.entries(ICON_REGISTRY)) {
  assert.ok(shapes.length > 0, `icon "${name}" must have at least one SVG primitive`)
  for (const shape of shapes) {
    if (shape.tag === 'path') {
      assert.ok(shape.d.trim().length > 0, `icon "${name}" path must have non-empty d`)
    } else if (shape.tag === 'circle') {
      assert.ok(shape.r > 0, `icon "${name}" circle must have positive radius`)
    } else if (shape.tag === 'rect') {
      assert.ok(shape.width > 0 && shape.height > 0, `icon "${name}" rect must have positive dimensions`)
    } else if (shape.tag === 'polygon') {
      assert.ok(shape.points.trim().length > 0, `icon "${name}" polygon must have non-empty points`)
    }
  }
}

// 2. AppIcon.vue 保持在 components/ 根路径并复用 ICON_REGISTRY（确保 GitHub overlay 稳定）
const root = process.cwd()
const appIconPath = join(root, 'src', 'renderer', 'src', 'components', 'AppIcon.vue')
assert.equal(existsSync(appIconPath), true, 'AppIcon.vue must stay at components root')
const appIconSrc = readFileSync(appIconPath, 'utf-8')
assert.match(appIconSrc, /ICON_REGISTRY/)
assert.match(appIconSrc, /export type \{ IconName \}/)

// 3. 扫描主仓与 github-overlay 全部 .vue 模板中的静态 <AppIcon name="..." /> 引用（动态 :name 由 vue-tsc 强类型校验）
const vueFiles = [
  ...collectVueFiles(join(root, 'src', 'renderer', 'src')),
  ...collectVueFiles(join(root, 'scripts', 'github-overlay', 'src', 'renderer', 'src'))
]
let checkedRefs = 0
for (const file of vueFiles) {
  const content = readFileSync(file, 'utf-8')
  for (const match of content.matchAll(/<AppIcon\b[^>]*\s+name="([^"]+)"/g)) {
    const iconName = match[1]
    assert.ok(
      iconName in ICON_REGISTRY,
      `${relative(root, file)} references unregistered icon "${iconName}"`
    )
    checkedRefs++
  }
}
assert.ok(checkedRefs > 40, `expected > 40 static AppIcon usages checked, got ${checkedRefs}`)

console.log(`ALL ICON REGISTRY SMOKE TESTS PASSED (${registryKeys.length} icons, ${checkedRefs} template refs)`)
