/** Local self-test: run with `node test/selftest.mjs` inside the package. */
import assert from 'node:assert/strict'
import { scan } from '../lib/scan.js'
import { check } from '../lib/check.js'
import { vocabulary } from '../lib/vocab.js'
import { splitSentences, splitProseSentences, maskProtected, extractNumbers } from '../lib/text.js'

const rules = []
const test = (name, fn) => rules.push([name, fn])

test('splits English sentences without breaking et al. / decimals', () => {
  const { text } = maskProtected('We used 3.5 M params, e.g. a small grid. Smith et al. showed gains. It works.')
  const sentences = splitSentences(text)
  assert.equal(sentences.length, 3, JSON.stringify(sentences.map(s => s.text)))
})

test('abbreviation suffix inside a word never glues sentences together', () => {
  const text = 'The model was trained. Next we test it. We compared the systems. The gap is small.'
  const sentences = splitSentences(text).filter(entry => entry.kind === 'sentence')
  assert.equal(sentences.length, 4, JSON.stringify(sentences.map(s => s.text)))
})

test('prose splitter keeps decimals and abbreviations inside one sentence', () => {
  const parts = splitProseSentences('Accuracy rises from 88.2% to 91.4% on the test set. See Fig. 2 and Smith et al. [3] for details.')
  assert.equal(parts.length, 2, JSON.stringify(parts.map(p => p.text)))
  assert.ok(parts[0].text.includes('91.4%'))
  assert.ok(parts[1].text.includes('et al. [3]'))
})

test('masks formulas so numbers inside math are not prose', () => {
  const { text, spans } = maskProtected('Loss $L = 2.71$ dropped.')
  assert.equal(spans.length, 1)
  assert.ok(!text.includes('2.71'))
  assert.ok(extractNumbers(spans[0].raw).includes('2.71'))
})

test('English scan flags clichés and a long sentence', () => {
  const long = 'Although the proposed framework leverages a comprehensive set of prior '
    + 'findings in order to facilitate a robust evaluation of the considered landscape, '
    + 'the underlying mechanism remains unclear because the data were collected once, '
    + 'the labels were noisy, and the reviewers asked for more evidence.'
  const result = scan(`${long} We leverage $\\alpha=0.1$ in order to delve into this.`, {})
  assert.equal(result.lang, 'en')
  assert.ok(result.counters.cliche_en >= 2, JSON.stringify(result.counters))
  assert.ok(result.counters.long_sentence >= 1, JSON.stringify(result.counters))
  assert.ok(result.score > 0 && result.score < 90, `score=${result.score}`)
})

test('Chinese scan flags clichés and the agentless construction', () => {
  const result = scan('随着深度学习的不断发展，模型性能得到显著提升。通过实验使该方法的准确率提高了。', {})
  assert.equal(result.lang, 'zh')
  assert.ok(result.counters.cliche_zh >= 1, JSON.stringify(result.counters))
  assert.ok(result.counters.agentless >= 1, JSON.stringify(result.counters))
})

test('light rewrite passes the guard', () => {
  const before = 'We leverage attention to fuse features. Accuracy rises to 91.4% [3].'
  const after = 'Attention fuses the features. Accuracy rises to 91.4% [3].'
  const result = check(before, after, {})
  assert.equal(result.verdict, 'pass', JSON.stringify(result))
})

test('lost number fails the guard', () => {
  const result = check('The gain was 12.4% over 3 seeds.', 'The gain was clear over several seeds.', {})
  assert.equal(result.verdict, 'fail')
  assert.ok(result.violations.some(v => v.kind === 'number_lost'), JSON.stringify(result.violations))
})

test('invented citation fails the guard', () => {
  const result = check('Prior work studied this [3].', 'Prior work studied this [3, 9].', {})
  assert.ok(result.violations.some(v => v.kind === 'citation_changed'), JSON.stringify(result.violations))
})

test('inflated claim fails the guard', () => {
  const result = check('The results suggest a benefit.', 'The results prove the benefit.', {})
  assert.ok(result.violations.some(v => v.kind === 'claim_inflated'), JSON.stringify(result.violations))
})

test('wholesale rewrite is flagged as over-rewritten', () => {
  const before = 'One two three four five six seven eight nine ten. '
    + 'Eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty.'
  const after = 'A completely different sentence arrangement appears here now. '
    + 'Another unrelated phrasing replaces the earlier content entirely today.'
  const result = check(before, after, { maxChangeRatio: 0.4 })
  assert.ok(['warn', 'fail'].includes(result.verdict))
  assert.ok(result.metrics.changeRatio > 0.4, JSON.stringify(result.metrics))
})

test('vocabulary scans text and answers queries', () => {
  const hits = vocabulary({ text: 'We leverage this to get better results in order to make an improvement.', lang: 'en' })
  assert.ok(hits.hits.length >= 3, JSON.stringify(hits.categories))
  const found = vocabulary({ query: 'leverage' })
  assert.ok(found.matches.length >= 1)
  assert.ok(found.matches[0].to.length >= 2)
})

test('vocabulary returns section skeletons', () => {
  const result = vocabulary({ domain: 'methods', lang: 'zh' })
  assert.ok(result.templates.length >= 3, JSON.stringify(result))
})

test('venue preset tightens thresholds without touching explicit config', async () => {
  const { withPreset } = await import('../lib/presets.js')
  const { resolveConfig } = await import('../index.js')
  const base = resolveConfig({})
  assert.equal(base.preset, 'general')
  const nature = withPreset(base, 'nature')
  assert.ok(nature.maxSentenceWords < base.maxSentenceWords)
  assert.ok(nature.styleNote.length > 40)
  const explicit = resolveConfig({ maxSentenceWords: 40 })
  assert.equal(withPreset(explicit, 'nature').maxSentenceWords, 40, 'patch value must win')
  const sentence = 'This single sentence carries clause after clause, and then adds another subordinate remark, plus one more aside, so that any reader loses the thread. '
  const loose = scan(sentence, { maxWords: 60 })
  const tight = scan(sentence, { maxWords: 28 })
  assert.ok((tight.counters.long_sentence ?? 0) >= (loose.counters.long_sentence ?? 0))
})

test('fact sheet drives the prompt payload', async () => {
  const { collectFacts } = await import('../lib/facts.js')
  const facts = collectFacts('We used ResNet-50 for 90 epochs at lr=0.01 and reached 91.4% mAP [3], which proves the claim.')
  assert.ok(facts.numbers.includes('91.4%'), JSON.stringify(facts.numbers))
  assert.ok(facts.citations.includes('[3]'))
  assert.ok(facts.entities.some(item => item.includes('ResNet')), JSON.stringify(facts.entities))
  assert.ok(facts.claims.includes('proves'), JSON.stringify(facts.claims))
  const { rewritePrompt } = await import('../lib/prompts.js')
  const prompt = rewritePrompt({ text: 'x', mode: 'academic', target: 'en', facts, keepTerms: ['mAP'], styleNote: 'Nature-style' })
  assert.match(prompt.system, /Nature-style/)
  assert.match(prompt.user, /91\.4%/)
  assert.match(prompt.user, /mAP/)
  // English-manuscript contract (distilled from awesome-ai-research-writing / scipilot) must ride along.
  assert.match(prompt.system, /English-manuscript style rules/)
  assert.match(prompt.system, /Tense: use past for completed experimental work/)
  assert.match(prompt.system, /Bridge paragraphs/)
  assert.match(prompt.system, /No em-dash/)
  assert.match(prompt.system, /One idea per paragraph/)
  assert.match(prompt.system, /Complete the moves the section owes/)
  assert.match(prompt.system, /Expand an acronym at first use/)
  assert.match(prompt.system, /Prefer a verb over a noun/)
  assert.match(prompt.system, /LaTeX-safe/)
  // Chinese output must NOT get the English rules, but a Latin-heavy auto rewrite must.
  const zh = rewritePrompt({ text: '本文提出一种方法，达到 91.4% [3]。', mode: 'academic', target: 'zh', facts, keepTerms: [], styleNote: '' })
  assert.doesNotMatch(zh.system, /English-manuscript style rules/)
  const autoEn = rewritePrompt({ text: 'We propose a method that achieves 91.4% accuracy across three datasets, as shown in Table 2.', mode: 'native', target: undefined, facts, keepTerms: [], styleNote: '' })
  assert.match(autoEn.system, /English-manuscript style rules/)
  // Section-aware move checklist rides along for English rewrites, never for Chinese.
  const sectioned = rewritePrompt({ text: '\\section{Results}\nAccuracy improves from 88% to 91%.', mode: 'academic', target: 'en', facts, keepTerms: [], styleNote: '' })
  assert.match(sectioned.system, /Section move checklist \(results\)/)
  assert.match(sectioned.system, /发现 \(finding\)/)
  const explicit = rewritePrompt({ text: 'No heading here.', mode: 'academic', target: 'en', section: 'discussion', facts, keepTerms: [], styleNote: '' })
  assert.match(explicit.system, /Section move checklist \(discussion\)/)
  assert.doesNotMatch(zh.system, /Section move checklist/)
  // null facts must not throw (renderFacts guards undefined AND null).
  assert.doesNotThrow(() => rewritePrompt({ text: 'x', mode: 'academic', target: 'en', facts: null, keepTerms: [], styleNote: '' }))
})

test('mapLimit preserves order, bounds concurrency, and isolates failures', async () => {
  const { mapLimit } = await import('../lib/cloud.js')
  let active = 0
  let peak = 0
  const out = await mapLimit([1, 2, 3, 4, 5], 2, async (value) => {
    active += 1
    peak = Math.max(peak, active)
    await new Promise(resolve => setTimeout(resolve, 5))
    active -= 1
    if (value === 3) throw new Error('boom')
    return value * 10
  })
  assert.deepEqual(out.map(row => row?.error ?? row), [10, 20, { error: 'boom' }.error, 40, 50])
  assert.ok(peak <= 2, `peak concurrency ${peak}`)
})

test('scan tolerates empty and huge input', () => {
  assert.equal(scan('', {}).stats.sentences, 0)
  const big = 'We leverage data. '.repeat(4000)
  const started = Date.now()
  const result = scan(big, { issueLimit: 5 })
  assert.ok(Date.now() - started < 4000, `slow: ${Date.now() - started}ms`)
  assert.ok(result.issues.length <= 5)
})

let failed = 0
for (const [name, fn] of rules) {
  try {
    fn()
    console.log(`ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`FAIL ${name}\n     ${error.message}`)
  }
}
console.log(failed === 0 ? `\n${rules.length} passed` : `\n${failed}/${rules.length} failed`)
process.exit(failed === 0 ? 0 : 1)
