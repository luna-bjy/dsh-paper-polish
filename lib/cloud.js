/**
 * Cloud orchestration for the paper-polish plugin.
 *
 * Everything here is a side-channel model call: it never writes Session events,
 * never changes the conversation, and never imports Harness packages — it uses
 * the `llm` service object the Host already exposes
 * (`listProviders` / `listModels` / `prepareCall` / `stream`) exactly the way
 * DSH's own translator lane does.
 *
 * Call chain per request:
 *   prepareCall({provider, model, ...controls}, signal) → prepared
 *   prepared.stream({ ...prepared.config, system, messages, signal })
 * Failures in `prepareCall` validation are retried by dropping the unsupported
 * control, because reasoning-effort and sampling support differs per route.
 * @module
 */

import { makeKey, get as cacheGet, set as cachePut, clear as cacheClear } from './cache.js'

/** How long one discovery pass is reused. */
const CATALOG_TTL_MS = 60_000

/** Side-channel spend for this plugin instance. */
const spend = { calls: 0, inputTokens: 0, outputTokens: 0, failed: 0, ms: 0, cached: 0 }

/** Models whose id suggests embeddings, audio, or image work, not prose. */
const NON_TEXT = /(embed|rerank|ocr|tts|asr|whisper|audio|image|vision|voice|translation-|moderation|realtime|search-)/i

/** Models that read like the stronger prose engines of their family. */
const STRONG = /(v4-pro|-pro\b|-max\b|max$|ultra|plus|turbo|reasoner|\br1\b|thinking|glm-5|kimi|minimax|qwen[34]|claude|sonnet|opus|gpt-[45]|gemini-[23]|deepseek-v[34]|savant)/i

/** Models that read like cheap or specialised routes. */
const WEAK = /(flash|lite|tiny|small|nano|mini|express|preview|free|\b[1378]b\b|embed|rerank|ocr|tts|asr|whisper|audio|image|vision-|voice|moderation|realtime)/i

/** Providers carrying the user's own configured credentials rank first. */
const PRIMARY = /(official|account|default)$/i

/**
 * List text-capable routes the Host can currently dispatch.
 * @param {object} llm - the `llm` service.
 * @param {boolean} [refresh] - bypass the short discovery cache.
 * @returns {Promise<Array<{ provider: string, model: string, name: string, description?: string, contextWindow?: number, usable: boolean, note?: string }>>} route rows.
 */
export async function discover(llm, refresh = false) {
  const key = makeKey('discover', ['catalog'])
  if (!refresh) {
    const hit = cacheGet(key)
    if (hit !== undefined) return hit.value
  }
  const rows = []
  let providers = []
  try {
    providers = llm.listProviders() ?? []
  } catch (error) {
    return [{ provider: '(none)', model: '(none)', name: String(error?.message ?? error), usable: false, note: 'listProviders failed' }]
  }
  for (const entry of providers) {
    let models = []
    let note
    try {
      models = await llm.listModels(entry.id) ?? []
    } catch (error) {
      note = String(error?.message ?? error).slice(0, 160)
    }
    if (models.length === 0) {
      rows.push({ provider: entry.id, model: '(none listed)', name: entry.name ?? entry.id, usable: false, ...(note ? { note } : {}) })
      continue
    }
    for (const model of models) {
      const modalities = model.inputModalities
      const textOk = modalities === undefined || modalities.includes('text')
      rows.push({
        provider: entry.id,
        model: model.id,
        name: model.name ?? model.id,
        ...(model.description === undefined ? {} : { description: model.description }),
        usable: textOk && !NON_TEXT.test(model.id),
        ...(note ? { note } : {}),
      })
    }
  }
  cachePut(key, rows, { ttlMs: CATALOG_TTL_MS, bytes: rows.length * 120 })
  return rows
}

/**
 * Pick routes for one fan-out: explicit selections win, otherwise rank the
 * usable catalog so the strongest prose models come first.
 * @param {object} llm - the `llm` service.
 * @param {{ models?: string[], count?: number, refresh?: boolean }} options - selection.
 * @returns {Promise<{ chosen: Array<{ provider: string, model: string, name: string }>, rejected: string[], catalog: object[] }>} the selection.
 */
export async function selectRoutes(llm, options = {}) {
  const catalog = await discover(llm, options.refresh === true)
  const usable = catalog.filter(row => row.usable)
  const wanted = Array.isArray(options.models) ? options.models.filter(Boolean) : []
  const chosen = []
  const rejected = []
  for (const spec of wanted) {
    const [provider, ...rest] = String(spec).split('/')
    const model = rest.join('/')
    const hit = usable.find(row => row.provider === provider && row.model === model)
      ?? usable.find(row => row.model === String(spec))
    if (hit !== undefined) chosen.push({ provider: hit.provider, model: hit.model, name: hit.name })
    else rejected.push(`${spec} (未注册、不可用或无凭据)`)
  }
  const count = Math.max(1, Math.min(4, Number(options.count) || 2))
  if (chosen.length < count) {
    const ranked = usable
      .filter(row => !chosen.some(pick => pick.provider === row.provider && pick.model === row.model))
      .sort((a, b) => scoreRoute(b) - scoreRoute(a))
    // An ensemble only helps when the members differ: take distinct model ids
    // first, and only fall back to a second provider of an already-chosen model
    // when no different model remains.
    for (const row of ranked) {
      if (chosen.length >= count) break
      if (chosen.some(pick => pick.model === row.model)) continue
      chosen.push({ provider: row.provider, model: row.model, name: row.name })
    }
    for (const row of ranked) {
      if (chosen.length >= count) break
      if (chosen.some(pick => pick.provider === row.provider && pick.model === row.model)) continue
      chosen.push({ provider: row.provider, model: row.model, name: row.name })
    }
  }
  return { chosen, rejected, catalog }
}

/** Heuristic rank so auto-selection prefers strong long-context prose engines. */
function scoreRoute(row) {
  let score = 0
  if (STRONG.test(row.model)) score += 4
  if (WEAK.test(row.model)) score -= 4
  if (/(chat|gen|text|llm)/i.test(row.model)) score += 1
  if (typeof row.contextWindow === 'number') score += Math.min(3, row.contextWindow / 128_000)
  if (PRIMARY.test(row.provider)) score += 1.5
  return score
}

/**
 * One side-channel model call with control degradation and a hard deadline.
 * @param {object} llm - the `llm` service.
 * @param {{ provider: string, model: string, system: string, user: string, temperature?: number, maxTokens?: number, reasoningEffort?: string, timeoutMs?: number, signal?: AbortSignal }} request - the call.
 * @returns {Promise<{ text: string, usage: object, ms: number, finish: string, provider: string, model: string, dropped: string[] }>} the response.
 */
export async function callModel(llm, request) {
  const started = Date.now()
  // A repeat of the exact same call is answered from cache: no tokens, no spend.
  const cacheKey = makeKey('call', [
    request.provider, request.model,
    request.temperature ?? '', request.maxTokens ?? '', request.reasoningEffort ?? '',
    request.system ?? '', request.user ?? '',
  ])
  const hit = cacheGet(cacheKey)
  if (hit !== undefined) {
    spend.cached += 1
    return { ...hit.value, cached: true }
  }
  const timeoutMs = Number(request.timeoutMs) || 90_000
  const outer = request.signal
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('polish cloud timeout')), timeoutMs)
  const signal = outer === undefined ? controller.signal
    : (typeof AbortSignal.any === 'function' ? AbortSignal.any([outer, controller.signal]) : outer)
  const dropped = []

  const controls = {}
  if (request.temperature !== undefined) controls.temperature = request.temperature
  if (request.maxTokens !== undefined) controls.maxTokens = request.maxTokens
  if (request.reasoningEffort !== undefined) controls.reasoningEffort = request.reasoningEffort

  let prepared
  try {
    prepared = await llm.prepareCall({ provider: request.provider, model: request.model, ...controls }, signal)
  } catch (error) {
    // Retry by dropping controls the route rejects, then by dropping all of them.
    const ladder = ['reasoningEffort', 'temperature', 'maxTokens']
    let last = error
    for (const key of ladder) {
      if (!(key in controls)) continue
      delete controls[key]
      dropped.push(key)
      try {
        prepared = await llm.prepareCall({ provider: request.provider, model: request.model, ...controls }, signal)
        last = undefined
        break
      } catch (retry) {
        last = retry
      }
    }
    if (prepared === undefined) {
      try {
        prepared = await llm.prepareCall({ provider: request.provider, model: request.model }, signal)
        dropped.push(...ladder.filter(key => key in request))
      } catch (final) {
        clearTimeout(timer)
        spend.failed += 1
        throw cloudError(final, request, 'prepare')
      }
    }
    if (prepared === undefined) {
      clearTimeout(timer)
      spend.failed += 1
      throw cloudError(last, request, 'prepare')
    }
  }

  const messages = [{ role: 'user', content: [{ type: 'text', text: request.user }] }]
  const options = { ...prepared.config, system: request.system, messages, signal }
  const parts = []
  const blocks = new Map()
  let usage
  let finish = 'unknown'
  try {
    for await (const chunk of prepared.stream(options)) {
      if (chunk.type === 'text-delta') parts[chunk.index] = (parts[chunk.index] ?? '') + chunk.text
      else if (chunk.type === 'block-end' && chunk.block?.type === 'text') blocks.set(chunk.index, chunk.block.text)
      else if (chunk.type === 'usage') usage = chunk.usage
      else if (chunk.type === 'finish') {
        finish = chunk.reason?.kind ?? 'unknown'
        if (finish === 'error' || finish === 'aborted') {
          throw cloudError(chunk.reason?.failure ?? new Error('model stream failed'), request, 'stream')
        }
      }
      if (signal.aborted) throw cloudError(signal.reason, request, 'abort')
    }
  } catch (error) {
    clearTimeout(timer)
    spend.failed += 1
    throw error instanceof Error && error.name === 'CloudError' ? error : cloudError(error, request, 'stream')
  } finally {
    clearTimeout(timer)
  }

  const ordered = [...parts.keys()].sort((a, b) => a - b).map(index => blocks.get(index) ?? parts[index] ?? '')
  const text = ordered.join('').trim()
  const ms = Date.now() - started
  spend.calls += 1
  spend.ms += ms
  if (usage !== undefined) {
    spend.inputTokens += usage.inputTokens ?? 0
    spend.outputTokens += usage.outputTokens ?? 0
  }
  if (text === '') throw cloudError(new Error('empty completion'), request, 'empty')
  const outcome = { text, usage: usage ?? {}, ms, finish, provider: request.provider, model: request.model, dropped, cached: false }
  cachePut(cacheKey, outcome, { bytes: (request.user ?? '').length + (request.system ?? '').length + text.length })
  return outcome
}

/** Wrap any failure as a typed, model-facing error. */
function cloudError(cause, request, stage) {
  const message = cause instanceof Error ? cause.message : String(cause ?? 'unknown')
  const error = new Error(`cloud call failed (${stage}) on ${request.provider}/${request.model}: ${message}`.slice(0, 400))
  error.name = 'CloudError'
  return error
}

/**
 * Map with bounded concurrency, preserving input order.
 * @param {unknown[]} items - work list.
 * @param {number} limit - simultaneous tasks.
 * @param {(item: unknown, index: number) => Promise<unknown>} fn - worker.
 * @returns {Promise<unknown[]>} results, with thrown values turned into `{ error }`.
 */
export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length)
  let cursor = 0
  const workers = new Array(Math.max(1, Math.min(limit, items.length))).fill(0).map(async () => {
    while (cursor < items.length) {
      const index = cursor++
      try {
        out[index] = await fn(items[index], index)
      } catch (error) {
        out[index] = { error: error?.message ?? String(error) }
      }
    }
  })
  await Promise.all(workers)
  return out
}

/**
 * Extract a JSON object from a completion that may be fenced or padded.
 * @param {string} text - raw model output.
 * @returns {{ value: object | undefined, degraded: boolean }} parsed value and whether extraction was lossy.
 */
export function parseJsonObject(text) {
  const direct = tryJson(text)
  if (direct !== undefined) return { value: direct, degraded: false }
  const fence = String(text).match(/```(?:json)?\s*([\s\S]{0,20000}?)```/i)?.[1]
  const fromFence = fence === undefined ? undefined : tryJson(fence)
  if (fromFence !== undefined) return { value: fromFence, degraded: true }
  const start = String(text).indexOf('{')
  const end = String(text).lastIndexOf('}')
  if (start >= 0 && end > start) {
    const sliced = tryJson(String(text).slice(start, end + 1))
    if (sliced !== undefined) return { value: sliced, degraded: true }
  }
  return { value: undefined, degraded: true }
}

/** JSON.parse with no throw. */
function tryJson(value) {
  try {
    const parsed = JSON.parse(String(value).trim())
    return parsed !== null && typeof parsed === 'object' ? parsed : undefined
  } catch {
    return undefined
  }
}

/** Split long text into paragraph chunks that keep headings with their body. */
export function chunkText(text, maxChars = 3000) {
  const blocks = String(text).split(/\n{2,}/)
  const chunks = []
  let buffer = ''
  for (const block of blocks) {
    if (buffer.length > 0 && (buffer + block).length > maxChars) {
      chunks.push(buffer.trim())
      buffer = ''
    }
    buffer += `${block}\n\n`
    while (buffer.length > maxChars * 1.6) {
      const cut = buffer.lastIndexOf('\n', maxChars)
      chunks.push(buffer.slice(0, cut > 200 ? cut : maxChars).trim())
      buffer = buffer.slice(cut > 200 ? cut : maxChars)
    }
  }
  if (buffer.trim().length > 0) chunks.push(buffer.trim())
  return chunks.length > 0 ? chunks : [String(text)]
}

/** Current side-channel spend, for reporting and budget guards. */
export function spendNow() {
  return { ...spend }
}

/** Reset the discovery cache (after a provider change). */
export function forgetCatalog() {
  cacheClear('discover')
}

/**
 * Drop cached model results (used by tests and the cache-management action).
 * @returns {{ cleared: number }} how many entries went away.
 */
export function forgetResults() {
  return cacheClear('call')
}
