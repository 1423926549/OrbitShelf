import type { Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { User } from '../shared/store'

export type Env = {
  DB: D1Database
  PACKAGES: R2Bucket
  ORBIT_AUTH_KEY: string
}
export type Config = {
  Bindings: Env
  Variables: { user: User | null; session: string; publishing?: boolean }
}
export type Ctx = Context<Config>
export function fail(
  status: 400 | 401 | 403 | 404 | 409 | 413 | 429 | 502 | 503,
  message: string,
): never {
  throw new HTTPException(status, { message })
}
export function owner(c: Ctx) {
  if (!c.get('user')?.owner) fail(403, '需要商店所有者权限')
}
export const now = () => Math.floor(Date.now() / 1000)
