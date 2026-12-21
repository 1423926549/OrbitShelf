export const visibilityLabels = {
  public: '公开',
  members: '登录可下载',
  selected: '指定用户',
  owner: '仅自己',
} as const
export type Visibility = keyof typeof visibilityLabels
export const categories = ['效率', '工具', '摄影', '音乐', '游戏', '其他']
export const maxPackage = 2 * 1024 * 1024 * 1024
export const partBytes = 8 * 1024 * 1024
export const legacyPackageLimit = 32 * 1024 * 1024
export type UploadSession = { id: string; parts: number[]; publishedId?: string }
export type User = { id: string; login: string; owner: boolean }
export type StoreItem = {
  id: string
  name: string
  summary: string
  category: string
  description: string
  version: string
  bytes: number
  sha256: string
  extension: 'exe' | 'msi'
  changes: string
  visibility: Visibility
  allowed?: string[]
  icon: boolean
  published: boolean
  featured: boolean
  banner: boolean
  favorite: boolean
  created: number
  canDownload: boolean
}
export type StoreState = { user: User | null; apps: StoreItem[]; loginReady: boolean }
export type Member = User & { disabled: boolean }
export type Invite = { id: string; hint: string; expires: number }
export type LoginResult = { token: string } | { activationRequired: true }
export const hex = (value: ArrayBuffer) =>
  Array.from(new Uint8Array(value), (n) => n.toString(16).padStart(2, '0')).join('')
