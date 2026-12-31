// 手动刷新静态官网，不使用桌面端会话，也不在打包时联网。
import { readFileSync, writeFileSync, renameSync, rmSync, lstatSync } from 'node:fs'
import { join } from 'node:path'

const site = join(import.meta.dirname, '../website')
const catalog = join(site, 'apps.json')
const icons = join(site, 'public/apps')
for (const dir of [site, join(site, 'public'), icons]) {
  if (!lstatSync(dir).isDirectory()) throw Error(`目录无效或为链接：${dir}`)
}

async function get(path, type) {
  const response = await fetch('https://orbit-shelf-api.clean-api.workers.dev/api' + path, {
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
  })
  if (response.status !== 200 || response.headers.get('content-type')?.split(';')[0] !== type)
    throw Error(`请求 ${path} 失败（HTTP ${response.status}）`)
  return response
}

const safeId = (id) =>
  typeof id === 'string' &&
  /^[a-z0-9][a-z0-9_-]{0,95}$/.test(id) &&
  !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/.test(id)

if (!lstatSync(catalog).isFile()) throw Error('官网目录快照必须是普通文件')
const previous = JSON.parse(readFileSync(catalog, 'utf8'))
const store = await (await get('/store', 'application/json')).json()
if (!Array.isArray(previous) || !Array.isArray(store.apps) || store.user !== null)
  throw Error('无法确认公开应用列表，未刷新官网')

const ids = new Set()
const apps = []
for (const { id, name, summary, category, icon, visibility, published } of store.apps) {
  if (id === 'orbit-shelf' || visibility !== 'public' || published !== true || icon !== true)
    continue
  if (
    !safeId(id) ||
    ids.has(id) ||
    ![name, summary, category].every((s) => typeof s === 'string' && s.trim())
  )
    throw Error('应用 ID 或资料无效，未刷新官网')
  ids.add(id)
  apps.push({ id, name, summary, category, icon: `/apps/${id}.png` })
}
if (!apps.length) throw Error('没有可展示的公开应用，保留原快照')

// 全部获取并校验成功后才写入，避免网络中断导致目录和图标不匹配。
const images = await Promise.all(
  apps.map(async ({ id }) => {
    const res = await get(`/apps/${id}/icon`, 'image/png')
    const png = Buffer.from(await res.arrayBuffer())
    if (
      png.length < 57 ||
      png.length > 524288 ||
      png.subarray(0, 16).toString('hex') !== '89504e470d0a1a0a0000000d49484452' ||
      !png.readUInt32BE(16) ||
      !png.readUInt32BE(20) ||
      png.subarray(-12).toString('hex') !== '0000000049454e44ae426082'
    )
      throw Error(`${id} 的图标不是有效的 PNG 或超过 512 KiB`)
    return png
  }),
)

function replace(file, data) {
  const temp = file + '.' + crypto.randomUUID() + '.tmp'
  try {
    writeFileSync(temp, data, { flag: 'wx' })
    renameSync(temp, file)
  } finally {
    rmSync(temp, { force: true })
  }
}
apps.forEach(({ id }, i) => replace(join(icons, id + '.png'), images[i]))
replace(catalog, JSON.stringify(apps, null, 2) + '\n')
for (const { id, icon } of previous) {
  if (safeId(id) && icon === `/apps/${id}.png` && !ids.has(id))
    rmSync(join(icons, id + '.png'), { force: true })
}
console.log(`官网静态目录已刷新，共 ${apps.length} 款公开应用`)
