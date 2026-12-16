/**
 * Corpus replay gate. Run with `node test/corpus.mjs`.
 *
 * corpus/*.json stores every false positive this plugin has ever had to fix, plus
 * the false negatives that motivated a new family — each as one real manuscript
 * fragment with an explicit expectation. This file does three things and nothing
 * else it could cheat at:
 *
 *   1. validates every row against the corpus schema (structure, unique id, legal
 *      kind/probe, expected keys it can actually replay);
 *   2. replays every row against the REAL rule engine (lib/lint.js, lib/gpt.js,
 *      lib/math.js, lib/grammar.js, lib/caption.js, lib/english.js, lib/trace.js,
 *      lib/scan.js, lib/citation.js, lib/glossary.js) and requires the current
 *      behaviour to match the stored expectation — a re-introduced false positive
 *      or a newly diluted GPT tell turns this file red;
 *   3. proves the gate has teeth with an inverted fixture: a row whose expectation
 *      contradicts the engine today must come back as a regression, and a row with
 *      no probe result must land in `uncovered` rather than being counted as a pass.
 *
 * KNOWN_ISSUES below is a whitelist of admitted, still-broken behaviour. Those rows
 * are NOT asserted for correctness; they are asserted to still be broken, so the
 * day someone fixes the rule this file asks them to move the row out of the
 * whitelist. No lib rule is ever weakened here to make a row pass.
 */

import { lintText } from '../lib/lint.js'
import { gptSignature } from '../lib/gpt.js'
import { inspectMath, inspectMathProse } from '../lib/math.js'
import { checkGrammar } from '../lib/grammar.js'
import { checkStats } from '../lib/stats.js'
import { lintCaption, captionRefEcho } from '../lib/caption.js'
import { assessEnglish, sectionVoice } from '../lib/english.js'
import { traceScore } from '../lib/trace.js'
import { scan } from '../lib/scan.js'
import { inspectCitations } from '../lib/citation.js'
import { auditAbbreviations } from '../lib/glossary.js'
import { checkFigureNumbers } from '../lib/figmatch.js'
import { checkRefs } from '../lib/refs.js'
import { loadCorpus, assertSample, runCorpus, corpusCoverage, parseSample, CORPUS_PROBES } from '../lib/corpus.js'

let passed = 0
let failed = 0
function ok(name, condition, extra) {
  if (condition) { passed += 1; console.log(`ok   ${name}`) }
  else {
    failed += 1
    console.log(`FAIL ${name}${extra === undefined || extra === '' ? '' : ` :: ${extra}`}`)
  }
}

/** Admitted defects: the rule still misfires today. Fix the rule, then delete the row. */
const KNOWN_ISSUES = []
const KNOWN_SET = new Set(KNOWN_ISSUES)

/* --------------------------------------------------------------- fixtures */

const FIXTURE_REFERENCE_TYPES = { 3: 'review', 5: 'empirical', 7: 'empirical' }
const FIXTURE_GLOSSARY = {
  version: 2,
  entries: [
    { id: 'svm', en: 'Support Vector Machine', zh: '支持向量机', form: 'SVM', variants: ['Support Vector Machines'] },
    { id: 'cnn', en: 'Convolutional Neural Network', zh: '卷积神经网络', form: 'CNN', variants: [] },
  ],
}

/* ----------------------------------------------------------------- probes */

/** One probe = real function call → `{ probe, verdict, ids, severities, stats }`. */
const PROBES = {
  lint(input, format) {
    const r = lintText(input, { format })
    return { probe: 'lint', verdict: r.verdict, ids: r.findings.map(f => f.id), findings: r.findings, stats: { gptScore: r.stats.gptScore } }
  },
  gpt(input) {
    const s = gptSignature(input)
    const ids = []
    for (const signal of s.signals) for (let i = 0; i < signal.count; i++) ids.push(signal.id)
    for (const signal of (s.paragraphs?.signals ?? [])) ids.push(signal.id)
    if (s.families?.academic?.cluster) ids.push('academic_cluster')
    if ((s.families?.academic?.per100 ?? 0) >= 12 && (s.families?.academic?.constructs ?? 0) >= 3) ids.push('academic_rate_high')
    if (s.families?.chat?.smoking) ids.push('chat_smoking')
    return { probe: 'gpt', verdict: s.verdict, ids, findings: s.signals.map(x => ({ id: x.id, severity: 'warn' })), stats: { score: s.score, academicPer100: s.stats.academicPer100 } }
  },
  math(input, format) {
    const m = inspectMath(input, { format })
    const p = inspectMathProse(input, { format })
    return {
      probe: 'math',
      verdict: m.verdict,
      ids: [...m.findings.map(f => f.kind), ...p.findings.map(f => f.kind)],
      findings: [...m.findings, ...p.findings],
      stats: { undefinedSymbols: m.stats.undefinedSymbols, units: m.stats.units },
    }
  },
  grammar(input) {
    const g = checkGrammar(input)
    return { probe: 'grammar', verdict: g.verdict, ids: g.findings.map(f => f.id), findings: g.findings, stats: g.stats }
  },
  stats(input) {
    const s = checkStats(input)
    return { probe: 'stats', verdict: s.verdict, ids: s.findings.map(f => f.id), findings: s.findings, stats: s.stats }
  },
  caption(input) {
    const c = lintCaption(input, { kind: 'figure' })
    const e = captionRefEcho(input, {})
    return {
      probe: 'caption',
      verdict: c.verdict,
      ids: [...c.findings.map(f => f.id), ...e.findings.map(f => f.id)],
      findings: [...c.findings, ...e.findings],
      stats: { words: c.stats.words },
    }
  },
  english(input, format) {
    const a = assessEnglish(input, { format })
    return { probe: 'english', verdict: a.verdict, ids: a.hotspots.map(h => h.kind), findings: a.hotspots, stats: a.stats }
  },
  voice(input, format) {
    const v = sectionVoice(input, { format })
    return { probe: 'voice', verdict: v.verdict, ids: v.findings.map(f => f.kind), findings: v.findings, stats: v.stats }
  },
  trace(input) {
    const t = traceScore(input)
    const ids = [...t.signals.map(s => s.label), ...t.hotspots.flatMap(h => h.flags)]
    return { probe: 'trace', verdict: t.verdict, ids, findings: t.signals.map(s => ({ id: s.label, severity: 'warn' })), stats: { score: t.score } }
  },
  scan(input) {
    const s = scan(input, {})
    return { probe: 'scan', verdict: null, ids: s.issues.map(i => i.rule), findings: s.issues, stats: { score: s.score } }
  },
  citation(input, format) {
    const c = inspectCitations(input, { referenceTypes: FIXTURE_REFERENCE_TYPES, format })
    return { probe: 'citation', verdict: c.verdict, ids: c.findings.map(f => f.kind), findings: c.findings, stats: c.stats }
  },
  abbrev(input) {
    const a = auditAbbreviations(input, FIXTURE_GLOSSARY)
    return { probe: 'abbrev', verdict: a.verdict, ids: a.findings.map(f => f.kind), findings: a.findings, stats: a.stats }
  },
  figmatch(input, format) {
    const r = checkFigureNumbers(input, { format })
    return { probe: 'figmatch', verdict: r.verdict, ids: r.rows.map(row => row.rule), findings: r.rows, stats: r.stats }
  },
  refs(input, format) {
    const r = checkRefs(input, { format })
    return { probe: 'refs', verdict: r.verdict, ids: r.findings.map(f => f.kind), findings: r.findings, stats: r.stats }
  },
}

ok('every registered probe has a replay adapter', CORPUS_PROBES.every(name => typeof PROBES[name] === 'function'),
  CORPUS_PROBES.filter(name => typeof PROBES[name] !== 'function').join(','))

/* -------------------------------------------------------------- 1. schema */

const load = loadCorpus(new URL('../corpus', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
ok('corpus directory loads without a corrupt file', load.ok, JSON.stringify(load.skipped.slice(0, 4)))
ok('corpus is not empty', load.samples.length > 0, `${load.samples.length} samples`)

const samples = load.samples
const seenIds = new Map()
for (const sample of samples) {
  const problems = []
  if (sample.id !== (sample.file ?? '').replace(/\.json$/, '')) problems.push('id != file name')
  if (!['false-positive', 'false-negative'].includes(sample.kind)) problems.push(`kind=${sample.kind}`)
  if (!CORPUS_PROBES.includes(sample.probe)) problems.push(`probe=${sample.probe}`)
  if (typeof sample.rule !== 'string' || sample.rule === '') problems.push('empty rule')
  if (typeof sample.input !== 'string' || sample.input.trim().length === 0) problems.push('empty input')
  if (typeof sample.why !== 'string' || sample.why.length < 12) problems.push('why too short')
  if (typeof sample.source !== 'string' || sample.source.length < 6) problems.push('source too short')
  if (typeof sample.addedIn !== 'string' || !/^v\d+\.\d+(?:\.\d+)?$/.test(sample.addedIn)) problems.push(`addedIn=${sample.addedIn}`)
  if (typeof sample.family !== 'string' || sample.family === '') problems.push('missing family')
  if (typeof sample.expected !== 'object' || sample.expected === null) problems.push('expected not an object')
  if (sample.knownIssue !== undefined && !KNOWN_SET.has(sample.id)) problems.push('knownIssue without whitelist entry')
  if (KNOWN_SET.has(sample.id) && typeof sample.knownIssue !== 'string') problems.push('whitelisted without knownIssue text')
  ok(`schema ${sample.id}`, problems.length === 0, problems.join(' / '))
  seenIds.set(sample.id, (seenIds.get(sample.id) ?? 0) + 1)
}
const duplicated = [...seenIds].filter(([, n]) => n > 1).map(([id]) => id)
ok('sample ids are globally unique', duplicated.length === 0, duplicated.join(','))
ok('known-issue whitelist matches the rows marked known',
  KNOWN_ISSUES.every(id => samples.some(s => s.id === id)) && samples.filter(s => s.knownIssue).every(s => KNOWN_SET.has(s.id)),
  JSON.stringify({ whitelist: KNOWN_ISSUES, marked: samples.filter(s => s.knownIssue).map(s => s.id) }))

/* ------------------------------------------------------------- 2. replay  */

const observations = {}
const replayErrors = {}
for (const sample of samples) {
  const adapter = PROBES[sample.probe]
  if (typeof adapter !== 'function') { replayErrors[sample.id] = `no adapter for probe ${sample.probe}`; continue }
  try {
    observations[sample.id] = adapter(sample.input, sample.format ?? 'txt')
  } catch (error) {
    replayErrors[sample.id] = `probe threw: ${error.message}`
  }
}
ok('every probe call returns without throwing', Object.keys(replayErrors).length === 0, JSON.stringify(replayErrors))

for (const sample of samples) {
  if (KNOWN_SET.has(sample.id)) continue
  const verdict = assertSample(observations, sample)
  ok(`replay ${sample.id} (${sample.probe}/${sample.rule})`, verdict.ok, `${verdict.why} :: ${JSON.stringify(verdict.observed?.ids ?? verdict.observed)}`)
}

// The whitelist must be a list of live defects, not a hiding place: each row has to
// still fail its expectation, otherwise the rule was fixed and the exemption is stale.
for (const id of KNOWN_ISSUES) {
  const sample = samples.find(s => s.id === id)
  const verdict = sample === undefined ? { ok: false, why: 'row missing from corpus' } : assertSample(observations, sample)
  ok(`known-issue ${id} is still a real defect (remove it once fixed)`, verdict.ok === false,
    verdict.ok ? 'the engine now satisfies this row — delete it from KNOWN_ISSUES and keep the expectation' : verdict.why)
}

/* ------------------------------------------------------------ 3. coverage */

const coverage = corpusCoverage(samples)
ok(`corpus has at least 24 samples (${coverage.total})`, coverage.total >= 24, String(coverage.total))
ok(`every family has at least 2 rows (thin: ${coverage.thinFamilies.join(',') || 'none'})`,
  coverage.thinFamilies.length === 0, JSON.stringify(coverage.byFamily))
ok('false-positive rows dominate the corpus', (coverage.byKind['false-positive'] ?? 0) >= 8, JSON.stringify(coverage.byKind))
ok('false-negative rows are present in bulk', (coverage.byKind['false-negative'] ?? 0) >= 8, JSON.stringify(coverage.byKind))
const coreProbes = ['lint', 'gpt', 'math', 'grammar', 'caption', 'english']
ok('each core probe carries both a false-positive and a false-negative row', coreProbes.every((probe) => {
  const rows = samples.filter(s => s.probe === probe)
  return rows.some(s => s.kind === 'false-positive') && rows.some(s => s.kind === 'false-negative')
}), coreProbes.filter(probe => {
  const rows = samples.filter(s => s.probe === probe)
  return !(rows.some(s => s.kind === 'false-positive') && rows.some(s => s.kind === 'false-negative'))
}).join(','))
ok('the eight named false-positive families are all represented', [
  'state-word', 'citation-number', 'legit-acronym', 'latex-masking', 'figure-present-tense',
  'proper-noun', 'unit-thousand-format', 'gpt-dilution-long',
].every(family => (coverage.byFamily[family] ?? 0) >= 2), JSON.stringify(coverage.byFamily))
ok('extra families mined from the existing tests are represented', [
  'cjk-punctuation', 'zh-syntax', 'cohesion', 'confusable-and-doubled', 'voice-passive',
  'gpt-paragraph-template', 'gpt-register', 'structure-lint', 'escape-bare-chars', 'stacking-gate',
  'math-catch', 'caption-hygiene', 'abbrev-catch',
].every(family => (coverage.byFamily[family] ?? 0) >= 2), Object.keys(coverage.byFamily).join(','))
ok('the full batch replay reports no regression outside the whitelist', (() => {
  const run = runCorpus(observations, { samples })
  return run.failed === 0 && run.regressions.length === 0 && run.knownIssues === KNOWN_ISSUES.length
})(), JSON.stringify(runCorpus(observations, { samples }).regressions.slice(0, 5)))
ok('runCorpus counts every row exactly once', (() => {
  const run = runCorpus(observations, { samples })
  return run.total === samples.length && run.passed + run.failed + run.knownIssues + run.uncovered === run.total
})(), JSON.stringify({ t: samples.length }))
ok('coverage split by probe/kind is reported per bucket', (() => {
  const run = runCorpus(observations, { samples })
  return run.coverage.byProbe.lint.total >= 8 && run.coverage.byKind['false-positive'].total >= 8
    && run.coverage.byProbe.lint.passed + run.coverage.byProbe.lint.failed + run.coverage.byProbe.lint.known === run.coverage.byProbe.lint.total
})(), JSON.stringify(runCorpus(observations, { samples }).coverage.byProbe))
ok('loadCorpus can filter by probe', loadCorpus(new URL('../corpus', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'), { probes: ['caption'] })
  .samples.every(s => s.probe === 'caption'))
ok('loadCorpus can filter by kind', loadCorpus(new URL('../corpus', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'), { kinds: ['false-negative'] })
  .samples.every(s => s.kind === 'false-negative'))

/* ---------------------------------------------------- 4. the gate has teeth */

// A row that claims "this must not fire" while the rule does fire MUST be reported
// as a regression. Without this, the whole corpus could be green on an empty engine.
const SYNTHETIC_FALSE_POSITIVE = {
  id: 'synthetic-must-catch-a-regression',
  kind: 'false-positive',
  probe: 'lint',
  rule: 'latex_percent',
  format: 'tex',
  family: 'synthetic',
  input: 'The yield was 50% under the recorded settings for all four seeds.',
  expected: { finds: false, atMost: 0 },
  why: '反向用例：断言与实际行为相反，runCorpus 必须把它判成回归，证明防线不是空转。',
  addedIn: 'v1.28',
  source: 'test/corpus.mjs 内置反向夹具',
}
const syntheticRun = runCorpus(
  { 'synthetic-must-catch-a-regression': PROBES.lint(SYNTHETIC_FALSE_POSITIVE.input, 'tex') },
  { samples: [SYNTHETIC_FALSE_POSITIVE] },
)
ok('a contradicted expectation is reported as a regression', syntheticRun.failed === 1 && syntheticRun.regressions.length === 1
  && syntheticRun.regressions[0].id === SYNTHETIC_FALSE_POSITIVE.id, JSON.stringify(syntheticRun.regressions))
ok('the regression row carries probe, rule, why and an 80-char input preview', (() => {
  const row = syntheticRun.regressions[0] ?? {}
  return row.probe === 'lint' && row.rule === 'latex_percent' && typeof row.why === 'string' && row.why.length > 4
    && typeof row.input === 'string' && row.input.length <= 80 && row.input.includes('50%')
})(), JSON.stringify(syntheticRun.regressions[0]))
ok('a false-negative expectation that the engine does not meet also regresses', (() => {
  const row = {
    ...SYNTHETIC_FALSE_POSITIVE,
    id: 'synthetic-must-catch-a-miss',
    kind: 'false-negative',
    rule: 'nonexistent_rule_id',
    expected: { finds: true },
  }
  const r = runCorpus({ [row.id]: PROBES.lint(row.input, 'tex') }, { samples: [row] })
  return r.failed === 1 && r.regressions[0].why.includes('漏报')
})(), JSON.stringify(runCorpus({ a: { ids: [] } }, { samples: [] }).regressions))
ok('a sample with no probe result lands in uncovered, never in passed', (() => {
  const r = runCorpus({}, { samples: [SYNTHETIC_FALSE_POSITIVE] })
  return r.uncovered === 1 && r.passed === 0 && r.failed === 0 && r.uncoveredRows[0].probe === 'lint'
    && r.verdict === 'incomplete'
})(), JSON.stringify(runCorpus({}, { samples: [SYNTHETIC_FALSE_POSITIVE] }).uncoveredRows))
ok('a known-issue row is counted apart and never as a passing gate', (() => {
  const row = { ...SYNTHETIC_FALSE_POSITIVE, knownIssue: 'admitted defect for the fixture' }
  const r = runCorpus({ [row.id]: PROBES.lint(row.input, 'tex') }, { samples: [row] })
  return r.failed === 0 && r.knownIssues === 1 && r.regressions.length === 0 && r.known[0].id === row.id
})(), JSON.stringify(runCorpus({ a: { ids: [] } }, { samples: [] })))

// parseSample rejects broken rows in memory, so a bad corpus file can never be
// silently skipped into a green run.
ok('parseSample rejects a row missing required fields', parseSample({ id: 'x', kind: 'false-positive' }, 'x.json').ok === false)
ok('parseSample rejects an illegal kind', parseSample({
  ...SYNTHETIC_FALSE_POSITIVE, file: undefined, kind: 'maybe',
}, 'x.json').ok === false)
ok('parseSample rejects an unregistered probe', parseSample({
  ...SYNTHETIC_FALSE_POSITIVE, file: undefined, probe: 'crystal-ball',
}, 'x.json').ok === false)
ok('parseSample rejects an unknown expected key (typo must not be silent)', parseSample({
  ...SYNTHETIC_FALSE_POSITIVE, file: undefined, expected: { find: false },
}, 'x.json').ok === false)
ok('parseSample rejects an empty expected object', parseSample({
  ...SYNTHETIC_FALSE_POSITIVE, file: undefined, expected: {},
}, 'x.json').ok === false)
ok('parseSample rejects an unknown top-level field', parseSample({
  ...SYNTHETIC_FALSE_POSITIVE, file: undefined, extra: 1,
}, 'x.json').ok === false)
ok('parseSample accepts a well-formed row', parseSample({ ...SYNTHETIC_FALSE_POSITIVE, file: undefined }, 'x.json').ok === true)
ok('loadCorpus reports an unreadable directory instead of returning a silent empty pass', (() => {
  const r = loadCorpus('no-such-corpus-dir')
  return r.ok === false && r.samples.length === 0 && r.skipped[0]?.reason === 'unreadable-directory'
})(), JSON.stringify(loadCorpus('no-such-corpus-dir').skipped))
ok('assertSample normalizes a bare id list', assertSample({ ids: ['latex_percent'] }, { ...SYNTHETIC_FALSE_POSITIVE, file: undefined }).ok === false)
ok('assertSample honours atMost against repeated hits', (() => {
  const row = { ...SYNTHETIC_FALSE_POSITIVE, file: undefined, expected: { finds: true, atMost: 1 } }
  const within = assertSample({ ids: ['latex_percent'] }, row)
  const over = assertSample({ ids: ['latex_percent', 'latex_percent', 'latex_percent'] }, row)
  return within.ok === true && over.ok === false
})())
ok('assertSample honours the severity floor', (() => {
  const row = { ...SYNTHETIC_FALSE_POSITIVE, file: undefined, probe: 'voice', rule: 'section_passive', expected: { finds: true, minSeverity: 'medium' } }
  const low = assertSample({ ids: ['section_passive'], severities: { section_passive: 'low' } }, row)
  const medium = assertSample({ ids: ['section_passive'], severities: { section_passive: 'medium' } }, row)
  return low.ok === false && medium.ok === true
})())
ok('results stay JSON-lossless for the report layer', (() => {
  const run = runCorpus(observations, { samples })
  return JSON.stringify(run) === JSON.stringify(JSON.parse(JSON.stringify(run)))
})())

console.log(`\n${passed} passed, ${failed} failed`)
process.exitCode = failed > 0 ? 1 : 0
