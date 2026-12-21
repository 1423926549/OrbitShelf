import { useAppImage } from './images'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronRight, Sparkles } from 'lucide-react'
import type { StoreItem } from '../shared/store'
import { drawSky } from './sky'

export function Sky({ app, file, reset = false }: { app?: StoreItem; file?: File; reset?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const src = useAppImage(app, 'banner', file, reset)
  const id = app?.id || ''
  useEffect(() => {
    if (canvas.current) drawSky(canvas.current, id)
  }, [id, app?.banner, file, reset])
  return (
    <>
      {!file && (!app?.banner || reset) && <canvas ref={canvas} aria-hidden="true" />}
      {src && <img className="custom-banner" alt="" src={src} />}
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
  const [paused] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)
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
      {[app, ...(apps.length > 1 && !paused ? [apps[(index + 1) % apps.length]] : [])].map((item) => (
        <div key={item.id} className="slide-art" hidden={item !== app}>
          <Sky app={item} />
        </div>
      ))}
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
    </section>
  )
}
