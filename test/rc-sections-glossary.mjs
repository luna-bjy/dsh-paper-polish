/**
 * `.polishrc.json` sections / glossary / language wiring (v1.47):
 * - lib/template.js: `sections.require` (promote / demote / append literal slot)
 *   and `sections.tolerateEmpty`, plus the journal `acknowledgements` slot;
 * - lib/glossary.js: `withProjectEntries` overlay (stored table wins);
 * - tools: polish_template / polish_glossary / polish_rewrite / polish_pipeline /
 *   polish_caption / polish_report / polish_preflight / polish_audit.
 */
import { mkdtemp, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../index.js'
import { checkTemplate, TEMPLATES } from '../lib/template.js'
import { withProjectEntries, findConflicts, auditText } from '../lib/glossary.js'
import { normalizeRc } from '../lib/rc.js'

let passed = 0
let failed = 0
const ok = (name, cond, extra) => {
  if (cond) { passed += 1; return }
  failed += 1
  console.log(`FAIL ${name}${extra ? ` :: ${extra}` : ''}`)
}

/* ------------------------------------------------------------------ fixtures */

const JOURNAL_DOC = [
  '# Abstract',
  '',
  'We study the problem across three datasets and report the main findings in detail here.',
  '',
  '# Keywords',
  '',
  'accuracy; robustness; evaluation',
  '',
  '# Introduction',
  '',
  'Prior work studies the problem from several angles.',
  '',
  '# Methods',
  '',
  'We describe the proposed procedure in detail for every experiment.',
  '',
  '# Results',
  '',
  'Table 1 reports the main accuracy numbers for every method compared here.',
  '',
  '# Discussion',
  '',
  'The results agree with prior work on this benchmark.',
  '',
  '# Conclusion',
  '',
  'We summarize the findings and outline future work.',
  '',
  '# Acknowledgements',
  '',
  '# References',
  '',
  '[1] A. Author, A reference, 2024.',
  '',
].join('\n')

const JOURNAL_WITH_LIMITATIONS = JOURNAL_DOC.replace(
  '# Conclusion',
  '# Limitations\n\nOur study covers two datasets only.\n\n# Conclusion',
)

const empties = out => out.issues.filter(i => i.kind === 'empty_section').map(i => i.title)

/* ------------------------------------------------------------- library: template */

{
  const base = checkTemplate(JOURNAL_DOC, { template: 'journal', format: 'md' })
  ok('lib journal: baseline has no missing required sections', base.missing.length === 0, JSON.stringify(base.missing))
  ok('lib journal: acknowledgements is an optional slot', TEMPLATES.journal.sequence.some(e => e.key === 'acknowledgements' && e.required === false))
  ok('lib journal: empty Acknowledgements is reported by default', empties(base).includes('Acknowledgements'), JSON.stringify(empties(base)))

  const req = checkTemplate(JOURNAL_DOC, { template: 'journal', format: 'md', require: { limitations: true } })
  ok('lib require promotes an optional slot (limitations missing)', req.missing.some(m => m.key === 'limitations'), JSON.stringify(req.missing))
  ok('lib require: promoted slot is a high-severity section_missing', req.issues.some(i => i.kind === 'section_missing' && i.title === 'Limitations' && i.severity === 'high'), JSON.stringify(req.issues))

  const have = checkTemplate(JOURNAL_WITH_LIMITATIONS, { template: 'journal', format: 'md', require: { limitations: true } })
  ok('lib require: satisfied when the section is present', !have.missing.some(m => m.key === 'limitations'), JSON.stringify(have.missing))

  const tol = checkTemplate(JOURNAL_DOC, { template: 'journal', format: 'md', tolerateEmpty: { acknowledgements: true } })
  ok('lib tolerateEmpty suppresses empty_section for that slot', !empties(tol).includes('Acknowledgements'), JSON.stringify(empties(tol)))
  const tolArray = checkTemplate(JOURNAL_DOC, { template: 'journal', format: 'md', tolerateEmpty: ['Acknowledgements'] })
  ok('lib tolerateEmpty accepts an array and matches the title case-insensitively', !empties(tolArray).includes('Acknowledgements'), JSON.stringify(empties(tolArray)))
  const tolFalse = checkTemplate(JOURNAL_DOC, { template: 'journal', format: 'md', tolerateEmpty: { acknowledgements: false } })
  ok('lib tolerateEmpty false leaves the issue in place', empties(tolFalse).includes('Acknowledgements'), JSON.stringify(empties(tolFalse)))

  const demote = checkTemplate('# Abstract\n\nOnly an abstract here.\n', { template: 'cumcm', format: 'md', require: { appendix: false } })
  ok('lib require false demotes a built-in required slot', !demote.missing.some(m => m.key === 'appendix') && demote.missing.some(m => m.key === 'refs'), JSON.stringify(demote.missing))

  const custom = checkTemplate(JOURNAL_DOC, { template: 'journal', format: 'md', require: { 'Data Availability': true } })
  ok('lib require: an unknown name becomes a new required slot', custom.missing.some(m => m.key === 'Data Availability'), JSON.stringify(custom.missing))

  const withCustom = checkTemplate(
    JOURNAL_DOC.replace('# References', '# Data Availability\n\nData are available on request.\n\n# References'),
    { template: 'journal', format: 'md', require: { 'Data Availability': true } },
  )
  ok('lib require: custom slot matches its literal heading and is order-free',
    !withCustom.missing.some(m => m.key === 'Data Availability') && !withCustom.issues.some(i => i.kind === 'section_out_of_order'),
    JSON.stringify(withCustom.issues.map(i => [i.kind, i.detail])))

  const seq = [{ key: 'intro', title: 'Intro', patterns: ['^Intro$'], required: false }]
  const notRegex = checkTemplate('# AAB\n\nSome body text.\n', { format: 'md', sequence: seq, require: { 'A+B': true } })
  ok('lib require: a regex-looking name is matched literally (A+B does not match AAB)',
    notRegex.missing.some(m => m.key === 'A+B') && !notRegex.outline.some(r => r.templateKey === 'A+B'), JSON.stringify(notRegex.outline))
  const literalHit = checkTemplate('# A+B\n\nSome body text.\n', { format: 'md', sequence: seq, require: { 'A+B': true } })
  ok('lib require: the literal A+B heading satisfies the custom slot', !literalHit.missing.some(m => m.key === 'A+B'), JSON.stringify(literalHit.missing))

  const badFlag = checkTemplate(JOURNAL_DOC, { template: 'journal', format: 'md', require: { limitations: 'yes' } })
  ok('lib require: non-boolean flags are ignored', !badFlag.missing.some(m => m.key === 'limitations'), JSON.stringify(badFlag.missing))

  ok('lib template: overrides never mutate the shared template',
    TEMPLATES.journal.sequence.find(e => e.key === 'limitations').required === false
    && TEMPLATES.cumcm.sequence.find(e => e.key === 'appendix').required === true
    && TEMPLATES.journal.sequence.length === 11)
}

/* ------------------------------------------------------------- library: glossary */

{
  const base = { version: 2, entries: [{ id: 'accuracy', zh: '准确率', en: 'accuracy', form: 'accuracy', variants: ['accuracy', 'acc'] }] }
  const before = JSON.stringify(base)
  const overlay = withProjectEntries(base, [
    { zh: '召回率', en: 'recall', form: 'recall', variants: ['rec'] },
    { zh: '重复条目', en: 'recall', form: 'recall' },
    { zh: '要覆盖', en: 'accuracy', form: 'ACC' },
    { zh: '', en: '', form: '' },
  ])
  ok('lib glossary overlay appends new terms only', overlay.entries.length === 2, JSON.stringify(overlay.entries))
  ok('lib glossary overlay keeps the stored entry untouched', overlay.entries.find(e => e.id === 'accuracy').form === 'accuracy')
  ok('lib glossary overlay collects variants and includes the form', overlay.entries.find(e => e.en === 'recall').variants.join(',') === 'rec,recall')
  ok('lib glossary overlay does not mutate its input', JSON.stringify(base) === before)
  ok('lib glossary overlay returns an empty overlay-safe copy without project entries', withProjectEntries(base, []) !== base && withProjectEntries(base, []).entries.length === 1)

  const project = withProjectEntries({ version: 2, entries: [] }, [
    { zh: '准确率', en: 'accuracy', form: 'accuracy' },
    { zh: '召回率', en: 'recall', form: 'recall', variants: ['accuracy'] },
  ])
  ok('lib glossary overlay exposes project conflicts (variant collides with form)',
    findConflicts(project).some(c => c.kind === 'variant_collides_with_form'), JSON.stringify(findConflicts(project)))

  const audit = auditText('The acc value is high in every setting we tested here.', overlay)
  ok('lib glossary overlay feeds auditText', audit.violations.some(v => v.term === 'accuracy' && v.used === 'acc'), JSON.stringify(audit))
}

/* ------------------------------------------------------------ library: rc normalization */

{
  const loose = normalizeRc({ sections: 'nope' })
  ok('lib rc: non-object sections is ignored with a warning', loose.config.sections.require && Object.keys(loose.config.sections.require).length === 0 && loose.warnings.some(w => w.key === 'sections' && w.used === 'default'), JSON.stringify(loose.warnings))
  const badFlag = normalizeRc({ sections: { require: { limitations: 'yes' }, tolerateEmpty: { acknowledgements: true } } })
  ok('lib rc: non-boolean section flag is skipped with a warning', badFlag.config.sections.require.limitations === undefined && badFlag.warnings.some(w => w.key === 'sections.require.limitations'), JSON.stringify(badFlag.warnings))
  ok('lib rc: boolean section flags survive normalization', badFlag.config.sections.tolerateEmpty.acknowledgements === true)
  const badInner = normalizeRc({ sections: { require: 'limitations' } })
  ok('lib rc: non-object require is ignored with a warning', badInner.warnings.some(w => w.key === 'sections.require') && Object.keys(badInner.config.sections.require).length === 0, JSON.stringify(badInner.warnings))
}

/* ---------------------------------------------------------------- mounted tools */

const workspace = await mkdtemp(join(tmpdir(), 'paper-polish-rc-structure-'))
const tools = []
const ctx = {
  effect: (fn) => fn(),
  tools: { register: (definition) => { tools.push(definition); return () => {} } },
  systemPrompt: { section: () => () => {} },
  skills: { register: () => () => {} },
  llm: { listProviders: () => [], listModels: async () => [], prepareCall: async () => { throw new Error('stub') } },
  workingDirectory: { async ensure() { return workspace } },
  get: () => undefined,
}
apply(ctx, {})
const find = name => tools.find(tool => tool.name === name)
const exec = { agent: {} }
const rcPath = join(workspace, '.polishrc.json')

const RC_MAIN = {
  language: 'en',
  sections: { require: { limitations: true }, tolerateEmpty: { acknowledgements: true } },
  glossary: [
    { zh: '准确率', en: 'accuracy', form: 'accuracy', variants: ['acc'], note: '项目统一写法' },
    { zh: '召回率', en: 'recall', form: 'recall' },
  ],
}
await writeFile(rcPath, JSON.stringify(RC_MAIN))

/* template */
const tplOut = await find('polish_template').execute({ text: JOURNAL_DOC, format: 'md', template: 'journal' }, exec)
ok('tool template: rc promotes limitations to missing', tplOut.missing.some(m => m.key === 'limitations') && tplOut.issues.some(i => i.kind === 'section_missing' && i.title === 'Limitations'), JSON.stringify(tplOut.issues))
ok('tool template: rc tolerates the empty Acknowledgements slot', !tplOut.issues.some(i => i.kind === 'empty_section' && i.title === 'Acknowledgements'), JSON.stringify(tplOut.issues))
ok('tool template: receipt names the rc file', tplOut.configPath === rcPath)

const tplArg = await find('polish_template').execute({ text: JOURNAL_DOC, format: 'md', template: 'journal', requireSections: { limitations: false } }, exec)
ok('tool template: call-level requireSections demotes the rc-promoted slot', !tplArg.missing.some(m => m.key === 'limitations'), JSON.stringify(tplArg.missing))

const tplCustom = await find('polish_template').execute({ text: JOURNAL_DOC, format: 'md', template: 'journal', requireSections: { 'Data Availability': true } }, exec)
ok('tool template: call-level requireSections merges a new slot over rc', tplCustom.missing.some(m => m.key === 'Data Availability') && tplCustom.missing.some(m => m.key === 'limitations'), JSON.stringify(tplCustom.missing))

/* glossary */
const show0 = await find('polish_glossary').execute({ action: 'show' }, exec)
ok('tool glossary show: rc entries appear in the effective table', show0.entries.length === 2 && show0.entries.some(e => e.en === 'accuracy' && e.variants.includes('acc')), JSON.stringify(show0.entries))
ok('tool glossary show: receipt names the rc file', show0.configPath === rcPath)

const audioOut = await find('polish_glossary').execute({ action: 'audit', text: 'The acc value is high in every setting we tested here.' }, exec)
ok('tool glossary audit: a variant from the rc table is flagged', (audioOut.violations ?? []).some(v => v.term === 'accuracy' && v.used === 'acc'), JSON.stringify(audioOut.violations))

const conflictRc = {
  ...RC_MAIN,
  glossary: [
    { zh: '准确率', en: 'accuracy', form: 'accuracy' },
    { zh: '召回率', en: 'recall', form: 'recall', variants: ['accuracy'] },
  ],
}
await writeFile(rcPath, JSON.stringify(conflictRc))
const conflictsOut = await find('polish_glossary').execute({ action: 'conflicts' }, exec)
ok('tool glossary conflicts: project conflicts are reported', (conflictsOut.conflicts ?? []).some(c => c.kind === 'variant_collides_with_form'), JSON.stringify(conflictsOut.conflicts))

const pipelineBlocked = await find('polish_pipeline').execute({ text: 'We report the accuracy value on three datasets in this study.', format: 'txt', maxUnits: 1 }, exec)
ok('tool pipeline: rc glossary conflicts block the run before any token is spent', pipelineBlocked.status === 'blocked-conflict' && (pipelineBlocked.conflicts ?? []).length >= 1 && pipelineBlocked.glossary >= 2, JSON.stringify({ status: pipelineBlocked.status, conflicts: pipelineBlocked.conflicts?.length, glossary: pipelineBlocked.glossary, error: pipelineBlocked.error }))

await writeFile(rcPath, JSON.stringify(RC_MAIN))

const addOut = await find('polish_glossary').execute({ action: 'add', entries: [{ zh: '准确率', en: 'accuracy', form: 'acc' }] }, exec)
ok('tool glossary add: stored entry is written to the table', addOut.saved === true && addOut.entries.some(e => e.form === 'acc'), JSON.stringify(addOut.entries))

const show1 = await find('polish_glossary').execute({ action: 'show' }, exec)
ok('tool glossary show: stored entry wins over the rc entry for the same term', show1.entries.length === 2 && show1.entries.find(e => e.en === 'accuracy').form === 'acc', JSON.stringify(show1.entries))
ok('tool glossary show: rc recall is still overlaid', show1.entries.some(e => e.en === 'recall' && e.form === 'recall'), JSON.stringify(show1.entries))

const rmOut = await find('polish_glossary').execute({ action: 'remove', targets: ['recall'] }, exec)
ok('tool glossary remove: an rc-only term cannot be removed from the stored table', (rmOut.missing ?? []).includes('recall'), JSON.stringify({ removed: rmOut.removed, missing: rmOut.missing }))
const show2 = await find('polish_glossary').execute({ action: 'show' }, exec)
ok('tool glossary show: the rc term survives after the attempted removal', show2.entries.some(e => e.en === 'recall'), JSON.stringify(show2.entries))
const storedRaw = JSON.parse(await readFile(join(workspace, '.dsh-paper-polish', 'glossary.json'), 'utf8'))
ok('tool glossary: rc entries are never persisted into the stored glossary', storedRaw.entries.length === 1 && storedRaw.entries[0].form === 'acc', JSON.stringify(storedRaw.entries))

await writeFile(rcPath, JSON.stringify(RC_MAIN))
const show3 = await find('polish_glossary').execute({ action: 'show' }, exec)
ok('tool glossary show after resetting rc: stored accuracy=acc wins, rc recall back', show3.entries.length === 2 && show3.entries.find(e => e.en === 'accuracy').form === 'acc' && show3.entries.some(e => e.en === 'recall'), JSON.stringify(show3.entries))

/* rewrite + language default */
const rewriteOut = await find('polish_rewrite').execute({ text: 'We report the acc value on three datasets in this study.' }, exec)
ok('tool rewrite: the rc glossary is injected as terminology constraints', rewriteOut.glossary >= 1, JSON.stringify({ status: rewriteOut.status, glossary: rewriteOut.glossary }))
ok('tool rewrite: rc language=en becomes the default target when the call omits it', rewriteOut.target === 'en', JSON.stringify({ target: rewriteOut.target, status: rewriteOut.status }))

const rewriteAuto = await find('polish_rewrite').execute({ text: 'We report the acc value on three datasets in this study.', target: 'auto' }, exec)
ok('tool rewrite: an explicit target=auto still beats the rc language', rewriteAuto.target === 'auto', JSON.stringify({ target: rewriteAuto.target, status: rewriteAuto.status }))

/* report + preflight consistency */
const reportOut = await find('polish_report').execute({ text: JOURNAL_DOC, format: 'md', template: 'journal', checks: ['template'], markdown: false }, exec)
const tplProbe = (reportOut.probes ?? []).find(p => p.id === 'template')
ok('report template probe uses the rc sections like polish_template', tplProbe !== undefined && tplProbe.findings === tplOut.issues.length, JSON.stringify({ probe: tplProbe, standalone: tplOut.issues.length }))

const preflightOut = await find('polish_preflight').execute({ text: JOURNAL_DOC, format: 'md', template: 'journal', checks: ['template'], markdown: false }, exec)
const pfTpl = (preflightOut.checks ?? []).find(c => c.id === 'template')
ok('preflight template gate uses the rc sections like polish_template', pfTpl !== undefined && pfTpl.stats?.issues === tplOut.issues.length && pfTpl.stats?.missing === tplOut.missing.length, JSON.stringify({ gate: pfTpl?.stats, standalone: tplOut.stats }))

const auditOut = await find('polish_audit').execute({ text: JOURNAL_DOC, format: 'md', template: 'journal', includeScans: true, markdown: false }, exec)
ok('audit: rc glossary terms are counted in the report', auditOut.ok === true && JSON.stringify(auditOut.sections).includes('表内条目 2'), JSON.stringify({ error: auditOut.error, termsSection: (auditOut.sections ?? []).find(s => s.title === '术语变更') }))

/* caption default language */
await writeFile(rcPath, JSON.stringify({ language: 'zh' }))
const capZh = await find('polish_caption').execute({ action: 'draft', kind: 'figure', subject: 'Accuracy by method', text: 'Accuracy rises across methods.' }, exec)
ok('tool caption: rc language=zh drives the draft prompt language', capZh.prompt?.system?.includes('Output language: Simplified Chinese'), JSON.stringify({ status: capZh.status, lang: capZh.prompt?.system?.split('\n').find(l => l.startsWith('Output language')) }))
const capEn = await find('polish_caption').execute({ action: 'draft', kind: 'figure', subject: 'Accuracy by method', text: 'Accuracy rises across methods.', lang: 'en' }, exec)
ok('tool caption: explicit lang beats the rc language', capEn.prompt?.system?.includes('Output language: English.'), JSON.stringify({ status: capEn.status }))

await writeFile(rcPath, JSON.stringify({ sections: { require: { limitations: 'yes' } } }))
const tplWarn = await find('polish_template').execute({ text: JOURNAL_DOC, format: 'md', template: 'journal' }, exec)
ok('tool template: invalid section flag surfaces as a config warning', Array.isArray(tplWarn.configWarnings) && tplWarn.configWarnings.some(w => w.key === 'sections.require.limitations') && !tplWarn.missing.some(m => m.key === 'limitations'), JSON.stringify(tplWarn.configWarnings))

/* ------------------------------------------------------------------- summary */
if (failed > 0) {
  console.log(`${passed} passed, ${failed} failed`)
  process.exitCode = 1
} else {
  console.log(`${passed} passed`)
}
