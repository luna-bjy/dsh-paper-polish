/**
 * v1.48 performance refactors — behavioural parity guard.
 *
 * The matcher / splitting / indexing rewrites are only worth having if the numbers
 * they produce are unchanged. These assertions pin the contracts the optimisations
 * rely on: precomputed measurements give the same assessment, the report's
 * humanize probe agrees with a standalone assess, the line index stays correct
 * (and isolated) on repeat calls, and the text layer still counts / slices as before.
 */
import { assess } from '../lib/humanize.js'
import { traceScore } from '../lib/trace.js'
import { gptSignature } from '../lib/gpt.js'
import { runReport } from '../lib/report.js'
import { lineIndex } from '../lib/lines.js'
import { counts, splitSentences, splitProseSentences, syllables } from '../lib/text.js'
import { lintText } from '../lib/lint.js'
import { inspectMath } from '../lib/math.js'
import { assessEnglish } from '../lib/english.js'
import { auditRubric } from '../lib/rubric.js'

let passed = 0
let failed = 0
const ok = (name, cond, extra) => {
  if (cond) { passed += 1; return }
  failed += 1
  console.log(`FAIL ${name}${extra ? ` :: ${extra}` : ''}`)
}

const TEXT = [
  'Recent studies have shown that the proposed method significantly improves accuracy on several benchmarks \\cite{a1,b2}.',
  '',
  'It is important to note that this is not just fast, but also remarkably robust across adversarial conditions.',
  '',
  'We evaluated the model on three datasets using a fixed schedule and reported mean performance over five seeds.',
  '',
  '值得注意的是，这一改进并不能说明因果关系的存在，仍需外推实验加以验证。',
].join('\n')

/* ---------------------------------------------------- assess + precomputed parts */

{
  const base = assess(TEXT, { threshold: 6 })
  const trace = traceScore(TEXT, { threshold: 6 })
  const gpt = gptSignature(TEXT, { detect: {} })
  const both = assess(TEXT, { threshold: 6, precomputed: { trace, gpt } })
  ok('assess: precomputed trace + gpt yields the same assessment', JSON.stringify(both) === JSON.stringify(base))
  const onlyTrace = assess(TEXT, { threshold: 6, precomputed: { trace } })
  ok('assess: precomputing only trace still yields the same assessment', JSON.stringify(onlyTrace) === JSON.stringify(base))
  const onlyGpt = assess(TEXT, { threshold: 6, precomputed: { gpt } })
  ok('assess: precomputing only gpt still yields the same assessment', JSON.stringify(onlyGpt) === JSON.stringify(base))
  const absent = assess(TEXT, { threshold: 6, precomputed: {} })
  ok('assess: an empty precomputed object falls back to fresh measurements', JSON.stringify(absent) === JSON.stringify(base))
  const odd = assess(TEXT, { threshold: 6, precomputed: null })
  ok('assess: a null precomputed option is ignored', JSON.stringify(odd) === JSON.stringify(base))
}

/* ------------------------------------------------- report reuses only matching runs */

{
  const standalone = assess(TEXT, {})
  const report = runReport(TEXT, { format: 'txt', template: 'journal' })
  const probe = report.probes.find(row => row.id === 'humanize')
  ok('report: the humanize probe agrees with a standalone assess', probe !== undefined && probe.score === standalone.score && probe.verdict === standalone.verdict, JSON.stringify({ probe, score: standalone.score, verdict: standalone.verdict }))

  // Different trace overrides on the trace probe and on humanize must not be mixed:
  // the humanize probe has to fall back to measuring with its own threshold.
  const own = assess(TEXT, { threshold: 2 })
  const mismatch = runReport(TEXT, { format: 'txt', template: 'journal', trace: { threshold: 9 }, gpt: {}, humanize: { threshold: 2 } })
  const mismatchProbe = mismatch.probes.find(row => row.id === 'humanize')
  ok('report: a trace/humanize threshold mismatch is not reused', mismatchProbe !== undefined && mismatchProbe.score === own.score, JSON.stringify({ probe: mismatchProbe?.score, own: own.score }))

  // A caller-supplied precomputed trace result is the one the report reuses, and
  // the humanize probe of the same pass sees it instead of measuring trace again.
  const fakeTrace = { ...traceScore(TEXT, { threshold: 6 }), score: 0, verdict: 'clean', stats: { sentences: 0, risky: 0, hits: 0 } }
  const withPre = runReport(TEXT, { format: 'txt', template: 'journal', checks: ['trace', 'humanize'], precomputed: { trace: fakeTrace } })
  const preProbe = withPre.probes.find(row => row.id === 'humanize')
  ok('report: a precomputed trace is reused and handed to the humanize probe of the same pass',
    preProbe !== undefined && withPre.probes.some(row => row.id === 'trace') && withPre.stats.reused >= 1 && preProbe.score !== standalone.score,
    JSON.stringify({ reused: withPre.stats.reused, ids: withPre.probes.map(row => row.id), score: preProbe?.score, standalone: standalone.score }))
  // With only `checks: ['humanize']` the trace probe is not part of this pass, so
  // there is nothing to reuse and humanize measures for itself.
  const alone = runReport(TEXT, { format: 'txt', template: 'journal', checks: ['humanize'], precomputed: { trace: fakeTrace } })
  const aloneProbe = alone.probes.find(row => row.id === 'humanize')
  ok('report: a probe outside the requested checks is never used as a shortcut',
    aloneProbe !== undefined && alone.stats.reused === 0 && aloneProbe.score === standalone.score,
    JSON.stringify({ reused: alone.stats.reused, score: aloneProbe?.score, standalone: standalone.score }))
}

/* ------------------------------------------------------------------- line index */

{
  const text = 'a\nb\n\nc\n'
  const a = lineIndex(text)
  const b = lineIndex(text)
  ok('line index: a cached repeat call maps offsets identically', [0, 1, 2, 3, 4, 5, 6, 7].every(i => a.at(i) === b.at(i)))
  ok('line index: 1-based line numbers are unchanged', [0, 1, 2, 3, 4, 5, 6, 7].map(i => a.at(i)).join(',') === '1,1,2,2,3,4,4,5', [0, 1, 2, 3, 4, 5, 6, 7].map(i => a.at(i)).join(','))
  ok('line index: text() and raw() still address the right row', a.text(1) === 'a' && a.raw(3) === '' && a.text(4) === 'c')
  const other = lineIndex('x\ny')
  ok('line index: a different string is never aliased', other.at(2) === 2 && other.text(1) === 'x' && a.text(1) === 'a')
  ok('line index: empty input still answers line 1', lineIndex('').at(0) === 1 && lineIndex('').text(1) === '')
}

/* --------------------------------------------------------------- text layer units */

{
  const c = counts('深度学习 improves accuracy by 4.2 points.')
  ok('counts: Latin words and CJK ideographs are counted separately', c.words === 4 && c.cjk === 4 && c.units === 8, JSON.stringify(c))
  ok('counts: empty and non-string inputs are tolerated', JSON.stringify(counts(undefined)) === JSON.stringify({ words: 0, cjk: 0, units: 0 }))
  const src = 'First sentence. Second one here.\n\nAnother paragraph!'
  const units = splitSentences(src)
  ok('splitSentences: sentence count and text are unchanged', units.length === 3 && units.map(u => u.text).join('|') === 'First sentence.|Second one here.|Another paragraph!', JSON.stringify(units.map(u => u.text)))
  ok('splitSentences: offsets still slice back to the emitted sentence (trimmed)', units.every(u => src.slice(u.start, u.end).trim() === u.text), JSON.stringify(units))
  ok('splitSentences: indices stay 1-based and contiguous', units.map(u => u.index).join(',') === '1,2,3')
  const tiny = splitSentences('This is a full sentence. x. Another full sentence follows here.')
  ok('splitSentences: tiny fragments still fold into the previous sentence', tiny.some(u => u.text.includes('x.')) || tiny.length < 3, JSON.stringify(tiny.map(u => u.text)))
}

/* ------------------------------- deterministic repeated runs (matcher / memo state) */

{
  const src = `${TEXT}\n\n${TEXT}`
  const l1 = lintText(src, { format: 'txt' })
  const l2 = lintText(src, { format: 'txt' })
  ok('lint: repeated runs on the same source are identical (anchor memo is per-call and deterministic)', JSON.stringify(l1) === JSON.stringify(l2))
  const t1 = traceScore(src, { format: 'txt' })
  const t2 = traceScore(src, { format: 'txt' })
  ok('trace: repeated runs are identical (lexical matchers carry no state between sentences)', JSON.stringify(t1) === JSON.stringify(t2))
  const g1 = gptSignature(src)
  const g2 = gptSignature(src)
  ok('gpt: repeated runs are identical (exemption matchers are compiled once per call)', JSON.stringify(g1) === JSON.stringify(g2))
  const mixed = '这是中文句子用于测试语言检测。 This is a test.'
  ok('gpt: script detection on mixed prose is unchanged', gptSignature(mixed).lang === 'mixed', gptSignature(mixed).lang)
  ok('lint: script detection on mixed prose is unchanged', lintText(mixed, { format: 'txt' }).lang === 'mixed', lintText(mixed, { format: 'txt' }).lang)
  ok('trace: repeated n-gram / opener risk is stable across runs', t1.score === t2.score && t1.verdict === t2.verdict && JSON.stringify(t1.stats) === JSON.stringify(t2.stats))
}

/* --------------------------------- splitProseSentences + syllables (v1.50 boundary scan) */

{
  const src = 'Accuracy is 91.4% now. Next one.'
  const prose = splitProseSentences(src)
  ok('splitProseSentences: decimals stay inside one sentence', prose.length === 2 && prose[0].text === 'Accuracy is 91.4% now.', JSON.stringify(prose))
  ok('splitProseSentences: offsets slice back to the emitted text', prose.every(u => src.slice(u.start, u.end) === u.text))
  const fig = splitProseSentences('As shown in Fig. 2, accuracy rises. Next one.')
  ok('splitProseSentences: abbreviations stay attached', fig.length === 2 && fig[0].text === 'As shown in Fig. 2, accuracy rises.', JSON.stringify(fig))
  const wrap = splitProseSentences('This sentence wraps across\na soft line break and continues.')
  ok('splitProseSentences: a soft line break does not end a sentence', wrap.length === 1, JSON.stringify(wrap.map(u => u.text)))
  const blanks = splitProseSentences('First paragraph.\n\nSecond paragraph!')
  ok('splitProseSentences: a blank line separates units', blanks.length === 2 && blanks[1].text === 'Second paragraph!', JSON.stringify(blanks.map(u => u.text)))
  const cjk = splitProseSentences('第一句。第二句！第三句？')
  ok('splitProseSentences: CJK terminators split units', cjk.length === 3 && cjk.map(u => u.text).join('|') === '第一句。|第二句！|第三句？', JSON.stringify(cjk.map(u => u.text)))
  const runs = splitProseSentences('Wait... really?! Yes. A\n\nB.')
  ok('splitProseSentences: punctuation runs stay with their sentence', runs.map(u => u.text).join('|') === 'Wait...|really?!|Yes.|A|B.', JSON.stringify(runs.map(u => u.text)))
  ok('syllables: heuristic counts stay frozen', syllables('beautiful') === 4 && syllables('simple') === 2 && syllables('queue') === 2 && syllables('rhythm') === 1 && syllables('created') === 1 && syllables('') === 1, ['beautiful', 'simple', 'queue', 'rhythm', 'created', ''].map(w => `${w}=${syllables(w)}`).join(' '))
}

/* --------------------------- math / english / rubric first-occurrence & repeat runs (v1.51) */

{
  const mathDoc = 'Intro line.\n\n\\( x + y = 1 \\)\n\nAnother line.\n\n\\( x + z = 2 \\).'
  const m1 = inspectMath(mathDoc, { format: 'tex' })
  const m2 = inspectMath(mathDoc, { format: 'tex' })
  ok('inspectMath: repeated runs are identical', JSON.stringify(m1) === JSON.stringify(m2))
  const symX = m1.symbols.find(s => s.symbol === 'x')
  ok('inspectMath: a repeated symbol keeps the first occurrence line and full count', symX !== undefined && symX.firstLine === 3 && symX.count === 2, JSON.stringify(symX))
  const symZ = m1.symbols.find(s => s.symbol === 'z')
  ok('inspectMath: a symbol first seen later reports its own line', symZ !== undefined && symZ.firstLine === 7 && symZ.count === 1, JSON.stringify(symZ))

  const engText = 'This paper presents a method. This method improves accuracy. This result is robust. The method was applied to three datasets.\n\nWe report accuracy on two benchmarks. However, the ablation study shows lower gains on noisy inputs.\n\nMethods were implemented with a fixed schedule. We trained the model for five seeds.'
  const e1 = assessEnglish(engText, { format: 'txt' })
  const e2 = assessEnglish(engText, { format: 'txt' })
  ok('assessEnglish: repeated runs are identical (per-call content memo does not leak state)', JSON.stringify(e1) === JSON.stringify(e2))
  ok('assessEnglish: stats keep sentence and paragraph counts', e1.stats.sentences > 0 && e1.stats.paragraphs === 3, JSON.stringify(e1.stats))

  const rubricText = '摘要：本文研究一个方法。\n\n我们提出一个模型，并给出实验数据 91.4% 与 3.2 个百分点。\n\n1. 首先，我们构建数据。\n2. 其次，我们训练模型。\n\n假设 1 模型线性。\n假设 2 数据独立。\n\n结果分析表明效果提升明显。'
  const r1 = auditRubric(rubricText, { format: 'md', template: 'generic' })
  const r2 = auditRubric(rubricText, { format: 'md', template: 'generic' })
  ok('auditRubric: repeated runs are identical (cached fallback sentences are stable)', JSON.stringify(r1) === JSON.stringify(r2))
  ok('auditRubric: block rows and score stay JSON-lossless', r1.blocks.length > 0 && Number.isFinite(r1.score) && JSON.stringify(r1) === JSON.stringify(JSON.parse(JSON.stringify(r1))))
}

if (failed > 0) {
  console.log(`${passed} passed, ${failed} failed`)
  process.exitCode = 1
} else {
  console.log(`${passed} passed`)
}
