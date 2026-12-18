import { createServer } from 'node:net'

const hostname = '127.0.0.1'
const port = 8788
const origin = 'http://' + hostname + ':' + port
const probe = createServer()
const bindError = await new Promise((resolve) => {
  probe.once('error', resolve)
  probe.listen(port, hostname, () => probe.close(() => resolve(null)))
})
if (bindError) {
  if (bindError.code !== 'EADDRINUSE') throw bindError
  const health = await fetch(origin + '/api/health', {
    redirect: 'error',
    signal: AbortSignal.timeout(3000),
  })
    .then((response) => (response.ok ? response.json() : null))
    .catch(() => null)
  if (health?.service === 'orbit-shelf-api' && health.ok && health.maxPackage >= 2 ** 31) {
    console.log('Orbit 后端已在运行，可直接打开星轨。关闭本窗口不影响现有服务。')
    process.exit(0)
  }
  if (health?.ok && typeof health.loginReady === 'boolean') {
    console.error('检测到旧版 Orbit 后端。请先在原服务窗口按 Ctrl+C，再启动新版。')
  } else {
    console.error('本机 8788 端口被占用，未检测到可用的 Orbit 后端。请检查占用该端口的程序。')
  }
  process.exit(1)
}

console.log('正在启动 Orbit 本机后端。请保留此窗口，按 Ctrl+C 可停止服务。')
const { unstable_startWorker: startWorker } = await import('wrangler')
const worker = await startWorker({
  config: 'wrangler.jsonc',
  dev: {
    remote: false,
    server: { hostname, port },
    inspector: false,
    watch: !process.argv.includes('--no-watch'),
  },
})
await worker.ready
console.log('Orbit API', (await worker.url).origin)
process.once('SIGINT', () => worker.dispose())
process.once('SIGTERM', () => worker.dispose())
