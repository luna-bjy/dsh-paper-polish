/**
 * Cross-paragraph template tests, including the adversarial pair that matters most:
 * a machine-shaped text must be caught and a genuinely varied human text must not.
 * Run with `node test/discourse.mjs`.
 */
import assert from 'node:assert/strict'
import { scanDiscourse, renderDiscourse, discourseBlock, paragraphsOf, skeletonOf } from '../lib/discourse.js'

let passed = 0
let failed = 0
const ok = (name, cond, extra) => {
  if (cond) { passed += 1; return }
  failed += 1
  console.log(`FAIL ${name}${extra ? ` :: ${extra}` : ''}`)
}

const join = blocks => blocks.join('\n\n')

/* ① eight paragraphs, identical closer, every one opened by a bridge word. */
const TEMPLATE = join([
  'However, the sensor array was calibrated against a reference unit, which underscores the reliability of the setup.',
  'However, the reaction was repeated in three flasks under the same conditions, which underscores the reliability of the setup.',
  'However, the residuals were examined across the full frequency band, which underscores the reliability of the setup.',
  'However, the training split was shuffled before each epoch, which underscores the reliability of the setup.',
  'However, the field campaign ran for eleven consecutive days, which underscores the reliability of the setup.',
  'However, the numerical grid was refined until the error stabilised, which underscores the reliability of the setup.',
  'However, the questionnaire was returned by 214 respondents, which underscores the reliability of the setup.',
  'However, the control group received the identical protocol, which underscores the reliability of the setup.',
])
const templated = scanDiscourse(TEMPLATE, { format: 'txt' })
ok('a uniform closer is detected', templated.rows.some(row => row.rule === 'closer-monotony'), JSON.stringify(templated.rows.map(row => row.rule)))
ok('bridge spam is detected', templated.rows.some(row => row.rule === 'transition-spam'))
ok('a repeated tail hedge is named', templated.rows.some(row => row.rule === 'tail-hedge-repetition'))
ok('the verdict is not clean', templated.verdict !== 'clean', templated.verdict)
ok('the score rises with the pattern', templated.score >= 40, String(templated.score))
ok('rows carry positions', templated.rows.every(row => Array.isArray(row.paragraphs) && row.paragraphs.length >= 2 && row.paragraphs.every(index => index >= 1)))
ok('every row states a fix and a confidence', templated.rows.every(row => row.fix.length > 4 && ['observed', 'derived', 'inferred'].includes(row.confidence)))

/* ② eight genuinely uneven human paragraphs: mixed openers, mixed closers, mixed sizes. */
const HUMAN = join([
  'We began with a single beaker and no plan.',
  'The first twelve runs produced nothing usable; the conductivity drifted every time the room temperature changed by two degrees, so the whole bench was rebuilt over a weekend, and only then did the numbers start agreeing with themselves.',
  'Calibration came later than it should have. Once we admitted the reference cell was five months out of date, three weeks of data were thrown away.',
  'What surprised us was the noise floor. It sat two orders of magnitude above the datasheet claim, and no amount of shielding moved it; the culprit turned out to be the pump downstairs.',
  'Statistics were kept deliberately simple. A Welch test, an effect size, and the raw table in the appendix. We resisted the temptation to fit a model to eleven points.',
  'The sample was small. That is the main weakness here, and any reader who wants to generalise past this plant should not.',
  'One measurement, at 4.2 in the log, remains unexplained.',
  'We thank the workshop crew for fabricating the holder, and the two reviewers who insisted on the effect size.',
])
const human = scanDiscourse(HUMAN, { format: 'txt' })
ok('a varied text is judged clean', human.rows.filter(row => row.severity !== 'low').length === 0, JSON.stringify(human.rows.map(row => `${row.rule}:${row.severity}`)))
ok('clean means a clean verdict', human.verdict === 'clean' && human.score === 0, `${human.verdict}/${human.score}`)
ok('no phantom positions are invented', human.rows.length === 0 || human.rows.every(row => row.paragraphs.length > 0))

/* ③ too short to claim anything about distributions. */
const tiny = scanDiscourse('However, the first paragraph ends this way.\n\nHowever, the second paragraph ends this way.', { format: 'txt' })
ok('a two-paragraph input never reports high', tiny.rows.every(row => row.severity !== 'high'), JSON.stringify(tiny.rows))
ok('a short input discloses why it is unsure', tiny.limitations.length >= 1, JSON.stringify(tiny.limitations))

/* ④ heavy maths must not pollute the structural signatures. */
const MATH = join([
  'Let $x_i \\in \\mathbb{R}^d$ denote the latent state, with $\\|x_i\\| \\le 1$ for all $i$. The map $f_\\theta$ is trained by minimising $L(\\theta)=\\sum_i \\|f_\\theta(x_i)-y_i\\|^2$, however stability is not guaranteed.',
  'Consider the operator $T$ on $C([0,1])$ defined by $Tg(t)=\\int_0^t g(s)ds$. Its spectrum is trivial, however the iteration still converges at rate $O(n^{-1/2})$ in the tested regime.',
  'Set $\\alpha=0.7$ and $\\beta=2$; the bound $\\|u\\|_{H^1}\\le C\\|f\\|_{L^2}$ then follows, however the constant $C$ grows with the domain diameter.',
  'For each $k\\le K$ we solve $A_k z=b$ with $\\kappa(A_k)\\approx 10^{6}$, however the residual stalls below $10^{-4}$, so the schedule was cut at $k=6$.',
  'The empirical risk $\\hat R_n$ satisfies $\\hat R_n \\le R + \\sqrt{\\log n / n}$, however this is vacuous for $n<40$ in our setting.',
  'Finally $\\partial_t u + u\\,\\partial_x u = 0$ develops a shock at $t=1/\\min(-u_0\')$, however the scheme remains monotone under the stated CFL bound.',
])
const maths = scanDiscourse(MATH, { format: 'tex' })
ok('maths-heavy prose still parses into paragraphs', paragraphsOf(MATH, 'tex').length >= 5, String(paragraphsOf(MATH, 'tex').length))
ok('formulas are masked out of the skeletons', !skeletonOf('$\\|x\\| \\le 1$ however it works, as shown.').includes('x\\|'), skeletonOf('$\\|x\\| \\le 1$ however it works, as shown.'))
ok('a maths passage is not automatically templated', maths.rows.filter(row => row.severity === 'high').length === 0, JSON.stringify(maths.rows.map(row => `${row.rule}:${row.severity}`)))

/* ⑤ the same content reworded in neighbouring paragraphs. */
const LOOP = join([
  'The catalyst achieves 92% conversion at 350 K under a nitrogen atmosphere, and the selectivity toward the desired product remains above 88% over six cycles.',
  'At 350 K in nitrogen, the catalyst reaches 92% conversion with selectivity above 88% across six cycles, showing stable performance.',
  'We also measured the inlet pressure, which varied between 1.0 and 1.2 bar during the campaign.',
  'Nothing else in the reactor changed between runs, so the drift cannot be blamed on the feed.',
  'Temperature control was manual for the first ten experiments and automatic afterwards.',
])
const loops = scanDiscourse(LOOP, { format: 'txt' })
ok('a paraphrase loop between neighbours is flagged', loops.rows.some(row => row.rule === 'loop-paraphrase'), JSON.stringify(loops.rows.map(row => row.rule)))
ok('the loop message stays about wording', loops.rows.filter(row => row.rule === 'loop-paraphrase').every(row => !/抄袭|plagiar/i.test(row.message)))

/* rendering and prompt injection */
ok('rendering names the verdict in Chinese', renderDiscourse(templated, 't.txt').includes('模板'))
ok('rendering lists the rules', renderDiscourse(templated).includes('closer-monotony'))
ok('an empty finding list yields no injection text', discourseBlock(human) === '')
ok('the injection block carries the constraints', discourseBlock(templated).includes('必须打破') && discourseBlock(templated).includes('不要为了打散模式'))

/* robustness */
for (const [label, input] of [['empty', ''], ['whitespace', '   \n\n  '], ['heading-only', '\\section{Only}\n'], ['huge single block', 'word '.repeat(900)]]) {
  const result = scanDiscourse(input, { format: 'tex' })
  ok(`${label} input does not crash`, result.ok === true && Array.isArray(result.rows), label)
}
const shape = JSON.stringify(templated)
ok('the result survives a JSON round trip', JSON.stringify(JSON.parse(shape)) === shape)
ok('no undefined or NaN leaks out', !/undefined|NaN|Infinity/.test(shape))
ok('score stays inside 0-100', templated.score >= 0 && templated.score <= 100 && Number.isInteger(templated.score))
ok('a stricter project limit tightens the call', (() => {
  const strict = scanDiscourse(HUMAN, { format: 'txt', limits: { closerShare: 0.1, transitionShare: 0.1, rhythmCv: 0.9 } })
  return strict.rows.length > 0
})())

console.log(`${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
