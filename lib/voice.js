/**
 * Cross-document author-voice profile and fidelity distance.
 *
 * `humanize.assess` measures rhythm WITHIN one passage (burstiness = the CV of
 * sentence lengths). That catches machine-flat cadence but has no memory of an
 * author: two different writers can both score "human" while sounding nothing
 * alike, and a rewrite can raise the human score while quietly replacing the
 * author's habits with the model's. This module adds the missing axis — a stable
 * fingerprint of HOW a person writes, so a rewrite can be checked against the
 * voice it is supposed to preserve.
 *
 * Three habits are profiled because they survive topic changes and are hard to
 * fake deliberately:
 *   1. sentence-length distribution — a bucketed histogram plus mean/CV;
 *   2. connective preference — not which exact word, but the BALANCE of
 *      contrast / causal / additive / summary bridges the author reaches for;
 *   3. contraction / abbreviation habit — informal contractions (don't / 我们)
 *      and acronym density.
 *
 * Profiling by semantic category rather than literal token is deliberate: the
 * same author says "however" in one paper and "yet" in the next, but keeps the
 * habit of bridging with contrast; a different author leans on causal or
 * summary bridges instead. `voiceDistance` is a 0-100 symmetric distance built
 * so two drafts by one author sit far below two drafts by different authors.
 * Nothing here rewrites anything — profiles are deterministic and JSON-lossless.
 * @module
 */

import { maskProtected, splitSentences, counts } from './text.js'

/** Connective bridges grouped by discourse function (English + Chinese). */
const CONNECTIVE_GROUPS = {
  contrast: ['however', 'although', 'while', 'whereas', 'nevertheless', 'nonetheless', 'still', 'yet', 'instead', 'in contrast', 'by contrast', 'conversely', '然而', '但是', '不过', '虽然', '尽管', '相比之下', '相反', '另一方面', '却'],
  causal: ['therefore', 'thus', 'consequently', 'hence', 'accordingly', 'because', 'since', 'as a result', '因此', '所以', '从而', '进而', '由此可见', '由于', '鉴于', '故'],
  additive: ['moreover', 'furthermore', 'in addition', 'additionally', 'also', 'besides', '此外', '而且', '并且', '同时', '与此同时', '另外', '再者'],
  summary: ['overall', 'in conclusion', 'in summary', 'to summarize', 'altogether', '综上', '综上所述', '总的来说', '总而言之', '总之', '总体而言'],
}
/** Informal / abbreviated habits: English contractions or compact Chinese self-reference. */
const INFORMAL = {
  en: ["don't", "can't", "won't", "it's", "that's", "we've", "we're", "they're", "isn't", "aren't", "didn't", "doesn't", "let's", "there's", "wouldn't", "couldn't"],
  zh: ['我们', '本文', '本研究', '该', '所提', '上述', '本工作'],
}
const LENGTH_BUCKETS = [8, 16, 26, 40]
const CONNECTIVE_KEYS = Object.keys(CONNECTIVE_GROUPS)

/**
 * Extract a voice profile from a passage.
 * @param {string} text - manuscript prose (markup tolerated).
 * @returns {object} deterministic voice fingerprint.
 */
export function voiceProfile(text) {
  const source = String(text ?? '')
  const { text: masked } = maskProtected(source)
  const units = splitSentences(masked).filter(entry => entry.kind === 'sentence')
  const empty = {
    sentences: 0, lang: 'unknown',
    length: { histogram: [0, 0, 0, 0, 0], mean: 0, cv: 0, buckets: LENGTH_BUCKETS },
    connectives: { total: 0, contrast: 0, causal: 0, additive: 0, summary: 0 },
    contractions: { total: 0, informal: 0, acronym: 0 },
  }
  if (units.length === 0) return empty

  const lengths = units.map(entry => Math.max(1, counts(entry.text).words + counts(entry.text).cjk / 2))
  const histogram = [0, 0, 0, 0, 0]
  for (const value of lengths) histogram[bucketOf(value)] += 1
  const mean = lengths.reduce((a, b) => a + b, 0) / lengths.length
  const sd = Math.sqrt(lengths.reduce((t, v) => t + (v - mean) ** 2, 0) / lengths.length)
  const cv = mean === 0 ? 0 : sd / mean

  const lowered = masked.toLowerCase()
  const cjk = (masked.match(/[\u3400-\u9fff]/g) ?? []).length
  const latin = (masked.match(/[A-Za-z]/g) ?? []).length
  const lang = cjk === 0 && latin === 0 ? 'unknown' : cjk === 0 ? 'en' : latin === 0 ? 'zh'
    : latin >= cjk * 1.6 ? 'en' : latin <= cjk * 0.5 ? 'zh' : 'mixed'
  const families = lang === 'zh' ? ['zh'] : lang === 'en' ? ['en'] : ['en', 'zh']

  const perSentence = 1 / units.length
  const connectives = { total: 0, contrast: 0, causal: 0, additive: 0, summary: 0 }
  for (const group of CONNECTIVE_KEYS) {
    let hits = 0
    for (const token of CONNECTIVE_GROUPS[group]) hits += countOccurrences(lowered, token.toLowerCase())
    connectives[group] = round(hits * perSentence)
    connectives.total += hits * perSentence
  }
  connectives.total = round(connectives.total)

  let informalHits = 0
  for (const family of families) {
    for (const token of INFORMAL[family]) informalHits += countOccurrences(lowered, token.toLowerCase())
  }
  const acronyms = (masked.match(/\b[A-Z][A-Z0-9]{1,7}\b/g) ?? []).length
  const contractions = {
    total: round((informalHits + acronyms) * perSentence),
    informal: round(informalHits * perSentence),
    acronym: round(acronyms * perSentence),
  }

  return {
    sentences: units.length,
    lang,
    length: {
      histogram: histogram.map(v => round(v * perSentence)),
      mean: round(mean), cv: round(cv), buckets: LENGTH_BUCKETS,
    },
    connectives,
    contractions,
  }
}

/**
 * Symmetric voice distance between two profiles (or two raw texts), 0 = identical
 * habits, 100 = nothing in common. Sentence-length distribution carries half the
 * weight, connective balance a third, and contraction habit the remainder.
 * @param {object|string} a - profile or text.
 * @param {object|string} b - profile or text.
 * @returns {number} rounded 0-100 distance.
 */
export function voiceDistance(a, b) {
  const pa = typeof a === 'string' ? voiceProfile(a) : a
  const pb = typeof b === 'string' ? voiceProfile(b) : b
  if (pa === null || pb === null || pa === undefined || pb === undefined) return 100
  if (pa.sentences === 0 || pb.sentences === 0) return 100
  const lengthDist = l1(pa.length?.histogram, pb.length?.histogram)
  const cvGap = Math.min(1, Math.abs((pa.length?.cv ?? 0) - (pb.length?.cv ?? 0)) / 1.2)
  const lengthTerm = 0.72 * lengthDist + 0.28 * cvGap
  // Compare connective categories by their share of all bridges so an author who
  // bridges often but switches words still reads as the same voice.
  const connA = shares(pa.connectives, CONNECTIVE_KEYS)
  const connB = shares(pb.connectives, CONNECTIVE_KEYS)
  const connMix = l1(connA, connB)
  const connRate = Math.min(1, Math.abs((pa.connectives?.total ?? 0) - (pb.connectives?.total ?? 0)) / 1.5)
  const connTerm = 0.55 * connMix + 0.45 * connRate
  const contrTerm = Math.min(1, Math.abs((pa.contractions?.total ?? 0) - (pb.contractions?.total ?? 0)) / 1)
  return round(100 * (0.5 * lengthTerm + 0.32 * connTerm + 0.18 * contrTerm))
}

/**
 * Fidelity report for a rewrite: does it stay in the author's voice?
 * @param {string} original - author's text (the voice reference).
 * @param {string} rewritten - candidate rewrite.
 * @param {{ threshold?: number, reference?: object }} [options] - pass threshold (default 26).
 * @returns {object} `{ distance, threshold, preserved, original, rewritten, note }`.
 */
export function voiceFidelity(original, rewritten, options = {}) {
  const ref = options.reference ?? voiceProfile(original)
  const candidate = voiceProfile(rewritten)
  const threshold = Number.isFinite(options.threshold) ? options.threshold : 26
  const distance = voiceDistance(ref, candidate)
  const preserved = distance <= threshold
  return {
    distance,
    threshold,
    preserved,
    original: ref,
    rewritten: candidate,
    note: preserved
      ? `改写与作者原稿的声音距离 ${distance}/${threshold}：句长分布、连接词与缩写习惯基本一致。`
      : `改写声音距离 ${distance} 超过阈值 ${threshold}：句长节奏或连接词/缩写习惯偏离原作者，建议回落或人工确认。`,
  }
}

/* ------------------------------------------------------------------ internals */

function bucketOf(value) {
  for (let i = 0; i < LENGTH_BUCKETS.length; i += 1) if (value <= LENGTH_BUCKETS[i]) return i
  return LENGTH_BUCKETS.length
}

/** L1 distance of two numeric vectors, halved into [0,1]. */
function l1(a = [], b = []) {
  const n = Math.max(a.length, b.length)
  let sum = 0
  for (let i = 0; i < n; i += 1) sum += Math.abs((a[i] ?? 0) - (b[i] ?? 0))
  return round(Math.min(1, sum / 2))
}

/** Normalise a connective bag into per-category SHARES of its total. */
function shares(bag = {}, keys = []) {
  const values = keys.map(key => bag[key] ?? 0)
  const total = values.reduce((a, b) => a + b, 0)
  if (total === 0) return keys.map(() => 0)
  return values.map(v => round(v / total))
}

function countOccurrences(haystack, needle) {
  if (needle === '') return 0
  let count = 0
  let from = 0
  while (true) {
    const at = haystack.indexOf(needle, from)
    if (at < 0) break
    count += 1
    from = at + needle.length
  }
  return count
}

function round(value) { return Math.round(Number(value) * 1000) / 1000 }
