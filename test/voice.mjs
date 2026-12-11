/**
 * Author-voice fidelity tests. Run: node test/voice.mjs
 *
 * The contract: a profile must be deterministic and JSON-lossless, two drafts
 * by one author must sit closer than two drafts by different authors, and a
 * faithful rewrite must stay nearer the source than a voice-replacing one.
 */
import assert from 'node:assert/strict'
import { voiceProfile, voiceDistance, voiceFidelity } from '../lib/voice.js'

const results = []
async function record(name, fn) {
  try { await fn(); results.push(`ok   ${name}`) }
  catch (error) { results.push(`FAIL ${name}: ${String(error?.message ?? error).split('\n')[0]}`) }
}

// Author A — terse English, contractions, contrast+causal bridges.
const A1 = "We trained on three datasets. Accuracy reached 91.4% [12]. It didn't converge at first, but it's fine after tuning. However, two runs were unstable. Therefore we dropped them. We can't explain that yet."
const A2 = "We measured latency on five machines. The median was 14 ms [7]. It wasn't monotonic, and it's unclear why. However, the tail stayed flat. Therefore we kept the setting. We don't have a better split."
// Author B — formal Chinese, long sentences, layered connectives, no contractions.
const B1 = '近年来，随着计算能力的显著提升，深度模型在诸多领域取得了广泛应用。然而，现有方法在数据稀缺的场景下仍然表现有限，因此亟需一种更为稳健的框架。与此同时，模型的泛化能力也受到了广泛关注。综上所述，本文提出了新的解决方案，从而有效应对上述挑战。'
const B2 = '一般而言，多尺度特征融合已被证明能够改善检测精度。然而，其计算开销往往较大，因此难以部署在边缘设备上。与此同时，量化方法虽然能够压缩模型，但是却会引入精度损失。由此可见，需要在精度与效率之间取得平衡，进而实现可用的方案。'

await record('voiceProfile is deterministic and JSON-lossless', () => {
  const p = voiceProfile(A1)
  assert.deepEqual(voiceProfile(A1), p)
  assert.equal(JSON.stringify(JSON.parse(JSON.stringify(p))), JSON.stringify(p))
  assert.ok(p.sentences > 0 && p.lang === 'en')
  assert.equal(p.length.histogram.length, p.length.buckets.length + 1)
  assert.ok(p.connectives.total > 0 && p.contractions.informal > 0, JSON.stringify(p))
})

await record('empty input yields a zero profile and max distance', () => {
  const p = voiceProfile('')
  assert.equal(p.sentences, 0)
  assert.equal(voiceDistance(p, voiceProfile(A1)), 100)
  assert.equal(voiceDistance('', 'hello'), 100)
})

await record('distance is symmetric and bounded', () => {
  const d = voiceDistance(A1, B1)
  assert.equal(d, voiceDistance(B1, A1))
  assert.ok(d >= 0 && d <= 100, String(d))
  assert.equal(voiceDistance(A1, A1), 0, 'identical text has zero voice distance')
})

await record('same-author drafts are closer than different-author drafts', () => {
  const sameEn = voiceDistance(A1, A2)
  const sameZh = voiceDistance(B1, B2)
  const cross = voiceDistance(A1, B1)
  assert.ok(sameEn < cross, `same-author EN ${sameEn} must be < cross ${cross}`)
  assert.ok(sameZh < cross, `same-author ZH ${sameZh} must be < cross ${cross}`)
  assert.ok(cross - sameEn >= 15, `separation too small: ${sameEn} vs ${cross}`)
})

await record('profile language is detected per passage', () => {
  assert.equal(voiceProfile(A1).lang, 'en')
  assert.equal(voiceProfile(B1).lang, 'zh')
})

await record('voiceFidelity separates a faithful rewrite from a voice replacement', () => {
  const faithful = voiceFidelity(A1, A2)
  const replaced = voiceFidelity(A1, B1)
  assert.ok(faithful.preserved === true, JSON.stringify(faithful).slice(0, 200))
  assert.ok(replaced.preserved === false, JSON.stringify(replaced).slice(0, 200))
  assert.ok(faithful.distance < replaced.distance, `${faithful.distance} vs ${replaced.distance}`)
  assert.match(faithful.note, /基本一致/)
  assert.match(replaced.note, /超过阈值/)
})

await record('fidelity honours an explicit threshold and reference profile', () => {
  const reference = voiceProfile(A1)
  const strict = voiceFidelity('', A2, { reference, threshold: 1 })
  const loose = voiceFidelity('', A2, { reference, threshold: 60 })
  assert.equal(strict.preserved, false)
  assert.equal(loose.preserved, true)
  assert.equal(strict.distance, loose.distance)
})

await record('a voice-flattening rewrite is detected against its source', () => {
  // Same facts, but rhythm is levelled to near-equal short sentences and every
  // connective/contraction is stripped: the human-voice score could still pass,
  // yet the author's cadence is gone.
  const source = "It didn't converge at first, but it's fine after tuning. However, two runs were unstable. Therefore we dropped them. We can't explain that yet."
  const flattened = 'The result is good. The runs were fine. The data was clean. The model worked. We dropped two runs.'
  const report = voiceFidelity(source, flattened)
  assert.ok(report.distance > voiceDistance(source, A2), `${report.distance} must exceed a real second draft`)
  assert.ok(report.rewritten.connectives.total < report.original.connectives.total, JSON.stringify(report.rewritten))
})

const failed = results.filter(line => line.startsWith('FAIL')).length
console.log(results.join('\n'))
console.log(`\n${results.length - failed}/${results.length} passed`)
process.exit(failed === 0 ? 0 : 1)
