import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import { encodeIpcError } from '@shared/appErrors'
import type { PdfPageRotation } from '@shared/types'

/** IPC 边界的轻量运行时校验，防止不可信 renderer 参数进入存储层。 */
export function requireRecord(value: unknown, label = '参数'): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label}格式无效`)
  return value as Record<string, unknown>
}

export function requireString(value: unknown, label: string, max = 10000, allowEmpty = false): string {
  if (typeof value !== 'string' || value.length > max || (!allowEmpty && !value.trim())) {
    throw new Error(`${label}${allowEmpty ? '' : '不能为空且'}不能超过 ${max} 个字符`)
  }
  return value
}

export function requireId(value: unknown, label = 'ID'): string {
  const id = requireString(value, label, 128)
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error(`${label}格式无效`)
  return id
}

export function requireIndex(value: unknown, label: string, max = 1_000_000, min = 0): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${label}必须是 ${min} 到 ${max} 之间的整数`)
  }
  return value
}

export function requireArray(value: unknown, label: string, max = 1000): unknown[] {
  if (!Array.isArray(value) || value.length > max) throw new Error(`${label}最多 ${max} 项`)
  for (let i = 0; i < value.length; i++) {
    if (!Object.hasOwn(value, i)) throw new Error(`${label}不能包含空项`)
  }
  return value
}

export function requirePdfRotation(value: unknown, label = '旋转角度'): PdfPageRotation {
  if (value === 0 || value === 90 || value === 180 || value === 270) return value
  throw new Error(`${label}必须是 0、90、180 或 270`)
}

/** 注册需向渲染进程透传结构化 AppErrorCode 的 IPC handler */
export function handleIpcWithErrorCode<Args extends unknown[], R>(
  channel: string,
  listener: (event: IpcMainInvokeEvent, ...args: Args) => R | Promise<R>
): void {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      return await listener(event, ...(args as Args))
    } catch (err) {
      throw encodeIpcError(err)
    }
  })
}
