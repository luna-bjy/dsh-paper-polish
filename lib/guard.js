/**
 * Paragraph-level guard: the acceptance layer between "a model returned text" and
 * "the pipeline may adopt it". Three things must hold before a unit is adopted —
 * the fact guard passes, every formula comes back byte-identical, and the
 * author's stated model assumptions and locked phrases survive verbatim. A unit
 * below the configurable retention threshold is flagged and marked for one retry
 * instead of being silently accepted.
 * @module
 */

import { check } from './check.js'
import { extractFormulas } from './formula.js'
import { wordDiff } from './diff.js'
import { ZH_CLICHE, EN_CLICHE } from './rules.js'

/** Default fraction of source tokens a rewrite must retain. */
export const DEFAULT_MIN_RETENTION = 0.55

/** Phrases that mark an assumption statement when no heading is available. */
const ASSUMPTION_MARKERS = [
  /模型假设/, /基本假设/, /合理假设/, /假设\s*[一二三四五六七八九十\d]+/, /假设\s*[Hh]\d/, /不失一般性/,
  /假定/, /我们假设/, /作\s*如下假设/,
  /\bAssumption\b/, /\bwe assume\b/i, /\bwithout loss of generality\b/i, /\bit is assumed that\b/i,
  /\bsuppose that\b/i, /\blet us assume\b/i,
]

/** Headings that make a whole unit an assumption block. */
const ASSUMPTION_HEADING = /模型假设|基本假设|符号说明|assumption|notation/i

/**
 * Guard one paragraph against its rewrite.
 * @param {string} before - source unit.
 * @param {string} after - candidate rewrite.
 * @param {string} [format] - format id (tex/typ/md/txt).
 * @param {{ minRetention?: number, maxChangeRatio?: number, protectedPhrases?: string[], checkRows?: number, heading?: string, formulaIsolation?: boolean }} [options] - thresholds and locks.
 * @returns {{ verdict: string, flagged: boolean, retry: boolean, retention: number, changeRatio: number, reasons: Array<object>, guard: object }} the decision.
 */
export function guardUnit(before, after, format = 'tex', options = {}) {
  const minRetention = finite(options.minRetention, DEFAULT_MIN_RETENTION)
  const isolation = options.formulaIsolation !== false
  const phrases = Array.isArray(options.protectedPhrases) ? options.protectedPhrases.filter(Boolean) : []
  const guard = check(before, String(after ?? ''), {
    maxChangeRatio: options.maxChangeRatio,
    maxRows: options.checkRows ?? 8,
    minRetention: Math.min(minRetention, 0.35),
  })
  const reasons = []
  let fail = guard.violations.length > 0
  let flagged = false

  // 1. Formula isolation: display and inline maths must come back untouched.
  if (isolation) {
    const drift = compareFormulas(before, String(after ?? ''), format)
    if (drift.lost.length > 0 || drift.added.length > 0) {
      fail = true
      reasons.push({
        kind: 'formula_drift',
        detail: `公式内容被改动：丢失 ${drift.lost.slice(0, 3).map(clip).join(' / ') || '无'}，新增 ${drift.added.slice(0, 3).map(clip).join(' / ') || '无'}`,
        fix: '公式块不参与润色：把原公式逐字放回，只改周围文字',
      })
    } else if (drift.blockCount > 0 || drift.inlineCount > 0) {
      reasons.push({
        kind: 'formula_isolated',
        detail: `公式 ${drift.blockCount} 块 / ${drift.inlineCount} 处已按字节保留，未送入模型改写`,
        fix: '',
      })
    }
  }

  // 2. Model assumptions: an assumption statement is the author's, not the editor's.
  const assumptions = compareAssumptions(before, String(after ?? ''), options.heading)
  if (assumptions.touched.length > 0) {
    fail = true
    reasons.push({
      kind: 'assumption_touched',
      detail: `模型假设表述被改动：${assumptions.touched.slice(0, 3).map(clip).join(' / ')}`,
      fix: '恢复假设原句；假设的内容与编号不得由润色修改',
    })
  }

  // 3. Locked phrases from the config (自定义守卫规则).
  const missing = []
  const flatAfter = normalizeSpace(after)
  for (const phrase of phrases) {
    const text = String(phrase)
    if (normalizeSpace(before).includes(text) && !flatAfter.includes(normalizeSpace(text))) missing.push(clip(text))
  }
  if (missing.length > 0) {
    fail = true
    reasons.push({ kind: 'locked_phrase_lost', detail: `保护短语缺失：${missing.slice(0, 5).join(' / ')}`, fix: '逐字放回保护短语' })
  }

  // 3b. Forbidden words: the author's ban list, enforced on the output side.
  const banned = Array.isArray(options.forbidden) ? options.forbidden.filter(Boolean) : []
  const used = []
  for (const word of banned) {
    const text = String(word)
    if (mentions(flatAfter, text)) used.push(clip(text))
  }
  if (used.length > 0) {
    fail = true
    reasons.push({ kind: 'forbidden_used', detail: `输出出现禁用词：${[...new Set(used)].slice(0, 6).join(' / ')}`, fix: '改用作者允许的表述（polish_guard action=list 看规则）' })
  }

  // 4. Retention floor: how much of the source survived. Measured as kept/left —
  // not the symmetric overlap ratio — so cutting a cliché or tightening a sentence
  // is not punished, while replacing the content wholesale is flagged for a retry.
  // A deletion that only removes catalogued filler is exempted, because that edit
  // is the point of polishing rather than a loss of substance.
  const keepRatio = Math.max(0, Math.min(1, 1 - guard.metrics.changeRatio))
  let exempted = false
  if (keepRatio < minRetention) {
    exempted = options.clicheExemption !== false && clichedOnlyRemoval(before, String(after ?? ''), format)
    if (exempted) {
      reasons.push({
        kind: 'cliche_deletion',
        detail: `删除内容只命中套话/填充词（内容保留 ${pct(keepRatio)}），按精简通过`,
        fix: '',
      })
    } else {
      flagged = true
      reasons.push({
        kind: 'low_retention',
        detail: `原句内容保留 ${pct(keepRatio)} 低于阈值 ${pct(minRetention)}`,
        fix: '降低改写幅度重试一轮：保留句式主干，只替换词与连接',
      })
    }
  }

  const verdict = fail ? 'fail' : flagged || guard.advisories.length > 0 ? 'warn' : 'pass'
  return {
    verdict,
    flagged,
    retry: flagged || fail,
    retention: guard.metrics.retention,
    keepRatio,
    exempted,
    changeRatio: guard.metrics.changeRatio,
    minRetention,
    reasons,
    guard,
  }
}

/** Reasons that inform the reader without blocking adoption. */
export const SOFT_REASONS = ['formula_isolated', 'cliche_deletion']

/**
 * Keep only the blocking reasons from a guard outcome.
 * @param {object[]} reasons - the reasons array from {@link guardUnit}.
 * @returns {object[]} the blocking rows.
 */
export function hardReasons(reasons) {
  return (reasons ?? []).filter(row => !SOFT_REASONS.includes(row.kind))
}

/**
 * Summarise a routing/guard failure for logs and the panel.
 * @param {object} outcome - a {@link guardUnit} result.
 * @returns {string} one compact line.
 */
export function guardNote(outcome) {
  const kinds = hardReasons(outcome.reasons).map(row => row.kind)
  const base = `${outcome.verdict} keep=${pct(outcome.keepRatio)} change=${pct(outcome.changeRatio)}`
  return kinds.length === 0 ? base : `${base} · ${[...new Set(kinds)].join(', ')}`
}

/** Multiset comparison of formula bodies between two versions. */
function compareFormulas(before, after, format) {
  const left = extractFormulas(before, format)
  const right = extractFormulas(after, format)
  const pool = new Map()
  for (const span of right) pool.set(canon(span.raw), (pool.get(canon(span.raw)) ?? 0) + 1)
  const lost = []
  for (const span of left) {
    const key = canon(span.raw)
    const count = pool.get(key) ?? 0
    if (count === 0) lost.push(span.raw)
    else pool.set(key, count - 1)
  }
  const seen = new Map()
  for (const span of left) seen.set(canon(span.raw), (seen.get(canon(span.raw)) ?? 0) + 1)
  const added = []
  for (const span of right) {
    const key = canon(span.raw)
    if ((pool.get(key) ?? 0) > (seen.get(key) ?? 0) && !added.includes(span.raw)) added.push(span.raw)
  }
  return {
    lost,
    added,
    blockCount: left.filter(span => span.kind === 'block').length,
    inlineCount: left.filter(span => span.kind === 'inline').length,
  }
}

/** Whether a surface form occurs in a span, tolerant of word boundaries. */
function mentions(span, form) {
  const text = String(form ?? '')
  if (text.length === 0) return false
  if (/[A-Za-z0-9]/.test(text[0])) {
    const escaped = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, 'i').test(span)
  }
  return span.includes(text)
}

/** Collect the assumption statements a source unit carries and check they survived. */
function compareAssumptions(before, after, heading) {
  const isBlock = ASSUMPTION_HEADING.test(String(heading ?? ''))
  const statements = []
  for (const sentence of splitSentencesLoose(before)) {
    if (ASSUMPTION_MARKERS.some(marker => marker.test(sentence))) statements.push(sentence.trim())
  }
  if (isBlock && statements.length === 0) statements.push(before.trim().slice(0, 200))
  const flat = normalizeSpace(after)
  const touched = statements.filter(statement => !flat.includes(normalizeSpace(statement)))
  return { statements, touched }
}

/** Sentence-ish split used only for marker detection. */
function splitSentencesLoose(text) {
  return String(text ?? '')
    .split(/(?<=[。！？；;.])\s+|\n+/)
    .map(part => part.trim())
    .filter(part => part.length > 0)
}

/** Collapse whitespace so a line-wrap change is not read as a content change. */
function normalizeSpace(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

/**
 * Whether everything the rewrite deleted is catalogued filler, not substance.
 * @param {string} before - source unit.
 * @param {string} after - candidate rewrite.
 * @param {string} format - format id.
 * @returns {boolean} true when only cliché and padding disappeared.
 */
function clichedOnlyRemoval(before, after, format) {
  const deleted = wordDiff(before, after, { format }).ops
    .filter(op => op.type === 'del')
    .map(op => op.text)
    .join('')
  const bare = (value) => value.replace(/[\s，,。.;；、:：（）()「」『』“”"'`—－＊*·\-]/g, '')
  const total = bare(deleted).length
  if (total < 4) return false
  let rest = deleted
  for (const entry of [...ZH_CLICHE, ...EN_CLICHE]) {
    try {
      rest = rest.replace(new RegExp(entry.pattern, 'gi'), '')
    } catch {
      // a pattern the engine rejects is simply not applied
    }
  }
  // Most of what vanished has to be catalogued filler, not content words.
  return (total - bare(rest).length) / total >= 0.6
}

/** Formula identity: whitespace-insensitive, delimiters kept. */
function canon(raw) {
  return normalizeSpace(raw)
}

function clip(value, size = 48) {
  const text = normalizeSpace(value)
  return text.length > size ? `${text.slice(0, size)}…` : text
}

function pct(value) {
  return Number.isFinite(value) ? `${Math.round(value * 100)}%` : '-'
}

function finite(value, fallback) {
  const num = Number(value)
  return Number.isFinite(num) && num > 0 && num <= 1 ? num : fallback
}
