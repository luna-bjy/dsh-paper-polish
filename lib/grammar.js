/**
 * Deterministic English grammar & usage checker: a zero-token, offline pass over
 * the mistakes rule-based linters catch without a parser — article choice
 * (a/an), doubled words, the classic confusables (its/it's, their/there,
 * then/than, affect/effect, lead/led, comprise/consist), Chinglish collocations
 * (discuss about, emphasize on, although … but), punctuation spacing, proper-noun
 * casing, wordy phrases, unit form, and British/American mixing.
 *
 * The rule inventory is grounded in write-good (`illusion`, `weasel`, `tooWordy`),
 * Academic-Writing-Check (passive/dups/weasel/abbr/typography), proselint
 * (`misc.*`, `redundancy.*`), and the TeXtidote style family — but implemented
 * with hand-written, high-precision patterns instead of a full grammar engine.
 *
 * Deliberately NOT attempted: subject-verb agreement in general, tense, and
 * spelling. Those need a lexicon or a parser; guessing would produce the kind of
 * false positives that teach users to ignore the report.
 *
 * Pure functions, no I/O, JSON-lossless returns.
 * @module
 */

/* --------------------------------------------------------------- helpers */

function lineStarts(source) {
  const starts = [0]
  for (let i = 0; i < source.length; i++) if (source[i] === '\n') starts.push(i + 1)
  return starts
}
function lineOf(starts, offset) {
  let low = 0
  let high = starts.length - 1
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (starts[mid] <= offset) low = mid
    else high = mid - 1
  }
  return low + 1
}

/** Blank maths/code/URLs with spaces, keeping length and newlines intact. */
function blankProtected(source) {
  const patterns = [
    /```[\s\S]{0,20000}?```/g,
    /\$\$[\s\S]{0,8000}?\$\$/g,
    /\\\[[\s\S]{0,8000}?\\\]/g,
    /\\\([\s\S]{0,2000}?\\\)/g,
    /\$[^$\n]{1,600}\$/g,
    /`[^`\n]{1,400}`/g,
    /(?:https?|ftp):\/\/[^\s<>"'）】]+/g,
    /\\begin\{(equation\*?|align\*?|gather\*?|multline\*?|eqnarray\*?|split|aligned|matrix|pmatrix|bmatrix|vmatrix|cases)\}[\s\S]*?\\end\{\1\}/g,
  ]
  let out = String(source ?? '')
  for (const re of patterns) out = out.replace(re, m => m.replace(/[^\n]/g, ' '))
  return out
}

/** True when the offset sits inside a LaTeX brace group (cite keys, labels). */
function insideBraces(text, index) {
  const open = text.lastIndexOf('{', index)
  const close = text.lastIndexOf('}', index)
  return open > close
}

/* --------------------------------------------------------------- lexicon */

/** Words spelled with a consonant letter but a vowel sound (an + these). */
const VOWEL_SOUND = new Set([
  'hour', 'hourly', 'honest', 'honesty', 'honor', 'honour', 'honorary', 'heir',
])
/** Words spelled with a vowel letter but a consonant sound (a + these): the
 *  /juː/ family (university, European, ubiquitous, eulogy) and the /w/ family
 *  (one, once, U-turn). All lowercase — articleFor() lowercases before lookup. */
const CONSONANT_SOUND = new Set([
  'university', 'universal', 'unique', 'uniform', 'union', 'unit', 'united', 'unity',
  'universe', 'unison', 'unify', 'unicorn', 'user', 'useful', 'usual', 'usually',
  'usage', 'utility', 'utilize', 'utile', 'ukulele', 'ufo', 'usb',
  'european', 'euro', 'eulogy', 'euphemism', 'ubiquitous', 'ubiquity', 'unanimous',
  'one', 'once', 'u-turn',
])

/** Words that can follow a bare variable "a" but never an article ("a and b"). */
const NOT_AFTER_ARTICLE = new Set([
  'and', 'or', 'nor', 'but', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'has', 'have', 'had',
  'do', 'does', 'did', 'can', 'could', 'may', 'might', 'must', 'will', 'would', 'shall', 'should',
  'not', 'to', 'of', 'in', 'on', 'at', 'by', 'for', 'with', 'from', 'as', 'that', 'which', 'who',
  'then', 'than', 'if', 'so', 'equals', 'equal', 'denote', 'denotes', 'represent', 'represents',
  'satisfy', 'satisfies', 'implies', 'imply', 'where', 'when', 'while', 'such', 'this', 'these',
  'those', 'it', 'its', 'we', 'they', 'he', 'she', 'i', 'you',
])
/** Letter names that start with a vowel sound (an MRI, an LED, an SQL). */
const VOWEL_LETTERS = new Set(['A', 'E', 'F', 'H', 'I', 'L', 'M', 'N', 'O', 'R', 'S', 'X'])
/** Numbers whose spoken form starts with a vowel sound (an 8-core, an 11-point). */
const VOWEL_NUMBERS = /^(?:8|11|18|8\d|11\d)$/

/** Spelling variants that must not be mixed inside one manuscript. */
const VARIANT_PAIRS = [
  ['analyse', 'analyze'], ['colour', 'color'], ['modelling', 'modeling'],
  ['behaviour', 'behavior'], ['optimise', 'optimize'], ['organisation', 'organization'],
  ['centre', 'center'], ['labelled', 'labeled'], ['generalise', 'generalize'],
]

/** Brand and tool names Chinese authors commonly lowercase. */
const PROPER_NOUNS = [
  ['github', 'GitHub'], ['latex', 'LaTeX'], ['python', 'Python'], ['matlab', 'MATLAB'],
  ['javascript', 'JavaScript'], ['pytorch', 'PyTorch'], ['tensorflow', 'TensorFlow'],
  ['numpy', 'NumPy'], ['opencv', 'OpenCV'], ['cuda', 'CUDA'], ['linux', 'Linux'],
  ['windows', 'Windows'], ['wordpress', 'WordPress'], ['jquery', 'jQuery'],
]

/** Wordy phrases worth one advisory each (write-good `tooWordy`, proselint). */
const WORDY = [
  ['in order to', 'to'],
  ['due to the fact that', 'because'],
  ['a large number of', 'many'],
  ['in spite of the fact that', 'although'],
  ['it is worth noting that', '(delete the frame)'],
  ['as a matter of fact', '(delete)'],
  ['in the event that', 'if'],
  ['prior to', 'before'],
  ['subsequent to', 'after'],
  ['with regard to', 'about'],
  ['a majority of', 'most'],
  ['at this point in time', 'now'],
]

/* ----------------------------------------------------------------- rules */

/**
 * `u` is the one vowel letter whose sound cannot be read off the spelling. A handful
 * of shapes decide it reliably; anything else stays unjudged, because telling an
 * author to write "an unified" is worse than saying nothing.
 */
const U_AS_YODH = /^(?:uni|use|user|uses|using|usab|usua|usin|ute|utens|util|ukulele|ubiqu|unanim)/i
const U_AS_SHORT = /^(?:un(?:able|able|happy|certain|clean|cut|cert|usually|expected|intended|realistic|conditional|limited|bounded|safe|even|likely|fit|used)|up(?:on)?|us\b|u(?:gly|lcer|ltim|ltra|ncle|mbrella|mpire|rn)|urge|ub\b)/i

function articleFor(word) {
  const raw = String(word ?? '')
  if (raw === '') return null
  // A hyphenated compound takes the article of its head word: hour-long → hour,
  // one-sided → one, user-friendly → user, 8-core → 8.
  const head = raw.split('-')[0] || raw
  if (/^\d/.test(head)) return VOWEL_NUMBERS.test(head.match(/^\d+/)[0]) ? 'an' : 'a'
  // Acronyms (MRI, LEDs, GPUs, APIs) are read letter by letter.
  if (/^[A-Z]{2,6}s?$/.test(head)) return VOWEL_LETTERS.has(head[0]) ? 'an' : 'a'
  const lower = head.toLowerCase()
  if (CONSONANT_SOUND.has(lower)) return 'a'
  if (VOWEL_SOUND.has(lower)) return 'an'
  // Decide `u` by shape, and refuse to guess when the shape is unfamiliar.
  if (lower.startsWith('u')) {
    if (U_AS_YODH.test(lower)) return 'a'
    if (U_AS_SHORT.test(lower)) return 'an'
    return null
  }
  // Single-letter heads are read by letter name: an X-ray, an e-mail, a U-turn.
  if (/^[a-z]$/.test(lower)) return VOWEL_LETTERS.has(lower.toUpperCase()) ? 'an' : 'a'
  return /^[aeiou]/.test(lower) ? 'an' : 'a'
}

/** Split into sentences with offsets, skipping blanked (math/code) spans. */
function sentences(text) {
  const out = []
  for (const m of text.matchAll(/[^.!?\n]+[.!?]?/g)) {
    const body = m[0].trim()
    if (body.length === 0) continue
    out.push({ text: body, start: m.index + m[0].indexOf(body) })
  }
  return out
}

/**
 * Check one manuscript for rule-based English usage errors.
 * @param {string} source - raw text (LaTeX/Markdown tolerated; maths is blanked).
 * @param {{ limit?: number }} [options] - `limit` caps returned findings (default 80).
 * @returns {object} `{ ok, verdict, lang, stats, findings, note }` — JSON-lossless.
 */
export function checkGrammar(source, options = {}) {
  const src = String(source ?? '')
  const limit = Number.isFinite(Number(options.limit)) && Number(options.limit) > 0
    ? Math.floor(Number(options.limit)) : 80
  const starts = lineStarts(src)
  const text = blankProtected(src)
  const findings = []
  const counts = {}

  const add = (id, severity, index, { excerpt, message, fix }) => {
    counts[id] = (counts[id] ?? 0) + 1
    findings.push({
      id,
      severity,
      line: index >= 0 ? lineOf(starts, index) : 0,
      excerpt: String(excerpt ?? '').replace(/\s+/g, ' ').trim().slice(0, 96),
      message,
      fix,
    })
  }
  const window = (index, size = 48) => src.slice(Math.max(0, index - 8), Math.min(src.length, index + size))

  // ---- 1. doubled words (write-good illusion) ----------------------------
  for (const m of text.matchAll(/\b([A-Za-z]{2,})\s+\1\b/gi)) {
    const word = m[1].toLowerCase()
    if (word === 'had' || word === 'that') continue
    add('doubled_word', 'warn', m.index, {
      excerpt: m[0],
      message: `重复词「${m[1]} ${m[1]}」。`,
      fix: `删掉一个「${m[1]}」。`,
    })
  }

  // ---- 2. article a/an ---------------------------------------------------
  for (const m of text.matchAll(/\b(a|an)\s+([A-Za-z0-9][A-Za-z0-9-]*)/gi)) {
    const actual = m[1].toLowerCase()
    const word = m[2]
    if (/^(?:historic|historical|hotel|hero)$/i.test(word)) continue
    // A lowercase function word after "a" marks the letter as a variable ("a and b").
    if (word === word.toLowerCase() && NOT_AFTER_ARTICLE.has(word)) continue
    const expected = articleFor(word)
    if (expected === null || expected === actual) continue
    add('article_choice', 'warn', m.index, {
      excerpt: m[0],
      message: `冠词用错：「${m[1]} ${word}」应为「${expected} ${word}」。`,
      fix: `改为 ${expected} ${word}`,
    })
  }

  // ---- 3. confusables ----------------------------------------------------
  const CONFUSABLES = [
    ['its_it_is', /\bits\s+(?:a|an|not|been|going|also|just|important|clear|possible|necessary|worth)\b/gi,
      '「its」是物主代词；这里需要「it’s」(it is)。', '改为 it’s'],
    ['its_it_is', /\bit's\s+(?:own|use|effect|impact|result|value|role|name|purpose|ability|performance|accuracy)\b/gi,
      '「it’s」= it is；这里需要物主代词「its」。', '改为 its'],
    ['their_there', /\bthere\s+(?:own|results?|method|model|work|study|approach|data|performance)\b/gi,
      '「there」是地点词；这里需要物主代词「their」。', '改为 their'],
    ['their_there', /\btheir\s+(?:is|are|was|were|has|have)\b/gi,
      '「their」是物主代词；这里需要「there is/are」。', '改为 there'],
    ['their_there', /\bthey're\s+(?:own|results?|method|model|data)\b/gi,
      '「they’re」= they are；这里需要「their」。', '改为 their'],
    ['then_than', /\b(?:more|less|greater|fewer|better|worse|other|rather|larger|smaller|higher|lower|faster|slower)\s+then\b/gi,
      '比较级后应用「than」，不是「then」。', '改为 than'],
    ['affect_effect', /\baffect\s+(?:on|of)\b/gi,
      '「affect」是动词；名词搭配是「effect on/of」。', '改为 effect'],
    ['affect_effect', /\b(?:an?|the)\s+affect\b/gi,
      '名词是「effect」；「affect」只作动词。', '改为 effect'],
    ['lead_led', /\b(?:has|have|had|was|were|is|are)\s+lead\s+to\b/gi,
      '完成时/被动里应用过去分词「led」。', '改为 led'],
    ['comprise_of', /\b(?:is|are|was|were)\s+comprised\s+of\b/gi,
      '「comprised of」被多数期刊判错：用 comprises 或 is composed of。', '改为 comprises / is composed of'],
    ['comprise_of', /\bcomprises\s+of\b/gi,
      '「comprises」后面不加 of。', '改为 comprises'],
    ['consist_of', /\b(?:is|are|was|were)\s+consisted\s+of\b/gi,
      '「consist of」不用被动。', '改为 consists of'],
    ['discuss_about', /\bdiscuss(?:es|ed|ing)?\s+about\b/gi,
      'discuss 是及物动词，不加 about。', '删掉 about'],
    ['emphasize_on', /\bemphasi[sz]e[sd]?\s+on\b/gi,
      '动词 emphasize 后面不加 on（名词 emphasis on 才可以）。', '删掉 on'],
    ['able_to_can', /\bcan\s+(?:be\s+)?able\s+to\b/gi,
      'can 与 be able to 重复。', '二选一：can 或 is able to'],
    ['despite_of', /\b(?:in\s+)?despite\s+of\b/gi,
      '「despite」后面不加 of。', '改为 despite'],
    ['reason_because', /\bthe reason\b[^.]{0,40}\bis because\b/gi,
      '「the reason is because」冗余。', '改为 the reason is that'],
    ['alot', /\balot\b/gi,
      '「alot」不是单词。', '改为 a lot'],
    ['loose_lose', /\bloose\s+(?:the|weight|accuracy|performance|precision)\b/gi,
      '「loose」是形容词；动词是「lose」。', '改为 lose'],
    ['criteria_singular', /\b(?:a|an|one)\s+(?:criteria|phenomena)\b/gi,
      'criteria/phenomena 是复数，单数是 criterion/phenomenon。', '改为 criterion / phenomenon'],
    ['less_fewer', /\bless\s+(?:students|samples|errors|papers|models|parameters|experiments|cases|points|people|participants|images|features)\b/gi,
      '可数名词复数前用 fewer，不用 less。', '改为 fewer'],
    ['amount_number', /\bamount\s+of\s+(?:students|samples|errors|papers|models|parameters|experiments|cases|points|people|participants|images|features)\b/gi,
      '可数名词用 number of，不用 amount of。', '改为 number of'],
    ['et_al_comma', /,\s+et\s+al\b/gi,
      '「et al.」前不加逗号。', '改为 Smith et al.'],
  ]
  for (const [id, re, message, fix] of CONFUSABLES) {
    for (const m of text.matchAll(re)) {
      if (insideBraces(text, m.index)) continue
      add(id, 'warn', m.index, { excerpt: window(m.index), message, fix })
    }
  }

  // ---- 4. sentence-level Chinglish frames --------------------------------
  for (const s of sentences(text)) {
    if (/\b(?:although|though)\b/i.test(s.text) && /\bbut\b/i.test(s.text)) {
      add('although_but', 'warn', s.start, {
        excerpt: s.text, message: 'although 与 but 不能同句并用。', fix: '保留 although，删掉 but（或反之）。',
      })
    }
    if (/\bbecause\b/i.test(s.text) && /(?:^|[,;]\s*)so\b/i.test(s.text)) {
      add('because_so', 'warn', s.start, {
        excerpt: s.text, message: 'because 与 so 不能同句并用。', fix: '保留 because，删掉 so。',
      })
    }
    if (/\baccording to\b[^.]{0,60},\s*(?:it|this|the\s+\w+)\s+(?:shows?|indicates?|suggests?|reveals?)\b/i.test(s.text)) {
      add('according_to_show', 'info', s.start, {
        excerpt: s.text, message: '「According to X, it shows…」句式冗余。', fix: '直接写 X shows …',
      })
    }
  }

  // ---- 5. punctuation spacing --------------------------------------------
  for (const m of text.matchAll(/([.,;:])(?=[A-Za-z])/g)) {
    const index = m.index
    if (m[1] === '.' && /\d$/.test(text.slice(Math.max(0, index - 1), index))) continue
    const before = text.slice(Math.max(0, index - 8), index)
    if (/(?:e\.g|i\.e|et al|vs|Fig|Eq|No|Dr|Mr|Ms|Mrs|Prof|Ref|Sec|cf|al|resp)$/i.test(before)) continue
    // first dot inside "e.g." / "i.e." / initials: a letter, a dot, a letter
    if (/^[A-Za-z]\.[A-Za-z]/.test(text.slice(Math.max(0, index - 1), index + 2))) continue
    if (/^[A-Z]$/.test(text.slice(Math.max(0, index - 1), index))) continue
    if (insideBraces(text, index)) continue
    add('missing_space_after_punct', 'warn', index, {
      excerpt: window(index), message: `标点「${m[1]}」后缺空格。`, fix: '补一个空格（LaTeX 键名内部除外）。',
    })
  }
  for (const m of text.matchAll(/[A-Za-z]{3,}\s+[.,;:]/g)) {
    if (insideBraces(text, m.index)) continue
    add('space_before_punct', 'info', m.index, {
      excerpt: m[0], message: '标点前多了空格。', fix: '删掉标点前的空格。',
    })
  }

  // ---- 6. pronoun i / proper nouns ---------------------------------------
  for (const m of text.matchAll(/(?<![A-Za-z.])i(?![A-Za-z.])/g)) {
    add('lowercase_i', 'warn', m.index, {
      excerpt: window(m.index), message: '英文第一人称代词「i」应大写。', fix: '改为 I',
    })
  }
  for (const [lower, proper] of PROPER_NOUNS) {
    // "windows" is an ordinary noun (sliding windows, time windows); only the OS
    // name — "Microsoft windows", "windows 10" — is a proper noun.
    const re = lower === 'windows'
      ? /(?<=\bmicrosoft\s)windows\b|\bwindows(?=\s+(?:10|11|8|7|xp|vista|server|os\b|operating|system|platform|\d))/gi
      : new RegExp(`\\b${lower}\\b`, 'gi')
    for (const m of text.matchAll(re)) {
      if (m[0] === proper) continue
      if (insideBraces(text, m.index)) continue
      add('proper_noun_case', 'info', m.index, {
        excerpt: window(m.index), message: `专名大小写：「${m[0]}」应写作「${proper}」。`, fix: `改为 ${proper}`,
      })
    }
  }

  // ---- 7. British / American mixing --------------------------------------
  const variants = []
  for (const [brit, amer] of VARIANT_PAIRS) {
    const hasBrit = new RegExp(`\\b${brit}\\b`, 'i').test(text)
    const hasAmer = new RegExp(`\\b${amer}\\b`, 'i').test(text)
    if (hasBrit && hasAmer) variants.push(`${brit}/${amer}`)
  }
  if (variants.length > 0) {
    add('variant_mixing', 'info', 0, {
      excerpt: '', message: `英式/美式拼写混用：${variants.join('、')}。`, fix: '全文统一一种拼写体系。',
    })
  }

  // ---- 8. wordy phrases ---------------------------------------------------
  for (const [phrase, replacement] of WORDY) {
    const re = new RegExp(`\\b${phrase.replace(/ /g, '\\s+')}\\b`, 'gi')
    let first = -1
    let count = 0
    for (const m of text.matchAll(re)) {
      if (first < 0) first = m.index
      count += 1
    }
    if (count > 0) {
      add('wordy_phrase', 'info', first, {
        excerpt: phrase, message: `冗词短语「${phrase}」出现 ${count} 次。`, fix: `改为 ${replacement}`,
      })
    }
  }

  // ---- 9. unit formatting -------------------------------------------------
  // Horizontal whitespace only: a number at the end of a line followed by a
  // LaTeX comment ("90\n% note") is not a spaced percent sign.
  for (const m of text.matchAll(/\d[ \t\u00a0]+%/g)) {
    add('unit_space', 'info', m.index, {
      excerpt: m[0], message: '百分号前多了空格。', fix: '写成 91.4%',
    })
  }
  for (const m of text.matchAll(/\b\d+\s+(kgs|mins|hrs|secs|lbs)\b/gi)) {
    add('unit_plural', 'info', m.index, {
      excerpt: m[0], message: `单位「${m[1]}」不用复数。`, fix: `改为 ${m[1].replace(/s$/, '')}`,
    })
  }

  /* ------------------------------------------------------------ verdict */

  const warns = findings.filter(f => f.severity === 'warn')
  const infos = findings.filter(f => f.severity === 'info')
  const verdict = warns.length > 0 ? 'warn' : 'pass'
  const rank = { warn: 0, info: 1 }
  const sorted = findings.sort((a, b) => (rank[a.severity] - rank[b.severity]) || (a.line - b.line))
  const shown = sorted.slice(0, limit)
  const rules = Object.keys(counts).sort()

  const note = findings.length === 0
    ? '未命中任何规则：冠词、易混词、搭配、标点与专名大小写均未发现问题。'
    : `命中 ${findings.length} 处（${warns.length} warn / ${infos.length} info），覆盖 ${rules.length} 类规则。`

  return {
    ok: true,
    verdict,
    lang: 'en',
    stats: {
      findings: { warn: warns.length, info: infos.length },
      rules,
      byRule: counts,
      words: (text.match(/[A-Za-z][A-Za-z'-]*/g) ?? []).length,
    },
    findings: shown,
    ...(sorted.length > limit ? { omitted: sorted.length - limit } : {}),
    note,
  }
}

export const GRAMMAR_RULE_COUNT = 28
