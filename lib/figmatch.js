/**
 * Figure and table number reconciliation.
 *
 * `polish_caption` already asks whether a caption is referenced from the body and
 * whether the caption itself is well formed. It cannot answer the question a
 * reviewer actually asks: does the number the prose claims match the number the
 * figure or table shows? A paper can read perfectly and still say "a 40% gain" next
 * to a table whose columns differ by 4 percentage points.
 *
 * This module compares what the text asserts against what the caption and the table
 * cells literally contain. It is deliberately shy: a pairing is only judged when both
 * sides offer exactly one comparable value, because guessing which number belongs to
 * which quantity is how a checker loses the author's trust. Everything else is
 * reported as `unknown`, which is the honest answer when the evidence is not there.
 *
 * It reads text only. Pixels inside a figure, PDF plot data and external CSV files are
 * invisible here, and no finding ever claims otherwise.
 * @module
 */

import { lineIndex } from './lines.js'
import { splitProseSentences } from './text.js'

/** Relative tolerance when two written values are meant to be the same quantity. */
const REL_TOLERANCE = 0.02
/** Absolute tolerance so 91.4 vs 91.40 does not become a conflict. */
const ABS_TOLERANCE = 0.005
/** At most this many rows per artifact, so a 200-cell table cannot flood the panel. */
const MAX_ROWS_PER_ARTIFACT = 3

/** A written number with an optional unit or scale suffix. */
const UNITS = 'kg|mg|g|mL|ml|L|mm|cm|km|m|nm|μm|µm|K|°C|MPa|kPa|Pa|mol|mmol|Hz|kHz|MHz|GHz|W|kW|mW|V|mV|A|mA|s|ms|min'
const NUMBER_TOKEN = new RegExp(`-?\\d+(?:[.,]\\d+)*(?:\\s?(?:%|percent|pp|个百分点|倍|万|亿|${UNITS}))?`, 'g')
const UNIT_AFTER = /(kg|mg|g|mL|ml|l|mm|cm|km|m|nm|μm|µm|K|°C|C|MPa|kPa|Pa|mol|mmol|μM|uM|M|Hz|kHz|MHz|GHz|W|kW|mW|V|mV|A|mA|s|ms|μs|us|min|h|d|y)\b/
const REF_PATTERNS = /\\(?:ref|cref|autoref|eqref|pageref)\{([^}]*)\}|图\s*(\d+[a-z]?)|表\s*(\d+[a-z]?)|Figure\s+(\d+)|Table\s+(\d+)|\bFig\.?\s*(\d+)|\bTab\.?\s*(\d+)/gi
const CAPTION_RE = /\\caption\{((?:[^{}]|\{[^{}]*\})*)\}/g
const ENV_RE = /\\begin\{(figure\*?|table\*?)\}([\s\S]*?)\\end\{\1\}/g
const LABEL_RE = /\\label\{([^}]*)\}/g
const MD_TABLE_ROW = /^\s*\|.*\|\s*$/gm

/**
 * Canonicalise one written number.
 * @param {string} raw - the token as written.
 * @returns {{ display: string, value: number, kind: string, unit: string }} normalised form.
 */
export function normalizeNumber(raw) {
  const display = String(raw ?? '').trim().replace(/\s+/g, ' ')
  const numeric = Number(display.replace(/,/g, '').replace(/^(?:约|近|≈)?/, '').match(/-?\d+(?:\.\d+)?/)?.[0] ?? NaN)
  const value = Number.isFinite(numeric) ? numeric : NaN
  if (/%|percent/.test(display)) return { display, value: round6(value / 100), kind: 'percent', unit: '%' }
  if (/pp|个百分点/.test(display)) return { display, value: round6(value / 100), kind: 'pp', unit: 'pp' }
  if (/倍/.test(display)) return { display, value: round6(value), kind: 'multiple', unit: 'x' }
  if (/万/.test(display)) return { display, value: round6(value * 1e4), kind: 'count', unit: '万' }
  if (/亿/.test(display)) return { display, value: round6(value * 1e8), kind: 'count', unit: '亿' }
  const unit = (display.match(UNIT_AFTER)?.[1] ?? '').toLowerCase()
  return { display, value: round6(value), kind: unit === '' ? 'count' : 'measure', unit }
}

function round6(value) { return Number.isFinite(value) ? Math.round(value * 1e6) / 1e6 : NaN }

/** Numbers that belong to the manuscript machinery rather than to a quantity. */
function isStructural(raw, contextBefore) {
  const text = String(contextBefore ?? '').slice(-14)
  if (/\\cite\{[^}]*$/.test(text)) return true
  if (/(?:19|20)\d{2}$/.test(text.trim())) return true
  if (/(?:equation|eq\.?|section|subsection|figure|table|fig\.?|tab\.?|item|line|row|col|no\.?|图|表|第)\s*$/i.test(text)) return true
  if (/^\d{1,2}:\d{2}$/.test(String(raw))) return true
  return false
}

/** Extract every written number outside math and citation spans. */
function numbersIn(text) {
  const body = String(text ?? '')
  const stripped = body
    .replace(/\\cite[a-zA-Z]*\{[^}]*\}/g, ' ')
    .replace(/\$[^$]*\$/g, ' ')
    .replace(/\\(?:label|ref|cref|autoref|includegraphics|bibliography)\{[^}]*\}/g, ' ')
    // LaTeX escapes the percent sign: `91.4\%` must read as a percentage, not as a
    // bare 91.4 sitting next to a stray backslash. Unescape only `%`, after the math
    // spans are gone, so a `\$` can never fabricate a formula delimiter.
    .replace(/\\%/g, '%')
  const out = []
  for (const match of stripped.matchAll(NUMBER_TOKEN)) {
    const before = stripped.slice(Math.max(0, match.index - 16), match.index)
    if (isStructural(match[0], before)) continue
    const item = normalizeNumber(match[0])
    if (Number.isFinite(item.value)) out.push({ ...item, at: match.index })
  }
  return out
}

/**
 * Locate every figure/table artifact with the numbers it can be checked against.
 * @param {string} source - manuscript text.
 * @param {string} [format] - tex/typ/md/txt.
 * @returns {Array<object>} artifacts.
 */
export function collectArtifacts(source, format = 'tex') {
  const body = String(source ?? '')
  const index = lineIndex(body)
  const lineAt = offset => index.at(offset)
  const found = new Map()

  const register = (key, kind, offset, caption, cells) => {
    const existing = found.get(key)
    const row = {
      key,
      kind,
      line: lineAt(offset),
      caption: String(caption ?? '').replace(/\s+/g, ' ').trim().slice(0, 220),
      numbers: numbersIn(caption),
      cells: numbersIn(cells),
    }
    if (!existing) { found.set(key, row); return }
    existing.numbers = [...existing.numbers, ...row.numbers].slice(0, 40)
    existing.cells = [...existing.cells, ...row.cells].slice(0, 60)
    if (!existing.caption && row.caption) existing.caption = row.caption
  }

  if (format === 'tex') {
    for (const env of body.matchAll(ENV_RE)) {
      const whole = env[2]
      const label = [...whole.matchAll(LABEL_RE)].map(m => m[1])[0] ?? ''
      const caption = [...whole.matchAll(CAPTION_RE)].map(m => m[1])[0] ?? ''
      const isFigure = env[1].startsWith('figure')
      const cells = isFigure ? '' : whole.replace(CAPTION_RE, ' ')
      if (label !== '') register(label, isFigure ? 'figure' : 'table', env.index, caption, cells)
      else register(isFigure ? `figure@L${lineAt(env.index)}` : `table@L${lineAt(env.index)}`, isFigure ? 'figure' : 'table', env.index, caption, cells)
    }
  }
  // Markdown tables: the header row names the artifact, the body rows carry values.
  const mdBlocks = body.split(/\n{2,}/)
  let mdIndex = 0
  for (const block of mdBlocks) {
    const rows = block.match(MD_TABLE_ROW) ?? []
    if (rows.length >= 2) {
      const label = (block.match(/^\s*\*{0,2}(表|Table)\s*([0-9]+[a-z]?)/im) ?? [])[0] ?? `md-table@${lineAt(mdIndex)}`
      register(label.replace(/\*/g, '').trim(), 'table', mdIndex, block.split('\n')[0], rows.join('\n'))
    }
    mdIndex += block.length + 2
  }
  return [...found.values()]
}

/** True when two canonical values can be read as the same quantity. */
function agree(a, b) {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false
  if (Math.abs(a - b) <= ABS_TOLERANCE) return true
  const scale = Math.max(Math.abs(a), Math.abs(b))
  return scale > 0 && Math.abs(a - b) / scale <= REL_TOLERANCE
}

/**
 * Compare body claims with artifact values.
 * @param {string} source - manuscript text.
 * @param {{ format?: string, artifacts?: object[], limits?: object }} [options] - reuse an earlier artifact scan.
 * @returns {{ ok: boolean, verdict: string, stats: object, artifacts: object[], rows: object[], limitations: string[], note: string }} result.
 */
export function checkFigureNumbers(source, options = {}) {
  const raw = String(source ?? '')
  const format = options.format ?? 'tex'
  const limitations = [
    '只读文本：图片内的像素数值、绘图数据与外部文件不可见，涉及处一律记 unknown',
    '无法确定“哪个数字对应哪个量”时不猜配对，宁可报 unmatched',
  ]
  if (raw.trim().length === 0) {
    return {
      ok: false, verdict: 'clean', stats: emptyStats(), artifacts: [], rows: [],
      limitations, note: '没有可核对的内容', error: '没有内容',
    }
  }
  const artifacts = options.artifacts ?? collectArtifacts(raw, format)
  const index = lineIndex(raw)
  // A /g regex keeps a mutable lastIndex, and .test() would advance it: build a
  // non-global copy for membership checks so repeated calls cannot skip sentences.
  const HAS_REF = new RegExp(REF_PATTERNS.source, 'i')
  const byKey = new Map(artifacts.map(row => [row.key, row]))
  const rows = []
  let compared = 0
  let matched = 0
  let conflicts = 0
  let ambiguities = 0
  let unknown = 0

  const push = (row) => {
    const perKey = rows.filter(other => other.key === row.key).length
    if (perKey >= MAX_ROWS_PER_ARTIFACT) { row.truncated = true; return }
    rows.push(row)
  }

  // Claims: a sentence that points at a figure/table and states numbers.
  // Sentence boundaries respect decimals and abbreviations ("Fig. 2" is one
  // sentence, not "As shown in Fig." + "2, accuracy ...").
  const sentences = splitProseSentences(raw)
  const labelKind = label => /^(?:fig|figure|图)/i.test(label) ? 'figure' : /^(?:tab|table|表)/i.test(label) ? 'table' : null
  // "Table 2" is the second table in document order, whatever its \label says;
  // a literal label match still wins when the ref is not a bare number.
  const resolveRef = (ref, kind) => {
    if (/^\d+$/.test(ref)) {
      const wanted = kind ?? null
      if (wanted !== null) {
        const ordered = artifacts.filter(row => row.kind === wanted).sort((a, b) => a.line - b.line)
        const hit = ordered[Number(ref) - 1]
        if (hit !== undefined) return hit
      }
    }
    return byKey.get(ref) ?? [...byKey.values()].find(row => row.key.endsWith(ref) || row.key === `figure ${ref}` || row.key === `table ${ref}`)
  }
  for (const span of sentences) {
    const sentence = span.text
    const at = span.start
    const refs = []
    for (const match of sentence.matchAll(REF_PATTERNS)) {
      if (match[1] !== undefined) refs.push({ ref: match[1], kind: labelKind(match[1]) })
      else if (match[2] !== undefined) refs.push({ ref: match[2], kind: 'figure' })
      else if (match[3] !== undefined) refs.push({ ref: match[3], kind: 'table' })
      else if (match[4] !== undefined) refs.push({ ref: match[4], kind: 'figure' })
      else if (match[5] !== undefined) refs.push({ ref: match[5], kind: 'table' })
      else if (match[6] !== undefined) refs.push({ ref: match[6], kind: 'figure' })
      else if (match[7] !== undefined) refs.push({ ref: match[7], kind: 'table' })
    }
    if (refs.length === 0) continue
    const claim = numbersIn(sentence)
    if (claim.length === 0) continue
    const line = index.at(Math.max(0, at))
    for (const { ref, kind } of refs) {
      const artifact = resolveRef(ref, kind)
      if (!artifact) {
        push({
          rule: 'dangling', severity: 'medium', key: ref, line, bodyLine: line,
          message: `正文引用 ${ref} 并给出数字，但源里找不到对应的图表环境或标签`,
          evidence: clip(sentence), expected: '存在可核对的图表', observed: '未找到标签',
          fix: '确认 \\label 是否写错，或删除这句对不存在图表的引用', confidence: 'observed',
        })
        unknown += 1
        continue
      }
      // Caption and cells usually repeat the same figure, so collapse identical values
      // before counting candidates.
      const seenValue = new Set()
      const pool = [...artifact.numbers, ...artifact.cells].filter((item) => {
        const key = `${item.value}:${item.unit}`
        if (seenValue.has(key)) return false
        seenValue.add(key)
        return true
      })
      if (pool.length === 0) {
        push({
          rule: 'absent', severity: 'medium', key: artifact.key, line: artifact.line, bodyLine: line,
          message: `正文对 ${artifact.key} 声称了具体数值（${claim.map(row => row.display).join('、')}），但该图表标题与表体里没有任何数字可比`,
          evidence: clip(artifact.caption || sentence), expected: '图表侧至少有一个数值', observed: '无数字',
          fix: '在题注或表格里写出被引用的数值，或把正文改成不含具体数字的说法', confidence: 'observed',
        })
        unknown += 1
        continue
      }
      // Pair by quantity kind first: a percentage is only ever comparable to a
      // percentage, a multiple to a multiple, a unit-qualified measure to another
      // measure (so a mixed unit family can still be reported). This turns "two
      // numbers on each side" from an automatic give-up into a checkable case without
      // ever matching a 40% against a sample count.
      const bucket = list => {
        const map = new Map()
        for (const item of list) {
          const key = item.kind === 'measure' ? 'measure' : item.kind
          map.set(key, [...(map.get(key) ?? []), item])
        }
        return map
      }
      const claimBuckets = bucket(claim)
      const poolBuckets = bucket(pool)
      const pairs = []
      for (const [key, aRows] of claimBuckets) {
        const bRows = poolBuckets.get(key)
        if (aRows.length === 1 && bRows && bRows.length === 1) pairs.push({ a: aRows[0], b: bRows[0] })
      }
      // A value match anywhere settles the claim (and a same-value/different-kind pair
      // is the 0.4 倍 vs 40% trap), so that check stays global; a *conflict* needs the
      // stricter same-kind pairing above, so a 40% is never compared against 120 epochs.
      const anyHit = claim.map(a => ({ a, b: pool.find(other => agree(a.value, other.value)) })).find(row => row.b !== undefined)
      if (anyHit !== undefined) {
        compared += 1
        matched += 1
        const { a, b } = anyHit
        // Equal value, different family: "0.4 倍 / 40% / 40 个百分点" are not synonyms.
        if (a.kind !== b.kind && (a.kind === 'multiple' || b.kind === 'multiple' || a.kind === 'pp' || b.kind === 'pp')) {
          ambiguities += 1
          push({
            rule: 'ambiguity', severity: 'medium', key: artifact.key, line: artifact.line, bodyLine: line,
            message: `正文写「${a.display}」而图表写「${b.display}」，数值相同但「倍数 / 百分比 / 百分点」语义不同`,
            evidence: clip(artifact.caption || sentence), expected: '统一为一种表述', observed: `${a.kind} vs ${b.kind}`,
            fix: '比率变化写清是百分点还是相对百分比（0.4 倍 ≠ 40% ≠ 40 个百分点）', confidence: 'derived',
          })
        }
        continue
      }
      // Nothing agrees, and there is no unique same-kind pairing either: guessing which
      // number belongs to which quantity is worse than saying nothing.
      if (pairs.length === 0) {
        const many = claim.length > 1 || pool.length > 1
        push({
          rule: 'unmatched', severity: 'low', key: artifact.key, line: artifact.line, bodyLine: line,
          message: many
            ? `${artifact.key} 与正文各有多个数字（正文 ${claim.length} 个 / 图表 ${pool.length} 个），且没有一个量纲能唯一对应`
            : `${artifact.key} 与正文各只有一个数字，但量纲不同（正文 ${claim[0]?.kind ?? '?'} / 图表 ${pool[0]?.kind ?? '?'}），无法比较`,
          evidence: clip(sentence), expected: '同一量纲的单一数值',
          observed: many ? '无法配对' : `${claim[0]?.display ?? '?'} vs ${pool[0]?.display ?? '?'}`,
          fix: '在正文里点名具体行列或指标名，核对才能自动进行', confidence: 'observed',
        })
        unknown += 1
        continue
      }
      // Every uniquely paired kind is checked on its own, so a sentence carrying two
      // quantities (a rate and a multiple) reports both instead of only the first.
      compared += pairs.length
      for (const { a, b } of pairs) {
        if (a.unit !== '' && b.unit !== '' && a.unit !== b.unit) {
          conflicts += 1
          push({
            rule: 'unit', severity: 'high', key: artifact.key, line: artifact.line, bodyLine: line,
            message: `正文「${a.display}」与图表「${b.display}」单位不同族（${a.unit} vs ${b.unit}），数值也不对应`,
            evidence: clip(artifact.caption || sentence), expected: '同一单位族', observed: `${a.unit}/${b.unit}`,
            fix: '换算后统一单位，或在正文注明换算依据', confidence: 'derived',
          })
          continue
        }
        conflicts += 1
        push({
          rule: 'drift', severity: 'high', key: artifact.key, line: artifact.line, bodyLine: line,
          message: `正文声称 ${a.display}，${artifact.kind === 'table' ? '表格' : '题注'}里是 ${b.display}`,
          evidence: clip(artifact.caption || sentence), expected: b.display, observed: a.display,
          fix: '以实测/表内数据为准改正文数字，或说明两者量的是不同对象', confidence: 'observed',
        })
      }
    }
  }

  /* --------------------------------------------------- wording vs trend */

  for (const artifact of artifacts) {
    const pool = [...artifact.numbers, ...artifact.cells]
    if (artifact.kind !== 'table' || pool.length < 2) continue
    const first = pool[0].value
    const last = pool[pool.length - 1].value
    if (!Number.isFinite(first) || !Number.isFinite(last) || first === last) continue
    const rising = last > first
    const mentions = [...raw.matchAll(new RegExp(`(?:${escapeRe(artifact.key)}|(?:表|Table)\\s*${escapeRe(artifact.key.split(':').pop() ?? '')})`, 'gi'))]
    for (const mention of mentions.slice(0, 4)) {
      const window = raw.slice(Math.max(0, mention.index - 200), mention.index + 300)
      const down = /(?:下降|降低|减少|回落|decrease|drop|declin|reduc)/i.test(window)
      const up = /(?:上升|提高|增加|增长|提升|increase|rise|improve|gain)/i.test(window)
      if ((down && rising && !up) || (up && !rising && !down)) {
        push({
          rule: 'direction', severity: 'medium', key: artifact.key, line: index.at(mention.index), bodyLine: index.at(mention.index),
          message: `正文称${down ? '下降' : '上升'}，但 ${artifact.key} 的首末值 ${pool[0].display} → ${pool[pool.length - 1].display} 方向相反`,
          evidence: clip(window), expected: down ? '递减数据' : '递增数据', observed: rising ? '递增' : '递减',
          fix: '核对是取错了行列，还是措辞反了', confidence: 'derived',
        })
        break
      }
    }
  }

  const truncated = rows.filter(row => row.truncated)
  const shown = rows.filter(row => !row.truncated)
  const conflictsFinal = shown.filter(row => ['drift', 'unit'].includes(row.rule)).length
  const verdict = conflictsFinal > 0 ? 'risk' : shown.length > 0 ? 'warn' : 'clean'
  const stats = {
    figures: artifacts.filter(row => row.kind === 'figure').length,
    tables: artifacts.filter(row => row.kind === 'table').length,
    claims: sentences.filter(span => HAS_REF.test(span.text) && numbersIn(span.text).length > 0).length,
    compared, matched,
    conflicts: conflictsFinal,
    ambiguities: shown.filter(row => row.rule === 'ambiguity').length,
    unknown,
    omitted: truncated.length,
  }
  return {
    ok: true,
    verdict,
    stats,
    artifacts: artifacts.map(row => ({
      key: row.key, kind: row.kind, line: row.line, label: row.caption,
      numbers: row.numbers.slice(0, 12).map(item => ({ raw: item.display, normalized: String(item.value), unit: item.unit, role: 'caption' })),
      cells: row.cells.slice(0, 12).map(item => ({ raw: item.display, normalized: String(item.value), unit: item.unit, role: 'cell' })),
    })),
    rows: shown,
    limitations,
    note: conflictsFinal > 0
      ? `${conflictsFinal} 处正文数字与图表不一致，另有 ${stats.ambiguities} 处表述歧义、${stats.unknown} 处无法自动配对。`
      : stats.unknown > 0
        ? `没有发现确定的冲突；${stats.unknown} 处因无法唯一配对而未判定。`
        : artifacts.length === 0 ? '源里没有可核对的图表。' : '正文与图表的数值一致。',
  }
}

function emptyStats() {
  return { figures: 0, tables: 0, claims: 0, compared: 0, matched: 0, conflicts: 0, ambiguities: 0, unknown: 0, omitted: 0 }
}

function clip(text) { return String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 120) }

function escapeRe(value) { return String(value ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&') }

/**
 * One-line Chinese summary for a tool result.
 * @param {object} result - output of {@link checkFigureNumbers}.
 * @param {string} [label] - manuscript label.
 * @returns {string} report text.
 */
export function renderFigmatch(result, label = '(inline)') {
  const BADGE = { clean: '✓ 一致', warn: '⚠ 待核', risk: '‼ 冲突' }
  const s = result.stats ?? emptyStats()
  return [
    `${BADGE[result.verdict] ?? result.verdict} — 图表数字核对 · ${label}`,
    `图 ${s.figures} · 表 ${s.tables} · 含数值的引用句 ${s.claims} · 可配对 ${s.compared}（一致 ${s.matched}）`,
    `冲突 ${s.conflicts} · 表述歧义 ${s.ambiguities} · 无法判定 ${s.unknown}${s.omitted ? ` · 已截断 ${s.omitted} 条` : ''}`,
    ...(result.rows ?? []).slice(0, 12).map(row => `  · [${row.rule}] ${row.key} L${row.bodyLine ?? row.line} ${row.message}`),
    ...(result.limitations ?? []).map(note => `※ ${note}`),
    result.note,
  ].filter(Boolean).join('\n')
}

/**
 * Todo lines ready to merge into an audit report.
 * @param {object} result - output of {@link checkFigureNumbers}.
 * @returns {string[]} prioritized Chinese todo strings.
 */
export function figmatchTodos(result) {
  return (result?.rows ?? []).map(row => `[图表数字] ${row.key} ${row.message} → ${row.fix}`)
}
