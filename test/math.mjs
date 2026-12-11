/**
 * Math inspector regression tests. Run with `node test/math.mjs`.
 *
 * A real manuscript used to make line lookup O(chars x hits): inspectMath took
 * ~81s on a 260 KB paper while every other scanner stayed under 200 ms. These
 * tests pin both halves of the fix — correct line numbers AND bounded cost.
 */
import assert from 'node:assert/strict'
import { inspectMath, collectDefinitions } from '../lib/math.js'

let passed = 0
let failed = 0
function ok(name, condition, detail) {
  if (condition) { passed += 1; console.log(`ok   ${name}`) }
  else { failed += 1; console.log(`FAIL ${name}${detail === undefined ? '' : ` :: ${detail}`}`) }
}

const source = [
  '\\section{方法}',
  'We use $x$ and $y$ in the model.',
  '其中 x 表示速度，y 表示流量。',
  'See \\ref{fig:missing}.',
  '\\begin{equation}',
  'z = x + y',
  '\\end{equation}',
].join('\n')

const report = inspectMath(source, { format: 'tex' })
const broken = report.findings.find(row => row.kind === 'ref_broken')
const undef = report.findings.find(row => row.kind === 'symbol_undefined' && row.symbol === 'z')

ok('broken reference keeps its exact line', broken?.line === 4, JSON.stringify(broken))
ok('undefined symbol in a display formula keeps its exact line', undef?.line === 6, JSON.stringify(undef))
ok('a definition sentence is still recognised without an explicit line map',
  collectDefinitions('其中 x 表示速度').get('x')?.[0]?.line === 1,
  JSON.stringify([...collectDefinitions('其中 x 表示速度').entries()]))
ok('math result is lossless JSON', JSON.stringify(JSON.parse(JSON.stringify(report))) === JSON.stringify(report))

const para = 'We evaluate the proposed method on three datasets and report the median of five seeds. Accuracy improves from 88.2% to 91.4% while latency stays under 40 ms. \\cite{key1} See Figure~\\ref{fig:1}. '
const big = new Array(800).fill(para).join('\n\n')
const started = performance.now()
const bigReport = inspectMath(big, { format: 'tex', limit: 40 })
const elapsed = performance.now() - started
ok(`large manuscript scans in bounded time (${elapsed.toFixed(1)} ms for ${big.length} chars)`, elapsed < 2000, String(elapsed))
ok('large manuscript findings stay capped', bigReport.findings.length <= 40, String(bigReport.findings.length))
ok('large manuscript still reports its measurements', bigReport.stats.formulas >= 0 && bigReport.stats.units > 0, JSON.stringify(bigReport.stats).slice(0, 200))

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
