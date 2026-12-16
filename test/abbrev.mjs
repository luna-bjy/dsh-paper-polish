/**
 * Cross-section abbreviation consistency tests. Run with `node test/abbrev.mjs`.
 *
 * Pins the glossary-driven判定: a normal "Full Name (ACRONYM)" expansion is
 * accepted, while a listed variant spelling, a case-drifted token, and an
 * acronym that appears before its full term are each surfaced with a line.
 */
import { auditAbbreviations } from '../lib/glossary.js'

let passed = 0
let failed = 0
function ok(name, condition, detail) {
  if (condition) { passed += 1; console.log(`ok   ${name}`) }
  else { failed += 1; console.log(`FAIL ${name}${detail === undefined ? '' : ` :: ${detail}`}`) }
}
const lossless = (value, name) => ok(`${name} round-trips`, JSON.stringify(JSON.parse(JSON.stringify(value))) === JSON.stringify(value))
const kinds = r => r.findings.map(f => f.kind)

const DOC = {
  version: 2,
  entries: [
    { id: 'svm', en: 'Support Vector Machine', zh: '支持向量机', form: 'SVM', variants: ['Support Vector Machines'] },
    { id: 'cnn', en: 'Convolutional Neural Network', zh: '卷积神经网络', form: 'CNN', variants: [] },
  ],
}

const CLEAN = [
  'We train a Support Vector Machine (SVM) classifier.',
  'SVM is used throughout the experiments.',
  'We also evaluate a Convolutional Neural Network (CNN) on the same data.',
].join('\n')
const clean = auditAbbreviations(CLEAN, DOC)
ok('normal full-name expansions pass', clean.verdict === 'pass' && clean.findings.length === 0, JSON.stringify(clean.findings))

const MULTI = 'We compare Support Vector Machines with SVM on the benchmark.'
const multi = auditAbbreviations(MULTI, DOC)
ok('a listed variant spelling is reported as multi_form', kinds(multi).includes('multi_form'), JSON.stringify(multi.findings))
ok('multi_form names the preferred form', multi.findings.some(f => f.fix.includes('Support Vector Machine')), JSON.stringify(multi.findings))

const CASE = 'We train a Support Vector Machine (SVM). A Svm model is also tested.'
const drift = auditAbbreviations(CASE, DOC)
ok('case drift of the acronym is reported', kinds(drift).includes('case_drift'), JSON.stringify(drift.findings))
ok('case drift points at the drifted token', drift.findings.some(f => f.excerpt === 'Svm'), JSON.stringify(drift.findings))

const ORDER = 'Section 2\nWe use CNN on the held-out set.\nThe Convolutional Neural Network is described later.'
const order = auditAbbreviations(ORDER, DOC)
ok('acronym before its full term is reported', kinds(order).includes('first_use_order'), JSON.stringify(order.findings))
ok('line numbers are carried', order.findings.every(f => f.line >= 1 && f.line <= 3), JSON.stringify(order.findings))

const MISSING = 'We evaluate SVM and CNN on three datasets without spelling them out.'
const missing = auditAbbreviations(MISSING, DOC)
ok('undefined acronym is reported', kinds(missing).includes('missing_expansion'), JSON.stringify(missing.findings))
ok('missing expansion cites the glossary meaning', missing.findings.some(f => f.detail.includes('支持向量机') || f.detail.includes('Support Vector Machine')), JSON.stringify(missing.findings))

const many = auditAbbreviations([
  'Support Vector Machines are compared with SVM; a Svm variant is also tried.',
  'We use CNN before the Convolutional Neural Network is introduced.',
].join('\n'), DOC)
ok('multiple drift patterns coexist', new Set(kinds(many)).size >= 2, JSON.stringify(kinds(many)))
ok('findings are advisory', many.verdict === 'warn', many.verdict)
ok('stats count glossary and acronym rows', many.stats.glossaryEntries === 2 && many.stats.acronymRows === 2, JSON.stringify(many.stats))

const unrelatedParen = auditAbbreviations('We use SVM (see Table 1) in all experiments.', DOC)
ok('an unrelated parenthetical is not an expansion', kinds(unrelatedParen).includes('missing_expansion'), JSON.stringify(unrelatedParen.findings))
const expansionAfter = auditAbbreviations('We use SVM (Support Vector Machine) in all experiments.', DOC)
ok('an expansion after the acronym is accepted', expansionAfter.findings.length === 0, JSON.stringify(expansionAfter.findings))

const noDoc = auditAbbreviations('We use SVM and CNN.', { version: 2, entries: [] })
ok('empty glossary yields no findings', noDoc.findings.length === 0 && noDoc.verdict === 'pass')
ok('empty text is safe', auditAbbreviations('', DOC).verdict === 'pass')
lossless(clean, 'clean audit')
lossless(many, 'drift audit')

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
