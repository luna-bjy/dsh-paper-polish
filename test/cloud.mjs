/**
 * Cloud-lane test with a scripted fake `llm` service: verifies fan-out, the
 * guard gate, refine-on-failure, chunking, budget refusal, reviewer consensus,
 * and JSON extraction. No network, no Harness imports.
 * Run: node test/cloud.mjs
 */
import assert from 'node:assert/strict'
import { cloudRewrite, cloudReview, cloudStatus } from '../lib/revise.js'
import { parseJsonObject, chunkText, spendNow, forgetCatalog, forgetResults, selectRoutes } from '../lib/cloud.js'
import { resolveConfig } from '../index.js'
import { renderPanel, panelFromRewrite, panelFromDeGpt } from '../lib/panel.js'
import { GPT_TELL_IDS } from '../lib/gpt.js'

const ORIGINAL = '实验表明 YOLOv8 的准确率为 91.4%，比基线提升 5.6 个百分点 [12]。该方法在三个数据集上一致有效。'
const GOOD = 'YOLOv8 在三个数据集上一致有效，准确率 91.4%，较基线提升 5.6 个百分点 [12]。'
const LOSSY = '模型准确率很高，性能明显提升，效果很好。'

/** Build a fake llm service whose replies come from `rules`. */
function fakeLlm(providers, models, rules) {
  const log = []
  return {
    log,
    listProviders: () => providers,
    listModels: async (provider) => models[provider] ?? [],
    prepareCall: async (config) => {
      log.push({ where: 'prepare', ...config })
      return {
        config: { ...config },
        stream: async function * (options) {
          log.push({ where: 'stream', ...options })
          const reply = rules(options, log.length)
          if (reply instanceof Error) throw reply
          yield { type: 'block-start', index: 0, blockType: 'text' }
          yield { type: 'text-delta', index: 0, text: reply }
          yield { type: 'block-end', index: 0, block: { type: 'text', text: reply } }
          yield { type: 'usage', usage: { inputTokens: 120, outputTokens: 70 } }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      }
    },
  }
}

const wrap = text => JSON.stringify({ revised: text, changes: [], preserved: [], unresolved: [] })

function cfg(overrides = {}) {
  const base = resolveConfig({ cloud: { variants: 2, concurrency: 2, maxCalls: 40, maxInputChars: 40_000, chunkChars: 220, timeoutMs: 5_000 } })
  return { ...base, ...overrides, cloud: { ...base.cloud, ...(overrides.cloud ?? {}) } }
}

const results = []
async function record(name, fn) {
  forgetResults()
  try {
    await fn()
    results.push(`ok   ${name}`)
  } catch (error) {
    results.push(`FAIL ${name}: ${error.message.split('\n')[0]}`)
  }
}

const twoRoutes = fakeLlm(
  [{ id: 'alpha', name: 'Alpha' }],
  { alpha: [{ provider: 'alpha', id: 'good', name: 'Good' }, { provider: 'alpha', id: 'lossy', name: 'Lossy' }] },
  options => (options.model === 'lossy' ? wrap(LOSSY) : wrap(GOOD)),
)

await record('rewrite keeps the candidate that passes the guard', async () => {
  forgetCatalog()
  const out = await cloudRewrite(twoRoutes, { text: ORIGINAL }, cfg())
  assert.equal(out.status, 'ok', JSON.stringify(out).slice(0, 300))
  assert.equal(out.best, GOOD)
  assert.equal(out.candidates.length, 2)
  const lossy = out.candidates.find(row => row.route.endsWith('lossy'))
  assert.equal(lossy.verdict, 'fail', JSON.stringify(lossy))
  assert.ok(out.spend.calls >= 2)
})

await record('English rewrite carries the section move checklist and a coaching result', async () => {
  forgetCatalog()
  const enRoutes = fakeLlm(
    [{ id: 'alpha', name: 'Alpha' }],
    { alpha: [{ provider: 'alpha', id: 'good', name: 'Good' }] },
    () => wrap('We evaluate the method on three datasets; accuracy reaches 91.4% [12].'),
  )
  const out = await cloudRewrite(enRoutes, {
    text: 'We evaluate the method on three datasets. The accuracy is 91.4% [12].',
    target: 'en',
    section: 'results',
  }, cfg())
  assert.equal(out.status, 'ok', JSON.stringify(out).slice(0, 300))
  assert.ok(out.english && typeof out.english.score === 'number' && Array.isArray(out.english.todos), JSON.stringify(out.english))
  assert.ok(enRoutes.log.some(row => row.where === 'stream' && String(row.system).includes('Section move checklist (results)')),
    'the section-aware contract must reach the model')
})

await record('guard failure triggers one refine round', async () => {
  forgetCatalog()
  const llm = fakeLlm([{ id: 'alpha', name: 'Alpha' }], { alpha: [{ provider: 'alpha', id: 'lossy', name: 'Lossy' }] },
    options => (/YOUR REJECTED ATTEMPT/.test(options.messages[0].content[0].text) ? wrap(GOOD) : wrap(LOSSY)))
  const out = await cloudRewrite(llm, { text: ORIGINAL, variants: 1, models: ['alpha/lossy'] }, cfg())
  assert.equal(out.status, 'ok', JSON.stringify(out).slice(0, 200))
  assert.equal(out.best, GOOD)
  assert.equal(out.candidates[0].refined, true)
  assert.ok(llm.log.filter(row => row.where === 'stream').length >= 2)
})

await record('unfixable candidates are rejected, original retained', async () => {
  forgetCatalog()
  const llm = fakeLlm([{ id: 'alpha', name: 'Alpha' }], { alpha: [{ provider: 'alpha', id: 'lossy', name: 'Lossy' }] }, () => wrap(LOSSY))
  const out = await cloudRewrite(llm, { text: ORIGINAL, variants: 1, models: ['alpha/lossy'] }, cfg())
  assert.equal(out.status, 'rejected-by-guard')
  assert.ok(out.keptOriginal.startsWith('实验表明'))
  assert.ok(out.guard.violations.length >= 1)
})

await record('long input is chunked and every block is guarded', async () => {
  forgetCatalog()
  const long = `${ORIGINAL}\n\n${ORIGINAL.replace('91.4%', '88.2%')}\n\n${ORIGINAL.replace('5.6', '3.1')}`
  const out = await cloudRewrite(twoRoutes, { text: long }, cfg({ cloud: { chunkChars: 80 } }))
  assert.ok(out.blocks >= 2, `blocks=${out.blocks}`)
  assert.equal(out.perBlock.length, out.blocks)
  assert.ok(out.best.includes('88.2%'))
  assert.ok(out.best.includes('3.1'))
})

await record('budget refusal names the planned calls', async () => {
  forgetCatalog()
  const out = await cloudRewrite(twoRoutes, { text: ORIGINAL }, cfg({ cloud: { maxCalls: 1 } }))
  assert.equal(out.status, 'over-budget')
  assert.match(out.error, /maxCalls/)
})

await record('no usable route reports unavailable with a hint', async () => {
  forgetCatalog()
  const llm = fakeLlm([{ id: 'alpha', name: 'Alpha' }], { alpha: [{ provider: 'alpha', id: 'text-embedding-3', name: 'Embed' }] }, () => '')
  const out = await cloudRewrite(llm, { text: ORIGINAL }, cfg())
  assert.equal(out.status, 'unavailable')
  assert.ok(out.hint.length > 20)
})

await record('stream errors surface per route without killing the fan-out', async () => {
  forgetCatalog()
  const llm = fakeLlm([{ id: 'alpha', name: 'Alpha' }],
    { alpha: [{ provider: 'alpha', id: 'good', name: 'G' }, { provider: 'alpha', id: 'boom', name: 'B' }] },
    options => (options.model === 'boom' ? new Error('429 quota exceeded') : wrap(GOOD)))
  const out = await cloudRewrite(llm, { text: ORIGINAL }, cfg())
  assert.equal(out.status, 'ok')
  assert.equal(out.failures.length, 1)
  assert.match(out.failures[0].error, /429/)
})

await record('plain-text replies are accepted as degraded', async () => {
  forgetCatalog()
  const llm = fakeLlm([{ id: 'alpha', name: 'Alpha' }], { alpha: [{ provider: 'alpha', id: 'plain', name: 'P' }] }, () => GOOD)
  const out = await cloudRewrite(llm, { text: ORIGINAL, variants: 1, models: ['alpha/plain'] }, cfg())
  assert.equal(out.status, 'ok')
  assert.equal(out.best, GOOD)
})

await record('review merges consensus and keeps dissent apart', async () => {
  forgetCatalog()
  const finding = dimension => ({ dimension, severity: 'high', where: '三个数据集', problem: '缺协议说明', fix: '补采样设置' })
  const llm = fakeLlm([{ id: 'alpha', name: 'A' }],
    { alpha: [{ provider: 'alpha', id: 'good', name: 'G' }, { provider: 'alpha', id: 'lossy', name: 'L' }] },
    options => JSON.stringify(options.model === 'good'
      ? { scores: { clarity: 4, logic: 3, evidence: 2, terminology: 4, quantification: 3, register: 4, reproducibility: 2, figures: 5 }, findings: [finding('reproducibility'), { dimension: 'logic', severity: 'low', where: '实验表明', problem: '弱开头', fix: '改为陈述句' }], verdict: '可用但需补方法细节' }
      : { scores: { clarity: 3, logic: 4, evidence: 3, terminology: 3, quantification: 4, register: 3, reproducibility: 1, figures: 4 }, findings: [finding('reproducibility')], verdict: '主要缺口在可复现性' }))
  const out = await cloudReview(llm, { text: ORIGINAL }, cfg())
  assert.equal(out.status, 'ok')
  assert.equal(out.reviewers.length, 2)
  assert.equal(out.consensus[0].votes, 2)
  assert.equal(out.consensus[0].dimension, 'reproducibility')
  assert.ok(out.dissent.some(line => line.includes('logic')), JSON.stringify(out.dissent))
  assert.ok(Math.abs(out.scores.reproducibility - 1.5) < 0.01, JSON.stringify(out.scores))
  assert.ok(typeof out.localScore === 'number')
})

await record('models reports providers, selection, policy, and spend', async () => {
  forgetCatalog()
  const out = await cloudStatus(twoRoutes, cfg(), true)
  assert.deepEqual(out.providers, ['alpha'])
  assert.equal(out.models.length, 2)
  assert.equal(out.selected.length, 2)
  assert.ok(Array.isArray(out.modes) && out.modes.includes('rebuttal'))
  assert.ok(out.spend.calls > 0, 'earlier tests should have recorded spend')
})

await record('helpers behave: parse fallback and chunking', () => {
  assert.deepEqual(parseJsonObject('{"a":1}').value, { a: 1 })
  assert.equal(parseJsonObject('```json\n{"a":2}\n```').value.a, 2)
  assert.equal(parseJsonObject('prefix {"a":3} suffix').degraded, true)
  assert.equal(parseJsonObject('no json here').value, undefined)
  const chunks = chunkText(`${'x'.repeat(250)}\n\n${'y'.repeat(50)}`, 200)
  assert.ok(chunks.length >= 2)
  assert.ok(chunks.join('').includes('yyy'))
})

await record('a formula-only paragraph is never sent to a model', async () => {
  forgetCatalog()
  let touched = 0
  const llm = fakeLlm([{ id: 'alpha', name: 'Alpha' }], { alpha: [{ provider: 'alpha', id: 'good', name: 'Good' }] },
    options => { touched += 1; return wrap(options.model === 'good' ? GOOD : ORIGINAL) })
  const out = await cloudRewrite(llm, {
    text: '\\begin{equation}\n\\min Z = \\sum_{i=1}^{n} w_i x_i\n\\end{equation}',
    format: 'tex',
    variants: 1,
    models: ['alpha/good'],
  }, cfg())
  assert.equal(out.status, 'noop', JSON.stringify(out).slice(0, 200))
  assert.equal(touched, 0, `the model was called ${touched} times`)
  assert.ok(out.revised.includes('\\begin{equation}'), out.revised)
  assert.equal(out.blocks, 1)
})

await record('a candidate that changed nothing loses to one that edits', async () => {
  forgetCatalog()
  const llm = fakeLlm([{ id: 'alpha', name: 'Alpha' }],
    { alpha: [{ provider: 'alpha', id: 'echo', name: 'Echo' }, { provider: 'alpha', id: 'good', name: 'Good' }] },
    (options) => {
      const asked = String(options.messages?.[0]?.content?.[0]?.text ?? '').split('\nSOURCE:\n')[1] ?? ORIGINAL
      return wrap(options.model === 'echo' ? asked.trim() : GOOD)
    })
  const out = await cloudRewrite(llm, { text: ORIGINAL, variants: 2, models: ['alpha/echo', 'alpha/good'] }, cfg())
  assert.equal(out.status, 'ok', JSON.stringify(out).slice(0, 220))
  const echo = out.candidates.find(row => row.route.endsWith('echo'))
  const good = out.candidates.find(row => row.route.endsWith('good'))
  assert.equal(echo.unchanged, true, JSON.stringify(echo).slice(0, 180))
  assert.equal(echo.change, 0, JSON.stringify(echo.change))
  assert.ok(echo.score < good.score, `echo ${echo.score} must lose to good ${good.score}`)
  const block = out.perBlock[0]
  assert.equal(block.best, 'alpha/good', JSON.stringify(block.options?.map(row => [row.route, row.score])))
  assert.equal(block.adopted, true)
  assert.equal(block.unchanged, false)
  assert.equal(out.best, GOOD)
  assert.equal(out.unchanged, 0, 'a real edit won, so nothing counts as unchanged')
})

await record('when every candidate echoes, the block is reported unchanged', async () => {
  forgetCatalog()
  const llm = fakeLlm([{ id: 'alpha', name: 'Alpha' }],
    { alpha: [{ provider: 'alpha', id: 'echo1', name: 'E1' }, { provider: 'alpha', id: 'echo2', name: 'E2' }] },
    (options) => {
      const asked = String(options.messages?.[0]?.content?.[0]?.text ?? '').split('\nSOURCE:\n')[1] ?? ORIGINAL
      return wrap(asked)
    })
  const out = await cloudRewrite(llm, { text: ORIGINAL, variants: 2, models: ['alpha/echo1', 'alpha/echo2'] }, cfg())
  assert.equal(out.unchanged, 1, JSON.stringify({ unchanged: out.unchanged, status: out.status }))
  assert.equal(out.perBlock[0].adopted, false, JSON.stringify(out.perBlock[0]).slice(0, 200))
  assert.equal(out.perBlock[0].unchanged, true)
})

await record('total failure names the per-route reason', async () => {
  forgetCatalog()
  const llm = fakeLlm([{ id: 'alpha', name: 'Alpha' }],
    { alpha: [{ provider: 'alpha', id: 'bad1', name: 'B1' }, { provider: 'alpha', id: 'bad2', name: 'B2' }] },
    () => new Error('upstream 503 service unavailable'))
  const out = await cloudRewrite(llm, { text: ORIGINAL, variants: 2, models: ['alpha/bad1', 'alpha/bad2'] }, cfg())
  assert.equal(out.status, 'failed', JSON.stringify(out).slice(0, 200))
  assert.match(out.error, /503/, out.error)
  assert.match(out.error, /alpha\/bad1/, out.error)
  assert.ok(typeof out.hint === 'string' && out.hint.length > 10, JSON.stringify(out.hint))
  assert.ok(out.failures.length >= 2, JSON.stringify(out.failures.map(row => row.route)))
})

await record('auto-selection spreads across different strong models', async () => {
  forgetCatalog()
  const llm = {
    listProviders: () => [{ id: 'deepseek-official' }, { id: 'deepseek-account' }, { id: 'lkjj' }, { id: 'other' }],
    listModels: async (provider) => {
      const ids = provider === 'deepseek-official' || provider === 'deepseek-account'
        ? ['deepseek-flash', 'deepseek-v4-pro']
        : provider === 'lkjj'
          ? ['gemini-4-hydrogen', 'glm-5.4', 'qwen4-max']
          : ['text-embedding-3', 'mini-lite']
      return ids.map(id => ({ provider, id, name: id }))
    },
  }
  const out = await selectRoutes(llm, { count: 3 })
  const models = out.chosen.map(row => row.model)
  assert.equal(new Set(models).size, models.length, JSON.stringify(out.chosen))
  assert.equal(models.filter(model => model === 'deepseek-v4-pro').length, 1, JSON.stringify(out.chosen))
  assert.ok(models.includes('deepseek-v4-pro'), JSON.stringify(models))
  assert.ok(models.includes('glm-5.4') || models.includes('qwen4-max'), JSON.stringify(models))
  assert.ok(!models.includes('mini-lite') && !models.includes('text-embedding-3'), 'weak/non-text excluded')
})

// ---------------------------------------------------------------- style regression
// The fact guard passes both of these rewrites (same numbers, cite and entity),
// but the GPT-ish one reintroduces "不仅…而且" / "无论…都" / "从…到" scaffolding.
// Candidate admission must see that as a voice regression, not an improvement.
const STYLE_BASE = '实验表明 YOLOv8 的准确率为 91.4%，比基线提升 5.6 个百分点 [12]。该方法在三个数据集上一致有效。'
const STYLE_CLEAN = 'YOLOv8 在三个数据集上一致有效：准确率 91.4%，比基线提升 5.6 个百分点 [12]。'
const STYLE_GPTISH = '值得注意的是，YOLOv8 不仅达到了 91.4% 的准确率，而且比基线提升 5.6 个百分点 [12]。从实验到应用，其效果都十分显著。总的来说，它在三个数据集上一致有效。'

await record('style regression loses to a clean candidate and is flagged', async () => {
  forgetCatalog()
  const llm = fakeLlm([{ id: 'alpha', name: 'Alpha' }],
    { alpha: [{ provider: 'alpha', id: 'gptish', name: 'G' }, { provider: 'alpha', id: 'clean', name: 'C' }] },
    options => wrap(options.model === 'gptish' ? STYLE_GPTISH : STYLE_CLEAN))
  const out = await cloudRewrite(llm, { text: STYLE_BASE, models: ['alpha/gptish', 'alpha/clean'], refine: false }, cfg())
  assert.equal(out.status, 'ok', JSON.stringify(out).slice(0, 300))
  assert.equal(out.best, STYLE_CLEAN)
  assert.equal(out.styleFallback, 0)
  const bad = out.candidates.find(row => row.route.endsWith('gptish'))
  const good = out.candidates.find(row => row.route.endsWith('clean'))
  assert.equal(bad.styleRegressed, true, JSON.stringify(bad.style))
  assert.ok(bad.style.humanDelta >= 12, `humanDelta=${bad.style.humanDelta}`)
  assert.ok(bad.style.gptDelta > 0, `gptDelta=${bad.style.gptDelta}`)
  assert.equal(good.styleRegressed, false)
  assert.ok(good.score > bad.score, `clean ${good.score} must outrank gptish ${bad.score}`)
  const option = out.perBlock[0].options.find(row => row.route.endsWith('gptish'))
  assert.equal(option.styleRejected, true, JSON.stringify(option))
  assert.ok(option.humanDelta >= 12)
})

await record('a severely regressed style falls back to the author text', async () => {
  forgetCatalog()
  const llm = fakeLlm([{ id: 'alpha', name: 'Alpha' }],
    { alpha: [{ provider: 'alpha', id: 'gptish', name: 'G' }] },
    () => wrap(STYLE_GPTISH))
  const out = await cloudRewrite(llm, { text: STYLE_BASE, variants: 1, models: ['alpha/gptish'], refine: false }, cfg())
  assert.equal(out.status, 'partial', JSON.stringify(out).slice(0, 280))
  assert.equal(out.best, STYLE_BASE)
  assert.equal(out.styleFallback, 1)
  assert.equal(out.perBlock[0].adopted, false)
  assert.equal(out.perBlock[0].styleRegressed, true)
  assert.equal(out.perBlock[0].style.severe, true, JSON.stringify(out.perBlock[0].style))
  assert.ok(out.perBlock[0].style.humanDelta >= 12)
  assert.equal(out.style.fallback, 1)
  assert.equal(out.style.humanDelta, 0, 'the assembled text is the original, so the final delta is zero')
})

await record('style guard re-runs gptSignature and assess, exposing both axes', async () => {
  forgetCatalog()
  const llm = fakeLlm([{ id: 'alpha', name: 'Alpha' }],
    { alpha: [{ provider: 'alpha', id: 'clean', name: 'C' }] },
    () => wrap(STYLE_CLEAN))
  const out = await cloudRewrite(llm, { text: STYLE_BASE, variants: 1, models: ['alpha/clean'] }, cfg())
  assert.ok(out.style && out.style.before && out.style.after, JSON.stringify(out.style))
  assert.ok(Number.isFinite(out.style.before.gpt) && Number.isFinite(out.style.before.human))
  assert.ok(Number.isFinite(out.style.after.gpt) && Number.isFinite(out.style.after.human))
  assert.equal(out.candidates[0].style.before.human, out.style.before.human)
})

// ---------------------------------------------------------------- fan-out voice re-ranking
// Every route is locally de-flavoured before judging, then ranked by net human-voice
// gain + conservation. Two candidates pass the fact guard: one carries removable
// em-dashes / tautology (deGpt strips them), the other swaps in GPT tricolons and
// "not just…but" that the safe pass cannot touch. The de-flavoured one must win even
// though the model did not claim either was better — that is the whole point.
await record('fan-out de-flavours each route then ranks by voice gain + conservation', async () => {
  forgetCatalog()
  const src = 'The model — trained on 40k samples — reached 91.4% accuracy [12]. Each and every run used the same seed.'
  const deflavable = src
  const stiff = 'This is not just a model, but a revolution in training. It is robust, scalable, and efficient across 40k samples, reaching 91.4% accuracy [12]. Each run used the same seed.'
  const llm = fakeLlm([{ id: 'alpha', name: 'Alpha' }],
    { alpha: [{ provider: 'alpha', id: 'deflavable', name: 'D' }, { provider: 'alpha', id: 'stiff', name: 'S' }] },
    options => wrap(options.model === 'deflavable' ? deflavable : stiff))
  const out = await cloudRewrite(llm, { text: src, models: ['alpha/deflavable', 'alpha/stiff'], refine: false, target: 'en', chunk: false }, cfg())
  assert.equal(out.status, 'ok', JSON.stringify(out).slice(0, 300))
  const d = out.candidates.find(row => row.route.endsWith('deflavable'))
  const s = out.candidates.find(row => row.route.endsWith('stiff'))
  assert.equal(d.localDeflav.changed, true, JSON.stringify(d.localDeflav))
  assert.ok(d.localDeflav.edits >= 2, JSON.stringify(d.localDeflav))
  assert.ok(d.localDeflav.tells.includes('emdash') && d.localDeflav.tells.includes('redundancy'), JSON.stringify(d.localDeflav.tells))
  assert.equal(s.localDeflav.changed, false, JSON.stringify(s.localDeflav))
  // Local de-flavouring is reflected in the adopted text: the em-dash is gone even
  // though the model echoed it verbatim.
  assert.ok(!out.best.includes(' — '), out.best)
  assert.ok(d.voiceGain > 0 && s.voiceGain < d.voiceGain, `deflavable ${d.voiceGain} vs stiff ${s.voiceGain}`)
  assert.ok(d.score > s.score, `${d.score} must outrank ${s.score}`)
  assert.equal(out.perBlock[0].best, 'alpha/deflavable', JSON.stringify(out.perBlock[0].options))
  const opt = out.perBlock[0].options.find(row => row.route.endsWith('deflavable'))
  assert.equal(opt.voiceGain, d.voiceGain)
  assert.equal(d.style.before.human, out.style.before.human, 'per-route style scores are returned and comparable')
})

// ---------------------------------------------------------------- changelog & veto
await record('rewrite returns an auditable per-sentence changes[]', async () => {
  forgetCatalog()
  const out = await cloudRewrite(twoRoutes, { text: ORIGINAL }, cfg())
  assert.equal(out.status, 'ok')
  assert.ok(out.changes.length >= 1, JSON.stringify(out.changes))
  assert.ok(out.changes.every(row => row.from && row.to && typeof row.why === 'string' && row.why.length > 2), JSON.stringify(out.changes))
  assert.ok(out.changes.every(row => GPT_TELL_IDS.has(row.id)), JSON.stringify(out.changes.map(row => row.id)))
  assert.ok(out.candidates.every(row => Array.isArray(row.changes)))
  assert.ok(out.perBlock[0].changes.length >= 1, JSON.stringify(out.perBlock[0].changes))
})

await record('panel carries changelog rows with a veto per row', async () => {
  forgetCatalog()
  const out = await cloudRewrite(twoRoutes, { text: ORIGINAL }, cfg())
  const panel = panelFromRewrite([ORIGINAL], out, { 'alpha/good#1': out.best })
  const candidate = panel.blocks[0].candidates.find(row => row.route === 'alpha/good')
  assert.ok(candidate && candidate.changes.length >= 1, JSON.stringify(panel.blocks[0]))
  const html = renderPanel(panel)
  assert.match(html, /逐句改动/)
  assert.match(html, /class="veto"/)
  assert.match(html, /的改动 #/)
  assert.match(html, /data-cand="0"/)
  // The panel ships inline JS; compile (without running) to catch template-literal
  // escape regressions that would leave the browser with a dead page.
  const inline = html.match(/<script>([\s\S]*?)<\/script>/)?.[1]
  assert.ok(inline && inline.length > 100)
  assert.doesNotThrow(() => new Function(inline))
  const degptHtml = renderPanel(panelFromDeGpt(ORIGINAL, { changes: out.changes, scoreBefore: 10, scoreAfter: 8 }))
  assert.match(degptHtml, /class="veto"/)
  assert.match(degptHtml, /逐句改动/)
})

const failed = results.filter(line => line.startsWith('FAIL')).length
console.log(results.join('\n'))
console.log(`\n${results.length - failed}/${results.length} passed · plugin spend counter: ${spendNow().calls} calls`)
process.exit(failed === 0 ? 0 : 1)
