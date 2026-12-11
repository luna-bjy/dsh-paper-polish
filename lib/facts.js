/**
 * Fact sheet extraction: the concrete things a rewrite must not disturb.
 * Shared by the prompt builder, the guard, and the diagnostics so all three
 * agree on what counts as evidence.
 * @module
 */

import { maskProtected, extractNumbers, extractCitations, extractEntities, tokens } from './text.js'
import { STOPWORDS } from './rules.js'

/** Words that set or hedge the strength of a claim. */
export const CLAIM_WORDS = /(?:\bprove[sd]?\b|\bdemonstrat\w+\b|\bguarantee[sd]?\b|\bdefinitively\b|\bnecessarily\b|\bcertainly\b|\balways\b|\bnever\b|\ball\b|\bevery\b|首次|首次实现|证明|必然|完全|所有|任意|一定)/gi

/** Common English function words excluded from term candidates. */
const TERM_BLACKLIST = /^(?:there|however|although|because|therefore|which|these|those|their|about|after|before|between|during|without|within|result|results|method|methods|paper|study|data|value|values|case|cases|based|using|used|show|shows|shown|table|figure|equation|section|page)$/

/**
 * Collect the preservation list for one span.
 * @param {string} raw - manuscript text.
 * @returns {{ numbers: string[], citations: string[], entities: string[], forms: string[], claims: string[], terms: string[], sentences: number, chars: number }} the sheet.
 */
export function collectFacts(raw) {
  const text = String(raw ?? '')
  const { text: masked, spans } = maskProtected(text)
  const citations = extractCitations(masked)
  const math = spans.filter(span => span.kind === 'math').map(span => span.raw)
  return {
    numbers: [...new Set(extractNumbers(masked).concat(math.flatMap(extractNumbers)))].slice(0, 80),
    citations: [...new Set(citations.brackets.concat(citations.authorYear))].slice(0, 40),
    entities: extractEntities(masked).slice(0, 60),
    forms: math.slice(0, 24),
    claims: [...new Set((text.match(CLAIM_WORDS) ?? []).map(word => word.toLowerCase()))].slice(0, 24),
    terms: frequentTerms(masked).slice(0, 30),
    sentences: text.split(/[。！？.!?]+/).filter(part => part.trim().length > 0).length,
    chars: text.length,
  }
}

/**
 * Terms that recur often enough to be treated as controlled vocabulary.
 * @param {string} text - masked text.
 * @returns {string[]} candidate terms, most frequent first.
 */
export function frequentTerms(text) {
  const bag = new Map()
  for (const token of tokens(text)) {
    if (token.length < 4 || STOPWORDS.has(token) || TERM_BLACKLIST.test(token)) continue
    bag.set(token, (bag.get(token) ?? 0) + 1)
  }
  const cjkTerms = new Map()
  for (const match of String(text).matchAll(/[\u4e00-\u9fff]{3,6}/g)) {
    cjkTerms.set(match[0], (cjkTerms.get(match[0]) ?? 0) + 1)
  }
  const latin = [...bag.entries()].filter(([, count]) => count >= 3).sort((a, b) => b[1] - a[1]).map(([word]) => word)
  const chinese = [...cjkTerms.entries()].filter(([, count]) => count >= 3).sort((a, b) => b[1] - a[1]).map(([word]) => word)
  return [...new Set([...chinese, ...latin])]
}

/** Compact one-line summary of a fact sheet, for tool output. */
export function summarizeFacts(facts) {
  return `numbers ${facts.numbers.length} · citations ${facts.citations.length} · entities ${facts.entities.length} · formulas ${facts.forms.length} · claims ${facts.claims.length} · terms ${facts.terms.length}`
}
