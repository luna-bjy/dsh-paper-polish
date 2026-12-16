/**
 * English academic writing coach tests. Run with `node test/english.mjs`.
 *
 * This layer is advisory: it must find paragraph/section-level issues that the
 * grammar and GPT sentence scanners miss, stay deterministic, and never block.
 */
import assert from 'node:assert/strict'
import { assessEnglish, sectionPlan, detectSection, inspectAbstract, sectionVoice, SECTION_MOVES } from '../lib/english.js'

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

// ------------------------------------------- abstract health check
const GOOD_ABSTRACT = [
  'Object detection remains a central problem in cluttered scenes, and existing two-stage methods are too slow for real-time use.',
  'Prior work has improved accuracy but has not addressed the latency of small objects, which limits deployment on edge devices.',
  'We propose a single-stage detector with a feature pyramid, we train it on five fixed seeds, and we evaluate it on three standard benchmarks.',
  'The method uses a shared backbone and a lightweight head, and we keep the training schedule identical across all runs for a fair comparison.',
  'On COCO, our method reaches 91.4% accuracy, which is 5.6 points above the strongest baseline, and latency stays under 40 milliseconds.',
  'Accuracy improves consistently on all three datasets and the gain is significant across every seed that we measured.',
  'These results indicate that the proposed design is practical for real-time deployment, and they suggest a path for future work on small objects.',
  'The shared backbone keeps memory usage low, which matters when models run on constrained hardware.',
].join(' ')
const absGood = inspectAbstract(GOOD_ABSTRACT, { format: 'txt' })
const absIds = report => report.findings.map(f => f.id)
ok('a complete abstract passes', absGood.verdict === 'pass' && absGood.score === 100, JSON.stringify(absGood.findings))
ok('abstract extracts concrete numbers', absGood.stats.hasNumbers === true && absGood.stats.numbers.some(n => n.includes('91.4')), JSON.stringify(absGood.stats.numbers))
ok('abstract counts four moves', ['background', 'method', 'result', 'conclusion'].every(m => absGood.stats.moves[m] >= 1), JSON.stringify(absGood.stats.moves))
ok('abstract move shares sum to about one', Math.abs(Object.values(absGood.stats.moveShares).reduce((a, b) => a + b, 0) - 1) < 0.02, JSON.stringify(absGood.stats.moveShares))

const absShort = inspectAbstract('We propose a method. It works well.', { format: 'txt' })
ok('short abstract flags word_count', absIds(absShort).includes('word_count'), JSON.stringify(absIds(absShort)))
ok('abstract without numbers flags no_numbers', absIds(absShort).includes('no_numbers'), JSON.stringify(absIds(absShort)))
ok('word band is configurable', inspectAbstract(GOOD_ABSTRACT, { format: 'txt', minWords: 10, maxWords: 1000 }).stats.inRange === true)

const absNoResult = inspectAbstract([
  'Object detection is important and widely studied in recent years.',
  'However, existing methods remain slow in cluttered scenes.',
  'We propose a single-stage detector and train it on five seeds.',
  'These results indicate that the design is useful for practical use.',
].join(' '), { format: 'txt' })
ok('missing result move is flagged', absIds(absNoResult).includes('move_missing'), JSON.stringify(absNoResult.findings))

const absBgHeavy = inspectAbstract([
  'Object detection is important and widely studied in recent years.',
  'However, existing methods remain slow and prior work has not solved this.',
  'Many researchers have examined this problem from different angles over the past decade.',
  'The challenge is central because applications increasingly depend on it.',
  'Prior approaches remain limited and the problem is far from resolved.',
  'Recent work has not closed this gap, which is important for the field.',
  'We propose a detector. Accuracy reaches 91.4%. These results indicate progress.',
].join(' '), { format: 'txt' })
ok('background-heavy abstract is flagged', absIds(absBgHeavy).includes('background_heavy'), JSON.stringify(absBgHeavy.findings) + ' ' + JSON.stringify(absBgHeavy.stats.moveShares))

const absTense = inspectAbstract([
  'Object detection was important and was widely studied in recent years.',
  'We propose a detector and we train it on five seeds.',
  'Accuracy reached 91.4% on the held-out set.',
  'These results indicated a clear trend.',
].join(' '), { format: 'txt' })
ok('tense convention is measured', typeof absTense.stats.tense.background.present === 'number' && typeof absTense.stats.tense.method.past === 'number', JSON.stringify(absTense.stats.tense))
ok('abstract findings are advisory', absShort.verdict === 'warn' && absShort.todos.length > 0)
lossless(absGood, 'abstract assessment')
lossless(inspectAbstract(''), 'empty abstract')

// ------------------------------------------- section voice distribution
const VOICE_DOC = [
  '\\section{Methods}',
  'The model was trained on five seeds. The data were split by a fixed rule. All baselines were evaluated under the same setting.',
  '',
  '\\section{Discussion}',
  'It was observed that accuracy improved. It was found that latency was reduced. It was noted that the trend was stable.',
  '',
  '\\section{Conclusion}',
  'We have shown that the method works. The findings suggest a clear path forward.',
].join('\n')
const voice = sectionVoice(VOICE_DOC, { format: 'tex' })
const voiceKinds = report => report.findings.map(f => `${f.section}:${f.severity}`)
ok('voice splits into IMRaD sections', voice.sections.length === 3 && voice.sections.map(s => s.section).join(',') === 'methods,discussion,conclusion', JSON.stringify(voice.sections.map(s => s.section)))
ok('voice counts passive sentences per section', voice.sections[0].sentences >= 3 && voice.sections[0].passiveSentences >= 3, JSON.stringify(voice.sections[0]))
ok('methods section has a higher comfort line', voice.sections.find(s => s.section === 'methods').comfort > voice.sections.find(s => s.section === 'discussion').comfort, JSON.stringify(voice.sections))
ok('passive discussion is flagged', voice.findings.some(f => f.section === 'discussion'), JSON.stringify(voiceKinds(voice)))
ok('discussion flag is medium, methods is low', voice.findings.some(f => f.section === 'discussion' && f.severity === 'medium') && voice.findings.some(f => f.section === 'methods' && f.severity === 'low'), JSON.stringify(voiceKinds(voice)))
ok('active conclusion is not flagged', !voice.findings.some(f => f.section === 'conclusion'), JSON.stringify(voiceKinds(voice)))
ok('voice fix is actionable', voice.findings.some(f => f.fix.includes('we observed') || f.fix.includes('we measured')), JSON.stringify(voice.findings.map(f => f.fix)))

const ACTIVE_MD = '# Discussion\nWe observed a clear trend. Our results show a stable gain. The data support our claim.\n\n# Methods\nWe trained five seeds. We evaluated every baseline.'
const activeVoice = sectionVoice(ACTIVE_MD, { format: 'md' })
ok('markdown headings are split too', activeVoice.sections.length === 2 && activeVoice.sections[0].section === 'discussion', JSON.stringify(activeVoice.sections.map(s => s.heading)))
ok('active prose across sections passes', activeVoice.verdict === 'pass' && activeVoice.findings.length === 0, JSON.stringify(activeVoice.findings))
ok('voice is advisory', voice.verdict === 'warn', voice.verdict)
lossless(voice, 'section voice')
lossless(sectionVoice('', {}), 'empty voice')

// ------------------------------------------- decimal-safe sentence splitting
const SIX_DECIMALS = Array.from({ length: 6 }, (_, i) => `Model ${i + 1} reaches 91.${i + 1}% accuracy on the benchmark.`).join(' ')
const decimalAssess = assessEnglish(SIX_DECIMALS, { format: 'txt' })
ok('decimals do not double the sentence count', decimalAssess.stats.sentences === 6, JSON.stringify(decimalAssess.stats))
ok('a decimal does not create a phantom opening_repeat', decimalAssess.hotspots.filter(h => h.kind === 'opening_repeat').length === 1, JSON.stringify(decimalAssess.hotspots.map(h => [h.kind, h.detail])))

const DECIMAL_ABSTRACT = [
  'Deep learning has become central to medical imaging.',
  'However, existing methods remain limited.',
  'We propose a detector and train it on five seeds.',
  'Accuracy reaches 91.4% on the held-out set.',
  'These results indicate practical value.',
].join(' ')
const decimalAbstract = inspectAbstract(DECIMAL_ABSTRACT, { format: 'txt', minWords: 10, maxWords: 200 })
ok('a decimal result sentence stays one move', decimalAbstract.stats.sentences === 5 && decimalAbstract.stats.moves.method === 1 && decimalAbstract.stats.moves.result === 1, JSON.stringify(decimalAbstract.stats.moves))
ok('decimal abstract is not missing its method move', !decimalAbstract.findings.some(f => f.id === 'move_missing'), JSON.stringify(decimalAbstract.findings.map(f => f.id)))

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
