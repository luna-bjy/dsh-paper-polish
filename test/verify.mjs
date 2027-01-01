/**
 * Tests for `lib/verify.js`, `lib/verify-view.js` and the `polish_verify` tool.
 *
 * Covers:
 *  - module selection (`normaliseChecks`) and unknown module ids;
 *  - fidelity vs quality verdicts: benign de-clichéing must pass, fact/formula/
 *    lock/banned-word drift must fail, and quality-only regressions must warn by
 *    default yet fail under `strict: true`;
 *  - introduced vs preexisting attribution of issues;
 *  - single-version mode, determinism, limits;
 *  - offline self-contained HTML rendering (zero external resources) and XSS
 *    escaping of hostile manuscript text, plus Markdown tables;
 *  - mounted tool: write idempotence, auto-matching `*.polished.*` originals,
 *    out-of-workspace refusal, schema validation on every branch, and `.polishrc`
 *    / guard-rules ingestion.
 */
import { mkdtemp, readdir, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../index.js'
import { verifyRevision, normaliseChecks, DEFAULT_VERIFY_CHECKS, runDetectors } from '../lib/verify.js'
import { renderVerifyHtml, renderVerifyMarkdown } from '../lib/verify-view.js'
import { mergeRc } from '../lib/rc.js'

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

/* ------------------------------------------- 1. module selection */

{
  const all = normaliseChecks(undefined)
  ok('normaliseChecks: undefined selects all 9 modules', all.checks.length === 9 && all.unknown.length === 0 && all.checks.includes('humanize') && all.checks.includes('english') && all.checks.includes('discourse'))
  const subset = normaliseChecks(['scan', 'SCAN', 'bogus'])
  ok('normaliseChecks: deduplicates and drops unknown ids into unknown[]', subset.checks.length === 1 && subset.checks[0] === 'scan' && subset.unknown.join(',') === 'bogus')
  const onlyBad = normaliseChecks(['bogus'])
  ok('normaliseChecks: only-unknown list falls back to all modules', onlyBad.checks.length === DEFAULT_VERIFY_CHECKS.length)

  const det = runDetectors('We test on 5 datasets. Accuracy is 91.2%.', { format: 'txt', checks: ['scan'] })
  ok('runDetectors: only requested modules run', Object.keys(det.modules).join(',') === 'scan' && Object.values(det.modules).every(m => m.score >= 0 && m.score <= 100))
}

/* -------------------------- 1b. mergeRc ingests the guard-rules forbiddenKeywords shape */

{
  const merged = mergeRc({ rules: { forbiddenKeywords: ['无缝'], protectedPhrases: ['YOLOv8'], minRetention: 0.6 } })
  ok('mergeRc: guard-rules forbiddenKeywords shape reaches merged.forbidden and effective words', merged.forbidden.includes('无缝') && (merged.effective.words?.forbidden?.extend ?? []).includes('无缝'))
  const both = mergeRc({ rc: { config: { words: { forbidden: { extend: ['赋能'] } } } }, rules: { forbiddenKeywords: ['无缝'] } })
  ok('mergeRc: .polishrc words.forbidden and guard-rules forbiddenKeywords merge additively', both.forbidden.includes('赋能') && both.forbidden.includes('无缝') && both.warnings.some(w => w.key === 'words.forbidden'))
}

/* ------------------------------------------- 2. compare-mode verdicts */

const CLEAN_BEFORE = 'It is important to note that our model improves accuracy. In addition, we run the experiments on five datasets.'
const CLEAN_AFTER = 'Our model improves accuracy. We run the experiments on five datasets.'
{
  const clean = verifyRevision(CLEAN_BEFORE, CLEAN_AFTER, { format: 'txt' })
  ok('verify: deleting AI filler without touching facts is PASS', clean.verdict === 'pass' && clean.mode === 'compare', JSON.stringify(clean.warnings))
  ok('verify: benign de-clichéing improves the score', clean.scoreDelta > 0 && clean.scoreAfter > clean.scoreBefore, `${clean.scoreBefore} -> ${clean.scoreAfter}`)
  ok('verify: filler-deletion length shrink is informational (not a blocker/warning)', clean.advisories.some(a => a.kind === 'length_shrank' && a.informational === 1) && !clean.warnings.some(w => w.code === 'length_shrank'))
  ok('verify: verdict and summary are non-empty strings', typeof clean.summary === 'string' && clean.summary.length > 0)

  const lostNumbers = verifyRevision('Accuracy was 95.2% on 500 samples.', 'Accuracy was 91.1% on 300 samples.', { format: 'txt' })
  ok('verify: changing numbers fails fidelity', lostNumbers.verdict === 'fail' && lostNumbers.blockers.some(b => b.code === 'number_lost' || b.code === 'number_added'))
  const codes = lostNumbers.blockers.map(b => b.code)
  ok('verify: blocker codes are de-duplicated', new Set(codes).size === codes.length, codes.join(','))

  const mathBefore = 'We minimize $L = \\sum_i x_i^2$ on 5 datasets.'
  const mathAfter = 'We minimize $L = \\sum_i x_i^3$ on 5 datasets.'
  const mathRep = verifyRevision(mathBefore, mathAfter, { format: 'tex' })
  ok('verify: formula change fails (formula_drift) and records the lost span', mathRep.verdict === 'fail' && mathRep.formulas.lost.length >= 1 && mathRep.formulas.lost.some(s => s.includes('x_i^2')))

  const lockBefore = 'Our method YOLOv8 uses 5 layers and achieves high precision.'
  const lockAfter = 'The network uses 5 layers and achieves high precision.'
  const lockRep = verifyRevision(lockBefore, lockAfter, { format: 'txt', rules: { protectedPhrases: ['YOLOv8'] } })
  ok('verify: locked phrase loss is a blocker', lockRep.verdict === 'fail' && lockRep.blockers.some(b => b.code === 'locked_phrase_lost'))

  const banBefore = 'The system processes data with high efficiency and low latency.'
  const banAfter = 'The system processes data with high efficiency, low latency and strong 赋能.'
  const banRep = verifyRevision(banBefore, banAfter, { format: 'txt', rules: { forbidden: ['赋能'] } })
  ok('verify: forbidden words fail the guard', banRep.verdict === 'fail' && banRep.blockers.some(b => b.code === 'forbidden_used'))
}

/* ----------------------- strict vs non-strict on quality-only regressions */

const Q_BEFORE = 'We measured an accuracy of 95.2% on three datasets with 500 samples. The model performs well on noisy data.'
const Q_AFTER = `${Q_BEFORE} In the realm of modern AI, it is a testament to careful engineering and plays a pivotal role. Moreover, we leverage a seamless and robust paradigm.`
{
  const soft = verifyRevision(Q_BEFORE, Q_AFTER, { format: 'txt' })
  const hard = verifyRevision(Q_BEFORE, Q_AFTER, { format: 'txt', strict: true })
  ok('verify: quality-only AI-flavour regression warns by default (no hard fidelity block)', soft.verdict === 'warn' && soft.blockers.length === 0 && soft.warnings.some(w => w.code === 'new_high_issues' || w.code === 'quality_regressed'), JSON.stringify(soft.warnings.map(w => w.code)))
  ok('verify: strict=true escalates the same quality regression to FAIL', hard.verdict === 'fail' && hard.strict === true)
  ok('verify: quality regression marks regressedModules and introduced issues', soft.regressedModules.length > 0 && soft.introduced.total > 0 && soft.issues.some(i => i.origin === 'introduced'))

  // Preexisting attribution: keep an existing hedge sentence in both sides.
  const preBefore = 'This improvement is significant. We measured accuracy of 90.5% on 4 datasets with 100 samples.'
  const preAfter = 'This improvement is significant. We measured accuracy of 90.5% on 4 datasets with 100 samples. It is clear that the model works well.'
  const preRep = verifyRevision(preBefore, preAfter, { format: 'txt' })
  ok('verify: identical offending text in both versions is marked preexisting, not introduced', preRep.issues.some(i => i.origin === 'preexisting') && preRep.issues.every(i => i.origin === 'preexisting' || i.origin === 'introduced'), JSON.stringify(preRep.issues.map(i => [i.id, i.origin])))

  const noDrop = verifyRevision(Q_BEFORE, Q_AFTER, { format: 'txt', maxScoreDrop: 999 })
  ok('verify: raising maxScoreDrop suppresses the quality_regressed warning', !noDrop.warnings.some(w => w.code === 'quality_regressed'))

  const limited = verifyRevision(Q_BEFORE, Q_AFTER, { format: 'txt', limit: 2 })
  ok('verify: limit slices JSON issues while issuesTotal keeps the full count', limited.issues.length === 2 && limited.issuesTotal > 2 && limited.issuesOmitted === limited.issuesTotal - 2)

  const subset = verifyRevision(Q_BEFORE, Q_AFTER, { format: 'txt', checks: ['grammar'], limit: 10 })
  ok('verify: checks subset restricts module table and records unknown ids', subset.modules.length === 1 && subset.modules[0].id === 'grammar')
  const withUnknown = verifyRevision(Q_BEFORE, Q_AFTER, { format: 'txt', checks: ['scan', 'nope'] })
  ok('verify: unknown check names are reported in notes, never executed', withUnknown.checks.join(',') === 'scan' && withUnknown.notes.some(n => n.includes('nope')))

  ok('verify: formulas unchanged are counted when maths is preserved', verifyRevision('Let $a=b$ hold on 3 sets.', 'Let $a=b$ hold on 3 sets.', { format: 'tex' }).formulas.unchanged === 1)

  const twice = verifyRevision(CLEAN_BEFORE, CLEAN_AFTER, { format: 'txt' })
  ok('verify: deterministic (two runs serialize identically)', JSON.stringify(twice) === JSON.stringify(verifyRevision(CLEAN_BEFORE, CLEAN_AFTER, { format: 'txt' })))
  ok('verify: full-issue list rides on a non-enumerable field', Object.keys(twice).includes('allIssues') === false && Array.isArray(twice.allIssues) && !JSON.stringify(twice).includes('allIssues'))
}

/* ------------------------------------------- 3. single-version mode */

{
  const single = verifyRevision('', Q_AFTER, { format: 'txt' })
  ok('verify single: mode=single, scoreBefore=-1, scoreDelta=0', single.mode === 'single' && single.scoreBefore === -1 && single.scoreDelta === 0)
  ok('verify single: issues carry origin single', single.issues.every(i => i.origin === 'single'))
  const singleBan = verifyRevision('', '这个系统离不开赋能二字。', { format: 'txt', rules: { forbidden: ['赋能'] } })
  ok('verify single: banned words are still blocked without a source text', singleBan.verdict === 'fail' && singleBan.blockers.some(b => b.code === 'forbidden_used'))
  const empty = verifyRevision('', '', {})
  ok('verify empty: empty before/after produces a safe report', empty.mode === 'single' && Number.isFinite(empty.scoreAfter) && Array.isArray(empty.issues))
}

/* ------------------------------------------- 4. HTML / Markdown rendering */

{
  const report = verifyRevision(Q_BEFORE, Q_AFTER, { format: 'txt' })
  const html = renderVerifyHtml(report, { before: Q_BEFORE, after: Q_AFTER })
  ok('html: standalone doctype document', html.startsWith('<!doctype html>') && html.trim().endsWith('</html>'))
  ok('html: contains inline SVG radar chart and module labels', html.includes('<svg') && html.includes('雷达图') && html.includes('GPT 句式'))
  ok('html: contains inline word-level diff markup', html.includes('<del') || html.includes('<ins'))
  ok('html: issues carry filter attributes and data-origin', html.includes('data-origin="introduced"'))
  ok('html: zero external scripts, stylesheets or remote URLs', !/<script[^>]+\bsrc\s*=/i.test(html) && !/<link[^>]+\bhref\s*=/i.test(html) && !/@import\s/.test(html) && !/url\(\s*['"]?https?:/i.test(html))
  const htmlAgain = renderVerifyHtml(report, { before: Q_BEFORE, after: Q_AFTER })
  ok('html: renderer is deterministic (identical bytes on repeat)', html === htmlAgain)

  const hostileBefore = 'We report 50% accuracy. <img src=x onerror="window.pwned=1"> and "quotes".'
  const hostileAfter = 'We report 50% accuracy. </script><script>window.pwned=2</script> | pipe. <img src=x onerror=alert(1)>'
  const hostileReport = verifyRevision(hostileBefore, hostileAfter, { format: 'txt' })
  const hostileHtml = renderVerifyHtml(hostileReport, { before: hostileBefore, after: hostileAfter })
  ok('html security: script-closing payload never produces a real closing script tag', !hostileHtml.includes('</script><script>window.pwned') && !hostileHtml.includes('<script>window.pwned'))
  ok('html security: img onerror payload is escaped, never a raw tag', !hostileHtml.includes('<img src=x') && hostileHtml.includes('&lt;img src=x'))
  const jsonBlock = hostileHtml.match(/<script type="application\/json" id="verify-md-data">([\s\S]*?)<\/script>/)?.[1] ?? ''
  ok('html security: embedded Markdown JSON escapes `<` and parses cleanly', jsonBlock.length > 0 && !jsonBlock.includes('<') && JSON.parse(jsonBlock).includes('润色二次验证报告'))

  const md = renderVerifyMarkdown(report)
  ok('markdown: contains heading, summary and module table', md.includes('# 润色二次验证报告') && md.includes('| 模块 | 原稿分 | 润色分 |'))
  const mdHostile = renderVerifyMarkdown(hostileReport)
  const mdLines = mdHostile.split('\n')
  const issueHead = mdLines.findIndex(l => l.startsWith('| 严重度 | 来源 |'))
  const issueTableRows = []
  for (let i = issueHead + 2; issueHead >= 0 && i < mdLines.length && mdLines[i].startsWith('| '); i += 1) issueTableRows.push(mdLines[i])
  const pipeCount = line => (line.match(/(?<!\\)\|/g) ?? []).length
  ok('markdown: pipe characters in text are escaped inside table cells', issueTableRows.length > 0 && issueTableRows.every(line => pipeCount(line) === 9) && mdHostile.includes('\\|'), JSON.stringify(issueTableRows.map(pipeCount)))

  ok('renderers: tolerate null / empty report objects without throwing', renderVerifyHtml(null).includes('<!doctype html>') && renderVerifyMarkdown(null).includes('二次验证'))
}

/* ------------------------------------------- 5. mounted tool (tmp workspace) */

{
  const root = await mkdtemp(join(tmpdir(), 'paper-polish-verify-'))
  try {
    const tools = []
    const ctx = {
      effect: fn => fn(),
      tools: { register: d => { tools.push(d); return () => {} } },
      systemPrompt: { section: () => () => {} },
      skills: { register: () => () => {} },
      llm: { listProviders: () => [], listModels: async () => [], prepareCall: async () => { throw new Error('offline') } },
      workingDirectory: { async ensure() { return root } },
      get: () => undefined,
    }
    apply(ctx, {})
    const tool = tools.find(t => t.name === 'polish_verify')
    ok('tool: polish_verify is mounted', tool !== undefined)
    const exec = { agent: { sessionId: 'verify-test' }, signal: new AbortController().signal }
    const checkTool = async (label, args) => {
      const out = await tool.execute(args, exec)
      const errs = validate(out, tool.output.schema)
      ok(`tool schema: ${label}`, errs.length === 0, errs.slice(0, 3).join('; '))
      const rendered = tool.output.render(args, out)
      ok(`tool render: ${label}`, Array.isArray(rendered) && rendered.length > 0 && rendered.every(x => typeof x.text === 'string'))
      ok(`tool JSON-safe: ${label}`, JSON.stringify(out).length > 0 && !JSON.stringify(out).includes('allIssues'))
      return out
    }

    const mods = await checkTool('action=modules', { action: 'modules' })
    ok('tool modules: returns all 9 available detectors', mods.ok === true && mods.modules.length === 9 && mods.checks.length === 9 && mods.checks.includes('english') && mods.checks.includes('discourse'))

    const good = await checkTool('clean compare write=true', { before: CLEAN_BEFORE, after: CLEAN_AFTER })
    ok('tool: clean comparison verdict PASS and HTML written', good.verdict === 'pass' && good.reportPath.endsWith('.html') && (await readFile(good.reportPath, 'utf8')).includes('润色二次验证报告'))
    ok('tool: default JSON omits full HTML payload but reports htmlChars', good.html === '' && good.htmlChars > 5000)

    const goodAgain = await checkTool('identical compare is idempotent on disk', { before: CLEAN_BEFORE, after: CLEAN_AFTER, markdown: true })
    ok('tool: same report content produces the same report file', goodAgain.reportPath === good.reportPath)
    ok('tool: markdown=true writes a sibling .md file', goodAgain.markdownPath.endsWith('.md') && (await readFile(goodAgain.markdownPath, 'utf8')).includes('# 润色二次验证报告'))
    const writtenFiles = await readdir(`${root}/.dsh-paper-polish/verify`)
    ok('tool: repeated runs do not pile up duplicate HTML files', writtenFiles.filter(f => f.endsWith('.html')).length === 1, writtenFiles.join(','))

    const withHtml = await checkTool('includeHtml=true', { before: CLEAN_BEFORE, after: CLEAN_AFTER, includeHtml: true, write: false })
    ok('tool: includeHtml=true returns full HTML string without writing', withHtml.html.length === withHtml.htmlChars && withHtml.htmlChars > 0 && withHtml.reportPath === '')

    // Auto-match `*.polished.*` to its original file.
    await writeFile(join(root, 'paper.tex'), 'We report accuracy of 91.2\\% on 3 datasets with 100 samples.\n', 'utf8')
    await writeFile(join(root, 'paper.polished.tex'), 'We report accuracy of 91.2\\% on 3 datasets with 100 samples.\n', 'utf8')
    const auto = await checkTool('file autoOriginal on paper.polished.tex', { file: 'paper.polished.tex' })
    ok('tool: *.polished.* file auto-matches original file into compare mode', auto.mode === 'compare' && auto.beforeSource.includes('paper.tex') && !auto.beforeSource.includes('polished'))

    const forcedSingle = await checkTool('file with autoOriginal=false', { file: 'paper.polished.tex', autoOriginal: false, write: false })
    ok('tool: autoOriginal=false keeps file input in single mode', forcedSingle.mode === 'single')

    const missingBefore = await checkTool('nonexistent beforeFile', { after: 'Some revised text.', beforeFile: 'missing-original.tex', write: false })
    ok('tool: missing beforeFile returns an error instead of silently running single mode', missingBefore.ok === false && missingBefore.error.length > 0)

    const missingAfter = await checkTool('before only, no after/text/file', { before: 'Some original text.' })
    ok('tool: missing revised text returns a clear error', missingAfter.ok === false && missingAfter.error.includes('润色稿'))

    const escape = await checkTool('outDir outside workspace is refused', { before: CLEAN_BEFORE, after: CLEAN_AFTER, outDir: '../verify-escape' })
    ok('tool: outDir escaping workspace is refused and writes nothing', escape.reportPath === '' && escape.note.includes('拒绝'))

    // `.polishrc.json` words.forbidden reaches the guard via projectConfig.
    const rcDir = await mkdtemp(join(tmpdir(), 'paper-polish-verify-rc-'))
    try {
      await writeFile(join(rcDir, '.polishrc.json'), JSON.stringify({ words: { forbidden: ['赋能'] } }), 'utf8')
      const rcTools = []
      const rcCtx = { ...ctx, workingDirectory: { async ensure() { return rcDir } }, tools: { register: d => { rcTools.push(d); return () => {} } } }
      apply(rcCtx, {})
      const rcVerify = rcTools.find(t => t.name === 'polish_verify')
      const rcOut = await rcVerify.execute({ after: '我们的模型用了赋能技术提升效果，表现很好。', write: false }, exec)
      ok('tool .polishrc: words.forbidden from project config is enforced', rcOut.verdict === 'fail' && rcOut.blockers.some(b => b.code === 'forbidden_used'), JSON.stringify(rcOut.blockers))
      ok('tool .polishrc: config receipt path is reported', typeof rcOut.configPath === 'string' && rcOut.configPath.includes('.polishrc'))

      // guard-rules.json (`forbiddenKeywords` + `protectedPhrases`) merges too.
      await mkdir(join(rcDir, '.dsh-paper-polish'), { recursive: true })
      await writeFile(join(rcDir, '.dsh-paper-polish', 'guard-rules.json'), JSON.stringify({ version: 1, protectedPhrases: ['RMSE'], forbiddenKeywords: ['无缝'], minRetention: 0.55 }), 'utf8')
      const grOut = await rcVerify.execute({ before: 'The RMSE metric is used for evaluation.', after: 'The RMSE metric is 无缝 and used for evaluation.', write: false }, exec)
      ok('tool guard-rules: forbiddenKeywords from guard-rules.json are enforced', grOut.blockers.some(b => b.code === 'forbidden_used'), JSON.stringify(grOut.blockers))
    } finally {
      await rm(rcDir, { recursive: true, force: true })
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

if (failed > 0) {
  console.log(`${passed} passed, ${failed} failed`)
  process.exitCode = 1
} else {
  console.log(`${passed} passed`)
}
