/**
 * English citation-sentence wording check.
 *
 * A citation is not evidence just because it has a number in brackets. This
 * module reads sentences that cite ([3], "Smith et al. [7]", "According to
 * [4]") and checks three things the sentence-level scanners miss:
 *   1. assertion strength — a survey cited as if it were a measured experiment;
 *   2. tense — "According to [3]" states a standing claim, so a past-tense
 *      empirical verb inside it is a mismatch worth reviewing;
 *   3. reference type — a review / meta-analysis must not be written up as
 *      primary empirical evidence with its own numbers.
 *
 * Reference types are supplied explicitly (options.referenceTypes) or inferred
 * from a .bib string (inferReferenceTypes). When a key's type is unknown the
 * checker stays silent about it rather than guessing. Advisory only, never edits.
 * @module
 */

import { extractCitations } from './text.js'
import { lineIndex } from './lines.js'

/** What this checker can report. */
export const CITATION_FINDING_KINDS = Object.freeze([
  'survey_as_evidence', 'strong_claim_from_citation', 'citation_tense', 'review_with_number',
])

/** Review-like bibliography entries are not primary evidence. */
const REVIEW_TYPE = /\b(review|survey|meta[- ]?analysis|systematic|overview|bibliometric)\b/i
const REVIEW_TITLE = /\b(?:a\s+)?(?:systematic\s+)?(?:review|survey|meta[- ]?analysis|bibliometric\s+analysis|overview)\b/i

/** Strong verbs that turn a citation into an empirical claim. */
const STRONG_VERB = /\b(?:prov\w*|demonstrat\w*|confirm\w*|establish\w*|verif\w*|validat\w*)\b/i
/** Moderate reporting verbs appropriate for citing any literature. */
const REPORT_VERB = /\b(?:show\w*|report\w*|find|found|observ\w*|describ\w*|argu\w*|claim\w*|note\w*|state[ds]?\b)\b/i
/** Suggestive verbs appropriate for a survey's synthesis. */
const HEDGED_VERB = /\b(?:suggest\w*|indicat\w*|imply|implied|seem\w*|appear\w*|argu\w*)\b/i
/** "According to" / "as shown in" framing. */
const ACCORDING_TO = /\b(?:according\s+to|as\s+(?:shown|reported|noted|described)\s+in|in\s+the\s+work\s+of)\b/i
/** Past-tense reporting verbs. */
const PAST_VERB = /\b(?:showed|demonstrated|reported|found|observed|proved|confirmed|established|indicated|suggested|described|argued|claimed|noted|stated)\b/i
/** Present-tense reporting verbs. */
const PRESENT_VERB = /\b(?:shows?|demonstrates?|reports?|finds?|observes?|proves?|confirms?|establishes?|indicates?|suggests?|describes?|argues?|claims?|notes?|states?)\b/i
/** A concrete measured value inside a sentence. */
const NUMBER = /\b\d+(?:\.\d+)?\s*(?:%|percent|[a-z]{1,4})?\b/i

/** Strip bracketed numeric citation markers so their keys are not read as numbers. */
function withoutCitationKeys(sentence) {
  return String(sentence ?? '')
    .replace(/\[\s*\d+(?:\s*[-–,]\s*\d+)*\s*\]/g, ' ')
    .replace(/\((?:[A-Z][A-Za-z'’-]+)(?:[, ]+(?:and|et al\.?))?[^()]{0,40}?\b(?:19|20)\d{2}[a-z]?\)/g, ' ')
}

/**
 * Years and cross-reference locators ("Table 2", "Fig. 3", "Section 4.1") are
 * not measured results; counting them would flag every review sentence that
 * merely cites a year or points at a table.
 */
function withoutNonMeasuredNumbers(sentence) {
  return String(sentence ?? '')
    .replace(/\b(?:19|20)\d{2}[a-z]?\b/g, ' ')
    .replace(/\b(?:tables?|tabs?\.|figures?|figs?\.?|sections?|secs?\.?|equations?|eqs?\.?|appendix|appendices|chapters?|pages?|pp?\.)\s*\(?\d+(?:[.\-–]\d+)?\)?/gi, ' ')
}

/**
 * Infer reference types from a BibTeX string when no explicit map is supplied.
 * Only entries whose title is clearly review-like are labelled "review"; the
 * rest are "unknown", so the checker never mislabels a primary study.
 * @param {string} bib - BibTeX source.
 * @returns {Record<string, string>} key → 'review' | 'unknown'.
 */
export function inferReferenceTypes(bib) {
  const source = String(bib ?? '')
  const out = {}
  for (const entry of source.matchAll(/@(\w+)\s*\{\s*([^,\s]+)\s*,([^@]*?)(?=\n@|\s*$)/gs)) {
    const type = entry[1]
    const key = entry[2]
    const body = entry[3]
    const title = body.match(/title\s*=\s*[{"]([\s\S]*?)[}"]\s*,?/i)?.[1] ?? ''
    if (REVIEW_TYPE.test(type) || REVIEW_TITLE.test(title)) out[key] = 'review'
    else out[key] = 'unknown'
  }
  return out
}

/**
 * Inspect citation sentences for strength, tense, and reference-type fit.
 * @param {string} text - English prose with numeric/author-year citations.
 * @param {{ referenceTypes?: Record<string,string>, format?: string, limit?: number }} [options]
 * @returns {object} JSON-lossless advisory report.
 */
export function inspectCitations(text, options = {}) {
  const source = String(text ?? '')
  const indexed = lineIndex(source)
  const limit = Number.isFinite(Number(options.limit)) && Number(options.limit) > 0 ? Math.floor(Number(options.limit)) : 40
  const types = options.referenceTypes ?? {}
  const findings = []
  const push = (kind, severity, line, detail, fix, excerpt) => {
    findings.push({ kind, severity, line, detail, fix, excerpt: clip(excerpt ?? '') })
  }

  if (source.trim().length === 0) {
    return emptyReport()
  }

  const sentences = []
  for (const match of source.matchAll(/[^.!?。！？]+(?:[.!?。！？]+|$)/g)) {
    const body = match[0].trim()
    if (body.length === 0) continue
    sentences.push({ text: body, line: indexed.at(match.index ?? 0) })
  }

  const cited = []
  let reviewCitations = 0
  let strongClaims = 0
  let pastInAccording = 0
  let presentInAccording = 0

  for (const sentence of sentences) {
    const { brackets, authorYear } = extractCitations(sentence.text)
    const keys = [...brackets.map(b => b.replace(/[\[\]]/g, '').trim()), ...authorYear]
    if (keys.length === 0) continue
    const isAccording = ACCORDING_TO.test(sentence.text)
    const strong = STRONG_VERB.test(sentence.text)
    const report = REPORT_VERB.test(sentence.text)
    const sentenceHasReview = keys.some(rawKey => REVIEW_TYPE.test(String(types[String(rawKey).replace(/^\w+,\s*/, '').trim()] ?? types[rawKey] ?? '').toLowerCase()))
    const past = PAST_VERB.test(sentence.text)
    const present = PRESENT_VERB.test(sentence.text)
    if (strong) strongClaims += 1
    if (isAccording) {
      if (past && !present) pastInAccording += 1
      if (present) presentInAccording += 1
    }

    for (const rawKey of keys) {
      const key = String(rawKey).replace(/^\w+,\s*/, '').trim()
      const type = String(types[key] ?? types[rawKey] ?? '').toLowerCase()
      const isReview = REVIEW_TYPE.test(type)
      if (isReview) reviewCitations += 1
      cited.push({ key, type: type || 'unknown', line: sentence.line })

      // A review written up as a measured primary experiment.
      if (isReview && strong) {
        push('survey_as_evidence', 'high', sentence.line,
          `文献 [${key}] 是${type}，却被写成强实证断言（${sentence.text.match(STRONG_VERB)?.[0] ?? '证明'}）`,
          '改为综述口吻：用 suggest / indicate / report，或换引原始实证文献', sentence.text)
        continue
      }
      if (isReview && NUMBER.test(withoutNonMeasuredNumbers(withoutCitationKeys(sentence.text))) && report) {
        push('review_with_number', 'medium', sentence.line,
          `文献 [${key}] 是${type}，句子却带具体数值当作该文献测得的结果`,
          '核实数值是否来自原始研究；综述只做归纳，不重复报原始测量', sentence.text)
      }
    }

    if (isAccording && strong && !sentenceHasReview) {
      push('strong_claim_from_citation', 'medium', sentence.line,
        'According to 框架里出现强断言动词，断言强度超出转述语气',
        '把 prove / demonstrate 改为 report / suggest，并明确这是被引作者的主张', sentence.text)
    }
    if (isAccording && past && !present) {
      push('citation_tense', 'low', sentence.line,
        'According to 引述的是仍然成立的文献主张，宜用现在时',
        '把 showed / demonstrated 改为 shows / demonstrates；只有描述某一具体历史实验才用过去时', sentence.text)
    }
  }

  const ordered = findings.sort((a, b) => rank(b.severity) - rank(a.severity) || a.line - b.line)
  const stats = {
    sentences: sentences.length,
    citationSentences: new Set(cited.map(row => row.line)).size,
    citations: cited.length,
    reviewCitations,
    strongClaims,
    pastInAccording,
    presentInAccording,
  }
  const verdict = ordered.some(f => f.severity === 'high') ? 'fail'
    : ordered.some(f => f.severity === 'medium') ? 'warn' : 'pass'
  const note = ordered.length === 0
    ? '引用句措辞未发现断言强度、时态或文献类型错配。'
    : `${ordered.length} 条引用措辞建议，均为 advisory；文献类型来自显式映射或 bib 推断，未知类型不臆断。`
  return {
    verdict, stats,
    findings: ordered.slice(0, limit),
    omitted: Math.max(0, ordered.length - limit),
    cited: cited.slice(0, 40),
    todos: ordered.map(f => f.fix),
    note,
  }
}

function emptyReport() {
  return {
    verdict: 'pass',
    stats: { sentences: 0, citationSentences: 0, citations: 0, reviewCitations: 0, strongClaims: 0, pastInAccording: 0, presentInAccording: 0 },
    findings: [], omitted: 0, cited: [], todos: [], note: '没有可检查的引用句。',
  }
}

function rank(severity) {
  return severity === 'high' ? 2 : severity === 'medium' ? 1 : 0
}

function clip(value) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  return text.length > 100 ? `${text.slice(0, 100)}…` : text
}
