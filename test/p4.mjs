/**
 * Audit board acceptance tests: the panel and the Markdown report must come from one
 * measurement, never two. Run with `node test/p4.mjs`.
 */

import { mkdtemp, writeFile, mkdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { collectAudit, renderAudit, buildAudit } from '../lib/audit.js'

let passed = 0
let failed = 0
function ok(name, condition, detail) {
  if (condition) { passed += 1; console.log(`ok   ${name}`) }
  else { failed += 1; console.log(`FAIL ${name}${detail === undefined ? '' : ` :: ${detail}`}`) }
}
function lossless(value, name) {
  ok(`${name} survives JSON round-trip`, JSON.stringify(JSON.parse(JSON.stringify(value))) === JSON.stringify(value))
}

const groups = ['overview', 'tokens', 'cache', 'routing', 'guards', 'terms', 'rules', 'scanners', 'humanize']

// ------------------------------------------------------- empty-input contract
const empty = collectAudit({})
ok('an empty round still measures every group', groups.every(key => empty[key] !== undefined && empty[key] !== null), Object.keys(empty).join(','))
ok('missing inputs become explicit zeros, never guesses',
  empty.tokens.calls === 0 && empty.tokens.total === 0 && empty.guards.pass === 0 && empty.scanners.math.formulas === 0,
  JSON.stringify(empty.tokens))
ok('cache rate stays null when nothing was looked up', empty.cache.hitRate === null, String(empty.cache.hitRate))
ok('a zero-call round warns instead of hiding it',
  empty.warnings.some(line => line.includes('没有任何模型调用')), JSON.stringify(empty.warnings))
ok('scanners keep their four sub-reports', ['math', 'refs', 'trace', 'rubric'].every(key => empty.scanners[key] !== undefined))
ok('unscanned verdicts say 未检查', empty.scanners.math.verdict === '未检查' && empty.scanners.trace.verdict === '未检查')
ok('a scan-less round says so instead of showing silent empty bars',
  empty.warnings.some(line => line.includes('没有稿件被扫描')), JSON.stringify(empty.warnings))
ok('an unmeasured voice says 未检查 instead of pretending to be clean',
  empty.humanize.verdict === '未检查' && empty.humanize.score === 0 && empty.humanize.residual === 0,
  JSON.stringify(empty.humanize))
lossless(empty, 'empty audit')

// Routing presets arrive in two shapes (bare route strings from the preset table,
// {route,count} from the decision log). Either one must render as text.
const routed = collectAudit({
  routing: {
    table: [
      { kind: 'derivation', routes: ['a/x', { route: 'b/y', count: 2 }], source: 'routing.derivation' },
      { kind: 'abstract_conclusion', routes: [], source: 'auto' },
    ],
    labels: { derivation: '推导证明', abstract_conclusion: '摘要结论' },
  },
})
ok('preset routes normalise to strings whatever the producer shape',
  routed.routing.presets[0].routes.join(',') === 'a/x,b/y', JSON.stringify(routed.routing.presets[0]))
ok('preset labels fall back to the Chinese label table',
  routed.routing.presets[0].label === '推导证明' && routed.routing.presets[1].label === '摘要结论',
  JSON.stringify(routed.routing.presets.map(row => row.label)))
ok('an empty preset route list reads as auto', renderAudit(routed).markdown.includes('摘要结论=auto'),
  renderAudit(routed).markdown.split('\n').find(line => line.includes('预设表')) ?? '(no preset line)')
ok('the rendered report can never print [object Object',
  !renderAudit(routed).markdown.includes('[object Object'),
  renderAudit(routed).markdown.split('\n').find(line => line.includes('预设表')) ?? '')

// ------------------------------------------------------------ measured numbers
const data = collectAudit({
  source: 'paper.tex',
  format: 'tex',
  template: 'cumcm',
  durationMs: 4200,
  pipeline: { stats: { units: 12, prose: 9, processed: 9, rewritten: 7, kept: 1, flagged: 2, scoreBefore: 61, scoreAfter: 88 } },
  spend: { calls: 14, inputTokens: 9000, outputTokens: 3000, failed: 1, cached: 3, ms: 42000 },
  cache: { lookups: 20, hits: 12, misses: 8, hitRate: 0.6, entries: 9, bytes: 180_000, stored: 9, evicted: 2, expired: 1, limits: { maxEntries: 200, maxBytes: 6_000_000, defaultTtlMs: 600_000 }, byNamespace: { call: 7, discover: 2 } },
  cacheTop: [{ namespace: 'call', hits: 5, bytes: 90_000, ageMs: 4000 }],
  totals: { routed: 9 },
  routing: {
    log: { table: [{ kind: 'derivation', decisions: 4, routes: [{ route: 'p/m1', count: 3 }, { route: 'p/m2', count: 1 }] }] },
    table: [{ kind: 'derivation', label: '推导证明', routes: ['p/m1'], source: 'preset' }],
  },
  fallbacks: [{ from: 'p/m1', to: 'p/m3', reason: 'block 2 unserved', at: Date.now() }],
  guards: { pass: 5, warn: 2, fail: 1, flagged: 2, formulas: 6, byReason: { low_retention: 2, formula_drift: 1 } },
  terms: [{ action: 'add', added: ['准确率'], updated: [], removed: [] }, { action: 'remove', added: [], updated: [], removed: ['老词'] }],
  rules: { protectedPhrases: ['YOLOv8', 'RMSE'], forbiddenKeywords: ['赋能'], minRetention: 0.6, formulaIsolation: true },
  humanize: {
    score: 54,
    verdict: 'mixed',
    residual: 3,
    aiFlavour: 38,
    features: {
      cliches: { hits: 4, per100: 11, verdict: 'loaded' },
      tells: { count: 3, examples: [{ text: '具有良好的应用前景', why: '空转评价：说清对谁有什么用' }] },
      burstiness: { cv: 0.31, verdict: 'mechanical' },
      openers: { diversity: 0.44, repeated: [{ word: 'we', count: 4 }] },
      evidence: { ratio: 0.2 },
      stance: { unhedged: 2 },
      structure: { verdict: 'uniform' },
    },
  },
  glossary: { entries: 24, conflicts: 1, violations: 3 },
  math: { verdict: 'warn', stats: { formulas: 7, undefinedSymbols: 3, conflicts: 0, unitIssues: 1, refIssues: 2 }, findings: [{ severity: 'high', where: '行 17', kind: 'symbol_undefined', detail: '符号 Z 未定义' }] },
  refs: { verdict: 'warn', stats: { labels: 2, referenced: 0, figures: 1, tables: 1, captions: 1, bibitems: 2, cited: 0, high: 1 }, findings: [{ severity: 'high', where: '行 22', kind: 'equation_gap', target: '式(3)', detail: '虚引' }] },
  trace: { score: 42, verdict: 'medium', stats: { sentences: 30, risky: 4, lengthCV: 0.31 }, hotspots: [{ line: 7, risk: 60, flags: ['cliche'], text: '综上所述' }] },
  rubric: { template: 'cumcm', templateLabel: '国赛', score: 50, stats: { requiredMissing: 2 }, missing: [{ label: '灵敏度分析', required: true }], todos: ['【必补】灵敏度分析'] },
  preflight: { verdict: 'warn', score: 88, blockers: [], advisories: ['template'], checks: [{ id: 'template', status: 'warn', blocking: false, summary: '缺章 8' }], stats: { reused: 6 }, todo: ['[章节结构] 缺章 8'] },
  artifacts: ['paper.polished.tex'],
})

ok('source and template are carried through', data.source === 'paper.tex' && data.template === 'cumcm')
ok('token arithmetic is derived, not copied', data.tokens.total === 12000 && data.tokens.perCall === 857 && data.tokens.perRewritten === 1714 && data.tokens.msPerCall === 3000,
  JSON.stringify(data.tokens))
ok('cache percentage is rounded once', data.cache.hitRate === 60 && data.cache.ttlSeconds === 600)
ok('namespace distribution keeps every entry', data.cache.byNamespace.length === 2 && data.cache.byNamespace[0].count === 7)
ok('routing keeps decisions and per-route counts',
  data.routing.decisions === 4 && data.routing.kinds[0].routes[0].count === 3 && data.routing.presets[0].source === 'preset')
ok('fallback events survive with timestamps', data.routing.fallbacks.length === 1 && Number.isFinite(data.routing.fallbacks[0].at))
ok('guard reasons are sorted by frequency', data.guards.reasons[0].kind === 'low_retention' && data.guards.reasons.length === 2)
ok('terminology sets are de-duplicated', data.terms.added.length === 1 && data.terms.removed[0] === '老词' && data.terms.events === 2)
ok('workspace rules reach the board', data.rules.protectedPhrases.length === 2 && data.rules.forbiddenKeywords[0] === '赋能' && data.rules.minRetention === 0.6)
ok('human-voice measurements reach the board',
  data.humanize.score === 54 && data.humanize.tells === 3 && data.humanize.cliches === 4 && data.humanize.burstiness === 0.31,
  JSON.stringify(data.humanize))
ok('residual boilerplate raises a warning',
  data.warnings.some(line => line.includes('空转评价') && line.includes('polish_humanize')), JSON.stringify(data.warnings))
ok('boilerplate examples are carried through', data.humanize.examples[0].text === '具有良好的应用前景')
ok('scanner findings are split by severity', data.scanners.math.high.length === 1 && data.scanners.refs.high === 1)
ok('todos merge caller, rubric and preflight items', data.todos.includes('【必补】灵敏度分析') && data.todos.includes('[章节结构] 缺章 8'), JSON.stringify(data.todos))
ok('preflight verdict and readiness reach the board', data.scanners.preflight.verdict === 'warn' && data.scanners.preflight.score === 88 && data.stats.preflightVerdict === 'warn' && data.stats.preflightScore === 88, JSON.stringify(data.stats))
ok('reused scanner count reaches the board', data.stats.preflightReused === 6, JSON.stringify(data.stats))
ok('warnings name the actionable blockers',
  data.warnings.some(line => line.includes('术语表')) && data.warnings.some(line => line.includes('待重写')),
  JSON.stringify(data.warnings))
ok('generatedAt is a parseable stamp', !Number.isNaN(Date.parse(data.generatedAt)))
ok('a scanned round drops the missing-scan warning', !data.warnings.some(line => line.includes('没有稿件被扫描')), JSON.stringify(data.warnings))
lossless(data, 'measured audit')

// ------------------------------------------- single source of truth behaviour
const rendered = renderAudit(data)
ok('the report renders every measured group', rendered.sections.length >= 10, String(rendered.sections.length))
for (const needle of ['12000', '60%', 'YOLOv8', '赋能', 'low_retention×2', '符号 Z 未定义', '式(3)', '42/100', '50/100', '灵敏度分析', '人味分：54', '具有良好的应用前景', '投稿前体检', '88/100', 'template=WARN']) {
  ok(`report text carries the measured ${needle}`, rendered.markdown.includes(needle), rendered.markdown.slice(0, 160))
}

// mutate one number: the markdown must follow, proving there is one source
const shifted = renderAudit({ ...data, tokens: { ...data.tokens, total: 99999 } })
ok('a changed measurement changes the report', shifted.markdown.includes('99999') && !shifted.markdown.includes('12000'))

ok('buildAudit equals renderAudit(collectAudit(...))',
  buildAudit({ source: 'x', spend: { calls: 2, inputTokens: 10, outputTokens: 5 } }).markdown
  === renderAudit(collectAudit({ source: 'x', spend: { calls: 2, inputTokens: 10, outputTokens: 5 } })).markdown)

// ------------------------------------------------- persisted report round-trip
const cwd = await mkdtemp(join(tmpdir(), 'pp-report-'))
await mkdir(join(cwd, '.dsh-paper-polish'), { recursive: true })
await writeFile(join(cwd, '.dsh-paper-polish/queue.json'), JSON.stringify({ version: 1, tasks: [] }), 'utf8')
const target = join(cwd, '.dsh-paper-polish/audit-board.json')
await writeFile(target, JSON.stringify(data, null, 2), 'utf8')
const revived = JSON.parse(await readFile(target, 'utf8'))
ok('a stored board reloads identically', JSON.stringify(revived) === JSON.stringify(data))
ok('the reloaded board renders the same report', renderAudit(revived).markdown === rendered.markdown)

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
