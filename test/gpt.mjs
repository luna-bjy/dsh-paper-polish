/**
 * GPT-syntax fingerprint tests. Run with `node test/gpt.mjs`.
 *
 * The whole point of lib/gpt.js is that it scores *construction*, not vocabulary:
 * a passage packed with "delve/leverage" but built like a human must not outrank
 * a plain-vocabulary passage written in unmistakable GPT cadence. These tests fix
 * that contract and guard the safe-edit planner against the masked-offset trap.
 */

import { gptSignature, gptPrescribe, planSafeEdits, safeEditCount, GPT_SYNTAX, GPT_SAFE_REDUNDANCIES, GPT_SAFE_FRAMERS, GPT_TELL_SUMMARY, GPT_CHAT, GPT_ACADEMIC } from '../lib/gpt.js'
import { readability } from '../lib/text.js'

let passed = 0
let failed = 0
function ok(name, condition, detail) {
  if (condition) { passed += 1; console.log(`ok   ${name}`) }
  else { failed += 1; console.log(`FAIL ${name}${detail === undefined ? '' : ` :: ${detail}`}`) }
}
function lossless(value, name) {
  ok(`${name} round-trips`, JSON.stringify(JSON.parse(JSON.stringify(value))) === JSON.stringify(value))
}

const GPT = [
  "In today's fast-paced world, it is important to note that this study demonstrates how AI — a cutting-edge, robust, and scalable technology — can transform learning.",
  'Moreover, by leveraging deep neural networks, we unlock the potential of personalised tutoring, thereby enhancing outcomes for every learner.',
  'This is not just a tool, but a revolution in pedagogy. Whether you are a teacher or a student, the implications are profound.',
  'Not only does it improve efficiency, but it also fosters engagement. It is a testament to careful engineering.',
  'But why does this matter? The answer is simple: it empowers learners, improves retention, and streamlines workflows.',
  'In the realm of modern education, this plays a pivotal role, from classrooms to boardrooms, ensuring that no one is left behind.',
].join(' ')

// Plain, human-ish academic prose: short declarative sentences, numbers, hedging,
// none of the rhetorical scaffolding a model reaches for.
const HUMAN = [
  'We tested an adaptive tutoring model on three courses (n=412 students).',
  'Accuracy rose from 61.2% to 74.8% over the spring term, with the largest gains on problem sets students had already failed twice.',
  'Two courses showed no measurable change; we think the baseline was already near the task ceiling.',
  'Teachers reported that feedback arrived too late to use mid-semester, so we moved scoring to a weekly cadence.',
  'That cut the reporting lag from 19 days to 4.',
].join(' ')

const sigG = gptSignature(GPT)
const sigH = gptSignature(HUMAN)

ok('signature object is lossless JSON', JSON.stringify(JSON.parse(JSON.stringify(sigG))) === JSON.stringify(sigG))
ok('GPT passage scores high', sigG.score >= 50, `score=${sigG.score} verdict=${sigG.verdict}`)
ok('GPT verdict is high', sigG.verdict === 'high', sigG.verdict)
ok('human passage scores low', sigH.score <= 25, `score=${sigH.score} verdict=${sigH.verdict}`)
ok('GPT clearly out-scores human by structure', sigG.score - sigH.score >= 25, `${sigG.score} vs ${sigH.score}`)
ok('density is a number', Number.isFinite(sigG.density) && sigG.density > 1, String(sigG.density))

const ids = new Set(sigG.signals.map(s => s.id))
for (const want of ['emdash', 'neg_contrast', 'not_only', 'participle_tail', 'testament', 'realm', 'plays_role', 'abstract_subject', 'rhetorical_selfanswer', 'adjective_pile']) {
  ok(`detects ${want}`, ids.has(want), [...ids].join(','))
}
ok('no signals false-fire on human prose', sigH.signals.filter(s => s.count > 0 && ['emdash', 'testament', 'realm', 'plays_role'].includes(s.id)).length === 0,
  JSON.stringify(sigH.signals.map(s => s.id)))

ok('em dash is counted from raw text', sigG.stats.emDashes >= 2, String(sigG.stats.emDashes))
ok('rows carry a line number', sigG.rows.every(r => Number.isInteger(r.line) && r.line >= 1))
ok('rows sorted by descending risk', sigG.rows.slice(0, -1).every((r, i) => r.risk >= sigG.rows[i + 1].risk))

// ---------------------------------------------------------------- prescribe
const presc = gptPrescribe(GPT)
ok('prescribe is lossless', JSON.stringify(JSON.parse(JSON.stringify(presc))) === JSON.stringify(presc))
ok('prescribe returns items', presc.items.length >= 6, String(presc.items.length))
ok('every item has an actionable move', presc.items.every(i => i.move && i.issue && i.severity))
ok('every item carries the why', presc.items.every(i => typeof i.why === 'string' && i.why.length > 4))
ok('items sorted by severity', presc.items.slice(0, -1).every((i, k) => ['high', 'medium', 'low'].indexOf(i.severity) <= ['high', 'medium', 'low'].indexOf(presc.items[k + 1].severity)))
const humanPlan = gptPrescribe(HUMAN)
ok('human prose triggers no academic co-occurrence signature', humanPlan.families?.academic?.cluster !== true, JSON.stringify(humanPlan.families))
ok('human prose has no HIGH GPT prescriptions', !humanPlan.items.some(i => i.severity === 'high'), JSON.stringify(humanPlan.items.map(i => [i.id, i.severity])))
ok('safeAutoCount is a non-negative int', Number.isInteger(presc.safeAutoCount) && presc.safeAutoCount >= 0)

// ---------------------------------------------------------------- safe edits
const emOnly = 'The model — trained on 40k samples — reached 88.1% accuracy across three sites.'
const safeN = safeEditCount(emOnly)
ok('em dash alone counts as a safe edit', safeN >= 2, String(safeN))

const plan = planSafeEdits(GPT)
ok('plan includes the em-dash rule first', plan.inline[0].re.source === EMDASH_SOURCE(), 'inline[0]')
ok('plan framers strips leading framing clauses', plan.framers.length >= 1, String(plan.framers.length))
ok('framers never eat the whole sentence', plan.framers.every(f => f.after.replace(/[^\p{L}\p{N}]/gu, '').length >= 6),
  JSON.stringify(plan.framers.map(f => f.after)))
ok('redundancy rules cover tautology pairs', GPT_SAFE_REDUNDANCIES.some(r => r.re.test('each and every') || r.re.source.includes('each and every')))
ok('framer regexes are anchored to sentence start', GPT_SAFE_FRAMERS.every(f => f.re.source.startsWith('^')))
ok('GPT_TELL_SUMMARY mirrors the table', GPT_TELL_SUMMARY.length >= GPT_SYNTAX.length && GPT_TELL_SUMMARY.every(t => t.id && t.move && t.why))
ok('academic tells are part of the summary table', GPT_TELL_SUMMARY.some(t => t.family === 'academic'))

// every inline rule must be a real global regex the caller can reuse
ok('all inline redundancy rules are global', GPT_SAFE_REDUNDANCIES.every(r => r.re.flags.includes('g')))

// ---------------------------------------------------------------- empty & edges
ok('empty text scores zero', gptSignature('').score === 0 && gptSignature('').verdict === 'clean')
ok('null-ish input does not throw', (() => { try { gptSignature(null); return true } catch { return false } })())
ok('chinese tricolon and bujin caught', gptSignature('无论是教师还是学生，都能从中获益。这不仅提高了效率，而且增强了参与度。').signals.some(s => s.id === 'zh_wulun' || s.id === 'zh_bujin'))
lossless(gptSignature('hello world'), 'signature')
lossless(gptPrescribe('hello world'), 'prescribe')

// ------------------------------------------- real academic-GPT fixture
// Quoted (lightly condensed) from a genuine model-written MCM summary sheet. A
// marketing-only detector scored this paper 0/100; the academic family is what catches it.
const REAL = "We report the conditional distribution and never a vote count. The concentration is estimated rather than assumed. That narrowing is not measurement of individual support; it is the prior asserting near-equality. The comparison is conditional sensitivity rather than prediction, and the quantiles are prior dependent, not identified bounds. Only relative shares can be identified; absolute counts cannot. Compatibility is 100% by construction."
const sigR = gptSignature(REAL)
const idsR = new Set(sigR.signals.map(s => s.id))
ok('real GPT: trailing ", not Y" detected', idsR.has('trailing_not'), [...idsR].join(','))
ok('real GPT: antithesis pivot detected', idsR.has('antithesis_pivot'))
ok('real GPT: rather-than detected', idsR.has('rather_than'))
ok('real GPT: and-never detected', idsR.has('and_never'))
ok('real GPT: by-construction detected', idsR.has('by_construction'))
ok('real GPT no longer invisible to the detector', sigR.score >= 25, `score=${sigR.score}`)
ok('academic family tallied separately from marketing', sigR.families.academic.hits >= 4 && sigR.families.marketing.hits <= sigR.families.academic.hits,
  JSON.stringify(sigR.families))
const famR = gptPrescribe(REAL)
ok('academic co-occurrence signature fires on the real paper', famR.families.academic.cluster === true, JSON.stringify(famR.families))
ok('academic tells are prescribed (not auto-deleted), safe count stays small', famR.safeAutoCount <= 2, String(famR.safeAutoCount))

// ------------------------------------------- chat-leakage family (Wikipedia / blader)
const CHATY = "Great question! Let's dive in. It is important to note that this matters. As of my last training update, not much is publicly available. Some might say it's risky, but I'm not saying that. The table below compares the options. I hope this helps!"
const sigC = gptSignature(CHATY)
const idsC = new Set(sigC.signals.map(s => s.id))
ok('chat: chatbot residue detected', idsC.has('chatbot_residue'), [...idsC].join(','))
ok('chat: knowledge disclaimer detected', idsC.has('knowledge_disclaimer'))
ok('chat: stock shell detected', idsC.has('stock_shell'))
ok('chat: meta-document detected', idsC.has('meta_document'))
ok('chat: strawman argue detected', idsC.has('strawman_argue'))
ok('chat leakage scores high (near-proof tells)', sigC.score >= 50 && sigC.verdict === 'high', `${sigC.score} ${sigC.verdict}`)
ok('chat smoking flag set', sigC.families.chat.smoking === true)
ok('human prose has no chat-family hits', gptSignature(HUMAN).families.chat.hits === 0)

// ------------------------------------------- readability battery
const read = readability(HUMAN.split('. ').map((x, i, a) => ({ text: i < a.length - 1 ? x + '.' : x, kind: 'sentence' })))
const readDense = readability([{ text: 'The organisation implemented a fundamental restructuring of its computational methodology, utilising sophisticated algorithmic methodologies to optimise performance characteristics.', kind: 'sentence' }, { text: 'Comprehensive characterisation demonstrated the effectiveness of the aforementioned methodological framework.', kind: 'sentence' }])
ok('readability returns all indices', read === null || (Number.isFinite(read.fkGrade) && Number.isFinite(read.gunningFog) && Number.isFinite(read.smog) && Number.isFinite(read.ari) && Number.isFinite(read.readingEase)), JSON.stringify(read))
ok('dense academic prose scores a higher grade than plain prose', readDense === null || readDense.fkGrade > 12 || readDense.gunningFog > 14, JSON.stringify(readDense))
lossless(readDense ?? {}, 'readability')



function EMDASH_SOURCE() { return String.raw`\s[—–]\s` }

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)
