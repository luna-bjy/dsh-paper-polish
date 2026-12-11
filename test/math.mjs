/**
 * Math inspector regression tests. Run with `node test/math.mjs`.
 *
 * A real manuscript used to make line lookup O(chars x hits): inspectMath took
 * ~81s on a 260 KB paper while every other scanner stayed under 200 ms. These
 * tests pin both halves of the fix — correct line numbers AND bounded cost.
 */
import assert from 'node:assert/strict'
import { inspectMath, inspectMathProse, collectDefinitions } from '../lib/math.js'
import { extractFormulas } from '../lib/formula.js'
import { checkRefs } from '../lib/refs.js'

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

const para = 'We evaluate the proposed method on three datasets and report the median of five seeds. Accuracy improves from 88.2% to 91.4% while latency stays under 40 ms. We use $x$ and $y$ in the model, where x denotes speed. \\cite{key1} See Figure~\\ref{fig:1}. '
const big = new Array(800).fill(para).join('\n\n')
const started = performance.now()
const bigReport = inspectMath(big, { format: 'tex', limit: 40 })
const elapsed = performance.now() - started
ok(`large manuscript scans in bounded time (${elapsed.toFixed(1)} ms for ${big.length} chars)`, elapsed < 2000, String(elapsed))
ok('large manuscript findings stay capped', bigReport.findings.length <= 40, String(bigReport.findings.length))
ok('large manuscript still reports its measurements', bigReport.stats.formulas >= 0 && bigReport.stats.units > 0, JSON.stringify(bigReport.stats).slice(0, 200))

// The shared line index also serves formula segmentation and refs. Both used to
// count newlines from byte 0 for every hit (refs 848ms, extractFormulas-dominated
// math 2.6s on a 382 KB paper); they must stay bounded and keep exact lines.
const spansStart = performance.now()
const spans = extractFormulas(big, 'tex')
const spansMs = performance.now() - spansStart
ok(`formula spans are extracted in bounded time (${spansMs.toFixed(1)} ms)`, spansMs < 1000, String(spansMs))
ok('formula span line numbers stay exact', spans.length === 1600 && spans[0].line === 1 && spans.at(-1).line === 1599,
  JSON.stringify({ count: spans.length, first: spans[0]?.line, last: spans.at(-1)?.line }))

const refsStart = performance.now()
const refs = checkRefs(big, { format: 'tex' })
const refsMs = performance.now() - refsStart
ok(`refs scan is bounded on a dense paper (${refsMs.toFixed(1)} ms)`, refsMs < 1000, String(refsMs))
ok('refs keep the exact line of a broken reference',
  refs.findings.some(row => row.kind === 'label_broken' && row.line === 1599 && row.target === 'fig:1'),
  JSON.stringify(refs.findings.slice(0, 2)))

// ---------------------------------------------------------------- math prose conventions
const proseDoc = [
  'We derive the bound. As shown in Eq. (3), the loss is bounded.',
  'Equation (4) gives the final form, and (5) is a special case.',
  '由上式可得模型收敛。',
].join('\n')
const prose = inspectMathProse(proseDoc, { format: 'tex' })
const proseKinds = report => report.findings.map(f => f.kind)
ok('mixed equation-reference styles are flagged', proseKinds(prose).includes('eq_ref_style'), JSON.stringify(prose.findings))
ok('style names are exposed', ['Eq. (n)', 'Equation (n)', 'bare (n)'].every(s => prose.stats.eqStyles.includes(s)), JSON.stringify(prose.stats.eqStyles))
ok('bare equation number is flagged', prose.findings.some(f => f.kind === 'eq_ref_style' && f.detail.includes('裸编号')), JSON.stringify(prose.findings))
ok('Chinese connective near formula is flagged', proseKinds(prose).includes('zh_connective_near_formula'), JSON.stringify(prose.findings))
ok('math prose shares exact line numbers with inspectMath', prose.findings.every(f => f.line >= 1 && f.line <= 3), JSON.stringify(prose.findings.map(f => f.line)))

const proseClean = 'We follow Eq. (1) and Eq. (2). The variable $x$ denotes speed, where x is the input.\nThus the bound follows.'
const pc = inspectMathProse(proseClean, { format: 'tex' })
ok('uniform Eq. references pass', !pc.findings.some(f => f.detail.includes('不统一')), JSON.stringify(pc.findings))
ok('defined variable is not flagged', pc.stats.undefVars === 0, JSON.stringify(pc.stats))
ok('English connective passes', !proseKinds(pc).includes('zh_connective_near_formula'), JSON.stringify(pc.findings))

const proseUndef = inspectMathProse('We compute $q = x + y$ over the set. $w$ is also used.', { format: 'tex' })
ok('undefined formula variables are flagged', proseUndef.stats.undefVars >= 1 && proseKinds(proseUndef).includes('variable_definition'), JSON.stringify(proseUndef.findings))
ok('math prose is advisory', prose.verdict === 'warn', prose.verdict)
ok('empty math prose is safe', inspectMathProse('', {}).verdict === 'clean')
ok('math prose result is lossless', JSON.stringify(JSON.parse(JSON.stringify(prose))) === JSON.stringify(prose))

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
