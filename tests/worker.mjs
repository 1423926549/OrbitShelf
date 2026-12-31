import { Miniflare } from 'miniflare'
import { build } from 'esbuild'
import { readFileSync } from 'node:fs'
import { createHash, createHmac, pbkdf2Sync } from 'node:crypto'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { localAdmin } from '../scripts/local-admin.mjs'

const hash = (value) => createHash('sha256').update(value).digest('hex')
const source = await build({
  entryPoints: ['worker/index.ts'],
  bundle: true,
  platform: 'browser',
  format: 'esm',
  write: false,
})
const master = 'AB12'.repeat(8)
const mf = new Miniflare({
  modules: true,
  script: source.outputFiles[0].text,
  compatibilityDate: '2026-06-01',
  d1Databases: ['DB'],
  r2Buckets: ['PACKAGES'],
  bindings: { ORBIT_AUTH_KEY: hash('test-only') },
  outboundService: async () => {
    throw Error('Unexpected outbound request')
  },
})
try {
  const db = await mf.getD1Database('DB')
  const migrate = (names) => db.batch(
    names
      .map((name) => readFileSync('worker/migrations/' + name + '.sql', 'utf8'))
      .join('\n')
      .split(';')
      .filter((x) => x.trim())
      .map((s) => db.prepare(s)),
  )
  await migrate([
    '0001_store',
    '0002_invites',
    '0003_uploads',
    '0004_activation',
    '0005_featured',
    '0006_publish_nonces',
    '0007_developers',
  ])
  const req = (url, token, method = 'GET', body, headers = {}) =>
    mf.dispatchFetch('http://localhost/api' + url, {
      method,
      headers: { ...headers, ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body,
    })
  const expect = async (p, status = 200) => {
    const r = await p,
      body = await r.text()
    assert.equal(r.status, status, body)
    return JSON.parse(body)
  }
  const post = (path, data = {}, token) =>
    req(path, token, 'POST', JSON.stringify(data), { 'Content-Type': 'application/json' })
  const sign = async (login, invite, password = 'orbit-test-password') => {
    const { salt } = await expect(post('/auth/salt', { login }))
    const proof = pbkdf2Sync(password, salt, 600000, 32, 'sha256').toString('hex')
    return post('/auth/' + (invite ? 'register' : 'login'), { login, proof, invite, owner: true })
  }
  await localAdmin(db, hash('test-only'))
  const activation = crypto.randomUUID()
  const activationHash = createHmac('sha256', Buffer.from(hash('test-only'), 'hex'))
    .update('activate:v1:' + activation)
    .digest('hex')
  await db.prepare('UPDATE accounts SET activation_hash=? WHERE owner=1').bind(activationHash).run()
  const adminSalt = (await expect(post('/auth/salt', { login: 'admin' }))).salt
  const proofFor = (password) => pbkdf2Sync(password, adminSalt, 600000, 32, 'sha256').toString('hex')
  const setup = {
    login: 'admin',
    proof: proofFor('123456'),
    next: proofFor('activated-admin-password'),
    activation,
  }
  assert.deepEqual(await expect(sign('admin', undefined, '123456')), { activationRequired: true })
  await expect(post('/auth/login', { ...setup, activation: 'wrong' }), 401)
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM sessions').first()).n, 0)
  const activated = await expect(post('/auth/login', setup))
  assert.equal((await expect(req('/store', activated.token))).user.owner, true)
  await expect(post('/auth/login', setup), 401)
  await expect(post('/auth/password', { current: setup.next, next: setup.proof }, activated.token))
  await expect(post('/auth/logout', {}, activated.token))
  await db.prepare('DELETE FROM login_limits').run()
  console.log('PASS · owner activation, default password lock and replay rejection')
  const login = async (id) =>
    (await expect(id === 1 ? sign('admin', undefined, '123456') : sign('tester' + id))).token
  await expect(sign('nobody', 'ffff'), 400)
  let owner = await login(1)
  const ownerId = (await expect(req('/store', owner))).user.id
  await expect(sign('tester8', master), 400)
  const issue = () => expect(post('/admin/invites', {}, owner), 201)
  const invitation = await issue()
  assert.match(invitation.code, /^(?=.*[A-Z])(?=.*\d)[A-Z\d]{6}$/)
  const pending = await expect(req('/admin/invites', owner))
  assert.equal(pending[0].hint, invitation.code.slice(-2))
  assert(!JSON.stringify(pending).includes(invitation.code))
  await expect(sign('ADMIN', invitation.code), 409)
  const friend = (await expect(sign('tester2', invitation.code.toLowerCase()), 201)).token
  if (process.argv.includes('--publisher')) {
    const { port } = await mf.ready
    await new Promise((resolve, reject) => {
      const child = spawn(
        'cargo',
        [
          'test',
          '--release',
          '--manifest-path',
          'src-tauri/Cargo.toml',
          'publish_isolated',
          '--',
          '--ignored',
          '--nocapture',
        ],
        {
          stdio: 'inherit',
          env: {
            ...process.env,
            ORBIT_TEST_PORT: port,
            ORBIT_TEST_OWNER: owner,
            ORBIT_TEST_MEMBER: friend,
          },
        },
      )
      child.on('error', reject)
      child.on('exit', (code) => (code === 0 ? resolve() : reject(Error('publisher test failed'))))
    })
    const created = (await expect(req('/store', owner))).apps
    assert.equal(created.length, 2)
    assert.equal((await expect(req('/store'))).apps.length, 1)
    for (const item of created) {
      assert.equal(item.version, '0.2.0')
      const data = await req('/apps/' + item.id + '/download', owner)
      assert.equal(hash(Buffer.from(await data.arrayBuffer())), item.sha256)
    }
    await db.prepare('DELETE FROM apps').run()
    console.log('PASS · Windows CLI created and upgraded public and private apps')
  }
  const friendId = (await expect(req('/store', friend))).user.id
  await expect(sign('tester3', invitation.code), 400)
  const other = (await expect(sign('tester3', (await issue()).code), 201)).token
  assert.equal((await expect(req('/store', await login(1)))).user.id, ownerId)
  await expect(sign('tester2', undefined, 'wrong-password'), 401)
  await expect(post('/admin/invites', {}, friend), 403)
  await expect(post('/admin/users/' + ownerId, { disabled: true }, owner), 403)
  await expect(post('/admin/users/' + friendId, { disabled: true }, friend), 403)
  await expect(post('/auth/device'), 404)
  const revoked = await issue()
  await expect(req('/admin/invites/' + revoked.id, owner, 'DELETE'))
  await expect(sign('星轨成员', revoked.code), 400)
  const expired = await issue()
  await db.prepare('UPDATE invites SET expires=0').run()
  await expect(sign('星轨成员', expired.code), 400)
  assert.equal((await db.prepare('SELECT count(*) n FROM users').first()).n, 3)
  await expect(req('/admin/invites', friend), 403)
  await expect(req('/admin/invites/' + expired.id, friend, 'DELETE'), 403)
  const storage = JSON.stringify(await db.prepare('SELECT * FROM accounts').all())
  assert(!storage.includes('orbit-test-password'))
  assert(!storage.includes(master))
  const denied = { login: 'unknown', proof: '0'.repeat(64) }
  for (let i = 0; i < 12; i++) await expect(post('/auth/login', denied), 401)
  await expect(post('/auth/login', denied), 429)
  await db.prepare('DELETE FROM login_limits').run()
  assert.equal(
    (await db.prepare('SELECT hash FROM sessions WHERE hash=?').bind(hash(owner)).first()).hash,
    hash(owner),
  )
  assert.equal((await expect(req('/store', owner))).user.owner, true)
  assert.equal((await expect(req('/store', friend))).user.owner, false)
  await expect(req('/store', null, 'GET', null, { Origin: 'https://untrusted.example' }), 403)
  await expect(req('/admin/users', friend), 403)
  await expect(req('/admin/apps', friend, 'POST'), 403)
  await expect(req('/admin/apps', null, 'POST'), 403)
  await expect(req('/publish/apps'), 401)
  assert.equal((await expect(req('/admin/users', owner))).length, 3)
  const bytes = Buffer.from('sample package, never executed')
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    'base64',
  )
  const upload = async (visibility, values = {}, publisher) => {
    const form = new FormData()
    for (const [k, v] of Object.entries({
      name: '星轨 ' + visibility,
      summary: '测试',
      category: '工具',
      version: '0.1.0',
      visibility,
      allowed: friendId,
      sha256: hash(bytes),
      ...values,
    }))
      form.set(k, v)
    form.set('package', new Blob([bytes]), 'test.exe')
    form.set('icon', new Blob([png], { type: 'image/png' }), 'test.png')
    if (!values.removeBanner) form.set('banner', new Blob([png], { type: 'image/png' }), 'banner.png')
    const encoded = new globalThis.Response(form)
    return req(
      publisher ? '/publish/apps' : '/admin/apps',
      publisher ?? owner,
      'POST',
      await encoded.arrayBuffer(),
      {
        'Content-Type': encoded.headers.get('Content-Type'),
      },
    )
  }
  const ids = {}
  const partSize = 8 * 1024 * 1024
  const firstPart = Buffer.alloc(partSize, 0x61)
  const full = process.argv.includes('--large')
  const count = full ? 255 : 4
  const lastPart = full ? Buffer.alloc(partSize, 0x62) : Buffer.from('last part')
  const fingerprint = createHash('sha256')
  for (let i = 0; i < count; i++) fingerprint.update(firstPart)
  const meta = {
    id: crypto.randomUUID(),
    appId: '',
    extension: 'exe',
    bytes: count * partSize + lastPart.length,
    version: '0.1.0',
    sha256: fingerprint.update(lastPart).digest('hex'),
  }
  const begin = () => post('/admin/uploads', meta, owner)
  const putPart = (number, data, checksum = hash(data)) =>
    req('/admin/uploads/' + meta.id + '/' + number + '?sha256=' + checksum, owner, 'PUT', data)
  await expect(post('/admin/uploads', meta, friend), 403)
  await expect(post('/admin/uploads', { ...meta, bytes: 2 ** 31 + 1 }, owner), 400)
  await expect(post('/admin/uploads', { ...meta, id: crypto.randomUUID(), bytes: 2 ** 31 }, owner))
  assert.deepEqual((await expect(begin())).parts, [])
  await expect(putPart(1, lastPart.subarray(0, 5)), 400)
  await expect(putPart(1, firstPart, '0'.repeat(64)), 400)
  await expect(putPart(1, firstPart))
  await expect(putPart(1, firstPart))
  assert.deepEqual((await expect(begin())).parts, [1])
  const publishParts = async () => {
    const form = new FormData()
    for (const [k, v] of Object.entries({
      name: '分片测试',
      summary: '测试',
      category: '工具',
      visibility: 'members',
      version: meta.version,
      sha256: meta.sha256,
      uploadId: meta.id,
    }))
      form.set(k, v)
    const encoded = new Response(form)
    return req('/admin/apps', owner, 'POST', await encoded.arrayBuffer(), {
      'Content-Type': encoded.headers.get('Content-Type'),
    })
  }
  await expect(publishParts(), 409)
  for (let i = 2; i <= count; i++) {
    await expect(putPart(i, firstPart))
    if (full && i % 32 === 0) console.log('Uploaded', i * 8, 'MiB')
  }
  await expect(putPart(count + 1, lastPart))
  const largeId = (await expect(publishParts(), 201)).id
  assert.equal((await expect(publishParts())).id, largeId)
  const largePath = '/apps/' + largeId + '/download'
  await expect(req(largePath, null, 'GET', null, { Range: 'bytes=1-' }), 401)
  const tail = await req(largePath, friend, 'GET', null, { Range: 'bytes=' + count * partSize + '-' })
  assert.equal(tail.status, 206)
  assert.equal(hash(Buffer.from(await tail.arrayBuffer())), hash(lastPart))
  const whole = await req(largePath, owner)
  const actual = createHash('sha256')
  for await (const chunk of whole.body) actual.update(chunk)
  assert.equal(actual.digest('hex'), meta.sha256)
  await db.prepare('UPDATE package_uploads SET expires=0').run()
  await mf.getWorker().then((w) => w.scheduled())
  assert.equal((await db.prepare('SELECT count(*) as n FROM upload_parts').first()).n, 0)
  assert.equal((await db.prepare('SELECT count(*) as n FROM package_uploads').first()).n, 0)
  const preserved = await req(largePath, owner, 'GET', null, { Range: 'bytes=0-1' })
  assert.equal(preserved.status, 206)
  assert.equal(await preserved.text(), 'aa')
  await db.prepare('DELETE FROM apps WHERE id=?').bind(largeId).run()
  console.log(
    'PASS ·',
    meta.bytes,
    'bytes, multipart integrity, retry, resume, replay, range and permissions',
  )
  for (const v of ['public', 'members', 'selected', 'owner']) {
    const res = await upload(
      v,
      v === 'selected' ? { banner: new Blob([png], { type: 'image/png' }) } : {},
    )
    if (res.status !== 201) console.log('Upload failure', res.status, await res.clone().text())
    ids[v] = (await expect(res, 201)).id
  }
  const bad = await upload('public', { name: '校验失败', sha256: 'a'.repeat(64) })
  assert.equal(bad.status, 400, await bad.text())
  await expect(upload('public', { id: ids.public }), 409)
  await expect(upload('public', { id: ids.public, version: '0.2.0' }))
  const competing = await Promise.all(
    ['0.4.0', '0.3.0'].map((version) =>
      upload('public', { id: ids.public, version, name: '并发版本 ' + version }),
    ),
  )
  assert(competing.every((r) => r.status === 200 || r.status === 409))
  assert(competing.some((r) => r.ok))
  const latest = (await expect(req('/store', owner))).apps.find((a) => a.id === ids.public)
  assert.equal(latest.version, competing[0].ok ? '0.4.0' : '0.3.0')
  assert.equal(latest.name, '并发版本 ' + latest.version)
  const apps = async (token) => (await expect(req('/store', token))).apps
  assert.equal((await apps()).length, 2)
  assert.equal((await apps(friend)).length, 3)
  assert.equal((await apps(other)).length, 2)
  assert.equal((await apps(owner)).length, 4)
  assert(!(await apps(friend)).some((a) => 'allowed' in a || 'object_key' in a))
  const route = (v, action) => '/apps/' + ids[v] + '/' + action
  for (const [token, visible] of [
    [null, ['public']],
    [friend, ['public', 'members', 'selected']],
    [other, ['public', 'members']],
    [owner, Object.keys(ids)],
  ]) {
    for (const v of Object.keys(ids)) {
      const r = await req(route(v, 'download'), token)
      assert.equal(r.status, visible.includes(v) ? 200 : v === 'members' ? 401 : 404)
      if (r.ok) assert.equal(hash(Buffer.from(await r.arrayBuffer())), hash(bytes))
    }
  }
  await expect(req(route('public', 'download') + '?version=0.1.0'), 409)
  await expect(req(route('selected', 'icon'), other), 404)
  await expect(req(route('selected', 'banner'), other), 404)
  const banner = await req(route('selected', 'banner'), friend)
  assert.equal(banner.headers.get('Content-Type'), 'image/png')
  assert.equal(hash(new Uint8Array(await banner.arrayBuffer())), hash(png))
  await expect(upload('selected', { id: ids.selected, version: '0.1.1' }))
  assert.equal((await req(route('selected', 'banner'), friend)).status, 200)
  const featuredIds = async (token) => (await apps(token)).filter((a) => a.featured).map((a) => a.id)
  await db.prepare('UPDATE apps SET featured=1').run()
  await migrate(['0008_single_featured'])
  assert.deepEqual(await featuredIds(owner), [ids.selected])
  await assert.rejects(
    db.prepare('UPDATE apps SET featured=1 WHERE id=?').bind(ids.public).run(),
    /UNIQUE constraint failed/,
  )
  await expect(upload('selected', { id: ids.selected, version: '0.1.2', removeBanner: '1' }))
  assert.deepEqual(await featuredIds(owner), [])
  await expect(req(route('selected', 'banner'), friend), 404)
  assert.equal((await req(route('selected', 'icon'), friend)).status, 200)
  await expect(req(route('selected', 'favorite'), friend, 'PUT'))
  assert((await apps(friend)).find((a) => a.id === ids.selected).favorite)
  assert(!(await apps(owner)).find((a) => a.id === ids.selected).favorite)
  const edit = (token, v, data) =>
    req('/admin/apps/' + ids[v], token, 'PATCH', JSON.stringify(data), {
      'Content-Type': 'application/json',
    })
  await expect(edit(friend, 'public', { published: false }), 403)
  await expect(edit(owner, 'public', { featured: true }))
  await expect(edit(owner, 'selected', { featured: true }), 400)
  assert.deepEqual(await featuredIds(owner), [ids.public])
  await expect(upload('selected', { id: ids.selected, version: '0.1.3' }))
  await expect(edit(owner, 'selected', { featured: true }))
  assert.deepEqual(await featuredIds(owner), [ids.selected])
  assert.deepEqual(await featuredIds(other), [])
  await expect(edit(owner, 'public', { featured: false }))
  assert.deepEqual(await featuredIds(owner), [ids.selected])
  await expect(edit(owner, 'public', { featured: true }))
  assert.deepEqual(await featuredIds(owner), [ids.public])
  assert.deepEqual(await featuredIds(other), [ids.public])
  await expect(edit(owner, 'public', { featured: false }))
  assert.deepEqual(await featuredIds(owner), [])
  await Promise.all(
    ['public', 'selected'].map((id) => expect(edit(owner, id, { featured: true }))),
  )
  assert.equal((await featuredIds(owner)).length, 1)
  await expect(edit(owner, 'selected', { featured: true }))
  await expect(edit(friend, 'selected', { featured: false }), 403)
  await expect(edit(owner, 'selected', { published: false }))
  assert.deepEqual(await featuredIds(owner), [])
  console.log('PASS single featured migration, replacement, access, cancellation and delisting')
  await expect(req(route('selected', 'download'), friend), 404)
  const grant = (developer, assigned = []) =>
    post('/admin/developers/' + friendId, { developer, assigned }, owner)
  await expect(req('/publish/apps', friend), 403)
  await expect(req('/admin/developers', friend), 403)
  await expect(grant(true, ['orbit-shelf']), 400)
  await expect(grant(true, [ids.members]))
  const list = async () => (await expect(req('/publish/apps', friend))).apps
  assert.deepEqual(
    (await list()).map((a) => a.id),
    [ids.members],
  )
  await expect(upload('public', { id: ids.owner, version: '2.0.0' }, friend), 403)
  await expect(
    post('/publish/uploads', { ...meta, id: crypto.randomUUID(), appId: ids.owner }, friend),
    403,
  )
  await expect(upload('public', { name: '星轨 members', id: ids.members, version: '2.0.0' }, friend))
  assert.equal((await list())[0].visibility, 'members')
  const created = (await expect(upload('public', { name: '开发者首发' }, friend), 201)).id
  await expect(upload('public', { name: '开发者首发', id: created, version: '0.1.1' }, friend))
  await expect(grant(true))
  assert.deepEqual(
    (await list()).map((a) => a.id),
    [created],
  )
  assert(
    (await expect(req('/admin/developers', owner)))
      .find((d) => d.id === friendId)
      .owned.includes(created),
  )
  await expect(grant(false))
  await expect(req('/publish/apps', friend), 403)
  await expect(upload('public', { name: '开发者首发', id: created, version: '0.1.2' }, friend), 403)
  console.log('PASS developer grants, ownership, collaborator updates, revocation')
  await expect(req('/auth/logout', friend, 'POST'))
  await expect(req('/store', friend), 401)
  const second = await login(2)
  await expect(post('/admin/users/' + friendId, { disabled: true }, owner))
  await expect(req('/store', second), 401)
  await expect(sign('tester2'), 401)
  await expect(post('/admin/users/' + friendId, { disabled: false }, owner))
  await expect(req('/store', second), 401)
  await login(2)
  const race = (await issue()).code
  const results = await Promise.all([sign('first', race), sign('second', race)])
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 400])
  const { salt } = await expect(post('/auth/salt', { login: 'tester2' }))
  const derive = (p) => pbkdf2Sync(p, salt, 600000, 32, 'sha256').toString('hex')
  const account = await login(2),
    oldSession = await login(2)
  const next = derive('replacement-password')
  await expect(post('/auth/password', { current: 'b'.repeat(64), next }, account), 400)
  await expect(post('/auth/password', { current: derive('orbit-test-password'), next }, account))
  await expect(req('/store', oldSession), 401)
  await expect(req('/store', account))
  await expect(sign('tester2'), 401)
  const another = (await expect(sign('tester2', undefined, 'replacement-password'))).token
  await db.prepare('DELETE FROM login_limits').run()
  const reset = (token, id, body) => post('/admin/users/' + id + '/reset-password', body, token)
  const replacement = { login: 'tester2', next: derive('admin-assigned-password') }
  await expect(reset(undefined, friendId, replacement), 403)
  await expect(reset(other, friendId, replacement), 403)
  await expect(reset(owner, ownerId, { ...replacement, login: 'admin' }), 403)
  await expect(reset(owner, 'unknown', replacement), 404)
  await expect(reset(owner, friendId, { login: 'tester2', next: 'bad' }), 400)
  await expect(reset(owner, friendId, { ...replacement, login: 'tester3' }), 409)
  await expect(req('/store', account))
  assert.deepEqual(await expect(reset(owner, friendId, replacement)), { ok: true })
  await expect(req('/store', account), 401)
  await expect(req('/store', another), 401)
  await expect(req('/store', owner))
  await expect(req('/store', other))
  await expect(sign('tester2', undefined, 'replacement-password'), 401)
  const renewed = (await expect(sign('tester2', undefined, 'admin-assigned-password'))).token
  assert.equal((await expect(req('/store', renewed))).user.id, friendId)
  await expect(post('/admin/users/' + friendId, { disabled: true }, owner))
  await expect(reset(owner, friendId, { login: 'tester2', next: derive('disabled-password') }))
  await expect(sign('tester2', undefined, 'disabled-password'), 401)
  await expect(post('/admin/users/' + friendId, { disabled: false }, owner))
  await expect(sign('tester2', undefined, 'disabled-password'))
  console.log('PASS owner-only member password reset, session revocation and disabled state')
  await db.prepare('UPDATE sessions SET expires=0').run()
  await expect(req('/store', owner), 401)
  await mf.getWorker().then((w) => w.scheduled())
  assert.equal((await db.prepare('SELECT count(*) as n FROM sessions').first()).n, 0)
  console.log(
    'PASS · password + single-use invites, revocation, account lockout, sessions, D1, R2, favorites, owner controls, four access levels',
  )
  if (process.argv.includes('--ui')) {
    await db.prepare('DELETE FROM apps').run()
    owner = await login(1)
    for (const name of ['声屿', '光屿', '轻笺', '拾色', '归档', '帧选', '像素爪', '星灯'].reverse()) {
      await expect(
        upload('public', {
          name,
          category: ['光屿', '帧选'].includes(name) ? '摄影' : '工具',
          summary: name === '声屿' ? '白噪音' : '测试',
        }),
        201,
      )
    }
    const url = (await mf.ready).origin
    await new Promise((resolve, reject) => {
      const test = spawn('python', ['-X', 'utf8', 'tests/check_ui.py', url], { stdio: 'inherit' })
      test.on('error', reject)
      test.on('exit', (code) => (code === 0 ? resolve() : reject(Error('UI test failed'))))
    })
  }
} finally {
  await mf.dispose()
}
