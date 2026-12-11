/**
 * Change view: word-level diff between the original and the polished text, with
 * every formula pulled out of the comparison and shown as its own block. Prose
 * edits become visible as highlights; maths can only ever appear as "unchanged"
 * or as a flagged difference, never as a silently rewritten token.
 * @module
 */

import { splitFormulaSegments } from './formula.js'

/** Token classes: whitespace stays its own token so reconstruction is exact. */
const TOKEN_RE = /(\s+)|[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]|[A-Za-z0-9\u00C0-\u024F][A-Za-z0-9\u00C0-\u024F'’\-_.%]*|\S/

/** DP budget for the middle region after prefix/suffix trimming. */
const CELL_BUDGET = 400_000

/**
 * Diff two versions of a manuscript span, keeping formulas out of the text diff.
 * @param {string} before - the original.
 * @param {string} after - the polished version.
 * @param {{ format?: string, maxTokens?: number }} [options] - parsing knobs.
 * @returns {{ ops: Array<{ type: string, text: string, kind?: string, line?: number }>, stats: object, changed: boolean }} the diff.
 */
export function wordDiff(before, after, options = {}) {
  const format = options.format ?? 'tex'
  const left = splitFormulaSegments(String(before ?? ''), format)
  const right = splitFormulaSegments(String(after ?? ''), format)
  const leftMath = left.filter(seg => seg.type === 'formula')
  const rightMath = right.filter(seg => seg.type === 'formula')
  const proseLeft = left.filter(seg => seg.type === 'text').map(seg => seg.raw).join('\n')
  const proseRight = right.filter(seg => seg.type === 'text').map(seg => seg.raw).join('\n')

  const ops = []
  const math = compareMath(leftMath, rightMath)
  for (const op of diffTokens(tokenize(proseLeft), tokenize(proseRight), ops.length === 0)) ops.push(op)

  // Formula blocks are reported separately so a reader never scans maths for edits.
  for (const item of math.same) ops.push({ type: 'formula', text: item.raw, kind: item.kind, line: item.line })
  for (const item of math.lost) ops.push({ type: 'formula_del', text: item.raw, kind: item.kind, line: item.line })
  for (const item of math.added) ops.push({ type: 'formula_ins', text: item.raw, kind: item.kind, line: item.line })

  const stats = {
    added: ops.filter(op => op.type === 'ins').reduce((total, op) => total + op.text.trim().length, 0),
    removed: ops.filter(op => op.type === 'del').reduce((total, op) => total + op.text.trim().length, 0),
    unchanged: ops.filter(op => op.type === 'eq').reduce((total, op) => total + op.text.trim().length, 0),
    tokensAdded: ops.filter(op => op.type === 'ins').length,
    tokensRemoved: ops.filter(op => op.type === 'del').length,
    formulas: leftMath.length,
    formulasAfter: rightMath.length,
    formulaUnchanged: math.same.length,
    formulaChanged: math.lost.length + math.added.length,
    similarity: charSimilarity(ops),
  }
  return { ops, stats, changed: stats.tokensAdded + stats.tokensRemoved + stats.formulaChanged > 0 }
}

/**
 * Compact unified-style text, suitable for a terminal or a Markdown report.
 * @param {string} before - original.
 * @param {string} after - polished.
 * @param {object} [options] - see {@link wordDiff}.
 * @returns {string} the report text.
 */
export function renderUnified(before, after, options = {}) {
  const result = wordDiff(before, after, options)
  const lines = []
  for (const op of result.ops) {
    if (op.type === 'eq') lines.push(`  ${op.text.replace(/\s+$/, '')}`)
    else if (op.type === 'del') lines.push(`- ${op.text}`)
    else if (op.type === 'ins') lines.push(`+ ${op.text}`)
    else if (op.type === 'formula') lines.push(`  [公式·未改动 ${clip(op.text, 60)}]`)
    else if (op.type === 'formula_del') lines.push(`- [公式·被删 ${clip(op.text, 60)}]`)
    else if (op.type === 'formula_ins') lines.push(`+ [公式·新增 ${clip(op.text, 60)}]`)
  }
  const s = result.stats
  lines.push('', `改动 +${s.tokensAdded}/-${s.tokensRemoved} 词 · 相似度 ${s.similarity} · 公式 ${s.formulaUnchanged} 处不变${s.formulaChanged ? ` / ${s.formulaChanged} 处变化` : ''}`)
  return lines.join('\n')
}

/**
 * Inline highlight fragment: `<ins>`/`<del>` for prose, its own block for maths.
 * @param {string} before - original.
 * @param {string} after - polished.
 * @param {object} [options] - see {@link wordDiff}.
 * @returns {string} HTML, already escaped, without a wrapper element.
 */
export function renderInlineHtml(before, after, options = {}) {
  const result = wordDiff(before, after, options)
  const out = []
  for (const op of result.ops) {
    if (op.type === 'eq') out.push(escapeHtml(op.text))
    else if (op.type === 'del') out.push(`<del>${escapeHtml(op.text)}</del>`)
    else if (op.type === 'ins') out.push(`<ins>${escapeHtml(op.text)}</ins>`)
    else if (op.type === 'formula') out.push(`<span class="formula kept" title="未改动">${escapeHtml(op.text)}</span>`)
    else if (op.type === 'formula_del') out.push(`<del class="formula">${escapeHtml(op.text)}</del>`)
    else if (op.type === 'formula_ins') out.push(`<ins class="formula">${escapeHtml(op.text)}</ins>`)
  }
  return out.join('')
}

/**
 * Two-column comparison plus an isolated formula register, for the decision panel.
 * @param {string} before - original.
 * @param {string} after - polished.
 * @param {object} [options] - see {@link wordDiff}.
 * @returns {string} an HTML fragment with the original on the left, the rewrite on the right.
 */
export function renderSideBySideHtml(before, after, options = {}) {
  const format = options.format ?? 'tex'
  const result = wordDiff(before, after, options)
  const original = []
  const polished = []
  for (const op of result.ops) {
    if (op.type === 'eq') { original.push(escapeHtml(op.text)); polished.push(escapeHtml(op.text)) }
    else if (op.type === 'del') original.push(`<del>${escapeHtml(op.text)}</del>`)
    else if (op.type === 'ins') polished.push(`<ins>${escapeHtml(op.text)}</ins>`)
  }
  const formulas = splitFormulaSegments(String(before ?? ''), format)
    .filter(seg => seg.type === 'formula')
    .map((seg, index) => {
      const changed = result.ops.some(op => op.type === 'formula_del' && op.text === seg.raw)
      return `<li class="${changed ? 'changed' : 'kept'}"><span class="tag">${changed ? '已变化' : '未改动'}</span><code>${escapeHtml(seg.raw)}</code><span class="ln">行 ${seg.line ?? index + 1}</span></li>`
    })
  const s = result.stats
  return `<div class="diff-cols">
<div class="col"><h4>原文</h4><div class="body">${original.join('')}</div></div>
<div class="col"><h4>改后</h4><div class="body">${polished.join('')}</div></div>
</div>
<div class="formula-register"><h4>公式块（不参与改写）<span class="tag">${s.formulaUnchanged} 未改动${s.formulaChanged ? ` · ${s.formulaChanged} 需核对` : ''}</span></h4><ul>${formulas.join('') || '<li class="kept">本文段无公式</li>'}</ul></div>`
}

/**
 * One-line summary for logs and tool output.
 * @param {string} before - original.
 * @param {string} after - polished.
 * @param {object} [options] - see {@link wordDiff}.
 * @returns {{ text: string, stats: object, changed: boolean }} the summary.
 */
export function diffSummary(before, after, options = {}) {
  const result = wordDiff(before, after, options)
  const s = result.stats
  const text = `+${s.tokensAdded}/-${s.tokensRemoved} 词 · 相似度 ${s.similarity} · 公式 ${s.formulaUnchanged} 处不变${s.formulaChanged ? ` · ${s.formulaChanged} 处变化‼` : ''}`
  return { text, stats: s, changed: result.changed }
}

/** Multiset comparison of formula spans. */
function compareMath(left, right) {
  const pool = new Map()
  for (const span of right) {
    const key = norm(span.raw)
    const bucket = pool.get(key) ?? []
    bucket.push(span)
    pool.set(key, bucket)
  }
  const same = []
  const lost = []
  for (const span of left) {
    const bucket = pool.get(norm(span.raw))
    if (bucket !== undefined && bucket.length > 0) same.push(bucket.shift())
    else lost.push(span)
  }
  const added = []
  for (const bucket of pool.values()) added.push(...bucket)
  return { same, lost, added }
}

/** Tokenize prose: whitespace, CJK single characters, latin words, other marks. */
function tokenize(text) {
  const source = String(text ?? '')
  if (source.length === 0) return []
  return source.match(new RegExp(TOKEN_RE.source, 'g')) ?? [source]
}

/**
 * LCS diff on token arrays, trimmed at both ends and guarded by a cell budget.
 * @param {string[]} a - original tokens.
 * @param {string[]} b - rewritten tokens.
 * @param {boolean} [first] - whether this is the leading region (spacing glue).
 * @returns {Array<{ type: string, text: string }>} ops.
 */
function diffTokens(a, b, first = true) {
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1
  let tailA = a.length
  let tailB = b.length
  while (tailA > head && tailB > head && a[tailA - 1] === b[tailB - 1]) { tailA -= 1; tailB -= 1 }
  const ops = []
  if (head > 0) ops.push({ type: 'eq', text: a.slice(0, head).join('') })
  const midA = a.slice(head, tailA)
  const midB = b.slice(head, tailB)
  if (midA.length === 0 && midB.length === 0) {
    // nothing changed in the middle
  } else if (midA.length * midB.length > CELL_BUDGET) {
    if (midA.length > 0) ops.push({ type: 'del', text: midA.join('') })
    if (midB.length > 0) ops.push({ type: 'ins', text: midB.join('') })
  } else {
    ops.push(...lcsOps(midA, midB))
  }
  if (tailA < a.length) ops.push({ type: 'eq', text: a.slice(tailA).join('') })
  if (ops.length === 0 && first) ops.push({ type: 'eq', text: '' })
  return mergeAdjacent(ops)
}

/** Classic LCS backtrack producing ordered eq/del/ins ops. */
function lcsOps(a, b) {
  const n = a.length
  const m = b.length
  const width = m + 1
  const table = new Uint32Array((n + 1) * width)
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i * width + j] = a[i] === b[j]
        ? table[(i + 1) * width + j + 1] + 1
        : Math.max(table[(i + 1) * width + j], table[i * width + j + 1])
    }
  }
  const ops = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) { ops.push({ type: 'eq', text: a[i] }); i += 1; j += 1 }
    else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) { ops.push({ type: 'del', text: a[i] }); i += 1 }
    else { ops.push({ type: 'ins', text: b[j] }); j += 1 }
  }
  while (i < n) ops.push({ type: 'del', text: a[i++] })
  while (j < m) ops.push({ type: 'ins', text: b[j++] })
  return ops
} /** Join runs of the same type so the output stays readable. */
function mergeAdjacent(ops) {
  const out = []
  for (const op of ops) {
    const last = out[out.length - 1]
    if (last !== undefined && last.type === op.type) last.text += op.text
    else out.push({ ...op })
  }
  return out.filter(op => op.text.length > 0 || op.type === 'eq')
}

/** Shared fraction of the two sides, measured in characters. */
function charSimilarity(ops) {
  let same = 0
  let edited = 0
  for (const op of ops) {
    if (op.type === 'eq' || op.type === 'formula') same += op.text.trim().length
    else if (op.type === 'ins' || op.type === 'del' || op.type === 'formula_ins' || op.type === 'formula_del') edited += op.text.trim().length
  }
  const total = 2 * same + edited
  return total === 0 ? 1 : Math.round((2 * same / total) * 1000) / 1000
}

/** Whitespace-normalised identity key. */
function norm(value) {
  return String(value).replace(/\s+/g, ' ').trim()
}

function clip(value, size) {
  const text = norm(value)
  return text.length > size ? `${text.slice(0, size)}…` : text
}

/** Escape for HTML text nodes. */
function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}
