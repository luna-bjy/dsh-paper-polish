/**
 * Cross-reference integrity: figures, tables, numbered equations, sections, and
 * bibliography keys. A reviewer notices a “图 4” that never exists long before a
 * comma in the wrong place, and a broken `\ref` silently becomes “??” in the PDF.
 * This module lists every dangling, unused, and gapped reference with its line, and
 * never edits anything.
 * @module
 */

import { extractFormulas } from './formula.js'
import { lineIndex } from './lines.js'

/** Everything the checker can report. */
export const REF_KINDS = Object.freeze([
  'label_broken', 'label_duplicate', 'label_unused', 'caption_missing',
  'figure_gap', 'figure_unused', 'table_gap', 'table_unused',
  'equation_gap', 'cite_missing', 'cite_unused', 'reference_gap', 'image_missing',
])

/**
 * Check cross-references in one manuscript.
 * @param {string} text - full source.
 * @param {{ format?: string, files?: string[], checkUnused?: boolean }} [options] - `files` enables image-existence checks.
 * @returns {{ verdict: string, stats: object, findings: Array<object>, inventory: object, omitted: number, note: string }} the report.
 */
export function checkRefs(text, options = {}) {
  const source = String(text ?? '')
  const format = options.format ?? 'tex'
  const files = Array.isArray(options.files) ? options.files.map(value => String(value).replace(/\\/g, '/')) : undefined
  const findings = []
  const indexed = lineIndex(source)
  const push = (kind, severity, index, target, detail, fix) => {
    const line = typeof index === 'number' ? indexed.at(index) : index
    findings.push({ kind, severity, line, where: `行 ${line}`, target, detail, fix, excerpt: clip(indexed.text(line)) })
  }

  if (source.trim().length === 0) {
    return { verdict: 'clean', stats: emptyStats(), findings: [], inventory: { labels: [], cites: [] }, omitted: 0, note: '没有内容可检查。' }
  }

  // --- labels and references -------------------------------------------------
  const labels = new Map()
  for (const match of source.matchAll(/\\label\{([^{}]+)\}/g)) {
    const list = labels.get(match[1]) ?? []
    list.push(match.index ?? 0)
    labels.set(match[1], list)
  }
  for (const [label, hits] of labels) {
    if (hits.length > 1) push('label_duplicate', 'medium', hits[1], label, `\\label{${label}} 定义 ${hits.length} 次`, '保留一处，其余改独立标签')
  }
  const referenced = new Map()
  for (const match of source.matchAll(/\\(?:eqref|ref|autoref|cref|nameref|pageref)\{([^{}]+)\}/g)) {
    for (const key of String(match[1]).split(',')) {
      const name = key.trim()
      if (name.length > 0) referenced.set(name, match.index ?? 0)
    }
  }
  for (const [label, index] of referenced) {
    if (!labels.has(label)) push('label_broken', 'high', index, label, `引用 ${label} 没有对应 \\label`, '补 label 或修正引用键')
  }
  if (options.checkUnused !== false) {
    for (const [label, hits] of labels) {
      if (!referenced.has(label) && /^(fig|tab|eq|section|ch)\b|[.:_-]?(fig|tab|eq)/i.test(label)) {
        push('label_unused', 'low', hits[0], label, `\\label{${label}} 从未被引用`, '确认图表是否需要正文点名，或删标签')
      }
    }
  }
  // Typst labels and references. Gated on the format: in LaTeX an e-mail address
  // ("alice@university.edu") or any literal @ is not a reference, and treating it
  // as one produced a high-severity false "label_broken".
  const typLabels = new Map()
  if (format === 'typ') {
    for (const match of source.matchAll(/<([A-Za-z][A-Za-z0-9:_-]*)>/g)) typLabels.set(match[1], match.index ?? 0)
    for (const match of source.matchAll(/(?<![A-Za-z0-9._%+-])@([A-Za-z][A-Za-z0-9:_-]*)/g)) {
      const name = match[1]
      if (!typLabels.has(name) && !/^[0-9]/.test(name)) push('label_broken', 'high', match.index ?? 0, name, `Typst 引用 @${name} 没有对应 <label>`, '补 label 或改引用名')
    }
  }

  // --- figure / table / equation counters -----------------------------------
  const figures = countEnvs(source, ['figure', 'float', 'subfigure'])
  const tables = countEnvs(source, ['table', 'tabular', 'longtable'])
  const captions = (source.match(/\\caption/g) ?? []).length
  if (figures + tables > captions) {
    push('caption_missing', 'medium', 0, 'figure/table', `图表环境 ${figures + tables} 个，\\caption 仅 ${captions} 处`, '每个图表都要有自解释的题注')
  }
  const mdImages = [...source.matchAll(/!\[([^\]\n]{0,200})\]\(([^)\n]{1,600})\)/g)]
  const mdPaths = mdImages.map(match => ({ path: String(match[2]).split('?')[0].split('#')[0].replace(/^\.\//, ''), index: match.index ?? 0 }))
  const missingImages = files === undefined ? [] : mdPaths.filter(item => item.path.length > 0 && !/^(https?:|data:)/.test(item.path)
    && !files.some(file => file.endsWith(item.path)))
  for (const item of missingImages) {
    push('image_missing', 'high', item.index, item.path, `图片路径不存在：${item.path}`, '确认文件已随稿打包，或修正相对路径')
  }

  const usedFig = collectNumbers(source, ['图\\s*(\\d+)', 'fig(?:ure)?\\.?\\s*(\\d+)', 'pl\\.\\s*(\\d+)'])
  const usedTab = collectNumbers(source, ['表\\s*(\\d+)', 'table\\.?\\s*(\\d+)'])
  const usedEq = collectNumbers(source, ['式\\s*[（(]?(\\d+)', 'eq(?:uation)?\\.?\\s*[（(]?(\\d+)', '\\\\(\\d+)'])
  reportGaps('figure', usedFig, Math.max(figures, mdImages.length), push, '图')
  reportGaps('table', usedTab, tables, push, '表')
  const eqBlocks = numberedEquations(source)
  if (usedEq.length > 0) {
    const highest = Math.max(...usedEq)
    if (highest > eqBlocks) {
      const marker = source.indexOf(`式(${highest})`)
      const loose = marker >= 0 ? -1 : (source.match(new RegExp(`(?:式|Equation|Eq\\.?)\\s*[（(]?\\s*${highest}\\b`, 'i'))?.index ?? -1)
      const at = marker >= 0 ? marker : loose
      push('equation_gap', 'medium', Math.max(0, at), `式(${highest})`, `正文引用到式(${highest})，但编号公式只有 ${eqBlocks} 个`, '补公式编号，或改用 \\eqref 指向真实标签')
    }
    const gaps = missing(usedEq, eqBlocks)
    if (gaps.length > 0) {
      push('equation_gap', 'low', 0, gaps.join(','), `编号公式共 ${eqBlocks} 个，正文从未引用第 ${gaps.slice(0, 8).join('、')} 号`, '未引用的编号公式建议在分析中点名，或去掉编号')
    }
  }

  // --- bibliography ----------------------------------------------------------
  const bibkeys = [...source.matchAll(/\\bibitem(?:\[[^\]]*\])?\s*\{([^}]*)\}/g)].map(match => ({ key: match[1], index: match.index ?? 0 }))
  const bibSet = new Set(bibkeys.map(item => item.key))
  const cited = new Map()
  for (const match of source.matchAll(/\\(?:cite|citep|citet|citealp|citeauthor|citeyear)\{([^}]*)\}/g)) {
    for (const key of String(match[1]).split(',')) {
      const name = key.trim()
      if (name.length === 0) continue
      cited.set(name, match.index ?? 0)
    }
  }
  for (const [key, index] of cited) {
    if (bibSet.size > 0 && !bibSet.has(key)) push('cite_missing', 'high', index, key, `\\cite{${key}} 在文献表中不存在`, '补 \\bibitem 或修正引用键')
  }
  for (const item of bibkeys) {
    if (!cited.has(item.key)) push('cite_unused', 'low', item.index, item.key, `文献 ${item.key} 列出了但正文从未引用`, '删除多余条目，或在相关论述处引用')
  }
  const numbered = [...source.matchAll(/^\s*\[(\d{1,3})\]/gm)].map(match => Number(match[1]))
  if (numbered.length >= 3) {
    const ordered = [...new Set(numbered)].sort((a, b) => a - b)
    const highest = ordered[ordered.length - 1]
    const holes = missing(ordered, highest)
    if (holes.length > 0) push('reference_gap', 'medium', 0, holes.join(','), `参考文献编号从 1 到 ${highest}，缺 ${holes.slice(0, 8).join('、')}`, '重排编号或补齐条目')
  }
  const citedMarks = [...source.matchAll(/(?<![\\a-z])\[(\d{1,3})\]/gi)].map(match => Number(match[1]))
  if (numbered.length >= 3 && citedMarks.length > 0) {
    const declared = new Set(numbered)
    const ghosts = [...new Set(citedMarks.filter(value => !declared.has(value) && value <= numbered.length + 2))]
    for (const value of ghosts.slice(0, 6)) {
      push('reference_gap', 'high', 0, `[${value}]`, `正文引用 [${value}]，但文献表里没有这一条`, '补条目或改引用编号')
    }
  }

  const high = findings.filter(row => row.severity === 'high').length
  const stats = {
    labels: labels.size + typLabels.size,
    referenced: referenced.size,
    figures,
    tables,
    captions,
    equations: eqBlocks,
    formulas: extractFormulas(source, format).length,
    bibitems: bibkeys.length,
    cited: cited.size,
    images: mdImages.length,
    imagesMissing: missingImages.length,
    high,
  }
  const verdict = high > 0 ? 'risk' : findings.length > 0 ? 'warn' : 'clean'
  return {
    verdict,
    stats,
    findings: findings.sort((a, b) => severityRank(b.severity) - severityRank(a.severity) || a.line - b.line),
    inventory: { labels: [...labels.keys()], referenced: [...referenced.keys()], bibitems: bibkeys.map(item => item.key), cited: [...cited.keys()] },
    omitted: 0,
    note: verdict === 'clean'
      ? '交叉引用完整：图表编号、公式标签与文献键未发现断链。'
      : '只报告位置，不自动修改引用；编译后再核对一次最稳。',
  }
}

/** Count `\begin{env}` … `\end{env}` pairs for the given environments. */
function countEnvs(source, envs) {
  let total = 0
  for (const env of envs) {
    const open = (source.match(new RegExp(`\\\\begin\\{${env}\\}`, 'g')) ?? []).length
    if (open > 0) total += open
  }
  return total
}

/** Collect the numbers actually referenced in prose. */
function collectNumbers(source, patterns) {
  const out = new Set()
  for (const pattern of patterns) {
    for (const match of source.matchAll(new RegExp(pattern, 'gi'))) {
      const value = Number(match[1])
      if (Number.isFinite(value) && value > 0 && value < 500) out.add(value)
    }
  }
  return [...out].sort((a, b) => a - b)
}

/** Report references beyond the declared count and gaps below it. */
function reportGaps(kind, used, declared, push, label) {
  if (used.length === 0 || declared <= 0) return
  const highest = Math.max(...used)
  if (highest > declared) {
    push(`${kind}_gap`, 'high', 0, `${label}${highest}`, `正文引用 ${label}${highest}，但全文只有 ${declared} 个${label}`, '补上该图表，或改引用到已存在的编号')
  }
  const holes = missing(used, declared)
  if (holes.length > 0) {
    push(`${kind}_unused`, 'low', 0, holes.join(','), `${label}共 ${declared} 个，正文未提到第 ${holes.slice(0, 8).join('、')} 号`, '每个图表都应在正文被点名说明')
  }
}

/** Numbered equation blocks (equation/align without a star). */
function numberedEquations(source) {
  let count = 0
  for (const match of source.matchAll(/\\begin\{(equation|align|alignat|gather|multline|eqnarray)\}([\s\S]{0,4000}?)\\end\{\1\}/g)) {
    if (/\\notag|\*/.test(match[2])) continue
    count += 1
  }
  if (count === 0) count = (source.match(/\$\$/g) ?? []).length / 2
  return Math.floor(count)
}

/** Which numbers in 1..max are absent. */
function missing(used, max) {
  const set = new Set(used)
  const out = []
  for (let value = 1; value <= max; value++) if (!set.has(value)) out.push(value)
  return out
}

function severityRank(severity) {
  return severity === 'high' ? 2 : severity === 'medium' ? 1 : 0
}

function clip(value, size = 90) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  return text.length > size ? `${text.slice(0, size)}…` : text
}

function emptyStats() {
  return {
    labels: 0, referenced: 0, figures: 0, tables: 0, captions: 0, equations: 0,
    formulas: 0, bibitems: 0, cited: 0, images: 0, imagesMissing: 0, high: 0,
  }
}
