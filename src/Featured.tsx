import { useAppImage } from './images'
import { useEffect, useRef, type ReactNode } from 'react'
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
  app,
  action,
  details,
}: {
  app: StoreItem
  action: (app: StoreItem, large: boolean) => ReactNode
  details: (app: StoreItem) => void
}) {
  return (
    <section className="hero" aria-label="首页推荐">
      <Sky key={app.id} app={app} />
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
