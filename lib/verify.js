/**
 * Second-opinion verification for a polish result.
 *
 * `polish_check` answers "did any fact, citation, formula or claim strength move?".
 * This module answers the follow-up question: "after polishing, is the text
 * actually better — and did the rewrite introduce new defects?" It re-uses the
 * existing detectors on both versions (readability/scan, lint gate, grammar,
 * stats, AI-trace, GPT signature, humanize) plus the paragraph guard (facts,
 * formulas, locked phrases, banned words, retention floor) and turns them into
 * one verdict, one set of normalized "higher is better" 0-100 module scores,
 * and one de-duplicated issue list that separates defects the rewrite
 * *introduced* from ones that were already in the source.
 *
 * Pure computation only: deterministic (no clock, no randomness), no file I/O,
 * no model calls. Rendering lives in `verify-view.js`.
 * @module
 */

import { guardUnit } from './guard.js'
import { scan } from './scan.js'
import { lintText } from './lint.js'
import { checkGrammar } from './grammar.js'
import { checkStats } from './stats.js'
import { assessEnglish } from './english.js'
import { scanDiscourse } from './discourse.js'
import { traceScore } from './trace.js'
import { gptSignature } from './gpt.js'
import { assess } from './humanize.js'
import { extractFormulas } from './formula.js'
import { wordDiff } from './diff.js'

/** Quality detectors that can be run on a manuscript, in display order. */
export const VERIFY_MODULES = Object.freeze([
  { id: 'scan', label: '表达与可读性', hint: '超长句、套话、名词化、口语、可读性公式' },
  { id: 'lint', label: '交付写作门 lint', hint: 'LaTeX 转义、标点、引用、题注、强断词、GPT 句式' },
  { id: 'grammar', label: '语法与搭配', hint: '冠词、易混词、中式搭配、标点空格' },
  { id: 'stats', label: '统计报告体例', hint: 'p 值、置信区间、效应量、检验统计量写法' },
  { id: 'english', label: '英文学术写作教练', hint: '段落统一、节奏、名词化、缩写、IMRaD move、时态、衔接（全部 advisory）' },
  { id: 'discourse', label: '跨段模板', hint: '同收尾/同起头/均匀节奏/相邻近义重复（分数越高越干净）' },
  { id: 'trace', label: 'AI 痕迹', hint: '词表与节奏风险句（分数越高越干净）' },
  { id: 'gpt', label: 'GPT 句式指纹', hint: '营销 / 学术 / 聊天三族句式构造（分数越高越干净）' },
  { id: 'humanize', label: '人味六维', hint: '长短句起伏、开头多样、证据锚定、套话、限定、段落结构' },
])

/** Detector ids enabled when the caller does not pass `checks`. */
export const DEFAULT_VERIFY_CHECKS = VERIFY_MODULES.map(row => row.id)

/** Guard reasons that inform without blocking (mirrors guard.js). */
const SOFT_REASONS = new Set(['formula_isolated', 'cliche_deletion'])

/** Default threshold on the normalized overall score drop before a warning fires. */
export const DEFAULT_MAX_SCORE_DROP = 8

/**
 * Normalize a `checks` array (unknown ids are dropped, empty falls back to all).
 * @param {unknown} value - caller's `checks` parameter.
 * @returns {{ checks: string[], unknown: string[] }} enabled ids and unknown ones.
 */
export function normaliseChecks(value) {
  const wanted = Array.isArray(value) ? value.map(String).map(s => s.trim().toLowerCase()).filter(Boolean) : []
  if (wanted.length === 0) return { checks: [...DEFAULT_VERIFY_CHECKS], unknown: [] }
  const known = new Set(DEFAULT_VERIFY_CHECKS)
  const checks = [...new Set(wanted.filter(id => known.has(id)))]
  const unknown = [...new Set(wanted.filter(id => !known.has(id)))]
  return { checks: checks.length > 0 ? checks : [...DEFAULT_VERIFY_CHECKS], unknown }
}

const clamp = (value, lo = 0, hi = 100) => Math.min(hi, Math.max(lo, Number(value) || 0))
const round1 = (value) => Math.round(Number(value) * 10) / 10
const round3 = (value) => Math.round(Number(value) * 1000) / 1000

/** Map any detector severity vocabulary onto high / medium / low. */
function normaliseSeverity(raw) {
  const value = String(raw ?? '').toLowerCase()
  if (value === 'fail' || value === 'high') return 'high'
  if (value === 'warn' || value === 'medium') return 'medium'
  return 'low'
}

/** Count findings by normalized severity. */
function severityCounts(findings) {
  const counts = { high: 0, medium: 0, low: 0 }
  for (const row of findings) counts[normaliseSeverity(row.severity)] += 1
  return counts
}

/** First 56 visible characters of an excerpt, whitespace-normalized. */
function preview(value, max = 56) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  return text.length > max ? `${text.slice(0, max)}…` : text
}

/** Stable identity of an issue for before/after comparison. */
function issueKey(issue) {
  return `${issue.module}|${issue.id}|${preview(issue.excerpt, 36).toLowerCase()}`
}

/**
 * Run the quality detectors on one text.
 * @param {string} text - manuscript text.
 * @param {object} [options] - `format`, `checks`, detector knobs (`threshold`, `buzzwords`, `cliches`, `detect`), `maxIssues`.
 * @returns {{ modules: Record<string, object>, issues: object[], checks: string[], unknown: string[] }} detector results.
 */
export function runDetectors(text, options = {}) {
  const source = String(text ?? '')
  const format = options.format ?? 'txt'
  const { checks, unknown } = normaliseChecks(options.checks)
  const has = id => checks.includes(id)
  const maxIssues = Number.isFinite(Number(options.maxIssues)) && Number(options.maxIssues) > 0 ? Math.floor(Number(options.maxIssues)) : 400
  const modules = {}
  const issues = []

  // Measure trace and gpt once: humanize reuses them via `precomputed` when both ran.
  const traceOptions = {
    format,
    ...(options.threshold === undefined ? {} : { threshold: options.threshold }),
    ...(options.buzzwords === undefined ? {} : { buzzwords: options.buzzwords }),
  }
  const trace = has('trace') ? traceScore(source, traceOptions) : null
  const gpt = has('gpt') ? gptSignature(source, options.detect === undefined ? {} : { detect: options.detect }) : null

  if (has('scan')) {
    const result = scan(source, {
      format,
      ...(options.maxSentenceWords === undefined ? {} : { maxWords: options.maxSentenceWords }),
      ...(options.maxSentenceChars === undefined ? {} : { maxChars: options.maxSentenceChars }),
      ...(options.cliches === undefined ? {} : { cliches: options.cliches }),
      ...(options.buzzwords === undefined ? {} : { buzzwords: options.buzzwords }),
      issueLimit: maxIssues,
    })
    const rows = result.issues ?? []
    modules.scan = {
      id: 'scan', score: clamp(result.score), verdict: result.verdict ?? '',
      counts: severityCounts(rows),
      metrics: {
        score: result.score,
        sentences: result.stats?.sentences ?? 0,
        words: result.stats?.words ?? 0,
        cjkChars: result.stats?.cjkChars ?? 0,
        avgUnits: result.stats?.avgUnits ?? 0,
        maxUnits: result.stats?.maxUnits ?? 0,
        passiveShare: result.stats?.passiveShare ?? 0,
        fkGrade: result.stats?.readability?.fkGrade ?? null,
        readingEase: result.stats?.readability?.readingEase ?? null,
        syntaxMaxNesting: result.stats?.syntax?.maxNesting ?? 0,
      },
    }
    for (const issue of rows.slice(0, maxIssues)) {
      issues.push({
        module: 'scan', id: String(issue.rule ?? 'scan_issue'), severity: normaliseSeverity(issue.severity),
        level: String(issue.severity ?? 'low'), line: 0, unit: Number.isFinite(Number(issue.sentence)) ? Number(issue.sentence) : 0,
        message: String(issue.note ?? ''), fix: String(issue.fix ?? ''), excerpt: String(issue.excerpt ?? ''),
      })
    }
  }

  if (has('lint')) {
    const result = lintText(source, {
      format,
      limit: maxIssues,
      ...(options.hedges === undefined ? {} : { hedges: options.hedges }),
      ...(options.detect === undefined ? {} : { detect: options.detect }),
      ...(options.texTidote === undefined ? {} : { texTidote: options.texTidote }),
    })
    const rows = result.findings ?? []
    const counts = severityCounts(rows)
    const warnLike = rows.filter(row => row.severity === 'warn').length
    const pass = result.verdict === 'pass'
    const score = pass ? 100 : result.verdict === 'warn' ? Math.max(40, 90 - 4 * warnLike) : Math.max(0, 45 - 8 * Math.max(1, rows.filter(row => row.severity === 'fail').length))
    modules.lint = {
      id: 'lint', score: clamp(result.verdict === 'pass' ? 100 : score), verdict: result.verdict ?? '',
      counts,
      metrics: {
        pass: pass ? 1 : 0,
        fail: rows.filter(row => row.severity === 'fail').length,
        warn: warnLike,
        info: rows.filter(row => row.severity === 'info').length,
        total: rows.length,
      },
    }
    for (const issue of rows.slice(0, maxIssues)) {
      issues.push({
        module: 'lint', id: String(issue.id ?? 'lint_issue'), severity: normaliseSeverity(issue.severity),
        level: String(issue.severity ?? 'info'), line: Number(issue.line) || 0, unit: 0,
        message: String(issue.message ?? ''), fix: String(issue.fix ?? ''), excerpt: String(issue.excerpt ?? ''),
      })
    }
  }

  if (has('grammar')) {
    const result = checkGrammar(source, { format, limit: maxIssues })
    const rows = result.findings ?? []
    const warn = rows.filter(row => row.severity === 'warn').length
    const info = rows.filter(row => row.severity === 'info').length
    modules.grammar = {
      id: 'grammar', score: clamp(100 - 10 * warn - 3 * info), verdict: result.verdict ?? '',
      counts: severityCounts(rows),
      metrics: { warn, info, total: rows.length, rules: result.stats?.rules?.length ?? 0 },
    }
    for (const issue of rows.slice(0, maxIssues)) {
      issues.push({
        module: 'grammar', id: String(issue.id ?? 'grammar_issue'), severity: normaliseSeverity(issue.severity),
        level: String(issue.severity ?? 'info'), line: Number(issue.line) || 0, unit: 0,
        message: String(issue.message ?? ''), fix: String(issue.fix ?? ''), excerpt: String(issue.excerpt ?? ''),
      })
    }
  }

  if (has('stats')) {
    const result = checkStats(source, { format, limit: maxIssues })
    const rows = result.findings ?? []
    const warn = rows.filter(row => row.severity === 'warn').length
    const info = rows.filter(row => row.severity === 'info').length
    modules.stats = {
      id: 'stats', score: clamp(100 - 10 * warn - 3 * info), verdict: result.verdict ?? '',
      counts: severityCounts(rows),
      metrics: { warn, info, total: rows.length, pValues: result.stats?.pValues ?? 0, ciCount: result.stats?.ciCount ?? 0 },
    }
    for (const issue of rows.slice(0, maxIssues)) {
      issues.push({
        module: 'stats', id: String(issue.id ?? 'stats_issue'), severity: normaliseSeverity(issue.severity),
        level: String(issue.severity ?? 'info'), line: Number(issue.line) || 0, unit: 0,
        message: String(issue.message ?? ''), fix: String(issue.fix ?? ''), excerpt: String(issue.excerpt ?? ''),
      })
    }
  }

  if (has('english')) {
    const result = assessEnglish(source, {
      format,
      limit: maxIssues,
      ...(options.detect === undefined ? {} : { detect: options.detect }),
      ...(options.acronyms === undefined ? {} : { acronyms: options.acronyms }),
    })
    const rows = result.hotspots ?? []
    modules.english = {
      id: 'english', score: clamp(result.score), verdict: result.verdict ?? '',
      counts: severityCounts(rows),
      metrics: {
        score: result.score,
        section: result.section ?? '',
        sentences: result.stats?.sentences ?? 0,
        paragraphs: result.stats?.paragraphs ?? 0,
        words: result.stats?.words ?? 0,
        advisories: rows.length,
        omitted: result.stats?.omitted ?? 0,
      },
    }
    for (const issue of rows.slice(0, maxIssues)) {
      issues.push({
        module: 'english', id: String(issue.kind ?? 'english_issue'), severity: normaliseSeverity(issue.severity),
        level: String(issue.severity ?? 'low'), line: Number(issue.line) || 0, unit: 0,
        message: String(issue.detail ?? ''), fix: String(issue.fix ?? ''), excerpt: String(issue.excerpt ?? ''),
      })
    }
  }

  if (has('discourse')) {
    const result = scanDiscourse(source, {
      format,
      ...(options.discourseLimits === undefined ? {} : { limits: options.discourseLimits }),
    })
    const rows = result.rows ?? []
    modules.discourse = {
      id: 'discourse', score: clamp(100 - (Number(result.score) || 0)), verdict: result.verdict ?? '',
      counts: severityCounts(rows),
      metrics: {
        risk: result.score ?? 0,
        paragraphs: result.stats?.paragraphs ?? 0,
        sentences: result.stats?.sentences ?? 0,
        cv: result.stats?.cv ?? 0,
        patterns: rows.length,
        distinct: new Set(rows.map(row => row.rule)).size,
      },
    }
    for (const issue of rows.slice(0, maxIssues)) {
      issues.push({
        module: 'discourse', id: `discourse_${String(issue.rule ?? 'pattern').replace(/-/g, '_')}`,
        severity: normaliseSeverity(issue.severity), level: String(issue.severity ?? 'low'),
        line: Number(issue.lines?.[0]) || 0, unit: 0,
        message: String(issue.message ?? ''), fix: String(issue.fix ?? ''), excerpt: String(issue.evidence ?? ''),
      })
    }
  }

  if (has('trace') && trace !== null) {
    const threshold = Number.isFinite(Number(options.threshold)) && Number(options.threshold) > 0 ? Number(options.threshold) : 6
    const rows = trace.sentences ?? []
    const flagged = rows.filter(row => row.risk >= threshold)
    modules.trace = {
      id: 'trace', score: clamp(100 - trace.score), verdict: trace.verdict ?? '',
      counts: { high: flagged.filter(row => row.risk >= threshold + 4).length, medium: flagged.filter(row => row.risk < threshold + 4).length, low: 0 },
      metrics: { score: trace.score, sentences: rows.length, flagged: flagged.length, maxRisk: rows.reduce((max, row) => Math.max(max, row.risk), 0) },
    }
    for (const row of flagged.slice(0, maxIssues)) {
      const high = row.risk >= threshold + 4
      issues.push({
        module: 'trace', id: 'ai_trace_sentence', severity: high ? 'high' : 'medium', level: high ? 'fail' : 'warn',
        line: Number(row.line) || 0, unit: Number(row.index) || 0,
        message: `AI 痕迹风险 ${row.risk}${row.flags?.length ? `：${row.flags.join('、')}` : ''}`,
        fix: '改写该句句式（去引导套话、换万能谓语），保留原意与数字',
        excerpt: String(row.excerpt ?? ''),
      })
    }
  }

  if (has('gpt') && gpt !== null) {
    const rows = gpt.rows ?? []
    const flagged = rows.filter(row => row.risk >= 5 && (row.flags?.length ?? 0) > 0)
    modules.gpt = {
      id: 'gpt', score: clamp(100 - gpt.score), verdict: gpt.verdict ?? '',
      counts: { high: flagged.filter(row => row.risk >= 8).length, medium: flagged.filter(row => row.risk < 8).length, low: 0 },
      metrics: { score: gpt.score, density: gpt.density ?? 0, rows: rows.length, flagged: flagged.length, signals: (gpt.signals ?? []).length },
    }
    for (const row of flagged.slice(0, maxIssues)) {
      const high = row.risk >= 8
      issues.push({
        module: 'gpt', id: 'gpt_sentence', severity: high ? 'high' : 'medium', level: high ? 'fail' : 'warn',
        line: Number(row.line) || 0, unit: Number(row.index) || 0,
        message: `GPT 句式风险 ${row.risk}：${row.flags.join('；')}`,
        fix: '按处方改写该句（去掉模板外壳 / 对举 / 三连 / 分词尾巴）',
        excerpt: String(row.excerpt ?? ''),
      })
    }
  }

  if (has('humanize')) {
    const precomputed = {}
    if (trace !== null) precomputed.trace = trace
    if (gpt !== null) precomputed.gpt = gpt
    const result = assess(source, {
      ...(options.threshold === undefined ? {} : { threshold: options.threshold }),
      ...(options.buzzwords === undefined ? {} : { buzzwords: options.buzzwords }),
      ...(options.cliches === undefined ? {} : { cliches: options.cliches }),
      ...(options.detect === undefined ? {} : { detect: options.detect }),
      ...(Object.keys(precomputed).length > 0 ? { precomputed } : {}),
    })
    const f = result.features ?? {}
    modules.humanize = {
      id: 'humanize', score: clamp(result.score), verdict: result.verdict ?? '',
      counts: { high: 0, medium: 0, low: 0 },
      metrics: {
        score: result.score,
        residual: result.residual ?? 0,
        gptScore: result.gpt?.score ?? 0,
        burstinessCV: round3(f.burstiness?.cv ?? f.rhythm?.cv ?? 0),
        openerDiversity: round3(f.openers?.diversity ?? 0),
        evidenceRatio: round3(f.evidence?.ratio ?? 0),
        clicheHits: f.cliches?.hits ?? 0,
      },
    }
  }

  return { modules, issues: issues.slice(0, maxIssues), checks, unknown }
}

/**
 * Compare formula spans between two versions as a multiset (whitespace-tolerant).
 * @param {string} before - source text.
 * @param {string} after - revised text.
 * @param {string} format - tex / typ / md / txt.
 * @returns {{ before:number, after:number, unchanged:number, lost:string[], added:string[] }} the comparison.
 */
export function compareFormulaSpans(before, after, format) {
  const canon = raw => String(raw ?? '').replace(/\s+/g, ' ').trim()
  const left = extractFormulas(before, format).map(span => span.raw)
  const right = extractFormulas(after, format).map(span => span.raw)
  const pool = new Map()
  for (const raw of right) pool.set(canon(raw), (pool.get(canon(raw)) ?? 0) + 1)
  const lost = []
  let unchanged = 0
  for (const raw of left) {
    const key = canon(raw)
    const count = pool.get(key) ?? 0
    if (count > 0) { pool.set(key, count - 1); unchanged += 1 } else lost.push(raw)
  }
  const added = []
  for (const raw of right) {
    const key = canon(raw)
    const count = pool.get(key) ?? 0
    if (count > 0) { pool.set(key, count - 1); added.push(raw) }
  }
  return { before: left.length, after: right.length, unchanged, lost, added }
}

/** Split a manuscript into non-empty paragraphs (blank-line separated). */
function paragraphsOf(text) {
  return String(text ?? '').split(/\n\s*\n/).map(part => part.trim()).filter(part => part.length > 0)
}

/**
 * Summarise paragraph-level alignment for the report (previews only, no big text).
 * @param {string} before - source text.
 * @param {string} after - revised text.
 * @param {string} format - format for formula masking inside the diff.
 * @param {number} limit - max paragraphs kept.
 * @returns {Array<object>} paragraph alignment rows.
 */
function summarizeParagraphs(before, after, format, limit) {
  const left = paragraphsOf(before)
  const right = paragraphsOf(after)
  const total = Math.max(left.length, right.length)
  const rows = []
  for (let i = 0; i < Math.min(total, limit); i += 1) {
    const a = left[i] ?? ''
    const b = right[i] ?? ''
    const diff = wordDiff(a, b, { format })
    const similarity = round3(diff.stats?.similarity ?? 0)
    const change = a === '' ? 'added' : b === '' ? 'removed' : similarity >= 0.985 ? 'same' : similarity >= 0.6 ? 'light' : 'rewritten'
    rows.push({
      index: i + 1,
      change,
      similarity,
      added: diff.stats?.tokensAdded ?? 0,
      removed: diff.stats?.tokensRemoved ?? 0,
      beforeChars: a.length,
      afterChars: b.length,
      beforePreview: preview(a, 64),
      afterPreview: preview(b, 64),
    })
  }
  return rows
}

/**
 * Verify a polish result: fidelity (facts / guard) + quality before vs after.
 * @param {string} before - original text (empty for a single-version detection run).
 * @param {string} after - revised text.
 * @param {object} [options] - see README / tool description:
 *   `format`, `checks`, `strict`, `maxScoreDrop`, `limit`, `diffLimit`, `rules` (`minRetention`, `maxChangeRatio`,
 *   `formulaIsolation`, `protectedPhrases`, `forbidden`), detector knobs (`threshold`, `buzzwords`, `cliches`, `detect`,
 *   `maxSentenceWords`, `maxSentenceChars`, `hedges`).
 * @returns {object} JSON-safe, deterministic report.
 */
export function verifyRevision(before, after, options = {}) {
  const left = String(before ?? '')
  const right = String(after ?? '')
  const format = String(options.format ?? 'txt')
  const compare = left.trim().length > 0
  const strict = options.strict === true
  const limit = positiveInt(options.limit, 40)
  const diffLimit = positiveInt(options.diffLimit, 60)
  const maxScoreDrop = Number.isFinite(Number(options.maxScoreDrop)) && Number(options.maxScoreDrop) >= 0 ? Number(options.maxScoreDrop) : DEFAULT_MAX_SCORE_DROP
  const guardCfg = options.rules ?? {}
  const rules = {
    minRetention: Number.isFinite(Number(guardCfg.minRetention)) ? Number(guardCfg.minRetention) : 0.55,
    maxChangeRatio: Number.isFinite(Number(guardCfg.maxChangeRatio)) ? Number(guardCfg.maxChangeRatio) : 0.65,
    formulaIsolation: guardCfg.formulaIsolation !== false,
    protectedPhrases: Array.isArray(guardCfg.protectedPhrases) ? guardCfg.protectedPhrases.map(String) : [],
    forbidden: Array.isArray(guardCfg.forbidden) ? guardCfg.forbidden.map(String) : [],
  }
  const detectorOptions = {
    format,
    ...(options.checks === undefined ? {} : { checks: options.checks }),
    ...(options.threshold === undefined ? {} : { threshold: options.threshold }),
    ...(options.buzzwords === undefined ? {} : { buzzwords: options.buzzwords }),
    ...(options.cliches === undefined ? {} : { cliches: options.cliches }),
    ...(options.detect === undefined ? {} : { detect: options.detect }),
    ...(options.maxSentenceWords === undefined ? {} : { maxSentenceWords: options.maxSentenceWords }),
    ...(options.maxSentenceChars === undefined ? {} : { maxSentenceChars: options.maxSentenceChars }),
    ...(options.hedges === undefined ? {} : { hedges: options.hedges }),
    ...(options.acronyms === undefined ? {} : { acronyms: options.acronyms }),
    ...(options.discourseLimits === undefined ? {} : { discourseLimits: options.discourseLimits }),
  }

  // ---- quality detectors on both versions ----
  const afterRun = runDetectors(right, detectorOptions)
  const beforeRun = compare ? runDetectors(left, detectorOptions) : null
  const checks = afterRun.checks

  // ---- guard / fidelity (only meaningful with an original) ----
  let guard = null
  if (compare) {
    guard = guardUnit(left, right, format, {
      minRetention: rules.minRetention,
      maxChangeRatio: rules.maxChangeRatio,
      protectedPhrases: rules.protectedPhrases,
      forbidden: rules.forbidden,
      formulaIsolation: rules.formulaIsolation,
      checkRows: 8,
    })
  }
  const formulas = compare
    ? compareFormulaSpans(left, right, format)
    : { before: 0, after: extractFormulas(right, format).length, unchanged: 0, lost: [], added: [] }

  // ---- merge issues, marking which ones the rewrite introduced ----
  const beforeIssueCount = new Map()
  if (beforeRun !== null) {
    for (const issue of beforeRun.issues) {
      const key = issueKey(issue)
      beforeIssueCount.set(key, (beforeIssueCount.get(key) ?? 0) + 1)
    }
  }
  const seenAfter = new Map()
  const merged = []
  for (const issue of afterRun.issues) {
    const key = issueKey(issue)
    const used = seenAfter.get(key) ?? 0
    seenAfter.set(key, used + 1)
    let origin = 'single'
    if (compare) origin = used < (beforeIssueCount.get(key) ?? 0) ? 'preexisting' : 'introduced'
    merged.push({ ...issue, origin })
  }
  const severityRank = { high: 3, medium: 2, low: 1 }
  const originRank = { introduced: 0, single: 1, preexisting: 2 }
  merged.sort((a, b) =>
    (issueRank[b.severity] - issueRank[a.severity])
    || (originRank[a.origin] - originRank[b.origin])
    || a.module.localeCompare(b.module) || a.line - b.line || a.id.localeCompare(b.id) || a.excerpt.localeCompare(b.excerpt))
  function issueRank(sev) { return severityRank[sev] ?? 0 }
  const tally = (origin, sev) => merged.filter(row => row.origin === origin && row.severity === sev).length
  const introduced = { high: tally('introduced', 'high'), medium: tally('introduced', 'medium'), low: tally('introduced', 'low') }
  introduced.total = introduced.high + introduced.medium + introduced.low

  // ---- module table ----
  const modules = []
  for (const meta of VERIFY_MODULES) {
    if (!checks.includes(meta.id)) continue
    const now = afterRun.modules[meta.id]
    const was = beforeRun?.modules?.[meta.id] ?? null
    const scoreAfter = now?.score ?? null
    const scoreBefore = was?.score ?? null
    const delta = compare && scoreBefore !== null && scoreAfter !== null ? round1(scoreAfter - scoreBefore) : null
    const status = !compare || delta === null ? 'na' : delta >= 3 ? 'improved' : delta <= -3 ? 'regressed' : 'unchanged'
    modules.push({
      id: meta.id, label: meta.label, hint: meta.hint,
      scoreBefore: scoreBefore ?? -1, scoreAfter, delta: delta ?? 0, status,
      verdictBefore: was?.verdict ?? '', verdictAfter: now?.verdict ?? '',
      countsBefore: was?.counts ?? { high: 0, medium: 0, low: 0 },
      countsAfter: now?.counts ?? { high: 0, medium: 0, low: 0 },
      metricsBefore: was?.metrics ?? {},
      metricsAfter: now?.metrics ?? {},
    })
  }
  const average = (pick) => modules.length === 0 ? 0 : round1(modules.reduce((sum, row) => sum + (pick(row) ?? 0), 0) / modules.length)
  const scoreAfter = average(row => row.scoreAfter)
  const scoreBefore = compare ? average(row => row.scoreBefore) : -1
  const scoreDelta = compare ? round1(scoreAfter - scoreBefore) : 0
  const regressedModules = modules.filter(row => row.status === 'regressed').map(row => row.id)
  const improvedModules = modules.filter(row => row.status === 'improved').map(row => row.id)

  // ---- decision ----
  // `check` advisories split into:
  //  - consequential warnings that nothing else in verifyRevision covers
  //    (entity_added, claim_weakened, length_grew, term_drift, lang_shift);
  //  - informational notes (`ADVISORY_ONLY_KINDS`) where shrinking length comes
  //    from deleting AI filler (retention floor already guards substance) or
  //    style shifts already measured more precisely by our 7 quality modules.
  const ADVISORY_ONLY_KINDS = new Set(['length_shrank', 'sentence_count', 'style_regressed', 'style_added', 'longer_sentence'])
  const blockers = []
  const warnings = []
  if (compare) {
    for (const row of guard.guard.violations ?? []) {
      blockers.push({ code: String(row.kind ?? 'fact_violation'), detail: String(row.detail ?? ''), fix: String(row.fix ?? ''), source: 'fact' })
    }
    for (const row of guard.reasons ?? []) {
      if (SOFT_REASONS.has(row.kind)) continue
      const entry = { code: String(row.kind ?? 'guard_block'), detail: String(row.detail ?? ''), fix: String(row.fix ?? ''), source: 'guard' }
      if (guard.verdict === 'fail') blockers.push(entry)
      else warnings.push(entry)
    }
    for (const row of guard.guard.advisories ?? []) {
      if (ADVISORY_ONLY_KINDS.has(row.kind)) continue
      warnings.push({ code: String(row.kind ?? 'fact_advisory'), detail: String(row.detail ?? ''), fix: String(row.fix ?? ''), source: 'fact' })
    }
  } else {
    // Single-version self-check: banned words are still a hard rule violation.
    for (const word of rules.forbidden) {
      if (right.includes(word)) {
        blockers.push({ code: 'forbidden_used', detail: `润色稿出现禁用词：${word}`, fix: '改用作者允许的表述（polish_guard 查看规则）', source: 'guard' })
      }
    }
  }
  const newLintFails = merged.filter(row => row.module === 'lint' && row.level === 'fail' && row.origin === 'introduced')
  const newHighOthers = merged.filter(row => row.module !== 'lint' && row.severity === 'high' && row.origin === 'introduced')
  const qualityDrop = compare && scoreDelta < -maxScoreDrop
  const qualityDip = compare && scoreDelta < -2
  const lintFailAfter = merged.filter(row => row.module === 'lint' && row.level === 'fail' && row.origin !== 'preexisting')
  const strictFails = []
  if (newLintFails.length > 0 || lintFailAfter.length > 0) {
    const rows = newLintFails.length > 0 ? newLintFails : lintFailAfter
    const detail = `${compare ? '润色后新增/残留' : '写作门'} lint FAIL 级硬伤 ${rows.length} 条：${rows.slice(0, 3).map(row => `${row.id}${row.line ? `（行 ${row.line}）` : ''}`).join('、')}`
    const entry = { code: 'lint_fail', detail, fix: '按 lint 待办逐条修：LaTeX 转义、标点空格、引用格式或题注', source: 'lint' }
    warnings.push(entry)
    if (strict) strictFails.push(entry)
  }
  if (qualityDrop) {
    const entry = { code: 'quality_regressed', detail: `综合质量分从 ${scoreBefore} 降到 ${scoreAfter}（${scoreDelta}，超过允许下滑 ${maxScoreDrop}）`, fix: '按维度表找出倒退模块，回退或重写对应段落', source: 'quality' }
    warnings.push(entry)
    if (strict) strictFails.push(entry)
  } else if (qualityDip) {
    warnings.push({ code: 'quality_dipped', detail: `综合质量分小幅下滑 ${Math.abs(scoreDelta)} 分（${scoreBefore} → ${scoreAfter}）`, fix: '检查倒退维度与新增问题', source: 'quality' })
  }
  if (newHighOthers.length > 0) {
    const entry = { code: 'new_high_issues', detail: `润色新引入高严重度问题 ${newHighOthers.length} 条：${newHighOthers.slice(0, 3).map(row => `${row.module}:${row.id}`).join('、')}`, fix: '在问题清单中按「新增」筛选并逐条处理', source: 'quality' }
    warnings.push(entry)
    if (strict) strictFails.push(entry)
  }
  if (!compare && scoreAfter < 50) {
    warnings.push({ code: 'low_quality_score', detail: `单稿质量综合分 ${scoreAfter}/100 偏低`, fix: '按维度表处理最低分模块', source: 'quality' })
  }

  let verdict = 'pass'
  if (blockers.length > 0 || strictFails.length > 0) verdict = 'fail'
  else if (warnings.length > 0) verdict = 'warn'
  const uniqueByCode = (rows) => {
    const out = []
    const seen = new Set()
    for (const row of rows) {
      if (seen.has(row.code)) continue
      seen.add(row.code)
      out.push(row)
    }
    return out
  }

  // ---- headline metrics ----
  const scanAfter = afterRun.modules.scan?.metrics ?? {}
  const scanBefore = beforeRun?.modules?.scan?.metrics ?? {}
  const humanAfter = afterRun.modules.humanize
  const humanBefore = beforeRun?.modules?.humanize
  const gptAfter = afterRun.modules.gpt?.metrics ?? {}
  const gptBefore = beforeRun?.modules?.gpt?.metrics ?? {}
  const traceAfter = afterRun.modules.trace?.metrics ?? {}
  const traceBefore = beforeRun?.modules?.trace?.metrics ?? {}
  const lintAfter = afterRun.modules.lint?.metrics ?? {}
  const lintBefore = beforeRun?.modules?.lint?.metrics ?? {}
  const metrics = {
    wordsBefore: scanBefore.words ?? 0, wordsAfter: scanAfter.words ?? 0,
    sentencesBefore: compare ? (guard.guard.metrics.sentencesBefore ?? 0) : 0,
    sentencesAfter: compare ? (guard.guard.metrics.sentencesAfter ?? 0) : (scanAfter.sentences ?? 0),
    avgUnitsBefore: round1(scanBefore.avgUnits ?? 0), avgUnitsAfter: round1(scanAfter.avgUnits ?? 0),
    fkGradeBefore: round1(scanBefore.fkGrade ?? -1), fkGradeAfter: round1(scanAfter.fkGrade ?? -1),
    scanScoreBefore: compare ? (scanBefore.score ?? -1) : -1, scanScoreAfter: scanAfter.score ?? 0,
    humanScoreBefore: compare ? (humanBefore?.score ?? -1) : -1, humanScoreAfter: humanAfter?.score ?? 0,
    gptScoreBefore: compare ? (gptBefore.score ?? -1) : -1, gptScoreAfter: gptAfter.score ?? 0,
    traceScoreBefore: compare ? (traceBefore.score ?? -1) : -1, traceScoreAfter: traceAfter.score ?? 0,
    lintFailBefore: lintBefore.fail ?? 0, lintFailAfter: lintAfter.fail ?? 0,
    lintWarnBefore: lintBefore.warn ?? 0, lintWarnAfter: lintAfter.warn ?? 0,
    retention: compare ? round3(guard.retention) : 0,
    changeRatio: compare ? round3(guard.changeRatio) : 0,
    lengthRatio: compare ? round3(guard.guard.metrics.lengthRatio ?? 0) : 0,
    formulaUnchanged: formulas.unchanged, formulaLost: formulas.lost.length, formulaAdded: formulas.added.length,
    scoreBefore, scoreAfter, scoreDelta,
    introducedHigh: introduced.high, introducedMedium: introduced.medium, introducedLow: introduced.low,
  }
  const cleanBlockers = uniqueByCode(blockers)
  const cleanWarnings = uniqueByCode(warnings)

  const notes = []
  if (!compare) notes.push('未提供原稿（before / beforeFile）：仅对润色稿做单稿检测，未做保真对比（不校验数值、引文与原文一致性）。')
  if (compare) notes.push('参考提示（informational=1，不单独改变判定）：篇幅缩短、句数变化与风格类提示已由内容保留率与上方质量模块覆盖。')
  if (afterRun.unknown.length > 0) notes.push(`未知检测模块已忽略：${afterRun.unknown.join('、')}。可选：${DEFAULT_VERIFY_CHECKS.join(', ')}`)
  if (strict) notes.push('strict 模式：除保真/守卫硬失败外，新增 lint FAIL、新增高严重度问题或综合质量显著倒退也判 fail。')
  notes.push('所有检测均为本地确定性规则（零 token）；评分只用于同一稿件改前/改后或同批稿件的相对比较，不是学术质量评级。')

  const report = {
    version: 1,
    mode: compare ? 'compare' : 'single',
    format,
    strict,
    verdict,
    summary: summarizeVerdict(verdict, compare, cleanBlockers, cleanWarnings, scoreBefore, scoreAfter, scoreDelta),
    scoreBefore, scoreAfter, scoreDelta,
    maxScoreDrop,
    checks,
    improvedModules, regressedModules,
    blockers: cleanBlockers, warnings: cleanWarnings,
    modules,
    violations: compare ? (guard.guard.violations ?? []).map(row => ({ kind: String(row.kind ?? ''), detail: String(row.detail ?? ''), fix: String(row.fix ?? '') })) : [],
    advisories: compare ? (guard.guard.advisories ?? []).map(row => ({
      kind: String(row.kind ?? ''), detail: String(row.detail ?? ''), fix: String(row.fix ?? ''),
      informational: ADVISORY_ONLY_KINDS.has(row.kind) ? 1 : 0,
    })) : [],
    guard: compare ? {
      verdict: guard.verdict, flagged: guard.flagged === true, retention: round3(guard.retention), keepRatio: round3(guard.keepRatio),
      changeRatio: round3(guard.changeRatio), minRetention: rules.minRetention, maxChangeRatio: rules.maxChangeRatio,
      reasons: (guard.reasons ?? []).map(row => ({ kind: String(row.kind ?? ''), detail: String(row.detail ?? ''), fix: String(row.fix ?? '') })),
    } : { verdict: 'skipped', flagged: false, retention: 0, keepRatio: 0, changeRatio: 0, minRetention: rules.minRetention, maxChangeRatio: rules.maxChangeRatio, reasons: [] },
    issues: merged.slice(0, limit),
    issuesTotal: merged.length,
    issuesOmitted: Math.max(0, merged.length - limit),
    introduced,
    paragraphs: compare ? summarizeParagraphs(left, right, format, diffLimit) : [],
    formulas,
    rules: {
      minRetention: rules.minRetention, maxChangeRatio: rules.maxChangeRatio, formulaIsolation: rules.formulaIsolation,
      protectedPhrases: rules.protectedPhrases.slice(0, 50), forbidden: rules.forbidden.slice(0, 100),
    },
    metrics,
    notes,
  }
  // Full issue list for HTML/Markdown rendering without inflating the JSON
  // returned to the model (non-enumerable: JSON.stringify omits it).
  Object.defineProperty(report, 'allIssues', { value: merged, enumerable: false, configurable: true })
  return report
}

/** One-sentence Chinese summary for a verdict. */
function summarizeVerdict(verdict, compare, blockers, warnings, scoreBefore, scoreAfter, scoreDelta) {
  if (!compare) {
    if (verdict === 'fail') return `单稿检测未通过：${blockers.length} 项阻断` + (warnings.length ? `、${warnings.length} 项警告` : '')
    if (verdict === 'warn') return `单稿检测有 ${warnings.length} 项告警（质量分 ${scoreAfter}/100）`
    return `单稿检测通过（质量分 ${scoreAfter}/100）`
  }
  const deltaText = `，综合分 ${scoreBefore} → ${scoreAfter}`
  if (verdict === 'fail') return `二次验证未通过：${blockers.length + warnings.filter(w => ['lint_fail', 'quality_regressed', 'new_high_issues'].includes(w.code)).length} 项阻断${deltaText}`
  if (verdict === 'warn') return `二次验证有 ${warnings.length} 项告警${deltaText}`
  return `二次验证通过${deltaText}`
}

/** Positive integer option with fallback. */
function positiveInt(value, fallback) {
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? Math.floor(num) : fallback
}

/**
 * Turn a report into a compact multi-line text summary for tool rendering.
 * @param {object} report - from {@link verifyRevision}.
 * @returns {string[]} lines.
 */
export function summarizeVerify(report) {
  const lines = []
  const badge = report.verdict === 'pass' ? '✓ PASS' : report.verdict === 'warn' ? '⚠ WARN' : '✗ FAIL'
  lines.push(`${badge} — 润色二次验证 · ${report.mode === 'compare' ? '原稿 vs 润色稿' : '单稿检测'} · ${report.format}`)
  lines.push(report.summary)
  if (report.mode === 'compare') {
    lines.push(`综合质量分 ${report.scoreBefore} → ${report.scoreAfter}（${report.scoreDelta >= 0 ? '+' : ''}${report.scoreDelta}）· 保留率 ${Math.round((report.metrics.retention ?? 0) * 100)}% · 改动比 ${Math.round((report.metrics.changeRatio ?? 0) * 100)}% · 新增问题 ${report.introduced.total} 条（high ${report.introduced.high} / medium ${report.introduced.medium} / low ${report.introduced.low}）`)
  } else {
    lines.push(`综合质量分 ${report.scoreAfter}/100 · 问题 ${report.issuesTotal} 条`)
  }
  lines.push('维度：' + report.modules.map(row => `${row.label} ${report.mode === 'compare' ? `${row.scoreBefore}→` : ''}${row.scoreAfter}${report.mode !== 'compare' ? '' : `(${row.delta >= 0 ? '+' : ''}${row.delta})`}`).join(' | '))
  for (const row of report.blockers.slice(0, 6)) lines.push(`  ✗ [${row.source}] ${row.detail}${row.fix ? ` → ${row.fix}` : ''}`)
  for (const row of report.warnings.slice(0, 6)) lines.push(`  ! [${row.source}] ${row.detail}${row.fix ? ` → ${row.fix}` : ''}`)
  const top = report.issues.slice(0, 8)
  if (top.length > 0) {
    lines.push(`问题清单（显示 ${top.length}/${report.issuesTotal}）：`)
    for (const row of top) lines.push(`  [${row.severity}/${row.origin}] ${row.module}·${row.id}${row.line ? ` 行${row.line}` : ''}：${row.message}`)
  }
  if (report.issuesOmitted > 0) lines.push(`  …另有 ${report.issuesOmitted} 条未列出（见可视化报告）`)
  return lines
}
