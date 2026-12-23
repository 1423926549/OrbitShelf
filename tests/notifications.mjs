// node --test tests/notifications.mjs (Node 24+)
import test from 'node:test'
import assert from 'node:assert/strict'
import { eventId, interval, reconcile } from '../src/notifications.ts'

const options = { listings: true, updates: true }
const cloud = { id: 'weather', version: '0.2.0' }
const game = { id: 'game', version: '0.1.0' }

test('first catalog is a baseline, installed updates still notify once per version', () => {
  const first = reconcile(undefined, [cloud], [cloud], options, 0)
  assert.deepEqual(first.changed, [cloud])
  assert.deepEqual(first.fresh, [])
  const restart = reconcile(JSON.parse(JSON.stringify(first.feed)), [cloud], [cloud], options, 1)
  assert.deepEqual(restart.changed, [])
  const newer = { ...cloud, version: '0.2.1' }
  assert.deepEqual(reconcile(restart.feed, [newer], [newer], options, 2).changed, [newer])
})

test('new listings are grouped with updates and do not reappear after removal', () => {
  const empty = reconcile(undefined, [], [], options, 0)
  const mixed = reconcile(empty.feed, [cloud, game], [cloud], options, 1)
  assert.deepEqual(mixed.fresh, [game])
  assert.deepEqual(mixed.changed, [cloud])
  const repeat = reconcile(mixed.feed, [cloud, game], [cloud], options, 2)
  assert.deepEqual(repeat.listings, [game])
  assert.deepEqual(repeat.fresh, [])
  const removed = reconcile(mixed.feed, [], [], options, 3)
  assert.deepEqual(removed.listings, [])
  assert.deepEqual(reconcile(removed.feed, [game], [], options, 4).fresh, [])
})

test('snooze survives restart and only repeats still-relevant events once', () => {
  const empty = reconcile(undefined, [], [], options, 0)
  const { feed } = reconcile(empty.feed, [cloud, game], [cloud], options, 1)
  feed.later[eventId(cloud, true)] = interval
  feed.later[eventId(game, false)] = interval
  const restart = reconcile(
    JSON.parse(JSON.stringify(feed)),
    [cloud, game],
    [cloud],
    options,
    interval - 1,
  )
  assert.deepEqual(restart.changed, [])
  const due = reconcile(restart.feed, [cloud, game], [], options, interval)
  assert.deepEqual(due.fresh, [game])
  assert.deepEqual(due.changed, [])
  assert.deepEqual(due.feed.later, {})
  assert.deepEqual(reconcile(due.feed, [cloud, game], [], options, interval + 1).fresh, [])
  assert.deepEqual(reconcile(restart.feed, [cloud], [cloud], options, interval).changed, [cloud])
})

test('independent notification switches suppress events without replaying old items', () => {
  const { feed } = reconcile(undefined, [cloud], [], options, 0)
  const muted = reconcile(feed, [cloud, game], [cloud], { updates: false, listings: false }, 1)
  assert.deepEqual(muted.changed, [])
  assert.deepEqual(muted.fresh, [])
  assert.deepEqual(reconcile(muted.feed, [cloud, game], [cloud], options, 2).fresh, [])
  assert.deepEqual(
    reconcile(feed, [cloud, game], [cloud], { ...options, updates: false }, 2).fresh,
    [game],
  )
  assert.deepEqual(
    reconcile(feed, [cloud, game], [cloud], { ...options, listings: false }, 2).changed,
    [cloud],
  )
})
