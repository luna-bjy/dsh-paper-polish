/**
 * Deterministic text layer for the paper-polish plugin: protection masking,
 * sentence splitting, tokenizing, and the extractors (numbers, citations,
 * entities, abbreviations) that the scan and check tools share.
 *
 * No external imports on purpose: the plugin must activate with zero package
 * resolution risk inside a profile bundle.
 * @module
 */

/** CJK full-width punctuation that terminates or separates clauses. */
const CJK_PUNCT_END = /[。！？；…]+[」』””)\]]*/
/** A Latin letter/number run that behaves like a word. */
const WORD = /[A-Za-z\u00C0-\u024F\u0400-\u04FF][A-Za-z0-9\u00C0-\u024F\u0400-\u04FF'’\-]*/g
/** Everything a token-based similarity may key on. */
const TOKENISH = /[A-Za-z0-9\u00C0-\u024F\u0400-\u04FF_'’\-]+|[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/g
/** Characters that can end a sentence in `pushParagraph`; everything else is prose. */
const BOUNDARY_CANDIDATE = /[。！？；…!?.]/g
/** Characters `splitProseSentences` has to stop at: newlines, CJK stops, ASCII stops. */
const PROSE_CANDIDATE = /[。！？；!?\n.…]/g
/** Sticky: does a newline at `lastIndex` begin a blank-line separator? */
const BLANK_LINE_AFTER_NL = /\n[ \t]*\n/y

/** Abbreviations whose trailing period does not end a sentence. */
const ABBREVIATIONS = new Set([
  'e.g.', 'i.e.', 'cf.', 'viz.', 'vs.', 'et al.', 'etc.', 'approx.', 'est.', 'no.', 'nos.',
  'fig.', 'figs.', 'tab.', 'eq.', 'ref.', 'sec.', 'ch.', 'vol.', 'pt.', 'pp.',
  'mr.', 'mrs.', 'ms.', 'dr.', 'prof.', 'inc.', 'ltd.', 'co.', 'dept.', 'univ.', 'st.',
  'a.m.', 'p.m.', 'jr.', 'sr.', 'ph.d.', 'm.d.', 'resp.', 'trans.', 'ed.', 'eds.',
  'u.s.', 'u.k.', 'u.n.', 'e.u.',
])

/**
 * Replace math, code, and URL spans with placeholders so sentence splitting and
 * numeric extraction never confuse a formula with prose.
 * @param {string} text - raw research text.
 * @returns {{ text: string, spans: Array<{ tag: string, raw: string, kind: string }> }} masked text plus the removed spans.
 */
export function maskProtected(text) {
  const spans = []
  const patterns = [
    [/```[\s\S]{0,20000}?```/g, 'code'],
    [/\$\$[\s\S]{0,8000}?\$\$/g, 'math'],
    [/\\\[[\s\S]{0,8000}?\\\]/g, 'math'],
    [/\\\([\s\S]{0,2000}?\\\)/g, 'math'],
    [/\$[^$\n]{1,600}\$/g, 'math'],
    [/`[^`\n]{1,400}`/g, 'code'],
    [/(?:https?|ftp):\/\/[^\s<>"'）】]+/g, 'url'],
  ]
  let masked = String(text ?? '')
  for (const [pattern, kind] of patterns) {
    masked = masked.replace(pattern, (raw) => {
      const tag = `\u27E8M${spans.length}\u27E9`
      spans.push({ tag, raw, kind })
      return tag
    })
  }
  return { text: masked, spans }
}

/**
 * Restore placeholders to their original spans.
 * @param {string} masked - text carrying {@link maskProtected} tags.
 * @param {Array<{ tag: string, raw: string }>} spans - the spans to put back.
 * @returns {string} the original text.
 */
export function unmask(masked, spans) {
  let out = String(masked ?? '')
  for (const span of spans) out = out.split(span.tag).join(span.raw)
  return out
}

/**
 * Split one paragraph-masked block into sentences with stable offsets.
 * @param {string} text - masked text (placeholders allowed, math already hidden).
 * @returns {Array<{ text: string, start: number, end: number, kind: string }>} ordered sentences.
 */
export function splitSentences(text) {
  const source = String(text ?? '')
  const out = []
  let offset = 0
  for (const para of source.split(/\n[ \t]*\n/)) {
    const leading = source.slice(offset).length - source.slice(offset).trimStart().length
    const trimmed = para.replace(/^\s+/, '')
    if (trimmed.length > 0) pushParagraph(out, trimmed, offset + leading)
    offset += para.length + 2
  }
  return mergeTiny(out)
}

/** Split one paragraph into sentence units, honouring block-level lines. */
function pushParagraph(sink, para, base) {
  const lines = para.split('\n')
  let cursor = 0
  for (const line of lines) {
    const start = base + cursor
    cursor += line.length + 1
    const clean = line.trim()
    if (clean.length === 0) continue
    const kind = lineKind(clean)
    if (kind !== 'sentence') {
      sink.push({ text: clean, start, end: start + line.length, kind })
      continue
    }
    let pieceStart = start + (line.length - line.trimStart().length)
    let segStart = 0
    const body = clean
    // Only a boundary-capable character can end a sentence. Let the regex engine
    // find those few positions (native scan) instead of calling isBoundary for
    // every character of the line; slices replace the old per-character `+=`.
    // Offsets are identical to the previous accumulator implementation.
    BOUNDARY_CANDIDATE.lastIndex = 0
    let hit
    while ((hit = BOUNDARY_CANDIDATE.exec(body)) !== null) {
      const i = hit.index
      if (!isBoundary(body, i, body[i])) continue
      const span = i + 1 - segStart
      const sentence = body.slice(segStart, i + 1).trim()
      if (sentence.length > 0) {
        sink.push({ text: sentence, start: pieceStart, end: pieceStart + span, kind: 'sentence' })
        pieceStart += span
      }
      segStart = i + 1
    }
    const tail = body.slice(segStart).trim()
    if (tail.length > 0) sink.push({ text: tail, start: pieceStart, end: pieceStart + (body.length - segStart), kind: 'sentence' })
  }
}

/** Classify a line that carries no inline prose to split. */
function lineKind(line) {
  if (/^#{1,6}\s/.test(line) || (/^\d+(?:\.\d+)*\s+\S/.test(line) && line.length <= 90)) return 'heading'
  if (/^\|.*\|$/.test(line) || /^\|?[\s:|-]{3,}\|?$/.test(line)) return 'table'
  if (/^```/.test(line)) return 'code'
  if (/^(?:[-*+•·–]\s|\(?[\d]{1,3}[).]\s|\(?[a-z][).]\s)/i.test(line) && line.length <= 240) return 'list'
  return 'sentence'
}

/** Whether position `i` ends a sentence. */
function isBoundary(body, i, ch) {
  if (ch === '。' || ch === '！' || ch === '？' || ch === '；') return true
  if (ch === '…') return body[i + 1] === '…'
  if (ch !== '.' && ch !== '!' && ch !== '?') return false
  const next = body[i + 1]
  if (next === undefined) return true
  if (/[\dA-Za-z]/.test(next)) return false
  if (ch === '.') {
    const lookback = body.slice(Math.max(0, i - 16), i + 1).toLowerCase()
    if (endsWithAbbreviation(lookback)) return false
    if (/^(?:[a-z]\.){2,}$/.test(lookback.split(/\s/).pop())) return false
    if (/(?:^|\s)[A-Za-z]\.$/.test(lookback)) return false
    if (/^\s*[\d)\]]/.test(body.slice(i + 1))) return false
  }
  return true
}

/**
 * Whether a lookback ending at a period is a known abbreviation as a WHOLE
 * token. A plain suffix test would read "seeds." as "eds." or "trained." as
 * "ed.", silently gluing two sentences together.
 */
function endsWithAbbreviation(lookback) {
  for (const abbreviation of ABBREVIATIONS) {
    if (!lookback.endsWith(abbreviation)) continue
    const before = lookback[lookback.length - abbreviation.length - 1] ?? ''
    if (before === '' || !/[a-z0-9]/i.test(before)) return true
  }
  return false
}

/**
 * Split prose into sentences without breaking on decimal points or abbreviations.
 * Unlike `splitSentences` (line- and block-aware for manuscript structure), this
 * keeps a sentence wrapped across a soft line break intact; only a blank line, a
 * CJK full stop, or a real ASCII sentence terminator ends a unit. "91.4%" stays
 * one sentence instead of becoming "91." + "4%".
 * @param {string} text - prose (maths/code already masked by the caller).
 * @returns {Array<{ text: string, start: number, end: number }>} ordered sentences with offsets.
 */
export function splitProseSentences(text) {
  const source = String(text ?? '')
  const out = []
  let start = 0
  const emit = (end) => {
    const raw = source.slice(start, end)
    const lead = raw.length - raw.trimStart().length
    const body = raw.trim()
    if (body.length > 0) out.push({ text: body, start: start + lead, end: start + lead + body.length })
    start = end
  }
  // Only the characters in PROSE_CANDIDATE can end a unit; let the regex engine
  // find them instead of visiting every character in JS. `lastIndex` is moved
  // past a whole ASCII punctuation run once it has been classified.
  PROSE_CANDIDATE.lastIndex = 0
  let hit
  while ((hit = PROSE_CANDIDATE.exec(source)) !== null) {
    let i = hit.index
    const ch = source[i]
    if (ch === '\n') {
      // A blank line ends a paragraph (and a unit); a soft wrap does not.
      BLANK_LINE_AFTER_NL.lastIndex = i
      if (BLANK_LINE_AFTER_NL.test(source)) { emit(i); i += 1; continue }
      i += 1
      continue
    }
    if (ch === '。' || ch === '！' || ch === '？' || ch === '；') { emit(i + 1); i += 1; continue }
    if (ch === '!' || ch === '?' || ch === '.') {
      let j = i
      while (j < source.length && (source[j] === '!' || source[j] === '?' || source[j] === '.')) j += 1
      const next = source[j]
      let boundary = next === undefined || /[\s"'”’)\]]/.test(next)
      if (boundary && ch === '.') {
        const prev = source[i - 1] ?? ''
        const lookback = source.slice(Math.max(0, i - 16), i + 1).toLowerCase()
        const token = lookback.split(/\s/).pop()
        if (/\d/.test(prev) && /\d/.test(next ?? '')) boundary = false
        else if (endsWithAbbreviation(lookback)) boundary = false
        else if (/^(?:[a-z]\.){2,}$/.test(token)) boundary = false
        else if (/(?:^|\s)[a-z]\.$/.test(lookback)) boundary = false
        else if (/^\s*[\d)\]]/.test(source.slice(i + 1))) boundary = false
      }
      if (boundary) { emit(j); i = j; PROSE_CANDIDATE.lastIndex = j; continue }
      i = j
      PROSE_CANDIDATE.lastIndex = j
      continue
    }
  }
  if (start < source.length) emit(source.length)
  return out
}

/**
 * Count code units that are not ECMAScript whitespace, stopping at `cap`.
 * Equivalent to `text.replace(/\s/g, '').length` capped at `cap`, without the
 * regex match and the allocated replacement string (`mergeTiny` calls this for
 * every sentence candidate). The code-unit set is exactly the one `\s` matches.
 * @param {string} text - candidate text.
 * @param {number} cap - stop as soon as this many non-space code units are seen.
 * @returns {number} non-whitespace length (capped).
 */
function nonWhitespaceLength(text, cap) {
  let n = 0
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    const space = (c >= 0x09 && c <= 0x0D) || c === 0x20 || c === 0xA0 || c === 0x1680
      || (c >= 0x2000 && c <= 0x200A) || c === 0x2028 || c === 0x2029 || c === 0x202F
      || c === 0x205F || c === 0x3000 || c === 0xFEFF
    if (space) continue
    n += 1
    if (n >= cap) return n
  }
  return n
}

/** Fold fragments shorter than three characters into the previous sentence. */
function mergeTiny(list) {
  const out = []
  for (const item of list) {
    const prev = out.at(-1)
    if (prev !== undefined && item.kind === 'sentence' && prev.kind === 'sentence' && nonWhitespaceLength(item.text, 3) < 3) {
      prev.text += item.text
      prev.end = item.end
      continue
    }
    // Assign the 1-based index as items enter the output instead of copying every
    // object a second time in a trailing `.map`.
    out.push({ ...item, index: out.length + 1 })
  }
  return out
}

/**
 * Count CJK ideographs by UTF-16 code unit range. Equivalent to spreading the
 * string and testing each code point with a regex, but without allocating an
 * array for the whole text on every call (this runs per sentence in several
 * probes). CJK ideographs live on the BMP, so code units and code points agree.
 * @param {string} text - already-stringified input.
 * @returns {number} number of CJK ideographs.
 */
function cjkCount(text) {
  let cjk = 0
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if ((c >= 0x3400 && c <= 0x4DBF) || (c >= 0x4E00 && c <= 0x9FFF) || (c >= 0xF900 && c <= 0xFAFF)) cjk += 1
  }
  return cjk
}

/**
 * Word and CJK-character counts for one span.
 * @param {string} text - sentence or paragraph (masked form acceptable).
 * @returns {{ words: number, cjk: number, units: number }} `units` = words + cjk.
 */
export function counts(text) {
  const source = String(text ?? '')
  const words = (source.match(WORD) ?? []).length
  const cjk = cjkCount(source)
  return { words, cjk, units: words + cjk }
}

/**
 * Lowercased comparison tokens: Latin words plus single CJK characters.
 * @param {string} text - any span.
 * @returns {string[]} tokens in order.
 */
export function tokens(text) {
  return (String(text ?? '').toLowerCase().match(TOKENISH) ?? []).filter(t => t.length > 0)
}

/** Multiset of tokens, for order-insensitive overlap. */
export function tokenBag(text) {
  const bag = new Map()
  for (const token of tokens(text)) bag.set(token, (bag.get(token) ?? 0) + 1)
  return bag
}

/**
 * Size of the multiset intersection of two token bags.
 * @param {Map<string, number>} a - first bag.
 * @param {Map<string, number>} b - second bag.
 * @returns {number} shared token count.
 */
export function bagOverlap(a, b) {
  let shared = 0
  for (const [token, count] of a) shared += Math.min(count, b.get(token) ?? 0)
  return shared
}

/** Sum of bag multiplicities. */
export function bagSize(bag) {
  let total = 0
  for (const count of bag.values()) total += count
  return total
}

const NUMBER = /(?<![A-Za-z])-?\d+(?:[.,]\d+)*(?:\s?(?:%|percent|‰))?(?:[eE][-+]?\d+)?(?:\s?(?:kg|mg|μm|µm|nm|mm|cm|km|mL|ml|L|ms|μs|ns|s|K|°C|kDa|Da|GHz|MHz|Hz|kW|mW|W|V|mV|A|mA|mol|mM|μM|nM|min|h)(?![A-Za-z]))?/g

/**
 * Every numeric token in a span, normalised so `1,000` equals `1000`.
 * @param {string} text - prose or formula span.
 * @returns {string[]} normalised numbers in order of appearance.
 */
export function extractNumbers(text) {
  const found = String(text ?? '').match(NUMBER) ?? []
  return found.map(raw => raw.trim().toLowerCase()
    .replace(/,/g, '')
    .replace(/\s+/g, ' ')
    .replace(/percent$/, '%')
    .replace(/\.$/, ''))
}

/**
 * Citation markers: bracketed numbers, author-year parenthesals, and note refs.
 * @param {string} text - prose span.
 * @returns {{ brackets: string[], authorYear: string[] }} two normalised marker lists.
 */
export function extractCitations(text) {
  const body = String(text ?? '')
  const brackets = (body.match(/\[\d+(?:\s*[-,–]\s*\d+)*\]/g) ?? []).map(s => s.replace(/\s+/g, ''))
  const authorYear = (body.match(/\((?:[A-Z][A-Za-z'’\-]+)(?:[, ]+(?:and|et al\.?))?[^()]{0,40}?\b(19|20)\d{2}[a-z]?\)/g) ?? [])
    .map(s => s.replace(/\s+/g, ' ').toLowerCase())
  return { brackets, authorYear }
}

/**
 * Named entities worth preserving verbatim: acronyms, camel identifiers, and
 * capitalised multi-word phrases of at least two tokens.
 * @param {string} text - prose span.
 * @returns {string[]} de-duplicated entity strings.
 */
export function extractEntities(text) {
  const body = String(text ?? '')
  const out = new Set()
  for (const match of body.matchAll(/\b[A-Z]{2,}[A-Za-z0-9]*\b/g)) out.add(match[0])
  for (const match of body.matchAll(/\b[A-Za-z][a-z0-9]+(?:[A-Z][a-z0-9]+)+\b/g)) out.add(match[0])
  for (const match of body.matchAll(/\b[A-Z][a-z]+(?:\s+(?:of|and|the|for)\s+)?(?:[A-Z][a-z]+)+\b/g)) {
    const phrase = match[0].replace(/\s+/g, ' ').trim()
    if (phrase.split(' ').length >= 2) out.add(phrase)
    if (phrase.split(' ').length > 2) out.add(phrase.split(' ').slice(-2).join(' '))
  }
  for (const match of body.matchAll(/\b[A-Za-z][A-Za-z0-9]*(?:[-_][A-Za-z0-9]+)+\b/g)) out.add(match[0])
  return [...out]
}

/**
 * Estimate English syllables (Flesch helper) for one word.
 * @param {string} word - a Latin token.
 * @returns {number} at least one syllable.
 */
export function syllables(word) {
  const lower = word.toLowerCase()
  // Most tokens are plain a–z once lowercased; skip the stripping replace then.
  const clean = /^[a-z]+$/.test(lower) ? lower : lower.replace(/[^a-z]/g, '')
  if (clean.length <= 3) return 1
  const stem = clean.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, '')
  // Count the groups `match(/[aeiouy]{1,2}/g)` would return without allocating
  // the array: a run of k vowels yields ceil(k/2) groups.
  let groups = 0
  let run = 0
  for (let i = 0; i < stem.length; i++) {
    const c = stem.charCodeAt(i)
    const vowel = c === 0x61 || c === 0x65 || c === 0x69 || c === 0x6F || c === 0x75 || c === 0x79 // a e i o u y
    if (!vowel) { run = 0; continue }
    if (run === 0) { groups += 1; run = 1 }
    else if (run === 1) run = 2
    else { groups += 1; run = 1 }
  }
  return Math.max(1, groups || 1)
}

/** ASCII letter count (A–Z, a–z) without allocating a stripped copy of the word. */
function latinLetterCount(word) {
  let n = 0
  for (let i = 0; i < word.length; i++) {
    const c = word.charCodeAt(i)
    if ((c >= 0x41 && c <= 0x5A) || (c >= 0x61 && c <= 0x7A)) n += 1
  }
  return n
}

/**
 * Flesch Reading Ease for the Latin portion of a span (higher = easier).
 * @param {Array<{ text: string }>} sentences - sentence units.
 * @returns {number | null} the score, or null when fewer than 25 Latin words.
 */
export function flesch(sentences) {
  let words = 0
  let syllableTotal = 0
  for (const sentence of sentences) {
    const tokens = (sentence.text ?? '').match(WORD)
    if (tokens === null) continue
    for (let i = 0; i < tokens.length; i++) {
      words += 1
      syllableTotal += syllables(tokens[i])
    }
  }
  if (words < 25 || sentences.length === 0) return null
  const perSentence = words / sentences.filter(s => s.kind === 'sentence').length || words
  return Math.max(0, Math.min(120, Math.round((206.835 - 1.015 * perSentence - 84.6 * (syllableTotal / words)) * 10) / 10))
}

/**
 * US grade-level readability battery for the Latin part of a passage, using the
 * standard formulas (Flesch–Kincaid 1975, Gunning Fog 1952, SMOG 1969, ARI 1967).
 * These need syllables, so they are meaningless on CJK-only text (returns null).
 * @param {Array<{ text: string, kind?: string }>} sentences - sentence units.
 * @returns {object | null} `{ readingEase, fkGrade, gunningFog, smog, ari, words, sentences, syllables, complexWords, avgSentenceLength, grade, verdict }`.
 */
export function readability(sentences) {
  let words = 0
  let syllableTotal = 0
  let complexWords = 0      // ≥3 syllables (Fog/SMOG polysyllables)
  let chars = 0
  let sentenceCount = 0
  for (const sentence of sentences) {
    if (sentence.kind && sentence.kind !== 'sentence') continue
    const body = String(sentence.text ?? '')
    let localWords = 0
    // `match` yields the same tokens as `matchAll` here (no offsets needed) with
    // plain strings instead of match objects.
    const tokens = body.match(WORD)
    if (tokens !== null) {
      for (let ti = 0; ti < tokens.length; ti++) {
        const w = tokens[ti]
        const sy = syllables(w)
        words += 1
        localWords += 1
        syllableTotal += sy
        chars += latinLetterCount(w)
        if (sy >= 3) complexWords += 1
      }
    }
    if (localWords > 0) sentenceCount += 1
  }
  if (words < 25 || sentenceCount === 0) return null
  const asl = words / sentenceCount
  const perSyll = syllableTotal / words
  const readingEase = Math.max(0, Math.min(121, 206.835 - 1.015 * asl - 84.6 * perSyll))
  const fkGrade = 0.39 * asl + 11.8 * perSyll - 15.59
  const gunningFog = 0.4 * (asl + 100 * (complexWords / words))
  const smog = 1.0430 * Math.sqrt(complexWords * (30 / sentenceCount)) + 3.1291
  const ari = 4.71 * (chars / words) + 0.5 * asl - 21.43
  const grade = (fkGrade + gunningFog + smog) / 3
  const verdict = grade <= 12 ? 'plain' : grade <= 16 ? 'academic' : grade <= 20 ? 'dense' : 'impenetrable'
  const r = (v) => Math.round(v * 10) / 10
  return {
    readingEase: r(readingEase), fkGrade: r(fkGrade), gunningFog: r(gunningFog), smog: r(smog), ari: r(ari),
    words, sentences: sentenceCount, syllables: syllableTotal, complexWords,
    avgSentenceLength: r(asl), grade: r(grade), verdict,
  }
}

/** Subordinating conjunctions and relative pronouns that open a dependent clause. */
const SUBORDINATORS = /\b(?:that|which|who|whom|whose|where|when|why|because|although|though|while|whereas|since|if|whether|unless|until|after|before|as|provided)\b/gi
/** Determiners that start a noun phrase. */
const DETERMINERS = /\b(?:a|an|the|this|these|those|each|every|our|their|its|one|no|several|many|such)\b/gi
/** High-syllable abstraction markers that inflate reading grade. */
const ABSTRACT_NOUN = /\b\w{9,}\b/g

/**
 * Syntactic complexity behind a readability grade: clause nesting depth and
 * average noun-phrase length, plus the concrete drivers that explain why the
 * grade is high. Works on the Latin prose of the sentence units.
 * @param {Array<{ text: string, kind?: string }>} sentences - sentence units.
 * @returns {{ maxNesting:number, avgNesting:number, avgNounPhraseWords:number, clausesPerSentence:number, deepSentences:Array<object>, drivers:Array<string> }}
 */
export function syntaxComplexity(sentences) {
  const list = Array.isArray(sentences) ? sentences : []
  let totalClauses = 0
  let proseSentences = 0
  let maxNesting = 0
  let nounWords = 0
  let nounPhrases = 0
  const deep = []
  let biggestSentence = 0
  let biggestNoun = 0

  for (const unit of list) {
    if (unit?.kind && unit.kind !== 'sentence') continue
    const body = String(unit?.text ?? '')
    const words = body.match(WORD) ?? []
    if (words.length === 0) continue
    proseSentences += 1
    biggestSentence = Math.max(biggestSentence, words.length)

    // Nesting depth: each subordinator adds a dependent layer. Count occurrences
    // of "that ... which ... because" as stacked rather than a flat list.
    SUBORDINATORS.lastIndex = 0
    // `match` on a global regex counts the same occurrences as `[...matchAll]`
    // without materialising a match object (and its capture groups) per hit.
    const marks = body.match(SUBORDINATORS)
    const nesting = marks === null ? 0 : marks.length
    totalClauses += nesting
    maxNesting = Math.max(maxNesting, nesting)
    if (nesting >= 2) deep.push({ text: excerpt(body, 90), nesting, words: words.length })

    // Noun-phrase length: from each determiner, count the run of non-verb-ish
    // words up to the head noun (a rough but explainable measure).
    DETERMINERS.lastIndex = 0
    let determiner
    while ((determiner = DETERMINERS.exec(body)) !== null) {
      const tail = body.slice(determiner.index ?? 0)
      // A noun phrase rarely runs past 8 words; cap so a determiner chain does
      // not absorb the entire clause and inflate the measure.
      const run = tail.match(/^[A-Za-z][A-Za-z'-]*(?:\s+(?:[A-Za-z][A-Za-z'-]*|[-,])){0,7}/)?.[0] ?? ''
      const tokens = run.split(/\s+/).filter(w => /^[A-Za-z]/.test(w))
      if (tokens.length >= 2) {
        nounWords += tokens.length
        nounPhrases += 1
        biggestNoun = Math.max(biggestNoun, tokens.length)
      }
    }
  }

  ABSTRACT_NOUN.lastIndex = 0
  const abstractCount = list.reduce((sum, unit) => sum + (String(unit?.text ?? '').match(ABSTRACT_NOUN) ?? []).length, 0)
  const avgNesting = proseSentences > 0 ? Math.round((totalClauses / proseSentences) * 10) / 10 : 0
  const avgNounPhraseWords = nounPhrases > 0 ? Math.round((nounWords / nounPhrases) * 10) / 10 : 0
  const clausesPerSentence = avgNesting

  const drivers = []
  if (maxNesting >= 2) drivers.push(`最深从句嵌套 ${maxNesting} 层（${deep.length} 句含 2 层以上）`)
  if (avgNesting >= 0.8) drivers.push(`平均每句 ${avgNesting} 个从句标记`)
  if (avgNounPhraseWords >= 3.5) drivers.push(`名词短语平均 ${avgNounPhraseWords} 词（最长 ${biggestNoun}）`)
  if (biggestSentence >= 30) drivers.push(`最长句 ${biggestSentence} 词`)
  if (abstractCount >= 5) drivers.push(`多音节抽象词 ${abstractCount} 个`)

  return { maxNesting, avgNesting, avgNounPhraseWords, clausesPerSentence, deepSentences: deep.slice(0, 6), drivers }
}

/**
 * Truncate one excerpt for model-facing output.
 * @param {string} text - candidate excerpt.
 * @param {number} [max] - code-unit budget.
 * @returns {string} the excerpt, with an explicit ellipsis when shortened.
 */
export function excerpt(text, max = 88) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (clean.length <= max) return clean
  const half = Math.floor((max - 1) / 2)
  return `${clean.slice(0, half)}…${clean.slice(-half)}`
}
