/**
 * Maths statics: scan the formulas and symbols of a manuscript and report
 * undefined variables, overloaded notation, unit misuse, subscript drift, broken
 * cross-references, and unbalanced maths groups. This module never rewrites
 * anything — a formula is the author's claim, so the only permitted action is to
 * point at it with a line number and let the human decide.
 * @module
 */

import { extractFormulas, stripFormulas } from './formula.js'
import { lineIndex } from './lines.js'

/** Everything this inspector can report, for the schema and the panel. */
export const MATH_FINDING_KINDS = Object.freeze([
  'symbol_undefined', 'symbol_overload', 'case_confusion', 'unit_unknown', 'unit_inconsistent',
  'unit_missing', 'percent_vs_fraction', 'subscript_mismatch', 'index_origin_mismatch',
  'formula_bracket_unbalanced', 'formula_env_unclosed', 'ref_broken', 'ref_unused', 'dup_label',
  'math_prose_gap', 'eq_ref_style', 'variable_definition', 'zh_connective_near_formula',
])

/** Commands that are operators or functions, not variables. */
const NOT_VARS = new Set([
  'sin', 'cos', 'tan', 'log', 'ln', 'exp', 'max', 'min', 'lim', 'sup', 'inf', 'det', 'dim',
  'deg', 'gcd', 'arg', 'ker', 'mod', 'Pr', 'tr', 'rank', 'sign', 'var', 'cov', 'diag',
  'mathbf', 'mathrm', 'mathit', 'mathcal', 'mathbb', 'boldsymbol', 'text', 'textit', 'textbf',
  'left', 'right', 'frac', 'dfrac', 'tfrac', 'sqrt', 'sum', 'prod', 'int', 'iint', 'oint',
  'cdot', 'times', 'div', 'pm', 'mp', 'leq', 'geq', 'neq', 'approx', 'equiv', 'sim', 'propto',
  'infty', 'partial', 'nabla', 'alpha', 'beta', 'gamma', 'delta', 'epsilon', 'varepsilon',
  'zeta', 'eta', 'theta', 'vartheta', 'iota', 'kappa', 'lambda', 'mu', 'nu', 'xi', 'rho',
  'sigma', 'tau', 'upsilon', 'phi', 'varphi', 'chi', 'psi', 'omega',
  'Gamma', 'Delta', 'Theta', 'Lambda', 'Xi', 'Pi', 'Sigma', 'Upsilon', 'Phi', 'Psi', 'Omega',
  'label', 'ref', 'eqref', 'autoref', 'cref', 'cite', 'quad', 'qquad', 'hspace', 'langle', 'rangle',
  'lceil', 'rceil', 'lfloor', 'rfloor', 'bigl', 'bigr', 'Bigl', 'Bigr', 'operatorname',
])

/** Symbols that are conventional enough not to need a definition sentence. */
/**
 * Notation so standard it needs no sentence: the base of the natural logarithm and
 * the imaginary unit. Decision variables such as x, y, m or n are deliberately NOT
 * listed — an undefined main variable is exactly what this checker must surface.
 */
const SELF_DEFINED = new Set(['e', 'i', 'j'])

/** Definition phrasings; each carries one capture group for the symbol itself. */
const S = '\\$?\\s*([A-Za-z])(?:\\s*_\\{?[A-Za-z0-9]\\}?)?\\$?'
const DEFINE_HINTS = [
  `其中\\s*${S}`, `这里\\s*${S}`, `设\\s*${S}`, `令\\s*${S}`, `记\\s*${S}`,
  `${S}\\s*表示`, `${S}\\s*为[\\u4e00-\\u9fff]`, `${S}\\s*是[\\u4e00-\\u9fff]`, `${S}\\s*代表`,
  `\\bwhere\\s+${S}`, `\\blet\\s+${S}`, `${S}\\s+denotes`, `${S}\\s+is\\s+(?:the|defined)`,
  `${S}\\s+represents`, `\\bwith\\s+${S}\\s*=`, `\\bfor\\s+${S}\\s*=`, `${S}\\s*=\\s*[-\\d.]`,
]

/** Unit families: base unit plus the aliases seen in papers. */
const FAMILIES = {
  length: { base: 'm', units: { m: 1, km: 1000, cm: 0.01, mm: 0.001, 'μm': 1e-6, 'µm': 1e-6, um: 1e-6, nm: 1e-9, dm: 0.1, inch: 0.0254, ft: 0.3048 } },
  time: { base: 's', units: { s: 1, ms: 0.001, us: 1e-6, 'μs': 1e-6, 'µs': 1e-6, ns: 1e-9, min: 60, h: 3600, hr: 3600, hour: 3600, d: 86400, day: 86400 } },
  mass: { base: 'kg', units: { kg: 1, g: 0.001, mg: 1e-6, 'μg': 1e-9, 'µg': 1e-9, t: 1000, ton: 1000, lb: 0.4536 } },
  amount: { base: 'mol', units: { mol: 1, mmol: 0.001, 'μmol': 1e-6, 'µmol': 1e-6, umol: 1e-6 } },
  volume: { base: 'L', units: { L: 1, l: 1, mL: 0.001, ml: 0.001, 'μL': 1e-6, 'µL': 1e-6, uL: 1e-6, dL: 0.1, cm3: 0.001, mm3: 1e-6 } },
  temperature: { base: 'K', units: { K: 1, C: 1, '°C': 1, '℃': 1 } },
  energy: { base: 'J', units: { J: 1, kJ: 1000, MJ: 1e6, cal: 4.184, kcal: 4184, eV: 1.602e-19, keV: 1.602e-16, MeV: 1.602e-13 } },
  power: { base: 'W', units: { W: 1, kW: 1000, MW: 1e6, mW: 0.001, GW: 1e9 } },
  pressure: { base: 'Pa', units: { Pa: 1, kPa: 1000, MPa: 1e6, GPa: 1e9, hPa: 100, bar: 1e5, mbar: 100, atm: 101325, 'mmHg': 133.322 } },
  frequency: { base: 'Hz', units: { Hz: 1, kHz: 1000, MHz: 1e6, GHz: 1e9, 'rpm': 0.0166667 } },
  speed: { base: 'm/s', units: { 'm/s': 1, 'km/h': 0.277778, 'm·s^-1': 1, 'ms^-1': 1 } },
  area: { base: 'm2', units: { 'm2': 1, 'cm2': 0.0001, 'mm2': 1e-6, 'km2': 1e6, ha: 10000, 'm²': 1 } },
}

/** Every known unit token, mapped to its family. */
const UNIT_INDEX = (() => {
  const map = new Map()
  for (const [family, entry] of Object.entries(FAMILIES)) {
    for (const unit of Object.keys(entry.units)) {
      if (!map.has(unit)) map.set(unit, family)
    }
  }
  return map
})()

/** Words that follow a number but are never units. */
const NOT_UNITS = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'of', 'to', 'in', 'on', 'at', 'by', 'as', 'is', 'are', 'was', 'were', 'no', 'or', 'if', 'vs', 'et', 'al', 'doi', 'vol', 'pp', 'fig', 'tab', 'eq', 'ref', 'step', 'iteration', 'sample', 'node', 'user', 'epoch'])

/**
 * Inspect the maths of a manuscript.
 * @param {string} text - full text or excerpt.
 * @param {{ format?: string, limit?: number, checkRefs?: boolean, maxSymbols?: number }} [options] - scope knobs.
 * @returns {{ verdict: string, stats: object, findings: Array<object>, symbols: Array<object>, omitted: number, note: string }} the report (warnings only; nothing is rewritten).
 */
export function inspectMath(text, options = {}) {
  const source = String(text ?? '')
  // Line lookup used to rescan the whole document for every symbol/reference;
  // on a real manuscript that is O(chars × hits). Build the index once instead.
  const lines = lineIndex(source)
  const format = options.format ?? 'tex'
  const limit = positive(options.limit, 40)
  const maxSymbols = positive(options.maxSymbols, 60)
  const findings = []
  const push = (kind, severity, line, detail, fix, excerpt, symbol) => {
    findings.push({
      kind, severity, line, where: `行 ${line}`, detail, fix,
      excerpt: clip(excerpt ?? ''),
      ...(symbol === undefined || symbol === '' ? {} : { symbol }),
    })
  }

  if (source.trim().length === 0) {
    return { verdict: 'clean', stats: emptyStats(), findings: [], symbols: [], omitted: 0, note: '没有内容可检查。' }
  }

  const spans = extractFormulas(source, format)
  const prose = stripFormulas(source, format)
  const symbols = collectSymbols(source, spans, lines)
  const definedLines = collectDefinitions(source, spans.filter(span => span.kind === 'block').map(span => [span.start, span.end]), lines)
  const indexVars = collectIndexVars(source)

  // 1. Undefined symbols.
  for (const symbol of symbols.values()) {
    const defined = definedLines.has(symbol.key ?? symbol.symbol) || definedLines.has(symbol.base)
    symbol.defined = defined
    if (NOT_VARS.has(symbol.base) || isGreek(symbol.symbol) || SELF_DEFINED.has(symbol.base)) continue
    if (indexVars.has(symbol.base) && symbol.subscripts.length === 0) continue
    if (defined) continue
    push('symbol_undefined', 'medium', symbol.firstLine,
      `符号 ${symbol.display} 在公式中使用，全文未见定义`,
      '在首次出现处补「其中 X 为…」或记号表条目',
      lines.text(symbol.firstLine), symbol.display)
  }

  // 2. One symbol, two stated meanings.
  for (const [key, list] of definedLines.entries()) {
    if (!Array.isArray(list) || list.length < 2) continue
    const distinct = [...new Set(list.map(row => row.core).filter(Boolean))]
    if (distinct.length < 2) continue
    if (distinct.some((a, i) => distinct.some((b, j) => i !== j && (a.includes(b) || b.includes(a))))) continue
    push('symbol_overload', 'high', list[1].line,
      `${key} 在行 ${list.map(row => row.line).join(' 与行 ')} 被赋予不同含义：${distinct.slice(0, 2).join(' / ')}`,
      '换一个下标或字母，避免同一符号两义',
      lines.text(list[1].line), key)
  }

  // 3. Case confusion.
  const byBase = new Map()
  for (const row of symbols.values()) byBase.set(row.base, (byBase.get(row.base) ?? 0) + row.count)
  for (const base of byBase.keys()) {
    if (base !== base.toLowerCase()) continue
    const upper = base.toUpperCase()
    if (upper === base || !byBase.has(upper)) continue
    if (NOT_VARS.has(base) || NOT_VARS.has(upper)) continue
    if (byBase.get(base) < 2 || byBase.get(upper) < 2) continue
    const row = [...symbols.values()].find(item => item.base === upper)
    push('case_confusion', 'low', row?.firstLine ?? 1,
      `${base} 与 ${upper} 都作为变量出现（${byBase.get(base)} 次 / ${byBase.get(upper)} 次），确认是否刻意区分`,
      '若同一含义请统一写法；否则在符号表里分别列出',
      lines.text(row?.firstLine ?? 1), `${base}/${upper}`)
  }

  // 4. Units.
  const unitHits = collectUnits(source, format)
  const byFamily = new Map()
  for (const hit of unitHits) {
    const family = UNIT_INDEX.get(hit.unit)
    if (family === undefined) {
      if (looksLikeUnit(hit.unit)) {
        push('unit_unknown', 'low', hit.line, `可疑单位「${hit.unit}」（数值 ${hit.value}）不在常用单位表`, '确认单位写法与量纲', hit.excerpt)
      }
      continue
    }
    const bucket = byFamily.get(family) ?? new Map()
    const list = bucket.get(hit.unit) ?? []
    list.push(hit)
    bucket.set(hit.unit, list)
    byFamily.set(family, bucket)
  }
  for (const [family, bucket] of byFamily) {
    if (bucket.size < 2) continue
    const parts = [...bucket.entries()].map(([unit, list]) => `${unit}×${list.length}(行 ${list[0].line})`)
    push('unit_inconsistent', 'medium', [...bucket.values()][0][0].line,
      `${family} 量纲混用：${parts.join(' vs ')}`,
      '统一到一种单位，或在表内注明换算关系',
      [...bucket.values()][0][0].excerpt)
  }

  // 5. Percent versus fraction side by side.
  for (const sentence of sentenceRanges(source)) {
    if (!/[^\d]0?\.\d+/.test(sentence.text)) continue
    if (!/\d+(?:\.\d+)?\s*%/.test(sentence.text)) continue
    push('percent_vs_fraction', 'low', sentence.line,
      '同一句里既有小数又有百分数表达比例', '统一成百分数或统一成小数', sentence.text)
  }

  // 6. Subscripts and index ranges.
  checkSubscripts(source, symbols, lines, push)

  // 7. Formula integrity.
  for (const span of spans) {
    const broken = unbalanced(span.raw)
    if (broken !== undefined) {
      push('formula_bracket_unbalanced', 'high', span.line, `公式内 ${broken} 不配对`, '补齐定界符后再编译验证', span.raw)
    }
  }
  for (const env of new Set([...source.matchAll(/\\begin\{([a-zA-Z*+]+)\}/g)].map(match => match[1]))) {
    const open = (source.match(new RegExp(`\\\\begin\\{${escapeRe(env)}\\}`, 'g')) ?? []).length
    const close = (source.match(new RegExp(`\\\\end\\{${escapeRe(env)}\\}`, 'g')) ?? []).length
    if (open !== close) push('formula_env_unclosed', 'high', lines.at(source.indexOf(`\\begin{${env}}`)), `\\begin{${env}} ${open} 处、\\end{${env}} ${close} 处不匹配`, '补齐环境闭合', '')
  }

  // 8. Cross-references.
  if (options.checkRefs !== false) checkReferences(source, lines, push)

  // 9. Consecutive display maths without connecting prose.
  const gaps = proseGaps(spans)
  for (const gap of gaps) {
    push('math_prose_gap', 'low', gap.line, `连续 ${gap.run} 个行间公式之间没有文字衔接`, '补一句「由式(n)可得…」说明推导动机', '')
  }

  const ordered = findings.sort((a, b) => severityRank(b.severity) - severityRank(a.severity) || a.line - b.line)
  const stats = {
    formulas: spans.length,
    blockFormulas: spans.filter(span => span.kind === 'block').length,
    inlineFormulas: spans.filter(span => span.kind === 'inline').length,
    symbols: symbols.size,
    defined: definedLines.size,
    undefinedSymbols: ordered.filter(row => row.kind === 'symbol_undefined').length,
    conflicts: ordered.filter(row => row.kind === 'symbol_overload').length,
    units: unitHits.length,
    unitIssues: ordered.filter(row => row.kind.startsWith('unit_')).length,
    subscriptIssues: ordered.filter(row => row.kind === 'subscript_mismatch' || row.kind === 'index_origin_mismatch').length,
    refIssues: ordered.filter(row => row.kind.startsWith('ref_') || row.kind === 'dup_label').length,
    mathLines: spans.length,
  }
  const verdict = ordered.some(row => row.severity === 'high') ? 'risk' : ordered.length > 0 ? 'warn' : 'clean'
  return {
    verdict,
    stats,
    findings: ordered.slice(0, limit),
    symbols: [...symbols.values()].sort((a, b) => b.count - a.count).slice(0, maxSymbols),
    omitted: Math.max(0, ordered.length - limit),
    note: verdict === 'clean'
      ? '数学静态检查通过：符号、单位、下标与公式引用未发现风险。'
      : '本模块只告警：公式内容不会被自动修改。',
  }
}

/** Variable symbols harvested from every formula span, with true source lines. */
function collectSymbols(source, spans, lines) {
  const map = new Map()
  const pattern = /\\([A-Za-z]+)|([A-Za-z])(?:_\{?([0-9A-Za-z*+\-|]+)\}?)?(?:\^\{?[^{\s}\\]*\}?)?/g
  const targets = spans.length > 0 ? spans : [{ raw: source, start: 0 }]
  for (const span of targets) {
    const body = cleanFormulaBody(span.raw)
    pattern.lastIndex = 0
    for (const match of body.matchAll(pattern)) {
      if (match[1] !== undefined) continue
      const base = match[2]
      const sub = (match[3] ?? '').replace(/\|/g, ',').replace(/[+\-*|,]+$/, '')
      const key = sub ? `${base}_${sub}` : base
      const row = map.get(key)
      // Only a first occurrence needs its line: resolving the line for every
      // repeated letter of a prose fallback meant tens of thousands of binary
      // searches that add() then ignored. Repeat handling mirrors add() exactly.
      if (row === undefined) {
        add(map, key, base, sub, lines.at(span.start + (match.index ?? 0)))
      } else {
        row.count += 1
        if (sub && !row.subscripts.includes(sub)) row.subscripts.push(sub)
      }
    }
  }
  return map
}

/**
 * Drop the scaffolding inside a formula so only real variables remain: environment
 * markers, label/ref arguments and text blocks would otherwise contribute letters
 * that look like undefined symbols.
 * @param {string} raw - one formula span.
 * @returns {string} maths-only content of the same length.
 */
function cleanFormulaBody(raw) {
  const body = String(raw ?? '')
  // Inline `$x_i$` spans usually carry no command at all: skip both global
  // replaces when there is no backslash to strip.
  if (!body.includes('\\')) return body
  return body
    .replace(/\\(?:begin|end|label|ref|eqref|autoref|cref|pageref|text|textbf|textit|mathrm|mathbf|nonumber|notag)\{[^{}]*\}/g, (hit) => ' '.repeat(hit.length))
    .replace(/\\[A-Za-z@]+\*?/g, (hit) => ' '.repeat(hit.length))
}

/** Insert or bump one symbol row. */
function add(map, key, base, subscript, line) {
  const display = subscript ? `${base}_${subscript}` : base
  const row = map.get(key)
  if (row === undefined) {
    map.set(key, { symbol: key, display, base, count: 1, firstLine: line, defined: false, subscripts: subscript ? [subscript] : [], superscripts: [], kinds: ['latin'] })
    return
  }
  row.count += 1
  if (subscript && !row.subscripts.includes(subscript)) row.subscripts.push(subscript)
}

/**
 * Where a symbol is introduced, with the short object of each definition.
 * Hits inside a display formula are ignored: `y = \sum …` is an equation, not a
 * sentence saying what `y` means, and treating it as a definition hides the one
 * symbol most in need of a definition.
 * @param {string} source - full document.
 * @param {Array<[number, number]>} [blockRanges] - character ranges of display maths.
 * @returns {Map<string, Array<{ line: number, core: string }>>} definitions per symbol.
 */
export function collectDefinitions(source, blockRanges = [], lines = lineIndex(source)) {
  const map = new Map()
  const ranges = [...blockRanges].sort((a, b) => a[0] - b[0])
  // Binary search the last block starting at/before the hit; display maths is
  // non-overlapping, so that is the only range that can contain it.
  const inBlock = (at) => {
    let lo = 0
    let hi = ranges.length - 1
    let found = -1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      if (ranges[mid][0] <= at) { found = mid; lo = mid + 1 } else hi = mid - 1
    }
    return found >= 0 && at < ranges[found][1]
  }
  for (const pattern of DEFINE_HINTS) {
    for (const match of source.matchAll(new RegExp(pattern, 'gi'))) {
      const symbol = match[1]
      if (symbol === undefined || NOT_VARS.has(symbol)) continue
      const at = match.index ?? 0
      if (inBlock(at)) continue
      const line = lines.at(at)
      const list = map.get(symbol) ?? []
      if (!list.some(row => row.line === line)) list.push({ line, core: meaningCore(lines.text(line), symbol) })
      map.set(symbol, list)
    }
  }
  return map
}

/** The thing a definition sentence says the symbol is, for overload comparison. */
export function meaningCore(line, symbol) {
  const bare = `\\$?\\s*${symbol}(?:\\s*_\\{?[A-Za-z0-9]\\}?)?\\$?\\s*`
  const zh = line.match(new RegExp(`${bare}(?:表示|代表|为|是)\\s*([\\u4e00-\\u9fff]{1,8})`))
  if (zh !== null) return zh[1]
  const en = line.match(new RegExp(`${bare}\\s+(?:denotes|represents|means)\\s+(?:the\\s+|a\\s+)?([A-Za-z0-9\\- ]{2,24})`, 'i'))
  if (en !== null) return en[1].trim().toLowerCase().split(/\s+/).slice(-2).join(' ')
  return ''
}

/** Indices bound by a sum/product/forall, which need no definition sentence. */
function collectIndexVars(source) {
  const set = new Set()
  for (const match of source.matchAll(/\\(?:sum|prod|int|lim|forall)_(?:\{)?([A-Za-z])\s*=/g)) set.add(match[1])
  for (const match of source.matchAll(/\bfor\s+([A-Za-z])\s*[=:<]/g)) set.add(match[1])
  return set
}

/** Numeric + unit occurrences, with line and raw context. */
function collectUnits(source, format) {
  const prose = stripFormulas(source, format)
  const out = []
  const lines = prose.split('\n')
  lines.forEach((line, index) => {
    for (const match of line.matchAll(/(\d+(?:[.,]\d+)?)\s*([A-Za-zµμÅ°℃%][A-Za-zµμÅ°℃%/·*.^0-9-]{0,11})/g)) {
      const unit = match[2].replace(/[.,;)]+$/, '')
      if (unit.length === 0 || NOT_UNITS.has(unit.toLowerCase())) continue
      if (/%/.test(unit)) continue
      if (/^[A-Za-z]$/.test(unit) && !UNIT_INDEX.has(unit)) continue
      out.push({ value: match[1], unit, line: index + 1, excerpt: line.trim().slice(0, 90) })
    }
  })
  return out
}

/** Heuristic: an unknown token counts as a unit only if it shares a known atom. */
function looksLikeUnit(token) {
  if (token.length < 2 || token.length > 12) return false
  if (!/[a-zA-Zµμ]/.test(token)) return false
  if (/^(and|the|for|with|that|this|from|then|else|case|data|set|node|user)$/i.test(token)) return false
  const lower = token.toLowerCase()
  for (const atom of UNIT_INDEX.keys()) {
    if (atom.length >= 2 && lower.includes(atom.toLowerCase())) return true
  }
  return false
}

/** Subscript consistency: index origin and range versus the symbols used. */
function checkSubscripts(source, symbols, lines, push) {
  const ranges = [...source.matchAll(/\\(?:sum|prod|int)_\{([A-Za-z])\s*=\s*(\d+)(?:\s*\\(?:leq|le|lt))?\s*\}^\{?([0-9A-Za-z+\\{}]+)/g)]
  for (const match of ranges) {
    const [, index, from, to] = match
    const line = lines.at(match.index ?? 0)
    if (from !== '1') continue
    for (const [key, row] of symbols) {
      if (!key.endsWith(`_${index}`)) continue
      for (const subscript of row.subscripts) {
        if (subscript === '0') {
          push('index_origin_mismatch', 'medium', row.firstLine,
            `${row.display} 的下标取到 0，但此处按 ${index}=1 起算`, '统一下标起点，或在定义处说明 0 表示初值', key)
        }
      }
    }
    if (/[A-Za-z]/.test(to)) {
      const next = `${to}+1`
      for (const [key, row] of symbols) {
        if (row.subscripts.includes(next)) push('subscript_mismatch', 'low', row.firstLine, `${key} 出现在求和上界 ${to} 之外`, '核对边界或改写求和范围', key)
      }
    }
  }
}

/** LaTeX and Typst label/reference consistency. */
function checkReferences(source, lines, push) {
  const labels = new Map()
  for (const match of source.matchAll(/\\label\{([^{}]+)\}/g)) {
    const line = lines.at(match.index ?? 0)
    const list = labels.get(match[1]) ?? []
    list.push(line)
    labels.set(match[1], list)
  }
  for (const [label, lines] of labels) {
    if (lines.length > 1) push('dup_label', 'medium', lines[1], `\\label{${label}} 定义了 ${lines.length} 次`, '保留一处，其余改用不同标签', '')
  }
  const used = new Set()
  for (const match of source.matchAll(/\\(?:eqref|ref|autoref|cref|pageref)\{([^{}]+)\}/g)) {
    const key = match[1]
    used.add(key)
    if (!labels.has(key)) {
      push('ref_broken', 'high', lines.at(match.index ?? 0), `引用 \\${match[0].slice(1).split('{')[0]}{${key}} 指向不存在的标签`, '补上 \\label 或修正引用键', '')
    }
  }
  for (const match of source.matchAll(/@([A-Za-z][A-Za-z0-9:_-]*)/g)) {
    const key = match[1]
    if (/(cite|ref)/i.test(key)) continue
    used.add(key)
    if (!labels.has(key) && !new RegExp(`<${escapeRe(key)}>`).test(source)) {
      push('ref_broken', 'high', lines.at(match.index ?? 0), `Typst 引用 @${key} 没有对应的 <label>`, '补 label 或改引用名', '')
    }
  }
  for (const [label, lines] of labels) {
    if (!used.has(label) && /^eq[:.-]?/i.test(label)) push('ref_unused', 'low', lines[0], `\\label{${label}} 定义后从未被引用`, '确认编号是否需要在正文出现，或删除标签', '')
  }
}

/** Runs of display maths separated by no prose. */
function proseGaps(spans) {
  const blocks = spans.filter(span => span.kind === 'block').sort((a, b) => a.line - b.line)
  const out = []
  let run = 1
  for (let i = 1; i < blocks.length; i++) {
    if (blocks[i].line - blocks[i - 1].line <= 1) run += 1
    else {
      if (run >= 3) out.push({ line: blocks[i - run + 1].line, run })
      run = 1
    }
  }
  if (run >= 3) out.push({ line: blocks[blocks.length - run].line, run })
  return out
}

/** Bracket balance inside one formula. */
function unbalanced(raw) {
  const open = (raw.match(/\{/g) ?? []).length
  const close = (raw.match(/\}/g) ?? []).length
  if (open !== close) return `花括号 {${open} / }${close}`
  const left = (raw.match(/\\left\b/g) ?? []).length
  const right = (raw.match(/\\right\b/g) ?? []).length
  if (left !== right) return `\\left${left} / \\right${right}`
  const paren = (raw.match(/\(/g) ?? []).length
  const parenClose = (raw.match(/\)/g) ?? []).length
  if (paren !== parenClose) return `圆括号 (${paren} / )${parenClose}`
  return undefined
}

/** Sentence-ish ranges with their starting line, for local checks. */
function sentenceRanges(source) {
  const out = []
  const lines = source.split('\n')
  lines.forEach((line, index) => {
    for (const part of line.split(/(?<=[。！？;.])\s+/)) {
      if (part.trim().length > 0) out.push({ text: part.trim().slice(0, 120), line: index + 1 })
    }
  })
  return out
}

function isGreek(key) {
  return key.startsWith('\\')
}

function severityRank(severity) {
  return severity === 'high' ? 2 : severity === 'medium' ? 1 : 0
}

function clip(value, size = 90) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  return text.length > size ? `${text.slice(0, size)}…` : text
}

function escapeRe(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function positive(value, fallback) {
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? Math.floor(num) : fallback
}

function emptyStats() {
  return {
    formulas: 0, blockFormulas: 0, inlineFormulas: 0, symbols: 0, defined: 0, undefinedSymbols: 0,
    conflicts: 0, units: 0, unitIssues: 0, subscriptIssues: 0, refIssues: 0, mathLines: 0,
  }
}

/**
 * Math-prose conventions: equation-reference style, variable-definition
 * sentences, and connective wording around formulas. Uses the SAME shared
 * `lineIndex` as inspectMath so line numbers agree between the two tools.
 * Advisory only, never rewrites a formula.
 * @param {string} text - manuscript source.
 * @param {{ format?: string, limit?: number }} [options]
 * @returns {{ verdict: string, stats: object, findings: object[], note: string }}
 */
export function inspectMathProse(text, options = {}) {
  const source = String(text ?? '')
  const indexed = lineIndex(source)
  const format = options.format ?? 'tex'
  const limit = positive(options.limit, 40)
  const findings = []
  if (source.trim().length === 0) {
    return { verdict: 'clean', stats: { equationRefs: 0, eqStyles: [], refStyles: 0, undefVars: 0, zhConnectives: 0 }, findings: [], note: '没有可检查的内容。' }
  }
  const push = (kind, severity, at, detail, fix) => {
    findings.push({ kind, severity, line: indexed.at(at), where: `行 ${indexed.at(at)}`, detail, fix, excerpt: clip(indexed.text(indexed.at(at))) })
  }
  const spans = extractFormulas(source, format)
  const prose = stripFormulas(source, format)

  // 1. Equation-reference style: collect every way a numbered equation is cited.
  const styleHits = { 'Eq. (n)': 0, 'Equation (n)': 0, 'eq. (n)': 0, 'equations (n)': 0, 'bare (n)': 0 }
  for (const match of prose.matchAll(/\b(Equation|Eq\.?|equations?|eq\.?)\s*\(?\s*(\d+)\s*\)?/gi)) {
    const raw = match[1]
    if (/^equation$/i.test(raw)) styleHits['Equation (n)'] += 1
    else if (/^eq\.$/i.test(raw)) styleHits['Eq. (n)'] += 1
    else if (/^eq$/i.test(raw)) styleHits['eq. (n)'] += 1
    else styleHits['equations (n)'] += 1
  }
  // A bare "(3)" in prose that looks like an equation pointer, not a citation.
  // Skip numbers already prefixed by Eq./Equation/eq. or a \cite-style bracket.
  const bareRefs = []
  for (const match of prose.matchAll(/(?:^|[\s,;:])\((\d{1,3})\)(?=[\s,.;:]|$)/gm)) {
    const before = prose.slice(Math.max(0, (match.index ?? 0) - 14), match.index ?? 0)
    if (/\b(?:eq\.?|equation|equations)\s*$/i.test(before)) continue
    bareRefs.push(match)
    styleHits['bare (n)'] += 1
  }
  const usedStyles = Object.entries(styleHits).filter(([, n]) => n > 0).map(([name]) => name)
  if (usedStyles.length > 1) {
    const at = prose.search(/\b(?:Equation|Eq\.?|equations?|eq\.?)\s*\(?\s*\d+\s*\)?/i)
    push('eq_ref_style', 'medium', Math.max(0, at),
      `公式引用写法不统一：${usedStyles.join(' / ')}`,
      '全文统一一种，如 "Eq. (3)"；期刊惯例多为 Eq. (n) 或 Equation (n)')
  }
  for (const match of bareRefs) {
    push('eq_ref_style', 'low', (match.index ?? 0),
      `裸编号 (${match[1]}) 未标明是公式`,
      `写成 "Eq. (${match[1]})" 或 "\\eqref{…}"`)
  }
  // \eqref / \ref variants of the command itself.
  const cmdStyles = new Set([...source.matchAll(/\\(eqref|ref|autoref|cref|Equation|Eq)\b/g)].map(m => m[1]))
  if (cmdStyles.size > 2) {
    push('eq_ref_style', 'low', 0,
      `公式引用命令混用：${[...cmdStyles].join(' / ')}`,
      '统一用 \\eqref{…}（带括号的公式号）或统一用 \\ref{…}')
  }

  // 2. Variable-definition sentences: for variables used in formulas but not
  //    defined anywhere via a "where X denotes / 其中 X 为" sentence.
  const defined = collectDefinitions(source, spans.filter(s => s.kind === 'block').map(s => [s.start, s.end]), indexed)
  const symbols = collectSymbols(source, spans, indexed)
  const undefVars = []
  for (const row of symbols.values()) {
    if (NOT_VARS.has(row.base) || isGreek(row.symbol) || SELF_DEFINED.has(row.base)) continue
    if (defined.has(row.base) || defined.has(row.symbol)) continue
    if (!undefVars.includes(row.display)) undefVars.push(row.display)
  }
  if (undefVars.length > 0 && spans.length > 0) {
    const first = [...symbols.values()].find(row => undefVars.includes(row.display))
    push('variable_definition', 'medium', Math.max(0, (first?.firstLine ?? 1)),
      `公式变量首次出现缺定义句：${undefVars.slice(0, 6).join(', ')}`,
      '在公式后补一句 "where X denotes …" 或 "其中 X 为…"')
  }

  // 3. Chinese-style connectives glued to formulas in an English manuscript.
  const ZH_NEAR = /(?:由(?:上)?式|根据(?:上)?式|从(?:上)?式|由于(?:上述)?公式|因此有|可得)/g
  // A Chinese connective inside an English math narrative is itself the defect;
  // the near-formula context is noted in the detail when present, but not required.
  for (const match of prose.matchAll(ZH_NEAR)) {
    const at = match.index ?? 0
    const near = source.slice(Math.max(0, at - 80), at + 120)
    const nearFormula = /\$|\\[a-zA-Z]+|\\begin/.test(near) || spans.some(span => Math.abs(span.start - at) < 160)
    push('zh_connective_near_formula', 'low', at,
      `${nearFormula ? '公式旁' : '英文数学叙述中'}用了中文式连接「${match[0]}」`,
      '改为 "From Eq. (n) …" / "Thus …" / "where …"')
  }

  const ordered = findings.sort((a, b) => severityRank(b.severity) - severityRank(a.severity) || a.line - b.line)
  const verdict = ordered.some(f => f.severity === 'medium') ? 'warn' : 'clean'
  return {
    verdict,
    stats: {
      equationRefs: usedStyles.reduce((sum, name) => sum + styleHits[name], 0),
      eqStyles: usedStyles,
      refStyles: cmdStyles.size,
      undefVars: undefVars.length,
      zhConnectives: ordered.filter(f => f.kind === 'zh_connective_near_formula').length,
    },
    findings: ordered.slice(0, limit),
    note: ordered.length === 0
      ? '数学叙述规范：公式引用写法统一、变量有定义句、连接词为英文。'
      : '本模块只告警并与 polish_math 共用行索引；公式内容不会被自动修改。',
  }
}
