import { getCurrentWindow } from '@tauri-apps/api/window'
import { sha256 } from '@noble/hashes/sha2'
import { Channel, invoke, isTauri } from '@tauri-apps/api/core'
import {
  hex,
  maxPackage,
  partBytes,
  type UploadSession,
  type StoreState,
  type StoreItem,
  type Member,
  type Invite,
  type LoginResult,
} from '../shared/store'

export const origin = (import.meta.env.VITE_ORBIT_API || 'http://127.0.0.1:8788').replace(/\/$/, '')
if (!/^https:\/\/[a-z0-9.-]+\.workers\.dev$/.test(origin) && origin !== 'http://127.0.0.1:8788')
  throw new Error('无效的 Orbit API 地址')
const storage = 'orbit:session:' + origin
let token: string | null = null
// A secondary window must never invalidate a newer login in the main window.
const imageWindow = isTauri() && getCurrentWindow().label === 'alerts'
let initialized: Promise<void> | undefined
export function init() {
  return (initialized ??= (async () => {
    token = isTauri()
      ? await invoke<string | null>('read_session', { origin })
      : sessionStorage.getItem(storage)
  })())
}
async function persist(value: string | null) {
  token = value
  if (isTauri()) await invoke('write_session', { origin, token: value })
  else if (value) sessionStorage.setItem(storage, value)
  else sessionStorage.removeItem(storage)
}
class RequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

export async function request(path: string, params: RequestInit = {}) {
  if (!imageWindow) await init()
  const headers = new Headers(params.headers)
  const sent = imageWindow ? await invoke<string | null>('read_session', { origin }) : token
  if (sent) headers.set('Authorization', 'Bearer ' + sent)
  const response = await fetch(origin + '/api' + path, {
    ...params,
    headers,
    credentials: 'omit',
    redirect: 'error',
    signal:
      params.signal ??
      AbortSignal.timeout(
        params.body instanceof FormData || path.includes('/download') ? 180000 : 18000,
      ),
  }).catch((e) => {
    if (e.name === 'AbortError') throw e
    throw new RequestError('商店暂时无法连接，请检查后端服务', 0)
  })
  if (!response.ok) {
    if (!imageWindow && response.status === 401 && sent && token === sent) {
      await persist(null)
      window.dispatchEvent(new Event('orbit-logout'))
    }
    const error = await response.json().catch(() => null)
    throw new RequestError(error?.error ?? '请求失败，请稍后重试', response.status)
  }
  return response
}
async function json<T>(path: string, params?: RequestInit): Promise<T> {
  return (await request(path, params)).json()
}
export const loadStore = () => json<StoreState>('/store')
function post<T>(path: string, data: unknown, signal?: AbortSignal) {
  return json<T>(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
    signal,
  })
}
async function derive(password: string, salt: string) {
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits'])
  return hex(
    await crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', iterations: 600000, salt: enc.encode(salt) },
      key,
      256,
    ),
  )
}
export async function changePassword(login: string, current: string, next: string) {
  const { salt } = await post<{ salt: string }>('/auth/salt', { login })
  return post('/auth/password', { current: await derive(current, salt), next: await derive(next, salt) })
}
export async function authenticate(
  login: string,
  password: string,
  invite: string | undefined,
  signal: AbortSignal,
  activation?: { code: string; password: string },
) {
  const { salt } = await post<{ salt: string }>('/auth/salt', { login }, signal)
  const proof = await derive(password, salt)
  return post<LoginResult>(
    invite === undefined ? '/auth/login' : '/auth/register',
    {
      login,
      proof,
      invite,
      activation: activation?.code,
      next: activation && (await derive(activation.password, salt)),
    },
    signal,
  )
}
export const invites = () => json<Invite[]>('/admin/invites')
export const issue = () => post<{ id: string; code: string }>('/admin/invites', {})
export const revoke = (id: string) => request('/admin/invites/' + id, { method: 'DELETE' })
export const setDisabled = (id: string, disabled: boolean) => post('/admin/users/' + id, { disabled })
export async function resetPassword({ id, login }: Member, password: string) {
  const { salt } = await post<{ salt: string }>('/auth/salt', { login })
  return post('/admin/users/' + id + '/reset-password', { login, next: await derive(password, salt) })
}
export async function accept(value: string) {
  if (!/^[0-9a-f]{64}$/.test(value)) throw Error('会话格式无效')
  try {
    await persist(value)
    return true
  } catch {
    return false
  }
}
export async function logout() {
  try {
    await request('/auth/logout', { method: 'POST' })
  } finally {
    await persist(null)
  }
}
export const change = (id: string, change: { featured: boolean } | { published: boolean }) =>
  request('/admin/apps/' + id, {
    method: 'PATCH',
    body: JSON.stringify(change),
    headers: { 'Content-Type': 'application/json' },
  })
export const favorite = (a: StoreItem) =>
  request('/apps/' + a.id + '/favorite', { method: a.favorite ? 'DELETE' : 'PUT' })
export const users = () => json<Member[]>('/admin/users')
export type UploadProgress = { label: string; percent: number; canPause: boolean }
type Report = (state: UploadProgress) => void

async function retry<T>(run: () => Promise<T>, onRetry: (attempt: number) => void) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run()
    } catch (error) {
      if (
        !(error instanceof RequestError) ||
        attempt > 3 ||
        (error.status > 0 && error.status < 500 && ![408, 429].includes(error.status))
      )
        throw error
      onRetry(attempt)
      await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** (attempt - 1)))
    }
  }
}

async function hashPackage(file: File, report: Report, signal: AbortSignal) {
  const hash = sha256.create()
  const block = 2 * 1024 * 1024
  let last = -1
  for (let offset = 0; offset < file.size; offset += block) {
    signal.throwIfAborted()
    const chunk = new Uint8Array(await file.slice(offset, offset + block).arrayBuffer())
    hash.update(chunk)
    const percent = Math.floor(((offset + chunk.length) * 100) / file.size)
    if (percent !== last) report({ label: '计算校验值', percent, canPause: true })
    last = percent
  }
  return hex(hash.digest().buffer as ArrayBuffer)
}

function sendPart(
  url: string,
  data: ArrayBuffer,
  signal: AbortSignal,
  progress: (loaded: number) => void,
) {
  signal.throwIfAborted()
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('PUT', origin + '/api' + url)
    xhr.timeout = 300000
    if (token) xhr.setRequestHeader('Authorization', 'Bearer ' + token)
    xhr.upload.onprogress = (e) => progress(e.loaded)
    xhr.responseType = 'json'
    xhr.onload = () => {
      if (xhr.status === 200 && xhr.response?.ok) resolve()
      else reject(new RequestError(xhr.response?.error ?? '上传失败，请重试', xhr.status))
    }
    xhr.onerror = xhr.ontimeout = () => reject(new RequestError('上传中断，请恢复网络后继续', 0))
    xhr.onabort = () => reject(signal.reason)
    const stop = () => xhr.abort()
    signal.addEventListener('abort', stop, { once: true })
    xhr.onloadend = () => signal.removeEventListener('abort', stop)
    xhr.send(data)
  })
}

export async function publish(form: FormData, report: Report, signal: AbortSignal) {
  const file = form.get('package')
  if (!(file instanceof File) || !file.size) {
    await request('/admin/apps', { method: 'POST', body: form })
    return
  }
  if (file.size > maxPackage) throw Error('安装包不能超过 2 GB')
  if (!/^(0|[1-9]\d{0,4})(\.(0|[1-9]\d{0,4})){2}$/.test(String(form.get('version'))))
    throw Error('版本号请使用 1.2.3 格式')
  const digest = await hashPackage(file, report, signal)
  const appId = String(form.get('id') ?? '')
  const version = String(form.get('version'))
  const extension = file.name.split('.').pop()!.toLowerCase()
  const key = ['orbit:upload', origin, appId, version, extension, digest].join(':')
  const id = localStorage.getItem(key) ?? crypto.randomUUID()
  localStorage.setItem(key, id)
  const begin = () =>
    post<UploadSession>(
      '/admin/uploads',
      { id, appId, version, extension, bytes: file.size, sha256: digest },
      AbortSignal.any([signal, AbortSignal.timeout(30000)]),
    )
  const session = await retry(begin, (n) =>
    report({ label: '连接重试 ' + n + '/3', percent: 0, canPause: true }),
  ).catch((e) => {
    if (e instanceof RequestError && [404, 409].includes(e.status)) localStorage.removeItem(key)
    throw e
  })
  if (session.publishedId) {
    localStorage.removeItem(key)
    return
  }
  const completed = new Set(session.parts)
  const total = Math.ceil(file.size / partBytes)
  let sent = session.parts.reduce(
    (sum, n) => sum + Math.min(partBytes, file.size - (n - 1) * partBytes),
    0,
  )
  const show = (label: string, loaded = 0) =>
    report({
      label,
      percent: Math.min(99, Math.floor(((sent + loaded) * 100) / file.size)),
      canPause: true,
    })
  for (let n = 1; n <= total; n++) {
    if (completed.has(n)) continue
    signal.throwIfAborted()
    const label = '上传 ' + n + '/' + total
    show(label)
    const data = await file.slice((n - 1) * partBytes, n * partBytes).arrayBuffer()
    const checksum = hex(await crypto.subtle.digest('SHA-256', data))
    await retry(
      () =>
        sendPart('/admin/uploads/' + id + '/' + n + '?sha256=' + checksum, data, signal, (loaded) =>
          show(label, loaded),
        ),
      (attempt) => show('重试 ' + attempt + '/3'),
    )
    sent += data.byteLength
  }
  signal.throwIfAborted()
  report({ label: '正在保存', percent: 100, canPause: false })
  form.delete('package')
  form.set('uploadId', id)
  form.set('sha256', digest)
  await retry(
    () => request('/admin/apps', { method: 'POST', body: form }),
    (attempt) => report({ label: '保存重试 ' + attempt + '/3', percent: 100, canPause: false }),
  )
  localStorage.removeItem(key)
}
type Progress = { phase: 'downloading' | 'retrying' | 'verifying' | 'installing'; percent: number }
type Outcome = { status: 'installed' | 'restart' | 'saved' | 'wizard'; path: string }
export async function download(a: StoreItem, notify: (progress: Progress) => void): Promise<Outcome> {
  if (isTauri()) {
    await init()
    const progress = new Channel<Progress>()
    progress.onmessage = notify
    return invoke<Outcome>('fetch_package', {
      origin,
      id: a.id,
      version: a.version,
      sha256: a.sha256,
      token,
      progress,
    })
  }
  if (a.bytes > maxPackage) throw Error('安装包超过 2 GB')
  const parts: Blob[] = []
  const hash = sha256.create()
  const url = '/apps/' + a.id + '/download?version=' + encodeURIComponent(a.version)
  for (let start = 0; start < a.bytes; start += partBytes) {
    const end = Math.min(start + partBytes, a.bytes) - 1
    const bytes = await retry(
      async () => {
        const response = await request(url, { headers: { Range: 'bytes=' + start + '-' + end } })
        if (response.status !== 206 && a.bytes > partBytes) throw Error('请更新商店后端以支持分段下载')
        const data = await response.arrayBuffer().catch(() => {
          throw new RequestError('下载中断', 0)
        })
        if (data.byteLength !== end - start + 1) throw new RequestError('下载数据不完整', 0)
        return data
      },
      () => notify({ phase: 'retrying', percent: Math.floor((start * 100) / a.bytes) }),
    )
    hash.update(new Uint8Array(bytes))
    parts.push(new Blob([bytes]))
    notify({ phase: 'downloading', percent: Math.floor(((end + 1) * 100) / a.bytes) })
  }
  notify({ phase: 'verifying', percent: 100 })
  if (hex(hash.digest().buffer as ArrayBuffer) !== a.sha256) throw Error('安装包校验失败，已取消保存')
  const filename = 'orbit-' + a.id + '-' + a.version + '.' + a.extension
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob(parts))
  link.download = filename
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 30000)
  return { status: 'saved', path: filename }
}
