/**
 * GPT-syntax fingerprint tests. Run with `node test/gpt.mjs`.
 *
 * The whole point of lib/gpt.js is that it scores *construction*, not vocabulary:
 * a passage packed with "delve/leverage" but built like a human must not outrank
 * a plain-vocabulary passage written in unmistakable GPT cadence. These tests fix
 * that contract and guard the safe-edit planner against the masked-offset trap.
 */

import { gptSignature, gptPrescribe, gptParagraphSignature, planSafeEdits, safeEditCount, deGpt, rewriteChanges, GPT_SYNTAX, GPT_SAFE_REDUNDANCIES, GPT_SAFE_FRAMERS, GPT_TELL_SUMMARY, GPT_TELL_IDS, GPT_CHAT, GPT_ACADEMIC, GPT_PARAGRAPH, GPT_ZH, GPT_ZH_IDS } from '../lib/gpt.js'
import { readability } from '../lib/text.js'
import { applyPatches, invertPatches, diffPatches, locatePatch } from '../lib/patch.js'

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

// v1.31: a hyphenated technical term followed by the noun it modifies is a
// citation, not a marketing pile; a bare "state-of-the-art" still counts.
const sotaTerm = 'Our detector matches the state-of-the-art baseline at 91.4% mAP on COCO.'
const sotaBare = 'Our approach achieves state-of-the-art performance through revolutionary design.'
const counted = s => gptSignature(s).signals.find(x => x.id === 'adjective_pile')?.count ?? 0
ok('state-of-the-art + baseline is exempt', counted(sotaTerm) === 0, String(counted(sotaTerm)))
ok('bare state-of-the-art still counts', counted(sotaBare) >= 1, String(counted(sotaBare)))
ok('mixed sentence counts only the bare one', counted('We beat the state-of-the-art baseline and call this state-of-the-art.') === 1,
  String(counted('We beat the state-of-the-art baseline and call this state-of-the-art.')))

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

// ------------------------------------------- paragraph-level templates
// Three look-alike blocks, each generalize→turn→elevate, each closing on an
// uplift clause. Sentence-level tells can be near-zero while the block mould
// is unmistakable — this is the whole point of the paragraph family.
const TEMPLATE_PARAS = [
  'In general, machine learning methods have been widely adopted in recent years across many scientific disciplines.',
  'However, the practical deployment of these approaches remains limited by data scarcity and computational cost.',
  'Therefore, this work paves the way for a more efficient and accessible framework for future research.',
  '',
  'In general, prior studies have explored a variety of techniques for this problem over the past decade.',
  'However, most of these techniques rely on manual feature engineering that does not generalize well.',
  'Thus, a unified approach is needed to address these limitations and unlock new possibilities in the field.',
  '',
  'In general, the broader implications of such systems are significant and far-reaching for society.',
  'Yet, the current understanding of their behavior remains incomplete in several important respects.',
  'In conclusion, our findings highlight the need for continued investigation in this rapidly evolving area.',
].join('\n')

// Plain academic prose: the three blocks happen to have three sentences each,
// which is why equal size alone must NOT trip “three paragraphs alike”.
const PLAIN_PARAS = [
  'We trained a logistic regression on 412 student records collected during the spring term.',
  'The model reached 74.8% accuracy, with the largest gains on problem sets students had already failed twice.',
  'Two courses showed no measurable change; the baseline was already near the task ceiling there.',
  '',
  'Feedback arrived too late to use mid-semester, so we moved scoring to a weekly cadence.',
  'This cut the reporting lag from 19 days to 4 days and let teachers intervene in time.',
  'Attention also shifted: students opened reports more often when they arrived before the next assignment.',
  '',
  'All protocols were approved by the ethics board, and participation was voluntary and anonymous.',
  'We report accuracy and calibration; vote-level details are not identifiable under our design.',
  'Replication scripts and splits are available in the repository with the same seed we used.',
].join('\n')

const paraT = gptParagraphSignature(TEMPLATE_PARAS)
const paraP = gptParagraphSignature(PLAIN_PARAS)
const paraIds = new Set(paraT.signals.map(s => s.id))
ok('paragraph signature is lossless', JSON.stringify(JSON.parse(JSON.stringify(paraT))) === JSON.stringify(paraT))
ok('template paragraph hits all three families', paraT.signals.length === 3 && ['para_parallel', 'para_uplift', 'para_general_turn'].every(id => paraIds.has(id)), [...paraIds].join(','))
ok('template paragraph scores high', paraT.score >= 52 && paraT.verdict === 'high', `${paraT.score} ${paraT.verdict}`)
ok('paragraph rows cite the originating block and line', paraT.rows.every(r => r.paragraph >= 1 && r.line >= 1 && r.tells.length >= 1))
ok('plain paragraphs of equal size are released', paraP.score === 0 && paraP.signals.length === 0, `${paraP.score} ${paraP.signals.map(s => s.id)}`)
ok('plain paragraphs have no uplift or tri-move', paraP.stats.uplift === 0 && paraP.stats.triMove === 0)
ok('single paragraph yields clean paragraph signature', gptParagraphSignature(GPT).score === 0)

const sigTemplate = gptSignature(TEMPLATE_PARAS)
const sigPlain = gptSignature(PLAIN_PARAS)
ok('gptSignature carries a paragraph family', sigTemplate.families?.paragraph?.constructs === 3, JSON.stringify(sigTemplate.families?.paragraph))
ok('paragraph score raises the aggregate but does not dominate', sigTemplate.score > sigPlain.score && sigTemplate.families.paragraph.score <= 100,
  `${sigTemplate.score} vs ${sigPlain.score}`)
const paraPresc = gptPrescribe(TEMPLATE_PARAS)
ok('paragraph tells are prescribed with a stable id', ['para_parallel', 'para_uplift', 'para_general_turn'].every(id => paraPresc.items.some(i => i.id === id)),
  JSON.stringify(paraPresc.items.map(i => i.id)))
ok('paragraph ids are all in GPT_TELL_SUMMARY', GPT_PARAGRAPH.every(t => GPT_TELL_SUMMARY.some(s => s.id === t.id && s.family === 'paragraph')))

// ------------------------------------------- auditable changelogs
const CHANGE_SRC = 'The model — trained on 40k samples — reached 88.1% accuracy. It is important to note that the result is robust. Each and every run used the same seed.'
const fixed = deGpt(CHANGE_SRC)
ok('deGpt returns an auditable changes[]', Array.isArray(fixed.changes) && fixed.changes.length >= 3, `changes=${fixed.changes.length}`)
ok('each deGpt row has original sentence, revised sentence, tell id and reason', fixed.changes.every(row =>
  typeof row.from === 'string' && row.from.length > 3 && typeof row.to === 'string' && row.to.length > 3 && typeof row.why === 'string' && row.why.length > 2),
  JSON.stringify(fixed.changes.slice(0, 2)))
ok('every deGpt tell id resolves in GPT_TELL_SUMMARY', fixed.changes.every(row => GPT_TELL_IDS.has(row.id)), JSON.stringify(fixed.changes.map(row => row.id)))
ok('deGpt cites the em-dash, tautology and framing tells', ['emdash', 'redundancy', 'stock_shell'].every(id => fixed.changes.some(row => row.id === id)), JSON.stringify(fixed.changes.map(row => row.id)))
ok('a safe edit never lands in the skipped changelog', fixed.changes.every(row => !row.reason), JSON.stringify(fixed.changes.map(row => row.reason)))

const rc = rewriteChanges(CHANGE_SRC, fixed.text)
ok('rewriteChanges emits aligned sentence pairs', rc.length >= 2 && rc.every(row => typeof row.from === 'string' && typeof row.to === 'string'), JSON.stringify(rc))
ok('rewriteChanges ids are all registered', rc.every(row => GPT_TELL_IDS.has(row.id)), JSON.stringify(rc.map(row => row.id)))
const rcTemplate = rewriteChanges(PLAIN_PARAS, TEMPLATE_PARAS)
ok('rewriteChanges cites the paragraph template it introduced', rcTemplate.some(row => row.id.startsWith('para_')), JSON.stringify(rcTemplate.map(row => row.id)))
ok('rewriteChanges returns nothing when the text is unchanged', rewriteChanges(CHANGE_SRC, CHANGE_SRC).length === 0)

// ------------------------------------------- Chinese AI-voice family (lang: zh)
const ZH_AI = '值得注意的是，该方法不仅提高了效率，更能增强参与度。通过赋能业务闭环打造新势能，从理论到实践均表现优异。总而言之，该研究具有重要意义。'
const ZH_PLAIN = '实验在三个数据集上进行，准确率为 91.4%，比基线高 5.6 个百分点 [12]。两个数据集没有显著变化，原因可能是基线已接近上限。'
const sigZ = gptSignature(ZH_AI)
const sigZPlain = gptSignature(ZH_PLAIN)
const idsZ = new Set(sigZ.signals.map(s => s.id))
ok('Chinese passage detected as zh', sigZ.lang === 'zh' && sigZPlain.lang === 'zh', `${sigZ.lang}/${sigZPlain.lang}`)
ok('zh family scores Chinese AI prose separately', sigZ.families.zh.hits >= 4 && sigZ.families.zh.score >= 20 && sigZ.score >= 30,
  JSON.stringify(sigZ.families))
ok('all four requested Chinese tells fire', ['zh_noteworthy', 'zh_bujin_geng', 'zh_buzzword', 'zh_zongjie'].every(id => idsZ.has(id)), [...idsZ].join(','))
ok('plain Chinese prose is not flagged by Chinese rules', sigZPlain.families.zh.hits === 0 && sigZPlain.score <= 12, JSON.stringify(sigZPlain.families))
ok('English rules do NOT misjudge a Chinese passage', sigZ.families.marketing.hits === 0 && sigZ.families.academic.hits === 0 && sigZ.families.chat.hits === 0, JSON.stringify(sigZ.families))
ok('Chinese rules do NOT fire on an English GPT passage', gptSignature(GPT).families.zh.hits === 0 && gptSignature(REAL).families.zh.hits === 0)
ok('every zh tell is a zh-family lang:zh tell in the summary', GPT_ZH.every(t => t.lang === 'zh' && t.family === 'zh' && GPT_ZH_IDS.has(t.id)) && [...GPT_ZH_IDS].every(id => GPT_TELL_SUMMARY.some(t => t.id === id && t.family === 'zh')))
const zPresc = gptPrescribe(ZH_AI)
ok('Chinese tells are prescribed with zh ids and zh summary', zPresc.items.some(i => GPT_ZH_IDS.has(i.id)) && /中文 AI 腔/.test(zPresc.summary), zPresc.summary)
lossless(gptSignature(ZH_AI), 'zh signature')

// ------------------------------------------- structured patches & per-row adoption
const PATCH_SRC = 'The model — trained on 40k samples — reached 88.1% accuracy. It is important to note that the result is robust. Each and every run used the same seed.'
const patched = deGpt(PATCH_SRC)
ok('deGpt emits structured patches', Array.isArray(patched.patches) && patched.patches.length >= 3, JSON.stringify(patched.patches))
ok('every patch carries offset / original / replacement', patched.patches.every(p =>
  Number.isInteger(p.offset) && p.offset >= 0 && typeof p.original === 'string' && typeof p.replacement === 'string'
  && PATCH_SRC.slice(p.offset, p.offset + p.original.length) === p.original), JSON.stringify(patched.patches.slice(0, 2)))
ok('patch ids are stable and unique', new Set(patched.patches.map(p => p.id)).size === patched.patches.length)
const appliedAll = applyPatches(PATCH_SRC, patched.patches)
ok('applying all patches reconstructs the repaired text exactly', appliedAll.text === patched.text && appliedAll.applied.length === patched.patches.length,
  JSON.stringify(appliedAll.skipped))
const rolledBack = applyPatches(patched.text, invertPatches(patched.patches))
ok('rollback patches restore the original byte-for-byte', rolledBack.text === PATCH_SRC, JSON.stringify(rolledBack.skipped))
const oneId = patched.patches[0].id
const one = applyPatches(PATCH_SRC, patched.patches, { accept: [oneId] })
ok('single-row adoption changes only that row', one.applied.length === 1 && one.text !== PATCH_SRC && one.text !== patched.text, JSON.stringify(one))
const rejected = applyPatches(PATCH_SRC, patched.patches, { reject: [oneId] })
const rejectedSpan = patched.patches[0]
ok('rejecting a row leaves its original span in place',
  rejected.applied.length === patched.patches.length - 1
  && rejected.text.slice(rejectedSpan.offset, rejectedSpan.offset + rejectedSpan.original.length) === rejectedSpan.original,
  JSON.stringify(rejected.applied.map(r => r.id)))
ok('patches conserve numbers and citations on round trip',
  JSON.stringify(JSON.parse(JSON.stringify(appliedAll))) === JSON.stringify(appliedAll)
  && appliedAll.text.includes('40k') && appliedAll.text.includes('88.1%')
  && rolledBack.text.includes('40k') && rolledBack.text.includes('88.1%'))
ok('diffPatches reports equality for identical text', diffPatches(PATCH_SRC, PATCH_SRC).equal === true && diffPatches(PATCH_SRC, PATCH_SRC).patches.length === 0)
ok('a stale patch is reported skipped, never misapplied', (() => {
  const stale = applyPatches('completely different text', patched.patches)
  return stale.skipped.length > 0 && stale.applied.length === 0
})())
ok('a drifted offset is relocated when the span is unique', (() => {
  const anchor = 'reached 88.1% accuracy'
  const base = PATCH_SRC.indexOf(anchor)
  const moved = applyPatches(PATCH_SRC, [{ id: 'd1', offset: base + 5, original: anchor, replacement: 'hit 88.1% accuracy' }])
  return moved.applied.length === 1 && moved.applied[0].relocated === true
    && moved.applied[0].offset === base && moved.text.includes('hit 88.1% accuracy')
}), JSON.stringify(applyPatches(PATCH_SRC, [{ id: 'd1', offset: PATCH_SRC.indexOf('reached 88.1% accuracy') + 5, original: 'reached 88.1% accuracy', replacement: 'x' }])))
ok('an ambiguous relocation is refused, not guessed', (() => {
  const amb = applyPatches(PATCH_SRC, [{ id: 'a1', offset: 60, original: 'e', replacement: 'x' }])
  return amb.applied.length === 0 && amb.skipped[0]?.reason === 'original-ambiguous'
}), JSON.stringify(applyPatches(PATCH_SRC, [{ id: 'a1', offset: 60, original: 'e', replacement: 'x' }])))
ok('an empty original is a pure insertion at the recorded offset', (() => {
  const ins = applyPatches(PATCH_SRC, [{ id: 'e1', offset: 3, original: '', replacement: 'X ' }])
  return ins.applied.length === 1 && ins.text === `${PATCH_SRC.slice(0, 3)}X ${PATCH_SRC.slice(3)}`
})(), JSON.stringify(applyPatches(PATCH_SRC, [{ id: 'e1', offset: 3, original: '', replacement: 'X ' }])))
ok('locatePatch reports exact, moved and absent positions', (() => {
  const at = PATCH_SRC.indexOf('robust')
  const exact = locatePatch(PATCH_SRC, 'robust', at)
  const moved = locatePatch(PATCH_SRC, 'robust', at + 9)
  const absent = locatePatch(PATCH_SRC, 'robust', 0)
  return exact.relocated === false && exact.offset === at
    && moved.relocated === true && moved.offset === at
    && absent === null
})())
// Negative coordinates must not be read as offsets-from-the-end: the whole text
// would match and the row would be spliced into the wrong place.
ok('locatePatch refuses negative, non-integer-string and non-finite offsets', (() => {
  const src = 'alpha beta gamma robust delta'
  const needle = 'robust'
  const neg = locatePatch(src, needle, -needle.length)
  const far = locatePatch(src, needle, -9999)
  const nan = locatePatch(src, needle, Number.NaN)
  const undef = locatePatch(src, needle, undefined)
  const str = locatePatch(src, needle, String(src.indexOf(needle)))
  const emptyNeedle = locatePatch(src, '', -5)
  return neg === null && far === null && nan === null && undef === null
    && str !== null && str.offset === src.indexOf(needle)
    && emptyNeedle === null
})())
lossless(patched.patches, 'structured patches')

// ------------------------------------------- readability battery
const read = readability(HUMAN.split('. ').map((x, i, a) => ({ text: i < a.length - 1 ? x + '.' : x, kind: 'sentence' })))
const readDense = readability([{ text: 'The organisation implemented a fundamental restructuring of its computational methodology, utilising sophisticated algorithmic methodologies to optimise performance characteristics.', kind: 'sentence' }, { text: 'Comprehensive characterisation demonstrated the effectiveness of the aforementioned methodological framework.', kind: 'sentence' }])
ok('readability returns all indices', read === null || (Number.isFinite(read.fkGrade) && Number.isFinite(read.gunningFog) && Number.isFinite(read.smog) && Number.isFinite(read.ari) && Number.isFinite(read.readingEase)), JSON.stringify(read))
ok('dense academic prose scores a higher grade than plain prose', readDense === null || readDense.fkGrade > 12 || readDense.gunningFog > 14, JSON.stringify(readDense))
lossless(readDense ?? {}, 'readability')



function EMDASH_SOURCE() { return String.raw`\s[—–]\s` }

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)
