/**
 * Preflight composition tests. Run with `node test/preflight.mjs`.
 *
 * The preflight adds no new heuristics: it must faithfully reduce the existing
 * checks to one verdict, keep the blocking policy (lint/refs/bib), and never let
 * an advisory check fail the run.
 */

import { runPreflight, renderPreflight, PREFLIGHT_CHECKS } from '../lib/preflight.js'
import { lintText } from '../lib/lint.js'
import { checkGrammar } from '../lib/grammar.js'

let passed = 0
let failed = 0
function ok(name, condition, detail) {
  if (condition) { passed += 1; console.log(`ok   ${name}`) }
  else { failed += 1; console.log(`FAIL ${name}${detail === undefined ? '' : ` :: ${detail}`}`) }
}
function lossless(value, name) {
  ok(`${name} round-trips`, JSON.stringify(JSON.parse(JSON.stringify(value))) === JSON.stringify(value))
}
const ids = r => r.checks.map(c => c.id)

const CLEAN = [
  'We evaluate the model on three datasets. Each run uses the same split, and the reported numbers are the median of five seeds.',
  'Accuracy improves from 88.2% to 91.4% on the held-out set, while latency stays under 40 ms per image.',
  'Two annotators labelled every example, and disagreements were resolved by discussion.',
].join(' ')

/* -------------------------------------------------------------- pass path */
const pass = runPreflight(CLEAN, { format: 'txt', checks: ['lint', 'grammar'] })
ok('clean run passes', pass.verdict === 'pass', `${pass.verdict} :: ${JSON.stringify(pass.blockers)}`)
ok('clean run scores 100', pass.score === 100, String(pass.score))
ok('clean run has no blockers', pass.blockers.length === 0)
ok('clean run has no todo', pass.todo.length === 0)
ok('checks subset is honoured', ids(pass).join(',') === 'lint,grammar', ids(pass).join(','))
ok('stats count the checks', pass.stats.checks === 2 && pass.stats.pass === 2, JSON.stringify(pass.stats))
lossless(pass, 'pass')

/* ------------------------------------------------------------- blockers */
const BAD_TEX = '\\section{Results}\nAccuracy improved by 5% overall and the trend is clear.'
const lintFail = runPreflight(BAD_TEX, { format: 'tex', checks: ['lint'] })
ok('lint fail blocks', lintFail.verdict === 'fail', lintFail.verdict)
ok('lint blocker is reported', lintFail.blockers.includes('lint'), JSON.stringify(lintFail.blockers))
ok('lint blocker lowers the score', lintFail.score < 100, String(lintFail.score))
ok('blocker appears in todo', lintFail.todo.some(t => t.startsWith('[写作门')), JSON.stringify(lintFail.todo))
ok('blocker note names the check', lintFail.note.includes('阻断'), lintFail.note)

const REFS_BAD = '\\section{A}\\label{fig:x}\\label{fig:x}\nSee Figure~\\ref{fig:missing}.'
const refsFail = runPreflight(REFS_BAD, { format: 'tex', checks: ['refs'] })
ok('dangling/duplicate refs block', refsFail.verdict === 'fail', `${refsFail.verdict} :: ${JSON.stringify(refsFail.checks)}`)
ok('refs blocker id', refsFail.blockers.includes('refs'))

const BIB_BAD = '@article{same, author={A}, title={T}, journal={J}, year={2020}}\n@article{same, author={B}, title={U}, journal={K}, year={2021}}'
const bibFail = runPreflight(CLEAN, { format: 'txt', checks: ['bib'], bib: BIB_BAD })
ok('bib fail blocks', bibFail.verdict === 'fail', bibFail.verdict)
ok('bib blocker id', bibFail.blockers.includes('bib'))
ok('bib summary counts entries', bibFail.checks[0].summary.includes('条目 2'), bibFail.checks[0].summary)
const noBib = runPreflight(CLEAN, { format: 'txt', checks: ['bib'] })
ok('bib check is skipped without a database', noBib.checks.length === 0, JSON.stringify(noBib.checks))

/* ------------------------------------------------------------ advisories */
const GRAMMAR_BAD = 'This is a apple. We used a MRI.'
const grammarWarn = runPreflight(GRAMMAR_BAD, { format: 'txt', checks: ['grammar'] })
ok('grammar alone only warns', grammarWarn.verdict === 'warn', grammarWarn.verdict)
ok('grammar is an advisory', grammarWarn.advisories.includes('grammar') && grammarWarn.blockers.length === 0)
ok('advisory run keeps a high score', grammarWarn.score >= 90, String(grammarWarn.score))

const templateDefault = runPreflight('Just one paragraph with no headings at all.', { format: 'txt', checks: ['template'] })
ok('template risk is advisory by default', templateDefault.verdict !== 'fail', `${templateDefault.verdict} :: ${JSON.stringify(templateDefault.blockers)}`)
const templateStrict = runPreflight('Just one paragraph with no headings at all.', { format: 'txt', checks: ['template'], strict: true })
ok('strict mode promotes template risk to blocking', templateStrict.verdict === 'fail', `${templateStrict.verdict} :: ${JSON.stringify(templateStrict.checks)}`)
ok('non-blocking FAIL is labelled as advisory in Markdown', renderPreflight(templateDefault).includes('FAIL · 非阻断建议'), renderPreflight(templateDefault).slice(0, 300))
ok('blocking FAIL is labelled as blocking in Markdown', renderPreflight(templateStrict).includes('FAIL · 阻断'), renderPreflight(templateStrict).slice(0, 300))

/* -------------------------------------------------------------- defaults */
const all = runPreflight(CLEAN, { format: 'txt' })
ok('default runs every check', all.checks.length === PREFLIGHT_CHECKS.length - 1, `${all.checks.length} (bib skipped without a db)`)
ok('default includes rubric and trace', ids(all).includes('rubric') && ids(all).includes('trace'), ids(all).join(','))
ok('score stays within 0..100', all.score >= 0 && all.score <= 100, String(all.score))
ok('verdict is one of pass/warn/fail', ['pass', 'warn', 'fail'].includes(all.verdict))
ok('empty source does not throw', runPreflight('', { checks: ['lint', 'refs', 'math'] }).verdict !== undefined)
ok('unknown check ids are ignored', runPreflight(CLEAN, { format: 'txt', checks: ['nope'] }).checks.length === 0)
lossless(all, 'all')

/* ------------------------------------------------------------ reuse path */
const reusedLint = lintText(BAD_TEX, { format: 'tex', limit: 10 })
const fromCache = runPreflight(CLEAN, { format: 'txt', checks: ['lint'], precomputed: { lint: reusedLint } })
ok('precomputed result wins over a fresh scan', fromCache.verdict === 'fail' && fromCache.blockers.includes('lint'), `${fromCache.verdict} :: ${JSON.stringify(fromCache.checks)}`)
ok('reused scans are counted', fromCache.stats.reused === 1, JSON.stringify(fromCache.stats))
const partial = runPreflight(GRAMMAR_BAD, {
  format: 'txt', checks: ['lint', 'grammar'],
  precomputed: { lint: lintText(CLEAN, { format: 'txt', limit: 10 }) },
})
ok('unchecked gates still run fresh', partial.checks.length === 2 && partial.advisories.includes('grammar') && partial.stats.reused === 1, JSON.stringify(partial.stats))
lossless(fromCache, 'reused preflight')

/* -------------------------------------------------------------- markdown */
const md = renderPreflight(all, 'paper.tex')
ok('markdown carries the verdict', md.includes(all.verdict.toUpperCase()), md.slice(0, 120))
ok('markdown has the check table', md.includes('| 检查 | 结论 | 摘要 |'))
ok('markdown lists the todo section', md.includes('## 待修'))
ok('markdown renders every check', all.checks.every(c => md.includes(c.label)))

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
