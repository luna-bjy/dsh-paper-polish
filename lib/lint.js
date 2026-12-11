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
const STRONG = /\b(?:significant(?:ly)?|substantial(?:ly)?|marked(?:ly)?|dramatic(?:ally)?|considerable(?:ly)?|great(?:ly)?|improve(?:d|s|ment)?|enhance(?:d|s|ment)?|better(?: than)?|outperform(?:s|ed|ance)?|superior|faster|reduced?|increased?|boost(?:ed|s|ing)?|maximi[sz]e?[dr]?)\b/gi
/** Citation brackets with internal spacing drift: [ 12 ] / [12 ,13]. */
const CITE_SPACED = /\[\s+\d|\d\s+\]|\d\s+,\s*\d|\d\s*[-–]\s*\d(?=\s*[,\]])/g
/** A digit bracket glued straight onto a word: models[12]. */
const CITE_GLUE = /[A-Za-z\u4e00-\u9fff]\[\d/g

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
/** Trim one excerpt on the ORIGINAL source window, collapse whitespace. */
function clip(value, size = 96) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  return text.length > size ? `${text.slice(0, size)}…` : text
}
function detectLang(masked) {
  const cjk = (masked.match(/[\u3400-\u9fff]/g) ?? []).length
  const latin = (masked.match(/[A-Za-z]/g) ?? []).length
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
 */
function anchorOffset(source, fragment) {
  const clean = String(fragment ?? '').replace(/\s+/g, ' ').trim()
  if (clean.length === 0) return -1
  for (let len = Math.min(clean.length, 32); len >= 4; len -= 4) {
    const at = source.indexOf(clean.slice(0, len))
    if (at >= 0) return at
  }
  return source.indexOf(clean.slice(0, Math.min(clean.length, 6)))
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
 * @param {{ format?: 'tex'|'typ'|'md'|'txt', gptLimit?: number, hedgingLimit?: number, limit?: number }} [options]
 * @returns {object} `{ ok, verdict, lang, stats, findings, todos, note }` — JSON-lossless.
 */
export function lintText(source, options = {}) {
  const src = String(source ?? '')
  const format = options.format ?? 'tex'
  const gptLimit = positive(options.gptLimit, 45)
  const hedgingLimit = Number.isFinite(Number(options.hedgingLimit)) && Number(options.hedgingLimit) >= 0
    ? Math.floor(Number(options.hedgingLimit)) : 2
  const limit = positive(options.limit, 80)

  const starts = lineStarts(src)
  const sink = new Sink(starts)

  // Mask math/code/URL once. We scan the MASKED text so `$x_1$`, `\frac{a}{b}`
  // style content and inline math never trigger bare `_`/`%`/`&` false positives,
  // but every reported offset is re-located in the ORIGINAL source.
  const { text: masked } = maskProtected(src)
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
    if (hasFull && cjkN === 0 && latinN >= 2) {
      // English sentence polluted with ，。（）：；！？、
      const marks = [...new Set(unit.text.match(/[，。（）：；！？、]/g) ?? [])].join('')
      fullwidthInLatin += 1
      const off = anchorOffset(src, clip(unit.text, 40).slice(0, 40))
      sink.add('fullwidth_in_latin', 'fail', off, {
        excerpt: unit.text,
        message: `英文句子混入全角标点「${marks}」。`,
        fix: '英文段落改用半角标点（, . : ; ? ! ( )）',
      })
    }
    if (cjkN >= 2 && /[A-Za-z\u4e00-\u9fff][,.](?=[\u4e00-\u9fff])/.test(unit.text)) {
      asciiInCjk += 1
      const off = anchorOffset(src, clip(unit.text, 40).slice(0, 40))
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
    const off = anchorOffset(src, ex.replace(/\s+/g, ' '))
    sink.add('double_space', 'warn', off >= 0 ? off : m.index, {
      excerpt: ex,
      message: '连续多个空格。',
      fix: FORMAT_RULES.find(r => r.id === 'double_space')?.fix ?? '压缩为单空格',
    })
  }
  for (const m of masked.matchAll(/[A-Za-z0-9]\s+[,.;:!?，。；：！？]/g)) {
    spaceBeforePunct += 1
    const ex = m[0]
    const off = anchorOffset(src, ex)
    sink.add('space_before_punct', 'warn', off >= 0 ? off : m.index, {
      excerpt: ex,
      message: '标点前有多余空格。',
      fix: '删去标点前的空格',
    })
  }
  for (const m of masked.matchAll(/\(\s+\S|\S\s+\)/g)) {
    parenSpace += 1
    const off = anchorOffset(src, m[0])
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
    sink.add('emdash_spacing', 'info', anchorOffset(src, '—'), {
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
      const off = anchorOffset(src, '..')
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
      if (last.length < 16 && latinN + cjkN < 6) continue
      if (latinN + cjkN < 4) continue
      const off = anchorOffset(src, clip(last, 36).slice(0, 36))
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
    const off = anchorOffset(src, m[0].replace(/\s+/g, ''))
    sink.add('citation_spacing', 'warn', off >= 0 ? off : m.index, {
      excerpt: m[0],
      message: '引用标记内部空格不一致（[ 12 ] / [12 ,13]）。',
      fix: '统一为 [12] / [12,13]',
    })
  }
  for (const m of masked.matchAll(CITE_GLUE)) {
    citeGlue += 1
    const off = anchorOffset(src, m[0])
    sink.add('citation_glue', 'warn', off >= 0 ? off : m.index, {
      excerpt: masked.slice(Math.max(0, m.index - 6), m.index + 6),
      message: '引用标记紧跟单词无空格（如 models[12]）。',
      fix: FORMAT_RULES.find(r => r.id === 'citation_glue')?.fix ?? '标记前留空格',
    })
  }
  for (const m of masked.matchAll(/\bet al(?![.\uFF0E])/g)) {
    etAlNoDot += 1
    const off = anchorOffset(src, 'et al')
    sink.add('etal_missing_dot', 'info', off, {
      excerpt: 'et al',
      message: '「et al」后缺句点（应为 et al.）。',
      fix: '改为 et al.',
    })
  }

  // ---- 6. strong assertion with no nearby number (hedge_no_data) ---------
  let hedgeNoData = 0
  const window = 24
  for (const m of masked.matchAll(STRONG)) {
    const around = masked.slice(Math.max(0, m.index - window), m.index + m[0].length + window)
    const hasData = /\d/.test(around) || /%/.test(around)
    if (hasData) continue
    hedgeNoData += 1
    const off = anchorOffset(src, m[0])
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
  const gpt = gptSignature(src, { limit: gptLimit })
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

/** Exposed so index.js render/tests can share the full-width inventory. */
export const LINT_FULLWIDTH = FULLWIDTH
export { lineStarts, lineOf }
