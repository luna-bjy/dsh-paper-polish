/**
 * Grammar/usage tests. Run with `node test/grammar.mjs`.
 *
 * lib/grammar.js must catch the rule-based errors (a/an, doubled words,
 * confusables, Chinglish frames, punctuation spacing, casing) and must stay
 * quiet on clean academic prose, inside maths, and inside LaTeX brace groups.
 */

import { checkGrammar } from '../lib/grammar.js'

let passed = 0
let failed = 0
function ok(name, condition, detail) {
  if (condition) { passed += 1; console.log(`ok   ${name}`) }
  else { failed += 1; console.log(`FAIL ${name}${detail === undefined ? '' : ` :: ${detail}`}`) }
}
function lossless(value, name) {
  ok(`${name} round-trips`, JSON.stringify(JSON.parse(JSON.stringify(value))) === JSON.stringify(value))
}
const ids = r => new Set(r.findings.map(f => f.id))
const has = (r, id) => ids(r).has(id)

/* ------------------------------------------------------------------ clean */
const CLEAN = 'We evaluate the model on three datasets. Each run uses the same split, and the reported numbers are the median of five seeds. Accuracy improves from 88.2% to 91.4% on the held-out set, while latency stays under 40 ms per image.'
const clean = checkGrammar(CLEAN)
ok('clean prose passes', clean.verdict === 'pass', `${clean.verdict} :: ${JSON.stringify(clean.findings.map(f => f.id))}`)
ok('clean prose has no findings', clean.findings.length === 0, JSON.stringify(clean.findings))
ok('clean prose reports its word count', clean.stats.words > 30, String(clean.stats.words))
lossless(clean, 'clean')

/* ------------------------------------------------------------------ a/an */
const ARTICLES = [
  'This is a apple.',
  'This is an university.',
  'Wait a hour.',
  'We used a MRI scan.',
  'It takes a 8-core CPU.',
]
const art = checkGrammar(ARTICLES.join(' '))
ok('a apple flagged', art.findings.some(f => f.id === 'article_choice' && f.message.includes('apple')))
ok('an university flagged', art.findings.some(f => f.id === 'article_choice' && f.message.includes('university')))
ok('a hour flagged', art.findings.some(f => f.id === 'article_choice' && f.message.includes('hour')))
ok('a MRI flagged', art.findings.some(f => f.id === 'article_choice' && f.message.includes('MRI')))
ok('a 8-core flagged', art.findings.some(f => f.id === 'article_choice' && f.message.includes('8-core')))
const artGood = checkGrammar('This is an apple. It is a university. We waited an hour. We used an MRI. It has an 8-core CPU.')
ok('correct articles stay quiet', !has(artGood, 'article_choice'), JSON.stringify(artGood.findings.map(f => f.id)))

// Sentence-initial A/An were never checked before the case-insensitive pass.
const artInitial = checkGrammar('A apple is on the table. An university was founded.')
ok('sentence-initial A apple flagged', artInitial.findings.some(f => f.id === 'article_choice' && f.message.includes('A apple')))
ok('sentence-initial An university flagged', artInitial.findings.some(f => f.id === 'article_choice' && f.message.includes('An university')))

// /juː/ and /w/ words take "a"; hyphenated compounds follow their head word.
const artSounds = checkGrammar('A European study used a ubiquitous tool and reached a unanimous decision in a one-sided test.')
ok('a European / ubiquitous / unanimous / one-sided stay quiet', !has(artSounds, 'article_choice'), JSON.stringify(artSounds.findings))
const artHyphen = checkGrammar('We scheduled a hour-long meeting and a e-mail digest, then booked an X-ray.')
ok('a hour-long flagged', artHyphen.findings.some(f => f.id === 'article_choice' && f.message.includes('hour-long')))
ok('a e-mail flagged', artHyphen.findings.some(f => f.id === 'article_choice' && f.message.includes('e-mail')))
ok('an X-ray is correct', !artHyphen.findings.some(f => f.id === 'article_choice' && f.message.includes('X-ray')))
ok('plural acronyms are read by letter name', !has(checkGrammar('We ran an APIs benchmark on two GPUs and an LEDs array.'), 'article_choice'))
ok('an GPUs is flagged', has(checkGrammar('We ran an GPUs cluster.'), 'article_choice'))
// A bare variable "a" before a function word is not an article.
ok('variable a and b is not an article error', !has(checkGrammar('We require that a and b are positive, where a is a scalar and a or b holds.'), 'article_choice'))

/* -------------------------------------------------------------- doubled */
const dup = checkGrammar('We tested the the model on two sets.')
ok('doubled word flagged', dup.findings.some(f => f.id === 'doubled_word' && f.message.includes('the the')))
ok('doubled word is a warn', dup.verdict === 'warn')
ok('had had is not flagged', !has(checkGrammar('The model had had two layers before pruning.'), 'doubled_word'))

/* ------------------------------------------------------------ confusables */
const CONFUSE = [
  'Its a strong baseline.',
  'The model keeps it\'s own weights.',
  'There own results differ.',
  'Their is a gap in the data.',
  'This is more then enough.',
  'It has an affect on accuracy.',
  'The change has lead to gains.',
  'The set is comprised of ten items.',
  'We discuss about the design.',
  'We emphasize on speed.',
  'The tool can be able to run offline.',
  'Despite of the cost, we ship it.',
  'The reason is because the split differs.',
  'We need alot of memory.',
  'Do not loose the checkpoint.',
  'This is a criteria for success.',
  'We saw less errors after the fix.',
  'A large amount of samples were noisy.',
  'As shown by Smith, et al. the trend holds.',
]
ok('its very nature is possessive, not it is', !has(checkGrammar('The model and its very nature matter; the method has its only weakness here.'), 'its_it_is'))
const conf = checkGrammar(CONFUSE.join(' '))
for (const [id, label] of [
  ['its_it_is', 'its/it\'s'], ['their_there', 'their/there'], ['then_than', 'then/than'],
  ['affect_effect', 'affect/effect'], ['lead_led', 'lead/led'], ['comprise_of', 'comprised of'],
  ['discuss_about', 'discuss about'], ['emphasize_on', 'emphasize on'], ['able_to_can', 'can be able to'],
  ['despite_of', 'despite of'], ['reason_because', 'reason is because'], ['alot', 'alot'],
  ['loose_lose', 'loose/lose'], ['criteria_singular', 'a criteria'], ['less_fewer', 'less errors'],
  ['amount_number', 'amount of samples'], ['et_al_comma', 'comma before et al'],
]) {
  ok(`confusable ${label} flagged`, has(conf, id), JSON.stringify([...ids(conf)]))
}
lossless(conf, 'confusables')

/* ------------------------------------------------------- sentence frames */
const frames = checkGrammar('Although the data is small, but the trend is clear. Because the split changed, so the numbers moved.')
ok('although + but flagged', has(frames, 'although_but'))
ok('because + so flagged', has(frames, 'because_so'))
ok('frames in separate sentences are fine', !has(checkGrammar('Although the data is small. But the trend is clear.'), 'although_but'))
ok('according to … shows flagged as info', checkGrammar('According to the table, it shows a steady gain.').findings.some(f => f.id === 'according_to_show' && f.severity === 'info'))

/* ---------------------------------------------------------- punctuation */
const punct = checkGrammar('The results,however, differ. We use LaTeX \\cite{a,b} keys.')
ok('missing space after comma flagged', punct.findings.some(f => f.id === 'missing_space_after_punct'))
ok('LaTeX cite keys are not flagged', punct.findings.filter(f => f.id === 'missing_space_after_punct').length === 1, JSON.stringify(punct.findings.filter(f => f.id === 'missing_space_after_punct').map(f => f.excerpt)))
ok('abbreviation dots are not flagged', !has(checkGrammar('See e.g.the appendix and Fig.3 for details.'), 'missing_space_after_punct'))
ok('space before punctuation flagged', checkGrammar('We agree , but later.').findings.some(f => f.id === 'space_before_punct'))

/* ------------------------------------------------------ casing / variants */
ok('lowercase i flagged', has(checkGrammar('i think the model works.'), 'lowercase_i'))
ok('i.e. is not treated as pronoun', !has(checkGrammar('We use the median, i.e. the middle run.'), 'lowercase_i'))
ok('github casing flagged', checkGrammar('We publish code on github.').findings.some(f => f.id === 'proper_noun_case' && f.message.includes('GitHub')))
ok('correct casing stays quiet', !has(checkGrammar('We publish code on GitHub with LaTeX and Python.'), 'proper_noun_case'))
ok('sliding windows is not the OS name', !has(checkGrammar('We used sliding windows of length 5 and time windows of size 8.'), 'proper_noun_case'))
ok('windows 11 is the OS name and flagged', checkGrammar('We ran the experiment on windows 11.').findings.some(f => f.id === 'proper_noun_case' && f.message.includes('Windows')))
ok('British/American mixing flagged', has(checkGrammar('The colour map and the color bar differ.'), 'variant_mixing'))
ok('consistent spelling stays quiet', !has(checkGrammar('The colour map and the colour bar agree.'), 'variant_mixing'))

/* -------------------------------------------------------- wordy / units */
const wordy = checkGrammar('In order to reduce cost we prune. Due to the fact that data is small, we regularise.')
ok('wordy phrases flagged', has(wordy, 'wordy_phrase'))
ok('wordy findings are info', wordy.findings.filter(f => f.id === 'wordy_phrase').every(f => f.severity === 'info'))
ok('percent spacing flagged', has(checkGrammar('Accuracy rose to 91.4 % overall.'), 'unit_space'))
ok('a percent at the start of a LaTeX comment line is not spacing', !has(checkGrammar('The table shows 90\n% a LaTeX comment line'), 'unit_space'))
ok('plural unit flagged', has(checkGrammar('Each run takes 5 mins.'), 'unit_plural'))

/* -------------------------------------------------------------- masking */
const masked = checkGrammar('The value $a apple$ and the block $x_i$ are fine.')
ok('maths is not checked for articles', !has(masked, 'article_choice'), JSON.stringify(masked.findings.map(f => f.id)))
ok('code spans are not checked', !has(checkGrammar('Run `a apple` in the shell.'), 'article_choice'))

/* ------------------------------------------------------------ edge cases */
const empty = checkGrammar('')
ok('empty input passes', empty.verdict === 'pass' && empty.findings.length === 0)
ok('empty input explains itself', empty.note.includes('未命中'))
ok('findings carry line numbers', (() => {
  const r = checkGrammar('Line one is fine.\nLine two is fine.\nThe the model runs.')
  return r.findings.some(f => f.id === 'doubled_word' && f.line === 3)
})())
ok('limit caps findings', checkGrammar(CONFUSE.join(' '), { limit: 2 }).findings.length === 2)
ok('omitted is reported', checkGrammar(CONFUSE.join(' '), { limit: 2 }).omitted > 0)
ok('verdict is pass or warn only', [clean, conf, art, empty].every(r => ['pass', 'warn'].includes(r.verdict)))
ok('stats list the rules that fired', conf.stats.rules.length >= 10, JSON.stringify(conf.stats.rules))

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
