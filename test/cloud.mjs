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

const failed = results.filter(line => line.startsWith('FAIL')).length
console.log(results.join('\n'))
console.log(`\n${results.length - failed}/${results.length} passed · plugin spend counter: ${spendNow().calls} calls`)
process.exit(failed === 0 ? 0 : 1)
