/**
 * English academic writing coach: paragraph- and section-level advice that the
 * sentence-level scanners (grammar / lint / gpt) do not cover.
 *
 * Deterministic and advisory only — it never edits a manuscript and never
 * emits a blocking verdict. Heuristics are phrased as "review this", not as
 * proof that the prose is wrong.
 * @module
 */

import { stripFormulas } from './formula.js'
import { lineIndex } from './lines.js'
import { extractNumbers, splitProseSentences } from './text.js'
import { PASSIVE } from './rules.js'

/** Moves a reviewer expects in each IMRaD section, with English starter stems. */
export const SECTION_MOVES = Object.freeze({
  abstract: [
    { id: 'context', label: '背景', stems: ['X has become a central problem in ...', 'Despite progress in ..., ...'] },
    { id: 'gap', label: '缺口', stems: ['However, existing approaches do not ...', 'This limitation remains unresolved.'] },
    { id: 'method', label: '方法', stems: ['We propose ...', 'Here we introduce ...'] },
    { id: 'result', label: '结果', stems: ['On the held-out set, our method reaches X, compared with Y.'] },
    { id: 'conclusion', label: '结论', stems: ['These results indicate that ...'] },
  ],
  introduction: [
    { id: 'territory', label: '领域', stems: ['Recent work has shown that ...'] },
    { id: 'gap', label: '研究空白', stems: ['Yet little is known about ...', 'Prior studies assume ..., which rarely holds.'] },
    { id: 'aim', label: '本文目标', stems: ['In this paper, we investigate ...'] },
    { id: 'approach', label: '做法', stems: ['To address this, we ...'] },
    { id: 'contribution', label: '贡献', stems: ['Our main contribution is ...'] },
  ],
  methods: [
    { id: 'data', label: '数据', stems: ['We evaluate on three datasets: ...'] },
    { id: 'setup', label: '设置', stems: ['All experiments use the same split and five seeds.'] },
    { id: 'procedure', label: '流程', stems: ['For each input, we first ... and then ...'] },
    { id: 'metrics', label: '指标', stems: ['We report accuracy and latency; both are computed as ...'] },
  ],
  results: [
    { id: 'finding', label: '发现', stems: ['Our method improves accuracy from X to Y.'] },
    { id: 'evidence', label: '证据', stems: ['This difference is consistent across all five seeds.'] },
    { id: 'comparison', label: '对比', stems: ['Compared with the strongest baseline, it reduces latency by X%.'] },
  ],
  discussion: [
    { id: 'interpretation', label: '解释', stems: ['This pattern suggests that ...'] },
    { id: 'implication', label: '意义', stems: ['The result supports the use of ... in ...'] },
    { id: 'limitation', label: '局限', stems: ['A limitation of this study is ...'] },
  ],
  conclusion: [
    { id: 'summary', label: '总结', stems: ['We have shown that ...'] },
    { id: 'impact', label: '影响', stems: ['This makes ... practical for ...'] },
    { id: 'future', label: '展望', stems: ['Future work will examine ...'] },
  ],
})

/** Loose keyword evidence for each move; presence is a hint, not a proof. */
const MOVE_EVIDENCE = {
  context: /\b(recent|existing|prior|background|widely|increasingly|central)\b/i,
  gap: /\b(however|yet|limitation|remain|unresolved|rarely|little known|do not|does not)\b/i,
  method: /\b(propose|introduce|present|method|approach|framework|design)\b/i,
  result: /\b(result|improve|reach|achieve|accuracy|increase|decrease|outperform)\b/i,
  conclusion: /\b(conclude|indicate|suggest|overall|these results|in summary)\b/i,
  territory: /\b(recent|existing|prior|widely|increasingly|important)\b/i,
  aim: /\b(we investigate|this paper|this study|our objective|here we)\b/i,
  approach: /\b(to address|we first|we then|we use|we develop)\b/i,
  contribution: /\b(contribut|novel|new)\b/i,
  data: /\b(dataset|data|corpus|benchmark|samples|annotat)\b/i,
  setup: /\b(setup|split|seed|hyperparameter|environment|implementation)\b/i,
  procedure: /\b(first|then|next|procedure|pipeline|step)\b/i,
  metrics: /\b(metric|accuracy|latency|precision|recall|f1|measure)\b/i,
  finding: /\b(find|observe|show|improve|increase|decrease|reveal)\b/i,
  evidence: /\b(consistent|significant|across|verify|confirm|standard deviation|error bar)\b/i,
  comparison: /\b(compare|baseline|versus|against|prior work|state.of.the.art)\b/i,
  interpretation: /\b(suggest|indicate|interpret|because|may be due)\b/i,
  implication: /\b(imply|important|practical|enable|support)\b/i,
  limitation: /\b(limitation|limited|caveat|future|does not address)\b/i,
  summary: /\b(we have shown|in this paper|we presented|overall|conclude)\b/i,
  impact: /\b(enable|practical|useful|applicable|impact)\b/i,
  future: /\b(future work|next step|extend|investigate)\b/i,
}

const HEADING_HINTS = [
  [/abstract/i, 'abstract'],
  [/intro(duction)?/i, 'introduction'],
  [/method|approach|model/i, 'methods'],
  [/result|experiment/i, 'results'],
  [/discussion/i, 'discussion'],
  [/conclusion/i, 'conclusion'],
]

const STOP = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'these', 'those', 'from', 'into', 'were', 'was', 'are', 'has', 'have',
  'our', 'their', 'its', 'been', 'than', 'then', 'also', 'both', 'each', 'such', 'using', 'used', 'shows', 'show',
  'results', 'result', 'method', 'methods', 'paper', 'study', 'analysis', 'model', 'models', 'data', 'based',
])

const ACRONYM_EXEMPT = new Set(['USA', 'UK', 'AI', 'ML', 'CPU', 'GPU', 'API', 'PDF', 'IEEE', 'ACM', 'SQL', 'HTML', 'HTTP', 'RGB', 'FAQ', 'MATLAB'])

/** Tense markers used only as advisory signals in Methods/Results. */
const PRESENT_VERBS = /\b(is|are|shows?|demonstrates?|indicates?|suggests?|reports?|proposes?|presents?|achieves?|improves?|reduces?|increases?|decreases?|remains?|converges?|varies?|rises?|falls?|grows?|yields?|outperforms?|uses?|we propose|we show|we report)\b/gi
const PAST_VERBS = /\b(was|were|showed|demonstrated|indicated|suggested|reported|proposed|presented|achieved|improved|reduced|increased|decreased|remained|converged|varied|rose|fell|grew|dropped|attained|yielded|outperformed|used|trained|evaluated|we trained|we evaluated)\b/gi

/** Present-tense statements that are conventional even in a past-tense Results section. */
const DEICTIC_PRESENT = /\b(?:table|figure|fig|section|algorithm)\s*\d*[a-z]?\b[^.!?]{0,80}\b(?:shows?|reports?|presents?|indicates?)\b|\bthese (?:results|findings)\s+(?:show|indicate|suggest)\b/gi

/** Openers that already carry the reader from one paragraph to the next. */
const TRANSITION = /^(?:however|thus|therefore|moreover|furthermore|consequently|in contrast|by contrast|taken together|overall|specifically|for example|for instance|in addition|as a result|finally|nevertheless|notably|importantly|in summary|to this end|this|these|those|such|the resulting)\b/i

/**
 * Section type from a heading string, using the same hints as detectSection.
 * @param {string} heading - heading text without markup.
 * @returns {string|null} IMRaD id or null.
 */
function headingToSection(heading) {
  const name = String(heading ?? '').trim()
  for (const [pattern, id] of HEADING_HINTS) if (pattern.test(name)) return id
  return null
}

/**
 * Passive-voice distribution per IMRaD section.
 *
 * A global passive ratio hides that method sections legitimately lean passive
 * while discussion/conclusion sections should read active. This splits the
 * manuscript on headings, counts the share of sentences containing a passive
 * construction in each section, and only writes an advisory where that share
 * exceeds a section-specific comfort line. Never edits.
 * @param {string} text - manuscript with LaTeX or Markdown headings.
 * @param {{ format?: string }} [options]
 * @returns {object} JSON-lossless report.
 */
export function sectionVoice(text, options = {}) {
  const source = String(text ?? '')
  const findings = []
  const sections = []
  // comfort lines: methods tolerates the most passive, discussion/conclusion the least
  const COMFORT = { methods: 0.7, results: 0.55, introduction: 0.45, abstract: 0.4, discussion: 0.35, conclusion: 0.3 }

  const chunks = []
  let current = { id: null, heading: '(preamble)', line: 1, body: '' }
  for (const [index, raw] of source.split('\n').entries()) {
    const match = raw.match(/^\s*(?:#{1,6}\s+|\\(?:sub)*section\*?\s*\{)\s*([^}]*?)\}?\s*$/)
    if (match !== null && match[1].trim().length > 0) {
      if (current.body.trim().length > 0) chunks.push(current)
      current = { id: headingToSection(match[1]), heading: match[1].trim(), line: index + 1, body: '' }
    } else {
      current.body += `${raw}\n`
    }
  }
  if (current.body.trim().length > 0) chunks.push(current)

  for (const chunk of chunks) {
    const masked = stripFormulas(chunk.body, options.format ?? 'tex')
    const sentences = splitProseSentences(masked).map(sentence => sentence.text)
    let passiveSentences = 0
    let passiveHits = 0
    for (const sentence of sentences) {
      PASSIVE.lastIndex = 0
      const n = (sentence.match(PASSIVE) ?? []).length
      if (n > 0) passiveSentences += 1
      passiveHits += n
    }
    const share = sentences.length > 0 ? Math.round((passiveSentences / sentences.length) * 100) / 100 : 0
    const section = chunk.id ?? 'generic'
    const comfort = COMFORT[section] ?? 0.45
    const over = sentences.length >= 3 && share > comfort
    const row = {
      heading: chunk.heading, section, line: chunk.line,
      sentences: sentences.length, passiveSentences, passiveHits, share, comfort, over,
    }
    sections.push(row)
    if (over) {
      const serious = (section === 'discussion' || section === 'conclusion') && share >= comfort + 0.2
      findings.push({
        kind: 'section_passive', severity: serious ? 'medium' : 'low', line: chunk.line,
        detail: `「${chunk.heading}」段 ${passiveSentences}/${sentences.length} 句含被动（${Math.round(share * 100)}%），超过${section === 'methods' ? '方法段' : '该章节'}参考线 ${Math.round(comfort * 100)}%`,
        fix: section === 'methods' || section === 'results'
          ? '方法与结果段的被动多数合理；只把掩盖施事的“was measured”改成“we measured”'
          : '讨论/结论段用主动：把“it was observed that”改为“we observed that”或“the data show”',
        section,
      })
    }
  }

  const verdict = findings.some(f => f.severity === 'medium') ? 'warn' : findings.length > 0 ? 'warn' : 'pass'
  return {
    verdict,
    sections,
    findings,
    stats: {
      sections: sections.length,
      flaggedSections: findings.length,
      totalSentences: sections.reduce((s, row) => s + row.sentences, 0),
    },
    note: findings.length === 0
      ? '各章节被动占比均在参考区间；方法段被动合理、讨论/结论段保持主动。'
      : `${findings.length} 个章节被动偏高，均为 advisory；方法/结果段容忍度更高。`,
  }
}

/** 1-based section detection from a heading line; returns null when unclear. */
export function detectSection(text) {
  const first = String(text ?? '').split('\n').slice(0, 40)
    .map(line => line.replace(/^\s*[#\\]+\s*(?:section|subsection)?\s*\{?\s*/i, '').replace(/[}\\]/g, '').trim())
    .find(line => line.length > 0 && line.length < 80) ?? ''
  for (const [pattern, id] of HEADING_HINTS) if (pattern.test(first)) return id
  return null
}

/** The move checklist for one section, as JSON-safe objects. */
export function sectionPlan(section) {
  const id = String(section ?? '').toLowerCase()
  const moves = SECTION_MOVES[id]
  if (moves === undefined) return { section: id || 'generic', moves: [], note: `未知章节「${section}」；可用：${Object.keys(SECTION_MOVES).join(', ')}。` }
  return { section: id, moves: moves.map(row => ({ id: row.id, label: row.label, stems: [...row.stems] })), note: `按 ${id} 的写作 move 逐条核对，不必机械照抄句式。` }
}

/**
 * Assess paragraph- and section-level English writing quality.
 * @param {string} text - English source (LaTeX/Markdown/plain).
 * @param {{ format?: string, section?: string, limit?: number, detect?: { sentenceRhythm?: boolean, nominalisation?: boolean }, acronyms?: { allow?: string[]|{extend?: string[], replace?: string[]}, deny?: string[]|{extend?: string[], replace?: string[]}, keepDefaultAllow?: boolean } }} [options] - `detect` switches advisory checks off; `acronyms.allow` exempts project terms from first-use expansion, `acronyms.deny` forces expansion even for built-in exempt tokens.
 * @returns {object} JSON-lossless advisory report.
 */
export function assessEnglish(text, options = {}) {
  const source = String(text ?? '')
  const detect = options.detect && typeof options.detect === 'object' ? options.detect : {}
  const ruleOn = key => detect[key] !== false
  const indexed = lineIndex(source)
  const limit = Number.isFinite(Number(options.limit)) && Number(options.limit) > 0 ? Math.floor(Number(options.limit)) : 20
  const hotspots = []
  const push = (kind, severity, line, detail, fix) => {
    hotspots.push({ kind, severity, line, detail, fix, excerpt: clip(indexed.text(line)) })
  }

  if (source.trim().length === 0) {
    return { verdict: 'pass', score: 100, section: null, hotspots: [], stats: { sentences: 0, paragraphs: 0, words: 0 }, todos: [], note: '没有可评估的英文内容。' }
  }

  const masked = stripFormulas(source, options.format ?? 'tex')
  const blocks = paragraphBlocks(masked, indexed)
  const sentences = blocks.flatMap(block => block.sentences)
  const section = validSection(options.section) ?? detectSection(source)
  // `content()` regex-scans a sentence; paragraph unity and cohesion both need the
  // same sentence's topic words, so memoise per sentence text for this assessment.
  const contentCache = new Map()
  const contentOf = (text) => {
    let set = contentCache.get(text)
    if (set === undefined) { set = content(text); contentCache.set(text, set) }
    return set
  }

  // 1. Repeated sentence openings inside one paragraph.
  for (const block of blocks) {
    const counts = new Map()
    for (const sentence of block.sentences) {
      const key = opening(sentence.text)
      if (key.length === 0) continue
      const list = counts.get(key) ?? []
      list.push(sentence)
      counts.set(key, list)
    }
    for (const [key, list] of counts) {
      if (list.length < 3) continue
      push('opening_repeat', 'low', list[1].line, `段内 ${list.length} 句以「${key}」开头`, '改写其中两句的主语或宾语前置，打破节拍', list[1].text)
    }
  }

  // 2. Uniform sentence length (readers hear a machine rhythm).
  if (ruleOn('sentenceRhythm')) {
    for (const block of blocks) {
      const lengths = block.sentences.map(s => wordCount(s.text)).filter(n => n > 0)
      if (lengths.length < 6) continue
      const cv = stddev(lengths) / (lengths.reduce((a, b) => a + b, 0) / lengths.length)
      if (cv >= 0.35) continue
      push('length_uniform', 'low', block.line, `连续 ${lengths.length} 句长度过于均匀（CV ${cv.toFixed(2)}）`, '把一句压成短断言，把另一句合并成复合句，保留全部限定词', block.sentences[0].text)
    }
  }

  // 3. Nominalisation density: heavy noun stacks bury the verb.
  const words = sentences.flatMap(s => s.text.toLowerCase().match(/[a-z][a-z-]{3,}/g) ?? [])
  const nominal = words.filter(w => /(?:tion|sion|ment|ness|ity|ance|ence)$/.test(w) && !STOP.has(w))
  const per100 = words.length > 0 ? Math.round((nominal.length / words.length) * 1000) / 10 : 0
  if (ruleOn('nominalisation') && words.length >= 100 && per100 > 8) {
    push('nominalisation', 'medium', sentences[0]?.line ?? 1, `名词化密度 ${per100}/100 词（${nominal.slice(0, 4).join(', ')}）`, '把「make an evaluation of」类结构改回动词，让动作可见', sentences[0]?.text ?? '')
  }

  // 4. Acronyms introduced without an expansion.
  const acronymList = value => Array.isArray(value) ? value
    : Array.isArray(value?.replace) ? value.replace
      : Array.isArray(value?.extend) ? value.extend : []
  const allowDefaults = options.acronyms?.keepDefaultAllow !== false
  const acronymExempt = new Set([
    ...(allowDefaults ? ACRONYM_EXEMPT : []),
    ...acronymList(options.acronyms?.allow),
  ].map(token => String(token).toUpperCase()))
  const acronymDeny = new Set(acronymList(options.acronyms?.deny).map(token => String(token).toUpperCase()))
  const seen = new Set()
  for (const match of masked.matchAll(/\b[A-Z]{2,6}\b/g)) {
    const token = match[0]
    const builtinExempt = allowDefaults && ACRONYM_EXEMPT.has(token)
    if ((acronymExempt.has(token) || builtinExempt) && !acronymDeny.has(token)) continue
    if (seen.has(token)) continue
    seen.add(token)
    const at = match.index ?? 0
    const before = masked.slice(Math.max(0, at - 100), at)
    const after = masked.slice(at, at + token.length + 100).split('\n')[0]
    const tail = after.slice(token.length)
    // Both conventions count: "Support Vector Machines (SVM)" and "SVM (Support Vector Machines)".
    const expandedBefore = /\([^)]*\s*$/.test(before) && /^\s*\)/.test(tail)
    const expandedAfter = /^\s*\([^)]{3,}\)/.test(tail)
    if (expandedBefore || expandedAfter) continue
    push('acronym_unexpanded', 'low', indexed.at(match.index ?? 0), `缩写 ${token} 首次出现未给全称`, '首次出现写成「Full Name (TOKEN)」，此后统一用缩写', String(after).slice(0, 100))
  }

  // 5. Paragraph unity: later sentences should stay near the opening claim.
  for (const block of blocks) {
    if (block.sentences.length < 4) continue
    const topic = contentOf(block.sentences[0].text)
    if (topic.size < 2) continue
    const rest = new Set(block.sentences.slice(1).flatMap(s => [...contentOf(s.text)]))
    const shared = [...topic].filter(word => rest.has(word)).length
    const ratio = shared / Math.min(topic.size, rest.size || 1)
    if (ratio >= 0.12) continue
    push('paragraph_drift', 'medium', block.line, `段落后 ${block.sentences.length - 1} 句与首句主题词重合度 ${(ratio * 100).toFixed(0)}%`, '拆段或补一句把后续证据接回首句主张', block.sentences[0].text)
  }

  // 6. Section move coverage.
  if (section !== null) {
    const plan = sectionPlan(section)
    for (const move of plan.moves) {
      const pattern = MOVE_EVIDENCE[move.id]
      if (pattern === undefined || pattern.test(source)) continue
      push('move_missing', 'medium', 1, `${section} 缺少「${move.label}」这一步`, `可起句：${move.stems[0]}`, move.stems[0])
    }
  }

  // 7. Tense consistency: Methods should be past-tense for completed work;
  //    Results may mix, but not swing back and forth within one stretch.
  let tense = null
  if (section === 'methods' || section === 'results') {
    const probe = section === 'results' ? masked.replace(DEICTIC_PRESENT, ' ') : masked
    const present = (probe.match(PRESENT_VERBS) ?? []).length
    const past = (probe.match(PAST_VERBS) ?? []).length
    tense = { present, past }
    const mixed = section === 'methods'
      ? present >= 2 && past >= 1 && present >= past
      : present >= 2 && past >= 2 && Math.min(present, past) / Math.max(present, past) >= 0.4
    if (mixed) {
      push('tense_mixed', 'low', blocks[0]?.line ?? 1,
        `${section} 时态混用：现在时 ${present} 处、过去时 ${past} 处`,
        section === 'methods'
          ? '已完成的实验步骤统一用过去时；现在时只留给仍然成立的通用事实'
          : '具体发现用过去时；表格或图示的当下陈述用现在时，避免同一段来回切换',
        blocks[0]?.sentences[0]?.text ?? '')
    }
  }

  // 8. Paragraph cohesion: a new paragraph should either announce the turn
  //    with a transition or pick up the topic words of the paragraph before it.
  let cohesionChecked = 0
  for (let i = 1; i < blocks.length; i += 1) {
    const previous = blocks[i - 1]
    const next = blocks[i]
    if (previous.sentences.length < 2 || next.sentences.length < 2) continue
    const opener = next.sentences[0].text
    if (wordCount(opener) < 4 || TRANSITION.test(opener)) continue
    cohesionChecked += 1
    const before = new Set(previous.sentences.flatMap(s => [...contentOf(s.text)]))
    const after = contentOf(opener)
    if (before.size < 2 || after.size < 1) continue
    const shared = [...after].filter(word => before.has(word)).length
    const ratio = shared / Math.min(before.size, after.size)
    if (ratio >= 0.12) continue
    push('paragraph_cohesion', 'low', next.line,
      `相邻段落之间缺少承接（主题词重合 ${(ratio * 100).toFixed(0)}%）`,
      '在下段首句用 However / Thus / In contrast 点明关系，或复述上段的关键术语',
      opener)
  }

  const severityWeight = { medium: 4, low: 2 }
  const score = Math.max(0, 100 - hotspots.reduce((sum, row) => sum + (severityWeight[row.severity] ?? 2), 0))
  const ordered = hotspots.sort((a, b) => b.severity.localeCompare(a.severity) || a.line - b.line).slice(0, limit)
  const verdict = ordered.length === 0 ? 'pass' : 'warn'
  return {
    verdict,
    score,
    section,
    hotspots: ordered,
    stats: {
      sentences: sentences.length,
      paragraphs: blocks.length,
      words: words.length,
      nominalisationPer100: per100,
      tense,
      cohesionChecked,
      omitted: Math.max(0, hotspots.length - ordered.length),
    },
    todos: ordered.map(row => row.fix),
    note: ordered.length === 0
      ? '段落与章节层面未发现明显问题；这只是一份写作建议，不替代事实核查。'
      : `${ordered.length} 条写作建议，全部为 advisory，不阻断交付。`,
  }
}

function validSection(value) {
  const id = String(value ?? '').toLowerCase()
  return Object.prototype.hasOwnProperty.call(SECTION_MOVES, id) ? id : null
}

function paragraphBlocks(masked, indexed) {
  const out = []
  let cursor = 0
  for (const chunk of masked.split(/(\n\s*\n)/)) {
    const start = cursor
    cursor += chunk.length
    if (chunk.trim().length === 0 || /^\n\s*\n$/.test(chunk)) continue
    const sentences = splitProseSentences(chunk).map(sentence => ({
      text: sentence.text,
      line: indexed.at(start + sentence.start),
    }))
    if (sentences.length > 0) out.push({ line: sentences[0].line, sentences })
  }
  return out
}

function opening(sentence) {
  const words = String(sentence).trim().split(/\s+/)
  const first = (words[0] ?? '').toLowerCase().replace(/[^a-z]/g, '')
  const second = words.length > 1 ? (words[1] ?? '').toLowerCase().replace(/[^a-z]/g, '') : ''
  return `${first} ${second}`.trim()
}

function content(sentence) {
  return new Set(String(sentence).toLowerCase().match(/[a-z][a-z-]{3,}/g)?.filter(w => !STOP.has(w)) ?? [])
}

function wordCount(sentence) {
  return (String(sentence).match(/[A-Za-z][A-Za-z'-]*/g) ?? []).length
}

function stddev(values) {
  const mean = values.reduce((a, b) => a + b, 0) / values.length
  return Math.sqrt(values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length)
}

function clip(value, size = 90) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  return text.length > size ? `${text.slice(0, size)}…` : text
}

function positiveInt(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback
}

/** Which abstract move a sentence most likely carries; background folds context+gap. */
function abstractMove(text) {
  const body = String(text ?? '')
  // Strong conclusion frame "these results indicate" wins over the bare word "results",
  // otherwise a takeaway sentence would be mistaken for a finding.
  if (/\b(?:these|the) results?\s+(?:indicat|suggest|show|demonstrat|support|confirm)\w*|\bin summary\b|\boverall\b|\bwe conclud\w*\b|\bthus\b|\btherefore\b/i.test(body)) return 'conclusion'
  if (/\b(?:improv|reach|achiev|accuracy|increas|decreas|outperform|gain|reduc|error|significant|outperform)\w*|\bAP\b|\d+(?:\.\d+)?\s*%/i.test(body)) return 'result'
  if (/\b(?:indicat|suggest|conclud|impl|demonstrat)\w*\b/i.test(body)) return 'conclusion'
  if (/\b(?:we\s+)?(?:propos|introduc|present|develop|train|evaluat|design|build)\w*|\b(?:our\s+)?(?:method|approach|framework|pipeline|dataset)\b/i.test(body)) return 'method'
  if (/\b(?:recent|existing|prior|background|widely|increasingly|central|however|yet|limitation|remain|unresolved|challenge|important|problem|do not|does not)\w*/i.test(body)) return 'background'
  return 'other'
}

/**
 * Abstract-specific health check: word-count band, concrete numbers, the
 * background/method/result/conclusion balance, and tense convention.
 * Deterministic and advisory only — never edits the manuscript.
 * @param {string} text - the abstract prose (with or without a heading line).
 * @param {{ format?: string, minWords?: number, maxWords?: number }} [options]
 * @returns {object} JSON-lossless report.
 */
export function inspectAbstract(text, options = {}) {
  const source = String(text ?? '')
  const indexed = lineIndex(source)
  const minWords = positiveInt(options.minWords, 150)
  const maxWords = positiveInt(options.maxWords, 250)
  const findings = []
  const push = (id, severity, line, detail, fix) => findings.push({ id, severity, line, detail, fix })

  if (source.trim().length === 0) {
    return {
      verdict: 'pass', score: 100,
      stats: { words: 0, minWords, maxWords, inRange: false, numbers: [], hasNumbers: false, moves: {}, moveShares: {}, tense: {} },
      findings: [], todos: [], note: '没有可检查的摘要内容。',
    }
  }

  const masked = stripFormulas(source, options.format ?? 'tex')
  const words = (masked.match(/[A-Za-z][A-Za-z'-]*/g) ?? []).length
  const numbers = extractNumbers(masked)
  const units = splitProseSentences(masked)
    .map(sentence => ({ text: sentence.text, line: indexed.at(sentence.start) }))

  const moves = { background: 0, method: 0, result: 0, conclusion: 0, other: 0 }
  const tense = {
    background: { present: 0, past: 0 }, method: { present: 0, past: 0 },
    result: { present: 0, past: 0 }, conclusion: { present: 0, past: 0 },
  }
  const moveLines = {}
  for (const unit of units) {
    const move = abstractMove(unit.text)
    moves[move] += 1
    if (moveLines[move] === undefined) moveLines[move] = unit.line
    if (move === 'other') continue
    PRESENT_VERBS.lastIndex = 0
    PAST_VERBS.lastIndex = 0
    tense[move].present += [...unit.text.matchAll(PRESENT_VERBS)].length
    tense[move].past += [...unit.text.matchAll(PAST_VERBS)].length
  }
  const total = units.length || 1
  const moveShares = {}
  for (const key of ['background', 'method', 'result', 'conclusion', 'other']) {
    // Three decimals keep the five buckets summing to 1 (two decimals can drift to 1.02).
    moveShares[key] = Math.round((moves[key] / total) * 1000) / 1000
  }

  // 1. Word-count band.
  const inRange = words >= minWords && words <= maxWords
  if (words < minWords) {
    push('word_count', 'warn', 1, `摘要 ${words} 词，低于下限 ${minWords}`, `补足背景、方法与具体结果；多数期刊摘要 ${minWords}–${maxWords} 词`)
  } else if (words > maxWords) {
    push('word_count', 'warn', 1, `摘要 ${words} 词，超过上限 ${maxWords}`, '删掉背景铺陈与解释性从句，只留 move 结论与关键数值')
  }

  // 2. Concrete numbers.
  if (numbers.length === 0) {
    push('no_numbers', 'warn', 1, '摘要没有具体数值', '结果句给出关键指标与数值（如 91.4%、n=1,204），不要只写“显著提升”')
  }

  // 3. Move balance: every move present, background not dominating.
  for (const move of ['background', 'method', 'result', 'conclusion']) {
    if (moves[move] === 0) {
      push('move_missing', 'warn', 1, `摘要缺少「${move}」这一步`, `补一句 ${SECTION_MOVES.abstract.find(row => row.id === move)?.stems[0] ?? move}`)
    }
  }
  if (moveShares.background >= 0.5) {
    push('background_heavy', 'warn', moveLines.background ?? 1,
      `背景占 ${Math.round(moveShares.background * 100)}%，达到一半`, '压缩背景到 1–2 句，把篇幅让给方法与结果')
  }

  // 4. Tense convention. Background and conclusion state general truths and
  //    should read in the present; a past-tense "background was important" or
  //    "these results indicated" is a clear, fixable reversal. Methods and
  //    results legitimately use either tense in an abstract, so they are
  //    measured and reported but not flagged.
  const wants = { background: 'present', conclusion: 'present' }
  for (const move of ['background', 'conclusion']) {
    const t = tense[move]
    if (t.present + t.past < 2) continue
    const expected = wants[move]
    const good = expected === 'present' ? t.present : t.past
    const bad = expected === 'present' ? t.past : t.present
    // Abstracts legitimately use present tense for methods ("we propose"); only
    // flag a clear reversal, never a single verb or a mild mix.
    if (bad < 2 || bad <= good) continue
    push('tense_convention', 'low', moveLines[move] ?? 1,
      `${move} 段偏${expected === 'present' ? '过去' : '现在'}时（现在 ${t.present} / 过去 ${t.past}）`,
      move === 'result' || move === 'method'
        ? '已完成的实验步骤与结果用过去时；仍成立的通用事实才用现在时'
        : '背景与结论阐述通用意义，用现在时')
  }

  const weight = findings.reduce((sum, f) => sum + (f.severity === 'warn' ? 5 : 2), 0)
  const score = Math.max(0, 100 - weight)
  const verdict = findings.some(f => f.severity === 'warn') ? 'warn' : 'pass'
  const note = findings.length === 0
    ? '摘要体检通过：词数、数值、四段配比与时态均在建议区间。'
    : `${findings.length} 条摘要建议，均为 advisory，不阻断交付。`
  return {
    verdict, score,
    stats: { words, minWords, maxWords, inRange, numbers, hasNumbers: numbers.length > 0, sentences: units.length, moves, moveShares, tense },
    findings,
    todos: findings.map(f => f.fix),
    note,
  }
}
