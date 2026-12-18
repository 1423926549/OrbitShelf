import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { getPlatformProxy } from 'wrangler'
import { localAdmin } from './local-admin.mjs'

const file = '.dev.vars'
const config = existsSync(file) ? readFileSync(file, 'utf8') : ''
if (!/^ORBIT_AUTH_KEY=["']?[0-9a-f]{64}["']?\s*$/m.test(config)) {
  if (/^\s*ORBIT_AUTH_KEY\s*=\s*(?!""\s*$|''\s*$)\S/m.test(config)) throw Error('无效密钥，停止初始化')
  const kept = config
    .split(/\r?\n/)
    .filter((s) => !/^\s*ORBIT_AUTH_KEY\s*=/.test(s))
    .join('\n')
    .trimEnd()
  writeFileSync(file, kept + '\nORBIT_AUTH_KEY="' + randomBytes(32).toString('hex') + '"\n', {
    mode: 0o600,
  })
}
const proxy = await getPlatformProxy({
  configPath: 'wrangler.jsonc',
  persist: { path: '.wrangler/state/v3' },
  remoteBindings: false,
})
try {
  console.log(
    await localAdmin(proxy.env.DB, proxy.env.ORBIT_AUTH_KEY, process.argv.includes('--adopt-owner')),
  )
} finally {
  await proxy.dispose()
}
