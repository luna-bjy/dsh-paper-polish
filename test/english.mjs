/**
 * English academic writing coach tests. Run with `node test/english.mjs`.
 *
 * This layer is advisory: it must find paragraph/section-level issues that the
 * grammar and GPT sentence scanners miss, stay deterministic, and never block.
 */
import assert from 'node:assert/strict'
import { assessEnglish, sectionPlan, detectSection, SECTION_MOVES } from '../lib/english.js'

let passed = 0
let failed = 0
function ok(name, condition, detail) {
  if (condition) { passed += 1; console.log(`ok   ${name}`) }
  else { failed += 1; console.log(`FAIL ${name}${detail === undefined ? '' : ` :: ${detail}`}`) }
}
const kinds = report => report.hotspots.map(row => row.kind)
const lossless = (value, name) => ok(`${name} round-trips`, JSON.stringify(JSON.parse(JSON.stringify(value))) === JSON.stringify(value))

const CLEAN = 'We evaluate the model on three datasets. Each run uses the same split, and the reported numbers are the median of five seeds. Two annotators labelled every example, and disagreements were resolved by discussion.'

const clean = assessEnglish(CLEAN, { format: 'txt' })
ok('clean prose passes', clean.verdict === 'pass' && clean.score === 100, JSON.stringify(clean))
ok('clean prose has no todos', clean.todos.length === 0, JSON.stringify(clean.todos))
ok('empty input is safe', assessEnglish('').verdict === 'pass')

const repeated = [
  'We use three datasets.',
  'We use the same split.',
  'We use five seeds.',
  'We use accuracy as the metric.',
  'We use latency as the second metric.',
].join(' ')
const rep = assessEnglish(repeated, { format: 'txt' })
ok('repeated sentence openings are flagged', kinds(rep).includes('opening_repeat'), JSON.stringify(kinds(rep)))
ok('opening advice is actionable', rep.todos.some(row => row.includes('主语') || row.includes('前置')), JSON.stringify(rep.todos))

const uniform = 'Accuracy improves. Latency decreases. Memory drops. Training stabilizes. Inference accelerates. Results generalize. Baselines weaken. Errors vanish.'
const uni = assessEnglish(uniform, { format: 'txt' })
ok('uniform sentence rhythm is flagged', kinds(uni).includes('length_uniform'), JSON.stringify(kinds(uni)))

const nominal = new Array(20).fill('The evaluation and implementation of the optimization require measurement, validation, computation, interpretation, and representation.').join(' ')
const nom = assessEnglish(nominal, { format: 'txt' })
ok('dense nominalisation is flagged', kinds(nom).includes('nominalisation'), JSON.stringify(kinds(nom)))
ok('nominalisation density is measured', nom.stats.nominalisationPer100 > 8, String(nom.stats.nominalisationPer100))

const acronym = assessEnglish('We train on a graph.\nWe evaluate using SVM on the same graph.', { format: 'txt' })
ok('unexpanded acronym is flagged with its line', acronym.hotspots.some(row => row.kind === 'acronym_unexpanded' && row.line === 2), JSON.stringify(acronym.hotspots))
const expanded = assessEnglish('We evaluate using Support Vector Machines (SVM) on the same graph.', { format: 'txt' })
ok('expanded acronym is not flagged', !kinds(expanded).includes('acronym_unexpanded'), JSON.stringify(kinds(expanded)))

const drift = [
  'Accuracy improves on the held-out benchmark.',
  'Latency decreases under the same setting.',
  'Memory usage remains stable.',
  'Training converges within ten epochs.',
  'Inference costs stay low.',
].join(' ')
ok('paragraph drift is flagged', kinds(assessEnglish(drift, { format: 'txt' })).includes('paragraph_drift'), JSON.stringify(kinds(assessEnglish(drift, { format: 'txt' }))))

const intro = '\\section{Introduction}\nWe propose a method.'
ok('section is detected from a heading', detectSection(intro) === 'introduction', String(detectSection(intro)))
const moves = assessEnglish(intro, { format: 'tex' })
ok('missing IMRaD moves are flagged', kinds(moves).includes('move_missing'), JSON.stringify(kinds(moves)))
ok('move advice carries an English starter', moves.todos.some(row => row.startsWith('可起句：')), JSON.stringify(moves.todos))
ok('explicit section overrides detection', assessEnglish(intro, { format: 'tex', section: 'results' }).section === 'results')

const METHODS_MIXED = '\\section{Methods}\nWe trained the model on five seeds. We use the same split for every dataset. The setup is fixed across runs. We evaluated all baselines under this setting.'
const methodsMixed = assessEnglish(METHODS_MIXED, { format: 'tex' })
ok('mixed tense in Methods is flagged', kinds(methodsMixed).includes('tense_mixed'), JSON.stringify(kinds(methodsMixed)))
ok('tense advice names the convention', methodsMixed.todos.some(row => row.includes('过去时')), JSON.stringify(methodsMixed.todos))
ok('tense counts are exposed', methodsMixed.stats.tense?.present === 2 && methodsMixed.stats.tense?.past === 2, JSON.stringify(methodsMixed.stats.tense))
const METHODS_PAST = '\\section{Methods}\nWe trained the model on five seeds. We evaluated every baseline under the same split.'
ok('consistent past tense in Methods passes', !kinds(assessEnglish(METHODS_PAST, { format: 'tex' })).includes('tense_mixed'))

const RESULTS_DEICTIC = '\\section{Results}\nAccuracy improved from 70 to 81. Table 1 shows the per-class scores. Latency decreased by 12 percent. These results indicate a clear trend.'
ok('deictic present in Results is not flagged', !kinds(assessEnglish(RESULTS_DEICTIC, { format: 'tex' })).includes('tense_mixed'))
const RESULTS_MIXED = '\\section{Results}\nAccuracy improved from 70 to 81. Latency decreases under the same setting. Memory usage dropped as well. Our method improves accuracy on all seeds.'
ok('unmotivated tense swing in Results is flagged', kinds(assessEnglish(RESULTS_MIXED, { format: 'tex' })).includes('tense_mixed'))
ok('tense check stays advisory', assessEnglish(RESULTS_MIXED, { format: 'tex' }).verdict === 'warn')

const COHERENT = 'The model was trained on five seeds. The same split was used for every dataset.\n\nHowever, latency remained high in the first setting. This pattern was stable across runs.'
ok('transitioned paragraphs pass cohesion', !kinds(assessEnglish(COHERENT, { format: 'txt' })).includes('paragraph_cohesion'))
const DISCONNECTED = 'The model was trained on five seeds. The same split was used for every dataset.\n\nAccuracy rose on the held-out benchmark. Memory usage dropped under load.'
const disconnected = assessEnglish(DISCONNECTED, { format: 'txt' })
ok('unconnected paragraphs are flagged', kinds(disconnected).includes('paragraph_cohesion'), JSON.stringify(kinds(disconnected)))
ok('cohesion finding points at the second paragraph', disconnected.hotspots.some(row => row.kind === 'paragraph_cohesion' && row.line === 3), JSON.stringify(disconnected.hotspots))
ok('cohesion advice is actionable', disconnected.todos.some(row => row.includes('However') || row.includes('承接')), JSON.stringify(disconnected.todos))
ok('cohesion checks are counted', disconnected.stats.cohesionChecked === 1, JSON.stringify(disconnected.stats))
lossless(disconnected, 'cohesion assessment')

const plan = sectionPlan('abstract')
ok('plan returns ordered moves with stems', plan.moves.length === 5 && plan.moves[0].id === 'context' && plan.moves[0].stems[0].length > 10, JSON.stringify(plan))
ok('every known section has a plan', Object.keys(SECTION_MOVES).every(id => sectionPlan(id).moves.length >= 3))
ok('unknown section degrades safely', sectionPlan('nope').moves.length === 0 && sectionPlan('nope').note.includes('未知'))

const capped = assessEnglish(repeated, { format: 'txt', limit: 1 })
ok('limit caps hotspots', capped.hotspots.length <= 1 && capped.stats.omitted >= 1, JSON.stringify(capped.stats))
lossless(rep, 'assessment')

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
