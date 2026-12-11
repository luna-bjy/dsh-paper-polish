/**
 * Deterministic writing-lint tests. Run with `node test/lint.mjs`.
 *
 * lib/lint.js is a zero-token pre-delivery gate: it must find the mechanical hard
 * faults (unescaped LaTeX, full-width punctuation in Latin prose, stray spacing,
 * citation drift, strong claims with no number, GPT-structure, dense English) and
 * must NEVER fire inside math or on correct Chinese punctuation. These tests pin
 * both halves of that contract plus JSON-losslessness.
 */

import { lintText } from '../lib/lint.js'
import { syntaxComplexity } from '../lib/text.js'
import { scan } from '../lib/scan.js'

let passed = 0
let failed = 0
function ok(name, condition, detail) {
  if (condition) { passed += 1; console.log(`ok   ${name}`) }
  else { failed += 1; console.log(`FAIL ${name}${detail === undefined ? '' : ` :: ${detail}`}`) }
}
function lossless(value, name) {
  ok(`${name} round-trips`, JSON.stringify(JSON.parse(JSON.stringify(value))) === JSON.stringify(value),
    JSON.stringify(value).slice(0, 200))
}
const ids = (r) => new Set(r.findings.map(f => f.id))

// ---------------------------------------------------------------- 1. messy tex
const MESSY = [
  '\\documentclass{article}',
  '\\begin{document}',
  'The model， outperforms the prior baseline。 We stored user_name = admin and saw a  gain of 90 % overall.',
  'Earlier models[12] improved significantly, which is better than chance.',
  '\\end{document}',
].join('\n')
const messy = lintText(MESSY, { format: 'tex' })
lossless(messy, 'messy')
ok('messy verdict is at least warn', ['warn', 'fail'].includes(messy.verdict), messy.verdict)
const mids = ids(messy)
for (const want of ['latex_percent', 'latex_underscore', 'fullwidth_in_latin', 'double_space', 'citation_glue', 'hedge_no_data']) {
  ok(`messy detects ${want}`, mids.has(want), [...mids].join(','))
}
ok('messy fail findings listed in todos', messy.todos.length >= 1 && messy.stats.findings.fail >= 1, JSON.stringify(messy.todos))
ok('messy stats carry the counters',
  messy.stats.latexUnescaped >= 2 && messy.stats.fullwidthInLatin >= 1 && messy.stats.doubleSpace >= 1
  && messy.stats.citationGlue >= 1 && messy.stats.hedgeNoData >= 1,
  JSON.stringify(messy.stats))
ok('findings sorted fail->warn->info', (() => {
  const rank = { fail: 0, warn: 1, info: 2 }
  return messy.findings.every((f, i) => i === 0 || rank[messy.findings[i - 1].severity] <= rank[f.severity])
})())
ok('findings carry a line number', messy.findings.every(f => Number.isInteger(f.line) && f.line >= 0))

// ---------------------------------------------------------------- 2. clean pass
const CLEAN = 'We tested an adaptive tutoring model on three courses (n=412 students). Accuracy rose from 61.2 to 74.8 over the spring term, with the largest gains on problems students had already failed twice. Two courses showed no measurable change, so we think the baseline was already near the task ceiling. Teachers reported that feedback arrived too late to use mid-semester, so scoring moved to a weekly cadence. That cut the reporting lag from 19 days to 4.'
const clean = lintText(CLEAN, { format: 'txt' })
lossless(clean, 'clean')
ok('clean prose passes', clean.verdict === 'pass', `${clean.verdict} :: ${JSON.stringify(clean.findings)}`)
ok('clean has no fail or warn finding', clean.findings.every(f => f.severity === 'info'), JSON.stringify(clean.findings.map(f => [f.id, f.severity])))
ok('clean todos empty', clean.todos.length === 0)

// ---------------------------------------------------------------- 3. math not flagged
const MATH = 'The ratio $\\alpha = x_1 / y_2$ and the ampersand set $a & b$ give a 50\\% yield for the recorded settings of user space.'
const math = lintText(MATH, { format: 'tex' })
lossless(math, 'math')
const mathIds = ids(math)
ok('underscore inside math not flagged', !mathIds.has('latex_underscore'), [...mathIds].join(','))
ok('ampersand inside math not flagged', !mathIds.has('latex_ampersand'), [...mathIds].join(','))
ok('escaped \\% not flagged as bare percent', !mathIds.has('latex_percent'), [...mathIds].join(','))

// ---------------------------------------------------------------- 4. empty
const empty = lintText('', {})
lossless(empty, 'empty')
ok('empty input does not throw', empty && empty.ok === true)
ok('empty verdict pass', empty.verdict === 'pass', empty.verdict)
ok('empty findings empty', empty.findings.length === 0 && empty.todos.length === 0)
const nul = lintText(null, { format: 'typ' })
ok('null-ish input returns pass', nul.verdict === 'pass' && nul.ok === true)

// ---------------------------------------------------------------- 5. chinese full-width OK
const ZH = '本文提出了一种新的方法，并在三个数据集上进行了对比实验。结果表明，该方法的准确率提高了 5.3 个百分点，优于现有基线。'
const zh = lintText(ZH, { format: 'txt' })
lossless(zh, 'zh')
ok('chinese full-width punctuation is not flagged as latin pollution', !ids(zh).has('fullwidth_in_latin'), JSON.stringify(zh.findings.map(f => f.id)))
ok('chinese text detected as zh/mixed', zh.lang === 'zh' || zh.lang === 'mixed', zh.lang)

// ---------------------------------------------------------------- 6. gpt gate lifts score
// Academic-GPT signature trio the marketing-only detector misses.
const GPTISH = 'The estimate is prior dependent, not identified. We report the conditional distribution and never a raw count. That narrowing is not measurement; it is the prior asserting near-equality. The comparison is conditional sensitivity rather than prediction, and the quantiles are observed, not inferred.'
const gptish = lintText(GPTISH, { format: 'txt', hedgingLimit: 20 })
lossless(gptish, 'gptish')
ok('gpt-heavy prose records gpt_score', Number.isFinite(gptish.stats.gptScore) && gptish.stats.gptScore >= 20, String(gptish.stats.gptScore))
ok('gpt-heavy prose emits a gpt_structure finding', ids(gptish).has('gpt_structure'))
ok('gpt-heavy verdict lifted above pass', gptish.verdict !== 'pass', `${gptish.verdict} score=${gptish.stats.gptScore}`)
// a lone gpt signal (>=30) caps at warn — it must NOT fail the doc without stacking
ok('lone gpt signal caps at warn, never fail', gptish.verdict === 'warn', `${gptish.verdict} score=${gptish.stats.gptScore}`)
ok('gpt-heavy prose has no hard mechanical fail', !gptish.findings.some(f => f.severity === 'fail'), JSON.stringify(gptish.findings.map(f => [f.id, f.severity])))

// stacking two soft signals (gpt structure + citation drift) escalates to fail
const STACK = GPTISH + ' Prior models[12] and frameworks[13] improved significantly.'
const stack = lintText(STACK, { format: 'txt', hedgingLimit: 0 })
ok('two stacked soft signals escalate to fail', stack.verdict === 'fail' && ids(stack).has('signal_stack'), `${stack.verdict} :: ${JSON.stringify(stack.findings.map(f => f.id))}`)

// ---------------------------------------------------------------- 6b. LaTeX structure (TeXtidote sh:* rules)
const STRUCT = [
  '\\documentclass{article}',
  '\\begin{document}',
  '\\section{introduction}',
  '\\subsubsection{Deep Models}',
  'Prior work\\cite{smith2020} shows gains. We follow \\cite{lee2021} .',
  '\\begin{figure}',
  '\\caption{A pipeline without a period}',
  '\\includegraphics{C:/Users/me/fig.png}',
  '\\end{figure}',
  'As shown in Figure 3, accuracy rises.',
  '由式(1)可得对偶形式。',
  '\\newpage',
  '\\end{document}',
].join('\n')
const struct = lintText(STRUCT, { format: 'tex' })
const sids = ids(struct)
for (const want of ['section_title_case', 'level_skip', 'stacked_heading', 'cite_space_before',
  'cite_space_after', 'caption_period', 'absolute_path', 'hardcoded_ref', 'hard_pagebreak']) {
  ok(`structure lint detects ${want}`, sids.has(want), [...sids].join(','))
}
ok('structure stats are counted', struct.stats.structureIssues >= 9, JSON.stringify({ issues: struct.stats.structureIssues }))
ok('hardcoded ref aggregates EN and ZH', struct.findings.some(f => f.id === 'hardcoded_ref' && /英文/.test(f.message) && /中文/.test(f.message)))
ok('structure findings keep line numbers', struct.findings.filter(f => ['section_title_case', 'level_skip', 'absolute_path'].includes(f.id)).every(f => f.line > 0))
lossless(struct, 'struct')

const LONG = Array(12).fill('This paragraph explains the method, its assumptions, and the evidence behind every choice in enough detail.').join(' ')
const STRUCT_CLEAN = [
  '\\section{Introduction}',
  LONG,
  '\\subsection{Related Work}',
  `${LONG} Prior work~\\cite{smith2020} reports gains.`,
  '\\subsection{Contributions}',
  LONG,
  '\\begin{figure}',
  '\\caption{A pipeline that ends with a period.}',
  '\\includegraphics{fig/pipeline.pdf}',
  '\\end{figure}',
  'As shown in Figure~\\ref{fig:pipeline}, accuracy rises.',
  '\\end{document}',
].join('\n')
const structClean = lintText(STRUCT_CLEAN, { format: 'tex' })
const STRUCT_IDS = ['section_title_case', 'section_title_punct', 'level_skip', 'stacked_heading', 'cite_space_before',
  'cite_space_after', 'caption_period', 'absolute_path', 'hardcoded_ref', 'hard_pagebreak', 'lone_subsection', 'section_short']
ok('well-formed structure stays quiet', !STRUCT_IDS.some(id => ids(structClean).has(id)), JSON.stringify(structClean.findings.map(f => f.id)))
ok('structure checks are tex-only', !ids(lintText(STRUCT, { format: 'md' })).has('section_title_case'))

// ---------------------------------------------------------------- 6c. structure depth + prose style
const STRUCT2 = [
  '\\section{Introduction}',
  LONG,
  '\\subsection{Only Child}',
  'One paragraph only.',
  '\\section{Method}',
  LONG,
].join('\n')
const struct2 = lintText(STRUCT2, { format: 'tex' })
ok('lone subsection detected', ids(struct2).has('lone_subsection'), JSON.stringify(struct2.findings.map(f => f.id)))
ok('short section detected', ids(struct2).has('section_short'))
ok('structure counters include depth rules', struct2.stats.loneSubsections >= 1 && struct2.stats.shortSections >= 1, JSON.stringify({ l: struct2.stats.loneSubsections, s: struct2.stats.shortSections }))
ok('a long section is not flagged short', struct2.stats.shortSections === 1, String(struct2.stats.shortSections))
lossless(struct2, 'struct2')

const PASSIVE_DOC = [
  'The samples were collected by the team.',
  'The results were verified twice.',
  'The model was trained on three datasets.',
  'Errors were corrected before release.',
  'The baseline is described in Section 2.',
  'We report the median across runs.',
  'The code is released with the paper.',
  'Two annotators labelled every example.',
].join(' ')
const passiveDoc = lintText(PASSIVE_DOC, { format: 'txt' })
ok('passive density is measured', passiveDoc.stats.passiveRatio >= 0.5, String(passiveDoc.stats.passiveRatio))
ok('passive finding fires above the threshold', ids(passiveDoc).has('passive_density'), JSON.stringify(passiveDoc.findings.map(f => f.id)))
const passiveHigh = lintText(PASSIVE_DOC, { format: 'txt', passiveLimit: 0.9 })
ok('passive threshold is configurable', !ids(passiveHigh).has('passive_density'), String(passiveHigh.stats.passiveRatio))

const STYLE = 'This design is very unique and the schedule is more optimal. Enter your PIN number at the ATM machine.'
const style = lintText(STYLE, { format: 'txt' })
ok('uncomparable flagged', ids(style).has('uncomparable'), JSON.stringify(style.findings.map(f => f.id)))
ok('redundant acronym flagged', ids(style).has('redundant_acronym'))
ok('style counters are reported', style.stats.uncomparables >= 2 && style.stats.redundantAcronyms >= 2, JSON.stringify({ u: style.stats.uncomparables, r: style.stats.redundantAcronyms }))
ok('style findings never fail or warn', style.findings.filter(f => ['uncomparable', 'redundant_acronym'].includes(f.id)).every(f => f.severity === 'info'))

// ---------------------------------------------------------------- 7. full round-trip on every shape
for (const r of [messy, clean, math, empty, zh, gptish, stack]) {
  lossless(r, 'lint-result')
}
ok('verdict is one of pass/warn/fail', [messy, clean, math, empty, zh, gptish, stack].every(r => ['pass', 'warn', 'fail'].includes(r.verdict)))
ok('every finding has message + severity', [messy, zh, gptish].every(r => r.findings.every(f => typeof f.message === 'string' && ['fail', 'warn', 'info'].includes(f.severity))))
ok('options are honoured (limit)', lintText(MESSY, { format: 'tex', limit: 2 }).findings.length <= 2)

// ---------------------------------------------------------------- 8. audit integration (delivery gate surfaces in the report)
const { buildAudit, collectAudit } = await import('../lib/audit.js')
const failLint = lintText(MESSY, { format: 'tex' })
const au = buildAudit({ source: 'paper.tex', format: 'tex', lint: failLint, spend: { calls: 0 }, cache: {} })
const lintSection = au.sections.find(s => s.title === '交付前写作门')
ok('audit report carries a 交付前写作门 section', lintSection !== undefined, JSON.stringify(au.sections.map(s => s.title)))
ok('audit section reports the lint verdict', lintSection !== undefined && lintSection.lines.join(' ').includes(failLint.verdict.toUpperCase()), lintSection?.lines.join(' | '))
ok('a FAIL lint adds a warning to the audit', failLint.verdict === 'fail' && au.warnings.some(w => w.includes('写作门')), JSON.stringify(au.warnings))
ok('lint FAIL todos flow into audit todos', au.stats.todos >= (failLint.todos?.length ?? 0) && failLint.todos.length >= 1, `todos=${au.stats.todos}`)
ok('audit stats expose lintVerdict/lintFail', au.stats.lintVerdict === failLint.verdict && typeof au.stats.lintFail === 'number', JSON.stringify({ v: au.stats.lintVerdict, f: au.stats.lintFail }))
const auClean = buildAudit({ source: 'x.tex', format: 'tex', lint: clean, spend: { calls: 0 }, cache: {} })
ok('a PASS lint does not add a 写作门 warning', clean.verdict === 'pass' && !auClean.warnings.some(w => w.includes('写作门')), JSON.stringify(auClean.warnings))

// ------------------------------------------------- 9. preflight reaches the audit
const { runPreflight } = await import('../lib/preflight.js')
const pfFail = runPreflight(MESSY, { format: 'tex', checks: ['lint'] })
const auPf = buildAudit({ source: 'paper.tex', format: 'tex', lint: failLint, preflight: pfFail, spend: { calls: 0 }, cache: {} })
const pfSection = auPf.sections.find(s => s.title === '投稿前体检')
ok('audit report carries a 投稿前体检 section', pfSection !== undefined, JSON.stringify(auPf.sections.map(s => s.title)))
ok('preflight section reports verdict and readiness', pfSection?.lines.join(' ').includes(pfFail.verdict.toUpperCase()) && pfSection?.lines.join(' ').includes(`${pfFail.score}/100`), pfSection?.lines.join(' | '))
ok('audit stats expose preflight verdict/score/blockers', auPf.stats.preflightVerdict === pfFail.verdict && auPf.stats.preflightScore === pfFail.score && auPf.stats.preflightBlocking === pfFail.blockers.length, JSON.stringify(auPf.stats))
ok('preflight todos flow into audit todos', pfFail.todo.every(t => auPf.stats.todos >= pfFail.todo.length && auPf.markdown.includes(t)), JSON.stringify(auPf.stats))
ok('preflight folds the lint warning instead of duplicating it', auPf.warnings.some(w => w.includes('投稿前体检')) && !auPf.warnings.some(w => w.includes('交付前写作门 FAIL')), JSON.stringify(auPf.warnings))
const pfClean = runPreflight(CLEAN, { format: 'txt', checks: ['lint', 'grammar'] })
const auPfClean = buildAudit({ source: 'clean.txt', format: 'txt', preflight: pfClean, spend: { calls: 0 }, cache: {} })
ok('a PASS preflight adds no blocking warning', !auPfClean.warnings.some(w => w.includes('投稿前体检')), JSON.stringify(auPfClean.warnings))
const pfWarn = runPreflight('This is a apple.', { format: 'txt', checks: ['grammar'] })
const auPfWarn = buildAudit({ source: 'warn.txt', format: 'txt', preflight: pfWarn, spend: { calls: 0 }, cache: {} })
ok('a WARN preflight still raises a review warning', auPfWarn.warnings.some(w => w.includes('投稿前体检 WARN')), JSON.stringify(auPfWarn.warnings))
const auPfData = collectAudit({ source: 'paper.tex', format: 'tex', lint: failLint, preflight: pfFail, spend: {}, cache: {} })
const firstLintTodo = failLint.todos[0]
ok('a lint finding is not repeated when preflight carries it', auPfData.todos.filter(t => t.includes(firstLintTodo)).length === 1, JSON.stringify(auPfData.todos))
ok('audit todos are unique', new Set(auPfData.todos).size === auPfData.todos.length, JSON.stringify(auPfData.todos))

// ---------------------------------------------------------------- syntax nesting depth
const DEEP = 'We evaluated the method that was proposed by the team which developed the framework that handles the datasets that were collected from the sources that we described.'
const PLAIN = 'We trained the model. It reached high accuracy. Latency stayed low.'
const deepSyntax = syntaxComplexity([{ text: DEEP }, { text: PLAIN }])
ok('nesting depth counts stacked clauses', deepSyntax.maxNesting >= 4, JSON.stringify(deepSyntax))
ok('average nesting is measured', deepSyntax.avgNesting > 1, JSON.stringify(deepSyntax))
ok('noun phrase length is measured', deepSyntax.avgNounPhraseWords > 0 && deepSyntax.avgNounPhraseWords <= 8, String(deepSyntax.avgNounPhraseWords))
ok('deep sentences are listed with their clause count', deepSyntax.deepSentences.length >= 1 && deepSyntax.deepSentences[0].nesting >= 4, JSON.stringify(deepSyntax.deepSentences))
ok('drivers explain why the grade is high', deepSyntax.drivers.some(d => d.includes('从句')) && deepSyntax.drivers.some(d => d.includes('名词短语')), JSON.stringify(deepSyntax.drivers))
const plainSyntax = syntaxComplexity([{ text: PLAIN }])
ok('plain prose has shallow nesting', plainSyntax.maxNesting === 0 && plainSyntax.deepSentences.length === 0, JSON.stringify(plainSyntax))
ok('syntax complexity is advisory metadata', deepSyntax.clausesPerSentence === deepSyntax.avgNesting, JSON.stringify(deepSyntax))
ok('empty sentences are safe', syntaxComplexity([]).maxNesting === 0)

const deepScan = scan(DEEP, {})
ok('scan exposes syntax stats', deepScan.stats.syntax !== undefined && deepScan.stats.syntax.maxNesting >= 4, JSON.stringify(deepScan.stats.syntax))
ok('scan emits a syntax_nesting issue with the drivers', deepScan.issues.some(i => i.rule === 'syntax_nesting' && i.note.includes('从句')), JSON.stringify(deepScan.issues.filter(i => i.rule === 'syntax_nesting')))
ok('syntax advice is actionable', deepScan.issues.some(i => i.rule === 'syntax_nesting' && i.fix.includes('拆')), JSON.stringify(deepScan.issues.filter(i => i.rule === 'syntax_nesting').map(i => i.fix)))
ok('plain prose does not trigger syntax_nesting', !scan(PLAIN, {}).issues.some(i => i.rule === 'syntax_nesting'), JSON.stringify(scan(PLAIN, {}).issues.filter(i => i.rule === 'syntax_nesting')))

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)
