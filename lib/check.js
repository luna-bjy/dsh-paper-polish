/**
 * Revision guard: align an original manuscript span with the polished rewrite
 * and prove that facts survived. Numbers, citations, named entities, claim
 * strength, and length are compared as multisets, so a silent rewrite is caught
 * instead of trusted.
 * @module
 */

import { maskProtected, splitSentences, tokenBag, bagOverlap, bagSize, counts, extractNumbers, extractCitations, extractEntities, excerpt } from './text.js'
import { scan, detectVariants } from './scan.js'
import { SEVERITY_WEIGHT } from './rules.js'
import { CLAIM_WORDS } from './facts.js'

/**
 * Compare a rewrite against its source.
 * @param {string} before - the original text.
 * @param {string} after - the polished text.
 * @param {{ maxRows?: number, minSimilarity?: number, jump?: number, maxChangeRatio?: number, minRetention?: number }} [options] - alignment and threshold knobs.
 * @returns {{ verdict: string, metrics: object, violations: object[], advisories: object[], table: object[], omitted: number, note: string }} the guard report.
 */
export function check(before, after, options = {}) {
  const maxRows = positive(options.maxRows, 24)
  const minSim = between(options.minSimilarity, 0.05, 0.9, 0.3)
  const jump = positive(options.jump, 6)
  const maxChangeRatio = between(options.maxChangeRatio, 0.1, 0.99, 0.65)
  const minRetention = between(options.minRetention, 0.05, 1, 0.35)

  const left = prepare(before)
  const right = prepare(after)
  const pairs = align(left.sentences, right.sentences, minSim, jump)

  // Retention is measured over the whole token multiset, not over sentence
  // pairs: merging two source sentences into one is legitimate editing and must
  // not be scored as lost content. The pairing table still shows per-sentence
  // alignment for review.
  const leftTotal = bagSize(left.bag)
  const rightTotal = bagSize(right.bag)
  const keptTokens = bagOverlap(left.bag, right.bag)
  const retention = leftTotal === 0 ? 1 : keptTokens / Math.max(leftTotal, rightTotal)
  const changeRatio = 1 - keptTokens / Math.max(1, leftTotal)

  const violations = []
  const advisories = []

  const numbers = compareMultisets(left.numbers, right.numbers)
  if (numbers.missing.length > 0) {
    violations.push({ kind: 'number_lost', detail: `原文数值在改稿中消失：${numbers.missing.slice(0, 12).join(', ')}`, fix: '恢复该数值，或说明其确属删除' })
  }
  if (numbers.added.length > 0) {
    violations.push({ kind: 'number_added', detail: `改稿出现原文没有的数值：${numbers.added.slice(0, 12).join(', ')}`, fix: '润色不得新增数据；核对后删除或标注来源' })
  }

  const citations = compareMultisets(left.citations.brackets.concat(left.citations.authorYear), right.citations.brackets.concat(right.citations.authorYear))
  if (citations.missing.length > 0 || citations.added.length > 0) {
    violations.push({
      kind: 'citation_changed',
      detail: `引用标记变动 缺:${citations.missing.slice(0, 8).join(' ') || '无'} 多:${citations.added.slice(0, 8).join(' ') || '无'}`,
      fix: '还原引用标记与顺序',
    })
  }

  const entities = compareSets(left.entities, right.entities)
  if (entities.missing.length > 0) {
    violations.push({ kind: 'entity_lost', detail: `专名/缩写丢失：${entities.missing.slice(0, 12).join(', ')}`, fix: '按原拼写恢复（大小写、连字符不得改）' })
  }
  if (entities.added.length > 0) {
    advisories.push({ kind: 'entity_added', detail: `改稿新增专名：${entities.added.slice(0, 12).join(', ')}`, fix: '确认不是凭空引入的概念' })
  }

  const claims = compareCounts(claimHits(left.raw), claimHits(right.raw))
  if (claims.after > claims.before) {
    violations.push({ kind: 'claim_inflated', detail: `断言强度上升（${claims.before} → ${claims.after} 处：prove/demonstrate/首次/完全…）`, fix: '降低到原文强度，改用 show/suggest/表明' })
  } else if (claims.after < claims.before) {
    advisories.push({ kind: 'claim_weakened', detail: `断言强度下降（${claims.before} → ${claims.after} 处）`, fix: '确认没有把已有结论改弱' })
  }

  const beforeLen = cleanLength(before)
  const afterLen = cleanLength(after)
  const lengthRatio = beforeLen === 0 ? 1 : afterLen / beforeLen
  if (lengthRatio > 1.4) advisories.push({ kind: 'length_grew', detail: `长度 ${pct(lengthRatio)} 倍，可能灌水`, fix: '删除新增解释，保持信息量一致' })
  if (lengthRatio < 0.7) advisories.push({ kind: 'length_shrank', detail: `长度缩到 ${pct(lengthRatio)}，可能删减内容`, fix: '核对是否有信息被整句删掉' })

  if (changeRatio > maxChangeRatio) {
    violations.push({ kind: 'over_rewritten', detail: `改动比例 ${pct(changeRatio)} 超过上限 ${pct(maxChangeRatio)}`, fix: '缩小批次：一次只改一句到三句，保留其余原样' })
  }
  if (retention < minRetention) {
    violations.push({ kind: 'low_retention', detail: `原句保留率仅 ${pct(retention)}（阈值 ${pct(minRetention)}）`, fix: '逐句改写而非整段重写，避免丢失论证链' })
  }

  const sentenceDelta = right.sentences.length - left.sentences.length
  if (Math.abs(sentenceDelta) >= 3) {
    advisories.push({ kind: 'sentence_count', detail: `句子数 ${left.sentences.length} → ${right.sentences.length}`, fix: '拆分/合并是允许的，但要确认每句仍有完整主语与限定' })
  }

  const beforeDiag = scan(before, {})
  const afterDiag = scan(after, {})
  const styleDelta = afterDiag.score - beforeDiag.score
  if (styleDelta < -4) {
    advisories.push({ kind: 'style_regressed', detail: `启发式分从 ${beforeDiag.score} 降到 ${afterDiag.score}`, fix: '改稿引入了新的套话/长句，复查 high 项' })
  }
  const newCliches = diffCounters(beforeDiag.counters, afterDiag.counters)
  if (newCliches.length > 0) {
    advisories.push({ kind: 'style_added', detail: `新增命中：${newCliches.slice(0, 6).map(x => `${x.rule}+${x.delta}`).join(', ')}`, fix: '把这些位置改回平实表述' })
  }
  const newLong = afterDiag.stats.maxUnits > Math.max(beforeDiag.stats.maxUnits, 0)
  if (newLong) advisories.push({ kind: 'longer_sentence', detail: `最长句 ${beforeDiag.stats.maxUnits} → ${afterDiag.stats.maxUnits} 单位`, fix: '拆开最长句' })

  const leftDrift = detectVariants(left.masked)
  const rightDrift = detectVariants(right.masked)
  if (rightDrift.length > leftDrift.length) {
    advisories.push({ kind: 'term_drift', detail: `术语写法分歧增多（${leftDrift.length} → ${rightDrift.length} 组）`, fix: '统一术语，勿同义替换' })
  }
  if (afterDiag.lang !== beforeDiag.lang && beforeDiag.lang !== 'mixed' && afterDiag.lang !== 'mixed') {
    advisories.push({ kind: 'lang_shift', detail: `语言占比判定 ${beforeDiag.lang} → ${afterDiag.lang}`, fix: '确认没有中英夹杂替换术语' })
  }

  const table = buildTable(pairs, left.sentences, right.sentences, maxRows)
  const omittedRows = Math.max(0, left.sentences.length + right.sentences.length - maxRows * 2)
  const verdict = violations.length > 0 ? 'fail' : advisories.length > 0 ? 'warn' : 'pass'

  return {
    verdict,
    metrics: {
      retention: round(retention, 3),
      minRetention,
      changeRatio: round(changeRatio, 3),
      lengthRatio: round(lengthRatio, 3),
      sentencesBefore: left.sentences.length,
      sentencesAfter: right.sentences.length,
      scoreBefore: beforeDiag.score,
      scoreAfter: afterDiag.score,
      matchedPairs: pairs.length,
    },
    violations,
    advisories,
    table,
    omitted: omittedRows,
    note: verdict === 'fail'
      ? '未通过：先修 violations，再谈风格。'
      : verdict === 'warn'
        ? '事实守恒通过，风格有可改进项。'
        : '通过：改动保持数值、引用、专名与主张强度不变。',
  }
}

/** Mask, split, and precompute bags/extracts for one side. */
function prepare(raw) {
  const { text, spans } = maskProtected(raw)
  const sentences = splitSentences(text).filter(entry => entry.kind === 'sentence')
    .map(entry => ({ ...entry, bag: tokenBag(entry.text), stat: counts(entry.text) }))
  const tail = spans.map(span => span.raw).join(' ')
  const numbers = extractNumbers(text).concat(extractNumbers(tail))
  const citations = extractCitations(text)
  return { raw: String(raw ?? ''), masked: text, sentences, bag: tokenBag(text), numbers, citations, entities: extractEntities(text) }
}

/** Order-preserving greedy pairing on token overlap. */
function align(left, right, minSim, jump) {
  const candidates = []
  for (let i = 0; i < left.length; i++) {
    for (let j = Math.max(0, i - jump); j < Math.min(right.length, i + jump + 1); j++) {
      const overlap = bagOverlap(left[i].bag, right[j].bag)
      const size = Math.max(1, Math.min(bagSize(left[i].bag), bagSize(right[j].bag)))
      const sim = overlap / size
      if (sim >= minSim) candidates.push({ i, j, sim, a: left[i], b: right[j] })
    }
  }
  candidates.sort((x, y) => y.sim - x.sim || Math.abs(x.i - x.j) - Math.abs(y.i - y.j))
  const usedLeft = new Set()
  const usedRight = new Set()
  const pairs = []
  for (const candidate of candidates) {
    if (usedLeft.has(candidate.i) || usedRight.has(candidate.j)) continue
    usedLeft.add(candidate.i)
    usedRight.add(candidate.j)
    pairs.push(candidate)
  }
  return pairs.sort((x, y) => x.i - y.i)
}

/** Per-row rewrite classification. */
function buildTable(pairs, left, right, maxRows) {
  const rows = pairs.map(pair => ({
    before: pair.a.index,
    after: pair.b.index,
    similarity: round(pair.sim, 2),
    change: pair.sim >= 0.92 ? 'unchanged' : pair.sim >= 0.68 ? 'light' : pair.sim >= 0.42 ? 'rewritten' : 'heavy',
    excerpt: excerpt(pair.b.text, 70),
  }))
  const matchedLeft = new Set(pairs.map(pair => pair.a.index))
  const matchedRight = new Set(pairs.map(pair => pair.b.index))
  for (const entry of left) if (!matchedLeft.has(entry.index)) rows.push({ before: entry.index, after: null, similarity: 0, change: 'removed_or_merged', excerpt: excerpt(entry.text, 70) })
  for (const entry of right) if (!matchedRight.has(entry.index)) rows.push({ before: null, after: entry.index, similarity: 0, change: 'added_or_split', excerpt: excerpt(entry.text, 70) })
  rows.sort((a, b) => (a.before ?? a.after ?? 0) - (b.before ?? b.after ?? 0))
  return rows.slice(0, maxRows)
}

/** Multiset difference preserving order of first appearance. */
function compareMultisets(a, b) {
  const pool = new Map()
  for (const item of b) pool.set(item, (pool.get(item) ?? 0) + 1)
  const missing = []
  for (const item of a) {
    const count = pool.get(item) ?? 0
    if (count === 0) missing.push(item)
    else pool.set(item, count - 1)
  }
  const seen = new Map()
  for (const item of a) seen.set(item, (seen.get(item) ?? 0) + 1)
  const added = []
  for (const [item, count] of pool) if (count > (seen.get(item) ?? 0) && !added.includes(item)) added.push(item)
  return { missing: dedupe(missing), added }
}

/** Set difference for unordered collections. */
function compareSets(a, b) {
  const setA = new Set(a)
  const setB = new Set(b)
  return { missing: dedupe([...setA].filter(x => !setB.has(x))), added: dedupe([...setB].filter(x => !setA.has(x))) }
}

/** Count claim-strength markers. */
function claimHits(text) {
  return (String(text).match(CLAIM_WORDS) ?? []).length
}

/** Count occurrences of a marker pattern on both sides. */
function compareCounts(before, after) {
  return { before, after }
}

/** Counter growth between two scans. */
function diffCounters(a, b) {
  const out = []
  for (const [rule, count] of Object.entries(b)) {
    const delta = count - (a[rule] ?? 0)
    if (delta > 0) out.push({ rule, delta })
  }
  return out.sort((x, y) => y.delta * (SEVERITY_WEIGHT[x.rule === 'cliche_zh' || x.rule === 'cliche_en' ? 'medium' : 'low'] ?? 1) - y.delta).slice(0, 8)
}

/** Deduplicate while keeping order. */
function dedupe(list) {
  return [...new Set(list)]
}

/** Length ignoring whitespace. */
function cleanLength(text) {
  return String(text ?? '').replace(/\s+/g, '').length
}

/** Percentage text. */
function pct(value) {
  return `${Math.round(value * 100)}%`
}

function positive(value, fallback) {
  return Number.isFinite(value) && Number(value) > 0 ? Math.floor(Number(value)) : fallback
}

function between(value, low, high, fallback) {
  const num = Number(value)
  return Number.isFinite(num) && num >= low && num <= high ? num : fallback
}

function round(value, digits) {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}
