/**
 * Figure/table number reconciliation tests, weighted towards the false-positive
 * side: an invented conflict costs the author more trust than a missed one.
 * Run with `node test/figmatch.mjs`.
 */
import assert from 'node:assert/strict'
import { checkFigureNumbers, collectArtifacts, normalizeNumber, renderFigmatch, figmatchTodos } from '../lib/figmatch.js'

let passed = 0
let failed = 0
const ok = (name, cond, extra) => {
  if (cond) { passed += 1; return }
  failed += 1
  console.log(`FAIL ${name}${extra ? ` :: ${extra}` : ''}`)
}

const doc = (body) => `\\section{Results}\n${body}`
const figure = (label, caption, body = '') => `\\begin{figure}\n${body}\n\\caption{${caption}}\n\\label{${label}}\n\\end{figure}`
const table = (label, caption, rows) => `\\begin{table}\n\\caption{${caption}}\n\\label{${label}}\n\\begin{tabular}{cc}\n${rows}\n\\end{tabular}\n\\end{table}`

/* normalisation */
ok('percent normalises against its decimal', normalizeNumber('91.4%').value === 0.914)
ok('a bare decimal keeps its value', normalizeNumber('0.914').value === 0.914)
ok('万 scales to an absolute count', normalizeNumber('3万').value === 30000)
ok('pp is its own kind', normalizeNumber('4 pp').kind === 'pp')
ok('倍 is a multiple', normalizeNumber('2.5 倍').kind === 'multiple')
ok('a thousand separator is folded', normalizeNumber('1,200').value === 1200)
ok('a unit is captured', normalizeNumber('12 mm').unit === 'mm')

/* agreement */
const matchedDoc = doc(`As \\ref{tab:a} shows, accuracy reaches 91.4\\% in the held-out split.
${table('tab:a', 'Accuracy of 0.914 on held-out data.', 'model & score \\\\\nA & 0.914')}`)
const matched = checkFigureNumbers(matchedDoc, { format: 'tex' })
ok('a decimal and a percent agree', matched.stats.matched === 1 && matched.stats.conflicts === 0, JSON.stringify(matched.rows))
ok('agreement yields a clean verdict', matched.verdict === 'clean', JSON.stringify(matched.stats))

/* conflict */
const conflictDoc = doc(`Figure \\ref{fig:b} improves the error by 40\\%.
${figure('fig:b', 'Error reduced by 35% after tuning.')}`)
const conflict = checkFigureNumbers(conflictDoc, { format: 'tex' })
ok('a real conflict is caught', conflict.rows.some(row => row.rule === 'drift'), JSON.stringify(conflict.rows))
ok('the conflict is high severity', conflict.rows.find(row => row.rule === 'drift')?.severity === 'high')
ok('risk verdict follows a conflict', conflict.verdict === 'risk')
ok('the row carries both sides', (() => {
  const row = conflict.rows.find(item => item.rule === 'drift')
  return row.expected.includes('35') && row.observed.includes('40') && row.key === 'fig:b'
})(), JSON.stringify(conflict.rows[0]))

/* ambiguity: same value, different meaning */
const ambiguousDoc = doc(`Table \\ref{tab:c} shows the load drops by 0.4 倍 compared with the baseline.
${table('tab:c', 'Peak cooling load falls 40%.', 'case & drop \\\\\nnew & 40%')}`)
const ambiguous = checkFigureNumbers(ambiguousDoc, { format: 'tex' })
ok('a multiple against a percent is an ambiguity, not a match', ambiguous.rows.some(row => row.rule === 'ambiguity'), JSON.stringify(ambiguous.rows))
ok('ambiguity never blocks', ambiguous.verdict === 'warn' && ambiguous.stats.conflicts === 0)
ok('the ambiguity message explains the semantics', ambiguous.rows.find(row => row.rule === 'ambiguity')?.fix.includes('百分点'))

/* unit mismatch */
const unitDoc = doc(`The film is 3.5 mm thick (see \\ref{fig:d}).
${figure('fig:d', 'Film thickness of 3500 kg measured.')}`)
const units = checkFigureNumbers(unitDoc, { format: 'tex' })
ok('a foreign unit family is reported', units.rows.some(row => row.rule === 'unit'), JSON.stringify(units.rows.map(row => row.rule)))

/* unpairable stays unknown */
const manyDoc = doc(`Table \\ref{tab:e} reports 12\% and 9\% gains on the two splits.
${table('tab:e', 'Accuracy 96.1\% and latency 12 ms.', 'split & acc \\\\\nA & 88\% \\\\ B & 91\%')}`)
const many = checkFigureNumbers(manyDoc, { format: 'tex' })
ok('many-to-many pairing is refused, not guessed', many.rows.some(row => row.rule === 'unmatched'), JSON.stringify(many.rows.map(row => row.rule)))
ok('no conflict is invented from an unmatched pair', many.stats.conflicts === 0 && many.stats.unknown >= 1)

/* dangling */
const danglingDoc = doc('Figure \\ref{fig:missing} shows a 40\% gain over the baseline.')
const dangling = checkFigureNumbers(danglingDoc, { format: 'tex' })
ok('a reference to an absent float is dangling', dangling.rows.some(row => row.rule === 'dangling'), JSON.stringify(dangling.rows))
ok('dangling states what was seen', dangling.rows.find(row => row.rule === 'dangling')?.observed === '未找到标签')

/* absent numbers */
const absentDoc = doc(`Figure \\ref{fig:f} lifts throughput by 58\%.
${figure('fig:f', 'Throughput across the three configurations.')}`)
const absent = checkFigureNumbers(absentDoc, { format: 'tex' })
ok('a claim with nothing to compare against is absent', absent.rows.some(row => row.rule === 'absent'), JSON.stringify(absent.rows.map(row => row.rule)))

/* trend direction */
const trendDoc = doc(`As Table \\ref{tab:g} shows, the defect rate decreased steadily.
${table('tab:g', 'Defect counts.', 'run & defects \\\\\n1 & 12 \\\\ 2 & 18 \\\\ 3 & 27')}`)
const trend = checkFigureNumbers(trendDoc, { format: 'tex' })
ok('a wording-versus-data trend clash is caught', trend.rows.some(row => row.rule === 'direction'), JSON.stringify(trend.rows.map(row => row.rule)))

/* false-positive guards, each one a bug this plugin has actually had */
const citeDoc = doc(`Smith reported 3.5 M parameters in 2020 \\cite{smith2020}.
${figure('fig:h', 'Parameter count of 3.5 M (see \\cite{smith2020}).')}`)
const cites = checkFigureNumbers(citeDoc, { format: 'tex' })
ok('citation keys are never read as measurements', !cites.rows.some(row => row.message.includes('2020') || row.message.includes('smith2020')), JSON.stringify(cites.rows))
const mathDoc = doc(`Figure \\ref{fig:i} solves $x^2 + 5x = 10$ giving 10\% error.
${figure('fig:i', 'Error of 10.0\% for the stated model.')}`)
const maths = checkFigureNumbers(mathDoc, { format: 'tex' })
ok('numbers inside $…$ do not join the comparison', maths.stats.conflicts === 0, JSON.stringify(maths.rows))
const roundDoc = doc(`Table \\ref{tab:j} reaches 91.4\% accuracy.
${table('tab:j', 'Accuracy of 91.40\%.', 'm & a \\\\ x & 91.4')}`)
const rounded = checkFigureNumbers(roundDoc, { format: 'tex' })
ok('91.4 against 91.40 is not a conflict', rounded.stats.conflicts === 0 && rounded.rows.length === 0, JSON.stringify(rounded.rows))

/* kind-bucketed pairing: more numbers on either side, still checkable */
const bucketDoc = doc(`Figure \\ref{fig:l} falls by 40\\% while the load drops 0.4 倍.
${figure('fig:l', 'Error reduced by 35% after 120 epochs.')}`)
const bucketed = checkFigureNumbers(bucketDoc, { format: 'tex' })
ok('a percentage still pairs with a percentage among extra numbers', bucketed.rows.some(row => row.rule === 'drift'), JSON.stringify(bucketed.rows.map(row => row.rule)))
ok('the paired values are the percent ones', (() => {
  const row = bucketed.rows.find(item => item.rule === 'drift')
  return row.observed.includes('40') && row.expected.includes('35')
})(), JSON.stringify(bucketed.rows[0]))
ok('a multiple is never matched against a count', !bucketed.rows.some(row => row.message.includes('0.4 倍') && row.message.includes('120')))

const crossDoc = doc(`Figure \\ref{fig:m} improves by 12\\%.
${figure('fig:m', 'Sweep length of 12 epochs.')}`)
const crossed = checkFigureNumbers(crossDoc, { format: 'tex' })
ok('a percent and a bare count are not treated as agreement', crossed.stats.matched === 0 && crossed.rows.length >= 1, JSON.stringify(crossed.stats))
ok('cross-kind values are left unresolved rather than praised', crossed.rows.every(row => ['unmatched', 'absent', 'drift', 'unit'].includes(row.rule)), JSON.stringify(crossed.rows.map(row => row.rule)))

/* every uniquely paired kind is checked, not just the first one */
const twoPairDoc = doc(`Figure \\ref{fig:n} gains 40\\% in accuracy and 0.4 倍 in throughput.
${figure('fig:n', 'Accuracy up 35% with a 0.6 倍 time cost.')}`)
const twoPair = checkFigureNumbers(twoPairDoc, { format: 'tex' })
const pairDrifts = twoPair.rows.filter(row => row.rule === 'drift')
ok('both quantity kinds are reported as drift', pairDrifts.length === 2, JSON.stringify(twoPair.rows.map(row => [row.rule, row.observed, row.expected])))
ok('both pairs count as compared', twoPair.stats.compared === 2 && twoPair.stats.conflicts === 2, JSON.stringify(twoPair.stats))
ok('the percent pair reports 40 against 35', pairDrifts.some(row => row.observed.includes('40') && row.expected.includes('35')), JSON.stringify(pairDrifts.map(row => row.observed)))
ok('the multiple pair reports 0.4 against 0.6', pairDrifts.some(row => row.observed.includes('0.4') && row.expected.includes('0.6')), JSON.stringify(pairDrifts.map(row => [row.observed, row.expected])))

const loneKindDoc = doc(`Figure \\ref{fig:o} improves by 12\\%.
${figure('fig:o', 'Sweep length of 12 epochs.')}`)
const loneKind = checkFigureNumbers(loneKindDoc, { format: 'tex' })
const loneRow = loneKind.rows.find(row => row.rule === 'unmatched')
ok('a one-versus-one cross-kind row is left unresolved', loneRow !== undefined && loneKind.stats.conflicts === 0, JSON.stringify(loneKind.rows))
ok('the unmatched message tells the truth about the count', loneRow !== undefined && !loneRow.message.includes('多个数字') && loneRow.message.includes('量纲不同'), loneRow?.message)
ok('the unmatched message names both surfaces', loneRow !== undefined && loneRow.observed.includes('12%') && loneRow.observed.includes('12'), loneRow?.observed)

/* large table: bounded output */
const wideRows = Array.from({ length: 60 }, (_, i) => `r${i} & ${20 + i}\%`).join(' \\\\\n')
const wideDoc = doc(`Many values appear in Table \\ref{tab:k}: 120\%, 130\% and 140\%.
${table('tab:k', 'Sweep of 60 settings.', wideRows)}`)
const wide = checkFigureNumbers(wideDoc, { format: 'tex' })
ok('per-artifact rows are capped', wide.rows.filter(row => row.key === 'tab:k').length <= 3, String(wide.rows.length))
ok('the cap is disclosed', wide.stats.omitted >= 0 && Array.isArray(wide.rows))

/* artifacts and markdown */
const md = '表 1 覆盖率 88%\n\n| 地区 | 覆盖率 |\n|---|---|\n| 华东 | 88% |\n| 华北 | 71% |\n'
const artifacts = collectArtifacts(md, 'md')
ok('a markdown table becomes an artifact', artifacts.length >= 1 && artifacts[0].kind === 'table', JSON.stringify(artifacts[0]))
const texArtifacts = collectArtifacts(conflictDoc, 'tex')
ok('tex floats are collected with captions', texArtifacts.length === 1 && texArtifacts[0].key === 'fig:b' && texArtifacts[0].numbers.length === 1)

/* rendering + degradation */
ok('rendering carries a Chinese verdict', renderFigmatch(conflict, 'paper.tex').includes('冲突'))
ok('rendering lists the rule ids', renderFigmatch(conflict).includes('[drift]'))
ok('limitations always disclose the text-only boundary', (conflict.limitations ?? []).some(note => note.includes('图片')))
ok('todos are prefixed for the audit board', figmatchTodos(conflict).every(line => line.startsWith('[图表数字]')) && figmatchTodos(conflict).length > 0)
const empty = checkFigureNumbers('', { format: 'tex' })
ok('empty input fails soft', empty.ok === false && empty.error !== undefined && empty.stats !== undefined)
const noFloats = checkFigureNumbers('Just prose with 42 widgets and no floats at all.', { format: 'txt' })
ok('a document without floats is clean', noFloats.verdict === 'clean' && noFloats.stats.figures === 0 && noFloats.stats.tables === 0)

/* numeric display references: Fig. 2 / Table 2 are the Nth float in document order */
const figOrdinalDoc = doc(`As shown in Fig. 2, accuracy improves by 40\\%.
${figure('fig:first', 'Baseline accuracy of 88\\%.')}
${figure('fig:second', 'Tuned accuracy of 35\\%.')}`)
const figOrdinal = checkFigureNumbers(figOrdinalDoc, { format: 'tex' })
ok('Fig. 2 is recognised as a reference', figOrdinal.stats.claims === 1 && figOrdinal.stats.compared === 1, JSON.stringify(figOrdinal.stats))
ok('Fig. 2 resolves to the second figure and catches the drift', figOrdinal.rows.some(row => row.rule === 'drift' && row.key === 'fig:second' && row.observed.includes('40')), JSON.stringify(figOrdinal.rows))

const tableOrdinalDoc = doc(`Table 2 reports a 40\\% gain in accuracy.
${table('tab:baseline', 'Accuracy of 91\\%.', 'm & a \\\\ x & 91')}
${table('tab:results', 'Accuracy of 40\\%.', 'm & a \\\\ x & 40')}`)
const tableOrdinal = checkFigureNumbers(tableOrdinalDoc, { format: 'tex' })
ok('Table 2 with a non-numeric label is not dangling', !tableOrdinal.rows.some(row => row.rule === 'dangling'), JSON.stringify(tableOrdinal.rows.map(row => row.rule)))
ok('Table 2 resolves to the second table and agrees', tableOrdinal.stats.matched === 1 && tableOrdinal.rows.length === 0, JSON.stringify(tableOrdinal.stats))

const tabAbbrevDoc = doc(`Tab. 2 reports a 40\\% gain in accuracy.
${table('tab:a', 'Accuracy of 91\\%.', 'm & a \\\\ x & 91')}
${table('tab:b', 'Accuracy of 40\\%.', 'm & a \\\\ x & 40')}`)
const tabAbbrev = checkFigureNumbers(tabAbbrevDoc, { format: 'tex' })
ok('Tab. 2 locator number is not read as a measured value', tabAbbrev.rows.length === 0 && tabAbbrev.stats.claims === 1, JSON.stringify({ rows: tabAbbrev.rows, claims: tabAbbrev.stats.claims }))

const outOfRange = checkFigureNumbers(doc(`Table 5 reports a 40\\% gain.
${table('tab:a', 'Accuracy of 40\\%.', 'm & a \\\\ x & 40')}`), { format: 'tex' })
ok('a numeric reference past the last float is still dangling', outOfRange.rows.some(row => row.rule === 'dangling'), JSON.stringify(outOfRange.rows))

const json = JSON.stringify(conflict)
ok('the result survives a JSON round trip', JSON.stringify(JSON.parse(json)) === json)
ok('no undefined or NaN leaks out', !/undefined|NaN/.test(json))
ok('normalised values are strings in the artifact view', conflict.artifacts.every(row => [...row.numbers, ...row.cells].every(item => typeof item.normalized === 'string')))

console.log(`${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
