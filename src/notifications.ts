import type { StoreItem } from '../shared/store'

export type Options = {
  boot: boolean
  background: boolean
  afterExit: boolean
  scheduleError?: string
  updates: boolean
  listings: boolean
}
export type Feed = {
  known: string[]
  announced: Record<string, string>
  inbox: string[]
  later: Record<string, number>
}
export const interval = 30 * 60 * 1000
export const eventId = (app: StoreItem, update: boolean) =>
  update ? 'update:' + app.id + ':' + app.version : 'new:' + app.id

// Run only after a successful catalog read. An empty first catalog is a valid baseline.
export function reconcile(
  previous: Feed | undefined,
  available: StoreItem[],
  updates: StoreItem[],
  options: Options,
  now: number,
) {
  const known = new Set(previous?.known)
  const inbox = new Set(previous?.inbox)
  const announced = { ...previous?.announced }
  const later: Record<string, number> = {}
  const fresh: StoreItem[] = []
  const changed: StoreItem[] = []
  const listings: StoreItem[] = []
  function due(app: StoreItem, update: boolean, first: boolean) {
    const key = eventId(app, update)
    const until = previous?.later[key]
    if (until && until > now) later[key] = until
    else if (first || until) (update ? changed : fresh).push(app)
  }
  for (const app of available) {
    const first = !!previous && !known.has(app.id)
    known.add(app.id)
    if (!options.listings || updates.includes(app)) continue
    if (first || inbox.has(app.id)) {
      listings.push(app)
      due(app, false, first)
    }
  }
  for (const app of updates) {
    if (options.updates) due(app, true, announced[app.id] !== app.version)
    announced[app.id] = app.version
  }
  return {
    feed: { known: [...known], announced, inbox: listings.map((a) => a.id), later },
    listings,
    fresh,
    changed,
  }
}
