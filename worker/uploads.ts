import { checkTarget } from './publisher'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { fail, now, type Config, type Ctx, type Env } from './context'
import { hex, maxPackage, partBytes } from '../shared/store'

type Upload = {
  id: string
  owner_id: string
  object_key: string
  multipart_id: string
  bytes: number
  sha256: string
  extension: string
  app_id: string
  version: string
  expires: number
  published_id: string | null
}
const digestPattern = /^[a-f0-9]{64}$/
const lifetime = 5 * 86400
export const uploads = new Hono<Config>()

async function find(c: Ctx, id: string) {
  return c.env.DB.prepare('SELECT * FROM package_uploads WHERE id=? AND owner_id=?')
    .bind(id, c.get('user')!.id)
    .first<Upload>()
}

export async function getUpload(c: Ctx, id: string) {
  const row = await find(c, id)
  if (!row || row.expires <= now()) fail(404, '上传记录已过期，请重新选择文件')
  if (c.get('publishing')) await checkTarget(c, row.app_id)
  return row
}

uploads.post('/', bodyLimit({ maxSize: 4096 }), async (c) => {
  const data = await c.req.json().catch(() => null)
  if (
    !data ||
    typeof data.id !== 'string' ||
    !/^[a-f0-9-]{36}$/.test(data.id) ||
    !Number.isSafeInteger(data.bytes) ||
    data.bytes < 1 ||
    data.bytes > maxPackage ||
    typeof data.sha256 !== 'string' ||
    !digestPattern.test(data.sha256) ||
    !['exe', 'msi'].includes(data.extension) ||
    typeof data.appId !== 'string' ||
    !/^[a-zA-Z0-9-]{0,36}$/.test(data.appId) ||
    typeof data.version !== 'string' ||
    !/^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(data.version)
  )
    fail(400, '安装包、版本号或文件大小无效')
  const { id, bytes, sha256, extension, appId, version } = data
  const { DB, PACKAGES } = c.env
  if (c.get('publishing')) await checkTarget(c, appId)
  let row = await find(c, id)
  if (!row) {
    const key = 'packages/' + crypto.randomUUID() + '.' + extension
    const upload = await PACKAGES.createMultipartUpload(key)
    const result = await DB.prepare(
      'INSERT OR IGNORE INTO package_uploads (id,owner_id,object_key,multipart_id,bytes,sha256,extension,app_id,version,expires) VALUES (?,?,?,?,?,?,?,?,?,?)',
    )
      .bind(
        id,
        c.get('user')!.id,
        key,
        upload.uploadId,
        bytes,
        sha256,
        extension,
        appId,
        version,
        now() + lifetime,
      )
      .run()
    if (!result.meta.changes) await upload.abort()
    // Local workers have no cron runner. Reclaim abandoned transfers on new uploads too.
    else c.executionCtx.waitUntil(cleanupUploads(c.env))
    row = await find(c, id)
  }
  if (
    !row ||
    row.bytes !== bytes ||
    row.extension !== extension ||
    row.app_id !== appId ||
    row.sha256 !== sha256 ||
    row.version !== version
  )
    fail(409, '上传记录与安装包不匹配')
  if (row.expires <= now()) fail(404, '上传记录已过期，请重试')
  const { results } = await DB.prepare(
    'SELECT number FROM upload_parts WHERE upload_id=? ORDER BY number',
  )
    .bind(id)
    .all<{ number: number }>()
  return c.json({ id, parts: results.map((p) => p.number), publishedId: row.published_id })
})

uploads.put(
  '/:id/:part',
  bodyLimit({ maxSize: partBytes, onError: () => fail(413, '分片过大') }),
  async (c) => {
    const row = await getUpload(c, c.req.param('id'))
    const n = Number(c.req.param('part'))
    const digest = c.req.query('sha256') ?? ''
    if (
      row.published_id ||
      !Number.isInteger(n) ||
      n < 1 ||
      n > Math.ceil(row.bytes / partBytes) ||
      !digestPattern.test(digest)
    )
      fail(400, '分片参数无效')
    const expected = Math.min(partBytes, row.bytes - (n - 1) * partBytes)
    const data = await c.req.arrayBuffer()
    if (data.byteLength !== expected || hex(await crypto.subtle.digest('SHA-256', data)) !== digest)
      fail(400, '分片大小或校验值不匹配')
    const { DB, PACKAGES } = c.env
    const existing = await DB.prepare('SELECT digest FROM upload_parts WHERE upload_id=? AND number=?')
      .bind(row.id, n)
      .first<{ digest: string }>()
    if (existing) {
      if (existing.digest !== digest) fail(409, '分片内容已改变，请重新选择文件')
      return c.json({ ok: true })
    }
    const upload = PACKAGES.resumeMultipartUpload(row.object_key, row.multipart_id)
    const { etag } = await upload.uploadPart(n, data)
    await DB.prepare(
      'INSERT INTO upload_parts(upload_id,number,etag,digest) VALUES (?,?,?,?) ON CONFLICT(upload_id,number) DO UPDATE SET etag=excluded.etag,digest=excluded.digest',
    )
      .bind(row.id, n, etag, digest)
      .run()
    return c.json({ ok: true })
  },
)

export async function finishUpload(env: Env, row: Upload) {
  const { DB, PACKAGES } = env
  // Keep cleanup from claiming an object while a last-minute publish is committing.
  if (row.expires < now() + 3600) {
    const guarded = await DB.prepare(
      'UPDATE package_uploads SET expires=MAX(expires,?) WHERE id=? AND expires>?',
    )
      .bind(now() + 3600, row.id, now())
      .run()
    if (!guarded.meta.changes) fail(409, '上传记录已过期，请重试')
  }
  // An interrupted publish may already have completed the private R2 object.
  let object = await PACKAGES.head(row.object_key)
  if (!object) {
    const { results } = await DB.prepare(
      'SELECT number AS partNumber,etag FROM upload_parts WHERE upload_id=? ORDER BY number',
    )
      .bind(row.id)
      .all<R2UploadedPart>()
    if (
      results.length !== Math.ceil(row.bytes / partBytes) ||
      results.some((p, i) => p.partNumber !== i + 1)
    )
      fail(409, '部分分片尚未上传，请重试')
    const upload = PACKAGES.resumeMultipartUpload(row.object_key, row.multipart_id)
    object = await upload.complete(results).catch(async (error) => {
      const completed = await PACKAGES.head(row.object_key)
      if (!completed) throw error
      return completed
    })
  }
  if (object.size !== row.bytes) fail(400, '安装包大小不符')
}

export async function cleanupUploads(env: Env) {
  const { DB, PACKAGES } = env
  const { results } = await DB.prepare('SELECT * FROM package_uploads WHERE expires<=? LIMIT 8')
    .bind(now())
    .all<Upload>()
  for (const row of results) {
    if (!row.published_id) {
      if (await PACKAGES.head(row.object_key)) await PACKAGES.delete(row.object_key)
      else
        await PACKAGES.resumeMultipartUpload(row.object_key, row.multipart_id)
          .abort()
          .catch(() => {})
    }
    await DB.prepare('DELETE FROM package_uploads WHERE id=?').bind(row.id).run()
  }
}
