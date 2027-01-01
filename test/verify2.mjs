/**
 * Tests for the v1.53 verify expansion:
 *  - `english` (英文学术写作教练) and `discourse` (跨段模板) quality modules;
 *  - `.polishrc` `verify.{checks,strict,maxScoreDrop}` policy normalisation,
 *    merging and tool-level defaults with per-call overrides;
 *  - `polish_pipeline` auto-running second-opinion verification on the written
 *    polished copy and attaching a verify HTML report artifact.
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../index.js'
import { verifyRevision, runDetectors, DEFAULT_VERIFY_CHECKS, VERIFY_MODULES } from '../lib/verify.js'
import { normalizeRc, mergeRc } from '../lib/rc.js'

let passed = 0
let failed = 0
const ok = (name, cond, extra) => {
  if (cond) { passed += 1; return }
  failed += 1
  console.log(`FAIL ${name}${extra ? ` :: ${extra}` : ''}`)
}

/** Minimal JSON Schema validator matching the DSH subset used by tool outputs. */
function validate(value, schema, path = 'value') {
  const errs = []
  if (!schema || typeof schema !== 'object') return errs
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    errs.push(`${path}=${JSON.stringify(value)} not in ${JSON.stringify(schema.enum)}`)
    return errs
  }
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type]
    const matches = types.some((t) => {
      if (t === 'array') return Array.isArray(value)
      if (t === 'object') return value !== null && typeof value === 'object' && !Array.isArray(value)
      if (t === 'integer') return typeof value === 'number' && Number.isInteger(value)
      if (t === 'number') return typeof value === 'number' && Number.isFinite(value)
      return typeof value === t
    })
    if (!matches) {
      errs.push(`${path} expected ${types.join('|')}, got ${value === null ? 'null' : typeof value}`)
      return errs
    }
  }
  if (value === null || typeof value !== 'object') return errs
  if (Array.isArray(value)) {
    if (schema.items !== undefined) value.forEach((item, i) => errs.push(...validate(item, schema.items, `${path}[${i}]`)))
    return errs
  }
  const props = schema.properties ?? {}
  for (const req of schema.required ?? []) if (!(req in value)) errs.push(`${path}.${req} missing`)
  for (const [key, v] of Object.entries(value)) {
    if (key in props) errs.push(...validate(v, props[key], `${path}.${key}`))
    else if (schema.additionalProperties === false) errs.push(`${path}.${key} not allowed`)
  }
  return errs
}

const joinBlocks = (blocks) => blocks.join('\n\n')
const TEMPLATE = joinBlocks([
  'However, the sensor array was calibrated against a reference unit, which underscores the reliability of the setup.',
  'However, the reaction was repeated in three flasks under the same conditions, which underscores the reliability of the setup.',
  'However, the residuals were examined across the full frequency band, which underscores the reliability of the setup.',
  'However, the training split was shuffled before each epoch, which underscores the reliability of the setup.',
  'However, the field campaign ran for eleven consecutive days, which underscores the reliability of the setup.',
  'However, the numerical grid was refined until the error stabilised, which underscores the reliability of the setup.',
  'However, the questionnaire was returned by 214 respondents, which underscores the reliability of the setup.',
  'However, the control group received the identical protocol, which underscores the reliability of the setup.',
])
const CLEAN_BEFORE = 'It is important to note that our model improves accuracy. In addition, we run the experiments on five datasets.'
const CLEAN_AFTER = 'Our model improves accuracy. We run the experiments on five datasets.'

/* ------------------------------------- 1. new quality modules */

{
  const ids = DEFAULT_VERIFY_CHECKS
  ok('verify registry: 9 modules including english and discourse', VERIFY_MODULES.length === 9 && ids.length === 9 && ids.includes('english') && ids.includes('discourse') && ids.includes('humanize'))

  const english = runDetectors('We use LSTM for sequence modeling.', { format: 'txt', checks: ['english'] })
  ok('english module: runs and surfaces acronym_unexpanded as low', english.modules.english?.score >= 0 && english.modules.english.score <= 100 && english.issues.some(row => row.module === 'english' && row.id === 'acronym_unexpanded' && row.severity === 'low'), JSON.stringify(english.issues.map(row => row.id)))
  ok('english module: metrics carry the detected section and advisory count', typeof english.modules.english.metrics.section === 'string' && english.modules.english.metrics.advisories >= 1)

  const allowed = runDetectors('We use LSTM for sequence modeling.', { format: 'txt', checks: ['english'], acronyms: { allow: ['LSTM'], keepDefaultAllow: false } })
  ok('english module: acronym allow-list suppresses the unexpanded finding', !allowed.issues.some(row => row.id === 'acronym_unexpanded'))

  const det = runDetectors(TEMPLATE, { format: 'txt', checks: ['discourse'] })
  ok('discourse module: runs and normalises risk to 100 - risk', det.modules.discourse?.metrics.risk >= 40 && det.modules.discourse.score <= 60 && det.modules.discourse.score === 100 - det.modules.discourse.metrics.risk, JSON.stringify(det.modules.discourse))
  ok('discourse module: issues are mapped with prefixed ids and severity', det.issues.some(row => row.module === 'discourse' && row.id === 'discourse_closer_monotony') && det.issues.every(row => row.id.startsWith('discourse_')))
  ok('discourse module: counts/patterns/distinct metrics are consistent', det.modules.discourse.metrics.patterns === det.issues.length && det.modules.discourse.metrics.distinct >= 2 && det.modules.discourse.metrics.paragraphs === 8)

  const subset = verifyRevision(CLEAN_BEFORE, CLEAN_AFTER, { format: 'txt', checks: ['english', 'discourse'] })
  ok('verifyRevision: checks subset can select only the new modules', subset.modules.map(row => row.id).join(',') === 'english,discourse', subset.modules.map(row => row.id).join(','))
  ok('verifyRevision: new modules carry before/after scores and deltas', subset.modules.every(row => Number.isFinite(row.scoreBefore) && Number.isFinite(row.scoreAfter) && Number.isFinite(row.delta)))
  const acronymRep = verifyRevision('We use LSTM for modeling.', 'We use LSTM for modeling.', { format: 'txt', checks: ['english'], acronyms: { allow: ['LSTM'], keepDefaultAllow: false } })
  ok('verifyRevision: acronyms option flows through to the english detector', !acronymRep.issues.some(row => row.id === 'acronym_unexpanded'))
  const discRep = verifyRevision(TEMPLATE, TEMPLATE, { format: 'txt', checks: ['discourse'] })
  ok('verifyRevision: discourse issues are attributed identically as preexisting in compare mode', discRep.issues.length > 0 && discRep.issues.every(row => row.origin === 'preexisting'))
  const discDrop = verifyRevision(CLEAN_AFTER, TEMPLATE, { format: 'txt', checks: ['discourse'] })
  ok('verifyRevision: discourse regression is flagged as introduced and module regressed', discDrop.regressedModules.includes('discourse') && discDrop.introduced.total > 0, JSON.stringify(discDrop.introduced))
}

/* ------------------------------------- 2. .polishrc verify policy */

{
  const norm = normalizeRc({ verify: { checks: ['SCAN', 'english', 'scan'], strict: true, maxScoreDrop: 15 } })
  ok('rc verify: checks normalise (lowercase/dedupe) and strict/maxScoreDrop are kept', norm.config.verify.checks.join(',') === 'scan,english' && norm.config.verify.strict === true && norm.config.verify.maxScoreDrop === 15 && norm.warnings.length === 0, JSON.stringify(norm))

  const bad = normalizeRc({ verify: { checks: 'scan', strict: 'yes', maxScoreDrop: -1, footer: true } })
  const warnKeys = bad.warnings.map(row => row.key)
  ok('rc verify: malformed values are ignored with per-key warnings', Object.keys(bad.config.verify).length === 0 && ['verify.checks', 'verify.strict', 'verify.maxScoreDrop', 'verify.footer'].every(key => warnKeys.includes(key)), JSON.stringify(bad.warnings))
  const nonObject = normalizeRc({ verify: [] })
  ok('rc verify: non-object verify section warns and is ignored', nonObject.warnings.some(row => row.key === 'verify') && Object.keys(nonObject.config.verify).length === 0)
  const emptyChecks = normalizeRc({ verify: { checks: ['  ', 3] } })
  ok('rc verify: checks with no usable ids warn and stay unset', emptyChecks.warnings.some(row => row.key === 'verify.checks') && emptyChecks.config.verify.checks === undefined)

  const merged = mergeRc({ rc: { config: norm.config, path: '.polishrc.json' } })
  ok('mergeRc: verify policy reaches effective and records its source', merged.effective.verify.strict === true && merged.effective.verify.checks.join(',') === 'scan,english' && merged.sources.verify === 'rc', JSON.stringify(merged.sources))
  const layered = mergeRc({ rc: { config: norm.config, path: '.polishrc.json' }, call: { verify: { strict: false, maxScoreDrop: 5 } } })
  ok('mergeRc: call-layer verify values override rc and are reported', layered.effective.verify.strict === false && layered.effective.verify.maxScoreDrop === 5 && layered.effective.verify.checks.join(',') === 'scan,english' && layered.overridden.some(row => row.key === 'strict'), JSON.stringify(layered.overridden))
}

/* ------------------------------------- 3. mounted tools + pipeline */

const wrap = text => JSON.stringify({ revised: text, changes: [], preserved: [], unresolved: [] })
const scratch = (name) => mkdtemp(join(tmpdir(), `paper-polish-${name}-`))

function mount(workspace, llm) {
  const tools = []
  const ctx = {
    effect: fn => fn(),
    tools: { register: d => { tools.push(d); return () => {} } },
    systemPrompt: { section: () => () => {} },
    skills: { register: () => () => {} },
    llm: llm ?? { listProviders: () => [], listModels: async () => [], prepareCall: async () => { throw new Error('offline') } },
    workingDirectory: { async ensure() { return workspace } },
    get: () => undefined,
  }
  apply(ctx, {})
  return { tools, find: name => tools.find(t => t.name === name) }
}

{
  const rcDir = await scratch('verify2-rc')
  try {
    await writeFile(join(rcDir, '.polishrc.json'), JSON.stringify({
      verify: { checks: ['english'], strict: true, maxScoreDrop: 15 },
      words: { acronyms: { allow: ['LSTM'] } },
    }), 'utf8')
    const { find } = mount(rcDir)
    const tool = find('polish_verify')
    ok('mounted: polish_verify present', tool !== undefined)
    const exec = { agent: { sessionId: 'verify2-rc' }, signal: new AbortController().signal }

    const out = await tool.execute({ before: 'We use LSTM for sequence modeling.', after: 'We use LSTM for sequence modeling.', write: false }, exec)
    ok('mounted rc verify: schema valid', validate(out, tool.output.schema).length === 0, validate(out, tool.output.schema).slice(0, 3).join('; '))
    ok('mounted rc verify: checks default from .polishrc', out.checks.join(',') === 'english' && out.modules.length === 1 && out.modules[0].id === 'english', JSON.stringify(out.checks))
    ok('mounted rc verify: strict and maxScoreDrop default from .polishrc and are reported', out.strict === true && out.maxScoreDrop === 15)
    ok('mounted rc verify: acronyms allow-list flows from .polishrc', !out.issues.some(row => row.id === 'acronym_unexpanded'), JSON.stringify(out.issues.map(row => row.id)))
    ok('mounted rc verify: config receipt points at .polishrc', String(out.configPath).includes('.polishrc'))

    const override = await tool.execute({ before: CLEAN_BEFORE, after: CLEAN_AFTER, checks: ['scan'], strict: false, maxScoreDrop: 5, write: false }, exec)
    ok('mounted rc verify: explicit args override rc checks/strict/maxScoreDrop', override.checks.join(',') === 'scan' && override.strict === false && override.maxScoreDrop === 5, JSON.stringify([override.checks, override.strict, override.maxScoreDrop]))
    ok('mounted rc verify: override output is schema valid', validate(override, tool.output.schema).length === 0, validate(override, tool.output.schema).slice(0, 3).join('; '))

    const mods = await tool.execute({ action: 'modules' }, exec)
    ok('mounted verify modules: schema valid and all 9 listed', validate(mods, tool.output.schema).length === 0 && mods.modules.length === 9 && mods.modules.some(m => m.id === 'english') && mods.modules.some(m => m.id === 'discourse'))
  } finally {
    await rm(rcDir, { recursive: true, force: true })
  }
}

{
  const workDir = await scratch('verify2-pipeline')
  try {
    const source = [
      '# 方法',
      '',
      '随着深度学习的不断发展，通过实验使准确率有了显著的提升（达到 91.4%）。',
      '',
      '我们同时报告 mAP 92.1% 与召回率 88.0%。',
      '',
      '$$L = \\sum y_i$$',
      '',
      '综上，本文方法准确率效果稳定。',
    ].join('\n')
    await writeFile(join(workDir, 'paper.md'), source, 'utf8')
    await writeFile(join(workDir, '.polishrc.json'), JSON.stringify({ verify: { checks: ['scan', 'english'], strict: false, maxScoreDrop: 20 } }), 'utf8')
    const llm = {
      listProviders: () => [{ id: 'alpha', name: 'A' }],
      listModels: async () => [{ provider: 'alpha', id: 'good', name: 'G' }],
      prepareCall: async (config) => ({
        config: { ...config },
        stream: async function * (options) {
          const prompt = options.messages[0].content[0].text
          const src = prompt.match(/SOURCE:\n([\s\S]*)$/)?.[1] ?? ''
          const reply = wrap(src
            .replace(/随着[\s\S]{0,18}不断发展，/g, '')
            .replace('有了显著的提升', '提升'))
          yield { type: 'block-start', index: 0, blockType: 'text' }
          yield { type: 'text-delta', index: 0, text: reply }
          yield { type: 'block-end', index: 0, block: { type: 'text', text: reply } }
          yield { type: 'usage', usage: { inputTokens: 50, outputTokens: 40 } }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      }),
    }
    const { find } = mount(workDir, llm)
    const pipeline = find('polish_pipeline')
    ok('mounted: polish_pipeline present', pipeline !== undefined)
    const exec = { agent: { sessionId: 'verify2-pipeline' }, signal: new AbortController().signal }
    const out = await pipeline.execute({ file: 'paper.md', write: true, normalize: true }, exec)
    ok('pipeline: written run succeeds and rewrites at least one unit', out.status === 'ok' && out.stats?.rewritten >= 1, JSON.stringify(out).slice(0, 300))
    ok('pipeline: schema valid with verify attached', validate(out, pipeline.output.schema).length === 0, validate(out, pipeline.output.schema).slice(0, 3).join('; '))
    ok('pipeline: verify summary attached', out.verify !== undefined && ['pass', 'warn', 'fail'].includes(out.verify.verdict) && Number.isFinite(out.verify.scoreBefore) && Number.isFinite(out.verify.scoreAfter) && Number.isFinite(out.verify.scoreDelta), JSON.stringify(out.verify))
    ok('pipeline: verify honours .polishrc verify.checks and policy', out.verify?.checks?.join(',') === 'scan,english' && out.verify?.strict === undefined && out.verify?.scoreDelta !== undefined, JSON.stringify(out.verify?.checks))
    const reportRel = out.verify?.reportRel ?? ''
    ok('pipeline: verify report artifact is listed', reportRel.startsWith('.dsh-paper-polish/verify/verify-') && reportRel.endsWith('.html') && Array.isArray(out.artifacts) && out.artifacts.includes(reportRel), JSON.stringify(out.artifacts))
    const html = reportRel ? await readFile(join(workDir, reportRel), 'utf8') : ''
    ok('pipeline: verify HTML report exists and names the module table', html.includes('润色二次验证报告') && html.includes('英文学术写作教练'))
    const rendered = pipeline.output.render({ file: 'paper.md', write: true }, out)
    ok('pipeline: render shows the second-opinion verification line', rendered[0].text.includes('二次验证（polish_verify）') && rendered[0].text.includes('报告 .dsh-paper-polish/verify/'))
    ok('pipeline: verify does not alter the three original artifact names', ['paper.polished.md', 'paper.polish-report.md', 'paper.polish-panel.md'].every(name => out.artifacts.includes(name)), JSON.stringify(out.artifacts))
  } finally {
    await rm(workDir, { recursive: true, force: true })
  }
}

if (failed > 0) {
  console.log(`${passed} passed, ${failed} failed`)
  process.exitCode = 1
} else {
  console.log(`${passed} passed`)
}
