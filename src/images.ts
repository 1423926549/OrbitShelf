import { useEffect, useLayoutEffect, useState } from 'react'
import type { StoreItem } from '../shared/store'
import { origin, request } from './api'

type Kind = 'icon' | 'banner'
type Entry = {
  blob?: Blob
  checked: number
  pending?: Promise<void>
  listeners: Set<(blob: Blob) => void>
}
const images = new Map<string, Entry>()
const stale = new Set<string>()
const lifetime = 24 * 60 * 60 * 1000
const disk = globalThis.caches?.open('orbit-images-v1:' + origin).catch(() => undefined)

function key(app: StoreItem, kind: Kind) {
  return (
    '/apps/' +
    app.id +
    '/' +
    kind +
    '?v=' +
    encodeURIComponent(app.version) +
    (app.published && app.visibility === 'public' ? '&public' : '&private')
  )
}

export function syncImages(apps: StoreItem[], reload = false) {
  const keep = new Set<string>()
  for (const app of apps) {
    for (const kind of ['icon', 'banner'] as const) {
      if (app[kind]) keep.add(key(app, kind))
    }
  }
  for (const id of stale) if (!keep.has(id)) stale.delete(id)
  if (reload) for (const id of keep) stale.add(id)
  for (const [id, entry] of images) {
    if (!keep.has(id)) images.delete(id)
    else if (reload) entry.checked = 0
  }
  const urls = new Set([...keep].map((id) => origin + '/api' + id))
  disk
    ?.then(async (cache) => {
      if (!cache) return
      for (const req of await cache.keys()) {
        if (!urls.has(req.url)) await cache.delete(req)
      }
    })
    .catch(() => {})
}

async function load(id: string, entry: Entry) {
  const cache = id.endsWith('&public') ? await disk : undefined
  const url = origin + '/api' + id
  function show(blob: Blob, checked: number) {
    entry.blob = blob
    entry.checked = checked
    for (const listener of entry.listeners) listener(blob)
  }
  if (!entry.blob) {
    const saved = await cache?.match(url).catch(() => undefined)
    if (saved) {
      const blob = await saved.blob().catch(() => null)
      if (blob?.size) show(blob, Number(saved.headers.get('x-saved')))
    }
  }
  if ((!stale.has(id) && Date.now() - entry.checked < lifetime) || images.get(id) !== entry) return
  const blob = await (await request(id.split('?')[0])).blob()
  if (!blob.size || images.get(id) !== entry) return
  stale.delete(id)
  show(blob, Date.now())
  await cache?.put(url, new Response(blob, { headers: { 'x-saved': String(entry.checked) } }))
}

export function useAppImage(app: StoreItem | undefined, kind: Kind, file?: File, reset = false) {
  const id = app?.[kind] && !file && !reset ? key(app, kind) : ''
  const [image, setImage] = useState<{ id: string; blob: Blob }>()
  useEffect(() => {
    if (!id) return
    const entry: Entry = images.get(id) ?? { checked: 0, listeners: new Set() }
    images.set(id, entry)
    const show = (blob: Blob) => setImage({ id, blob })
    entry.listeners.add(show)
    if (entry.blob) show(entry.blob)
    if ((stale.has(id) || Date.now() - entry.checked >= lifetime) && !entry.pending) {
      entry.pending = load(id, entry)
        .catch(() => {})
        .finally(() => {
          entry.pending = undefined
        })
    }
    return () => {
      entry.listeners.delete(show)
    }
  }, [id, app])
  const blob = file ?? (image?.id === id ? image.blob : images.get(id)?.blob)
  const [src, setSrc] = useState<{ blob: Blob; url: string }>()
  useLayoutEffect(() => {
    if (!blob) return
    const url = URL.createObjectURL(blob)
    setSrc({ blob, url })
    return () => URL.revokeObjectURL(url)
  }, [blob])
  return src && src.blob === blob ? src.url : ''
}
