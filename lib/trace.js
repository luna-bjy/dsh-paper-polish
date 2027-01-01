/**
 * AI-trace assessment: how templated does this prose look, and which exact
 * sentences carry the fingerprint. Everything here is a machine-visibility signal —
 * symmetrical rhythm, connector-opened sentences, vocabulary the model loves, empty
 * intensifiers, repeated n-grams, claims without numbers — scored per sentence so a
 * human can rewrite the worst lines instead of regenerating the whole section.
 *
 * It never rewrites. A high score is not proof of machine text; it is a list of the
 * places a reviewer would suspect it.
 * @module
 */

import { maskProtected, splitSentences, counts, syllables, extractNumbers } from './text.js'

/** Phrases a model reaches for far more often than a human author does. */
const LEXICAL = [
  ['has garnered (?:significant |considerable )?attention', 3, '客套开场'],
  ['plays? (?:a|an) (?:crucial|vital|pivotal|key|important) role', 3, '万能谓语'],
  ['it is (?:worth noting|important to note|crucial to note)', 3, '引导语空洞'],
  ['in (?:conclusion|summary|addition)', 2, '段末套话'],
  ['(?:moreover|furthermore|additionally|notably)\\b', 2, '连接词开头'],
  ['a (?:wide|broad|comprehensive) (?:range|review|analysis) of', 2, '泛化量词'],
  ['\\bdelve(?:s|d|ing)?\\b', 3, '模型偏好动词'],
  ['\\bleverag(?:e|es|ed|ing)\\b', 2, '填充式强调'],
  ['seamless(?:ly)?|robust|scalable|cutting-edge|state-of-the-art', 2, '营销形容词'],
  ['\\bnovel\\b', 1, '自封新颖'],
  ['\\bunderscor(?:e|es|ing)\\b|\\bhighlight(?:s|ing)? (?:the|this)', 1, '万能收束'],
  ['\\bnot only\\b[\\s\\S]{0,80}\\bbut also\\b', 2, '排比腔'],
  ['随着.{0,20}(?:的)?(?:不断|日益|快速)(?:发展|普及|增长)', 3, '中式开场模板'],
  ['值(?:得|的)注意(?:的|的是|性是)', 3, '引导语空洞'],
  ['众所周知', 2, '需证据支撑'],
  ['综上所述|总而言之|由此可[见知]', 2, '段末套话'],
  ['不难发现|显而易[见]|显然', 2, '跳过论证'],
  ['具(?:有|备)重要(?:的)?(?:理论|实际|现实)?意义', 3, '空转评价'],
  ['奠定(?:了)?(?:坚实|良好|重要)?(?:的)?基础', 3, '展望套话'],
  ['(?:不?断|日益)满足.{0,16}需求', 2, '需求模板'],
  ['(?:通过|借助).{0,30}(?:实现|达到)了.{0,20}(?:提升|优化|提高)', 2, '无主语过程句'],
  ['充(?:分|份)(?:利用|发挥|体现)', 1, '程度填充'],
  ['(?:高效|稳定|可靠|灵活|智能)(?:地)?(?:地)?(?:完成|处理|支持|适应)', 2, '形容词堆叠'],
]

/** Openers that make a paragraph read like a template. */
const LATIN_OPENERS = /^(?:the |this |these |it |we |in |for |by |with |however|moreover|furthermore|additionally|notably)/i
const CJK_OPENERS = /^(?:本文|我们|通过|针对|为了|随着|因此|此外|首先|其次|最后|综上)/

/**
 * Turn one project-supplied buzzword into the same `[pattern, weight, label]`
 * triple the built-in list uses. Words are escaped literally (a project list is
 * not a regex dialect); ASCII edges get word boundaries so `AI` does not fire
 * inside `rain`. This is how `.polishrc` `words.buzzwords` reaches the detector.
 */
function buzzwordEntries(raw) {
  const replaced = !Array.isArray(raw) && Array.isArray(raw?.replace)
  const list = Array.isArray(raw) ? raw : replaced ? raw.replace : Array.isArray(raw?.extend) ? raw.extend : []
  return list.map(word => String(word ?? '').trim()).filter(Boolean).map(word => {
    const core = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const left = /^[A-Za-z0-9]/.test(word) ? '\\b' : ''
    const right = /[A-Za-z0-9]$/.test(word) ? '\\b' : ''
    return [`${left}${core}${right}`, 2, word]
  })
}

/**
 * Resolve the lexical list a run should use.
 * @param {string[]|{extend?: string[], replace?: string[]}|undefined} option - `words.buzzwords` from `.polishrc`.
 * @returns {Array<[string, number, string]>} built-in list, optionally extended or replaced.
 */
export function traceLexical(option) {
  if (option === undefined || option === null) return LEXICAL
  const replaced = !Array.isArray(option) && Array.isArray(option.replace)
  return replaced ? buzzwordEntries(option) : [...LEXICAL, ...buzzwordEntries(option)]
}

/**
 * Score the AI flavour of a passage, sentence by sentence.
 * @param {string} text - manuscript excerpt.
 * @param {{ limit?: number, threshold?: number, buzzwords?: string[]|{extend?: string[], replace?: string[]} }} [options] - `threshold` marks a sentence risky (default 6); `buzzwords` optionally extends or replaces the model-favourite vocabulary with project terms.
 * @returns {{ score: number, verdict: string, stats: object, signals: object[], sentences: object[], hotspots: object[], omitted: number, note: string }} the assessment.
 */
export function traceScore(text, options = {}) {
  const source = String(text ?? '')
  const limit = positive(options.limit, 40)
  const threshold = positive(options.threshold, 6)
  const lexical = traceLexical(options.buzzwords)
  const { text: masked } = maskProtected(source)
  const units = splitSentences(masked).filter(entry => entry.kind === 'sentence')
  if (units.length === 0) {
    return { score: 0, verdict: 'clean', stats: { sentences: 0, words: 0 }, signals: [], sentences: [], hotspots: [], omitted: 0, note: '没有可评估的句子。' }
  }

  // Compile the lexical matchers once per call. Previously the rows loop built a
  // fresh RegExp for every sentence × every entry (thousands per document).
  const lexicalMatchers = lexical.map(([pattern, weight, label]) => [new RegExp(pattern, 'i'), weight, label])
  const lineMap = buildLineMap(source)
  const lexHits = new Map()
  const rows = units.map((entry, index) => {
    const flags = []
    let risk = 0
    const sentence = entry.text
    for (const [re, weight, label] of lexicalMatchers) {
      if (re.test(sentence)) {
        risk += weight
        flags.push(label)
        lexHits.set(label, (lexHits.get(label) ?? 0) + 1)
      }
    }
    if (LATIN_OPENERS.test(sentence) || CJK_OPENERS.test(sentence)) {
      risk += 1
      flags.push('连接/指代开头')
    }
    const stat = counts(sentence)
    if (stat.units > 46) {
      risk += 2
      flags.push('长句堆叠')
    }
    // The cheap keyword test runs first: only a sentence that actually carries an
    // evaluation word needs the numeric-token extraction behind it.
    if (/提升|改善|提高|优化|显著|大幅|effective|improve|enhance|significan/i.test(sentence) && extractNumbers(sentence).length === 0) {
      risk += 3
      flags.push('评价无数据')
    }
    if (/(?:,|\u3001)[^,，]{2,24}(?:,|\u3001)[^,，]{2,24}(?:和|与|以及|,| and )[^,，]{2,24}/.test(sentence)) {
      risk += 1
      flags.push('三项排比')
    }
    return {
      index: index + 1,
      line: lineAt(lineMap, entry.start),
      risk,
      flags: [...new Set(flags)],
      words: stat.words,
      chars: stat.cjk,
      text: sentence.slice(0, 220),
    }
  })

  // Rhythm: sentences of nearly identical length read as machine cadence.
  const lengths = rows.map(row => Math.max(1, row.words + row.chars / 2))
  const mean = lengths.reduce((a, b) => a + b, 0) / lengths.length
  const variance = lengths.reduce((total, value) => total + (value - mean) ** 2, 0) / lengths.length
  const cv = mean === 0 ? 0 : Math.sqrt(variance) / mean
  const rhythmRisk = cv < 0.28 && rows.length >= 4 ? 3 : cv < 0.4 && rows.length >= 4 ? 1 : 0
  if (rhythmRisk > 0) {
    rows.forEach(row => {
      row.risk += rhythmRisk
      row.flags = [...new Set([...row.flags, '句长过于均匀'])]
    })
  }

  // Repeated openers and repeated n-grams.
  const openers = new Map()
  for (const row of rows) {
    const key = row.text.replace(/^[\s"'（(【]+/, '').split(/[\s，,。;；]/)[0].toLowerCase().slice(0, 12)
    if (key.length > 1) openers.set(key, (openers.get(key) ?? 0) + 1)
  }
  const repeatedOpeners = [...openers].filter(([, count]) => count >= 3).map(([word, count]) => ({ word, count }))
  const grams = repeatedGrams(rows.map(row => row.text))

  for (const row of rows) {
    if (grams.some(gram => row.text.toLowerCase().includes(gram.gram))) {
      row.risk += 2
      row.flags = [...new Set([...row.flags, '重复短语'])]
    }
  }
  if (repeatedOpeners.length > 0) {
    rows.forEach(row => {
      const head = row.text.replace(/^[\s"'（(【]+/, '').split(/[\s，,。;；]/)[0].toLowerCase().slice(0, 12)
      if (repeatedOpeners.some(item => item.word === head)) {
        row.risk += 1
        row.flags = [...new Set([...row.flags, '句首重复'])]
      }
    })
  }

  const risky = rows.filter(row => row.risk >= threshold)
  const heavy = rows.filter(row => row.risk >= threshold + 4)
  const density = rows.length === 0 ? 0 : risky.length / rows.length
  const lexicalDensity = [...lexHits.values()].reduce((a, b) => a + b, 0) / rows.length
  const score = Math.max(0, Math.min(100, Math.round(
    density * 55
    + Math.min(20, lexicalDensity * 7)
    + Math.min(12, heavy.length * 4)
    + (rhythmRisk > 0 ? 8 : 0)
    + Math.min(10, grams.length * 3)
    + Math.min(8, repeatedOpeners.length * 3),
  )))
  const verdict = score >= 60 ? 'high' : score >= 32 ? 'medium' : 'low'

  return {
    score,
    verdict,
    stats: {
      sentences: rows.length,
      risky: risky.length,
      heavy: heavy.length,
      riskyRatio: Math.round(density * 100) / 100,
      lengthCV: Math.round(cv * 100) / 100,
      avgWords: Math.round(mean * 10) / 10,
      repeatedOpeners: repeatedOpeners.length,
      repeatedPhrases: grams.length,
    },
    signals: [...lexHits].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count),
    sentences: rows.map(row => ({ index: row.index, line: row.line, risk: row.risk, flags: row.flags, excerpt: clip(row.text) })),
    hotspots: risky.slice(0, limit).map(row => ({ index: row.index, line: row.line, risk: row.risk, flags: row.flags, text: row.text })),
    omitted: Math.max(0, risky.length - limit),
    note: verdict === 'high'
      ? '模板化风险高：按 hotspots 逐句人工重写，别整段再生成。'
      : verdict === 'medium'
        ? '有若干机器腔句子，改高亮处即可。'
        : '句式与用词接近人写。',
  }
}

/** Build a character-offset → line index map once. */
function buildLineMap(source) {
  const starts = [0]
  for (let i = 0; i < source.length; i++) if (source[i] === '\n') starts.push(i + 1)
  return starts
}

/** Binary-search the one-based line of an offset. */
function lineAt(starts, offset) {
  let low = 0
  let high = starts.length - 1
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (starts[mid] <= offset) low = mid
    else high = mid - 1
  }
  return low + 1
}

/** Repeated word runs of length ≥3 appearing three or more times. */
function repeatedGrams(sentences) {
  const seen = new Map()
  const STOP = /^(?:the|and|of|to|in|is|are|for|with|that|this|我们|本文|通过|可以)$/
  for (const sentence of sentences) {
    const words = String(sentence).toLowerCase().match(/[a-z]{3,}|[\u4e00-\u9fff]{2,}/g) ?? []
    // Tokens are either >=3 lowercase Latin letters or >=2 CJK ideographs, so the
    // old "length < 3 and not CJK" guard could never be true; the STOP pair test
    // and the trigram key are unchanged, only built without slice/join temporaries.
    for (let i = 0; i + 3 <= words.length; i++) {
      if (STOP.test(words[i]) && STOP.test(words[i + 1])) continue
      const gram = `${words[i]} ${words[i + 1]} ${words[i + 2]}`
      seen.set(gram, (seen.get(gram) ?? 0) + 1)
    }
  }
  return [...seen].filter(([, count]) => count >= 3).map(([gram, count]) => ({ gram, count })).slice(0, 12)
}

function clip(value, size = 100) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  return text.length > size ? `${text.slice(0, size)}…` : text
}

function positive(value, fallback) {
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? Math.floor(num) : fallback
}

/** Exposed for tests and future weighting. */
export const TRACE_LEXICAL = LEXICAL.map(([pattern, weight, label]) => ({ pattern, weight, label }))
export const TRACE_SYLLABLES = syllables
