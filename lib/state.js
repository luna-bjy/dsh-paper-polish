/**
 * In-memory activity log for the plugin's own dashboard. This is a derived cache
 * by design: nothing here is authoritative, nothing is persisted, and a restart
 * clears it. Session events stay the source of truth for the manuscript work.
 * @module
 */

const CAP = 24

/** Ring of recent job summaries, newest first. */
const jobs = []

/** Recent routing decisions: which paragraph class went to which preset. */
const routing = []

/** Recent degradation events: a route that failed and what replaced it. */
const fallbacks = []

/** Terminology changes made during this instance, newest first. */
const terms = []

/** Guard verdict tallies and block reasons for the audit report. */
const guards = { pass: 0, warn: 0, fail: 0, flagged: 0, formulas: 0, byReason: Object.create(null) }

/** Workspace seen on the most recent tool call, so the panel can read its rules. */
let workspace = undefined

/** Manuscript most recently touched, so the panel can re-measure without a file arg. */
let source = undefined

/**
 * Remember the active workspace (path only, never file contents).
 * @param {string} cwd - absolute workspace directory.
 */
export function setWorkspace(cwd) {
  if (typeof cwd === 'string' && cwd.length > 0) workspace = cwd
}

/**
 * Remember the manuscript a tool last read or wrote (relative path or label).
 * @param {string} value - source label as shown to the user.
 */
export function setSource(value) {
  if (typeof value === 'string' && value.length > 0 && !value.startsWith('(')) source = value
}

/**
 * The most recent manuscript label.
 * @returns {string|undefined} the path, or undefined before any file work.
 */
export function lastSource() {
  return source
}

/**
 * The last workspace the tools operated in.
 * @returns {string|undefined} the directory, or undefined before any file work.
 */
export function lastWorkspace() {
  return workspace
}

/** Cumulative counters keyed by lane. */
const counters = { rewrite: 0, review: 0, pipeline: 0, glossary: 0, apply: 0, rejected: 0, routed: 0, fallback: 0, flagged: 0 }

/**
 * Record one completed job.
 * @param {string} kind - rewrite/review/pipeline/glossary/apply.
 * @param {object} summary - compact facts to show.
 * @returns {object} the stored row.
 */
export function record(kind, summary) {
  const row = { kind, at: Date.now(), ...summary }
  if (Object.hasOwn(counters, kind)) counters[kind] += 1
  if (summary?.rejected) counters.rejected += Number(summary.rejected) || 0
  if (summary?.flagged) counters.flagged += Number(summary.flagged) || 0
  jobs.unshift(row)
  if (jobs.length > CAP) jobs.length = CAP
  return row
}

/**
 * Record one differentiated-routing decision.
 * @param {{ kind: string, source: string, routes: string[] }} row - what was dispatched where.
 * @returns {object} the stored row.
 */
export function noteRouting(row) {
  const entry = { at: Date.now(), kind: String(row?.kind ?? 'description'), source: String(row?.source ?? 'auto'), routes: (row?.routes ?? []).map(String) }
  counters.routed += 1
  routing.unshift(entry)
  if (routing.length > CAP) routing.length = CAP
  return entry
}

/**
 * Record one degradation event (route failure, preset unavailable, timeout).
 * @param {{ from: string, to: string, reason: string }} row - the switch.
 * @returns {object} the stored row.
 */
export function noteFallback(row) {
  const entry = { at: Date.now(), from: String(row?.from ?? ''), to: String(row?.to ?? ''), reason: String(row?.reason ?? '').slice(0, 160) }
  counters.fallback += 1
  fallbacks.unshift(entry)
  if (fallbacks.length > CAP) fallbacks.length = CAP
  return entry
}

/**
 * Routing decisions aggregated per paragraph class, plus the recent trail.
 * @returns {{ table: object[], recent: object[] }} routing view.
 */
export function routingLog() {
  const byKind = new Map()
  for (const row of routing) {
    const bucket = byKind.get(row.kind) ?? { kind: row.kind, decisions: 0, sources: new Set(), routes: new Map() }
    bucket.decisions += 1
    bucket.sources.add(row.source)
    for (const route of row.routes) bucket.routes.set(route, (bucket.routes.get(route) ?? 0) + 1)
    byKind.set(row.kind, bucket)
  }
  const table = [...byKind.values()].map(bucket => ({
    kind: bucket.kind,
    decisions: bucket.decisions,
    sources: [...bucket.sources],
    routes: [...bucket.routes].sort((a, b) => b[1] - a[1]).map(([route, count]) => ({ route, count })),
  }))
  return { table, recent: routing.map(row => ({ ...row })) }
}

/**
 * Record a terminology-table change so the audit report can list them.
 * @param {{ action: string, added?: string[], updated?: string[], removed?: string[], entries?: number }} row - what changed.
 * @returns {object} the stored row.
 */
export function noteTerm(row) {
  const entry = {
    at: Date.now(),
    action: String(row?.action ?? 'add'),
    added: (row?.added ?? []).map(String),
    updated: (row?.updated ?? []).map(String),
    removed: (row?.removed ?? []).map(String),
    entries: Number.isFinite(Number(row?.entries)) ? Number(row.entries) : 0,
  }
  terms.unshift(entry)
  if (terms.length > CAP) terms.length = CAP
  return entry
}

/**
 * Terminology change log.
 * @returns {object[]} newest first.
 */
export function termLog() {
  return terms.map(row => ({ ...row, added: [...row.added], updated: [...row.updated], removed: [...row.removed] }))
}

/**
 * Tally one guard decision.
 * @param {{ verdict?: string, flagged?: boolean, reasons?: Array<{kind: string}>, formulas?: number }} outcome - a guardUnit result.
 * @returns {object} the running tally.
 */
export function noteGuard(outcome) {
  const verdict = String(outcome?.verdict ?? 'pass')
  if (Object.hasOwn(guards, verdict) && typeof guards[verdict] === 'number') guards[verdict] += 1
  if (outcome?.flagged) guards.flagged += 1
  if (Number.isFinite(Number(outcome?.formulas))) guards.formulas += Number(outcome.formulas)
  for (const row of outcome?.reasons ?? []) {
    if (row.kind === 'formula_isolated') continue
    if (!Object.hasOwn(guards.byReason, row.kind)) guards.byReason[row.kind] = 0
    guards.byReason[row.kind] += 1
  }
  return { ...guards, byReason: { ...guards.byReason } }
}

/**
 * Guard tallies.
 * @returns {object} counters with a copy of the reason map.
 */
export function guardStats() {
  return { ...guards, byReason: { ...guards.byReason } }
}

/**
 * Recent degradation events.
 * @returns {object[]} newest first.
 */
export function fallbackLog() {
  return fallbacks.map(row => ({ ...row }))
}

/**
 * Recent rows.
 * @returns {object[]} copies safe to serialize.
 */
export function recent() {
  return jobs.map(row => ({ ...row }))
}

/**
 * Counters snapshot.
 * @returns {object} per-lane totals.
 */
export function totals() {
  return { ...counters }
}

/** Clear the log (used by tests and the refresh action). */
export function reset() {
  jobs.length = 0
  routing.length = 0
  fallbacks.length = 0
  terms.length = 0
  guards.pass = 0
  guards.warn = 0
  guards.fail = 0
  guards.flagged = 0
  guards.formulas = 0
  for (const key of Object.keys(guards.byReason)) delete guards.byReason[key]
  for (const key of Object.keys(counters)) counters[key] = 0
  source = undefined
}
