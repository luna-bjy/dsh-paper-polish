/**
 * Citation-sentence wording tests. Run with `node test/citation.mjs`.
 *
 * Pins the contract that a survey cited as primary empirical evidence, a
 * too-strong claim, and a past-tense "According to" statement are surfaced;
 * unknown reference types are never guessed; numeric citation keys are not
 * misread as measured values.
 */
import { inspectCitations, inferReferenceTypes, CITATION_FINDING_KINDS } from '../lib/citation.js'

let passed = 0
let failed = 0
function ok(name, condition, detail) {
  if (condition) { passed += 1; console.log(`ok   ${name}`) }
  else { failed += 1; console.log(`FAIL ${name}${detail === undefined ? '' : ` :: ${detail}`}`) }
}
const lossless = (value, name) => ok(`${name} round-trips`, JSON.stringify(JSON.parse(JSON.stringify(value))) === JSON.stringify(value))
const kinds = report => report.findings.map(f => f.kind)
const TYPES = { 3: 'review', 5: 'empirical', 7: 'empirical' }

const survey = inspectCitations('According to [3], the method proves state-of-the-art accuracy.', { referenceTypes: TYPES, format: 'txt' })
ok('survey written as empirical evidence is high severity', survey.findings.some(f => f.kind === 'survey_as_evidence' && f.severity === 'high'), JSON.stringify(survey.findings))
ok('survey-as-evidence pushes verdict to fail', survey.verdict === 'fail', survey.verdict)
ok('survey finding is actionable', survey.todos.some(t => t.includes('suggest') || t.includes('原始')), JSON.stringify(survey.todos))
ok('review citation is counted', survey.stats.reviewCitations === 1, JSON.stringify(survey.stats))

const reviewNumber = inspectCitations('A prior review [3] reports a gain of 91.4% on the benchmark.', { referenceTypes: TYPES, format: 'txt' })
ok('review with a concrete number is flagged', kinds(reviewNumber).includes('review_with_number'), JSON.stringify(reviewNumber.findings))

const noKeyError = inspectCitations('According to [3], accuracy proves high and reaches 91.4%.', { referenceTypes: TYPES, format: 'txt' })
ok('citation keys are not read as measured numbers', !kinds(noKeyError).includes('review_with_number'), JSON.stringify(noKeyError.findings) + ' / ' + noKeyError.findings.map(f=>f.kind))

const decimal = inspectCitations('A prior review [3] reports a gain of 91.4% on the benchmark.', { referenceTypes: TYPES, format: 'txt' })
ok('a decimal number keeps the sentence and its excerpt intact', kinds(decimal).includes('review_with_number') && decimal.findings[0].excerpt.includes('91.4%'), JSON.stringify(decimal.findings))

const yearOnly = inspectCitations('The survey [3] reported the trend in 2020.', { referenceTypes: TYPES, format: 'txt' })
ok('a publication year is not a measured number', !kinds(yearOnly).includes('review_with_number'), JSON.stringify(yearOnly.findings))
const locatorOnly = inspectCitations('The review [3] reported in Table 2 that methods vary.', { referenceTypes: TYPES, format: 'txt' })
ok('a table locator is not a measured number', !kinds(locatorOnly).includes('review_with_number'), JSON.stringify(locatorOnly.findings))
const sectionOnly = inspectCitations('The review [3] reported in Section 4.1 that methods vary.', { referenceTypes: TYPES, format: 'txt' })
ok('a section locator is not a measured number', !kinds(sectionOnly).includes('review_with_number'), JSON.stringify(sectionOnly.findings))

const strong = inspectCitations('According to [5], the framework establishes a new state of the art.', { referenceTypes: TYPES, format: 'txt' })
ok('strong claim under According-to is flagged', kinds(strong).includes('strong_claim_from_citation'), JSON.stringify(strong.findings))

const tense = inspectCitations('According to [5], the authors showed a strong gain.', { referenceTypes: TYPES, format: 'txt' })
ok('past tense in According-to is flagged as low', tense.findings.some(f => f.kind === 'citation_tense' && f.severity === 'low'), JSON.stringify(tense.findings))
ok('tense past/present counts are exposed', tense.stats.pastInAccording >= 1, JSON.stringify(tense.stats))

const clean = inspectCitations([
  'Lee et al. [7] report 91.4% accuracy on the held-out set.',
  'Recent surveys [3] suggest that the problem remains open.',
  'According to [5], the method shows a clear trend.',
].join(' '), { referenceTypes: TYPES, format: 'txt' })
ok('well-matched citations pass', clean.verdict === 'pass' && clean.findings.length === 0, JSON.stringify(clean.findings))

const unknown = inspectCitations('According to [99], the method proves everything.', { referenceTypes: {}, format: 'txt' })
ok('unknown type does not trigger survey-as-evidence', !kinds(unknown).includes('survey_as_evidence'), JSON.stringify(unknown.findings))

const bib = [
  '@article{smith20, title={A Review of Object Detection}, author={Smith, J.}}',
  '@inproceedings{jones19, title={Fast Single-Stage Detectors}, author={Jones, A.}}',
  '@article{lee21, title={Meta-analysis of Training Schedules}, author={Lee, K.}}',
].join('\n')
const inferred = inferReferenceTypes(bib)
ok('bib inference labels review titles', inferred.smith20 === 'review' && inferred.lee21 === 'review', JSON.stringify(inferred))
ok('bib inference leaves primary studies unknown', inferred.jones19 === 'unknown', JSON.stringify(inferred))

const limit = inspectCitations([
  'According to [3], the method proves accuracy and demonstrates speed.',
  'According to [3], the method proves accuracy and demonstrates speed.',
  'According to [3], the method proves accuracy and demonstrates speed.',
].join(' '), { referenceTypes: TYPES, format: 'txt', limit: 2 })
ok('limit caps findings and reports omitted', limit.findings.length <= 2 && limit.omitted >= 1, JSON.stringify({ n: limit.findings.length, omitted: limit.omitted }))

ok('finding kinds are registered', ['survey_as_evidence', 'strong_claim_from_citation', 'citation_tense', 'review_with_number'].every(k => CITATION_FINDING_KINDS.includes(k)))
ok('empty input is safe', inspectCitations('').verdict === 'pass')
lossless(survey, 'survey assessment')
lossless(clean, 'clean assessment')
lossless(inferReferenceTypes(''), 'empty bib inference')

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
