// NOTE: minimal implementation; integrated by lead
/**
 * Formula segmentation: split a manuscript into formula / non-formula spans so
 * the isolation helpers and the math checks share one coordinate system.
 *
 * Delimiters recognised: `$$...$$`, `\[...\]`, `\begin{env}...\end{env}`,
 * inline `$...$` for LaTeX/Markdown, and `$ ... $` (block when it spans lines)
 * for Typst. Offsets are 0-based into the original string, `end` exclusive.
 * @module
 */

/** LaTeX math environments treated as display formulas. */
export const FORMULA_ENVS = [
  'equation', 'equation*', 'align', 'align*', 'alignat', 'alignat*',
  'gather', 'gather*', 'multline', 'multline*', 'eqnarray', 'eqnarray*',
  'displaymath', 'math', 'array', 'matrix', 'pmatrix', 'bmatrix', 'Bmatrix',
  'vmatrix', 'Vmatrix', 'smallmatrix', 'cases', 'split', 'flalign', 'flalign*',
  'dmath', 'subequations', 'array*',
]

/**
 * LaTeX-family spans, longest delimiter first so `$$` never splits into `$`.
 * The environment branch lists maths environments explicitly: a greedy
 * `\begin{X}…\end{X}` would otherwise swallow `\begin{document}` and hide every
 * formula in the file.
 */
const MATH_ENV_PATTERN = FORMULA_ENVS.map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
const TEX_SPANS = new RegExp(
  '(?<!\\\\)\\$\\$[\\s\\S]{1,8000}?(?<!\\\\)\\$\\$'
  + '|\\\\\\[([\\s\\S]{1,8000}?)\\\\\\]'
  + `|\\\\begin\{(${MATH_ENV_PATTERN})\}[\\s\\S]{0,8000}?\\\\end\{\\2\}`
  + '|\\\\\\((?:[^()]|\\\\[()]){1,2000}?\\\\\\)'
  + '|(?<!\\\\)\\$[^$\\n]{1,600}(?<!\\\\)\\$',
  'g',
)

/** Typst math spans: one `$` pair, block when it contains a line break. */
const TYP_SPANS = /(?<!\\)\$[\s\S]{1,8000}?(?<!\\)\$/g

/**
 * Split a manuscript into formula spans.
 * @param {string} text - manuscript source.
 * @param {string} [format] - 'tex' | 'typ' | 'md' | 'txt' (anything else behaves as 'tex').
 * @returns {Array<{ raw: string, kind: 'block'|'inline', lang: 'tex'|'typ', start: number, end: number, line: number }>} ordered spans.
 */
export function extractFormulas(text, format) {
  const source = String(text ?? '')
  const typst = String(format ?? 'tex').toLowerCase() === 'typ'
  const pattern = typst ? TYP_SPANS : TEX_SPANS
  pattern.lastIndex = 0
  const out = []
  for (const match of source.matchAll(pattern)) {
    const raw = match[0]
    const start = match.index ?? 0
    const env = raw.match(/^\\begin\{([a-zA-Z][a-zA-Z*+]*)\}/)
    // A non-maths environment is structure, not a formula.
    if (env !== null && !FORMULA_ENVS.includes(env[1])) continue
    const block = typst
      ? raw.includes('\n')
      : raw.startsWith('$$') || raw.startsWith('\\[') || raw.startsWith('\\begin')
    out.push({
      raw,
      kind: block ? 'block' : 'inline',
      lang: typst ? 'typ' : 'tex',
      start,
      end: start + raw.length,
      line: lineAt(source, start),
    })
  }
  return out
}

/**
 * Blank every formula span so prose checks never see math.
 * @param {string} text - manuscript source.
 * @param {string} [format] - format passed through to {@link extractFormulas}.
 * @returns {string} same-length text with formula characters replaced by spaces.
 */
export function stripFormulas(text, format) {
  const source = String(text ?? '')
  const spans = extractFormulas(source, format)
  if (spans.length === 0) return source
  const chars = [...source]
  for (const span of spans) {
    for (let i = span.start; i < span.end && i < chars.length; i++) chars[i] = ' '
  }
  return chars.join('')
}

/**
 * Split a manuscript into alternating prose and formula segments, so a diff or an
 * isolation pass can hand maths to the reader untouched and only compare words.
 * @param {string} text - manuscript source.
 * @param {string} [format] - format passed through to {@link extractFormulas}.
 * @returns {Array<{ type: 'text'|'formula', raw: string, kind?: string, start: number, end: number, line: number }>} ordered segments.
 */
export function splitFormulaSegments(text, format) {
  const source = String(text ?? '')
  const spans = extractFormulas(source, format)
  const out = []
  let cursor = 0
  for (const span of spans) {
    if (span.start > cursor) {
      out.push({ type: 'text', raw: source.slice(cursor, span.start), start: cursor, end: span.start, line: lineAt(source, cursor) })
    }
    out.push({ type: 'formula', raw: span.raw, kind: span.kind, start: span.start, end: span.end, line: span.line })
    cursor = span.end
  }
  if (cursor < source.length) {
    out.push({ type: 'text', raw: source.slice(cursor), start: cursor, end: source.length, line: lineAt(source, cursor) })
  }
  return out
}

/** 1-based line number of one character offset. */
function lineAt(source, index) {
  let line = 1
  const stop = Math.max(0, Math.min(index, source.length))
  for (let i = 0; i < stop; i++) if (source[i] === '\n') line += 1
  return line
}
