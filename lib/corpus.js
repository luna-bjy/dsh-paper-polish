/**
 * False-positive / false-negative replay corpus.
 *
 * Rule engines rot in one specific way: a scanner that once cried wolf at
 * `\cite{vaswani2017_attention_is_all}` teaches the user to ignore the whole
 * report, and a detector that stays silent on a real GPT cadence because a long
 * methods section diluted the rate lets the worst drafts through. Every fix of
 * either kind is only permanent if a stored sample re-runs it. That is what this
 * module is for: `corpus/*.json` holds one real manuscript fragment per fixed
 * defect, and this file replays them against whatever the probes currently do.
 *
 * Design rules that matter:
 *   - Corpus text is data. Nothing here executes, rewrites or installs anything;
 *     a sample never touches the network or the filesystem except to be read.
 *   - A missing probe result is NEVER a pass. Samples the current run could not
 *     replay land in `uncovered` with their reason, so coverage holes are visible
 *     instead of quietly inflating the pass count.
 *   - A sample carrying `knownIssue` is an admitted defect, not a regression. It
 *     is counted separately so a green run cannot be bought by deleting the rows
 *     that currently fail — and so the list of still-broken behaviour is auditable.
 *   - `assertSample` compares against the *expected* verdict, never against a
 *     recorded score. The corpus pins intent ("this must not fire", "this must
 *     fire"), which survives later re-weighting; a frozen number would not.
 *
 * Zero dependencies, pure ESM, JSON-lossless returns.
 * @module
 */

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

/* ------------------------------------------------------------------ schema */

/** Every sample must carry these nine fields (see the corpus README shape). */
const CORPUS_REQUIRED_FIELDS = Object.freeze([
  'id', 'kind', 'probe', 'rule', 'input', 'expected', 'why', 'addedIn', 'source',
])

/** Optional extras the replay understands: `family`, `format`, `knownIssue`. */
const CORPUS_OPTIONAL_FIELDS = Object.freeze(['family', 'format', 'knownIssue', 'options', 'notes'])

const CORPUS_KINDS = Object.freeze(['false-positive', 'false-negative'])

/** Probes the test harness knows how to replay. Unknown probe = wiring gap, not silence. */
export const CORPUS_PROBES = Object.freeze([
  'lint', 'gpt', 'math', 'grammar', 'stats', 'caption', 'english', 'trace', 'scan', 'citation', 'abbrev', 'voice',
  'figmatch', 'refs',
])

/** Severity ladder used by `expected.severity` / `expected.minSeverity` (advisory must not become blocking). */
const SEVERITY_RANK = { info: 0, low: 1, medium: 2, high: 3, risk: 4, warn: 5, fail: 6 }

/** Keys `expected` may use; a typo here must surface as a schema error, not silence. */
const CORPUS_EXPECTED_KEYS = Object.freeze(['finds', 'atMost', 'mustNotInclude', 'includeIds', 'severity', 'minSeverity', 'verdict'])

/* ------------------------------------------------------------------- loading */

/**
 * Validate one raw corpus object into a replayable sample.
 * Pure so a caller can lint a row in memory without writing a file.
 * @param {unknown} raw - parsed JSON of one corpus file.
 * @param {string} [file] - originating file name, for the error report.
 * @returns {{ ok: boolean, sample?: object, reason?: string, detail?: string }}
 */
export function parseSample(raw, file) {
  const where = file ? ` (${file})` : ''
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, reason: 'not-an-object', detail: `样本必须是对象${where}` }
  }
  const missing = CORPUS_REQUIRED_FIELDS.filter(key => raw[key] === undefined || raw[key] === null || raw[key] === '')
  if (missing.length > 0) return { ok: false, reason: 'missing-fields', detail: `缺字段 ${missing.join('、')}${where}` }
  if (typeof raw.input !== 'string') return { ok: false, reason: 'bad-input', detail: `input 必须是字符串${where}` }
  if (!CORPUS_KINDS.includes(raw.kind)) return { ok: false, reason: 'bad-kind', detail: `kind=「${raw.kind}」非法${where}` }
  if (typeof raw.probe !== 'string' || !CORPUS_PROBES.includes(raw.probe)) {
    return { ok: false, reason: 'bad-probe', detail: `probe=「${raw.probe}」不在已登记探针表内${where}` }
  }
  if (typeof raw.rule !== 'string') return { ok: false, reason: 'bad-rule', detail: `rule 必须是字符串${where}` }
  if (typeof raw.expected !== 'object' || Array.isArray(raw.expected)) {
    return { ok: false, reason: 'bad-expected', detail: `expected 必须是对象${where}` }
  }
  const exp = raw.expected
  const hasAssertion = CORPUS_EXPECTED_KEYS.some(k => exp[k] !== undefined)
  if (!hasAssertion) return { ok: false, reason: 'empty-expected', detail: `expected 至少要有一个断言${where}` }
  const badExpKey = Object.keys(exp).filter(k => !CORPUS_EXPECTED_KEYS.includes(k))
  if (badExpKey.length > 0) return { ok: false, reason: 'bad-expected-key', detail: `expected 含未知断言 ${badExpKey.join('、')}${where}` }
  for (const key of ['severity', 'minSeverity']) {
    if (exp[key] !== undefined && !Object.hasOwn(SEVERITY_RANK, exp[key])) {
      return { ok: false, reason: `bad-${key}`, detail: `expected.${key}=「${exp[key]}」不在等级表 info/low/medium/high/risk/warn/fail${where}` }
    }
  }
  if (exp.verdict !== undefined
    && !(typeof exp.verdict === 'string' || (Array.isArray(exp.verdict) && exp.verdict.every(v => typeof v === 'string')))) {
    return { ok: false, reason: 'bad-verdict', detail: `expected.verdict 必须是字符串或字符串数组${where}` }
  }
  if (exp.finds !== undefined && typeof exp.finds !== 'boolean') {
    return { ok: false, reason: 'bad-finds', detail: `expected.finds 必须是布尔${where}` }
  }
  if (exp.atMost !== undefined && (!Number.isInteger(exp.atMost) || exp.atMost < 0)) {
    return { ok: false, reason: 'bad-atMost', detail: `expected.atMost 必须是非负整数${where}` }
  }
  for (const key of ['mustNotInclude', 'includeIds']) {
    const list = exp[key]
    if (list !== undefined && (!Array.isArray(list) || list.some(x => typeof x !== 'string'))) {
      return { ok: false, reason: `bad-${key}`, detail: `expected.${key} 必须是字符串数组${where}` }
    }
  }
  // Fields the loader/harness attaches itself are never treated as schema drift.
  const internal = new Set(['file', 'expectedDerived'])
  const unknown = Object.keys(raw).filter(k => !internal.has(k)
    && ![...CORPUS_REQUIRED_FIELDS, ...CORPUS_OPTIONAL_FIELDS].includes(k))
  if (unknown.length > 0) return { ok: false, reason: 'unknown-fields', detail: `多余字段 ${unknown.join('、')}${where}` }
  const sample = { ...raw }
  // `finds` defaults follow the kind: a false-positive row forbids its rule,
  // a false-negative row requires it. Silence is never interpreted as "no rule".
  if (sample.expected.finds === undefined && sample.expected.includeIds === undefined) {
    sample.expected = { ...sample.expected, finds: sample.kind === 'false-negative' }
    sample.expectedDerived = true
  }
  return { ok: true, sample }
}

/**
 * Read a corpus directory into replayable samples.
 * Corrupt or invalid files are skipped and reported — one bad row must never
 * take the whole regression gate down.
 * @param {string} dir - absolute or workspace-relative directory (usually `corpus`).
 * @param {{ probes?: string[], kinds?: string[], files?: string[] }} [options] - filters.
 * @returns {{ ok: boolean, dir: string, samples: object[], skipped: Array<{file: string, reason: string, detail: string}>, counts: object }}
 */
export function loadCorpus(dir, options = {}) {
  const report = { ok: true, dir: String(dir ?? ''), samples: [], skipped: [], counts: {} }
  let names = []
  try {
    names = readdirSync(dir).filter(name => name.endsWith('.json')).sort()
    if (!statSync(dir).isDirectory()) throw new Error('not-a-directory')
  } catch (error) {
    return { ...report, ok: false, skipped: [{ file: String(dir ?? ''), reason: 'unreadable-directory', detail: error.message }] }
  }
  if (Array.isArray(options.files)) names = names.filter(name => options.files.includes(name))
  const probeFilter = Array.isArray(options.probes) && options.probes.length > 0 ? new Set(options.probes) : null
  const kindFilter = Array.isArray(options.kinds) && options.kinds.length > 0 ? new Set(options.kinds) : null
  for (const name of names) {
    const path = join(dir, name)
    let parsed = null
    try {
      parsed = JSON.parse(readFileSync(path, 'utf8'))
    } catch (error) {
      report.skipped.push({ file: name, reason: 'corrupt-json', detail: error.message })
      continue
    }
    const verdict = parseSample(parsed, name)
    if (!verdict.ok) {
      report.skipped.push({ file: name, reason: verdict.reason, detail: verdict.detail })
      continue
    }
    const sample = { ...verdict.sample, file: name }
    if (probeFilter !== null && !probeFilter.has(sample.probe)) continue
    if (kindFilter !== null && !kindFilter.has(sample.kind)) continue
    report.samples.push(sample)
    const bucket = `${sample.probe}/${sample.kind}`
    report.counts[bucket] = (report.counts[bucket] ?? 0) + 1
  }
  report.ok = report.skipped.length === 0
  return report
}

/* --------------------------------------------------------------- assertion */

/** Accept an observation however the caller keyed it, or null when absent. */
function pickObservation(probeResults, sample) {
  if (probeResults === null || probeResults === undefined) return null
  if (Array.isArray(probeResults)) {
    return probeResults.find(row => row && (row.id === sample.id || row.sampleId === sample.id)) ?? null
  }
  if (typeof probeResults !== 'object') return null
  if (Array.isArray(probeResults.observations)) {
    return pickObservation(probeResults.observations, sample)
  }
  if (probeResults.observations && typeof probeResults.observations === 'object') {
    return pickObservation(probeResults.observations, sample)
  }
  if (Object.hasOwn(probeResults, sample.id)) {
    const row = probeResults[sample.id]
    return Array.isArray(row) ? { probe: sample.probe, ids: row } : row
  }
  if (Array.isArray(probeResults[sample.probe])) return { probe: sample.probe, ids: probeResults[sample.probe] }
  if (probeResults.ids !== undefined || probeResults.findings !== undefined) return probeResults
  const byProbe = probeResults[sample.probe]
  if (byProbe && typeof byProbe === 'object') return byProbe
  return null
}

/** Coerce whatever a probe returned into `{ ids, counts, severities, verdict }`. */
function normalize(observation) {
  const src = observation ?? {}
  const rawIds = Array.isArray(src.ids) ? src.ids : (Array.isArray(src.findings) ? src.findings.map(f => f.id ?? f.kind ?? f.rule) : [])
  const ids = rawIds.filter(id => typeof id === 'string' && id !== '')
  const counts = { ...(src.counts ?? {}) }
  for (const id of ids) counts[id] = (counts[id] ?? 0) + 1
  const severities = { ...(src.severities ?? {}) }
  if (Array.isArray(src.findings)) {
    for (const f of src.findings) {
      const key = f?.id ?? f?.kind ?? f?.rule
      if (typeof key !== 'string') continue
      const rank = SEVERITY_RANK[f?.severity] ?? 0
      if (!(key in severities) || rank > (SEVERITY_RANK[severities[key]] ?? 0)) severities[key] = f.severity
    }
  }
  return { ids, counts, severities, verdict: src.verdict ?? null, stats: src.stats ?? {}, score: src.score ?? null }
}

/**
 * Compare one probe observation against one sample's expectation.
 * @param {object|Array|Record<string, object>} probeResults - observation, or a map keyed by sample id / probe name.
 * @param {object} sample - a loaded corpus row.
 * @returns {{ ok: boolean, status: 'pass'|'fail'|'missing', why: string, observed: object|null }}
 */
export function assertSample(probeResults, sample) {
  const parsed = parseSample({ ...sample, file: undefined }, sample?.file)
  if (!parsed.ok) {
    return { ok: false, status: 'fail', why: `样本结构非法：${parsed.detail ?? parsed.reason}`, observed: null }
  }
  const row = parsed.sample
  const observation = pickObservation(probeResults, row)
  if (observation === null) {
    return { ok: false, status: 'missing', why: `本轮没有 ${row.probe} 探针结果，无法回放`, observed: null }
  }
  const obs = normalize(observation)
  const exp = row.expected
  const hits = new Set(obs.ids)
  const failures = []
  if (exp.finds === true && !hits.has(row.rule)) failures.push(`漏报：expected ${row.rule} 命中，实际未命中`)
  if (exp.finds === false && hits.has(row.rule)) failures.push(`误报：${row.rule} 仍命中`)
  for (const id of exp.includeIds ?? []) {
    if (!hits.has(id)) failures.push(`缺少 ${id}`)
  }
  for (const id of exp.mustNotInclude ?? []) {
    if (hits.has(id)) failures.push(`不该出现 ${id}`)
  }
  if (exp.atMost !== undefined) {
    const actualHits = Object.hasOwn(obs.counts, row.rule) ? obs.counts[row.rule] : 0
    if (actualHits > exp.atMost) failures.push(`命中 ${actualHits} 次 > atMost ${exp.atMost}`)
  }
  if (exp.verdict !== undefined) {
    const allowed = Array.isArray(exp.verdict) ? exp.verdict : [exp.verdict]
    if (obs.verdict === null || obs.verdict === undefined) failures.push('探针结果缺少 verdict，无法核对判定档位')
    else if (!allowed.includes(obs.verdict)) failures.push(`判定 ${obs.verdict} 不在允许的 ${allowed.join('/')} 内`)
  }
  if (exp.severity !== undefined && hits.has(row.rule)) {
    const actual = obs.severities[row.rule]
    const limit = SEVERITY_RANK[exp.severity]
    if (actual !== undefined && limit !== undefined && (SEVERITY_RANK[actual] ?? 0) > limit) {
      failures.push(`${row.rule} 严重级别 ${actual} 高于允许的 ${exp.severity}`)
    }
  }
  if (exp.minSeverity !== undefined && hits.has(row.rule)) {
    const actual = obs.severities[row.rule]
    const floor = SEVERITY_RANK[exp.minSeverity]
    if (actual === undefined) failures.push(`${row.rule} 缺少严重级别，无法确认达到 ${exp.minSeverity}`)
    else if (floor !== undefined && (SEVERITY_RANK[actual] ?? 0) < floor) {
      failures.push(`${row.rule} 严重级别 ${actual} 低于要求的 ${exp.minSeverity}`)
    }
  }
  const observed = {
    probe: row.probe,
    verdict: obs.verdict,
    ...(obs.score !== null ? { score: obs.score } : {}),
    ids: obs.ids.slice(0, 24),
    ...(Object.hasOwn(obs.counts, row.rule) ? { ruleHits: obs.counts[row.rule] } : {}),
  }
  return {
    ok: failures.length === 0,
    status: failures.length === 0 ? 'pass' : 'fail',
    why: failures.length === 0 ? '与期望一致' : failures.join('；'),
    observed,
  }
}

/* ------------------------------------------------------------------ replay */

/**
 * Replay a whole corpus batch.
 * @param {object|Array} results - observations keyed by sample id, an array of `{id, ...}`, or `{observations}`.
 * @param {{ samples?: object[], dir?: string, probes?: string[], kinds?: string[] }} [options] - `samples` wins over `dir`.
 * @returns {{ total: number, passed: number, failed: number, knownIssues: number, uncovered: number, regressions: Array<object>, known: Array<object>, uncoveredRows: Array<object>, coverage: object, verdict: string, note: string }}
 */
export function runCorpus(results, options = {}) {
  let samples = Array.isArray(options.samples) ? options.samples : null
  const load = samples === null ? loadCorpus(options.dir ?? 'corpus', options) : null
  if (samples === null) samples = load.samples
  const rows = []
  const regressions = []
  const known = []
  const uncoveredRows = []
  const byProbe = {}
  const byKind = {}
  let passed = 0
  let failed = 0
  let knownIssues = 0
  for (const sample of samples) {
    const verdict = assertSample(results, sample)
    const row = {
      id: sample.id,
      probe: sample.probe,
      kind: sample.kind,
      rule: sample.rule,
      ...(sample.family ? { family: sample.family } : {}),
      status: verdict.status,
      why: verdict.why,
      ...(verdict.observed ? { observed: verdict.observed } : {}),
    }
    rows.push(row)
    byProbe[sample.probe] = byProbe[sample.probe] ?? { total: 0, passed: 0, failed: 0, known: 0, uncovered: 0 }
    byKind[sample.kind] = byKind[sample.kind] ?? { total: 0, passed: 0, failed: 0, known: 0, uncovered: 0 }
    for (const bucket of [byProbe[sample.probe], byKind[sample.kind]]) bucket.total += 1
    const short = String(sample.input ?? '').replace(/\s+/g, ' ').slice(0, 80)
    if (verdict.status === 'missing') {
      uncoveredRows.push({ id: sample.id, probe: sample.probe, reason: verdict.why, input: short })
      byProbe[sample.probe].uncovered += 1
      byKind[sample.kind].uncovered += 1
      continue
    }
    if (verdict.ok) {
      passed += 1
      byProbe[sample.probe].passed += 1
      byKind[sample.kind].passed += 1
      continue
    }
    if (typeof sample.knownIssue === 'string' && sample.knownIssue !== '') {
      knownIssues += 1
      known.push({ id: sample.id, probe: sample.probe, rule: sample.rule, knownIssue: sample.knownIssue, why: verdict.why, input: short })
      byProbe[sample.probe].known += 1
      byKind[sample.kind].known += 1
      continue
    }
    failed += 1
    regressions.push({ id: sample.id, probe: sample.probe, rule: sample.rule, kind: sample.kind, why: verdict.why, input: short })
    byProbe[sample.probe].failed += 1
    byKind[sample.kind].failed += 1
  }
  const familySpread = {}
  for (const sample of samples) {
    const key = typeof sample.family === 'string' && sample.family !== '' ? sample.family : '(unfamilyed)'
    familySpread[key] = (familySpread[key] ?? 0) + 1
  }
  const total = samples.length
  const verdict = failed > 0 ? 'fail' : uncoveredRows.length > 0 ? 'incomplete' : 'pass'
  return {
    total,
    passed,
    failed,
    knownIssues,
    uncovered: uncoveredRows.length,
    regressions,
    known,
    uncoveredRows,
    rows,
    coverage: { byProbe, byKind, familySpread },
    ...(load ? { skipped: load.skipped, loadOk: load.ok } : {}),
    verdict,
    note: failed > 0
      ? `${failed} 条样本与期望不符：${failed ? regressions.map(r => r.id).join('、') : ''}。这些是历史误报/漏报的回归，需修规则而不是改样本。`
      : uncoveredRows.length > 0
        ? `已回放样本全部符合期望，但 ${uncoveredRows.length} 条本轮无探针结果（计入 uncovered，不算通过）。`
        : `全部 ${total} 条样本回放一致：误报未复现，漏报仍被抓到。`,
  }
}

/**
 * Distribution helper for the coverage assertions in `test/corpus.mjs`.
 * @param {object[]} samples
 * @returns {{ total: number, byFamily: object, byProbe: object, byKind: object, thinFamilies: string[], probesWithoutFalsePositive: string[], probesWithoutFalseNegative: string[] }}
 */
export function corpusCoverage(samples) {
  const list = Array.isArray(samples) ? samples : []
  const bump = (map, key) => { map[key] = (map[key] ?? 0) + 1 }
  const byFamily = {}
  const byProbe = {}
  const byKind = {}
  const fpProbes = new Set()
  const fnProbes = new Set()
  for (const sample of list) {
    bump(byFamily, sample.family ?? '(unfamilyed)')
    bump(byProbe, sample.probe)
    bump(byKind, sample.kind)
    if (sample.kind === 'false-positive') fpProbes.add(sample.probe)
    else fnProbes.add(sample.probe)
  }
  return {
    total: list.length,
    byFamily,
    byProbe,
    byKind,
    thinFamilies: Object.entries(byFamily).filter(([, n]) => n < 2).map(([k]) => k).sort(),
    probesWithoutFalsePositive: CORPUS_PROBES.filter(p => !fpProbes.has(p)),
    probesWithoutFalseNegative: CORPUS_PROBES.filter(p => !fnProbes.has(p)),
  }
}
