import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, Pause, Play, Sparkles } from 'lucide-react'
import type { StoreItem } from '../shared/store'
import { request } from './api'
import { drawSky } from './sky'

export function Sky({ app, file, reset = false }: { app?: StoreItem; file?: File; reset?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [src, setSrc] = useState('')
  const id = app?.id || ''
  useEffect(() => {
    drawSky(canvas.current, id)
  }, [id])
  useEffect(() => {
    let url = ''
    const abort = new AbortController()
    setSrc('')
    function show(blob: Blob) {
      if (abort.signal.aborted) return
      url = URL.createObjectURL(blob)
      setSrc(url)
    }
    if (file) show(file)
    else if (app?.banner && !reset)
      request('/apps/' + id + '/banner', {
        signal: AbortSignal.any([abort.signal, AbortSignal.timeout(18000)]),
      })
        .then((r) => r.blob())
        .then(show)
        .catch(() => {})
    return () => {
      abort.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [app, file, reset, id])
  return (
    <>
      <canvas ref={canvas} aria-hidden="true" />
      {src && <img className="custom-banner" alt="" src={src} onError={() => setSrc('')} />}
    </>
  )
}

export function Featured({
  apps,
  blocked,
  action,
  details,
}: {
  apps: StoreItem[]
  blocked: boolean
  action: (app: StoreItem, large: boolean) => ReactNode
  details: (app: StoreItem) => void
}) {
  const [selected, select] = useState('')
  const [paused, pause] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  const [hover, hovering] = useState(false)
  const [focused, focus] = useState(false)
  const index = Math.max(
    0,
    apps.findIndex((a) => a.id === selected),
  )
  const app = apps[index]
  const next = apps[(index + 1) % apps.length].id
  const previous = apps[(index + apps.length - 1) % apps.length].id
  useEffect(() => {
    if (apps.length < 2 || paused || blocked || hover || focused) return
    const timer = window.setInterval(() => {
      if (!document.hidden) select(next)
    }, 6000)
    return () => window.clearInterval(timer)
  }, [apps.length, paused, blocked, hover, focused, next])
  return (
    <section
      className="hero"
      aria-label="首页推荐"
      aria-roledescription="轮播"
      onMouseEnter={() => hovering(true)}
      onMouseLeave={() => hovering(false)}
      onFocus={(e) => focus(e.target.matches(':focus-visible'))}
      onBlur={() => focus(false)}
      onKeyDown={(e) => {
        if (e.key === 'ArrowRight') select(next)
        if (e.key === 'ArrowLeft') select(previous)
      }}
    >
      <Sky app={app} key={app.id} />
      <div className="copy">
        <div className="tag">
          <Sparkles size={16} fill="currentColor" />
          {app.featured ? '本周精选' : '应用推荐'}
        </div>
        <h1 title={app.name}>{app.name}</h1>
        <p title={app.summary}>{app.summary}</p>
        <div className="inline">
          {action(app, true)}
          <button className="link" onClick={() => details(app)}>
            查看详情 <ChevronRight size={16} />
          </button>
        </div>
      </div>
      {apps.length > 1 ? (
        <div className="slide-controls">
          <button aria-label="上一款精选" onClick={() => select(previous)}>
            <ChevronLeft size={17} />
          </button>
          <span>
            {index + 1} / {apps.length}
          </span>
          <button aria-label="下一款精选" onClick={() => select(next)}>
            <ChevronRight size={17} />
          </button>
          <button aria-label={paused ? '继续轮播' : '暂停轮播'} onClick={() => pause(!paused)}>
            {paused ? <Play size={13} fill="currentColor" /> : <Pause size={13} fill="currentColor" />}
          </button>
        </div>
      ) : (
        <div className="catalog-no">ORBIT　 /　{app.category}</div>
      )}
    </section>
  )
}
