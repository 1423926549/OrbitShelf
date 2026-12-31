import { Hono } from 'hono'
import { createMiddleware } from 'hono/factory'
import { bodyLimit } from 'hono/body-limit'
import { hex, type User } from '../shared/store'
import { fail, now, type Config, type Ctx, type Env } from './context'

const enc = new TextEncoder()
const random = (n = 32) => hex(crypto.getRandomValues(new Uint8Array(n)).buffer)
// 32 symbols, no ambiguous I/O/0/1. Each draw consumes five uniform bits.
function invitationCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  for (;;) {
    const code = Array.from(crypto.getRandomValues(new Uint8Array(6)), (n) => alphabet[n & 31]).join('')
    if (/[A-Z]/.test(code) && /[2-9]/.test(code)) return code
  }
}
const digest = async (s: string) => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)))
const valid = (s: unknown): s is string => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s)
export const ready = (env: Env) => valid(env.ORBIT_AUTH_KEY)
const bytes = (s: string) => Uint8Array.from(s.match(/../g)!, (v) => parseInt(v, 16))
function keyed(env: Env, message: string): Promise<string>
function keyed(env: Env, message: string, expected: string): Promise<boolean>
async function keyed(env: Env, message: string, expected?: string) {
  const key = await crypto.subtle.importKey(
    'raw',
    bytes(env.ORBIT_AUTH_KEY),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  )
  const data = enc.encode(message)
  if (expected !== undefined) return crypto.subtle.verify('HMAC', key, bytes(expected), data)
  return hex(await crypto.subtle.sign('HMAC', key, data))
}
export const session = createMiddleware<Config>(async (c, next) => {
  c.set('user', null)
  const auth = c.req.header('Authorization')
  if (auth) {
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : ''
    if (!valid(token)) fail(401, '会话无效')
    const hash = await digest(token)
    const u = await c.env.DB.prepare(
      'SELECT u.id,u.login,a.owner FROM sessions s JOIN users u ON u.id=s.user_id JOIN accounts a ON a.user_id=u.id WHERE s.hash=? AND s.expires>? AND a.disabled=0',
    )
      .bind(hash, now())
      .first<{ id: string; login: string; owner: number }>()
    if (!u) fail(401, '会话失效，请重新登录')
    c.set('user', { ...u, owner: !!u.owner })
    c.set('session', hash)
  }
  await next()
})
const small = bodyLimit({ maxSize: 2048, onError: () => fail(413, '请求过长') })
async function fields(c: Ctx) {
  const data = await c.req.json().catch(() => null)
  if (!data || typeof data !== 'object') fail(400, '请求格式错误')
  return data as Record<string, unknown>
}
async function limit(c: Ctx, client: string, max: number) {
  const time = now()
  const hash = await digest(client + ':' + Math.floor(time / 300))
  const count = await c.env.DB.prepare(
    'INSERT INTO login_limits(client,attempts,expires) VALUES (?,1,?) ON CONFLICT(client) DO UPDATE SET attempts=attempts+1 RETURNING attempts',
  )
    .bind(hash, time + 300)
    .first<number>('attempts')
  if (!count || count > max) fail(429, '尝试过多，请稍后再试')
}
function username(value: unknown) {
  const login = typeof value === 'string' ? value.trim().normalize('NFKC') : ''
  if (!/^[a-zA-Z0-9_\p{Script=Han}]{2,24}$/u.test(login))
    fail(400, '用户名需为 2–24 位中文、字母、数字或下划线')
  return { login, name: login.toLowerCase() }
}
const ttl = 30 * 86400
export const auth = new Hono<Config>()
auth.post('/logout', session, async (c) => {
  if (c.get('user'))
    await c.env.DB.prepare('DELETE FROM sessions WHERE hash=?').bind(c.get('session')).run()
  return c.json({ ok: true })
})
auth.use('*', small, async (c, next) => {
  if (!ready(c.env)) fail(503, '服务端尚未配置星轨账号')
  await limit(c, 'ip:' + (c.req.header('CF-Connecting-IP') || 'localhost'), 60)
  await next()
})
// Every name gets a stable, deployment-specific salt, including unknown users.
// The desktop performs PBKDF2. Only a separately keyed verifier goes into D1.
auth.post('/salt', async (c) => {
  const { name } = username((await fields(c)).login)
  return c.json({ salt: await keyed(c.env, 'salt:v1:' + name) })
})
auth.post('/register', async (c) => {
  const data = await fields(c)
  const { login, name } = username(data.login)
  const { proof, invite } = data
  if (!valid(proof) || typeof invite !== 'string') fail(400, '请填写密码和邀请码')
  const code = invite.replace(/[-\s]/g, '').toUpperCase()
  await limit(c, 'register:' + (c.req.header('CF-Connecting-IP') || 'localhost'), 12)
  if (name === 'admin') fail(409, 'admin 是管理员专用账号')
  if (!/^(?=.*[A-Z])(?=.*[2-9])[A-HJ-NP-Z2-9]{6}$/.test(code)) fail(400, '请检查六位邀请码')
  const hash = await keyed(c.env, 'invite:v2:' + code)
  const { DB } = c.env
  const id = String(crypto.getRandomValues(new BigUint64Array(1))[0] || 1n)
  const verifier = await keyed(c.env, 'verify:v1:' + name + ':' + proof)
  const token = random(),
    time = now()
  // Recheck the invite at write time. Missing/revoked invites yield NULL,
  // so the NOT NULL constraint rolls back the user and the whole batch.
  try {
    await DB.batch([
      DB.prepare('INSERT INTO users(id,login,last_login) VALUES(?,?,?)').bind(id, login, time),
      DB.prepare(
        `INSERT INTO accounts(user_id,username,verifier,owner,invite_hash)
 VALUES(?,?,?,0,(SELECT hash FROM invites WHERE hash=? AND expires>?))`,
      ).bind(id, name, verifier, hash, time),
      DB.prepare('DELETE FROM invites WHERE hash=?').bind(hash),
      DB.prepare('INSERT INTO sessions(hash,user_id,expires) VALUES(?,?,?)').bind(
        await digest(token),
        id,
        time + ttl,
      ),
    ])
  } catch (e) {
    if (String(e).includes('accounts.username')) fail(409, '用户名已被使用，请换一个')
    if (/accounts\.(invite_hash|owner)/.test(String(e))) fail(400, '邀请码无效、已使用或已过期')
    throw e
  }
  return c.json({ token }, 201)
})
auth.post('/login', async (c) => {
  const data = await fields(c)
  const { name } = username(data.login)
  if (!valid(data.proof)) fail(400, '请检查密码')
  await limit(c, 'login:' + name, 12)
  const { DB } = c.env
  const row = await DB.prepare(
    'SELECT user_id,verifier,disabled,activation_hash FROM accounts WHERE username=?',
  )
    .bind(name)
    .first<{ user_id: string; verifier: string; disabled: number; activation_hash: string | null }>()
  const match = await keyed(
    c.env,
    'verify:v1:' + name + ':' + data.proof,
    row?.verifier ?? '0'.repeat(64),
  )
  if (!match || !row || row.disabled) fail(401, '用户名或密码错误，或账号已禁用')
  let verifier = row.verifier
  if (row.activation_hash !== null) {
    if (data.activation === undefined) return c.json({ activationRequired: true })
    if (typeof data.activation !== 'string' || !valid(data.next) || data.next === data.proof)
      fail(400, '请填写激活码并设置新密码')
    if (!(await keyed(c.env, 'activate:v1:' + data.activation, row.activation_hash)))
      fail(401, '管理员激活码无效')
    verifier = await keyed(c.env, 'verify:v1:' + name + ':' + data.next)
    const updated = await DB.prepare(
      'UPDATE accounts SET verifier=?,activation_hash=NULL WHERE user_id=? AND owner=1 AND disabled=0 AND activation_hash=? AND verifier=?',
    )
      .bind(verifier, row.user_id, row.activation_hash, row.verifier)
      .run()
    if (!updated.meta.changes) fail(409, '管理员已激活，请用新密码登录')
  }
  const token = random(),
    time = now()
  const [result] = await DB.batch([
    DB.prepare(
      'INSERT INTO sessions(hash,user_id,expires) SELECT ?,user_id,? FROM accounts WHERE user_id=? AND disabled=0 AND activation_hash IS NULL AND verifier=?',
    ).bind(await digest(token), time + ttl, row.user_id, verifier),
    DB.prepare('UPDATE users SET last_login=? WHERE id=?').bind(time, row.user_id),
  ])
  if (!result.meta.changes) fail(401, '账号不可用')
  return c.json({ token })
})

auth.post('/password', session, async (c) => {
  const user = c.get('user')
  if (!user) fail(401, '请先登录')
  const { current, next } = await fields(c)
  if (!valid(current) || !valid(next) || current === next) fail(400, '请检查新密码')
  const name = username(user.login).name
  await limit(c, 'password:' + user.id, 8)
  const { DB } = c.env
  const prev = await DB.prepare('SELECT verifier FROM accounts WHERE user_id=?')
    .bind(user.id)
    .first<string>('verifier')
  if (!prev || !(await keyed(c.env, 'verify:v1:' + name + ':' + current, prev)))
    fail(400, '当前密码不正确')
  const verifier = await keyed(c.env, 'verify:v1:' + name + ':' + next)
  await replacePassword(DB, user.id, prev, verifier, c.get('session'))
  return c.json({ ok: true })
})

// Only a self-service password change keeps the calling session.
async function replacePassword(
  db: D1Database,
  id: string,
  previous: string,
  verifier: string,
  keepSession: string | null,
) {
  const [result] = await db.batch([
    db.prepare(
      `UPDATE accounts SET verifier=? WHERE user_id=? AND verifier=?
       AND ${keepSession ? 'disabled=0' : 'owner=0'}`,
    ).bind(verifier, id, previous),
    db.prepare('DELETE FROM sessions WHERE user_id=? AND hash IS NOT ? AND changes()=1').bind(
      id,
      keepSession,
    ),
  ])
  if (!result.meta.changes) fail(409, '账号已更新，请刷新后重试')
}

export const accounts = new Hono<Config>()
accounts.get('/users', async (c) => {
  const { results } = await c.env.DB.prepare(
    'SELECT u.id,u.login,a.owner,a.disabled FROM accounts a JOIN users u ON u.id=a.user_id ORDER BY a.owner DESC,u.login',
  ).all<User & { disabled: number }>()
  return c.json(results.map((u) => ({ ...u, owner: !!u.owner, disabled: !!u.disabled })))
})
accounts.post('/users/:id/reset-password', small, async (c) => {
  const id = c.req.param('id')
  if (id === c.get('user')?.id) fail(403, '请在个人中心修改自己的密码')
  const { login, next } = await fields(c)
  if (!valid(next)) fail(400, '请检查新密码')
  const { DB } = c.env
  const row = await DB.prepare('SELECT username,verifier FROM accounts WHERE user_id=? AND owner=0')
    .bind(id)
    .first<{ username: string; verifier: string }>()
  if (!row) fail(404, '找不到成员')
  if (username(login).name !== row.username) fail(409, '成员信息已变化，请刷新列表')
  await limit(c, 'reset-password:' + id, 8)
  const verifier = await keyed(c.env, 'verify:v1:' + row.username + ':' + next)
  await replacePassword(DB, id, row.verifier, verifier, null)
  return c.json({ ok: true })
})
accounts.post('/users/:id', small, async (c) => {
  const id = c.req.param('id')
  const { disabled } = await fields(c)
  if (typeof disabled !== 'boolean') fail(400, '请选择账号状态')
  if (id === c.get('user')?.id) fail(403, '不能禁用所有者')
  const { DB } = c.env
  const [result] = await DB.batch([
    DB.prepare('UPDATE accounts SET disabled=? WHERE user_id=? AND owner=0').bind(+disabled, id),
    DB.prepare(
      'DELETE FROM sessions WHERE user_id=? AND EXISTS (SELECT 1 FROM accounts WHERE user_id=? AND disabled=1)',
    ).bind(id, id),
  ])
  if (!result.meta.changes) fail(404, '找不到成员')
  return c.json({ ok: true })
})
accounts.get('/invites', async (c) =>
  c.json(
    (
      await c.env.DB.prepare('SELECT id,hint,expires FROM invites WHERE expires>? ORDER BY expires DESC')
        .bind(now())
        .all()
    ).results,
  ),
)
accounts.post('/invites', async (c) => {
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = invitationCode(),
      id = crypto.randomUUID()
    const hash = await keyed(c.env, 'invite:v2:' + code)
    const result = await c.env.DB.prepare(
      'INSERT OR IGNORE INTO invites(id,hash,hint,expires) SELECT ?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM accounts WHERE invite_hash=?)',
    )
      .bind(id, hash, code.slice(-2), now() + 7 * 86400, hash)
      .run()
    if (result.meta.changes) return c.json({ id, code }, 201)
  }
  fail(503, '请重新生成邀请码')
})
accounts.delete('/invites/:id', async (c) => {
  await c.env.DB.prepare('DELETE FROM invites WHERE id=?').bind(c.req.param('id')).run()
  return c.json({ ok: true })
})
export async function cleanup(env: Env) {
  await env.DB.batch(
    ['sessions', 'login_limits', 'invites'].map((table) =>
      env.DB.prepare('DELETE FROM ' + table + ' WHERE expires<=?').bind(now()),
    ),
  )
}
