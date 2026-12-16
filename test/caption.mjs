/**
 * Caption prompt + linter tests. Run with `node test/caption.mjs`.
 *
 * These fix the contract of lib/caption.js: the prompt must carry the eight
 * caption rules (LaTeX \\textbf title, present tense, the 80/60 word caps,
 * Markdown-bold ban, subfigure walkthrough, JSON-only reply), and the linter
 * must decide fail > warn > pass from deterministic evidence only — never from
 * a model's opinion. Every return must survive a JSON round-trip, so no Set,
 * undefined or Infinity may leak out of a result object.
 */

import { captionPrompt, lintCaption, buildCaptionMessages, captionRefEcho, CAPTION_MAX_WORDS } from '../lib/caption.js'

let passed = 0
let failed = 0
function ok(name, condition, detail) {
  if (condition) { passed += 1; console.log(`ok   ${name}`) }
  else { failed += 1; console.log(`FAIL ${name}${detail === undefined ? '' : ` :: ${detail}`}`) }
}
function lossless(value, name) {
  ok(`${name} round-trips`, JSON.stringify(JSON.parse(JSON.stringify(value))) === JSON.stringify(value))
}
const has = (hay, needle) => hay.includes(needle)
const idsOf = result => result.findings.map(f => f.id)

// ---------------------------------------------------------------- captionPrompt
const pf = captionPrompt({
  kind: 'figure', subject: 'Stage-match rates', method: 'Chemy-3D, n=1,204',
  xLabel: 'training stage', yLabel: 'accuracy', units: 'percent',
  keyNumbers: ['74.8%', '+13.6pt'], takeaways: ['hybrid wins on stage 2'],
  subfigures: ['per-stage curve', 'failure counts'],
})
ok('figure prompt is a {system,user} pair', typeof pf.system === 'string' && typeof pf.user === 'string' && pf.system.length > 400 && pf.user.length > 120, `${pf.system.length}/${pf.user.length}`)
ok('figure prompt demands present tense', /present tense/i.test(pf.system), pf.system.slice(0, 0))
ok('figure prompt carries the 80-word cap', has(pf.system, '80') && has(pf.system, String(pf.maxWords)))
ok('figure prompt carries the 60-word table cap too', has(pf.system, '60'))
ok('figure prompt requires \\textbf', has(pf.system, String.raw`\textbf{Short Title}`), 'no \\textbf contract')
ok('figure prompt bans Markdown bold', has(pf.system, 'Markdown') && pf.system.includes('**text**'))
ok('figure prompt fixes the JSON contract', ['"caption"', '"label"', '"shortTitle"', '"howToRead"'].every(k => has(pf.system, k)), pf.system.slice(-220))
ok('figure prompt protects cite/ref/label keys', has(pf.system, '\\cite') && has(pf.system, '\\ref') && has(pf.system, '\\label'))
ok('figure prompt requires (a)(b) walkthrough', has(pf.system, '(a)') && has(pf.system, '(b)'))
ok('figure prompt bans hollow phrasing', has(pf.system, 'as can be seen') && has(pf.system, 'one can observe'))
ok('figure prompt requires escaping bare %', has(pf.system, '\\%') && has(pf.system, '\\_'))
ok('figure prompt feeds the facts', has(pf.user, '74.8%') && has(pf.user, 'Chemy-3D') && has(pf.user, 'training stage') && has(pf.user, 'percent'))
ok('figure prompt numbers the panels', has(pf.user, '(a) per-stage curve') && has(pf.user, '(b) failure counts'))
lossless(pf, 'figure prompt')

const pt = captionPrompt({ kind: 'table' })
ok('table prompt switches to the table structure', pt.kind === 'table' && /each ROW|each COLUMN/.test(pt.system), pt.kind)
ok('table prompt caps at 60 words', pt.maxWords === 60 && has(pt.system, 'under 60 words'))
ok('table prompt defaults to figure caps only for figures', CAPTION_MAX_WORDS.figure === 80 && CAPTION_MAX_WORDS.table === 60)
lossless(pt, 'table prompt')

const pEmpty = captionPrompt({})
ok('prompt runs with no facts at all', pEmpty.kind === 'figure' && pEmpty.system.length > 400 && pEmpty.user.length > 80)
ok('missing subject becomes a placeholder', has(pEmpty.user, '[subject not supplied') && has(pEmpty.user, '[x-axis label]') && has(pEmpty.user, '[units]'))
ok('no numbers supplied is stated, not invented', has(pEmpty.user, 'without inventing a value'))
const pzh = captionPrompt({ kind: 'table', lang: 'zh', subject: '各方法运行时' })
ok('zh request keeps LaTeX markup', has(pzh.system, 'Simplified Chinese') && has(pzh.system, String.raw`\textbf{`))

// ---------------------------------------------------------------- lintCaption: pass
const GOOD = String.raw`\textbf{Stage-match rates.} Figure 3 shows the per-stage match rate of four models on the Chemy-3D set (1,204 items). (a) Accuracy by stage; the vertical axis is percent correct and bars are 95\% bootstrap intervals. (b) Failure counts per stage, over 500 trials. The hybrid wins on stage 2 only.`
const good = lintCaption(GOOD, { kind: 'figure' })
ok('clean caption passes', good.verdict === 'pass' && good.ok === true, `${good.verdict} :: ${good.findings.map(f => `${f.id}/${f.severity}`).join(', ')}`)
ok('clean caption word count is inside the cap', good.stats.words > 20 && good.stats.words <= 80, String(good.stats.words))
ok('clean caption has a LaTeX bold title', good.stats.hasBoldTitle === true && good.stats.latexBold === true && good.stats.markdownBold === false)
ok('clean caption has no tense issues', good.stats.tenseIssues.length === 0, JSON.stringify(good.stats.tenseIssues))
ok('clean caption covers both subfigures', good.stats.subfigureRefs.length === 2, JSON.stringify(good.stats.subfigureRefs))
lossless(good, 'lint(good)')

// ---------------------------------------------------------------- lintCaption: fail
const BAD = '**Bad title.** As can be seen, the model demonstrated improvements over every baseline.'
const bad = lintCaption(BAD, { kind: 'figure' })
ok('markdown-bold caption fails', bad.verdict === 'fail' && bad.ok === false, `${bad.verdict} :: ${idsOf(bad).join(', ')}`)
ok('markdown bold is detected as such', bad.stats.markdownBold === true && bad.stats.hasBoldTitle === true && bad.stats.latexBold === false)
ok('past tense is recorded', bad.stats.tenseIssues.includes('demonstrated'), JSON.stringify(bad.stats.tenseIssues))
ok('past tense raises a warn finding', idsOf(bad).includes('past_tense'), idsOf(bad).join(', '))
ok('hollow phrasing raises a warn finding', idsOf(bad).includes('empty_phrase') && bad.stats.fillerPhrases.includes('as can be seen'), idsOf(bad).join(', '))
ok('missing \\textbf is still reported next to the Markdown bold', idsOf(bad).includes('markdown_bold'))
lossless(bad, 'lint(bad)')

const LONG = String.raw`\textbf{Long caption.} ` + Array.from({ length: 30 }, () => 'The chart shows accuracy on the test set.').join(' ')
const long = lintCaption(LONG, { kind: 'figure' })
ok('over-length caption is flagged tooLong', long.stats.tooLong === true && idsOf(long).includes('too_long'), `${long.stats.words}`)
ok('over-length is only a warn (not fail)', long.verdict === 'warn', long.verdict)
const longFit = lintCaption(LONG, { kind: 'figure', maxWords: 400 })
ok('maxWords override lifts the tooLong flag', longFit.stats.tooLong === false && longFit.stats.maxWords === 400, JSON.stringify(longFit.stats))

// ---------------------------------------------------------------- kind-specific + edges
const TABLE_VAGUE = String.raw`\textbf{Comparison of methods.} Table 2 shows the accuracy of each method on three datasets.`
const tv = lintCaption(TABLE_VAGUE, { kind: 'table' })
ok('table caption without column/unit wording gets an info', idsOf(tv).includes('table_columns_missing') && tv.findings.find(f => f.id === 'table_columns_missing').severity === 'info', idsOf(tv).join(', '))
const TABLE_GOOD = String.raw`\textbf{Runtime per stage.} Rows are the four backends; columns report wall-clock time (ms) and peak memory (MB), measured over 20 runs.`
const tg = lintCaption(TABLE_GOOD, { kind: 'table' })
ok('table caption naming rows/columns/units drops that info', !idsOf(tg).includes('table_columns_missing'), idsOf(tg).join(', '))
ok('table figure-word default is 60', tg.stats.maxWords === 60, String(tg.stats.maxWords))

const ONE_SUB = String.raw`\textbf{Ablation.} Figure 4 shows the ablation, with panel (a) removing the loss term.`
const os = lintCaption(ONE_SUB, { kind: 'figure' })
ok('a lone (a) reference is reported', idsOf(os).includes('subfigure_single') && os.stats.subfigureRefs.length === 1, idsOf(os).join(', '))

const MDLIST = String.raw`\textbf{List leak.}` + '\n' + '- first panel\n- second panel'
const ml = lintCaption(MDLIST, { kind: 'figure' })
ok('Markdown list markers fail the lint', idsOf(ml).includes('markdown_list') && ml.verdict === 'fail', idsOf(ml).join(', '))

const ACR = String.raw`\textbf{Error spread.} Figure 1 shows the SD of the estimates across folds with F1 on the right.`
const acrSet = lintCaption(ACR, { kind: 'figure', definedAcronyms: new Set(['SD']) })
const acrArr = lintCaption(ACR, { kind: 'figure', definedAcronyms: ['SD'] })
const acrNone = lintCaption(ACR, { kind: 'figure' })
ok('undefined acronyms are listed as info', idsOf(acrNone).includes('undefined_acronyms') && acrNone.stats.undefinedAcronyms.includes('SD') && acrNone.stats.undefinedAcronyms.includes('F1'), JSON.stringify(acrNone.stats.undefinedAcronyms))
ok('info alone does not break pass', acrNone.verdict === 'pass', acrNone.verdict)
ok('definedAcronyms accepts a Set', !acrSet.stats.undefinedAcronyms.includes('SD') && acrSet.stats.undefinedAcronyms.includes('F1'), JSON.stringify(acrSet.stats.undefinedAcronyms))
ok('definedAcronyms accepts an array', JSON.stringify(acrArr.stats.undefinedAcronyms) === JSON.stringify(acrSet.stats.undefinedAcronyms), JSON.stringify(acrArr.stats.undefinedAcronyms))
ok('no Set leaks into the return value', !(acrSet.stats.undefinedAcronyms instanceof Set) && JSON.stringify(acrSet) === JSON.stringify(JSON.parse(JSON.stringify(acrSet))))
const SELF_DEF = String.raw`\textbf{Error spread.} Figure 1 shows the standard deviation (SD) of the estimates.`
ok('an acronym expanded in the caption counts as defined', !lintCaption(SELF_DEF, { kind: 'figure' }).stats.undefinedAcronyms.includes('SD'), JSON.stringify(lintCaption(SELF_DEF, { kind: 'figure' }).stats.undefinedAcronyms))
ok('as shown in Fig. 2 is not a tense violation', lintCaption(String.raw`\textbf{Loss curve.} Figure 5 shows the training loss, as shown in Fig. 2 for the two seeds.`, { kind: 'figure' }).stats.tenseIssues.length === 0,
  JSON.stringify(lintCaption(String.raw`\textbf{Loss curve.} Figure 5 shows the training loss, as shown in Fig. 2 for the two seeds.`, { kind: 'figure' }).stats.tenseIssues))

// empty / null-ish inputs must not throw and must stay lossless
let threw = null
try { lintCaption(''); lintCaption(null); lintCaption(undefined); lintCaption(123, { definedAcronyms: 'SD, F1' }) } catch (error) { threw = error }
ok('empty and odd inputs never throw', threw === null, String(threw))
const empty = lintCaption('', { kind: 'table' })
ok('empty caption fails with a zero word count', empty.verdict === 'fail' && idsOf(empty).includes('empty') && empty.stats.words === 0, JSON.stringify(empty.stats))
ok('string definedAcronyms is parsed', lintCaption(ACR, { kind: 'figure', definedAcronyms: 'SD, F1' }).stats.undefinedAcronyms.length === 0)
lossless(empty, 'lint(empty)')
lossless(lintCaption(123), 'lint(number)')

// ---------------------------------------------------------------- messages helper
const msgs = buildCaptionMessages(pf, 'Accuracy rises from 61.2% to 74.8% over the spring term.')
ok('buildCaptionMessages yields system + user', Array.isArray(msgs) && msgs.length === 2 && msgs[0].role === 'system' && msgs[1].role === 'user')
ok('system content is passed through untouched', msgs[0].content === pf.system)
ok('source text is appended to the user turn', has(msgs[1].content, pf.user) && has(msgs[1].content, '61.2%') && has(msgs[1].content, 'SOURCE EXCERPT'))
ok('no source text keeps the user turn clean', buildCaptionMessages(pf).length === 2 && !has(buildCaptionMessages(pf)[1].content, 'SOURCE EXCERPT'))
lossless(msgs, 'messages')

// ---------------------------------------------------------------- caption ↔ body echo
const ECHO_GOOD = String.raw`
\section{Results}
Figure~\ref{fig:acc} shows accuracy across methods. The detector reaches 91.4 percent on COCO with a shared backbone and a fixed training schedule.
\begin{figure}
\centering
\caption{\textbf{Accuracy across methods.} The detector reaches 91.4 percent on COCO with a shared backbone and a fixed training schedule.}
\label{fig:acc}
\end{figure}
`
const echoGood = captionRefEcho(ECHO_GOOD, {})
const echoIds = r => r.findings.map(f => f.id)
ok('a referenced caption with matching terms passes', echoGood.verdict === 'pass' && echoGood.findings.length === 0, JSON.stringify(echoGood.findings))
ok('captions and references are counted', echoGood.stats.captions === 1 && echoGood.stats.referenced === 1 && echoGood.stats.labeled === 1, JSON.stringify(echoGood.stats))
ok('caption overlap is reported', echoGood.captions[0].overlap >= 0.12, JSON.stringify(echoGood.captions))

const ECHO_BAD = String.raw`
\section{Results}
We report the outcomes of our experiments in this section.
\begin{figure}
\caption{\textbf{Rainfall trends.} Precipitation and humidity vary over the watershed during the monsoon season.}
\label{fig:rain}
\end{figure}
`
const echoBad = captionRefEcho(ECHO_BAD, {})
ok('an unreferenced caption is flagged', echoIds(echoBad).includes('unreferenced_caption'), JSON.stringify(echoBad.findings))
ok('caption term drift is flagged', echoIds(echoBad).includes('caption_term_drift'), JSON.stringify(echoBad.findings))
ok('unreferenced caption is medium severity', echoBad.findings.some(f => f.id === 'unreferenced_caption' && f.severity === 'medium'), JSON.stringify(echoBad.findings))
ok('echo advice names the ref to add', echoBad.findings.some(f => f.id === 'unreferenced_caption' && f.fix.includes('\\ref{fig:rain}')), JSON.stringify(echoBad.findings))

const ECHO_NOLABEL = String.raw`
Some prose about detection accuracy.
\begin{table}
\caption{\textbf{Accuracy.} The detector reaches 91.4 percent on the benchmark.}
\end{table}
`
ok('a caption without a label is flagged', echoIds(captionRefEcho(ECHO_NOLABEL, {})).includes('caption_no_label'), JSON.stringify(captionRefEcho(ECHO_NOLABEL, {}).findings))

const ECHO_TWO = ECHO_GOOD + String.raw`
\begin{table}
\caption{\textbf{Latency.} The detector runs in 40 milliseconds with a shared backbone.}
\label{tab:lat}
\end{table}
We discuss the runtime elsewhere.
`
const echoTwo = captionRefEcho(ECHO_TWO, {})
ok('multiple captions are each checked', echoTwo.stats.captions === 2 && echoTwo.stats.referenced === 1 && echoTwo.findings.some(f => f.id === 'unreferenced_caption' && f.fix.includes('tab:lat')), JSON.stringify(echoTwo.stats))
ok('echo is advisory', echoBad.verdict === 'warn', echoBad.verdict)

// A label after the NEXT caption belongs to the next float, never to this one.
const ECHO_SCOPE = String.raw`
\begin{figure}
\caption{\textbf{First plot.} Accuracy across training epochs.}
\end{figure}
\begin{figure}
\caption{\textbf{Second plot.} Loss across training epochs.}
\label{fig:loss}
\end{figure}
We show \ref{fig:loss} in the text.
`
const echoScope = captionRefEcho(ECHO_SCOPE, {})
ok('a following figure label is not stolen by the previous caption', echoScope.captions[0].label === null && echoScope.captions[1].label === 'fig:loss', JSON.stringify(echoScope.captions.map(c => c.label)))
ok('the unlabeled first caption is still flagged', echoScope.findings.some(f => f.id === 'caption_no_label'), JSON.stringify(echoScope.findings.map(f => f.id)))
ok('referenced count only counts the really labeled float', echoScope.stats.labeled === 1 && echoScope.stats.referenced === 1, JSON.stringify(echoScope.stats))

const ECHO_LABEL_BEFORE = String.raw`
\begin{figure}
\label{fig:before}
\caption{\textbf{Accuracy.} Accuracy across training epochs with a shared backbone.}
\end{figure}
We show \ref{fig:before} and accuracy in the text.
`
const echoBefore = captionRefEcho(ECHO_LABEL_BEFORE, {})
ok('a label placed before the caption in the same float is recognised', echoBefore.captions[0].label === 'fig:before' && echoBefore.stats.referenced === 1, JSON.stringify(echoBefore.captions))
ok('empty source is safe', captionRefEcho('').verdict === 'pass')
lossless(echoGood, 'echo(good)')
lossless(echoBad, 'echo(bad)')

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)
