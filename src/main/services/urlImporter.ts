import { app, net } from 'electron'
import { promises as dns } from 'node:dns'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { importFile, type ImportFileOptions } from './importer'

const MAX_DOWNLOAD_BYTES = 100 * 1024 * 1024
const MAX_REDIRECTS = 5

export function isForbiddenIp(ip: string): boolean {
  const value = ip.toLowerCase().replace(/%.+$/, '')
  if (value.startsWith('::ffff:')) {
    const mapped = value.slice('::ffff:'.length)
    if (mapped.includes('.') && isForbiddenIp(mapped)) return true
    const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(mapped)
    if (hexMatch) {
      const hi = parseInt(hexMatch[1], 16)
      const lo = parseInt(hexMatch[2], 16)
      const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`
      if (isForbiddenIp(ipv4)) return true
    }
  }
  if (value === '::1' || value === '::' || value === 'localhost') return true
  if (/^0\./.test(value) || /^127\./.test(value) || /^10\./.test(value) || /^169\.254\./.test(value)) return true
  if (/^192\.168\./.test(value) || /^172\.(1[6-9]|2\d|3[01])\./.test(value)) return true
  if (/^fc[0-9a-f]{2}:/i.test(value) || /^fd[0-9a-f]{2}:/i.test(value)) return true
  if (/^fe[89ab][0-9a-f]:/i.test(value)) return true
  return false
}

async function assertPublicHost(url: URL): Promise<void> {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('请输入以 http:// 或 https:// 开头的网页链接')
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (!host || isForbiddenIp(host)) throw new Error('不支持导入本地或内网链接')
  const records = await dns.lookup(host, { all: true, verbatim: true })
  if (!records.length || records.some((record) => isForbiddenIp(record.address))) {
    throw new Error('不支持导入本地或内网链接')
  }
}

function fileExtension(url: URL, contentType: string): string {
  const path = url.pathname.toLowerCase()
  if (/\.pdf(?:$|\?)/.test(path) || contentType.includes('application/pdf')) return '.pdf'
  if (/\.html?$/.test(path) || contentType.includes('text/html')) return '.html'
  if (/\.md$/.test(path) || contentType.includes('text/markdown')) return '.md'
  return '.html'
}

function getFetch(): typeof fetch {
  return typeof net?.fetch === 'function' && (typeof app?.isReady !== 'function' || app.isReady())
    ? net.fetch.bind(net) as typeof fetch
    : globalThis.fetch
}

async function fetchSafe(input: URL): Promise<{ bytes: Uint8Array; url: URL; contentType: string }> {
  let current = input
  const fetchFn = getFetch()
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertPublicHost(current)
    const response = await fetchFn(current, { redirect: 'manual' })
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      if (!location) throw new Error('下载重定向缺少目标地址')
      current = new URL(location, current)
      if (hop === MAX_REDIRECTS) throw new Error('下载重定向次数过多')
      continue
    }
    if (!response.ok) throw new Error('网页内容下载失败，请检查链接是否可正常访问')
    const declared = Number(response.headers.get('content-length') ?? 0)
    if (declared > MAX_DOWNLOAD_BYTES) throw new Error('下载文件超过 100MB 限制')
    if (!response.body) throw new Error('下载响应为空')
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    while (true) {
      const part = await reader.read()
      if (part.done) break
      total += part.value.byteLength
      if (total > MAX_DOWNLOAD_BYTES) {
        await reader.cancel()
        throw new Error('下载文件超过 100MB 限制')
      }
      chunks.push(part.value)
    }
    const bytes = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
    return { bytes, url: current, contentType: response.headers.get('content-type') ?? '' }
  }
  throw new Error('下载重定向次数过多')
}

export function normalizeUrl(raw: string): URL {
  const input = raw.trim()
  if (!input) throw new Error('请输入要导入的网页链接')
  const arxiv = input.match(/^https?:\/\/arxiv\.org\/abs\/([^/?#]+)\/?(?:[#?].*)?$/i)
  if (arxiv) return new URL(`https://arxiv.org/pdf/${arxiv[1]}.pdf`)
  const url = new URL(input)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('请输入以 http:// 或 https:// 开头的网页链接')
  if (url.username || url.password) throw new Error('链接中不能包含账号或密码信息')
  return url
}

export interface UrlImportOptions extends ImportFileOptions {
  folderId?: string
}

export async function importUrl(raw: string, options: UrlImportOptions = {}) {
  const input = normalizeUrl(raw)
  const result = await fetchSafe(input)
  const dir = join(app.getPath('userData'), 'data', 'downloads')
  mkdirSync(dir, { recursive: true })
  const extension = fileExtension(result.url, result.contentType)
  const filePath = join(dir, `url-${Date.now().toString(36)}${extension}`)
  writeFileSync(filePath, result.bytes)
  return importFile(filePath, options.folderId, options)
}

export { MAX_DOWNLOAD_BYTES }
