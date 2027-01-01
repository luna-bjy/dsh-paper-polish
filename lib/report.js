/**
 * One-pass manuscript report.
 *
 * `polish_preflight` answers "may I submit this?" with eight summary lines. That is
 * the wrong shape for the other question a writer actually asks — "what do I fix
 * first, in what order?" — because every probe has its own vocabulary, its own
 * ordering, and its own idea of severity. This module flattens every deterministic
 * probe into one ranked finding list and then groups it into fix batches, so the
 * output is a work queue rather than a table of verdicts.
 *
 * Design constraints:
 *   - Composition only. No new heuristics live here; each rule id comes from a probe.
 *   - Zero model calls. Everything measured is computable locally and repeatably.
 *   - Tolerant by shape. Probes return `findings` / `rows` / `issues` / `hotspots` /
 *     `missing` / `todos` depending on when they were written, so extraction walks a
 *     list of field names instead of assuming one contract.
 *   - A failing probe degrades to one low finding; the report never fails because a
 *     scanner threw.
 * @module
 */

import { lintText } from './lint.js'
import { checkRefs } from './refs.js'
import { inspectMath } from './math.js'
import { checkTemplate } from './template.js'
import { auditRubric } from './rubric.js'
import { traceScore } from './trace.js'
import { checkGrammar } from './grammar.js'
import { checkStats } from './stats.js'
import { checkBib } from './bib.js'
import { gptSignature } from './gpt.js'
import { assess as assessHumanize } from './humanize.js'
import { assessEnglish } from './english.js'
import { scan as scanIssues } from './scan.js'
import { captionRefEcho } from './caption.js'

/** Probe ids in reporting order. */
export const REPORT_PROBES = [
  'lint', 'refs', 'math', 'template', 'caption', 'bib', 'grammar', 'stats',
  'rubric', 'trace', 'gpt', 'humanize', 'english', 'scan',
]

const LABELS = {
  lint: '写作门',
  refs: '交叉引用',
  math: '公式与符号',
  template: '章节结构',
  caption: '图表题注',
  bib: '文献库',
  grammar: '英文用法',
  stats: '统计报告',
  rubric: '评分点',
  trace: 'AI 痕迹',
  gpt: 'GPT 句式',
  humanize: '人味',
  english: '英文写作',
  scan: '综合诊断',
  discourse: '跨段落模板',
  figmatch: '图表数字',
}

/**
 * Which existing tool actually fixes a probe's findings. Surfaced so the writer can
 * act on the report without guessing which of twenty-nine tools to open.
 */
const TOOLS = {
  lint: 'polish_lint（按 todos 逐条机械修）',
  refs: 'polish_refs + 手工改 \\ref/\\label 编号',
  math: 'polish_math（符号与单位需在源里定性）',
  template: 'polish_template（补章/调顺序）',
  caption: 'polish_caption action=draft',
  bib: 'polish_bib action=check / crosscheck',
  grammar: 'polish_grammar（规则型，可机械修）',
  stats: 'polish_stats（写法机械修；标签/数值矛盾需作者核对）',
  rubric: 'polish_rubric（缺项要补内容，不是改措辞）',
  trace: 'polish_humanize / polish_rewrite mode=native',
  gpt: 'polish_gpt repair（先吃免费的结构修）+ polish_rewrite mode=degpt',
  humanize: 'polish_humanize deai',
  english: 'polish_rewrite mode=native',
  scan: 'polish_rewrite',
  discourse: 'polish_rewrite mode=native（打散段落模具）',
  figmatch: '手工核对数字来源（图表数据不可见，不自动改）',
}

/** Mechanical fixes that a single pass can clear without judgement. */
const INSTANT = /^(spacing|space|punctuation|escape|fullwidth|cjk|unit|number-format|caption-period|cite-spacing|hardcoded-ref|dup|trailing|comma|article|doubled|braces|env)/i
/** Findings that need the author to add information, not reword it. */
const EVIDENCE = /(claim|evidence|missing|coverage|unsupported|无引用|缺口|缺项|未提供|未说明)/i
/** Rewrites that touch language rather than structure. */
const LANGUAGE = /(gpt|trace|humanize|english|scan|style|passive|nominal|rhythm|tone|cliche|buzzword)/i

/** Map every probe's own severity vocabulary onto one four-level scale. */
function severityOf(value) {
  const raw = String(value ?? '').toLowerCase()
  if (/fail|high|risk|critical|error|‼/.test(raw)) return 'high'
  if (/warn|medium|risk|major/.test(raw)) return 'medium'
  if (/info|low|minor|advisory|note/.test(raw)) return 'low'
  return 'info'
}

/** Decide how much human effort a finding costs, which drives the fix order. */
function costOf(probe, rule, message) {
  const key = `${rule} ${message}`
  if (EVIDENCE.test(key)) return 'evidence'
  if (probe === 'stats' && /effect_label_mismatch/.test(String(rule))) return 'manual'
  if (probe === 'lint' || probe === 'grammar' || probe === 'bib' || probe === 'caption' || probe === 'stats') {
    return INSTANT.test(String(rule)) ? 'instant' : 'manual'
  }
  if (probe === 'refs' || probe === 'math' || probe === 'template' || probe === 'figmatch') return 'manual'
  if (LANGUAGE.test(probe)) return 'rewrite'
  return 'manual'
}

/** Fix-order rank: cheap mechanical wins first, then correctness, then language. */
const COST_RANK = { instant: 0, manual: 1, rewrite: 2, evidence: 3 }
const SEVERITY_RANK = { high: 0, medium: 1, low: 2, info: 3 }

/**
 * Pull a list of finding-shaped objects out of a probe result. Probes disagree on
 * field names, so the first known shape that holds an array wins; scalar-only
 * results contribute a single synthetic row from their verdict.
 */
function rowsOf(result) {
  if (result === null || typeof result !== 'object') return []
  for (const field of ['findings', 'rows', 'issues', 'hotspots', 'missing', 'problems', 'todos']) {
    const value = result[field]
    if (Array.isArray(value) && value.length > 0) return value
  }
  return []
}

/** Normalise one raw probe row into the shared finding shape. */
function findingFrom(probe, raw, fallbackMessage) {
  const source = raw && typeof raw === 'object' ? raw : { message: String(raw ?? '') }
  // `polish_scan` issues carry their explanation in `note` (with `excerpt` for
  // the sentence); without it the scan probe reported score 62 but zero findings,
  // because every row was discarded by the empty-message filter below.
  const message = String(source.message ?? source.detail ?? source.label ?? source.note ?? source.text ?? source.title ?? fallbackMessage ?? '').replace(/\s+/g, ' ').trim()
  const rule = String(source.rule ?? source.id ?? source.kind ?? source.tell ?? source.code ?? '') || 'general'
  const fix = String(source.fix ?? source.recommendation ?? source.action ?? '').replace(/\s+/g, ' ').trim()
  const line = Number.isFinite(Number(source.line)) ? Number(source.line) : Number.isFinite(Number(source.lineNumber)) ? Number(source.lineNumber) : 0
  return {
    probe,
    label: LABELS[probe] ?? probe,
    rule,
    severity: severityOf(source.severity ?? source.level ?? source.status ?? (typeof source === 'object' && source.verdict ? source.verdict : '')),
    line,
    message: message.slice(0, 200),
    cost: costOf(probe, rule, message),
    ...(fix ? { fix: fix.slice(0, 160) } : {}),
    ...(source.key ? { key: String(source.key) } : {}),
  }
}

/** Numeric threshold with the same fallback the trace detector's `positive()` uses. */
function thresholdOf(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

/**
 * The trace / GPT measurements that `assessHumanize` would otherwise recompute for
 * itself, provided the report already measured them under equivalent options.
 * A direct caller that passes different overrides to the trace / gpt probes and to
 * humanize must keep the fresh scan, so any mismatch simply omits that entry.
 * @param {object} options - runReport options (humanize / trace / gpt overrides).
 * @param {object} measured - raw probe results keyed by probe id.
 * @returns {{ trace?: object, gpt?: object }} reusable measurements.
 */
function humanizePrecomputed(options = {}, measured = {}) {
  const out = {}
  const human = options.humanize ?? {}
  const trace = options.trace ?? {}
  if (measured.trace !== undefined
    && thresholdOf(human.threshold, 6) === thresholdOf(trace.threshold, 6)
    && JSON.stringify(human.buzzwords ?? null) === JSON.stringify(trace.buzzwords ?? null)) {
    out.trace = measured.trace
  }
  const gpt = options.gpt ?? {}
  if (measured.gpt !== undefined && JSON.stringify(human.detect ?? null) === JSON.stringify(gpt.detect ?? null)) {
    out.gpt = measured.gpt
  }
  return out
}

/**
 * Run the whole deterministic sweep.
 * @param {string} source - manuscript source (tex/typ/md/txt).
 * @param {{ format?: string, template?: string, bib?: string, checks?: string[], precomputed?: object, extras?: Record<string, object[]>, limit?: number, lint?: object, trace?: object, humanize?: object, scan?: object, gpt?: object, english?: object, templateOpts?: object, captionOpts?: object, rubricOpts?: object }} [options] - `extras` carries probes wired by the caller (discourse, figmatch) so this module stays free of their internals. `lint` / `trace` / `humanize` / `scan` / `gpt` / `english` are per-probe option overrides resolved from the project configuration by the caller, so the one-pass report measures with the same thresholds, vocabulary and family switches as the standalone tools. `templateOpts` / `captionOpts` / `rubricOpts` carry the `.polishrc` limits for the template, caption-echo and rubric probes the same way. `format` stays authoritative for every probe.
 * @returns {{ ok: boolean, verdict: string, score: number, findings: object[], fixOrder: object[], bySeverity: object, probes: object[], stats: object, note: string }} report.
 */
export function runReport(source, options = {}) {
  const src = String(source ?? '')
  const format = options.format ?? 'tex'
  const template = options.template ?? 'cumcm'
  const bib = String(options.bib ?? '')
  const wanted = Array.isArray(options.checks) && options.checks.length > 0
    ? REPORT_PROBES.filter(id => options.checks.includes(id))
    : REPORT_PROBES
  const precomputed = options.precomputed ?? {}
  const limit = Number.isFinite(Number(options.limit)) && Number(options.limit) > 0 ? Number(options.limit) : 400

  const findings = []
  const probes = []
  let reused = 0
  let failed = 0
  // Raw results of probes already run, so the humanize probe can reuse the trace /
  // gpt measurements this report just made instead of letting assess() recompute both.
  const measured = {}

  const run = (id, fn) => {
    if (!wanted.includes(id)) return
    if (precomputed[id] !== undefined && precomputed[id] !== null) {
      reused += 1
      measured[id] = precomputed[id]
      collect(id, precomputed[id])
      return
    }
    if (id === 'bib' && bib.trim().length === 0) {
      probes.push({ id, label: LABELS.bib, status: 'skipped', findings: 0, note: '未提供 .bib（传 bib 或 bibFile 才跑）' })
      return
    }
    let result = null
    try {
      result = fn()
    } catch (error) {
      failed += 1
      probes.push({ id, label: LABELS[id], status: 'error', findings: 0, note: `探针异常：${String(error?.message ?? error).slice(0, 120)}` })
      findings.push({
        probe: id, label: LABELS[id], rule: 'probe-error', severity: 'low', line: 0,
        message: `${LABELS[id]} 探针未能运行：${String(error?.message ?? error).slice(0, 120)}`,
        cost: 'manual', fix: '报告该探针结果不可用，勿据此判断稿件干净',
      })
      return
    }
    measured[id] = result
    collect(id, result)
  }

  function collect(id, result) {
    let rawRows = []
    try {
      rawRows = rowsOf(result)
    } catch (error) {
      // A probe that returns a shape this module cannot read is a bug in the probe,
      // not a reason to lose the whole report.
      failed += 1
      probes.push({ id, label: LABELS[id] ?? id, status: 'error', findings: 0, score: 0, verdict: '', note: `结果形状异常：${String(error?.message ?? error).slice(0, 120)}` })
      findings.push({
        probe: id, label: LABELS[id] ?? id, rule: 'probe-error', severity: 'low', line: 0,
        message: `${LABELS[id] ?? id} 探针返回了无法解析的结果：${String(error?.message ?? error).slice(0, 120)}`,
        cost: 'manual', fix: '不要据此判断稿件干净',
      })
      return
    }
    const taken = rawRows.map(row => findingFrom(id, row))
      .filter(row => row.message !== '')
    let status = 'pass'
    if (taken.some(row => row.severity === 'high')) status = 'fail'
    else if (taken.length > 0) status = 'warn'
    probes.push({
      id,
      label: LABELS[id] ?? id,
      status,
      findings: taken.length,
      score: Number.isFinite(Number(result?.score)) ? Number(result.score) : 0,
      verdict: String(result?.verdict ?? ''),
    })
    findings.push(...taken)
  }

  run('lint', () => lintText(src, { ...(options.lint ?? {}), format, limit }))
  run('refs', () => checkRefs(src, { format }))
  run('math', () => inspectMath(src, { format, limit }))
  run('template', () => checkTemplate(src, { template, format, ...(options.templateOpts ?? {}) }))
  run('caption', () => captionRefEcho(src, { format, ...(options.captionOpts ?? {}) }))
  run('bib', () => checkBib(bib, { tex: src, limit }))
  run('grammar', () => checkGrammar(src, { limit }))
  run('stats', () => checkStats(src, { limit }))
  run('rubric', () => auditRubric(src, { template, format, withMath: false, ...(options.rubricOpts ?? {}) }))
  run('trace', () => traceScore(src, { ...(options.trace ?? {}), format }))
  run('gpt', () => gptSignature(src, { ...(options.gpt ?? {}), format }))
  run('humanize', () => assessHumanize(src, {
    ...(options.humanize ?? {}),
    format,
    precomputed: humanizePrecomputed(options, measured),
  }))
  run('english', () => assessEnglish(src, { ...(options.english ?? {}), format }))
  run('scan', () => scanIssues(src, { ...(options.scan ?? {}), format }))

  // Probes the caller owns (newer than this module, or needing extra inputs).
  for (const [id, result] of Object.entries(options.extras ?? {})) {
    if (result === undefined || result === null) continue
    if (!probes.some(row => row.id === id)) collect(id, result)
  }

  /* ------------------------------------------------------------ reduction */

  findings.sort((a, b) => (SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity])
    || (COST_RANK[a.cost] - COST_RANK[b.cost])
    || (a.line - b.line)
    || a.probe.localeCompare(b.probe))

  const bySeverity = {
    high: findings.filter(row => row.severity === 'high').length,
    medium: findings.filter(row => row.severity === 'medium').length,
    low: findings.filter(row => row.severity === 'low').length,
    info: findings.filter(row => row.severity === 'info').length,
  }

  // Batch by probe+rule: one mechanical sweep usually clears a whole family, and a
  // writer who sees "17 rows, same cause" fixes it once instead of seventeen times.
  const batches = new Map()
  for (const row of findings) {
    const key = `${row.probe}:${row.rule}`
    if (!batches.has(key)) {
      batches.set(key, { probe: row.probe, rule: row.rule, cost: row.cost, severity: row.severity, ids: [], lines: [], sample: row.message, fix: row.fix })
    }
    const batch = batches.get(key)
    batch.ids.push(row.rule)
    if (row.line > 0 && batch.lines.length < 12) batch.lines.push(row.line)
    if (SEVERITY_RANK[row.severity] < SEVERITY_RANK[batch.severity]) batch.severity = row.severity
    if (COST_RANK[row.cost] < COST_RANK[batch.cost]) batch.cost = row.cost
  }
  const fixOrder = [...batches.values()]
    .map((batch, index) => ({
      batch: index + 1,
      probe: batch.probe,
      label: LABELS[batch.probe] ?? batch.probe,
      rule: batch.rule,
      severity: batch.severity,
      cost: batch.cost,
      count: batch.ids.length,
      lines: batch.lines,
      sample: batch.sample.slice(0, 160),
      ...(batch.fix ? { fix: batch.fix } : {}),
      tool: TOOLS[batch.probe] ?? 'polish_scan',
    }))
    .sort((a, b) => (SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity])
      || (COST_RANK[a.cost] - COST_RANK[b.cost])
      || b.count - a.count)
    .map((batch, index) => ({ ...batch, batch: index + 1, why: whyFor(batch) }))

  // Blocking policy stays identical to preflight: only hard mechanical faults stop
  // a submission, so this report never contradicts the preflight verdict.
  const hardProbes = findings.filter(row => row.severity === 'high' && ['lint', 'refs', 'bib'].includes(row.probe))
  const score = Math.max(0, 100
    - hardProbes.length * 6
    - findings.filter(row => row.severity === 'high' && !hardProbes.includes(row)).length * 2
    - findings.filter(row => row.severity === 'medium').length
    - Math.min(10, failed * 3))
  const verdict = hardProbes.length > 0 ? 'fail' : findings.some(row => row.severity === 'high' || row.severity === 'medium') ? 'warn' : 'pass'

  const stats = {
    findings: findings.length,
    shown: Math.min(findings.length, limit),
    batches: fixOrder.length,
    probes: probes.length,
    pass: probes.filter(row => row.status === 'pass').length,
    warn: probes.filter(row => row.status === 'warn').length,
    fail: probes.filter(row => row.status === 'fail').length,
    skipped: probes.filter(row => row.status === 'skipped').length,
    errors: failed,
    reused,
    byCost: {
      instant: findings.filter(row => row.cost === 'instant').length,
      manual: findings.filter(row => row.cost === 'manual').length,
      rewrite: findings.filter(row => row.cost === 'rewrite').length,
      evidence: findings.filter(row => row.cost === 'evidence').length,
    },
  }

  const note = verdict === 'pass'
    ? `${probes.length} 个探针跑完，没有 high/medium 级问题${stats.skipped ? `（${stats.skipped} 项因缺输入跳过）` : ''}。`
    : verdict === 'fail' && hardProbes.length > 0
      ? `${hardProbes.length} 条硬性缺陷（${[...new Set(hardProbes.map(row => row.label))].join('、')}），先按 fixOrder 修完再谈润色。`
      : `无阻断项，但有 ${bySeverity.high + bySeverity.medium} 条值得处理（其中 ${stats.byCost.instant} 条可机械修完）；建议从第 1 批开始：${fixOrder[0]?.label ?? ''} · ${fixOrder[0]?.tool ?? ''}。`

  return {
    ok: true,
    verdict,
    score,
    findings,
    fixOrder,
    bySeverity,
    probes,
    stats,
    note,
  }
}

/** One-line reason a batch sits where it sits in the queue. */
function whyFor(batch) {
  if (batch.cost === 'instant') return '机械改动，一轮可清完，先做掉以减少噪音'
  if (batch.cost === 'evidence') return '需要补事实或数据，改措辞消不掉，留给你自己判断'
  if (batch.cost === 'rewrite') return '语言层问题，建议改写；改写前后都要过 polish_check 守恒'
  if (batch.severity === 'high') return '影响输出正确性，优先于任何润色'
  return '结构性核对，改完再跑一次本报告确认收敛'
}

/**
 * Render the report as Markdown, ordered by severity then by fix cost.
 * @param {object} result - output of {@link runReport}.
 * @param {string} [label] - manuscript label.
 * @returns {string} Markdown text.
 */
export function renderReport(result, label = '(inline)') {
  const badge = { pass: '✓ PASS', warn: '⚠ WARN', fail: '‼ FAIL' }[result.verdict] ?? result.verdict
  const section = (title, rows) => rows.length === 0 ? '' : [
    `## ${title}（${rows.length}）`,
    '',
    ...rows.slice(0, 60).map(row => `- **[${row.label}${row.line ? ` L${row.line}` : ''}]** \`${row.rule}\` ${row.message}${row.fix ? ` → ${row.fix}` : ''} _(${row.cost})_`),
    rows.length > 60 ? `- … 另有 ${rows.length - 60} 条` : '',
    '',
  ].join('\n')
  const groups = ['high', 'medium', 'low', 'info'].flatMap(level => section(
    { high: '高优先 · 会影响正确性或第一印象', medium: '中优先 · 会被细心审稿人挑出', low: '低优先 · 打磨项', info: '提示' }[level],
    (result.findings ?? []).filter(row => row.severity === level),
  )).filter(Boolean)
  return [
    `# 论文总体检报告 · ${label}`,
    '',
    `**${badge}** · 准备度 ${result.score}/100 · 问题 ${result.stats.findings} 条（高 ${result.bySeverity.high} / 中 ${result.bySeverity.medium} / 低 ${result.bySeverity.low} / 提示 ${result.bySeverity.info}）`,
    '',
    '| 探针 | 结论 | 条数 | 分数 |',
    '|---|---|---|---|',
    ...(result.probes ?? []).map(row => `| ${row.label} | ${row.status.toUpperCase()} | ${row.findings} | ${row.score || row.verdict || '-'} |`),
    '',
    '## 建议修复顺序',
    '',
    '| 批次 | 位置 | 问题 | 条数 | 代价 | 用什么修 | 为什么这个顺序 |',
    '|---|---|---|---|---|---|---|',
    ...(result.fixOrder ?? []).slice(0, 20).map(row => `| ${row.batch} | ${row.label}${row.lines.length ? ` L${row.lines.slice(0, 4).join(',')}${row.lines.length > 4 ? '…' : ''}` : ''} | \`${row.rule}\` | ${row.count} | ${row.cost} | ${row.tool.replace(/\|/g, '/')} | ${row.why.replace(/\|/g, '/')} |`),
    (result.fixOrder ?? []).length > 20 ? `| … | 另有 ${result.fixOrder.length - 20} 批 | | | | | |` : '',
    '',
    ...(groups.length > 0 ? groups : ['未发现任何问题。', '']),
    `> ${result.note}`,
    '',
    `> 统计：探针 ${result.stats.probes}（pass ${result.stats.pass} / warn ${result.stats.warn} / fail ${result.stats.fail}${result.stats.skipped ? ` / skip ${result.stats.skipped}` : ''}${result.stats.errors ? ` / error ${result.stats.errors}` : ''}）· 复用已测 ${result.stats.reused} 项 · 批次 ${result.stats.batches}`,
    '',
  ].join('\n')
}
