import { useEffect, useRef, useState } from 'react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import type { StoreItem as Item } from '../shared/store'
import { origin } from './api'
import { eventId, interval, reconcile, type Options, type Feed } from './notifications'

export type Card = {
  key: string
  mode: 'auto' | 'center' | 'status'
  updates: Item[]
  listings: Item[]
  versions: Record<string, string>
  autoInstall: boolean
  message?: string
}
type Action = { action: string; key?: string; id?: string }
type Context = {
  account?: string
  catalog: Item[]
  updates: Item[]
  versions: Record<string, string>
  autoInstall: boolean
  pending: string
  progress: string
  ready: boolean
  offline: boolean
  refresh: () => Promise<void>
  settings: () => void
  detail: (app: Item) => void
  install: (app: Item) => Promise<string>
  notice: (s: string) => void
}

function read(key: string): Feed | undefined {
  try {
    const feed = JSON.parse(localStorage.getItem(key) || 'null')
    if (Array.isArray(feed?.known) && Array.isArray(feed.inbox) && feed.later && feed.announced)
      return feed
  } catch {
    /* An unreadable snapshot will be replaced by a fresh baseline. */
  }
}

export function useAlerts(ctx: Context) {
  const [options, setOptions] = useState<Options>()
  const available = ctx.catalog.filter((a) => a.published)
  const last = useRef(Date.now())
  const [checked, setChecked] = useState(0)
  const showResult = useRef(false)
  const current = useRef<Card | undefined>(undefined)
  const active = useRef(false)
  const checking = useRef(false)
  const storage = 'orbit:alerts:' + origin + ':' + (ctx.account ?? 'guest')
  const latest = useRef(ctx)
  latest.current = ctx
  const handler = useRef<(a: Action) => Promise<void>>(async () => {})
  function save(feed: Feed) {
    try {
      localStorage.setItem(storage, JSON.stringify(feed))
    } catch {
      ctx.notice('无法保存通知记录')
    }
  }
  function present(
    mode: Card['mode'],
    updates: Item[] = [],
    listings: Item[] = [],
    message?: string,
  ) {
    const card = {
      key: crypto.randomUUID(),
      mode,
      updates,
      listings,
      message,
      versions: ctx.versions,
      autoInstall: ctx.autoInstall,
    }
    current.current = card
    return invoke('set_alert', { card }).catch(() => ctx.notice('无法打开通知窗口'))
  }
  function checkIdle(updating = false) {
    if (isTauri()) void invoke('check_idle', { updating }).catch(() => {})
  }
  function hide() {
    current.current = undefined
    void invoke('set_alert', { card: null }).catch(() => {})
  }
  function scan(manual = false) {
    if (!options || !ctx.ready) {
      if (manual) void present('status', [], [], '暂时无法检查，请稍后重试')
      else if (ctx.offline && !current.current) checkIdle()
      return
    }
    if (active.current || ctx.pending) {
      if (manual) void present('status', [], [], '正在处理应用，请稍候')
      return
    }
    const result = reconcile(read(storage), available, ctx.updates, options, Date.now())
    const { feed, listings, fresh, changed } = result
    const card = current.current
    const center = manual || card?.mode === 'center'
    const updates = options.updates ? ctx.updates : []
    if (center) {
      void present('center', updates, listings)
    } else if (fresh.length || changed.length) {
      if (card?.mode === 'auto') void present('center', updates, listings)
      else void present('auto', changed, fresh)
    } else if (
      card?.mode === 'auto' &&
      (card.updates.some((a) => !updates.some((u) => u.id === a.id && u.version === a.version)) ||
        card.listings.some(
          (a) => !listings.some((u) => u.id === a.id && u.version === a.version),
        ) ||
        card.autoInstall !== ctx.autoInstall)
    ) {
      hide()
    }
    save(feed)
    if (!current.current) checkIdle()
  }

  useEffect(() => {
    if (!isTauri()) return
    void invoke<Options>('background_settings')
      .then(setOptions)
      .catch(() => ctx.notice('无法读取通知设置'))
    const subscription = listen<Action>('orbit-action', (e) => void handler.current(e.payload))
    return () => {
      void subscription.then((off) => off())
    }
  }, [])
  useEffect(() => {
    if (!isTauri()) return
    return () => {
      if (current.current) hide()
    }
  }, [storage])
  useEffect(() => {
    if (checking.current || !options) return
    scan(showResult.current)
    showResult.current = false
  }, [
    ctx.ready,
    ctx.offline,
    ctx.catalog,
    ctx.versions,
    ctx.account,
    options,
    ctx.autoInstall,
    ctx.pending,
    checked,
  ])
  useEffect(() => {
    if (active.current && current.current && ctx.pending) {
      const app = available.find((a) => a.id === ctx.pending)
      void present('status', [], [], (app?.name || '') + ' · ' + ctx.progress)
    }
  }, [ctx.pending, ctx.progress])

  handler.current = async ({ action, id, key }) => {
    const card = current.current
    if (key && key !== card?.key) return
    if (action === 'tick' || action === 'foreground' || action === 'check') {
      if (checking.current || active.current || ctx.pending) return
      if (action === 'foreground' && Date.now() - last.current < 120000) return
      if (action === 'tick') {
        if (!options?.updates && !options?.listings) return
        const due = Object.values(read(storage)?.later ?? {}).some((t) => t <= Date.now())
        if (Date.now() - last.current < interval && !due) return
      }
      checking.current = true
      last.current = Date.now()
      if (action === 'check') void present('status', [], [], '正在检查更新和新上架应用…')
      try {
        await ctx.refresh()
      } finally {
        checking.current = false
        showResult.current = action === 'check' && !!current.current
        setChecked((n) => n + 1)
      }
      return
    }
    if (action === 'center') {
      scan(true)
      return
    }
    if (action === 'settings') {
      hide()
      ctx.settings()
      return
    }
    if (!card) return
    const feed = read(storage)
    if (action === 'later' && feed) {
      const until = Date.now() + interval
      for (const a of card.updates) feed.later[eventId(a, true)] = until
      for (const a of card.listings) feed.later[eventId(a, false)] = until
      save(feed)
    }
    if (action === 'detail' || action === 'dismiss') {
      if (feed) {
        const seen = card.listings.filter((a) => !id || id === a.id).map((a) => a.id)
        feed.inbox = feed.inbox.filter((k) => !seen.includes(k))
        save(feed)
      }
      if (action === 'detail') {
        const app = available.find((a) => a.id === id)
        if (app) ctx.detail(app)
      }
    }
    if (action !== 'update' && action !== 'all') {
      hide()
      return
    }
    if (active.current || ctx.pending) return
    // Orbit's installer may close this process. Run other updates first.
    const queue = card.updates
      .filter((a) => action === 'all' || a.id === id)
      .sort((a, b) => Number(a.id === 'orbit-shelf') - Number(b.id === 'orbit-shelf'))
    active.current = true
    checkIdle(true)
    const results: string[] = []
    try {
      for (const item of queue) {
        const state = latest.current
        if (ctx.account !== state.account) return
        const app = state.updates.find(
          (a) => a.id === item.id && a.version === item.version && a.sha256 === item.sha256,
        )
        if (!app || !state.ready || state.autoInstall !== card.autoInstall) {
          results.push(item.name + ' 的状态已变化，请重新检查')
          continue
        }
        results.push(await state.install(app))
      }
    } finally {
      active.current = false
      if (current.current && ctx.account === latest.current.account)
        await present('status', [], [], results.join('\n'))
      checkIdle()
    }
  }
  return { options, setOptions }
}
