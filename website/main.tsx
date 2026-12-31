import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  BellRing,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Expand,
  Github,
  Layers,
  Menu,
  MonitorDown,
  PanelsTopLeft,
  Plus,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { version } from '../package.json'
import catalog from './apps.json'
import { useSky } from './motion'
import '@fontsource-variable/manrope'
import './site.css'

const repo = 'https://github.com/1423926549/OrbitShelf'
const release = repo + '/releases/tag/v' + version
const installer = repo + '/releases/download/v' + version + '/Orbit_' + version + '_x64-setup.exe'
const sections = { home: '首页', apps: '探索应用', features: '功能亮点', faq: '常见问题' }
const featured = [
  '小云天气',
  '流光音乐',
  '纸墨写作台',
  'FerroDB Studio',
  'DeskBuddies 桌面小人',
  'NovaFiles',
  '梨语',
  '浮岛微工坊',
]
type Item = (typeof catalog)[number]
type Popup = Item | 'preview'
type Open = (item: Popup) => void

// Editorial order only. Unlisted apps disappear on the next catalog sync.
const apps = [...catalog].sort((a, b) => {
  const rank = (app: Item) =>
    featured.includes(app.name) ? featured.indexOf(app.name) : featured.length
  return rank(a) - rank(b)
})
const categories = [
  '全部',
  ...['效率', '工具', '音乐', '摄影', '游戏', '其他'].filter((c) => apps.some((a) => a.category === c)),
]
const satellites = [0, 2, 1, 4, 5].map((i) => apps[i]).filter(Boolean)

function Brand() {
  return (
    <a className="brand" href="#home" aria-label="Orbit 星轨首页">
      <img width="42" height="42" src="/orbit.svg" alt="" />
      Orbit <span>星轨</span>
    </a>
  )
}

function Header() {
  const [opened, setOpened] = useState(false)
  const [active, setActive] = useState('home')
  const [scrolled, setScrolled] = useState(false)
  const toggle = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const targets = Object.keys(sections).map((id) => document.getElementById(id)!)
    function update() {
      setScrolled(window.scrollY > 18)
      const bottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 3
      const current = targets.filter((el) => el.getBoundingClientRect().top < window.innerHeight * 0.33)
      setActive(bottom ? 'faq' : current.at(-1)?.id || 'home')
    }
    update()
    window.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', update)
    return () => {
      window.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
    }
  }, [])
  return (
    <header
      className={scrolled || opened ? 'solid' : ''}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && opened) {
          setOpened(false)
          toggle.current?.focus()
        }
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpened(false)
      }}
    >
      <div
        className="wrap bar"
        onClick={(e) => {
          if ((e.target as Element).closest('a')) setOpened(false)
        }}
      >
        <Brand />
        <button
          ref={toggle}
          className="hamburger"
          aria-expanded={opened}
          aria-controls="links"
          aria-label={opened ? '收起导航' : '展开导航'}
          onClick={() => setOpened(!opened)}
        >
          {opened ? <X /> : <Menu />}
        </button>
        <nav id="links" className={opened ? 'opened' : ''} aria-label="官网导航">
          {Object.entries(sections).map(([id, label]) => (
            <a key={id} href={'#' + id} aria-current={active === id ? 'location' : undefined}>
              {label}
            </a>
          ))}
        </nav>
        <div className="quick">
          <a className="git" href={repo} target="_blank" rel="noreferrer" aria-label="GitHub 仓库">
            <Github size={19} />
            <span>GitHub</span>
            <ArrowUpRight size={15} />
          </a>
          <a className="get" href={installer}>
            <Download size={16} />
            下载星轨
          </a>
        </div>
      </div>
    </header>
  )
}

function GetOrbit() {
  return (
    <a className="pill primary" href={installer}>
      <svg height="19" width="19" viewBox="0 0 19 19" fill="currentColor" aria-hidden="true">
        <path d="M0 0h8.8v8.8H0zm10.2 0H19v8.8h-8.8zM0 10.2h8.8V19H0zm10.2 0H19V19h-8.8z" />
      </svg>
      下载 Windows 版
    </a>
  )
}

function Hero({ open }: { open: Open }) {
  return (
    <section id="home" className="hero" aria-labelledby="title">
      <div className="scene">
        <div className="space">
          <img
            className="landscape"
            src="/sky.webp"
            width="1816"
            height="866"
            alt=""
            fetchPriority="high"
          />
          <svg className="ring" viewBox="0 0 1816 866" aria-hidden="true">
            <path d="M673 575 C811 574 1253 469 1632 308 Q1791 241 1816 198" pathLength="1000" />
          </svg>
          <div className="stars" aria-hidden="true">
            {Array.from({ length: 12 }, (_, i) => (
              <i key={i} />
            ))}
          </div>
          <div className="satellites">
            {satellites.map((app) => (
              <div className="sat" key={app.id}>
                <button onClick={() => open(app)} aria-label={'了解' + app.name}>
                  <img src={app.icon} alt="" draggable="false" />
                  <span>{app.name}</span>
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="wrap intro">
        <a className="release" href={release} target="_blank" rel="noreferrer">
          <i /> v{version} 现已发布 <ChevronRight size={14} />
        </a>
        <h1 id="title">
          Orbit <span>星轨</span>
        </h1>
        <p>发现、安装和管理你的 Windows 应用</p>
        <div className="actions">
          <GetOrbit />
          <button className="pill secondary" onClick={() => open('preview')}>
            <PanelsTopLeft size={19} />
            商店预览
          </button>
        </div>
        <div className="platform">
          适用于 Windows 10 / 11<span>·</span>64 位
        </div>
      </div>
      <a className="down" aria-label="向下探索应用" href="#apps">
        <ArrowDown size={20} />
      </a>
    </section>
  )
}

function Gallery({ open }: { open: Open }) {
  const rail = useRef<HTMLDivElement>(null)
  const [category, setCategory] = useState('全部')
  const [edges, setEdges] = useState({ first: true, last: false })
  const items = category === '全部' ? apps : apps.filter((app) => app.category === category)
  useEffect(() => {
    const el = rail.current!
    const update = () =>
      setEdges({ first: el.scrollLeft < 2, last: el.scrollLeft + el.clientWidth >= el.scrollWidth - 2 })
    const observer = new ResizeObserver(update)
    observer.observe(el)
    el.addEventListener('scroll', update, { passive: true })
    el.scrollLeft = 0
    update()
    return () => {
      observer.disconnect()
      el.removeEventListener('scroll', update)
    }
  }, [category])
  function page(direction: number) {
    const el = rail.current!
    el.scrollBy({
      left: direction * el.clientWidth,
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    })
  }
  return (
    <section id="apps" className="wrap gallery" aria-labelledby="list-title">
      <div className="gallery-top">
        <h2 id="list-title">
          <svg width="31" height="31" viewBox="0 0 32 32" fill="currentColor" aria-hidden="true">
            <path d="M12 3C13.6 13 15 15 24 17c-9 1.9-10.4 4-12 14C10.3 21 9 19 0 17 9 15 10.3 13 12 3ZM25 0c.8 5 1.6 6 6.5 7C26.6 8 25.8 9 25 14c-1-5-1.5-6-6.5-7C23.5 6 24 5 25 0Z" />
          </svg>
          探索应用
        </h2>
        <div className="filters" role="group" aria-label="按应用分类筛选">
          {categories.map((c) => (
            <button key={c} onClick={() => setCategory(c)} aria-pressed={category === c}>
              {c}
            </button>
          ))}
        </div>
        <div className="paging">
          <button
            className="circle"
            disabled={edges.first}
            aria-label="上一组应用"
            onClick={() => page(-1)}
          >
            <ChevronLeft />
          </button>
          <button
            className="circle"
            disabled={edges.last}
            aria-label="下一组应用"
            onClick={() => page(1)}
          >
            <ChevronRight />
          </button>
        </div>
      </div>
      <div className="rail" ref={rail}>
        {items.map((app) => (
          <button className="app" key={app.id} onClick={() => open(app)} title={app.name}>
            <img src={app.icon} alt="" width="84" height="84" />
            <span>{app.name}</span>
          </button>
        ))}
      </div>
    </section>
  )
}

const features = [
  {
    Icon: MonitorDown,
    title: '下载完成，自动安装',
    body: '自选下载目录。开启自动安装后，星轨会先校验安装包，再启动安装程序。',
  },
  {
    Icon: Layers,
    title: '在应用库里直接打开',
    body: '把本机已有的软件也加进来。打开、更新和卸载，都能从应用库开始。',
  },
  {
    Icon: BellRing,
    title: '关掉窗口，依然有提醒',
    body: '每 30 分钟检查新应用和可用更新。两类提醒可以分别关闭。',
  },
]
function Features({ open }: { open: Open }) {
  return (
    <section className="wrap features" id="features" aria-labelledby="feature-title">
      <div className="feature-content">
        <h2 id="feature-title">
          从安装到更新，
          <br />
          交给星轨。
        </h2>
        {features.map(({ Icon, title, body }) => (
          <div className="feature" key={title}>
            <Icon size={23} />
            <div>
              <h3>{title}</h3>
              <p>{body}</p>
            </div>
          </div>
        ))}
      </div>
      <button className="screen" onClick={() => open('preview')} aria-label="放大查看星轨发现页">
        <img
          src="/preview.png"
          width="1320"
          height="820"
          loading="lazy"
          alt="星轨发现页，展示精选应用、推荐应用和最近更新"
        />
        <span className="circle">
          <Expand />
        </span>
      </button>
    </section>
  )
}

const questions = [
  [
    '星轨支持哪些系统？',
    '目前提供 Windows 10 和 Windows 11 的 x64 安装包。移动设备可以浏览官网，应用需要在 Windows 电脑上安装。',
  ],
  [
    '下载应用需要注册吗？',
    '公开应用可以直接浏览和下载。访问成员专属应用需要登录，首次注册请向管理员获取一次性邀请码。',
  ],
  [
    '如何更改下载和安装目录？',
    '打开星轨右上角的「设置」，在「下载与安装」里选择目录。支持自定义路径的安装包会使用你指定的位置，其他应用沿用各自安装程序的设置。',
  ],
  [
    '如何更新星轨本身？',
    '点击星轨右上角的「设置」，选择「检查更新」。发现新版本后，按提示下载并运行安装程序即可。',
  ],
  [
    '退出星轨后如何停止后台检查？',
    '在「设置 → 后台与通知」中关闭「退出星轨后继续检查」，再从系统托盘右键菜单退出星轨。',
  ],
]
function FAQ() {
  return (
    <section id="faq" className="wrap faq" aria-labelledby="faq-title">
      <h2 id="faq-title">常见问题</h2>
      <div>
        {questions.map(([q, a]) => (
          <details key={q} name="faq">
            <summary>
              {q}
              <Plus size={20} />
            </summary>
            <p>{a}</p>
          </details>
        ))}
      </div>
    </section>
  )
}

function Preview() {
  const [zoomed, setZoomed] = useState(false)
  return (
    <>
      <div
        className={zoomed ? 'viewport enlarged' : 'viewport'}
        tabIndex={zoomed ? 0 : -1}
        onPointerDown={(e) => {
          if (zoomed && e.pointerType === 'mouse' && e.button === 0)
            e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerMove={(e) => {
          if (e.pointerType === 'mouse' && e.currentTarget.hasPointerCapture(e.pointerId))
            e.currentTarget.scrollBy(-e.movementX, -e.movementY)
        }}
      >
        <img src="/preview.png" alt="Orbit 星轨应用商店发现页完整预览" draggable="false" />
      </div>
      <button className="zoom-control" aria-pressed={zoomed} onClick={() => setZoomed(!zoomed)}>
        {zoomed ? (
          <>
            <ZoomOut size={16} />
            还原
          </>
        ) : (
          <>
            <ZoomIn size={16} />
            放大预览
          </>
        )}
      </button>
    </>
  )
}

function Overlay({ item, close }: { item: Popup; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const [message, setMessage] = useState('')
  useEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  async function copy(name: string) {
    try {
      await navigator.clipboard.writeText(name)
      setMessage('已复制名称')
    } catch {
      setMessage('请手动复制上方应用名')
    }
  }
  return (
    <dialog
      ref={ref}
      className={item === 'preview' ? 'zoom' : 'detail'}
      onClose={close}
      aria-label={item === 'preview' ? '商店预览' : item.name}
    >
      <button className="circle dismiss" onClick={() => ref.current?.close()} aria-label="关闭">
        <X />
      </button>
      {item === 'preview' ? (
        <Preview />
      ) : (
        <>
          <img className="large-icon" src={item.icon} width="82" height="82" alt="" />
          <h2>{item.name}</h2>
          <span>{item.category}</span>
          <p>{item.summary}</p>
          <p className="hint">在星轨中搜索应用名，即可查看详情并安装。</p>
          <div className="actions">
            <button className="pill secondary" onClick={() => copy(item.name)} aria-live="polite">
              {message === '已复制名称' ? <Check size={17} /> : <Copy size={17} />}
              {message || '复制名称'}
            </button>
            <a className="pill primary" href={installer}>
              <Download size={17} />
              下载星轨
            </a>
          </div>
        </>
      )}
    </dialog>
  )
}

function Website() {
  const root = useRef<HTMLDivElement>(null)
  const [popup, setPopup] = useState<Popup | null>(null)
  useSky(root)
  return (
    <div ref={root}>
      <Header />
      <main>
        <Hero open={setPopup} />
        <Gallery open={setPopup} />
        <Features open={setPopup} />
        <FAQ />
      </main>
      <footer className="wrap">
        <Brand />
        <a href={repo} target="_blank" rel="noreferrer">
          GitHub <ArrowUpRight size={14} />
        </a>
        <a href={repo + '/releases'} target="_blank" rel="noreferrer">
          更新日志 <ArrowUpRight size={14} />
        </a>
        <a href="#home" className="circle" aria-label="回到顶部">
          <ArrowUp />
        </a>
      </footer>
      {popup && <Overlay item={popup} close={() => setPopup(null)} />}
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<Website />)
