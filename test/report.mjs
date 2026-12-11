/**
 * One-pass report tests: ranked findings, fix batches, probe isolation and the
 * blocking policy shared with polish_preflight. Run with `node test/report.mjs`.
 */
import assert from 'node:assert/strict'
import { runReport, renderReport, REPORT_PROBES } from '../lib/report.js'

let passed = 0
let failed = 0
const ok = (name, cond, extra) => {
  if (cond) { passed += 1; return }
  failed += 1
  console.log(`FAIL ${name}${extra ? ` :: ${extra}` : ''}`)
}

// A deliberately dirty manuscript: broken escaping, a dangling ref, an undefined
// symbol, a hardcoded figure number, a citation-less strong claim and GPT structure.
const DIRTY = [
  '\\section{Introduction}',
  '随着技术的不断发展，我们 leverage 了 attention 机制，从而 underscoring 了方法的通用性。',
  'Not only does the model improve accuracy but it also reduces cost, thereby enabling deployment.',
  'The dataset covers 1200 samples with label_id = 3 and a length of 40mm.',
  'Figure 3 shows the results and the method always converges \\cite{missing2020}.',
  'As shown in Table 2 the accuracy reaches 91.4% [1], which proves the claim.',
  '\\begin{equation}\\label{eq:one} E = mc^2',
  '\\end{equation}',
  'Equation (9) confirms the bound for $x$ and $y$ where $x$ denotes the width.',
].join('\n')

const report = runReport(DIRTY, { format: 'tex', bib: '@article{a, title={T}, year={2020}}' })

ok('report runs and is marked ok', report.ok === true)
ok('every requested probe was attempted', report.probes.length === REPORT_PROBES.length - 0, JSON.stringify(report.probes.map(row => row.id)))
ok('findings exist across several probes', new Set(report.findings.map(row => row.probe)).size >= 4, JSON.stringify([...new Set(report.findings.map(row => row.probe))]))
ok('the dirty draft is not judged clean', report.findings.length > 3 && report.stats.findings === report.findings.length)

const order = { high: 0, medium: 1, low: 2, info: 3 }
let monotone = true
for (let i = 1; i < report.findings.length; i += 1) {
  if (order[report.findings[i].severity] < order[report.findings[i - 1].severity]) monotone = false
}
ok('findings are sorted by severity', monotone, JSON.stringify(report.findings.slice(0, 8).map(row => row.severity)))
ok('every finding names its probe, rule and cost', report.findings.every(row =>
  typeof row.probe === 'string' && typeof row.rule === 'string' && ['instant', 'manual', 'rewrite', 'evidence'].includes(row.cost)))
ok('severity buckets add up to the total', ['high', 'medium', 'low', 'info'].reduce((sum, key) => sum + report.bySeverity[key], 0) === report.findings.length)

const batched = report.fixOrder.reduce((sum, row) => sum + row.count, 0)
ok('fix batches account for every finding', batched === report.findings.length, `${batched} vs ${report.findings.length}`)
ok('batches are numbered and ordered', report.fixOrder.every((row, i) => row.batch === i + 1))
ok('each batch points at a concrete tool and reason', report.fixOrder.every(row => typeof row.tool === 'string' && row.tool.startsWith('polish_') && row.why.length > 4))
ok('a same-cause family collapses into one batch', report.fixOrder.some(row => row.count > 1) || report.findings.length <= 2, JSON.stringify(report.fixOrder.map(row => `${row.probe}:${row.rule}=${row.count}`)))
ok('mechanical work is queued before judgement work', report.fixOrder.slice(0, 3).every(row => row.cost !== 'evidence') || !report.fixOrder.some(row => row.cost === 'instant'))
ok('cost histogram matches the findings', ['instant', 'manual', 'rewrite', 'evidence'].reduce((sum, key) => sum + report.stats.byCost[key], 0) === report.findings.length)

// A probe that returns an unreadable shape must degrade, not abort the sweep.
const boom = { get findings() { throw new Error('synthetic probe failure') } }
const guarded = runReport(DIRTY, { format: 'tex', precomputed: { lint: boom } })
ok('a throwing probe degrades to one note', guarded.ok === true && guarded.stats.errors >= 1, JSON.stringify(guarded.probes.filter(row => row.status === 'error')))
ok('the failing probe is never counted as clean', guarded.findings.some(row => row.rule === 'probe-error' && row.probe === 'lint'))
ok('other probes still report around the failure', guarded.probes.filter(row => row.status !== 'error').length >= REPORT_PROBES.length - 2)

// precomputed reuse: an already-measured probe is folded in, not rescanned.
const reused = runReport(DIRTY, { format: 'tex', precomputed: { lint: { findings: [{ rule: 'spacing', severity: 'warn', message: 'reused hit', line: 4 }] }, refs: { findings: [] } } })
ok('reused measurements are counted', reused.stats.reused === 2, JSON.stringify(reused.stats))
ok('a reused result is surfaced verbatim', reused.findings.some(row => row.message === 'reused hit' && row.probe === 'lint'))

// Probe selection and unknown ids.
const subset = runReport(DIRTY, { checks: ['lint', 'grammar'] })
ok('checks narrows the sweep', subset.probes.length === 2 && subset.probes.every(row => ['lint', 'grammar'].includes(row.id)))
const withUnknown = runReport(DIRTY, { checks: ['lint', 'nope'] })
ok('an unknown probe id is ignored, not fatal', withUnknown.probes.length === 1 && withUnknown.ok === true)

// Extras let the caller contribute probes this module does not own yet.
const extra = runReport(DIRTY, { checks: ['lint'], extras: { discourse: { verdict: 'templated', rows: [{ rule: 'closer-monotony', severity: 'high', line: 5, message: '连续 6 段同一收尾' }] } } })
ok('extras are folded into the same ranked list', extra.findings.some(row => row.probe === 'discourse' && row.severity === 'high'))
ok('extras appear in the probe table', extra.probes.some(row => row.id === 'discourse'))

// Blocking policy must agree with polish_preflight: only hard gates fail.
const languageOnly = runReport(DIRTY, { checks: ['trace', 'gpt', 'humanize', 'english'] })
ok('heuristic-only findings never block', ['pass', 'warn'].includes(languageOnly.verdict), languageOnly.verdict)
const clean = runReport('Just a plain sentence about the experiment with no markup at all.', { format: 'txt', checks: ['lint', 'refs', 'bib'] })
ok('a clean short input does not crash', clean.ok === true && typeof clean.score === 'number')
const nothing = runReport('', { checks: ['lint'] })
ok('empty source still yields a valid report', nothing.ok === true && Array.isArray(nothing.findings))

// The verdict vocabulary is stable and the score stays inside its range.
ok('verdict is one of three values', ['pass', 'warn', 'fail'].includes(report.verdict))
ok('score is bounded 0-100', report.score >= 0 && report.score <= 100 && Number.isInteger(report.score), String(report.score))
ok('score degrades as findings pile up', clean.score >= report.score, `${clean.score} vs ${report.score}`)

const markdown = renderReport(report, 'dirty.tex')
ok('markdown has a title and the ranked sections', markdown.includes('# 论文总体检报告 · dirty.tex') && markdown.includes('## 高优先') && markdown.includes('## 建议修复顺序'))
ok('markdown shows the probe table', markdown.includes('| 探针 | 结论 | 条数 | 分数 |') && markdown.includes('写作门'))
ok('markdown keeps batch numbers and tools', /\| 1 \| .*polish_/.test(markdown), markdown.split('\n').find(line => line.startsWith('| 1 |')))
ok('markdown never leaks a raw object or non-number', !markdown.includes('[object Object]') && !markdown.includes('NaN'))
ok('a passing report still renders', renderReport(clean, 'x').length > 80)

const text = JSON.stringify(report)
const flat = value => Object.values(value ?? {}).every(item => item !== undefined
  && !(typeof item === 'number' && !Number.isFinite(item))
  && !(Array.isArray(item) && item.some(nested => nested !== null && typeof nested === 'object' && !flat(nested))))
ok('no finding holds an undefined or non-finite value', report.findings.every(flat) && report.fixOrder.every(flat), JSON.stringify(report.findings.find(row => !flat(row))))
ok('report survives a JSON round trip', JSON.stringify(JSON.parse(text)) === text)
ok('every finding row is a flat object', report.findings.every(row => row && typeof row === 'object' && !Array.isArray(row)))

console.log(`${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
