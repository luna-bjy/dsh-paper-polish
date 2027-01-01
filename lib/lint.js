/**
 * Deterministic writing lint: a zero-token, offline pre-delivery pass that a
 * script (not a model) runs over a manuscript and reports PASS / WARN / FAIL for
 * hard mechanical faults — unescaped LaTeX, full-width punctuation in Latin prose,
 * stray spacing, sentence-final punctuation, citation-marker spacing, strong
 * assertions with no nearby number (hedge_no_data), the GPT-structure gate, English
 * readability, and empty/heading-only paragraphs.
 *
 * Inspired by scipilot-writing-skill's `writing_lint.py`: run it before delivery,
 * and the LLM must fix every FAIL. Nothing here rewrites the source.
 *
 * Conventions inherited from lib/gpt.js: line numbers come from a `lineStarts`
 * table over the ORIGINAL source plus `indexOf` on original text — never offsets
 * taken from a masked snapshot (the known offset-drift pitfall). Markdown/math is
 * masked via maskProtected ONLY to suppress false positives inside `$...$`, then
 * every hit is re-located in the original string before reporting.
 * @module
 */

import { maskProtected, splitSentences, counts, readability } from './text.js'
import { gptSignature } from './gpt.js'
import { FORMAT_RULES } from './rules.js'

/* --------------------------------------------------------------- constants */

/** Full-width punctuation that must not appear inside Latin-script prose. */
const FULLWIDTH = '，。（）：；！？、“”‘’—…'
const FULLWIDTH_RE = /[，。（）：；！？、]/
/** Strong assertion words: a claim that needs a number within reach. */
export const STRONG = /\b(?:significant(?:ly)?|substantial(?:ly)?|marked(?:ly)?|dramatic(?:ally)?|considerable(?:ly)?|great(?:ly)?|improve(?:d|s|ment)?|enhance(?:d|s|ment)?|better(?: than)?|outperform(?:s|ed|ance)?|superior|faster|reduced?|increased?|boost(?:ed|s|ing)?|maximi[sz]e?[dr]?)\b/gi
/** Escape a literal word for safe use inside a RegExp source. */
function escapeWord(value) {
  return String(value ?? '').trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Build the strong-claim matcher, honouring a project override.
 * @param {{ extraStrong?: string[], strongWords?: string[] }} options - extend or replace the built-in list.
 * @returns {RegExp} a global, case-insensitive matcher.
 */
function strongPattern(options) {
  const extra = (Array.isArray(options.extraStrong) ? options.extraStrong : []).map(escapeWord).filter(Boolean)
  const replace = (Array.isArray(options.strongWords) ? options.strongWords : []).map(escapeWord).filter(Boolean)
  if (replace.length > 0) return new RegExp(`\\b(?:${replace.join('|')})\\b`, 'gi')
  if (extra.length === 0) return new RegExp(STRONG.source, 'gi')
  return new RegExp(`(?:${STRONG.source}|\\b(?:${extra.join('|')})\\b)`, 'gi')
}

/** Citation brackets with internal spacing drift: [ 12 ] / [12 ,13]. */
const CITE_SPACED = /\[\s+\d|\d\s+\]|\d\s+,\s*\d|\d\s*[-–]\s*\d(?=\s*[,\]])/g
/** A digit bracket glued straight onto a Latin word: models[12]. Chinese
 *  manuscripts write 提升 3.2 个百分点[3] as house style, so CJK is excluded. */
const CITE_GLUE = /[A-Za-z]\[\d/g

/** Display-math environments: blanked (same length) before prose checks. */
const MATH_ENV_RE = /\\begin\{(equation\*?|align\*?|gather\*?|multline\*?|eqnarray\*?|split|aligned|matrix|pmatrix|bmatrix|vmatrix|cases)\}[\s\S]*?\\end\{\1\}/g

/** be + past participle (write-good `passive`); irregulars spelled out. */
const PASSIVE_RE = /\b(?:am|is|are|was|were|be|been|being)\s+(?:\w+ed|shown|done|made|given|taken|known|seen|found|written|built|held|left|kept|set|put|run|led|drawn|grown|lost|won|paid|sent|spent|taught|told|thought|understood|withdrawn|chosen|driven|eaten|fallen|forgotten|frozen|hidden|hit|hurt|laid|meant|met|read|risen|said|sold|sought|struck|sung|sworn|torn|thrown|worn|born)\b/gi

/** Uncomparable adjectives behind a degree word (proselint `uncomparables`). */
const UNCOMPARABLE_RE = /\b(?:very|more|most|less|least|extremely|quite|rather|totally|completely)\s+(?:unique|perfect|optimal|impossible|infinite|absolute|universal)\b/gi

/** Redundant acronym expansions (proselint `redundancy.ras_syndrome`). */
const REDUNDANT_ACRONYMS = [
  'ATM machine', 'PIN number', 'HIV virus', 'PDF format', 'API interface', 'GUI interface',
  'RAM memory', 'ISBN number', 'UPC code', 'VIN number', 'LCD display', 'SAT test', 'HTML language',
]
const REDUNDANT_RE = new RegExp(`\\b(?:${REDUNDANT_ACRONYMS.join('|')})\\b`, 'gi')

/* ---------------------------------------------------------------- helpers */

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
function round(v) { return Math.round(Number(v) * 100) / 100 }
function positive(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback
}
/**
 * Compile the project's hedge vocabulary. `.polishrc` `words.hedges` is a literal
 * word list (extend or replace) naming qualifiers that soften a strong claim, e.g.
 * "may", "suggest", "potential". When a strong word has a qualifier in its local
 * window it is not counted as an unhedged no-data claim.
 */
function hedgePattern(option) {
  const replaced = !Array.isArray(option) && Array.isArray(option?.replace)
  const words = Array.isArray(option) ? option : replaced ? option.replace : Array.isArray(option?.extend) ? option.extend : []
  const parts = []
  for (const raw of words) {
    const word = String(raw ?? '').trim()
    if (word === '') continue
    const core = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const left = /^[A-Za-z0-9]/.test(word) ? '\\b' : ''
    const right = /[A-Za-z0-9]$/.test(word) ? '\\b' : ''
    parts.push(`${left}${core}${right}`)
  }
  if (parts.length === 0) return null
  try { return new RegExp(parts.join('|'), 'iu') } catch { return null }
}
/** Trim one excerpt on the ORIGINAL source window, collapse whitespace. */
function clip(value, size = 96) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  return text.length > size ? `${text.slice(0, size)}…` : text
}
/** Blank display-math environments with equal-length spaces (offsets preserved). */
function maskMathEnvironments(text) {
  return String(text ?? '').replace(MATH_ENV_RE, match => ' '.repeat(match.length))
}

/** LaTeX commands whose braces hold a key, not prose. */
const KEYED_RE = /\\(?:cite[a-zA-Z]*|ref|cref|autoref|eqref|pageref|label|bibitem|bibliography|includegraphics(?:\[[^\]]*\])?)\{([^{}]*)\}/g
/**
 * Blank the inside of key-taking commands, preserving every offset. A BibTeX or
 * label key (`vaswani2017_attention`, `tab:user_index`) is an identifier the author
 * cannot rename to satisfy a typesetting rule, so a bare `_` inside one must never
 * become a FAIL — but the character count has to stay put, since findings are located
 * by matching the masked fragment back into the original.
 */
function maskCiteKeys(text) {
  return String(text ?? '').replace(KEYED_RE, (match, inner) => match.slice(0, match.length - inner.length - 1) + ' '.repeat(inner.length) + '}')
}
/**
 * Script mix of a masked text: CJK ideographs (U+3400–U+9FFF) vs Latin letters.
 * Counted by charCode instead of two `match(...g)` calls that allocated one array
 * entry per character of the manuscript; same ranges, same thresholds.
 * @param {string} masked - masked manuscript text.
 * @returns {'unknown'|'en'|'zh'|'mixed'} detected script.
 */
function detectLang(masked) {
  let cjk = 0
  let latin = 0
  for (let i = 0; i < masked.length; i++) {
    const c = masked.charCodeAt(i)
    if (c >= 0x3400 && c <= 0x9FFF) cjk += 1
    else if ((c >= 0x41 && c <= 0x5A) || (c >= 0x61 && c <= 0x7A)) latin += 1
  }
  if (cjk === 0 && latin === 0) return 'unknown'
  if (cjk === 0) return 'en'
  if (latin === 0) return 'zh'
  return latin >= cjk * 1.6 ? 'en' : latin <= cjk * 0.5 ? 'zh' : 'mixed'
}

/**
 * Map a masked-prose fragment back to an ORIGINAL-source offset by matching a
 * progressively shorter literal prefix. Returns -1 when no prefix is found (the
 * caller falls back to a whole-document finding). Never uses masked offsets to cut
 * the original — that is the known drift pitfall.
 * @param {string} source - original manuscript.
 * @param {string} fragment - masked excerpt to locate.
 * @param {Map<string, number>} [cache] - per-call memo; several lint rules anchor the same excerpt.
 * @returns {number} 0-based offset in `source`, or -1.
 */
function anchorOffset(source, fragment, cache) {
  const clean = String(fragment ?? '').replace(/\s+/g, ' ').trim()
  if (clean.length === 0) return -1
  if (cache !== undefined) {
    const hit = cache.get(clean)
    if (hit !== undefined) return hit
  }
  let result = -1
  for (let len = Math.min(clean.length, 32); len >= 4; len -= 4) {
    const at = source.indexOf(clean.slice(0, len))
    if (at >= 0) { result = at; break }
  }
  if (result < 0) result = source.indexOf(clean.slice(0, Math.min(clean.length, 6)))
  if (cache !== undefined) {
    if (cache.size >= 4096) cache.clear()
    cache.set(clean, result)
  }
  return result
}

/* ----------------------------------------------------------- finding sink */

class Sink {
  constructor(starts) {
    this.rows = []
    this.starts = starts
  }
  /**
   * @param {string} id
   * @param {'fail'|'warn'|'info'} severity
   * @param {number} offset - original-source char offset (or -1 for whole-doc)
   * @param {object} rest - { excerpt, message, fix }
   */
  add(id, severity, offset, { excerpt = '', message, fix = '' }) {
    this.rows.push({
      id,
      severity,
      line: offset >= 0 ? lineOf(this.starts, offset) : 0,
      excerpt: clip(excerpt),
      message,
      fix,
    })
  }
}

/* ------------------------------------------------------------- main export */

/**
 * Run the deterministic writing lint over one manuscript.
 * @param {string} source - raw manuscript text (LaTeX/Typst/Markdown tolerated).
 * @param {{ format?: 'tex'|'typ'|'md'|'txt', gptLimit?: number, hedgingLimit?: number, limit?: number, hedges?: string[]|{extend?: string[], replace?: string[]}, detect?: object, shortSectionWords?: number }} [options] - `hedges` supplies qualifiers that soften a strong claim; `detect` switches rule families off (see lib/rc.js DETECT_KEYS); `shortSectionWords` is the TeXtidote section-length floor (default 100).
 * @returns {object} `{ ok, verdict, lang, stats, findings, todos, note }` — JSON-lossless.
 */
export function lintText(source, options = {}) {
  const src = String(source ?? '')
  const format = options.format ?? 'tex'
  const gptLimit = positive(options.gptLimit, 45)
  const shortSectionWords = positive(options.shortSectionWords, 100)
  const hedgingLimit = Number.isFinite(Number(options.hedgingLimit)) && Number(options.hedgingLimit) >= 0
    ? Math.floor(Number(options.hedgingLimit)) : 2
  const limit = positive(options.limit, 80)
  const passiveLimit = Number.isFinite(Number(options.passiveLimit)) && Number(options.passiveLimit) > 0 && Number(options.passiveLimit) <= 1
    ? Number(options.passiveLimit) : 0.35
  const detect = options.detect && typeof options.detect === 'object' ? options.detect : {}
  const ruleOn = key => detect[key] !== false
  const hedgeRe = hedgePattern(options.hedges)

  const starts = lineStarts(src)
  const sink = new Sink(starts)
  // One memo per lint pass: the same excerpt is often anchored by several rules
  // (hedge, passive, wording…), and each miss scans the whole manuscript.
  const anchors = new Map()
  const anchor = fragment => anchorOffset(src, fragment, anchors)

  // Mask math/code/URL once. We scan the MASKED text so `$x_1$`, `\frac{a}{b}`
  // style content and inline math never trigger bare `_`/`%`/`&` false positives,
  // but every reported offset is re-located in the ORIGINAL source.
  // Display-math environments are masked too (same length, offsets preserved):
  // `\begin{equation} w_i x_i \end{equation}` is maths, not an unescaped name.
  const { text: protectedText } = maskProtected(src)
  const masked = maskCiteKeys(maskMathEnvironments(protectedText))
  const lang = detectLang(masked)

  // ---- 1. LaTeX special chars unescaped (tex only, outside math) ------------
  let latexUnescaped = 0
  if (format === 'tex') {
    // bare percent that is not \% (comment misuse). Skip lines that are pure
    // comments (start with %) — those are legitimately commented-out text.
    for (const m of masked.matchAll(/(?<!\\)%/g)) {
      const lineHead = lineHeadAt(masked, m.index)
      if (/^\s*%/.test(lineHead)) continue
      // ignore TeX length units like 5\,pt 100\% already escaped (the (?<!\) handled)
      latexUnescaped += 1
      const ex = sourceWindow(src, m.index)
      sink.add('latex_percent', 'fail', src.indexOf(ex, Math.max(0, m.index - 4)), {
        excerpt: ex,
        message: 'LaTeX 正文里出现裸 %（注释符），会被 TeX 当作注释吃掉行尾。',
        fix: '改为 \\%',
      })
    }
    // bare underscore outside math — variable_name style in prose.
    for (const m of masked.matchAll(/(?<!\\)_/g)) {
      // require letter on both sides to be a "name" (user_name), not a lone rule
      const before = masked[m.index - 1] ?? ''
      const after = masked[m.index + 1] ?? ''
      if (!/[A-Za-z0-9]/.test(before) || !/[A-Za-z0-9]/.test(after)) continue
      latexUnescaped += 1
      const ex = sourceWindow(src, m.index)
      sink.add('latex_underscore', 'fail', src.indexOf(ex, Math.max(0, m.index - 6)), {
        excerpt: ex,
        message: '正文里的裸 _（下标符）：user_name 这类标识符需转义。',
        fix: '改为 \\_ 或 \\texttt{user\\_name}',
      })
    }
    // bare ampersand (only in tables/cells it is legal; we cannot tell, so warn)
    for (const m of masked.matchAll(/(?<!\\)&/g)) {
      latexUnescaped += 1
      const ex = sourceWindow(src, m.index)
      sink.add('latex_ampersand', 'warn', src.indexOf(ex, Math.max(0, m.index - 4)), {
        excerpt: ex,
        message: '正文出现裸 &：若非表格列分隔符应转义。',
        fix: '改为 \\&',
      })
    }
    // bare hash
    for (const m of masked.matchAll(/(?<!\\)#/g)) {
      latexUnescaped += 1
      const ex = sourceWindow(src, m.index)
      sink.add('latex_hash', 'warn', src.indexOf(ex, Math.max(0, m.index - 4)), {
        excerpt: ex,
        message: '正文出现裸 #（参数符）：普通文字里的 # 需转义。',
        fix: '改为 \\#',
      })
    }
  }

  // ---- 2. full-width punctuation inside Latin prose ------------------------
  // We test each Latin sentence (no CJK) for full-width punctuation. A Chinese
  // sentence carrying 。，is correct and must NOT be flagged.
  const units = splitSentences(masked).filter(u => u.kind === 'sentence')
  let fullwidthInLatin = 0
  let asciiInCjk = 0
  for (const unit of units) {
    const cjkN = counts(unit.text).cjk
    const latinN = counts(unit.text).words
    const hasFull = FULLWIDTH_RE.test(unit.text)
    if (ruleOn('fullwidth') && hasFull && cjkN === 0 && latinN >= 2) {
      // English sentence polluted with ，。（）：；！？、
      const marks = [...new Set(unit.text.match(/[，。（）：；！？、]/g) ?? [])].join('')
      fullwidthInLatin += 1
      const off = anchor(clip(unit.text, 40).slice(0, 40))
      sink.add('fullwidth_in_latin', 'fail', off, {
        excerpt: unit.text,
        message: `英文句子混入全角标点「${marks}」。`,
        fix: '英文段落改用半角标点（, . : ; ? ! ( )）',
      })
    }
    if (cjkN >= 2 && /[A-Za-z\u4e00-\u9fff][,.](?=[\u4e00-\u9fff])/.test(unit.text)) {
      asciiInCjk += 1
      const off = anchor(clip(unit.text, 40).slice(0, 40))
      sink.add('ascii_in_cjk', 'info', off, {
        excerpt: unit.text,
        message: '中文句子出现半角 , . 结尾/分隔（混排提示）。',
        fix: '中文段落用全角标点，或全文统一半角',
      })
    }
  }

  // ---- 3. spacing: double space, space before punct, paren padding ---------
  let doubleSpace = 0
  let spaceBeforePunct = 0
  let parenSpace = 0
  for (const m of masked.matchAll(/\S {2,}\S/g)) {
    doubleSpace += 1
    const ex = masked.slice(Math.max(0, m.index), m.index + m[0].length)
    const off = anchor(ex.replace(/\s+/g, ' '))
    sink.add('double_space', 'warn', off >= 0 ? off : m.index, {
      excerpt: ex,
      message: '连续多个空格。',
      fix: FORMAT_RULES.find(r => r.id === 'double_space')?.fix ?? '压缩为单空格',
    })
  }
  for (const m of masked.matchAll(/[A-Za-z0-9]\s+[,.;:!?，。；：！？]/g)) {
    spaceBeforePunct += 1
    const ex = m[0]
    const off = anchor(ex)
    sink.add('space_before_punct', 'warn', off >= 0 ? off : m.index, {
      excerpt: ex,
      message: '标点前有多余空格。',
      fix: '删去标点前的空格',
    })
  }
  for (const m of masked.matchAll(/\(\s+\S|\S\s+\)/g)) {
    parenSpace += 1
    const off = anchor(m[0])
    sink.add('paren_space', 'info', off >= 0 ? off : m.index, {
      excerpt: m[0],
      message: '括号内侧多余空格。',
      fix: '删去 ( 后 / ) 前的空格',
    })
  }
  // em-dash spacing consistency: "a — b" vs "a—b" mixed
  const emSpaced = (masked.match(/\s[—–]\s/g) ?? []).length
  const emTight = (masked.match(/(?<!\s)[—–](?!\s)/g) ?? []).length
  if (emSpaced > 0 && emTight > 0) {
    sink.add('emdash_spacing', 'info', anchor('—'), {
      excerpt: '—',
      message: `em-dash 两侧空格写法不统一（有空格 ${emSpaced} / 紧挨 ${emTight}）。`,
      fix: '全文统一一种写法',
    })
  }

  // ---- 4. sentence-final punctuation -------------------------------------
  let stackedPeriod = 0
  for (const m of masked.matchAll(/(?<!\.)\.{2,}(?!\.)/g)) {
    // two or three dots that are not a real "..." (we treat exactly 2 as 。。)
    if (m[0].length === 2) {
      stackedPeriod += 1
      const off = anchor('..')
      sink.add('stacked_period', 'warn', off, {
        excerpt: masked.slice(Math.max(0, m.index - 12), m.index + 4),
        message: '连续两个句点「..」（应为单个句点或省略号 …）。',
        fix: '改为 . 或 …',
      })
    }
  }
  // paragraphs whose last line is a sentence that does not end in a terminator
  for (const para of masked.split(/\n[ \t]*\n/)) {
    const lines = para.split('\n').map(l => l.trim()).filter(Boolean)
    if (lines.length === 0) continue
    const last = lines.at(-1)
    if (!/[.!?。！？…"\]）]$/.test(last)) {
      const cjkN = counts(last).cjk
      const latinN = counts(last).words
      // skip headings, list markers, comments, table rows, label-ish short lines
      if (/^(#{1,6}\s|\\[a-z]|\||[-*+•]\s|\(?\d+[).])/i.test(last)) continue
      // a lead-in line ("The constraints are:") legitimately ends with a colon
      if (/[：:]$/.test(last)) continue
      if (last.length < 16 && latinN + cjkN < 6) continue
      if (latinN + cjkN < 4) continue
      const off = anchor(clip(last, 36).slice(0, 36))
      sink.add('missing_terminal_punct', 'info', off, {
        excerpt: last,
        message: '段落末句不以句末标点结尾。',
        fix: '补上 . 或 。',
      })
    }
  }

  // ---- 5. citation-marker formatting -------------------------------------
  let citeSpacing = 0
  let citeGlue = 0
  let etAlNoDot = 0
  for (const m of masked.matchAll(CITE_SPACED)) {
    // ignore the canonical "[12]" and "[12,13]" with no space and ranges "1-3"
    const bad = /\[\s+\d/.test(m[0]) || /\d\s+\]/.test(m[0]) || /\d\s+,\s*\d/.test(m[0])
    if (!bad) continue
    citeSpacing += 1
    const off = anchor(m[0].replace(/\s+/g, ''))
    sink.add('citation_spacing', 'warn', off >= 0 ? off : m.index, {
      excerpt: m[0],
      message: '引用标记内部空格不一致（[ 12 ] / [12 ,13]）。',
      fix: '统一为 [12] / [12,13]',
    })
  }
  for (const m of masked.matchAll(CITE_GLUE)) {
    citeGlue += 1
    const off = anchor(m[0])
    sink.add('citation_glue', 'warn', off >= 0 ? off : m.index, {
      excerpt: masked.slice(Math.max(0, m.index - 6), m.index + 6),
      message: '引用标记紧跟单词无空格（如 models[12]）。',
      fix: FORMAT_RULES.find(r => r.id === 'citation_glue')?.fix ?? '标记前留空格',
    })
  }
  for (const m of masked.matchAll(/\bet al(?![.\uFF0E])/g)) {
    etAlNoDot += 1
    const off = anchor('et al')
    sink.add('etal_missing_dot', 'info', off, {
      excerpt: 'et al',
      message: '「et al」后缺句点（应为 et al.）。',
      fix: '改为 et al.',
    })
  }

  // ---- 5b. LaTeX structure & cross-reference hygiene (TeXtidote rules) ----
  // Rule ids mirror TeXtidote's sh:* family: section titles (sh:001/002/003),
  // caption period (sh:capperiod), cite spacing (sh:c:001/002), hard-coded
  // figure/table/section numbers instead of \ref (sh:hcfig/hctab/hcsec), and
  // absolute \includegraphics paths (sh:relpath). All are LaTeX-source checks,
  // so they only run for tex.
  let sectionTitleCase = 0
  let sectionTitlePunct = 0
  let captionNoPeriod = 0
  let citeSpaceBefore = 0
  let citeSpaceAfter = 0
  let absolutePaths = 0
  let hardPagebreaks = 0
  let stackedHeadings = 0
  let levelSkips = 0
  let loneSubsections = 0
  let shortSections = 0
  let hardcodedRefs = 0
  if (format === 'tex') {
    const LEVEL = { chapter: 0, section: 1, subsection: 2, subsubsection: 3, paragraph: 4 }
    const headings = []
    for (const m of src.matchAll(/\\(chapter|section|subsection|subsubsection|paragraph)\*?\s*\{/g)) {
      const braced = bracedAt(src, m.index + m[0].length - 1)
      if (braced === null) continue
      const title = stripTex(braced.body).replace(/\s+/g, ' ').trim()
      headings.push({ level: LEVEL[m[1]], line: lineOf(starts, m.index), start: m.index, end: braced.end, title })
      if (title === '') continue
      if (ruleOn('texTidote') && /[A-Za-z]/.test(title)) {
        const first = title.match(/[A-Za-z]/)[0]
        if (/[a-z]/.test(first)) {
          sectionTitleCase += 1
          sink.add('section_title_case', 'warn', m.index, {
            excerpt: title,
            message: `章节标题「${clip(title, 32)}」首字母小写。`,
            fix: '标题首词改为大写（LaTeX 不会替你改）。',
          })
        } else {
          const letters = title.replace(/[^A-Za-z]/g, '')
          if (letters.length >= 6 && letters === letters.toUpperCase()) {
            sectionTitleCase += 1
            sink.add('section_title_case', 'info', m.index, {
              excerpt: title,
              message: `章节标题「${clip(title, 32)}」全大写（样式表会自己处理大小写）。`,
              fix: '改成正常大小写，让模板决定渲染。',
            })
          }
        }
      }
      if (ruleOn('texTidote') && /[.,;:]$/.test(title)) {
        sectionTitlePunct += 1
        sink.add('section_title_punct', 'warn', m.index, {
          excerpt: title,
          message: `章节标题「${clip(title, 32)}」以标点结尾。`,
          fix: '删掉标题末尾的 . , ; :',
        })
      }
    }
    for (let i = 1; i < headings.length; i++) {
      const prev = headings[i - 1]
      const cur = headings[i]
      if (ruleOn('texTidote') && /^\s*(?:%[^\n]*\n\s*)*$/.test(src.slice(prev.end + 1, cur.start))) {
        stackedHeadings += 1
        sink.add('stacked_heading', 'warn', cur.start, {
          excerpt: cur.title,
          message: `「${clip(prev.title, 24)}」与「${clip(cur.title, 24)}」之间没有正文（堆叠标题）。`,
          fix: '两标题之间补一段过渡文字，或合并标题。',
        })
      }
      if (ruleOn('texTidote') && cur.level > prev.level + 1) {
        levelSkips += 1
        sink.add('level_skip', 'warn', cur.start, {
          excerpt: cur.title,
          message: `标题层级跳级：上一级是 ${prev.level}，这里是 ${cur.level}。`,
          fix: '补上中间层级的标题，或把当前标题降一级。',
        })
      }
    }
    // TeXtidote sh:nsubdiv — a section with exactly one immediate subsection.
    let firstLone = null
    for (let i = 0; i < headings.length; i++) {
      const h = headings[i]
      if (h.level >= 4) continue
      let children = 0
      for (let j = i + 1; j < headings.length; j++) {
        const n = headings[j]
        if (n.level <= h.level) break
        if (n.level === h.level + 1) children += 1
      }
      if (ruleOn('texTidote') && ruleOn('loneSubsection') && children === 1) { loneSubsections += 1; firstLone ??= h }
    }
    if (loneSubsections > 0) {
      sink.add('lone_subsection', 'info', firstLone.start, {
        excerpt: firstLone.title,
        message: `${loneSubsections} 个章节只有一个下级小节（单子节）。`,
        fix: '要么删掉这层小节直接写正文，要么把内容拆成两个以上小节。',
      })
    }
    // TeXtidote sh:seclen — fewer than 100 words between two headings.
    let firstShort = null
    for (let i = 0; i < headings.length; i++) {
      if (!ruleOn('texTidote') || !ruleOn('shortSections')) continue
      const h = headings[i]
      if (h.level > 2) continue
      if (/^(?:参考文献|references|bibliography|致谢|acknowledg|appendix|附录)/i.test(h.title)) continue
      const next = headings[i + 1]
      const body = stripTex(maskMathEnvironments(src.slice(h.end + 1, next ? next.start : src.length)))
      const latin = (body.match(/[A-Za-z][A-Za-z'-]*/g) ?? []).length
      const cjk = (body.match(/[\u3400-\u9fff]/g) ?? []).length
      const words = latin + Math.ceil(cjk / 2)
      if (words > 0 && words < shortSectionWords) { shortSections += 1; firstShort ??= h }
    }
    if (shortSections > 0) {
      sink.add('section_short', 'info', firstShort.start, {
        excerpt: firstShort.title,
        message: `${shortSections} 个章节正文不足 ${shortSectionWords} 词（含「${clip(firstShort.title, 24)}」）。`,
        fix: '空节/过渡节合并到相邻章节，或补足论证与证据。',
      })
    }
    for (const m of src.matchAll(/\\caption\*?\s*\{/g)) {
      const braced = bracedAt(src, m.index + m[0].length - 1)
      if (braced === null) continue
      const plain = stripTex(braced.body).replace(/[{}]/g, ' ').replace(/\s+/g, ' ').trim()
      if (plain === '') continue
      if (ruleOn('texTidote') && !/[.!?。！？]$/.test(plain)) {
        captionNoPeriod += 1
        sink.add('caption_period', 'info', m.index, {
          excerpt: plain,
          message: `图表题注「${clip(plain, 40)}」不以句末标点结尾。`,
          fix: '题注末尾补句点（多数期刊要求）。',
        })
      }
    }
    if (ruleOn('texTidote')) for (const m of masked.matchAll(/([A-Za-z0-9)\]}])(\\(?:cite|citep|citet|parencite|textcite|autocite|ref|eqref|cref|Cref)\b)/g)) {
      citeSpaceBefore += 1
      const off = anchor(m[0])
      sink.add('cite_space_before', 'info', off >= 0 ? off : m.index, {
        excerpt: m[0],
        message: `引用/交叉引用命令前没有空格：${clip(m[0], 40)}。`,
        fix: '在命令前加空格（或用 ~ 防断行）。',
      })
    }
    if (ruleOn('texTidote')) for (const m of masked.matchAll(/\\(?:cite|citep|citet|parencite|textcite|autocite|ref|eqref)\*?(?:\[[^\]]*\])?\{[^{}]*\}(\s+)([.,;:!?])/g)) {
      citeSpaceAfter += 1
      const off = anchor(m[0])
      sink.add('cite_space_after', 'warn', off >= 0 ? off : m.index, {
        excerpt: m[0],
        message: '引用命令与后面的标点之间多了空格（会排出「文字 .」）。',
        fix: '删掉标点前的空格，把标点紧贴 \\cite{…}。',
      })
    }
    for (const m of src.matchAll(/\\includegraphics\*?(?:\[[^\]]*\])?\s*\{([^{}]*)\}/g)) {
      const path = m[1].trim()
      if (ruleOn('texTidote') && ruleOn('absPaths') && /^(?:[A-Za-z]:[\\/]|\/|~[\\/])/.test(path)) {
        absolutePaths += 1
        sink.add('absolute_path', 'warn', m.index, {
          excerpt: path,
          message: `\\includegraphics 用了绝对路径：${clip(path, 60)}。`,
          fix: '改成相对工作区的路径，换机器才不会断图。',
        })
      }
    }
    const breaks = ruleOn('texTidote') && ruleOn('hardPaging') ? [...masked.matchAll(/\\(?:newpage|clearpage|pagebreak)\b/g)] : []
    if (breaks.length > 0) {
      hardPagebreaks = breaks.length
      sink.add('hard_pagebreak', 'info', 0, {
        excerpt: '',
        message: `正文里有 ${breaks.length} 处硬分页（\\newpage / \\clearpage / \\pagebreak）。`,
        fix: '论文交给模板自动分页；确需分页时确认不是排版遗留。',
      })
    }
    const hardEn = ruleOn('texTidote') ? [...masked.matchAll(/\b(?:Figure|Fig\.|Table|Section|Sec\.|Equation|Eq\.)\s*\(?\d+\)?/g)] : []
    const hardZh = ruleOn('texTidote') ? [...masked.matchAll(/(?:如|见|由|根据|参见|详见)\s*(?:图|表|式)\s*[（(]?\d+[）)]?/g)] : []
    if (hardEn.length + hardZh.length > 0) {
      hardcodedRefs = hardEn.length + hardZh.length
      const first = hardEn[0] ?? hardZh[0]
      const off = anchor(String(first[0]).slice(0, 12))
      const bits = []
      if (hardEn.length > 0) bits.push(`${hardEn.length} 处英文（Figure 3 / Table 2 / Section 4）`)
      if (hardZh.length > 0) bits.push(`${hardZh.length} 处中文（如图 1、由式(1)）`)
      sink.add('hardcoded_ref', 'warn', off >= 0 ? off : first.index, {
        excerpt: first[0],
        message: `${bits.join('与')}硬编码编号引用。`,
        fix: '改用 \\ref{…} / \\eqref{…}，编号交给 LaTeX。',
      })
    }
  }

  // ---- 5c. English prose style counters (write-good / proselint) ----------
  // Advisory only: each rule emits ONE aggregated info finding, so a legitimate
  // academic passive or a quoted "very unique" can never fail a manuscript.
  let passiveHits = 0
  let passiveRatio = null
  let uncomparables = 0
  let redundantAcronyms = 0
  let passiveFlag = false
  if (lang === 'en' || lang === 'mixed') {
    const passiveTest = new RegExp(PASSIVE_RE.source, 'i')
    passiveHits = (masked.match(PASSIVE_RE) ?? []).length
    const passiveSentences = units.filter(u => passiveTest.test(u.text)).length
    passiveRatio = round(passiveSentences / Math.max(1, units.length))
    if (ruleOn('passiveDensity') && units.length >= 8 && passiveRatio >= passiveLimit) {
      passiveFlag = true
      sink.add('passive_density', 'info', 0, {
        excerpt: '',
        message: `被动语态占比 ${Math.round(passiveRatio * 100)}%（${passiveSentences}/${units.length} 句，阈值 ${Math.round(passiveLimit * 100)}%）。`,
        fix: '能点名主语的句子改主动；方法与结果句的被动可保留。',
      })
    }
    const unc = ruleOn('uncomparables') ? [...masked.matchAll(UNCOMPARABLE_RE)] : []
    if (unc.length > 0) {
      uncomparables = unc.length
      const off = anchor(unc[0][0])
      sink.add('uncomparable', 'info', off >= 0 ? off : unc[0].index, {
        excerpt: unc[0][0],
        message: `${unc.length} 处不可比形容词前加了程度词（very unique / more optimal）。`,
        fix: 'unique / optimal / perfect 本身已是极限，删掉程度词。',
      })
    }
    const ras = ruleOn('redundantAcronyms') ? [...masked.matchAll(REDUNDANT_RE)] : []
    if (ras.length > 0) {
      redundantAcronyms = ras.length
      const off = anchor(ras[0][0])
      sink.add('redundant_acronym', 'info', off >= 0 ? off : ras[0].index, {
        excerpt: ras[0][0],
        message: `${ras.length} 处缩写与全称重复（PIN number / ATM machine）。`,
        fix: '缩写的末字母已含该词，删掉重复词。',
      })
    }
  }

  // Strong-claim vocabulary. A project may add to it (a lab that treats "optimal"
  // as a claim) or replace it entirely (a journal that bans a different set), which
  // is the whole point of `.polishrc`: the list is a house style, not a law.
  const strongRe = strongPattern(options)

  // ---- 6. strong assertion with no nearby number (hedge_no_data) ---------
  let hedgeNoData = 0
  const window = 24
  for (const m of masked.matchAll(strongRe)) {
    const around = masked.slice(Math.max(0, m.index - window), m.index + m[0].length + window)
    const hasData = /\d/.test(around) || /%/.test(around)
    if (hasData) continue
    // A project may declare which qualifiers soften a strong claim. Only an
    // explicitly configured hedge list changes this check; with none, behaviour
    // is unchanged (a bare "significant improvement" is still unhedged).
    if (hedgeRe !== null && hedgeRe.test(around)) continue
    hedgeNoData += 1
    const off = anchor(m[0])
    sink.add('hedge_no_data', 'warn', off >= 0 ? off : m.index, {
      excerpt: masked.slice(Math.max(0, m.index - 10), m.index + m[0].length + 18),
      message: `强断词「${m[0]}」附近 ${window} 字符内没有数字或 %——结论缺量化。`,
      fix: '补上数值/百分比/统计检验，或删去强度词',
    })
  }

  // ---- 9. empty paragraphs / heading without body ------------------------
  let blankRuns = 0
  for (const m of src.matchAll(/\n[ \t]*\n[ \t]*\n[ \t]*\n/g)) {
    blankRuns += 1
    sink.add('blank_run', 'info', m.index, {
      excerpt: '\\n\\n\\n',
      message: '连续空行 ≥ 3。',
      fix: '压缩为一个空行',
    })
  }
  // markdown headings with no following non-empty body line before next heading/EOF
  const srcLines = src.split('\n')
  for (let i = 0; i < srcLines.length; i++) {
    if (!/^#{1,6}\s+\S/.test(srcLines[i])) continue
    let j = i + 1
    while (j < srcLines.length && srcLines[j].trim() === '') j += 1
    const next = j < srcLines.length ? srcLines[j] : null
    if (next === null || /^#{1,6}\s/.test(next)) {
      sink.add('heading_no_body', 'info', starts[i] ?? 0, {
        excerpt: srcLines[i],
        message: '标题后无正文（悬空标题）。',
        fix: '补充正文，或删除空标题',
      })
    }
  }

  // ---- 7. GPT-structure gate (reuse gptSignature) ------------------------
  const gpt = gptSignature(src, { limit: gptLimit, ...(options.detect === undefined ? {} : { detect: options.detect }) })
  const gptScore = gpt.score
  if (gptScore > 0) {
    const fam = gpt.families ?? {}
    const famBits = [
      fam.marketing?.hits ? `营销 ${fam.marketing.hits}` : '',
      fam.academic?.hits ? `学术 ${fam.academic.hits}` : '',
      fam.chat?.hits ? `聊天 ${fam.chat.hits}` : '',
    ].filter(Boolean).join(' / ')
    sink.add('gpt_structure', gptScore >= 30 ? 'warn' : 'info', 0, {
      excerpt: '',
      message: `GPT 句式分 ${gptScore}/100（${gpt.verdict}${famBits ? ` · ${famBits}` : ''}）。`,
      fix: gptScore >= 30 ? '按 polish_gpt prescribe 拆结构句，或 polish_rewrite(mode=degpt)。' : '句式接近人写。',
    })
  }

  // ---- 8. English readability -------------------------------------------
  let grade = null
  let readingEase = null
  if (lang === 'en' || lang === 'mixed') {
    const read = readability(units)
    if (read !== null) {
      grade = read.grade
      readingEase = read.readingEase
      if (read.grade >= 18) {
        sink.add('readability_dense', 'info', 0, {
          excerpt: '',
          message: `英文可读性偏难（grade ${read.grade}，Flesch ${read.readingEase}，verdict ${read.verdict}）。`,
          fix: '拆长句、换常见词、减少名词化。',
        })
      }
    }
  }

  /* ----------------------------------------------------- verdict assembly */

  // Stacking model (matches the plugin's "signal ≠ proof, look for co-occurrence"
  // principle): a GPT score or a hedge pile ALONE caps the verdict at warn, so a
  // human draft is never failed on one soft axis. Two or more soft signals, or any
  // hard mechanical FAIL already in the findings, push it to fail.

  const soft = []
  if (gptScore >= 30) soft.push('gpt')
  if (hedgeNoData > hedgingLimit) soft.push('hedge')
  if (fullwidthInLatin > 0) soft.push('fullwidth')
  if (citeSpacing > 0 || citeGlue > 0) soft.push('citation')
  if (doubleSpace > 0 || spaceBeforePunct > 0) soft.push('spacing')

  // gpt high on its own is still only a warn; FAIL needs >=2 co-occurring signals.
  const gptHigh = gptScore >= 55
  const hardFail = sink.rows.some(row => row.severity === 'fail')
  const stacked = soft.length >= 2

  if (stacked && !hardFail) {
    sink.add('signal_stack', 'fail', 0, {
      excerpt: '',
      message: `${soft.length} 项结构/格式信号叠加（${soft.join('、')}${gptHigh ? ' · GPT 句式分 high' : ''}）：单看每项都可能是噪声，共现即判 FAIL。`,
      fix: '逐项处理软信号；GPT 层先 polish_gpt action=repair 再 polish_rewrite(mode=degpt)。',
    })
  }

  // final tally from the (possibly promoted) rows
  const failCount = sink.rows.filter(r => r.severity === 'fail').length
  const warnCount = sink.rows.filter(r => r.severity === 'warn').length
  const infoCount = sink.rows.filter(r => r.severity === 'info').length

  let verdict = 'pass'
  if (failCount > 0) verdict = 'fail'
  else if (warnCount > 0 || soft.length >= 1) verdict = 'warn'

  // sort findings: fail -> warn -> info, then by line
  const rank = { fail: 0, warn: 1, info: 2 }
  const findings = sink.rows
    .sort((a, b) => (rank[a.severity] - rank[b.severity]) || (a.line - b.line))
    .slice(0, limit)
  const omitted = Math.max(0, sink.rows.length - limit)

  const todos = sink.rows
    .filter(r => r.severity === 'fail')
    .map(r => `${r.line > 0 ? `行 ${r.line}：` : ''}${r.message}${r.fix ? ` → ${r.fix}` : ''}`)

  const note = verdict === 'pass'
    ? '未发现硬伤：转义、标点、空格、引用与句式门均通过。'
    : verdict === 'fail'
      ? `判定 FAIL：${failCount} 处需修（含硬伤或信号叠加），见 todos，交付前逐项处理。`
      : `判定 WARN：${warnCount} 处复核${soft.length ? `（软信号：${soft.join('、')}）` : ''}，无强制 FAIL。`

  return {
    ok: true,
    verdict,
    lang,
    stats: {
      sentences: units.length,
      words: counts(masked).words,
      cjk: counts(masked).cjk,
      findings: { fail: failCount, warn: warnCount, info: infoCount },
      latexUnescaped,
      fullwidthInLatin,
      asciiInCjk,
      doubleSpace,
      spaceBeforePunct,
      parenSpace,
      stackedPeriod,
      citationSpacing: citeSpacing,
      citationGlue: citeGlue,
      etalMissingDot: etAlNoDot,
      hedgeNoData,
      blankRuns,
      structureIssues: sectionTitleCase + sectionTitlePunct + captionNoPeriod + citeSpaceBefore
        + citeSpaceAfter + absolutePaths + hardPagebreaks + stackedHeadings + levelSkips + hardcodedRefs
        + loneSubsections + shortSections,
      sectionTitleCase,
      sectionTitlePunct,
      captionNoPeriod,
      citeSpaceBefore,
      citeSpaceAfter,
      absolutePaths,
      hardPagebreaks,
      stackedHeadings,
      levelSkips,
      loneSubsections,
      shortSections,
      hardcodedRefs,
      passiveHits,
      ...(passiveRatio !== null ? { passiveRatio } : {}),
      uncomparables,
      redundantAcronyms,
      styleIssues: (passiveFlag ? 1 : 0)
        + (uncomparables > 0 ? 1 : 0) + (redundantAcronyms > 0 ? 1 : 0),
      gptScore,
      gptVerdict: gpt.verdict,
      gptDensity: gpt.density,
      ...(gpt.families !== undefined ? { gptFamilies: gpt.families } : {}),
      ...(grade !== null ? { readingGrade: grade } : {}),
      ...(readingEase !== null ? { readingEase } : {}),
    },
    findings,
    ...(omitted > 0 ? { omitted } : {}),
    todos,
    note,
  }
}

/* ----------------------------------------------------- window helpers */

/** The current line's head in `text` up to `index` (for comment detection). */
function lineHeadAt(text, index) {
  const nl = text.lastIndexOf('\n', Math.max(0, index - 1))
  return text.slice(nl + 1, index)
}
/**
 * Recover an original-source window around a masked offset. Math spans are masked
 * so offsets drift; we anchor on a short literal slice that exists verbatim in src.
 */
function sourceWindow(src, maskedIndex) {
  // walk back to nearest safe literal anchor (a run of >=3 normal chars)
  const approx = Math.min(src.length, maskedIndex)
  const start = Math.max(0, approx - 24)
  return src.slice(start, Math.min(src.length, approx + 24))
}

/**
 * Return the balanced `{…}` body starting at `openIndex` (which must point at
 * `{`), plus the index of its closing brace. Escaped braces are skipped.
 */
function bracedAt(source, openIndex) {
  if (source[openIndex] !== '{') return null
  let depth = 0
  for (let i = openIndex; i < source.length; i++) {
    const c = source[i]
    if (c === '\\') { i += 1; continue }
    if (c === '{') depth += 1
    else if (c === '}') {
      depth -= 1
      if (depth === 0) return { body: source.slice(openIndex + 1, i), end: i }
    }
  }
  return null
}

/** Strip LaTeX commands from a title/caption so only readable words remain. */
function stripTex(text) {
  return String(text ?? '')
    .replace(/\\(?:label|ref|eqref|cite|citep|citet|autocite)\s*\{[^{}]*\}/g, ' ')
    .replace(/\\[A-Za-z@]+\*?/g, ' ')
    .replace(/[{}$]/g, ' ')
}

/** Exposed so index.js render/tests can share the full-width inventory. */
export const LINT_FULLWIDTH = FULLWIDTH
export { lineStarts, lineOf }
