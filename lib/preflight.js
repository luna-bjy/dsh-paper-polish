/**
 * Submission preflight: run every deterministic gate in one pass and reduce the
 * results to a single verdict, a readiness score, and an ordered fix list.
 *
 * Why this exists: by v1.18 the plugin had 27 tools, and a user who just wants
 * "can I submit this?" had to call lint, refs, math, template, rubric, trace,
 * grammar and bib separately and reconcile eight different verdict vocabularies
 * (pass/warn/fail, clean/warn/risk, scores, empty). This module owns that
 * reconciliation. It is pure composition — no new heuristics, no model calls,
 * no file writes.
 *
 * Blocking policy (deliberate):
 *   - lint FAIL        → blocks: a hard mechanical fault ships a broken PDF.
 *   - refs risk        → blocks: dangling/duplicate labels are wrong output.
 *   - bib FAIL         → blocks: duplicate keys or unclosed entries stop BibTeX.
 *   - math/template risk → advisory unless `strict` (notation and section order
 *     can be intentional; failing them by default would cry wolf).
 *   - rubric/trace/grammar → always advisory (heuristic scores).
 *
 * @module
 */

import { lintText } from './lint.js'
import { checkRefs } from './refs.js'
import { inspectMath } from './math.js'
import { auditRubric } from './rubric.js'
import { checkTemplate } from './template.js'
import { traceScore } from './trace.js'
import { checkGrammar } from './grammar.js'
import { checkStats } from './stats.js'
import { checkBib } from './bib.js'

/** Check ids in execution order; `checks` option may select a subset. */
export const PREFLIGHT_CHECKS = ['lint', 'refs', 'math', 'template', 'rubric', 'trace', 'grammar', 'stats', 'bib']

const LABELS = {
  lint: '写作门（lint）',
  refs: '交叉引用（refs）',
  math: '公式与符号（math）',
  template: '章节结构（template）',
  rubric: '评分点（rubric）',
  trace: 'AI 痕迹（trace）',
  grammar: '英文用法（grammar）',
  stats: '统计报告（stats）',
  bib: '文献库（bib）',
}

const TOP = 3

function topOf(rows, limit = TOP) {
  return rows.slice(0, limit).map(row => ({
    line: Number.isFinite(Number(row.line)) ? Number(row.line) : 0,
    message: String(row.message ?? row.detail ?? row.label ?? '').slice(0, 160),
    ...(row.fix ? { fix: String(row.fix).slice(0, 120) } : {}),
  }))
}

/**
 * Run the deterministic preflight.
 * @param {string} source - manuscript source (tex/typ/md/txt).
 * @param {{ format?: string, template?: string, bib?: string, strict?: boolean, checks?: string[], precomputed?: object, lint?: object, trace?: object, templateOpts?: object, rubricOpts?: object }} [options] - `lint` / `trace` carry project detector options (thresholds, vocabulary, family switches) so preflight measures like the standalone tools; `templateOpts` / `rubricOpts` carry `.polishrc` limits for the template and rubric gates.
 * @returns {object} `{ ok, verdict, score, checks, blockers, advisories, todo, note, stats }` — JSON-lossless.
 */
export function runPreflight(source, options = {}) {
  const src = String(source ?? '')
  const format = options.format ?? 'tex'
  const template = options.template ?? 'cumcm'
  const strict = options.strict === true
  const wanted = Array.isArray(options.checks) && options.checks.length > 0
    ? PREFLIGHT_CHECKS.filter(id => options.checks.includes(id))
    : PREFLIGHT_CHECKS
  const checks = []
  const precomputed = options.precomputed ?? {}
  let reused = 0

  const push = (id, status, blocking, summary, top, extra = {}) => {
    checks.push({ id, label: LABELS[id], status, blocking, summary, top, ...extra })
  }
  const guard = (id, fn) => {
    try { return fn() } catch (error) {
      push(id, 'warn', false, `检查失败：${String(error?.message ?? error).slice(0, 120)}`, [], {})
      return null
    }
  }
  // Callers that already ran a scanner (the audit round, for instance) hand its
  // result over instead of paying for the same deterministic scan twice.
  const take = (id, fn) => {
    const hit = precomputed[id]
    if (hit !== undefined && hit !== null) { reused += 1; return hit }
    return guard(id, fn)
  }

  if (wanted.includes('lint')) {
    const r = take('lint', () => lintText(src, { ...(options.lint ?? {}), format, limit: 10 }))
    if (r !== null) {
      const f = r.stats?.findings ?? {}
      push('lint', r.verdict, r.verdict === 'fail',
        `FAIL ${f.fail ?? 0} / WARN ${f.warn ?? 0} / INFO ${f.info ?? 0} · 结构 ${r.stats?.structureIssues ?? 0} · 风格 ${r.stats?.styleIssues ?? 0}`,
        topOf(r.findings ?? []),
        { stats: { fail: f.fail ?? 0, warn: f.warn ?? 0, info: f.info ?? 0 } })
    }
  }

  if (wanted.includes('refs')) {
    const r = take('refs', () => checkRefs(src, { format }))
    if (r !== null) {
      const status = r.verdict === 'risk' ? 'fail' : r.verdict === 'warn' ? 'warn' : 'pass'
      push('refs', status, status === 'fail',
        `高危 ${r.stats?.high ?? 0} · 问题 ${r.findings?.length ?? 0} · 标签 ${r.stats?.labels ?? 0} / 引用 ${r.stats?.cited ?? 0}`,
        topOf((r.findings ?? []).filter(x => x.severity === 'high').concat((r.findings ?? []).filter(x => x.severity !== 'high'))),
        { stats: { high: r.stats?.high ?? 0, findings: r.findings?.length ?? 0 } })
    }
  }

  if (wanted.includes('math')) {
    const r = take('math', () => inspectMath(src, { format }))
    if (r !== null) {
      const status = r.verdict === 'risk' ? 'fail' : r.verdict === 'warn' ? 'warn' : 'pass'
      push('math', status, strict && status === 'fail',
        `风险 ${(r.findings ?? []).filter(x => x.severity === 'high').length} · 告警 ${(r.findings ?? []).filter(x => x.severity !== 'high').length} · 符号 ${r.symbols?.length ?? 0}`,
        topOf(r.findings ?? []),
        { stats: { findings: r.findings?.length ?? 0 } })
    }
  }

  if (wanted.includes('template')) {
    const r = take('template', () => checkTemplate(src, { template, format, ...(options.templateOpts ?? {}) }))
    if (r !== null) {
      const status = r.verdict === 'risk' ? 'fail' : r.verdict === 'warn' ? 'warn' : 'pass'
      push('template', status, strict && status === 'fail',
        `模板 ${r.templateLabel ?? template} · 章节 ${r.stats?.headings ?? 0} · 问题 ${r.issues?.length ?? 0} · 缺章 ${r.missing?.length ?? 0}`,
        topOf((r.issues ?? []).map(x => ({ line: x.line, message: x.detail ?? x.kind, fix: x.fix }))),
        { stats: { issues: r.issues?.length ?? 0, missing: r.missing?.length ?? 0 } })
    }
  }

  if (wanted.includes('rubric')) {
    const r = take('rubric', () => auditRubric(src, { template, format, ...(options.rubricOpts ?? {}) }))
    if (r !== null) {
      const status = r.score >= 80 ? 'pass' : 'warn'
      push('rubric', status, false,
        `评分 ${r.score}/100 · 缺项 ${r.missing?.length ?? 0} · 必缺 ${r.stats?.requiredMissing ?? 0}`,
        topOf((r.todos ?? []).map(t => ({ message: String(t) }))),
        { stats: { score: r.score, missing: r.missing?.length ?? 0 } })
    }
  }

  if (wanted.includes('trace')) {
    const r = take('trace', () => traceScore(src, { ...(options.trace ?? {}), format }))
    if (r !== null) {
      const status = r.score >= 60 ? 'warn' : 'pass'
      push('trace', status, false,
        `AI 痕迹 ${r.score}/100 · 高亮 ${r.hotspots?.length ?? 0}`,
        topOf((r.hotspots ?? []).map(h => ({ line: h.line, message: h.reason ?? h.label ?? '', fix: '按位置人工改写，不要整段重生成' }))),
        { stats: { score: r.score } })
    }
  }

  if (wanted.includes('grammar')) {
    const r = take('grammar', () => checkGrammar(src, { limit: 10 }))
    if (r !== null) {
      const f = r.stats?.findings ?? {}
      push('grammar', r.verdict, false,
        `WARN ${f.warn ?? 0} / INFO ${f.info ?? 0} · 命中规则 ${(r.stats?.rules ?? []).length}`,
        topOf(r.findings ?? []),
        { stats: { warn: f.warn ?? 0, info: f.info ?? 0 } })
    }
  }

  if (wanted.includes('stats')) {
    const r = take('stats', () => checkStats(src, { limit: 10 }))
    if (r !== null) {
      const f = r.stats?.findings ?? {}
      push('stats', r.verdict, false,
        `WARN ${f.warn ?? 0} / INFO ${f.info ?? 0} · p 值 ${r.stats?.pValues ?? 0} · 区间 ${r.stats?.ciCount ?? 0} · 效应量 ${r.stats?.effectCount ?? 0} · 检验统计量 ${r.stats?.testStats ?? 0}`,
        topOf(r.findings ?? []),
        { stats: { warn: f.warn ?? 0, info: f.info ?? 0 } })
    }
  }

  if (wanted.includes('bib')) {
    const bib = String(options.bib ?? '')
    if (bib.trim().length > 0) {
      const r = take('bib', () => checkBib(bib, { tex: src, limit: 10 }))
      if (r !== null) {
        const f = r.stats?.findings ?? {}
        push('bib', r.verdict, r.verdict === 'fail',
          `条目 ${r.stats?.entries ?? 0} · FAIL ${f.fail ?? 0} / WARN ${f.warn ?? 0} · 缺条目 ${r.stats?.missingCites ?? 0} · 未引用 ${r.stats?.unused ?? 0}`,
          topOf(r.findings ?? []),
          { stats: { entries: r.stats?.entries ?? 0, fail: f.fail ?? 0, warn: f.warn ?? 0 } })
      }
    }
  }

  /* --------------------------------------------------------- aggregation */

  const blockers = checks.filter(c => c.blocking && c.status === 'fail')
  const advisories = checks.filter(c => !blockers.includes(c) && c.status !== 'pass')
  const score = Math.max(0, 100 - blockers.length * 12 - advisories.length * 2)
  const verdict = blockers.length > 0 ? 'fail' : advisories.length > 0 ? 'warn' : 'pass'

  const todo = [
    ...blockers.flatMap(c => c.top.slice(0, 2).map(t => `[${c.label}] ${t.message}${t.fix ? ` → ${t.fix}` : ''}`)),
    ...advisories.slice(0, 4).map(c => `[${c.label}] ${c.summary}`),
  ]

  const note = checks.length === 0
    ? '没有可运行的检查：确认 checks 参数。'
    : verdict === 'pass'
      ? `全部 ${checks.length} 项确定性检查通过，可以交付。`
      : verdict === 'fail'
        ? `${blockers.length} 项阻断（${blockers.map(c => c.label).join('、')}），修完再看 preflight。`
        : `无阻断，${advisories.length} 项建议复核（${advisories.map(c => c.label).join('、')}）。`

  return {
    ok: true,
    verdict,
    score,
    checks,
    blockers: blockers.map(c => c.id),
    advisories: advisories.map(c => c.id),
    todo,
    note,
    stats: {
      checks: checks.length,
      reused,
      pass: checks.filter(c => c.status === 'pass').length,
      warn: checks.filter(c => c.status === 'warn').length,
      fail: checks.filter(c => c.status === 'fail').length,
      blocking: blockers.length,
      advisory: advisories.length,
    },
  }
}

/**
 * Render a preflight result as Markdown (used by the tool's `write` option).
 * @param {object} result - output of {@link runPreflight}.
 * @param {string} [label] - manuscript label for the title.
 * @returns {string} Markdown report.
 */
export function renderPreflight(result, label = '(inline)') {
  const badge = { pass: '✓ PASS', warn: '⚠ WARN', fail: '‼ FAIL' }[result.verdict] ?? result.verdict
  const lines = [
    `# 投稿前体检 · ${label}`,
    '',
    `**${badge}** · 准备度 ${result.score}/100 · 检查 ${result.stats?.checks ?? 0} 项（pass ${result.stats?.pass ?? 0} / warn ${result.stats?.warn ?? 0} / fail ${result.stats?.fail ?? 0}）`,
    '',
    '| 检查 | 结论 | 摘要 |',
    '|---|---|---|',
    ...(result.checks ?? []).map(c => `| ${c.label} | ${c.status.toUpperCase()}${c.blocking ? ' · 阻断' : c.status === 'fail' ? ' · 非阻断建议' : ''} | ${c.summary.replace(/\|/g, '\\|')} |`),
    '',
    ...(result.todo ?? []).length > 0 ? ['## 待修', '', ...result.todo.map((t, i) => `${i + 1}. ${t}`), ''] : ['## 待修', '', '无。', ''],
    `> ${result.note}`,
    '',
  ]
  return lines.join('\n')
}
