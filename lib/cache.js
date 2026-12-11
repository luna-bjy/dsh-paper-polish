/**
 * Bounded result cache for the plugin's side-channel model calls, with the numbers
 * the audit report needs: lookups, hits, misses, hit rate, bytes held, evictions,
 * and the per-namespace split. It exists so that re-running a pass over the same
 * paragraph — the normal case when a user asks for another style — does not pay for
 * the same tokens twice, and so that "is the cache worth keeping" becomes a
 * measurement instead of a guess.
 *
 * Values are kept in memory only. Nothing here touches the manuscript, and a
 * restart simply starts counting again.
 * @module
 */

import { createHash } from 'node:crypto'

/** Live limits, adjustable through configure(). */
const limits = { maxEntries: 200, maxBytes: 6_000_000, defaultTtlMs: 10 * 60_000 }

/** key -> { value, bytes, at, hits, namespace } */
const store = new Map()

/** Cumulative counters. */
const stats = {
  lookups: 0, hits: 0, misses: 0, stored: 0, evicted: 0, expired: 0, bytes: 0,
  byNamespace: {},
}

/**
 * Set the cache limits (clamped to sane ranges).
 * @param {{ maxEntries?: number, maxBytes?: number, defaultTtlMs?: number }} next - new limits.
 * @returns {object} the effective limits.
 */
export function configure(next = {}) {
  const entries = Number(next.maxEntries)
  const bytes = Number(next.maxBytes)
  const ttl = Number(next.defaultTtlMs)
  if (Number.isFinite(entries) && entries >= 1 && entries <= 5000) limits.maxEntries = Math.floor(entries)
  if (Number.isFinite(bytes) && bytes >= 1024) limits.maxBytes = Math.floor(bytes)
  if (Number.isFinite(ttl) && ttl >= 1000) limits.defaultTtlMs = Math.floor(ttl)
  return { ...limits }
}

/**
 * Current limits, for the panel and the tool description.
 * @returns {{ maxEntries: number, maxBytes: number, defaultTtlMs: number }} the limits.
 */
export function limitsNow() {
  return { ...limits }
}

/**
 * Stable key from any set of string parts.
 * @param {string} namespace - lane name (cloud/discover/translate…).
 * @param {Array<string|number>} parts - the pieces that decide identity.
 * @returns {string} `namespace:hex`.
 */
export function makeKey(namespace, parts) {
  const hash = createHash('sha1')
  for (const part of parts) hash.update(String(part ?? '∅')).update('\x00')
  return `${String(namespace || 'default')}:${hash.digest('hex').slice(0, 20)}`
}

/**
 * Look one key up, counting the hit or the miss.
 * @param {string} key - from {@link makeKey}.
 * @returns {{ value: any }|undefined} the entry, or undefined when absent/expired.
 */
export function get(key) {
  stats.lookups += 1
  const row = store.get(key)
  if (row === undefined) {
    stats.misses += 1
    return undefined
  }
  if (row.expires <= Date.now()) {
    store.delete(key)
    stats.expired += 1
    stats.bytes -= row.bytes
    stats.misses += 1
    return undefined
  }
  row.hits += 1
  // refresh recency
  store.delete(key)
  store.set(key, row)
  stats.hits += 1
  return { value: row.value }
}

/**
 * Store a value under a key, evicting least-recently-used rows past the budget.
 * @param {string} key - from {@link makeKey}.
 * @param {any} value - anything JSON-ish.
 * @param {{ bytes?: number, ttlMs?: number }} [options] - size hint and lifetime.
 * @returns {boolean} whether the value was stored.
 */
export function set(key, value, options = {}) {
  const namespace = String(key).split(':')[0]
  const bytes = Number.isFinite(Number(options.bytes)) && Number(options.bytes) > 0
    ? Math.floor(Number(options.bytes))
    : roughSize(value)
  const ttl = Number.isFinite(Number(options.ttlMs)) && Number(options.ttlMs) > 0 ? Number(options.ttlMs) : limits.defaultTtlMs
  const previous = store.get(key)
  if (previous !== undefined) stats.bytes -= previous.bytes
  store.set(key, { value, bytes, at: Date.now(), hits: previous?.hits ?? 0, namespace, expires: Date.now() + ttl })
  stats.bytes += bytes
  stats.stored += 1
  stats.byNamespace[namespace] = (stats.byNamespace[namespace] ?? 0) + 1
  evict()
  return true
}

/**
 * Read-through helper: return the cached value, or produce, store, and return it.
 * @param {string} namespace - lane name.
 * @param {Array<string|number>} parts - identity pieces.
 * @param {() => any} producer - the expensive computation.
 * @param {{ bytes?: number, ttlMs?: number }} [options] - storage hints.
 * @returns {any} the cached or freshly produced value.
 */
export function wrap(namespace, parts, producer, options = {}) {
  const key = makeKey(namespace, parts)
  const found = get(key)
  if (found !== undefined) return found.value
  const value = producer()
  if (value !== undefined) set(key, value, { ...(options.bytes === undefined ? {} : { bytes: options.bytes }), ...(options.ttlMs === undefined ? {} : { ttlMs: options.ttlMs }) })
  return value
}

/** Drop the oldest rows until both budgets fit. */
function evict() {
  while (store.size > limits.maxEntries || stats.bytes > limits.maxBytes) {
    const oldest = store.keys().next()
    if (oldest.done) break
    const row = store.get(oldest.value)
    store.delete(oldest.value)
    if (row !== undefined) stats.bytes -= row.bytes
    stats.evicted += 1
  }
}

/**
 * Statistics snapshot with the derived hit rate.
 * @returns {object} counters, hit rate, and the per-namespace split.
 */
export function statsNow() {
  const rate = stats.lookups === 0 ? null : Math.round((stats.hits / stats.lookups) * 1000) / 1000
  return {
    ...stats,
    entries: store.size,
    bytes: Math.max(0, stats.bytes),
    hitRate: rate,
    byNamespace: { ...stats.byNamespace },
    limits: { ...limits },
  }
}

/**
 * Most-reused rows, for the panel and the audit report.
 * @param {number} [limit] - how many rows.
 * @returns {Array<{ key: string, namespace: string, hits: number, bytes: number, ageMs: number }>} ranked rows.
 */
export function top(limit = 10) {
  const now = Date.now()
  return [...store.entries()]
    .map(([key, row]) => ({
      key,
      namespace: row.namespace,
      hits: row.hits,
      bytes: row.bytes,
      ageMs: Math.max(0, now - row.at),
      expires: row.expires,
    }))
    .sort((a, b) => b.hits - a.hits || b.bytes - a.bytes)
    .slice(0, Math.max(1, Math.floor(Number(limit) || 10)))
}

/**
 * Remove entries that never earned their keep.
 * @param {{ maxIdleMs?: number, minHits?: number, namespace?: string }} [options] - what counts as low value.
 * @returns {{ cleared: number, freedBytes: number }} the result.
 */
export function prune(options = {}) {
  const maxIdle = Number.isFinite(Number(options.maxIdleMs)) ? Number(options.maxIdleMs) : 5 * 60_000
  const minHits = Number.isFinite(Number(options.minHits)) ? Number(options.minHits) : 1
  const namespace = options.namespace === undefined ? undefined : String(options.namespace)
  const now = Date.now()
  let cleared = 0
  let freed = 0
  for (const [key, row] of [...store.entries()]) {
    if (namespace !== undefined && row.namespace !== namespace) continue
    if (row.hits >= minHits && row.expires > now) continue
    if (now - row.at < maxIdle && row.expires > now) continue
    store.delete(key)
    freed += row.bytes
    cleared += 1
  }
  stats.bytes = Math.max(0, stats.bytes - freed)
  return { cleared, freedBytes: freed }
}

/**
 * Drop cached rows (optionally one namespace only) and report how many went.
 * @param {string} [namespace] - limit the purge to one lane.
 * @returns {{ cleared: number }} removal count.
 */
export function clear(namespace) {
  let cleared = 0
  for (const key of [...store.keys()]) {
    if (namespace !== undefined && !String(key).startsWith(`${namespace}:`)) continue
    store.delete(key)
    cleared += 1
  }
  recomputeBytes()
  return { cleared }
}

/** Reset counters and contents (tests, and the panel's reset button). */
export function reset() {
  store.clear()
  stats.lookups = 0
  stats.hits = 0
  stats.misses = 0
  stats.stored = 0
  stats.evicted = 0
  stats.expired = 0
  stats.bytes = 0
  stats.byNamespace = {}
}

/** Recompute the byte total from what is actually held. */
function recomputeBytes() {
  let bytes = 0
  for (const row of store.values()) bytes += row.bytes
  stats.bytes = bytes
}

/** Cheap size estimate so a value does not need serialising twice. */
function roughSize(value) {
  if (typeof value === 'string') return value.length
  if (value === null || value === undefined) return 4
  if (typeof value === 'number' || typeof value === 'boolean') return 8
  try {
    return Math.min(200_000, JSON.stringify(value).length)
  } catch {
    return 1024
  }
}
