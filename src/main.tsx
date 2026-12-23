import { Developers } from './Developers'
import { useAppImage, syncImages } from './images'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { invoke, isTauri } from '@tauri-apps/api/core'
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  Download,
  LoaderCircle,
  LockKeyhole,
  FolderPlus,
  UserRound,
  Settings,
  Users,
  Code2,
  Heart,
  Monitor,
  Play,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react'
import { Sky, Featured } from './Featured'
import {
  categories as groups,
  visibilityLabels,
  type StoreItem as Item,
  type StoreState,
} from '../shared/store'
import * as api from './api'
import { Login, Members, ChangePassword } from './Account'
import { Editor } from './Editor'
import { ScrollOverlay } from './ScrollOverlay'
import { WindowControls } from './WindowControls'
import { DownloadSettings } from './Settings'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { useAlerts } from './useAlerts'
import { Alerts } from './Alerts'
import './styles.css'
import './alerts.css'

type UninstallPlan = { name: string; path: string; version: string; direct: boolean }
type Tab = '发现' | '分类' | '应用库' | '管理'
type Popup =
  | 'uninstall'
  | 'developers'
  | 'account'
  | 'settings'
  | 'edit'
  | 'confirm'
  | 'members'
  | 'password'
  | null
const categories = ['全部', ...groups]
const guest: StoreState = { user: null, apps: [], loginReady: false }
const savedKey = 'orbit:downloads:' + api.origin
function newer(current: string | undefined, next: string) {
  if (!current || !/^v?\d+(?:\.\d+)*$/i.test(current)) return false
  const parts = current.replace(/^v/i, '').split('.').map(Number)
  const latest = next.split('.').map(Number)
  for (let i = 0; i < Math.max(parts.length, latest.length); i++) {
    const delta = (latest[i] ?? 0) - (parts[i] ?? 0)
    if (delta) return delta > 0
  }
  return false
}
function downloads(key: string): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(key) || '{}') || {}
  } catch {
    return {}
  }
}
function SymbolIcon({ app }: { app: Item }) {
  const src = useAppImage(app, 'icon')
  return src ? (
    <img className="symbol" alt="" src={src} />
  ) : (
    <span className="symbol fallback" aria-hidden="true">
      {app.name.slice(0, 1)}
    </span>
  )
}
function Logo() {
  return (
    <svg width="42" height="42" viewBox="0 0 40 40" aria-hidden="true" fill="none" color="#aecaff">
      <circle cx="20" cy="20" r="12.5" stroke="currentColor" strokeWidth="4.4" />
      <ellipse
        cx="20"
        cy="20"
        rx="21.5"
        ry="6.1"
        transform="rotate(-35 20 20)"
        stroke="currentColor"
        strokeWidth="2.2"
      />
      <circle cx="33.7" cy="7" r="3.5" fill="currentColor" />
    </svg>
  )
}
function Modal({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  const box = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = box.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog ref={box} onCancel={onClose} aria-labelledby="dialog-title">
      <div className="modal">
        <button aria-label="关闭" className="close" onClick={onClose}>
          <X size={20} />
        </button>
        {children}
      </div>
    </dialog>
  )
}

function Store() {
  const [tab, setTab] = useState<Tab>('发现')
  const [selection, setDetail] = useState<Item>()
  const [category, setCategory] = useState('全部')
  const [search, setSearch] = useState('')
  const [adminStatus, setAdminStatus] = useState('全部')
  const [adminGroup, setAdminGroup] = useState('')
  const [adminAccess, setAdminAccess] = useState('')
  const [library, setLibrary] = useState('本机应用')
  const [data, setData] = useState<StoreState>(guest)
  const [editing, setEditing] = useState<Item>()
  const [connection, setConnection] = useState<'pending' | 'ready' | 'offline'>('pending')
  const [pending, setPending] = useState('')
  const [saved, setSaved] = useState(() => downloads(savedKey))
  const [installed, setInstalled] = useState<Record<string, string>>({})
  const scanId = useRef(0)
  const [removal, setRemoval] = useState<{ app: Item; plan: UninstallPlan }>()
  const [watchRemoval, setWatchRemoval] = useState<Item>()
  const [opening, setOpening] = useState('')
  const [progress, setProgress] = useState('')
  const [autoInstall, setAutoInstall] = useState(isTauri)
  const [preferencesReady, setPreferencesReady] = useState(false)
  const [backgroundSettings, setBackgroundSettings] = useState(false)
  useEffect(() => {
    if (isTauri())
      invoke<{ autoInstall: boolean }>('download_settings')
        .then((p) => {
          setAutoInstall(p.autoInstall)
          setPreferencesReady(true)
        })
        .catch(() => notice('无法读取下载设置'))
  }, [])
  const sequence = useRef(0)
  const [popup, setPopup] = useState<Popup>(null)
  const [forget, setForget] = useState('')
  const [local, setLocal] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [toast, setToast] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const timeout = useRef<number>(0)
  const { user, apps: catalog } = data
  const latestCatalog = useRef(catalog)
  latestCatalog.current = catalog
  const owner = !!user?.owner
  const detail = catalog.find((a) => a.id === selection?.id)
  const available = catalog.filter((a) => a.published)
  const featured = available.filter((a) => a.featured && a.banner)
  const feature = featured[0] ?? available[0]
  const query = search.trim().toLowerCase()
  const canOpen = (a: Item) => Object.hasOwn(installed, a.id)
  const currentVersion = (a: Item) => (canOpen(a) ? installed[a.id] : saved[a.id])
  const visibleUpdates = available.filter(
    (a) =>
      canOpen(a) &&
      a.canDownload &&
      newer(installed[a.id], a.version) &&
      (autoInstall || a.version !== saved[a.id]),
  )
  const localName = (path: string) => path.replace(/^.*[\\/]/, '').replace(/\.exe$/i, '')
  const tabs: Tab[] = owner ? ['发现', '分类', '应用库', '管理'] : ['发现', '分类', '应用库']
  const notice = (message: string) => {
    window.clearTimeout(timeout.current)
    setToast(message)
    timeout.current = window.setTimeout(() => setToast(''), 3000)
  }
  async function detectInstalled(items: Item[]) {
    if (!isTauri()) return {}
    const seq = ++scanId.current
    try {
      const versions = await invoke<Record<string, string>>('installed_apps', {
        apps: items.filter((a) => a.published).map(({ id, name }) => ({ id, name })),
      })
      if (seq === scanId.current) setInstalled(versions)
      return versions
    } catch {
      if (seq === scanId.current) notice('无法读取本机安装记录，请刷新重试')
      return {}
    }
  }
  useEffect(() => {
    if (!isTauri() || !catalog.length) return
    const onFocus = () => {
      void detectInstalled(catalog)
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [catalog])
  // NSIS can hand off to a temporary copy and exit before its wizard finishes.
  // Keep the installation until a successful scan actually stops finding it.
  useEffect(() => {
    if (!watchRemoval) return
    const { id, name } = watchRemoval
    if (!available.some((a) => a.id === id)) {
      setWatchRemoval(undefined)
      return
    }
    if (!Object.hasOwn(installed, id)) {
      setWatchRemoval(undefined)
      const next = downloads(savedKey)
      delete next[id]
      setSaved(next)
      localStorage.setItem(savedKey, JSON.stringify(next))
      notice(name + ' 已卸载')
    }
  }, [installed, watchRemoval, catalog])
  useEffect(() => {
    if (!watchRemoval) return
    const timers = [1200, 3500, 8000, 16000, 32000, 60000].map((ms) =>
      window.setTimeout(() => void detectInstalled(latestCatalog.current), ms),
    )
    return () => timers.forEach((t) => window.clearTimeout(t))
  }, [watchRemoval])
  async function refresh(reloadImages = false) {
    const seq = ++sequence.current
    try {
      const store = await api.loadStore()
      if (seq !== sequence.current) return
      await detectInstalled(store.apps)
      if (seq !== sequence.current) return
      syncImages(store.apps, reloadImages)
      setData(store)
      setConnection('ready')
      if (!store.user?.owner) {
        setTab((t) => (t === '管理' ? '发现' : t))
        setPopup((v) => (v === 'edit' || v === 'members' ? null : v))
      }
    } catch (e) {
      if (seq === sequence.current) {
        setConnection('offline')
        notice((e as Error).message)
      }
    }
  }
  function resetAccount() {
    ++sequence.current
    syncImages([])
    setConnection('pending')
    setData(guest)
    setPopup(null)
    navigate('发现')
    refresh()
  }
  useEffect(() => {
    refresh()
    const expired = () => {
      resetAccount()
      notice('会话已失效，请重新登录')
    }
    window.addEventListener('orbit-logout', expired)
    const timer = isTauri()
      ? undefined
      : window.setInterval(() => {
          if (!document.hidden) refresh()
        }, 120000)
    return () => {
      window.removeEventListener('orbit-logout', expired)
      window.clearInterval(timer)
    }
  }, [])
  async function mutate(task: Promise<unknown>) {
    try {
      await task
      await refresh()
    } catch (e) {
      notice((e as Error).message)
    }
  }
  async function finishLogin(token: string) {
    const stored = await api.accept(token)
    setPopup(null)
    await refresh()
    notice(stored ? '登录成功' : '已登录，凭据仅保留到本次退出')
  }
  async function signOut() {
    setPopup(null)
    try {
      await api.logout()
    } catch {
      notice('请检查网络，会话可能尚未从服务端注销')
    } finally {
      resetAccount()
    }
  }
  useEffect(() => {
    if (isTauri())
      invoke<string[]>('local_apps')
        .then(setLocal)
        .catch((e) => notice(String(e)))
  }, [])
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (popup) return
      if (e.ctrlKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        input.current?.focus()
        input.current?.select()
      }
      if (e.key === 'Escape') {
        if (detail) setDetail(undefined)
        else {
          setSearch('')
          input.current?.blur()
        }
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [detail, popup])
  function navigate(t: Tab) {
    setTab(t)
    resetFilters()
    setCategory('全部')
    setDetail(undefined)
    setLibrary('本机应用')
  }
  function resetFilters() {
    setAdminStatus('全部')
    setAdminGroup('')
    setAdminAccess('')
    setSearch('')
  }
  async function choose() {
    if (!isTauri()) {
      notice('请使用 Orbit 桌面版添加本机应用')
      return
    }
    if (busy) return
    setBusy(true)
    try {
      const paths = await invoke<string[]>('choose_apps')
      if (paths.length > local.length)
        notice('已添加 ' + (paths.length - local.length) + ' 个本机应用')
      setLocal(paths)
    } catch (e) {
      notice(String(e))
    } finally {
      setBusy(false)
    }
  }
  function localRow(path: string) {
    return (
      <div className="row" key={path}>
        <div className="lead">
          <span className="computer">
            <Monitor />
          </span>
          <div className="text">
            <strong>{localName(path)}</strong>
            <small title={path}>{path}</small>
          </div>
        </div>
        <div className="inline">
          <button
            className="get app-action"
            data-action="open"
            onClick={() => invoke('open_app', { path }).catch((e) => notice(String(e)))}
          >
            <Play size={14} fill="currentColor" aria-hidden />
            启动
          </button>
          <button
            className="quiet"
            onClick={() => {
              setForget(path)
              setPopup('confirm')
            }}
          >
            移除
          </button>
        </div>
      </div>
    )
  }
  function openButton(a: Item, large = false, secondary = false) {
    const label = opening === a.id ? '打开中…' : '打开'
    return (
      <button
        className={(secondary ? 'link' : large ? 'primary' : 'get') + ' app-action'}
        data-action={opening === a.id ? 'busy' : 'open'}
        aria-busy={opening === a.id}
        aria-label={label + a.name}
        title={'打开' + a.name}
        disabled={!!opening || pending === a.id}
        onClick={async () => {
          setOpening(a.id)
          try {
            await invoke('open_installed', { id: a.id })
          } catch (e) {
            await detectInstalled(catalog)
            notice(String(e))
          } finally {
            setOpening('')
          }
        }}
      >
        {opening === a.id ? (
          <LoaderCircle size={16} aria-hidden />
        ) : (
          <Play size={large ? 16 : 14} fill="currentColor" aria-hidden />
        )}
        {label}
      </button>
    )
  }
  function uninstallButton(app: Item) {
    if (!canOpen(app)) return null
    return (
      <button
        className="remove-app"
        aria-label={'卸载' + app.name}
        disabled={busy || !!pending || !!opening}
        onClick={async () => {
          setBusy(true)
          try {
            const plan = await invoke<UninstallPlan>('uninstall_plan', { id: app.id })
            setRemoval({ app, plan })
            setPopup('uninstall')
          } catch (e) {
            notice(String(e))
            void detectInstalled(catalog)
          } finally {
            setBusy(false)
          }
        }}
      >
        <Trash2 size={15} />
        卸载
      </button>
    )
  }
  async function uninstall() {
    if (!removal || pending) return
    const { app, plan } = removal
    setPopup(null)
    setPending(app.id)
    setProgress('卸载中…')
    try {
      const status = await invoke<string>('uninstall_app', { id: app.id, confirmed: plan })
      if (status === 'cancelled') notice('已取消卸载')
      else {
        setWatchRemoval(app)
        notice(
          status === 'settings'
            ? '请在 Windows 中找到「' + (plan.name || app.name) + '」并选择卸载'
            : status === 'restart'
              ? '请重启电脑完成卸载'
              : '请在卸载向导中完成操作',
        )
      }
    } catch (e) {
      notice(String(e))
    } finally {
      await detectInstalled(latestCatalog.current)
      setPending('')
    }
  }
  async function installApp(a: Item): Promise<string> {
    if (watchRemoval?.id === a.id) setWatchRemoval(undefined)
    setPending(a.id)
    setProgress('下载中…')
    try {
      const { status } = await api.download(a, ({ phase, percent }) => {
        setProgress(
          phase === 'installing'
            ? '安装中…'
            : phase === 'verifying'
              ? '校验中…'
              : phase === 'retrying'
                ? '重连中…'
                : percent + '%',
        )
      })
      const next = { ...downloads(savedKey), [a.id]: a.version }
      setSaved(next)
      localStorage.setItem(savedKey, JSON.stringify(next))
      if (status !== 'saved') {
        const detected = await detectInstalled(catalog)
        if (status === 'installed' && !Object.hasOwn(detected, a.id)) {
          return '安装完成，未识别启动程序。可在应用库添加本机应用'
        }
      }
      return (
        a.name +
        {
          installed: ' 已安装',
          restart: ' 已安装，重启电脑后生效',
          wizard: ' 的安装程序已启动，请按向导提示操作',
          saved: isTauri() ? ' 已保存到下载目录' : ' 已校验，请在浏览器下载中查看',
        }[status]
      )
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      return message
    } finally {
      setPending('')
    }
  }
  const alerts = useAlerts({
    account: user?.id,
    catalog,
    updates: visibleUpdates,
    versions: installed,
    pending,
    progress,
    autoInstall,
    ready: connection === 'ready' && preferencesReady,
    offline: connection === 'offline',
    refresh,
    install: installApp,
    notice,
    settings: () => {
      setBackgroundSettings(true)
      setPopup('settings')
    },
    detail: (app) => {
      setPopup(null)
      navigate('发现')
      setDetail(app)
    },
  })
  function action(a: Item, large = false) {
    const update = visibleUpdates.includes(a)
    if (pending !== a.id && canOpen(a) && !update) return openButton(a, large)
    const kind =
      pending === a.id ? 'busy' : !a.canDownload ? 'locked' : update ? 'update' : 'install'
    const Icon = { busy: LoaderCircle, locked: LockKeyhole, update: RefreshCw, install: Download }[
      kind
    ]
    const label =
      pending === a.id
        ? progress
        : !a.canDownload
          ? '登录下载'
          : update
            ? autoInstall
              ? '更新'
              : '下载更新'
            : autoInstall
              ? '安装'
              : saved[a.id]
                ? '重新下载'
                : '获取'
    return (
      <button
        className={(large ? 'primary' : 'get') + ' app-action'}
        data-action={kind}
        aria-busy={kind === 'busy'}
        aria-label={label + a.name}
        title={a.canDownload && autoInstall && !pending ? '下载并安装' + a.name : undefined}
        disabled={!!pending}
        onClick={async () => {
          if (!a.canDownload) {
            setPopup('account')
            return
          }
          const message = await installApp(a)
          if (message.startsWith('下载目录不可用：')) setPopup('settings')
          else notice(message)
        }}
      >
        <Icon size={large ? 17 : 15} strokeWidth={2.2} aria-hidden />
        {label}
        {large && label === '获取' ? '应用' : ''}
      </button>
    )
  }
  function card(a: Item, hint?: string, after?: ReactNode) {
    return (
      <article className="row" key={a.id}>
        <button className="lead" onClick={() => setDetail(a)}>
          <SymbolIcon app={a} />
          <span className="text">
            <strong>{a.name}</strong>
            <small>{hint ?? a.summary}</small>
          </span>
        </button>
        {after ?? action(a)}
      </article>
    )
  }
  function grid(list: Item[], empty = '这个分类暂无应用') {
    return list.length ? (
      <div className="grid">{list.map((a) => card(a))}</div>
    ) : (
      <div className="empty">{empty}</div>
    )
  }
  const filters = (
    <div className="filters">
      {categories.map((c) => (
        <button key={c} aria-pressed={c === category} onClick={() => setCategory(c)}>
          {c}
        </button>
      ))}
    </div>
  )
  const filtered = available.filter((a) => category === '全部' || category === a.category)
  function discover() {
    return (
      <>
        {!feature && (
          <section className="hero">
            <Sky />
            <div className="copy">
              <div className="tag">
                <Sparkles size={16} />
                Orbit 星轨
              </div>
              <h1>
                {connection === 'pending'
                  ? '正在连接商店'
                  : connection === 'offline'
                    ? '商店暂时离线'
                    : '欢迎来到星轨'}
              </h1>
              <p>
                {connection === 'offline'
                  ? '本机应用仍可从应用库启动。'
                  : owner
                    ? '从管理页添加第一款应用。'
                    : '上架的应用会显示在这里。'}
              </p>
              <button
                className="primary"
                onClick={() => (owner && connection === 'ready' ? navigate('管理') : refresh())}
              >
                {owner && connection === 'ready' ? '进入管理' : '刷新商店'}
              </button>
            </div>
          </section>
        )}
        {feature && (
          <Featured
            apps={featured.length ? featured : [feature]}
            blocked={!!popup || !!pending || !!opening}
            action={action}
            details={setDetail}
          />
        )}
        <div className="head">
          <h2>推荐应用</h2>
          {filters}
        </div>
        <ScrollOverlay key={category} label="推荐应用和最近更新">
          {grid(
            category === '全部'
              ? (filtered.length > Math.max(1, featured.length)
                  ? filtered.filter((a) => a !== feature && !a.featured)
                  : filtered
                ).slice(0, 6)
              : filtered,
          )}
          {!!available.length && (
            <>
              <div className="head">
                <h2>最近更新</h2>
                <button className="link blue" onClick={() => navigate('分类')}>
                  查看全部 <ChevronRight size={16} />
                </button>
              </div>
              <div className="news">
                {available.slice(0, 2).map((a) => (
                  <button key={a.id} className="lead" onClick={() => setDetail(a)}>
                    <SymbolIcon app={a} />
                    <span className="text">
                      <strong>
                        {a.name}
                        <span className="version">v{a.version}</span>
                      </strong>
                      <small>{a.changes || a.summary}</small>
                    </span>
                    <ArrowUpRight size={18} />
                  </button>
                ))}
              </div>
            </>
          )}
        </ScrollOverlay>
      </>
    )
  }
  function libraryPage() {
    const shown =
      library === '我的收藏'
        ? available.filter((a) => a.favorite)
        : library === '可更新'
          ? visibleUpdates
          : available.filter((a) => canOpen(a) || saved[a.id])
    return (
      <>
        <div className="head">
          <h1>应用库</h1>
          <button className="primary" disabled={busy} onClick={choose}>
            <FolderPlus size={18} />
            添加本机应用
          </button>
        </div>
        <div className="filters">
          {['本机应用', '可更新', '我的收藏'].map((k) => (
            <button key={k} aria-pressed={library === k} onClick={() => setLibrary(k)}>
              {k}
              {k === '可更新' ? ' · ' + visibleUpdates.length : ''}
            </button>
          ))}
        </div>
        <ScrollOverlay key={library} label={library + '应用列表'}>
          {library === '本机应用' && (
            <>
              <h3>本机应用</h3>
              {local.length ? (
                local.map(localRow)
              ) : (
                <button className="add" onClick={choose}>
                  <Plus size={20} />
                  选择已安装的 .exe 文件，添加启动入口
                </button>
              )}
            </>
          )}
          {library === '本机应用' && <h3>下载与安装记录</h3>}
          {shown.map((a) =>
            card(
              a,
              library === '可更新'
                ? 'v' + currentVersion(a) + ' → v' + a.version
                : library === '本机应用'
                  ? (canOpen(a) ? '已安装' : '已下载') +
                    (currentVersion(a) ? ' · v' + currentVersion(a) : '')
                  : 'v' + a.version,
              canOpen(a) && library !== '我的收藏' ? (
                <div className="inline library-actions">
                  {action(a)}
                  {uninstallButton(a)}
                </div>
              ) : undefined,
            ),
          )}
          {!shown.length && (
            <div className="empty">
              {library === '我的收藏' && !user
                ? '请先登录星轨同步收藏'
                : library === '可更新'
                  ? '已安装应用暂无更新'
                  : '暂无记录'}
            </div>
          )}
        </ScrollOverlay>
      </>
    )
  }
  function details(a: Item) {
    const favorite = a.favorite
    return (
      <>
        <button className="back link" onClick={() => setDetail(undefined)}>
          <ArrowLeft size={18} />
          返回{query && tab !== '管理' ? '搜索结果' : tab}
        </button>
        <ScrollOverlay label="应用详情">
          <section className="detail">
            <Sky app={a} />
            <SymbolIcon app={a} />
            <div>
              <h1>{a.name}</h1>
              <p>
                {a.category}　·　{a.summary}
              </p>
              <div className="inline">
                {action(a, true)}
                {canOpen(a) && visibleUpdates.includes(a) && openButton(a, true, true)}
                <button
                  className="link"
                  aria-pressed={favorite}
                  onClick={() => (user ? mutate(api.favorite(a)) : setPopup('account'))}
                >
                  <Heart size={18} fill={favorite ? 'currentColor' : 'none'} />
                  {favorite ? '已收藏' : '收藏'}
                </button>
                {uninstallButton(a)}
              </div>
            </div>
          </section>
          <div className="facts">
            {[
              ['版本', 'v' + a.version],
              ['安装包', (a.bytes / 1048576).toFixed(2) + ' MB'],
              ['平台', 'Windows'],
              ['权限', visibilityLabels[a.visibility]],
            ].map(([label, value]) => (
              <div key={label}>
                <small>{label}</small>
                <strong>{value}</strong>
              </div>
            ))}
          </div>
          <h3>应用介绍</h3>
          <p>{a.description}</p>
          <h3>更新内容</h3>
          <p>{a.changes}</p>
          <h3>SHA-256</h3>
          <p>{a.sha256}</p>
        </ScrollOverlay>
      </>
    )
  }
  function admin() {
    const shown = catalog.filter(
      (a) =>
        (adminStatus === '全部' ||
          (adminStatus === '精选' ? a.featured : a.published === (adminStatus === '已上架'))) &&
        (!adminGroup || adminGroup === a.category) &&
        (!adminAccess || adminAccess === a.visibility) &&
        (!query ||
          [a.name, a.summary, a.description, a.id, 'v' + a.version].some((s) =>
            s.toLowerCase().includes(query),
          )),
    )
    const narrowed = query || adminStatus !== '全部' || adminGroup || adminAccess
    return (
      <>
        <div className="head">
          <h1>管理</h1>
          <div className="inline">
            <button className="quiet" onClick={() => setPopup('developers')}>
              <Code2 size={17} />
              开发者管理
            </button>
            <button className="quiet" onClick={() => setPopup('members')}>
              <Users size={17} />
              成员与邀请
            </button>
            <button
              className="primary"
              onClick={() => {
                setEditing(undefined)
                setPopup('edit')
              }}
            >
              <Plus size={16} />
              添加应用
            </button>
          </div>
        </div>
        <div className="admin-filters" role="group" aria-label="管理筛选">
          <div className="filters">
            {['全部', '已上架', '已下架', '精选'].map((s) => (
              <button key={s} aria-pressed={adminStatus === s} onClick={() => setAdminStatus(s)}>
                {s}
              </button>
            ))}
          </div>
          <label className="select-wrap">
            <select
              aria-label="按分类筛选"
              value={adminGroup}
              onChange={(e) => setAdminGroup(e.target.value)}
            >
              <option value="">全部分类</option>
              {groups.map((g) => (
                <option key={g}>{g}</option>
              ))}
            </select>
            <ChevronDown size={14} aria-hidden />
          </label>
          <label className="select-wrap">
            <select
              aria-label="按访问权限筛选"
              value={adminAccess}
              onChange={(e) => setAdminAccess(e.target.value)}
            >
              <option value="">全部权限</option>
              {Object.entries(visibilityLabels).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
            <ChevronDown size={14} aria-hidden />
          </label>
          <span role="status">
            {narrowed ? '匹配 ' + shown.length : '已上架 ' + available.length} 款 · 共{' '}
            {catalog.length} 款
          </span>
          {narrowed && (
            <button className="link blue" onClick={resetFilters}>
              重置筛选
            </button>
          )}
        </div>
        <ScrollOverlay
          key={JSON.stringify([query, adminStatus, adminGroup, adminAccess])}
          label="管理应用列表"
        >
          {!shown.length && (
            <div className="empty">
              {catalog.length ? '没有符合筛选条件的应用' : '暂无应用，点击「添加应用」开始上架'}
            </div>
          )}
          {shown.map((a) =>
            card(
              a,
              'v' +
                a.version +
                ' · ' +
                a.category +
                ' · ' +
                visibilityLabels[a.visibility] +
                (a.published ? '' : ' · 已下架'),
              <div className="inline">
                {a.published &&
                  (a.featured ? (
                    <button
                      className="badge"
                      aria-label={'取消精选' + a.name}
                      title="取消精选"
                      onClick={() => mutate(api.change(a.id, { featured: false }))}
                    >
                      <Check size={16} />
                      首页精选
                    </button>
                  ) : a.banner ? (
                    <button
                      className="quiet"
                      onClick={() => mutate(api.change(a.id, { featured: true }))}
                    >
                      设为精选
                    </button>
                  ) : (
                    <span className="quiet disabled-action" title="请先编辑并上传精选横幅">
                      先上传横幅
                    </span>
                  ))}
                <button
                  className="quiet"
                  onClick={() => {
                    setEditing(a)
                    setPopup('edit')
                  }}
                >
                  编辑
                </button>
                <button
                  className="get"
                  onClick={() => mutate(api.change(a.id, { published: !a.published }))}
                >
                  {a.published ? '下架' : '上架'}
                </button>
              </div>,
            ),
          )}
        </ScrollOverlay>
      </>
    )
  }
  function page() {
    if (detail) return details(detail)
    if (tab === '管理' && owner) return admin()
    if (query) {
      const results = available.filter((a) =>
        (a.name + a.summary + a.category + a.description).toLowerCase().includes(query),
      )
      const files = local.filter((p) => localName(p).toLowerCase().includes(query))
      return (
        <>
          <div className="head">
            <h1>搜索结果</h1>
            <button className="quiet" onClick={() => setSearch('')}>
              清除搜索
            </button>
          </div>
          <ScrollOverlay key={query} label="搜索结果列表">
            {files.map(localRow)}
            {(results.length > 0 || !files.length) &&
              grid(results, '没有匹配的应用，试试其他关键词')}
          </ScrollOverlay>
        </>
      )
    }
    if (tab === '应用库') return libraryPage()
    if (tab === '分类')
      return (
        <>
          <div className="head">
            <h1>全部应用</h1>
            {filters}
          </div>
          <ScrollOverlay key={category} label="分类应用列表">
            {grid(filtered)}
          </ScrollOverlay>
        </>
      )
    return discover()
  }
  return (
    <>
      <header className={isTauri() ? 'desktop-header' : undefined} data-tauri-drag-region="deep">
        <div className="wrap">
          <button className="logo" onClick={() => navigate('发现')}>
            <Logo />
            Orbit<span>星轨</span>
          </button>
          <nav>
            {tabs.map((t) => (
              <button
                aria-current={tab === t ? 'page' : undefined}
                key={t}
                onClick={() => navigate(t)}
              >
                {t}
              </button>
            ))}
          </nav>
          <label className="search">
            <Search size={17} />
            <input
              type="search"
              ref={input}
              placeholder={tab === '管理' ? '搜索名称、版本或 ID' : '搜索应用'}
              value={search}
              onChange={(e) => {
                setSearch(e.target.value)
                setDetail(undefined)
              }}
            />
            {!search && <kbd>Ctrl K</kbd>}
          </label>
          <div className="user-tools">
            <button
              className="account"
              aria-label={user ? '个人中心' : '登录'}
              title={user ? '个人中心 · ' + user.login : '登录'}
              data-signed-in={!!user}
              onClick={() => setPopup('account')}
            >
              <UserRound size={19} />
            </button>
            <button
              aria-label="设置"
              title="设置"
              onClick={() => {
                setBackgroundSettings(false)
                setPopup('settings')
              }}
            >
              <Settings size={19} />
            </button>
          </div>
          {isTauri() && <WindowControls onError={notice} />}
        </div>
      </header>
      <main
        key={detail ? 'detail' : query && tab !== '管理' ? 'search' : tab}
        id="content"
        className="wrap"
      >
        {page()}
      </main>
      <footer className="wrap">
        {pending ? (
          <span className="transfer" role="status">
            {catalog.find((a) => a.id === pending)?.name}　{progress}
          </span>
        ) : (
          <span>Orbit 星轨　·　0.1.4</span>
        )}
        <button className="link" onClick={() => refresh(true)}>
          <RefreshCw size={14} />
          {connection === 'offline'
            ? '连接失败，重试'
            : connection === 'pending'
              ? '正在连接'
              : api.origin.startsWith('http:')
                ? '本地服务 · 刷新'
                : '刷新商店'}
        </button>
      </footer>
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
      {popup && (
        <Modal onClose={() => setPopup(null)}>
          {popup === 'uninstall' && removal ? (
            <section className="uninstall-dialog">
              <SymbolIcon app={removal.app} />
              <h2 id="dialog-title">卸载「{removal.app.name}」？</h2>
              <div className="uninstall-target">
                <strong>
                  {removal.plan.name || removal.app.name}{' '}
                  {removal.plan.version && ' · v' + removal.plan.version}
                </strong>
                <small>{removal.plan.path}</small>
              </div>
              <p>
                {removal.plan.direct
                  ? '将启动此应用的卸载向导。应用数据是否保留取决于卸载程序。'
                  : removal.app.id === 'orbit-shelf'
                    ? '请先从托盘退出星轨，再在 Windows「已安装的应用」中卸载。'
                    : '未找到可直接使用的卸载程序。可在 Windows「已安装的应用」中查找并卸载。'}
              </p>
              <div className="inline">
                <button className="quiet" onClick={() => setPopup(null)}>
                  取消
                </button>
                <button className="primary" disabled={!!pending} onClick={uninstall}>
                  {removal.plan.direct ? '确认卸载' : '打开 Windows 设置'}
                </button>
              </div>
            </section>
          ) : popup === 'settings' ? (
            <DownloadSettings
              onChange={setAutoInstall}
              alerts={alerts}
              focusBackground={backgroundSettings}
            />
          ) : popup === 'account' ? (
            user ? (
              <>
                <h2 id="dialog-title">个人中心</h2>
                <div className="profile">
                  <UserRound size={25} />
                  <div>
                    <strong>{user.login}</strong>
                    <small>
                      {owner ? '商店所有者' : '普通用户'} · 星轨 ID {user.id}
                    </small>
                  </div>
                </div>
                <div className="inline">
                  <button className="primary" onClick={() => setPopup('password')}>
                    修改密码
                  </button>
                  <button className="quiet" onClick={signOut}>
                    退出登录
                  </button>
                </div>
              </>
            ) : (
              <Login finish={finishLogin} />
            )
          ) : popup === 'password' && user ? (
            <ChangePassword
              login={user.login}
              done={() => {
                setPopup(null)
                notice('密码已更新')
              }}
            />
          ) : popup === 'developers' && owner ? (
            <Developers apps={catalog} />
          ) : popup === 'members' && owner ? (
            <Members />
          ) : popup === 'edit' && owner ? (
            <Editor
              item={editing}
              cancel={() => setPopup(null)}
              done={() => {
                setPopup(null)
                refresh(true)
                notice('已保存应用')
              }}
            />
          ) : (
            <>
              <h2 id="dialog-title">移除启动入口？</h2>
              <p>{localName(forget)} 将从星轨移除，电脑上的文件会保留。</p>
              <button
                className="primary"
                onClick={async () => {
                  setPopup(null)
                  try {
                    setLocal(await invoke<string[]>('forget_app', { path: forget }))
                  } catch (e) {
                    notice(String(e))
                  }
                }}
              >
                确认移除
              </button>
            </>
          )}
        </Modal>
      )}
    </>
  )
}
const notificationWindow = isTauri() && getCurrentWindow().label === 'alerts'
if (notificationWindow) document.body.classList.add('alert-window')
createRoot(document.getElementById('root')!).render(
  notificationWindow ? <Alerts logo={<Logo />} /> : <Store />,
)
