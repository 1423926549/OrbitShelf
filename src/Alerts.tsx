import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowUpRight, Download, Settings, X } from 'lucide-react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import type { StoreItem } from '../shared/store'
import { useAppImage } from './images'
import type { Card } from './useAlerts'

function Icon({ app }: { app: StoreItem }) {
  const src = useAppImage(app, 'icon')
  return src ? (
    <img src={src} alt="" />
  ) : (
    <span className="alert-initial">{app.name.slice(0, 1)}</span>
  )
}

function Banner({ app }: { app: StoreItem }) {
  const src = useAppImage(app, 'banner')
  return (
    <div
      className="alert-banner"
      style={
        src
          ? { backgroundImage: 'linear-gradient(90deg,#0d193beb,transparent 95%),url(' + src + ')' }
          : undefined
      }
    >
      {!src && <Icon app={app} />}
      <div>
        <span className="alert-tag">新应用上架</span>
        <strong>{app.name}</strong>
      </div>
    </div>
  )
}

export function Alerts({ logo }: { logo: ReactNode }) {
  const [card, setCard] = useState<Card | null>(null)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const ready = listen<Card | null>('orbit-card', (e) => setCard(e.payload))
    void ready.then(async () => setCard(await invoke<Card | null>('read_alert')))
    return () => {
      void ready.then((off) => off())
    }
  }, [])
  useLayoutEffect(() => {
    if (!card || !box.current) return
    const el = box.current
    el.scrollTop = 0
    let lastHeight = 0
    const resize = () => {
      const height = el.scrollHeight + 2
      if (height === lastHeight) return
      lastHeight = height
      void invoke('present_alert', { key: card.key, height })
    }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(el.firstElementChild!)
    const close = (e: KeyboardEvent) => {
      if (e.key === 'Escape') send('dismiss')
    }
    window.addEventListener('keydown', close)
    return () => {
      observer.disconnect()
      window.removeEventListener('keydown', close)
    }
  }, [card])
  function send(action: string, id?: string) {
    void invoke('alert_action', { action, id, key: card?.key })
  }
  if (!card) return null
  const { mode, updates, listings, versions, autoInstall } = card
  const single = mode === 'auto' && updates.length + listings.length === 1
  const app = updates[0] ?? listings[0]
  const rows = (items: StoreItem[], update: boolean) =>
    items.length > 0 && (
      <>
        <small>
          {update ? '应用更新' : '新应用上架'} · {items.length}
        </small>
        {items.map((a) => (
          <div className="alert-row" key={a.id}>
            <Icon app={a} />
            <div>
              <strong title={a.name}>{a.name}</strong>
              <small>
                {update ? 'v' + versions[a.id] + ' → ' : a.category + ' · '}v{a.version}
              </small>
            </div>
            <button onClick={() => send(update ? 'update' : 'detail', a.id)}>
              {update ? (autoInstall ? '更新' : '下载') : '查看'}
            </button>
          </div>
        ))}
      </>
    )
  return (
    <div ref={box} className="alert-card">
      <div>
        <div className="alert-bar">
          {logo}
          <b>Orbit 星轨</b>
          {mode === 'auto' && <small>·　刚刚</small>}
          <button aria-label="后台设置" onClick={() => send('settings')}>
            <Settings size={17} />
          </button>
          <button aria-label="关闭" onClick={() => send('dismiss')}>
            <X size={18} />
          </button>
        </div>
        {mode === 'status' ? (
          <p role="status">{card.message}</p>
        ) : single ? (
          <>
            {updates.length ? (
              <div className="alert-row solo">
                <Icon app={app} />
                <div>
                  <strong title={app.name}>{app.name}</strong>
                  <small>
                    v{versions[app.id]}　→　v{app.version}
                  </small>
                </div>
                <span className="alert-tag">可更新</span>
              </div>
            ) : (
              <Banner app={app} />
            )}
            <p className="alert-summary">
              {updates.length
                ? app.changes?.replace(/^.+?\s+v?\d+(?:\.\d+)+\s*\n/i, '').trim() || app.summary
                : app.summary}
            </p>
          </>
        ) : (
          <>
            <h3>通知中心</h3>
            {rows(updates, true)}
            {rows(listings, false)}
            {!app && <p>暂无应用更新或新上架提醒</p>}
          </>
        )}
        {mode !== 'status' && (
          <div className="alert-actions">
            {updates.length > 0 ? (
              <>
                <button title="30 分钟后再次提醒" onClick={() => send('later')}>
                  稍后提醒
                </button>
                <button
                  className="confirm"
                  onClick={() => send(single ? 'update' : 'all', single ? app.id : undefined)}
                >
                  <Download size={16} />
                  {single
                    ? autoInstall
                      ? '立即更新'
                      : '下载更新'
                    : autoInstall
                      ? '全部更新'
                      : '全部下载'}
                </button>
              </>
            ) : (
              <>
                <button onClick={() => send('dismiss')}>知道了</button>
                {single && (
                  <button className="confirm" onClick={() => send('detail', app.id)}>
                    查看详情
                    <ArrowUpRight size={16} />
                  </button>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
