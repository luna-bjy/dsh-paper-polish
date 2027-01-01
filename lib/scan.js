/**
 * Deterministic manuscript diagnostics: sentence-level rule hits plus paragraph
 * aggregates, normalised issue records, and a comparable heuristic score.
 * @module
 */

import { maskProtected, splitSentences, counts, tokens, excerpt, readability, syntaxComplexity } from './text.js'
import {
  EN_CLICHE, EN_COLLOQUIAL, EN_WEAK, EN_HEDGES, EN_VAGUE,
  ZH_CLICHE, ZH_COLLOQUIAL, ZH_WEAK, FORMAT_RULES, VARIANT_GROUPS,
  PASSIVE, SEVERITY_WEIGHT, STOPWORDS,
} from './rules.js'

/** Compile one dictionary row into a global regex, skipping malformed rows. */
function compile(entry) {
  try {
    return { ...entry, re: new RegExp(entry.pattern, 'giu') }
  } catch {
    return null
  }
}

const compileSet = list => list.map(compile).filter(Boolean)

// cliche_en / cliche_zh are compiled per call in dictionSets(): a project may
// extend or replace them through `.polishrc` words.cliches / words.buzzwords.
const SETS = {
  colloquial_en: compileSet(EN_COLLOQUIAL),
  colloquial_zh: compileSet(ZH_COLLOQUIAL),
  nominalization_en: compileSet(EN_WEAK),
  nominalization_zh: compileSet(ZH_WEAK),
  hedge_en: compileSet(EN_HEDGES),
  vague_en: compileSet(EN_VAGUE),
}

/**
 * Turn one project-supplied word into the same dictionary row shape the built-in
 * tables use. Words are matched literally (a project vocabulary is not a regex
 * dialect); ASCII edges get word boundaries so `AI` does not fire inside `rain`.
 */
function literalRow(raw) {
  const word = String(raw ?? '').trim()
  if (word === '') return null
  const core = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const left = /^[A-Za-z0-9]/.test(word) ? '\\b' : ''
  const right = /[A-Za-z0-9]$/.test(word) ? '\\b' : ''
  return { pattern: `${left}${core}${right}`, to: [], note: '项目词表（.polishrc）', severity: 'medium' }
}

/**
 * Resolve the AI-diction dictionaries for one scan. `.polishrc` slots `cliches`
 * and `buzzwords` both feed the `cliche_en` / `cliche_zh` families: an `extend`
 * appends project terms, a non-empty `replace` swaps out the built-in table
 * (`cliches.replace` wins if both slots ask to replace). Terms containing CJK
 * characters join the Chinese list, the rest the English list — the same split the
 * built-in tables follow.
 */
function dictionSets(options) {
  const slots = [options.cliches, options.buzzwords].filter(slot => slot !== undefined && slot !== null)
  let replaced = null
  for (const slot of slots) {
    if (!Array.isArray(slot) && slot && typeof slot === 'object' && Array.isArray(slot.replace) && slot.replace.length > 0) { replaced = slot.replace; break }
  }
  const enRows = []
  const zhRows = []
  const seenEn = new Set()
  const seenZh = new Set()
  for (const slot of slots) {
    if (!slot) continue
    // A replacing slot contributes only its replacement list (extend is ignored),
    // matching how trace.js / humanize.js treat `{ replace: [...] }`. When both
    // slots replace, only the winning one (cliches) is used.
    let words
    if (Array.isArray(slot)) words = slot
    else if (Array.isArray(slot.replace) && slot.replace.length > 0) words = slot.replace === replaced ? slot.replace : []
    else words = slot.extend ?? []
    for (const raw of words) {
      const word = String(raw ?? '').trim()
      if (word === '') continue
      const zh = /[\u3400-\u9fff]/.test(word)
      const seen = zh ? seenZh : seenEn
      if (seen.has(word)) continue
      seen.add(word)
      const row = literalRow(word)
      if (row !== null) (zh ? zhRows : enRows).push(row)
    }
  }
  const baseEn = replaced === null ? EN_CLICHE : []
  const baseZh = replaced === null ? ZH_CLICHE : []
  return {
    cliche_en: compileSet([...baseEn, ...enRows]),
    cliche_zh: compileSet([...baseZh, ...zhRows]),
  }
}

/** Severity assigned per rule family. */
const SEVERITY = {
  long_sentence: 'medium',
  agentless: 'high',
  reduplicated_de: 'low',
  cliche_en: 'medium',
  cliche_zh: 'medium',
  colloquial_en: 'medium',
  colloquial_zh: 'medium',
  nominalization_en: 'low',
  nominalization_zh: 'low',
  hedge_en: 'low',
  vague_en: 'high',
  format: 'low',
  citation: 'medium',
  number_style: 'medium',
  readability: 'low',
}

/** Chinese constructions that swallow the grammatical subject. */
const AGENTLESS = /(?:通过|采用|利用|经过|随着)(?:[^。，；！？]{1,30})?(?:[，,])?\s*(?:使|让|令)(?:[^。，；！？]{1,30})(?:具有|能够|可以|得以|实现|达到|获得|提高|提升|改善|增强|降低|减少)/g
/** Repeated 的 that signals a stacked modifier chain. */
const DE_DE = /的的|地地|了了/g
/** Citation marker shapes worth checking. */
const CITATION_LOOSE = /(?:\[ ?\d+ ?[-–,] ?\d+ ?\]|（[^（）]{0,40}?)|(?:et al[^.,）]|et al\.?\s*[A-Za-z])/g
/** Number style markers. */
const THOUSANDS = /\b\d{1,3}(?:,\d{3})+\b/g
const PLAIN_BIG = /\b\d{5,}\b/g
const DECIMALS = /(?:\b|\s)(\d+([.,]\d+))(?!\d)/g

/**
 * Run every diagnostic over one text.
 * @param {string} raw - manuscript excerpt (markdown or LaTeX-ish is tolerated).
 * @param {{ maxWords?: number, maxChars?: number, issueLimit?: number, cliches?: string[]|{extend?: string[], replace?: string[]}, buzzwords?: string[]|{extend?: string[], replace?: string[]} }} [options] - thresholds; `cliches` / `buzzwords` extend or replace the built-in `cliche_en` / `cliche_zh` dictionaries with literal project terms.
 * @returns {{ lang: string, stats: object, issues: object[], counters: object, score: number, omitted: number, note: string }} the diagnosis.
 */
export function scan(raw, options = {}) {
  const maxWords = positive(options.maxWords, 35)
  const maxChars = positive(options.maxChars, 62)
  const issueLimit = positive(options.issueLimit, 40)
  const dict = dictionSets(options)

  const { text, spans } = maskProtected(raw)
  const sentences = splitSentences(text)
  const prose = sentences.filter(entry => entry.kind === 'sentence')

  const issues = []
  const counters = {}
  let words = 0
  let cjk = 0
  let passiveHits = 0
  const openers = []
  const unitList = []

  const push = (rule, severity, sentence, note, fix, excerptText) => {
    counters[rule] = (counters[rule] ?? 0) + 1
    issues.push({
      rule, severity,
      sentence,
      note,
      ...(fix === undefined ? {} : { fix }),
      excerpt: excerpt(excerptText ?? sentenceTextOf(sentences, sentence)),
    })
  }

  // The family lists depend only on the option-derived dictionaries, not on the
  // sentence; build them once instead of allocating ~5–8 tuples for every sentence.
  const familiesFor = {
    en: [['cliche_en', dict.cliche_en], ['colloquial_en', SETS.colloquial_en], ['nominalization_en', SETS.nominalization_en], ['hedge_en', SETS.hedge_en], ['vague_en', SETS.vague_en]],
    zh: [['cliche_zh', dict.cliche_zh], ['colloquial_zh', SETS.colloquial_zh], ['nominalization_zh', SETS.nominalization_zh]],
    mixed: [
      ['cliche_en', dict.cliche_en], ['cliche_zh', dict.cliche_zh],
      ['colloquial_en', SETS.colloquial_en], ['colloquial_zh', SETS.colloquial_zh],
      ['nominalization_en', SETS.nominalization_en], ['nominalization_zh', SETS.nominalization_zh],
      ['hedge_en', SETS.hedge_en], ['vague_en', SETS.vague_en],
    ],
  }

  for (const sentence of prose) {
    const body = sentence.text
    const stat = counts(body)
    words += stat.words
    cjk += stat.cjk
    unitList.push(stat.units)

    const latinHeavy = stat.words >= 8 && stat.cjk === 0
    const cjkHeavy = stat.cjk >= 6

    if (stat.words > maxWords || (cjkHeavy && stat.cjk > maxChars)) {
      push('long_sentence', 'medium', sentence.index,
        `句长 ${stat.units} 单位（拉丁词 ${stat.words} / 汉字 ${stat.cjk}）超过阈值`,
        '拆分为主句 + 支撑句，或把从句改为独立句')
    }

    AGENTLESS.lastIndex = 0
    if (AGENTLESS.test(body)) push('agentless', 'high', sentence.index, '“通过…使…”句式缺主语', '补出施事主语（本文/该算法/实验结果）')
    DE_DE.lastIndex = 0
    if (DE_DE.test(body)) push('reduplicated_de', 'low', sentence.index, '出现“的的/地地/了了”叠用', '重组定语，删除重复助词')

    const families = latinHeavy ? familiesFor.en : cjkHeavy ? familiesFor.zh : familiesFor.mixed

    const reported = new Set()
    for (const [family, list] of families) {
      for (const entry of list) {
        if (reported.has(family)) continue
        entry.re.lastIndex = 0
        const hit = entry.re.exec(body)
        if (hit === null) continue
        reported.add(family)
        push(family, SEVERITY[family] ?? 'medium', sentence.index,
          `命中「${hit[0].trim()}」：${entry.note}`,
          entry.to.filter(Boolean).join(' / '))
      }
    }

    if (latinHeavy) {
      PASSIVE.lastIndex = 0
      const passive = (body.match(PASSIVE) ?? []).length
      passiveHits += passive
      if (passive >= 2) push('passive_cluster', 'medium', sentence.index, `单句 ${passive} 处被动结构`, '改为“实验表明/我们测得”等主动表述')
    }

    const opener = firstContentWord(body)
    if (opener !== undefined) openers.push(opener)

    if (/\bet al\s*[A-Za-z\u4e00-\u9fff]|\bIbid\b/.test(body)) {
      push('citation', 'medium', sentence.index, '引用格式可疑（et al 后缺句点 / 重复引用 Ibid）', '统一为 “et al.” 并避免 Ibid', sentence.text)
    }
  }

  const whole = text
  const latinDominant = words > cjk
  for (const rule of FORMAT_RULES) {
    if (rule.scope === 'zh' && latinDominant) continue
    if (rule.scope === 'en' && !latinDominant) continue
    rule.pattern.lastIndex = 0
    const hits = whole.match(rule.pattern) ?? []
    rule.pattern.lastIndex = 0
    if (hits.length === 0) continue
    if (rule.needsVariety === true && new Set(hits).size < 2) continue
    push('format', 'low', 0, `${rule.note}（${Math.min(hits.length, 99)} 处）`, rule.fix, hits.slice(0, 3).join(' | '))
  }
  const tight = (whole.match(/[\u4e00-\u9fff]\d/g) ?? []).length
  const spaced = (whole.match(/[\u4e00-\u9fff] \d/g) ?? []).length
  if (tight > 0 && spaced > 0) {
    push('format', 'low', 0, `中文与数字间距不统一（紧排 ${tight} 处 / 留空 ${spaced} 处）`, '全文统一一种写法', '')
  }

  const drift = detectVariants(whole)
  for (const group of drift) {
    push('variant_drift', 'high', 0, `同一概念出现多种写法：${group.used.join(' / ')}`, `全文统一为「${group.preferred}」`, '')
  }

  const thousands = (whole.match(THOUSANDS) ?? []).length
  const plainBig = (whole.match(PLAIN_BIG) ?? []).length
  if (thousands > 0 && plainBig > 0) {
    push('number_style', 'medium', 0, '千分位写法不一致（1,000 与 100000 并存）', '全文统一使用千分位或统一不用', '')
  }
  const decimals = new Set([...whole.matchAll(DECIMALS)].map(m => m[1].replace(',', '.').split('.')[1]?.length ?? 0))
  if (decimals.size > 2) push('number_style', 'medium', 0, `小数位数不统一（出现 ${[...decimals].sort().join('/')} 位）`, '同一指标固定小数位，或统一有效数字', '')

  const totalSentences = prose.length
  const avg = unitList.length === 0 ? 0 : round(unitList.reduce((a, b) => a + b, 0) / unitList.length, 1)
  const sd = unitList.length > 1 ? round(Math.sqrt(unitList.reduce((sum, u) => sum + (u - avg) ** 2, 0) / (unitList.length - 1)), 1) : 0
  if (totalSentences >= 6 && avg > 4 && sd / avg < 0.22) {
    push('monotony', 'low', 0, `句长方差过小（均值 ${avg}，标准差 ${sd}）`, '长短句交替：把 2–3 个中句合并或拆出短句', '')
  }
  const dominant = topRepeats(openers)
  if (dominant.length > 0) {
    for (const item of dominant) push('repetitive_openers', 'low', 0, `句首「${item.word}」重复 ${item.count}/${openers.length} 次`, '变换句首：以结果/对象/条件开头', '')
  }
  const passiveShare = words > 30 ? round(passiveHits / Math.max(1, totalSentences), 2) : 0
  if (passiveShare > 0.45 && totalSentences >= 5) {
    push('passive_ratio', 'medium', 0, `被动结构密度 ${passiveShare}/句`, '方法与结果段落保留被动，讨论段落改主动', '')
  }

  const stats = {
    sentences: totalSentences,
    units: sentences.length,
    words,
    cjkChars: cjk,
    maskedSpans: spans.length,
    avgUnits: avg,
    maxUnits: unitList.length === 0 ? 0 : Math.max(...unitList),
    stdevUnits: sd,
    passiveShare,
    englishShare: words + cjk === 0 ? 0 : round(words / (words + cjk), 2),
  }
  // US grade readability battery on the Latin part — a dense methods section is a real,
  // fixable defect independent of any AI tell.
  const read = readability(sentences)
  if (read !== null) {
    stats.readability = read
    if (read.grade >= 18) push('readability', 'medium', 0, `英文可读性偏高（FK ${read.fkGrade} / Fog ${read.gunningFog} / SMOG ${read.smog} 年级，平均句长 ${read.avgSentenceLength} 词）`, '拆长句、减 3 音节以上抽象名词、用主动语态，把目标年级降到 14–16', '')
    else if (read.readingEase <= 30) push('readability', 'low', 0, `Flesch 阅读流畅度仅 ${read.readingEase}（<30 属极难），非母语读者吃力`, '短句化并替换术语堆叠', '')
  }
  // Structural drivers: explain WHY a grade is high with executable targets.
  const syntax = syntaxComplexity(sentences)
  stats.syntax = syntax
  if (syntax.maxNesting >= 3 || syntax.avgNounPhraseWords >= 4) {
    push('syntax_nesting', 'low', 0,
      `句法嵌套偏深（最深 ${syntax.maxNesting} 层从句，名词短语平均 ${syntax.avgNounPhraseWords} 词）${syntax.drivers.length ? `：${syntax.drivers.join('；')}` : ''}`,
      syntax.maxNesting >= 3
        ? '把多层从句拆成独立句；把 which/that 从句改成短断言'
        : '把「the A of B of C」式名词堆叠拆成动词句或分条陈述', '')
  }
  const weighted = issues.reduce((sum, issue) => sum + (SEVERITY_WEIGHT[issue.severity] ?? 1), 0)
  const per40 = Math.max(1, (words + cjk) / 40)
  // Normalise by the more generous of the two scales (length vs sentence count),
  // otherwise a two-sentence paragraph saturates at the floor and the before/after
  // comparison loses all resolution. The square root keeps a clean page near 100
  // while a dense one still falls quickly.
  const density = weighted / Math.max(per40, Math.max(1, unitList.length))
  const score = Math.max(5, Math.min(100, Math.round(100 - 22 * Math.sqrt(density))))

  const ordered = issues.sort((a, b) => rank(b.severity) - rank(a.severity) || a.sentence - b.sentence)
  return {
    lang: stats.englishShare > 0.75 ? 'en' : stats.englishShare < 0.3 ? 'zh' : 'mixed',
    stats,
    score,
    counters,
    issues: ordered.slice(0, issueLimit),
    omitted: Math.max(0, ordered.length - issueLimit),
    note: ordered.length === 0
      ? '未命中内置规则；仍需人工核对逻辑衔接与术语准确。'
      : `启发式评分 ${score}/100（仅用于同一稿件改写前后对比）。`,
  }
}

/** Rank helper for severity sorting. */
function rank(severity) {
  return severity === 'high' ? 2 : severity === 'medium' ? 1 : 0
}

/** First content word of a sentence, lowercased, skipping punctuation. */
function firstContentWord(body) {
  const match = tokens(body)[0]
  if (match === undefined || STOPWORDS.has(match)) return undefined
  return match.length > 14 ? match.slice(0, 14) : match
}

/** Words opening more than a third of the sentences (minimum three hits). */
function topRepeats(list) {
  if (list.length < 5) return []
  const bag = new Map()
  for (const word of list) bag.set(word, (bag.get(word) ?? 0) + 1)
  return [...bag.entries()]
    .filter(([, count]) => count >= 3 && count / list.length >= 0.34)
    .map(([word, count]) => ({ word, count }))
    .slice(0, 3)
}

/**
 * Report concept groups written more than one way.
 * @param {string} text - masked full text.
 * @returns {Array<{ used: string[], preferred: string }>} drift rows.
 */
export function detectVariants(text) {
  const lower = text.toLowerCase()
  const out = []
  for (const group of VARIANT_GROUPS) {
    const used = group.filter(term => lower.includes(term.toLowerCase()) || text.includes(term))
    if (used.length >= 2) out.push({ used, preferred: group[0] })
  }
  return out
}

/** Sentence lookup for excerpt rendering. */
function sentenceTextOf(sentences, index) {
  return sentences.find(entry => entry.index === index)?.text ?? ''
}

/** Positive integer fallback. */
function positive(value, fallback) {
  return Number.isFinite(value) && Number(value) > 0 ? Math.floor(Number(value)) : fallback
}

/** Round helper. */
function round(value, digits) {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}
