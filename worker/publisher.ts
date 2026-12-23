import { createMiddleware } from 'hono/factory'
import { Hono } from 'hono'
import { fail, type Config, type Ctx } from './context'

export const developers = new Hono<Config>()
developers.get('/', async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT u.id,u.login,a.disabled,d.assigned,
    (SELECT json_group_array(id) FROM apps WHERE creator_id=u.id) AS owned
    FROM accounts a JOIN users u ON u.id=a.user_id LEFT JOIN developers d ON u.id=d.user_id
    WHERE a.owner=0 ORDER BY d.user_id IS NULL,u.login`,
  ).all<{ id: string; login: string; disabled: number; assigned: string | null; owned: string }>()
  return c.json(
    results.map((r) => ({
      ...r,
      disabled: !!r.disabled,
      developer: r.assigned !== null,
      assigned: JSON.parse(r.assigned ?? '[]'),
      owned: JSON.parse(r.owned),
    })),
  )
})
developers.post('/:id', async (c) => {
  const id = c.req.param('id')
  const data = await c.req.json().catch(() => null)
  if (
    typeof data?.developer !== 'boolean' ||
    !Array.isArray(data.assigned) ||
    data.assigned.some((v: unknown) => typeof v !== 'string' || v === 'orbit-shelf')
  )
    fail(400, '请检查授权应用')
  const db = c.env.DB
  const account = await db
    .prepare('SELECT disabled FROM accounts WHERE user_id=? AND owner=0')
    .bind(id)
    .first()
  if (!account) fail(404, '成员不存在')
  if (!data.developer) {
    await db.prepare('DELETE FROM developers WHERE user_id=?').bind(id).run()
  } else {
    if (account.disabled) fail(403, '该成员已停用')
    const assigned = JSON.stringify([...new Set(data.assigned)])
    const result = await db
      .prepare(
        `INSERT OR REPLACE INTO developers(user_id,assigned)
      SELECT ?,? WHERE NOT EXISTS(SELECT 1 FROM json_each(?) j WHERE NOT EXISTS
      (SELECT 1 FROM apps WHERE apps.id=j.value AND creator_id IS NOT ?))`,
      )
      .bind(id, assigned, assigned, id)
      .run()
    if (!result.meta.changes) fail(400, '只能分配其他人已有的应用')
  }
  return c.json({ ok: true })
})

export const verifyPublisher = createMiddleware<Config>(async (c, next) => {
  const user = c.get('user')
  if (!user) fail(401, '请在星轨客户端登录')
  if (
    !user.owner &&
    !(await c.env.DB.prepare('SELECT 1 FROM developers WHERE user_id=?').bind(user.id).first())
  )
    fail(403, '请联系管理员开通开发者权限')
  c.set('publishing', true)
  await next()
})
export const accessSQL =
  "(a.id!='orbit-shelf' AND (a.creator_id=? OR a.id IN (SELECT value FROM json_each((SELECT assigned FROM developers WHERE user_id=?)))))"
export async function checkTarget(c: Ctx, id: string) {
  const user = c.get('user')!
  if (user.owner || !id) return
  const row = await c.env.DB.prepare(
    'SELECT 1 FROM apps a WHERE a.id=? AND a.published=1 AND ' + accessSQL,
  )
    .bind(id, user.id, user.id)
    .first()
  if (!row) fail(403, '没有此应用的发布权限或已下架')
}
