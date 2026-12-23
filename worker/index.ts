import { verifyPublisher, developers, checkTarget, accessSQL } from './publisher'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { cors } from 'hono/cors'
import { bodyLimit } from 'hono/body-limit'
import { auth, cleanup, ready, session, accounts } from './auth'
import { fail, owner, now, type Config, type Ctx, type Env } from './context'
import {
  categories,
  legacyPackageLimit,
  maxPackage,
  visibilityLabels,
  type User,
  type StoreItem,
} from '../shared/store'
import { uploads, getUpload, finishUpload, cleanupUploads } from './uploads'

const api = new Hono<Config>().basePath('/api')
const origins = [
  'http://tauri.localhost',
  'https://tauri.localhost',
  'tauri://localhost',
  'http://127.0.0.1:1420',
  'http://localhost:1420',
]
api.use('*', async (c, next) => {
  c.header('Cache-Control', 'private, no-store')
  c.header('X-Content-Type-Options', 'nosniff')
  const origin = c.req.header('Origin')
  if (origin && !origins.includes(origin) && origin !== new URL(c.req.url).origin)
    fail(403, '请求来源不受信任')
  await next()
})
api.use(
  '*',
  cors({
    origin: origins,
    allowHeaders: ['Authorization', 'Content-Type', 'Range'],
    exposeHeaders: ['Content-Range'],
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    maxAge: 3600,
  }),
)
api.onError((e, c) => {
  if (e instanceof HTTPException) return c.json({ error: e.message }, e.status)
  return c.json({ error: '服务暂时不可用，请稍后重试' }, 500)
})
api.notFound((c) => c.json({ error: '接口不存在' }, 404))
api.get('/health', (c) =>
  c.json({ service: 'orbit-shelf-api', ok: true, loginReady: ready(c.env), maxPackage }),
)
api.route('/auth', auth)
api.use('*', session)

type Row = Omit<
  StoreItem,
  'allowed' | 'published' | 'featured' | 'icon' | 'banner' | 'favorite' | 'canDownload'
> & {
  allowed: string
  published: number
  featured: number
  favorite: number
  icon: string | null
  banner: string | null
  object_key: string
}
function permitted(row: Row, user: User | null) {
  return (
    user?.owner ||
    (row.published === 1 &&
      (row.visibility === 'public' ||
        row.visibility === 'members' ||
        (row.visibility === 'selected' && !!user && JSON.parse(row.allowed).includes(user.id))))
  )
}
function present(row: Row, user: User | null): StoreItem {
  const { object_key, allowed, icon, banner, featured, published, favorite, ...fields } = row
  return {
    ...fields,
    icon: !!icon,
    banner: !!banner,
    featured: !!featured,
    published: !!published,
    favorite: !!favorite,
    canDownload: row.visibility !== 'members' || !!user,
    ...(user?.owner ? { allowed: JSON.parse(allowed) } : {}),
  }
}
const select = `SELECT a.id,a.name,a.category,a.summary,a.description,a.visibility,a.allowed,a.icon,a.banner,a.published,a.featured,
 r.version,r.bytes,r.sha256,r.extension,r.object_key,r.changes,r.created,
 EXISTS(SELECT 1 FROM favorites f WHERE f.app_id=a.id AND f.user_id=?) AS favorite
 FROM apps a JOIN releases r ON r.id=(SELECT id FROM releases WHERE app_id=a.id ORDER BY id DESC LIMIT 1)`
async function lookup(c: Ctx, id: string, publishing = false) {
  const user = c.get('user')
  const row = await c.env.DB.prepare(select + ' WHERE a.id=?')
    .bind(user?.id ?? '', id)
    .first<Row>()
  if (!row || (!publishing && !permitted(row, user))) fail(404, '未找到应用')
  return row
}

api.get('/store', async (c) => {
  const user = c.get('user')
  const { results } = await c.env.DB.prepare(select + ' ORDER BY r.id DESC')
    .bind(user?.id ?? '')
    .all<Row>()
  return c.json({
    user,
    loginReady: ready(c.env),
    apps: results.filter((a) => permitted(a, user)).map((a) => present(a, user)),
  })
})

api.get('/apps/:id/icon', async (c) => {
  const row = await lookup(c, c.req.param('id'))
  const object = row.icon && (await c.env.PACKAGES.get(row.icon))
  if (!object) fail(404, '找不到图标')
  return c.body(object.body, 200, { 'Content-Type': 'image/png' })
})
api.get('/apps/:id/banner', async (c) => {
  const row = await lookup(c, c.req.param('id'))
  const object = row.banner && (await c.env.PACKAGES.get(row.banner))
  if (!object) fail(404, '未找到横幅')
  return c.body(object.body, 200, { 'Content-Type': object.httpMetadata?.contentType ?? 'image/webp' })
})
api.get('/apps/:id/download', async (c) => {
  const row = await lookup(c, c.req.param('id'))
  if (row.visibility === 'members' && !c.get('user')) fail(401, '请先登录')
  if (c.req.query('version') && c.req.query('version') !== row.version)
    fail(409, '应用版本有更新，请刷新列表')
  const range = c.req.header('Range')
  const match = range?.match(/^bytes=(\d+)-(\d*)$/)
  const start = Number(match?.[1] ?? 0)
  const end = Math.min(row.bytes - 1, match?.[2] ? Number(match[2]) : row.bytes - 1)
  if (range && (!match || !Number.isSafeInteger(start) || start > end))
    return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + row.bytes } })
  const length = end - start + 1
  const object = await c.env.PACKAGES.get(
    row.object_key,
    match ? { range: { offset: start, length } } : {},
  )
  if (!object || object.size !== row.bytes) fail(502, '安装包不可用')
  return c.body(object.body, match ? 206 : 200, {
    'Accept-Ranges': 'bytes',
    ...(match ? { 'Content-Range': 'bytes ' + start + '-' + end + '/' + row.bytes } : {}),
    'Content-Type': 'application/octet-stream',
    'Content-Length': String(length),
    'Content-Disposition':
      'attachment; filename="orbit-' + row.id + '-' + row.version + '.' + row.extension + '"',
  })
})
api.on(['PUT', 'DELETE'], '/apps/:id/favorite', async (c) => {
  const user = c.get('user')
  if (!user) fail(401, '请先登录')
  const row = await lookup(c, c.req.param('id'))
  await c.env.DB.prepare(
    c.req.method === 'PUT'
      ? 'INSERT OR IGNORE INTO favorites(user_id,app_id) VALUES (?,?)'
      : 'DELETE FROM favorites WHERE user_id=? AND app_id=?',
  )
    .bind(user.id, row.id)
    .run()
  return c.json({ ok: true })
})

api.use('/admin/*', async (c, next) => {
  owner(c)
  await next()
})
api.route('/admin', accounts)
api.route('/admin/developers', developers)
api.route('/admin/uploads', uploads)
api.patch('/admin/apps/:id', async (c) => {
  const { DB } = c.env,
    row = await lookup(c, c.req.param('id'))
  const change = await c.req.json().catch(() => null)
  if (typeof change?.featured === 'boolean' && row.published) {
    if (change.featured) {
      if (!row.banner) fail(400, '请先上传精选横幅')
      // Recheck the target inside the batch so a concurrent delisting keeps the old pick.
      const eligible = "id=? AND published=1 AND banner IS NOT NULL AND banner<>''"
      const [, selected] = await DB.batch([
        DB.prepare(
          `UPDATE apps SET featured=0 WHERE featured=1 AND id<>?
           AND EXISTS (SELECT 1 FROM apps WHERE ${eligible})`,
        ).bind(row.id, row.id),
        DB.prepare(`UPDATE apps SET featured=1 WHERE ${eligible}`).bind(row.id),
      ])
      if (!selected.meta.changes) fail(409, '应用状态已变化，请刷新后重试')
    } else {
      await DB.prepare('UPDATE apps SET featured=0 WHERE id=?').bind(row.id).run()
    }
  } else if (typeof change?.published === 'boolean') {
    await DB.prepare(
      'UPDATE apps SET published=?,featured=CASE WHEN ?=0 THEN 0 ELSE featured END WHERE id=?',
    )
      .bind(+change.published, +change.published, row.id)
      .run()
  } else fail(400, '无效的上架或精选操作')
  return c.json({ ok: true })
})

function field(form: FormData, key: string, max: number, required = true) {
  const v = form.get(key) ?? ''
  if (typeof v !== 'string' || v.length > max || (required && !v.trim())) fail(400, '请检查字段 ' + key)
  return v.trim()
}
function semver(version: string) {
  const parts = version.split('.')
  if (parts.length !== 3 || parts.some((n) => !/^(0|[1-9]\d{0,4})$/.test(n)))
    fail(400, '版本号请使用 1.2.3 格式')
  return parts.reduce((v, n) => v * 100000 + Number(n), 0)
}
const releases = new Hono<Config>()
releases.post(
  '/apps',
  bodyLimit({
    maxSize: legacyPackageLimit + 1024 * 1024,
    onError: () => fail(413, '请使用新版星轨分片上传安装包'),
  }),
  async (c) => {
    const { DB, PACKAGES } = c.env
    const form = await c.req.formData().catch(() => fail(400, '无法读取表单'))
    const oldId = field(form, 'id', 36, false)
    if (c.get('publishing')) await checkTarget(c, oldId)
    const uploadId = field(form, 'uploadId', 36, false)
    const upload = uploadId ? await getUpload(c, uploadId) : null
    if (upload && upload.app_id !== oldId) fail(409, '上传记录不属于当前应用')
    if (upload?.published_id) return c.json({ id: upload.published_id })
    const publishing = c.get('publishing') === true
    if (!publishing) owner(c)
    const old = oldId ? await lookup(c, oldId, publishing) : null
    if (publishing && old && !old.published) fail(409, '应用已下架')
    if (publishing && old) {
      if (form.get('name') !== old.name) fail(409, '应用名称与 ID 不一致')
      form.set('visibility', old.visibility)
      form.set('allowed', JSON.parse(old.allowed).join(','))
      for (const key of ['summary', 'category', 'description'] as const)
        if (!form.has(key)) form.set(key, old[key])
      if (form.has('removeBanner')) fail(400, '升级时请保留横幅')
    } else if (publishing && !form.has('visibility')) form.set('visibility', 'public')
    const id = old?.id ?? crypto.randomUUID()
    const name = field(form, 'name', 48),
      category = field(form, 'category', 12),
      summary = field(form, 'summary', 80)
    if (
      !old &&
      (await DB.prepare('SELECT 1 FROM apps WHERE lower(trim(name))=lower(?)').bind(name).first())
    )
      fail(409, '已存在同名应用')
    const description = field(form, 'description', 2500, false) || summary
    const visibility = field(form, 'visibility', 16)
    if (!Object.hasOwn(visibilityLabels, visibility) || !categories.includes(category))
      fail(400, '分类或权限无效')
    if (publishing && !old && visibility === 'selected') fail(400, '首发不支持指定成员')
    const allowed =
      visibility === 'selected'
        ? [
            ...new Set(
              field(form, 'allowed', 2048)
                .split(/[,，\s]+/)
                .filter(Boolean),
            ),
          ]
        : []
    if (
      allowed.length > 100 ||
      allowed.some((v) => !/^[1-9]\d{0,19}$/.test(v)) ||
      (visibility === 'selected' && !allowed.length)
    )
      fail(400, '请选择星轨用户或输入星轨数字 ID')
    const file = form.get('package'),
      icon = form.get('icon')
    const direct = file instanceof File && file.size > 0
    if (direct && upload) fail(400, '重复的安装包')
    const release = !!upload || direct
    if (!release && (!old || publishing)) fail(400, '请提供安装包')
    const version = field(form, 'version', 18, release)
    const changes = field(form, 'changes', 2000, false)
    const hash = field(form, 'sha256', 64, release)
    const ext = upload?.extension ?? (direct ? file.name.split('.').pop()?.toLowerCase() : '')
    const size = upload?.bytes ?? (direct ? file.size : 0)
    if (upload && (upload.sha256 !== hash || upload.version !== version))
      fail(409, '安装包校验值或版本已改变')
    if (release) {
      if (
        !['exe', 'msi'].includes(ext ?? '') ||
        (direct && file.size > legacyPackageLimit) ||
        !/^[a-f0-9]{64}$/.test(hash)
      )
        fail(400, '请检查安装包格式、大小和 SHA-256')
      if (semver(version) <= (old ? semver(old.version) : -1)) fail(409, '请使用更高的版本号')
    }
    if (icon instanceof File && icon.size && (icon.size > 524288 || icon.type !== 'image/png'))
      fail(400, '图标请使用 512 KB 以内的 PNG')
    const newKeys: string[] = []
    const banner = form.get('banner')
    let bannerKey = form.get('removeBanner') === '1' ? null : (old?.banner ?? null)
    let iconKey = old?.icon ?? null
    const timestamp = now()
    const statements: D1PreparedStatement[] = []
    try {
      if (icon instanceof File && icon.size) {
        const bytes = await icon.arrayBuffer()
        if (
          new Uint8Array(bytes, 0, Math.min(8, bytes.byteLength)).join() !== '137,80,78,71,13,10,26,10'
        )
          fail(400, 'PNG 文件无效')
        iconKey = id + '/icons/' + crypto.randomUUID() + '.png'
        await PACKAGES.put(iconKey, bytes)
        newKeys.push(iconKey)
      }
      if (banner instanceof File && banner.size) {
        if (banner.size > 4 * 1024 * 1024) fail(400, '横幅不能超过 4 MB')
        const bytes = await banner.arrayBuffer()
        const header = new Uint8Array(bytes, 0, Math.min(12, bytes.byteLength))
        const sig = String.fromCharCode(...header)
        const type =
          header.slice(0, 8).join() === '137,80,78,71,13,10,26,10'
            ? 'image/png'
            : header.slice(0, 3).join() === '255,216,255'
              ? 'image/jpeg'
              : sig.startsWith('RIFF') && sig.endsWith('WEBP')
                ? 'image/webp'
                : ''
        if (!type) fail(400, '横幅请使用 PNG、JPG 或 WebP 图片')
        bannerKey = id + '/banners/' + crypto.randomUUID()
        await PACKAGES.put(bannerKey, bytes, { httpMetadata: { contentType: type } })
        newKeys.push(bannerKey)
      }
      if (publishing && !c.get('user')!.owner) {
        const user = c.get('user')!
        if (
          !(await DB.prepare(
            'SELECT 1 FROM developers d JOIN accounts a ON a.user_id=d.user_id WHERE d.user_id=? AND a.disabled=0',
          )
            .bind(user.id)
            .first())
        )
          fail(403, '开发者权限已撤销')
        await checkTarget(c, oldId)
      }
      const values = [
        name,
        summary,
        category,
        description,
        visibility,
        JSON.stringify(allowed),
        iconKey,
        bannerKey,
        timestamp,
        id,
      ]
      statements.push(
        old
          ? DB.prepare(
              `UPDATE apps SET featured=CASE WHEN ? IS NULL THEN 0 ELSE featured END,
               name=?,summary=?,category=?,description=?,visibility=?,allowed=?,icon=?,banner=?,updated=? WHERE id=?`,
            ).bind(bannerKey, ...values)
          : DB.prepare(
              'INSERT INTO apps(name,summary,category,description,visibility,allowed,icon,banner,updated,id,published,creator_id) VALUES (?,?,?,?,?,?,?,?,?,?,1,?)',
            ).bind(...values, c.get('user')!.id),
      )
      if (release) {
        const key = upload?.object_key ?? id + '/releases/' + crypto.randomUUID() + '.' + ext
        if (upload) {
          await finishUpload(c.env, upload)
          statements.push(
            DB.prepare(
              'UPDATE package_uploads SET published_id=? WHERE id=? AND published_id IS NULL',
            ).bind(id, upload.id),
          )
        } else if (direct) {
          await PACKAGES.put(key, await file.arrayBuffer(), { sha256: hash })
          newKeys.push(key)
        }
        // A different upload may have finished during the R2 write. Compare
        // inside the transaction so a stale version rolls back the edit too.
        statements.push(
          DB.prepare(
            `INSERT INTO releases(app_id,version,changes,object_key,extension,bytes,sha256,created)
             VALUES (?, CASE WHEN (SELECT version FROM releases WHERE app_id=? ORDER BY id DESC LIMIT 1)
                      IS ? THEN ? END, ?,?,?,?,?,?)`,
          ).bind(id, id, old?.version ?? null, version, changes, key, ext!, size, hash, timestamp),
        )
      }
      await DB.batch(statements)
    } catch (e) {
      if (newKeys.length) await PACKAGES.delete(newKeys)
      if (/UNIQUE|NOT NULL constraint failed: releases\.version/i.test(String(e)))
        fail(409, '版本已更新，请刷新后重试')
      if (/checksum|digest/i.test(String(e))) fail(400, '安装包校验失败')
      throw e
    }
    if (old?.icon && old.icon !== iconKey) c.executionCtx.waitUntil(PACKAGES.delete(old.icon))
    if (old?.banner && old.banner !== bannerKey) c.executionCtx.waitUntil(PACKAGES.delete(old.banner))
    return c.json({ id }, old ? 200 : 201)
  },
)
api.route('/admin', releases)

const publisher = new Hono<Config>()
publisher.use('*', verifyPublisher)
publisher.get('/apps', async (c) => {
  const user = c.get('user')!
  const { results } = await c.env.DB.prepare(select + (user.owner ? '' : ' WHERE ' + accessSQL))
    .bind(user.id, ...(user.owner ? [] : [user.id, user.id]))
    .all<Row>()
  return c.json({ user, apps: results.map((row) => present(row, user)) })
})
publisher.route('/uploads', uploads)
publisher.route('/', releases)
api.route('/publish', publisher)

export default {
  fetch: api.fetch,
  async scheduled(_event: ScheduledController, env: Env) {
    await cleanup(env)
    await cleanupUploads(env)
  },
}
