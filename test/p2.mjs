/**
 * P2 acceptance tests: rubric scanner, cross-reference checker, AI-trace scoring,
 * the result cache, and the roll-up audit report. Run with `node test/p2.mjs`.
 */

import { auditRubric, RUBRIC_IDS, RUBRIC_TEMPLATES } from '../lib/rubric.js'
import { checkRefs, REF_KINDS } from '../lib/refs.js'
import { inspectMath } from '../lib/math.js'
import { traceScore, TRACE_LEXICAL } from '../lib/trace.js'
import { buildAudit } from '../lib/audit.js'
import { makeKey, get, set, statsNow, top, prune, clear, reset as resetCache, configure, wrap } from '../lib/cache.js'

let passed = 0
let failed = 0
function ok(name, condition, detail) {
  if (condition) { passed += 1; console.log(`ok   ${name}`) }
  else { failed += 1; console.log(`FAIL ${name}${detail === undefined ? '' : ` :: ${detail}`}`) }
}
function lossless(value, name) {
  ok(`${name} round-trips`, JSON.stringify(JSON.parse(JSON.stringify(value))) === JSON.stringify(value))
}

// ---------------------------------------------------------------- rubric
const THIN = [
  '# 摘要',
  '本文研究了车辆调度问题，提出了模型并给出结果。',
  '',
  '# 模型建立',
  '设 $x_i$ 为第 $i$ 辆车的需求，$y$ 为总成本，得 $y = \\sum x_i$。',
  '目标函数为 $\\min z = \\sum c_i x_i$，约束 $\\sum x_i \\le B$。',
  '',
  '# 求解',
  '用 Python 编写分支定界求解，迭代 1200 次收敛。',
].join('\n')
const rich = [
  '# 摘要',
  '针对车辆调度问题，本文建立了混合整数规划模型并用分支定界求解，最优成本 1284.6 元，较贪心基线降低 12.3%。关键词：调度；整数规划；灵敏度。',
  '',
  '# 模型假设',
  '假设1：每辆车容量恒定且途中不补能。',
  '假设2：需求矩阵独立同分布。',
  '假设3：道路通行时间只与车型有关。',
  '',
  '# 符号说明',
  '其中 $x_i$ 为第 $i$ 辆车的需求，$c_i$ 为单位成本。',
  '',
  '# 模型建立',
  '目标函数 $\\min z = \\sum_{i=1}^{n} c_i x_i$，约束 $\\sum x_i \\le B$，见式(1)、式(2)。',
  '如表 1 所示，结果见如下的表 1 数据。',
  '',
  '# 灵敏度分析',
  '将 $B$ 扰动 ±10%，目标值变化 3.2 个百分点，说明模型对容量不太敏感。',
  '',
  '# 模型检验与误差分析',
  '交叉验证显示 RMSE 为 0.42，相对误差 2.1%，残差无明显趋势，模型稳健。',
  '',
  '# 模型评价',
  '优点是求解规模可控；缺点是未考虑实时路况，存在局限。',
  '',
  '# 改进方向',
  '后续可推广到随机需求情形。',
  '',
  '# 参考文献',
  '[1] Dantzig 1959',
  '[2] Clarke 1964',
  '[3] Fisher 1973',
  '[4] Toth 2002',
  '[5] 李四 2019',
].join('\n')

const thin = auditRubric(THIN, { template: 'cumcm' })
const full = auditRubric(rich, { template: 'cumcm' })
ok('rubric templates are exposed', RUBRIC_IDS.length === 3 && Object.keys(RUBRIC_TEMPLATES).length === 3)
ok('thin paper scores lower than a complete one', thin.score < full.score, `${thin.score} vs ${full.score}`)
ok('missing items become a to-do list', Array.isArray(thin.todos) && thin.todos.length >= 4, JSON.stringify(thin.todos).slice(0, 160))
ok('sensitivity and robustness gaps are named', thin.missing.some(row => row.key === 'sensitivity') && thin.missing.some(row => row.key === 'error'),
  JSON.stringify(thin.missing.map(row => row.key)))
ok('assumption count is measured', full.blocks.find(row => row.key === 'assumptions').items >= 3, JSON.stringify(full.blocks.find(row => row.key === 'assumptions')))
ok('both sides of the evaluation are required', full.blocks.find(row => row.key === 'evaluate').present === true)
ok('every block carries evidence or a gap note', thin.blocks.every(row => row.checks.length > 0 || row.present))
ok('stats census is numeric', Number.isInteger(thin.stats.headings) && Number.isInteger(thin.stats.formulas))
lossless(thin, 'rubric report')
ok('unknown template falls back to cumcm', auditRubric(THIN, { template: 'nope' }).template === 'cumcm')
ok('empty input does not throw', auditRubric('').score >= 0)

// ------------------------------------------------------------------ refs
const REF_DOC = [
  '\\begin{figure}\\caption{装置}\\end{figure}',
  '如图\\ref{fig:one}与图 3 所示，见表 2。',
  '\\begin{equation}\\label{eq:one}a=b\\end{equation}',
  '由式(1)和\\eqref{eq:one}，另有\\eqref{eq:two}。',
  '\\begin{thebibliography}',
  '\\bibitem{A} A paper',
  '\\bibitem{B} B paper',
  '\\end{thebibliography}',
  '引用\\cite{A}与\\cite{C}。',
  '![装置](figures/rig.png)',
].join('\n')
const eqOver = ['第一段文字。', '', '如式(7)所示，结果成立。', '', '\\begin{equation}\\label{e1}a=b\\end{equation}', '\\begin{equation}\\label{e2}c=d\\end{equation}', '', '引用 \\ref{e1} 与 \\ref{e2}。'].join('\n')
const eqReport = checkRefs(eqOver, { format: 'tex' })
const eqGap = eqReport.findings.find(row => row.kind === 'equation_gap' && row.target === '式(7)')
ok('an over-reached equation reference is flagged', eqGap !== undefined, JSON.stringify(eqReport.findings.map(row => [row.kind, row.target])))
ok('the over-reached reference carries its own line number', eqGap?.line === 3, JSON.stringify(eqGap))

const refs = checkRefs(REF_DOC, { format: 'tex', files: ['figures/rig.png', 'main.tex'] })
const kinds = refs.findings.map(row => row.kind)
ok('broken label reference is found', kinds.includes('label_broken'), kinds.join(','))
ok('missing cite key is found', kinds.includes('cite_missing'))
ok('unused bibitem is found', kinds.includes('cite_unused'))
ok('figure gap is found', kinds.includes('figure_gap'), JSON.stringify(refs.findings.filter(row => row.kind.startsWith('figure'))))
ok('missing image path is found', checkRefs('![x](a/b.png)', { format: 'md', files: ['main.md'] }).findings.some(row => row.kind === 'image_missing'))
ok('image present is not flagged', refs.findings.every(row => row.kind !== 'image_missing'))
ok('caption shortage is reported', kinds.includes('caption_missing') || refs.stats.captions >= 1)
ok('all findings carry a line number', refs.findings.every(row => row.line >= 1 && row.where.startsWith('行')))
ok('inventory lists labels and keys', Array.isArray(refs.inventory.labels) && refs.inventory.cited.length === 2)
lossless(refs, 'refs report')
ok('refs kinds are declared', REF_KINDS.includes('label_broken'))
ok('empty document is clean', checkRefs('').verdict === 'clean')
const cleanDoc = '见图\\ref{fig:a}。\n\\begin{figure}\\caption{c}\\label{fig:a}\\end{figure}'
ok('a consistent document passes', checkRefs(cleanDoc, { format: 'tex' }).findings.filter(row => row.severity === 'high').length === 0,
  JSON.stringify(checkRefs(cleanDoc, { format: 'tex' }).findings.map(row => row.kind)))
const texEmail = 'Contact \\texttt{alice@university.edu} for data.\nFigure~\\ref{fig:a} shows it.\n\\begin{figure}\\caption{c}\\label{fig:a}\\end{figure}'
ok('a LaTeX e-mail address is not a Typst reference', checkRefs(texEmail, { format: 'tex' }).findings.every(row => row.kind !== 'label_broken'),
  JSON.stringify(checkRefs(texEmail, { format: 'tex' }).findings.map(row => [row.kind, row.target])))
const typReport = checkRefs('= Intro\nSee @fig:a and @fig:missing.\n#figure[Chart]<fig:a>', { format: 'typ' })
ok('Typst references are still checked in typ format', typReport.findings.some(row => row.kind === 'label_broken' && row.target === 'fig:missing'),
  JSON.stringify(typReport.findings.map(row => [row.kind, row.target])))
ok('a Typst e-mail address is not a reference', checkRefs('Contact alice@uni.edu. See @fig:a.\n<fig:a>', { format: 'typ' }).findings.every(row => row.kind !== 'label_broken'),
  JSON.stringify(checkRefs('Contact alice@uni.edu. See @fig:a.\n<fig:a>', { format: 'typ' }).findings.map(row => [row.kind, row.target])))
const math = inspectMath(rich, { format: 'tex' })

// ----------------------------------------------------------------- trace
const robotic = [
  'It is worth noting that the proposed method leverages a comprehensive feature set.',
  'Moreover, the model not only improves accuracy but also enhances robustness.',
  'Furthermore, the approach has garnered significant attention in recent years.',
  'In addition, the results underscore the effectiveness of the framework.',
  'Additionally, the method achieves a significant improvement over prior work.',
].join(' ')
const human = [
  'Test error fell from 8.4% to 5.1% once we removed the padded crops.',
  'Two of 40 cases still fail: both were underexposed slides.',
  'We did not tune the threshold per site; a single value carried all four.',
  'Worth repeating: the gain comes from the crop, not the classifier.',
].join(' ')
const robotScore = traceScore(robotic, {})
const humanScore = traceScore(human, {})
ok('templated prose scores higher', robotScore.score > humanScore.score + 20, `${robotScore.score} vs ${humanScore.score}`)
ok('verdict is a risk band', ['low', 'medium', 'high'].includes(robotScore.verdict) && robotScore.verdict === 'high')
ok('hotspots point at sentences', robotScore.hotspots.length >= 3 && robotScore.hotspots.every(row => row.line >= 1 && row.risk > 0))
ok('flags name the pattern', robotScore.hotspots[0].flags.length > 0 && typeof robotScore.hotspots[0].flags[0] === 'string')
ok('nothing is rewritten', robotScore.sentences.every(row => row.revised === undefined && row.text === row.text))
ok('chinese clichés are caught', traceScore('随着人工智能技术的不断发展，该方法具有重要意义，综上所述效果显著。').score > 30)
ok('signal census is sorted', robotScore.signals.every((row, i) => i === 0 || robotScore.signals[i - 1].count >= row.count))
lossless(robotScore, 'trace report')
ok('empty text is handled', traceScore('').score === 0 && traceScore('').verdict === 'clean')
ok('lexicon is exposed', Array.isArray(TRACE_LEXICAL) && TRACE_LEXICAL.length > 15)
ok('short passages do not false-positive as uniform', traceScore('短。也不长。三句而已。', { threshold: 99 }).stats.sentences >= 1)

// ----------------------------------------------------------------- cache
resetCache()
configure({ maxEntries: 3, maxBytes: 4096, defaultTtlMs: 60_000 })
const k1 = makeKey('call', ['alpha', 'm1', 'sys', 'user', 0.3])
const k2 = makeKey('call', ['alpha', 'm1', 'sys', 'user', 0.6])
ok('distinct parameters give distinct keys', k1 !== k2)
ok('miss then hit', get(k1) === undefined && (set(k1, { text: 'a' }, { bytes: 100 }), get(k1).value.text === 'a'))
ok('stats count hit rate', statsNow().hits === 1 && statsNow().misses === 1 && statsNow().hitRate === 0.5, JSON.stringify(statsNow()))
set(k2, { text: 'b' }, { bytes: 200 })
set(makeKey('call', ['x']), { text: 'c' })
set(makeKey('call', ['y']), { text: 'd' })
ok('entry budget is enforced', statsNow().entries <= 3 && statsNow().evicted >= 1, JSON.stringify(statsNow()))
ok('top ranks by reuse', Array.isArray(top(3)) && top(3).length >= 1)
ok('wrap is read-through', (() => {
  let produced = 0
  const key = makeKey('t', ['x'])
  set(key, 1)
  const first = wrap('t', ['x'], () => { produced += 1; return 2 })
  const second = wrap('t', ['fresh'], () => { produced += 1; return 3 })
  return first === 1 && second === 3 && produced === 1
})(), 'wrap should not recompute on hit')
resetCache()
configure({})
const stale = makeKey('call', ['old'])
set(stale, { text: 'x' }, { ttlMs: 1000, bytes: 10 })
set(makeKey('call', ['cold']), { text: 'y' }, { bytes: 10 })
ok('prune removes low-value rows', prune({ maxIdleMs: 0, minHits: 1 }).cleared >= 1, JSON.stringify(statsNow()))
ok('clear reports volume', clear('call').cleared >= 0)
resetCache()
ok('reset zeroes counters', statsNow().lookups === 0 && statsNow().entries === 0)
lossless(statsNow(), 'cache stats')

// ----------------------------------------------------------------- audit
const audit = buildAudit({
  source: 'paper.tex', format: 'tex', template: 'cumcm', durationMs: 42_000,
  spend: { calls: 6, inputTokens: 12_000, outputTokens: 4_800, failed: 1, ms: 30_000, cached: 2 },
  cache: { lookups: 8, hits: 3, misses: 5, hitRate: 0.375, entries: 4, bytes: 2048, stored: 5, evicted: 1, expired: 0, byNamespace: { call: 4, discover: 1 }, limits: { maxEntries: 200, maxBytes: 6_000_000, defaultTtlMs: 600_000 } },
  cacheTop: [{ namespace: 'call', hits: 2, bytes: 800, ageMs: 12_000 }],
  totals: { routed: 5, rewrite: 2 },
  routing: { table: [{ kind: 'derivation', label: '推导证明', routes: ['p/m'], source: 'routing.derivation' }], log: { table: [{ kind: 'derivation', decisions: 3, routes: [{ route: 'p/m', count: 3 }] }], recent: [] } },
  fallbacks: [{ from: 'a/b', to: 'auto', reason: 'preset route unavailable' }],
  terms: [{ added: ['准确率'], updated: [], removed: ['精确度'], entries: 4 }],
  guards: { pass: 6, warn: 1, fail: 2, flagged: 1, formulas: 12, byReason: { formula_drift: 2, low_retention: 1 } },
  pipeline: { stats: { units: 20, prose: 14, processed: 8, rewritten: 6, kept: 2, flagged: 1, scoreBefore: 61, scoreAfter: 74 } },
  diff: { text: '+18/-11 词 · 相似度 0.91 · 公式 4 处不变' },
  glossary: { entries: 4, conflicts: 1, violations: 2 },
  math, refs, rubric: full, trace: robotScore,
  artifacts: ['paper.polished.tex', 'paper.polish-report.md'],
})
ok('audit produces markdown', audit.ok && audit.markdown.includes('# 润色审计报告') && audit.markdown.includes('## Token 消耗'))
ok('audit covers all five required axes', ['Token 消耗', '缓存命中率', '路由分发', '术语变更', '数学风险'].every(title => audit.markdown.includes(title)), audit.sections.map(row => row.title).join(','))
ok('audit reports spend numbers', audit.stats.tokensIn === 12_000 && audit.stats.cacheHitRate === 38, JSON.stringify(audit.stats))
ok('audit surfaces warnings', audit.warnings.some(line => line.includes('术语表')) && audit.warnings.some(line => line.includes('待重写')), JSON.stringify(audit.warnings))
lossless(audit, 'audit report')
ok('audit survives empty input', buildAudit().markdown.includes('运行概览'))
ok('audit lists guard block reasons', audit.markdown.includes('formula_drift×2'))

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
