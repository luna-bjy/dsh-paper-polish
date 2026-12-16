/**
 * Acceptance tests for lib/stats.js — the deterministic statistical-reporting
 * checker. Every rule is exercised on both the failing and the passing side;
 * the false-positive guards (maths, code, URL, `\cite`) get their own cases.
 */
import assert from 'node:assert/strict'
import { checkStats, STATS_RULE_COUNT } from '../lib/stats.js'

let passed = 0
let failed = 0
function ok(name, cond, detail = '') {
  if (cond) { passed += 1; return }
  failed += 1
  console.log(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`)
}
const has = (out, id) => out.findings.some(f => f.id === id)
const clean = s => checkStats(s).findings.length === 0

/* ---------------------------------------------------------- p-values */

ok('p = 0 is an error', has(checkStats('The test gave p = 0.000.'), 'p_equals_zero'))
ok('p = 0.001 is fine', !has(checkStats('The test gave p = 0.001.'), 'p_equals_zero'))
ok('p<0.05 flags spacing', has(checkStats('Result: p<0.05.'), 'p_spacing'))
ok('p < 0.05 spacing clean', clean('Result: p < 0.05.'))
ok('leading zero expected under numeric', has(checkStats('Result: p < .05.'), 'p_zero_style'))
ok('leading zero absent is clean under numeric', clean('Result: p < 0.05.'))
ok('apa style accepts .05', checkStats('Result: p < .05.', { style: 'apa' }).findings.length === 0)
ok('mixed leading zeros flagged', has(checkStats('First p < 0.05, second p < .01.'), 'p_zero_mixed'))
ok('uppercase P flagged', has(checkStats('The result: P < 0.05.'), 'p_case'))
ok('mixed P/p flagged', has(checkStats('First p < 0.05, then P < 0.01.'), 'p_case_mixed'))
ok('all-lower p clean', clean('First p < 0.05, then p < 0.01.'))

/* ---------------------------------------------------------- CIs */

ok('95 % CI flags spacing', has(checkStats('The 95 % CI was reported.'), 'ci_spacing'))
ok('95%CI flags missing gap', has(checkStats('The 95%CI was reported.'), 'ci_spacing'))
ok('95% CI clean', clean('The 95% CI was reported.'))
ok('bare CI range flagged', has(checkStats('The 95% CI 1.2 - 3.4 was reported.'), 'ci_bracket'))
ok('bracketed CI clean', clean('The 95% CI [1.2, 3.4] was reported.'))
ok('hyphen inside bracket flagged', has(checkStats('The 95% CI [1.2 - 3.4].'), 'ci_dash'))
ok('comma inside bracket clean', clean('The 95% CI [1.2, 3.4].'))

/* ---------------------------------------------------------- effect sizes */

ok('large label with small d flagged', has(checkStats('We found a large effect, d = 0.2.'), 'effect_label_mismatch'))
ok('small label with large d flagged', has(checkStats('We found a small effect, d = 1.3.'), 'effect_label_mismatch'))
ok('large label with large d clean', clean('We found a large effect, d = 0.95.'))
ok('medium label with medium d clean', clean('We found a medium effect, d = 0.55.'))
ok('large label with small r flagged', has(checkStats('A large correlation, r = 0.08.'), 'effect_label_mismatch'))
ok('large label with large r clean', clean('A large correlation, r = 0.62.'))
ok('Chinese large-effect mismatch flagged', has(checkStats('效应量为大效应（d = 0.15）。'), 'effect_label_mismatch'))
ok('Chinese medium-effect clean', clean('结果呈中等效应（d = 0.55）。'))
ok('d=0.8 spacing flagged', has(checkStats('Effect size d=0.8 was found.'), 'effect_spacing'))
ok('mixed eta notation flagged', has(checkStats('We report η² and eta squared values.'), 'effect_eta_mixed'))
ok('single eta notation clean', clean('We report η² values throughout.'))

/* ---------------------------------------------------------- sample / pm */

ok('n=30 spacing flagged', has(checkStats('We tested n=30 subjects.'), 'n_spacing'))
ok('n = 30 clean', clean('We tested n = 30 subjects.'))
ok('mixed n/N flagged', has(checkStats('A sample of n = 30 from N = 100.'), 'n_case_mixed'))
ok('mean±SD spacing flagged', has(checkStats('Scores were 5.2±1.3.'), 'pm_spacing'))
ok('mean ± SD clean', clean('Scores were 5.2 ± 1.3.'))

/* ---------------------------------------------------------- multiple tests */

ok('multiple comparisons without correction flagged', has(checkStats('We ran multiple comparisons across conditions.'), 'multiple_no_correction'))
ok('Bonferroni mentioned is clean', clean('We ran multiple comparisons with Bonferroni correction.'))
ok('FDR mentioned is clean', clean('We controlled the false discovery rate (FDR).'))

/* ---------------------------------------------------------- false-positive guards */

ok('math is blanked', clean('Let $p = 0$ and solve $p < 0.001$ in the model.'))
ok('display math is blanked', clean('Consider $$p = 0.000$$ as the null case.'))
ok('inline code is blanked', clean('The config uses `p<0.05` as a threshold.'))
ok('fenced code is blanked', clean('```\np=0.000\nd=0.2\n```'))
ok('URL is blanked', clean('See https://example.com/p=0.000 for details.'))

/* ---------------------------------------------------------- contract */

const a = checkStats('Result p<.05, large effect d = 0.2, 95 % CI [1.2 - 3.4].')
const b = checkStats('Result p<.05, large effect d = 0.2, 95 % CI [1.2 - 3.4].')
ok('deterministic', JSON.stringify(a) === JSON.stringify(b))
ok('json lossless', JSON.stringify(a) === JSON.stringify(JSON.parse(JSON.stringify(a))))
ok('verdict warn on errors', a.verdict === 'warn')
ok('ok true', a.ok === true)
ok('style echoed', checkStats('p < .05', { style: 'apa' }).style === 'apa')
ok('style clamps to numeric', checkStats('p < 0.05', { style: 'bogus' }).style === 'numeric')
const noLimit = checkStats('Result p<.05, large effect d = 0.2, 95 % CI [1.2 - 3.4].', { limit: 999 })
ok('byRule counts equal finding counts', noLimit.stats.byRule.p_spacing === noLimit.findings.filter(f => f.id === 'p_spacing').length)
ok('byRule sums to all findings', Object.values(noLimit.stats.byRule).reduce((n, v) => n + v, 0) === noLimit.findings.length)

const many = checkStats('p<.05. '.repeat(50))
ok('limit truncates', many.findings.length === 80 && many.omitted > 0, `len=${many.findings.length} omitted=${many.omitted}`)
ok('rule count exported', STATS_RULE_COUNT === 14)

console.log(`\n${passed} passed, ${failed} failed`)
process.exitCode = failed > 0 ? 1 : 0
