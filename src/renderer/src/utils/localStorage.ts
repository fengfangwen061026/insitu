/**
 * 读取带旧键自动迁移的 localStorage 值：
 * 优先读取新键；若缺失则回退旧键，并原地迁入新键后清理旧键。
 */
export function readMigratedLocalStorage(
  key: string,
  legacyKey: string,
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null =
    typeof window !== 'undefined' ? window.localStorage : null
): string | null {
  if (!storage) return null
  const current = storage.getItem(key)
  if (current !== null) return current
  const legacy = storage.getItem(legacyKey)
  if (legacy === null) return null
  try {
    storage.setItem(key, legacy)
    storage.removeItem(legacyKey)
  } catch {
    // 忽略受限存储写失败，仍返回已读出的旧值
  }
  return legacy
}
