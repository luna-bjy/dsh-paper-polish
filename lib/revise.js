/**
 * Cloud rewrite and review lanes: fan out to several routes, gate every
 * candidate through the deterministic guard, refine the failures once with the
 * checker report fed back, and only then pick a winner. The model output is
 * never trusted because it claims to be good; it wins because it passed.
 * @module
 */

import { selectRoutes, callModel, mapLimit, parseJsonObject, chunkText, spendNow, discover, forgetCatalog } from './cloud.js'
import { rewritePrompt, reviewPrompt, refinePrompt, MODES, RUBRIC } from './prompts.js'
import { assessEnglish } from './english.js'
import { collectFacts, summarizeFacts } from './facts.js'
import { scan } from './scan.js'
import { check } from './check.js'
import { guardUnit, hardReasons } from './guard.js'
import { classifyUnit, routesForUnit, UNIT_KINDS } from './router.js'
import { noteFallback, noteRouting, noteGuard } from './state.js'
import { extractFormulas, stripFormulas } from './formula.js'

/**
 * Rewrite one excerpt through the cloud panel.
 * @param {object} llm - the `llm` service.
 * @param {{ text: string, mode?: string, target?: string, models?: string[], variants?: number, keepTerms?: string[], note?: string, refine?: boolean, chunk?: boolean, temperature?: number[] }} input - request.
 * @param {object} cfg - resolved plugin config.
 * @param {AbortSignal} [signal] - cancellation.
 * @returns {Promise<object>} chosen text, candidate table, guards, and spend.
 */
export async function cloudRewrite(llm, input, cfg, signal) {
  const cloud = cfg.cloud
  const text = String(input?.text ?? '')
  if (text.trim().length === 0) return { status: 'error', error: 'text is empty' }
  if (text.length > cloud.maxInputChars) {
    return { status: 'error', error: `输入 ${text.length} 字超过预算上限 ${cloud.maxInputChars}；按小节分批调用` }
  }
  const mode = MODES[input.mode] !== undefined ? input.mode : 'academic'
  const target = ['en', 'zh', 'auto'].includes(input.target) ? input.target : 'auto'
  const refine = input.refine !== false
  const facts = collectFacts(text)

  // Differentiated routing: the paragraph class decides which presets are asked,
  // so a derivation goes to a reasoning engine and an abstract to a stylist.
  const detail = classifyUnit(text, { heading: input.heading, format: input.format ?? 'tex' })
  const kind = UNIT_KINDS.includes(input.unitKind) ? input.unitKind : detail.kind
  const asked = Array.isArray(input.models) && input.models.length > 0 ? input.models : routesForUnit(kind, cfg).routes
  const routeSource = Array.isArray(input.models) && input.models.length > 0
    ? 'args.models'
    : routesForUnit(kind, cfg).source
  let { chosen, rejected } = await selectRoutes(llm, {
    models: asked,
    count: clampInt(input.variants ?? cloud.variants, 1, 4),
    refresh: asked.length > 0,
  })
  if (chosen.length === 0 && asked.length > 0) {
    // Degradation: a configured preset route that is not usable right now must not
    // stall the pipeline — fall back to auto-selection and log why.
    noteFallback({ from: asked.join(', '), to: 'auto', reason: 'preset route unavailable' })
    const retry = await selectRoutes(llm, { models: [], count: clampInt(input.variants ?? cloud.variants, 1, 4) })
    chosen = retry.chosen
    rejected = retry.rejected.length > 0 ? retry.rejected : [`路由表 ${asked.join(', ')} 当前不可用`]
  }
  if (chosen.length === 0) {
    return {
      status: 'unavailable',
      error: '没有可用的文本模型路由',
      unitKind: kind,
      ...(rejected.length > 0 ? { rejected } : {}),
      hint: '用 polish_models 查看已注册 provider；或在 cloud.models / routing 里写 "provider/model"。云端不可用时改用 polish_scan + polish_check 手工润色。',
    }
  }
  noteRouting({ kind, source: routeSource, routes: chosen.map(row => `${row.provider}/${row.model}`) })

  const planned = (input.chunk === false ? 1 : chunkText(text, cloud.chunkChars).length) * chosen.length
  if (spendNow().calls + planned > cloud.maxCalls) {
    return {
      status: 'over-budget',
      error: `本次需 ${planned} 次模型调用，超过 maxCalls=${cloud.maxCalls}（本插件已用 ${spendNow().calls} 次）`,
      hint: '缩小输入，或提高 cloud.maxCalls / 降低 cloud.variants',
    }
  }

  const chunks = input.chunk === false ? [text] : chunkText(text, cloud.chunkChars)
  const temps = Array.isArray(input.temperature) ? input.temperature : (Array.isArray(cloud.temperature) ? cloud.temperature : [cloud.temperature])
  // One acceptance function for every candidate: facts, formulas byte-identical,
  // assumptions intact, and the configurable retention floor.
  const judgeBlock = (chunk, revised) => {
    const outcome = guardUnit(chunk, revised, input.format ?? 'tex', {
      ...(cfg.guard?.minRetention === undefined ? {} : { minRetention: cfg.guard.minRetention }),
      maxChangeRatio: cfg.maxChangeRatio,
      protectedPhrases: cfg.guard?.protectedPhrases ?? [],
      forbidden: cfg.forbidden ?? [],
      formulaIsolation: cfg.guard?.formulaIsolation !== false,
      ...(input.heading === undefined ? {} : { heading: input.heading }),
      checkRows: 6,
    })
    noteGuard({ ...outcome, formulas: extractFormulas(chunk, input.format ?? 'tex').length })
    return outcome
  }
  const jobs = []
  // A chunk whose only content is maths has nothing to edit: sending it out wastes a
  // call and the model cannot echo a placeholder it never saw, so it stays verbatim.
  const formulaOnly = new Set()
  chunks.forEach((chunk, chunkIndex) => {
    const naked = stripFormulas(chunk, input.format ?? 'tex').replace(/[\s\\{}[\]()$%&#_^]/g, '')
    if (naked.length < 12) {
      formulaOnly.add(chunkIndex)
      return
    }
    chosen.forEach((route, routeIndex) => {
      jobs.push({ chunk, chunkIndex, route, temperature: Number(temps[routeIndex % temps.length]) ?? 0.4 })
    })
  })

  const results = await mapLimit(jobs, cloud.concurrency, async (job) => {
    const base = { chunkIndex: job.chunkIndex, route: `${job.route.provider}/${job.route.model}`, mode, temperature: job.temperature }
    const prompt = rewritePrompt({
      text: job.chunk,
      mode,
      target: target === 'auto' ? detectTarget(job.chunk) : target,
      section: input.section,
      facts,
      keepTerms: input.keepTerms ?? [],
      extra: input.note ?? '',
      styleNote: cfg.styleNote ?? '',
    })
    let call
    try {
      call = await callModel(llm, {
        ...job.route,
        system: prompt.system,
        user: prompt.user,
        temperature: job.temperature,
        maxTokens: cloud.maxTokens,
        ...(cloud.reasoningEffort === undefined ? {} : { reasoningEffort: cloud.reasoningEffort }),
        timeoutMs: cloud.timeoutMs,
        ...(signal === undefined ? {} : { signal }),
      })
    } catch (error) {
      return { ...base, error: error.message }
    }
    const parsed = parseJsonObject(call.text)
    let revised = pickRevised(parsed.value, call.text, parsed.degraded)
    if (revised === undefined) return { ...base, error: '模型没有返回可解析的 revised 字段', ms: call.ms }
    let judged = judgeBlock(job.chunk, revised)
    let guard = judged.guard
    let verdict = judged.verdict
    let flagged = judged.flagged
    let refineUsed = false
    if ((verdict === 'fail' || flagged) && refine) {
      const report = verdict === 'fail' ? guard : retentionReport(judged)
      const again = refinePrompt(job.chunk, revised, report, facts, cfg.styleNote)
      try {
        const second = await callModel(llm, {
          ...job.route,
          system: again.system,
          user: again.user,
          temperature: Math.max(0.1, job.temperature - 0.2),
          maxTokens: cloud.maxTokens,
          timeoutMs: cloud.timeoutMs,
          ...(signal === undefined ? {} : { signal }),
        })
        const parsedSecond = parseJsonObject(second.text)
        const revised2 = pickRevised(parsedSecond.value, second.text, parsedSecond.degraded)
        if (revised2 !== undefined) {
          const judged2 = judgeBlock(job.chunk, revised2)
          if (rankOutcome(judged2) >= rankOutcome(judged)) {
            revised = revised2
            judged = judged2
            guard = judged2.guard
            verdict = judged2.verdict
            flagged = judged2.flagged
            call = { ...call, ms: call.ms + second.ms, usage: addUsage(call.usage, second.usage) }
          }
          refineUsed = true
        }
      } catch {
        refineUsed = true
      }
    }
    const diag = scan(revised, { maxWords: cfg.maxSentenceWords, maxChars: cfg.maxSentenceChars })
    const hard = hardReasons(judged.reasons).length
    // A candidate that changes nothing is not a successful edit: it passes every
    // conservation check precisely by doing no work, so it must lose to any candidate
    // that actually improved the prose, and be reported as "unchanged" when nothing moved.
    const unchanged = (guard.metrics.changeRatio ?? 0) < 0.02
    const score = diag.score
      - 12 * guard.violations.length
      - 10 * hard
      - 3 * guard.advisories.length
      - (flagged ? 6 : 0)
      + (guard.metrics.retention >= 0.7 ? 4 : 0)
      - (guard.metrics.lengthRatio > 1.25 || guard.metrics.lengthRatio < 0.75 ? 5 : 0)
      - (unchanged ? 70 : 0)
    return {
      ...base,
      unchanged,
      score: Math.round(score),
      verdict,
      flagged,
      blocked: hardReasons(judged.reasons).map(row => row.kind),
      revised,
      guard,
      diagScore: diag.score,
      refined: refineUsed,
      ms: call.ms,
      usage: call.usage,
      changed: Array.isArray(parsed.value?.changes) ? parsed.value.changes.slice(0, 8) : [],
      unresolved: Array.isArray(parsed.value?.unresolved) ? parsed.value.unresolved.slice(0, 5) : [],
    }
  })

  const failures = results.filter(row => row.error !== undefined)
  const usable = results.filter(row => row.error === undefined)
  if (usable.length === 0) {
    if (jobs.length === 0) {
      return {
        status: 'noop',
        revised: chunks.join('\n\n'),
        changed: 0,
        blocks: chunks.length,
        note: '这一段没有可改写的散文（只有公式或内容过短），已原样保留。',
        unitKind: kind,
        routing: { kind, source: routeSource, signals: detail.signals, routes: chosen.map(route => `${route.provider}/${route.model}`) },
        spend: spendNow(),
      }
    }
    const why = [...new Set(failures.map(row => `${row.route}: ${String(row.error ?? '无响应').slice(0, 90)}`))]
    return {
      status: 'failed',
      error: `${results.length} 次云端调用全部失败 — ${why.slice(0, 3).join(' / ') || '无可用路由'}`,
      failures: failures.map(row => ({ route: row.route, error: row.error })),
      hint: '常见原因是路由超时或返回非 JSON：可提高 cloud.timeoutMs、换 provider，或缩短单次段落；公式块不会被发送。',
      unitKind: kind,
      routing: { kind, source: routeSource, signals: detail.signals, routes: chosen.map(route => `${route.provider}/${route.model}`) },
      spend: spendNow(),
    }
  }

  const perBlock = []
  const merged = []
  let fellBack = 0
  let flaggedBlocks = 0
  let unchangedBlocks = 0
  let keptVerbatim = 0

  // Degradation: a block that every chosen route failed to serve gets one attempt
  // on a spare route, so a single 404/timeout does not silently keep the original.
  const unserved = chunks.map((chunk, index) => index)
    .filter(index => !formulaOnly.has(index) && !usable.some(row => row.chunkIndex === index))
  if (unserved.length > 0) {
    const catalog = await discover(llm, false)
    const usedKeys = new Set(chosen.map(route => `${route.provider}/${route.model}`))
    for (const index of unserved) {
      const spare = catalog.find(row => row.usable && !usedKeys.has(`${row.provider}/${row.model}`))
      if (spare === undefined) break
      const route = { provider: spare.provider, model: spare.model, name: spare.name }
      try {
        const prompt = rewritePrompt({
          text: chunks[index],
          mode,
          target: target === 'auto' ? detectTarget(chunks[index]) : target,
          section: input.section,
          facts,
          keepTerms: input.keepTerms ?? [],
          extra: input.note ?? '',
          styleNote: cfg.styleNote ?? '',
        })
        const call = await callModel(llm, {
          ...route,
          system: prompt.system,
          user: prompt.user,
          temperature: Number(temps[0]) || 0.4,
          maxTokens: cloud.maxTokens,
          timeoutMs: cloud.timeoutMs,
          ...(signal === undefined ? {} : { signal }),
        })
        const parsed = parseJsonObject(call.text)
        const revised = pickRevised(parsed.value, call.text, parsed.degraded)
        if (revised === undefined) throw new Error('no revised field')
        const judged = judgeBlock(chunks[index], revised)
        usable.push({
          chunkIndex: index,
          route: `${route.provider}/${route.model}`,
          mode,
          temperature: Number(temps[0]) || 0.4,
          score: judged.verdict === 'pass' ? 60 : 40,
          verdict: judged.verdict,
          flagged: judged.flagged,
          blocked: hardReasons(judged.reasons).map(row => row.kind),
          revised,
          guard: judged.guard,
          diagScore: scan(revised, { maxWords: cfg.maxSentenceWords, maxChars: cfg.maxSentenceChars }).score,
          refined: false,
          ms: call.ms,
          usage: call.usage,
          changed: [],
          unresolved: [],
          spare: true,
        })
        noteFallback({ from: chosen.map(row => `${row.provider}/${row.model}`).join(', ') || '(none)', to: `${route.provider}/${route.model}`, reason: `block ${index + 1} unserved` })
      } catch (error) {
        noteFallback({ from: chosen.map(row => `${row.provider}/${row.model}`).join(', ') || '(none)', to: '(none)', reason: `block ${index + 1}: ${String(error?.message ?? error).slice(0, 80)}` })
      }
    }
  }

  chunks.forEach((chunk, chunkIndex) => {
    if (formulaOnly.has(chunkIndex)) {
      keptVerbatim += 1
      perBlock.push({ block: chunkIndex + 1, source: chunk, best: '(公式块，原样保留)', adopted: false, verbatim: true, options: [], degraded: false })
      merged.push(chunk)
      return
    }
    const rows = usable.filter(row => row.chunkIndex === chunkIndex)
    const best = rows.slice().sort((a, b) => b.score - a.score)[0]
    if (best === undefined) {
      fellBack += 1
      perBlock.push({ block: chunkIndex + 1, source: chunk, best: '(no route)', adopted: false, options: [], degraded: true })
      merged.push(chunk)
      return
    }
    if (best.flagged) flaggedBlocks += 1
    if (best.unchanged) unchangedBlocks += 1
    perBlock.push({
      block: chunkIndex + 1,
      source: chunk,
      best: best.route,
      adopted: best.verdict !== 'fail' && best.unchanged !== true,
      unchanged: best.unchanged === true,
      flagged: best.flagged === true,
      ...(best.blocked?.length ? { blocked: best.blocked } : {}),
      options: rows.map(row => ({
        route: row.route,
        verdict: row.verdict,
        score: row.score,
        refined: row.refined === true,
        ...(row.flagged ? { flagged: true } : {}),
        ...(row.spare ? { spare: true } : {}),
      })),
    })
    if (best.verdict === 'fail') {
      fellBack += 1
      merged.push(chunk)
    } else merged.push(best.revised)
  })

  const assembled = merged.join('\n\n')
  const fullOutcome = judgeBlock(text, assembled)
  const fullGuard = fullOutcome.guard
  const finalVerdict = fullOutcome.verdict === 'fail' || fellBack === chunks.length
    ? 'rejected-by-guard'
    : fellBack > 0 || fullOutcome.flagged ? 'partial' : 'ok'
  const bestCandidate = usable.slice().sort((a, b) => b.score - a.score)[0]
  const whyRejected = finalVerdict === 'rejected-by-guard' && bestCandidate !== undefined
    ? {
        verdict: bestCandidate.guard.verdict,
        metrics: bestCandidate.guard.metrics,
        violations: bestCandidate.guard.violations,
        advisories: bestCandidate.guard.advisories,
        table: bestCandidate.guard.table,
      }
    : fullGuard

  return {
    status: finalVerdict,
    mode,
    target,
    unitKind: kind,
    routing: { kind, source: routeSource, signals: detail.signals, routes: chosen.map(route => `${route.provider}/${route.model}`) },
    routes: chosen.map(route => `${route.provider}/${route.model}`),
    ...(rejected.length > 0 ? { rejected } : {}),
    facts: summarizeFacts(facts),
    blocks: chunks.length,
    flagged: flaggedBlocks,
    unchanged: unchangedBlocks,
    verbatim: keptVerbatim,
    best: finalVerdict === 'rejected-by-guard' ? undefined : assembled,
    ...(target === 'en' && typeof assembled === 'string' && assembled.length > 0
      ? { english: assessEnglish(assembled, { format: input.format ?? 'tex', section: input.section, limit: 8 }) }
      : {}),
    ...(finalVerdict === 'rejected-by-guard' ? { keptOriginal: text } : {}),
    guard: whyRejected,
    guardNotes: (fullOutcome.reasons ?? []).map(row => ({ kind: row.kind, detail: row.detail })),
    perBlock,
    candidates: usable.map(row => ({
      route: row.route,
      block: row.chunkIndex + 1,
      verdict: row.verdict,
      score: row.score,
      retention: row.guard.metrics.retention,
      change: row.guard.metrics.changeRatio,
      unchanged: row.unchanged === true,
      refined: row.refined === true,
      ...(row.flagged ? { flagged: true } : {}),
      ...(row.spare ? { spare: true } : {}),
      ms: row.ms,
      unresolved: row.unresolved,
      // The panel and the pipeline need the actual text to offer a per-candidate
      // adopt/keep choice; a plain rewrite request can drop it to stay compact.
      ...(input.includeText === false ? {} : { revised: row.revised }),
    })),
    ...(failures.length > 0 ? { failures: failures.map(row => ({ route: row.route, block: row.chunkIndex + 1, error: row.error })) } : {}),
    spend: spendNow(),
  }
}

/** Rank one judged candidate: verdict first, then hard blocks, then retention. */
function rankOutcome(outcome) {
  const hard = hardReasons(outcome.reasons).length
  return (outcome.verdict === 'pass' ? 2 : outcome.verdict === 'warn' ? 1 : 0) * 10 - hard * 2 - (outcome.flagged ? 1 : 0)
}

/** Shape a flagged-only outcome into the report form refinePrompt expects. */
function retentionReport(outcome) {
  return {
    ...outcome.guard,
    violations: [{
      kind: 'low_retention',
      detail: `原句内容保留 ${Math.round((outcome.keepRatio ?? outcome.retention) * 100)}% 低于阈值 ${Math.round(outcome.minRetention * 100)}%`,
      fix: '减小改写幅度：保留原句式主干，只替换词语与连接',
    }],
  }
}

/**
 * Independent cloud reviewers plus local aggregation of their disagreements.
 * @param {object} llm - the `llm` service.
 * @param {{ text: string, focus?: string, models?: string[], variants?: number }} input - request.
 * @param {object} cfg - resolved plugin config.
 * @param {AbortSignal} [signal] - cancellation.
 * @returns {Promise<object>} consensus findings, per-dimension scores, and dissent.
 */
export async function cloudReview(llm, input, cfg, signal) {
  const text = String(input?.text ?? '')
  if (text.trim().length === 0) return { status: 'error', error: 'text is empty' }
  const facts = collectFacts(text)
  const local = scan(text, { maxWords: cfg.maxSentenceWords, maxChars: cfg.maxSentenceChars })
  const { chosen, rejected } = await selectRoutes(llm, {
    models: Array.isArray(input.models) && input.models.length > 0 ? input.models : cfg.cloud.models,
    count: clampInt(input.variants ?? cfg.cloud.variants, 1, 4),
    refresh: input.models !== undefined,
  })
  if (chosen.length === 0) {
    return { status: 'unavailable', error: '没有可用的文本模型路由', localScore: local.score, ...(rejected.length > 0 ? { rejected } : {}) }
  }
  const prompt = reviewPrompt({ text: text.slice(0, cfg.cloud.maxInputChars), focus: input.focus, facts, styleNote: cfg.styleNote ?? '' })
  const results = await mapLimit(chosen, cfg.cloud.concurrency, async (route) => {
    try {
      const call = await callModel(llm, {
        ...route,
        system: prompt.system,
        user: prompt.user,
        temperature: 0.2,
        maxTokens: cfg.cloud.maxTokens,
        timeoutMs: cfg.cloud.timeoutMs,
        ...(signal === undefined ? {} : { signal }),
      })
      const parsed = parseJsonObject(call.text)
      if (parsed.value === undefined) return { route: `${route.provider}/${route.model}`, error: '评审输出不是 JSON' }
      return {
        route: `${route.provider}/${route.model}`,
        scores: parsed.value.scores ?? {},
        findings: Array.isArray(parsed.value.findings) ? parsed.value.findings : [],
        verdict: typeof parsed.value.verdict === 'string' ? parsed.value.verdict : '',
      }
    } catch (error) {
      return { route: `${route.provider}/${route.model}`, error: error.message }
    }
  })

  const ok = results.filter(row => row.error === undefined)
  const buckets = new Map()
  for (const review of ok) {
    for (const finding of review.findings) {
      const key = `${finding.dimension ?? 'other'}|${String(finding.where ?? '').replace(/\s+/g, '').slice(0, 14)}`
      const bucket = buckets.get(key) ?? { dimension: finding.dimension ?? 'other', where: finding.where ?? '', votes: [], severities: [], fixes: [] }
      bucket.votes.push(review.route)
      bucket.severities.push(finding.severity ?? 'medium')
      if (typeof finding.fix === 'string') bucket.fixes.push(finding.fix)
      buckets.set(key, bucket)
    }
  }
  const consensus = [...buckets.values()]
    .map(bucket => ({
      dimension: bucket.dimension,
      where: bucket.where,
      severity: bucket.severities.includes('high') ? 'high' : bucket.severities.includes('medium') ? 'medium' : 'low',
      votes: bucket.votes.length,
      reviewers: bucket.votes,
      fix: bucket.fixes[0] ?? '',
    }))
    .sort((a, b) => b.votes - a.votes || severityRank(b.severity) - severityRank(a.severity))
    .slice(0, 20)
  const solo = consensus.filter(row => row.votes === 1)
  const scores = {}
  for (const item of RUBRIC) {
    const values = ok.map(review => Number(review.scores?.[item.id])).filter(Number.isFinite)
    scores[item.id] = values.length === 0 ? null : Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 10) / 10
  }

  return {
    status: ok.length === 0 ? 'failed' : 'ok',
    reviewers: ok.map(review => review.route),
    ...(results.filter(row => row.error !== undefined).length > 0
      ? { failures: results.filter(row => row.error !== undefined).map(row => ({ route: row.route, error: row.error })) }
      : {}),
    scores,
    rubric: RUBRIC,
    consensus,
    dissent: solo.map(row => `${row.dimension}: ${row.where}`),
    localScore: local.score,
    localCounters: local.counters,
    spend: spendNow(),
  }
}

/**
 * Report what the cloud lane can actually reach right now.
 * @param {object} llm - the `llm` service.
 * @param {object} cfg - resolved plugin config.
 * @param {boolean} refresh - force rediscovery.
 * @returns {Promise<object>} providers, models, defaults, and spend.
 */
export async function cloudStatus(llm, cfg, refresh = false) {
  if (refresh) forgetCatalog()
  const catalog = await discover(llm, refresh)
  const { chosen } = await selectRoutes(llm, { models: cfg.cloud.models, count: cfg.cloud.variants })
  return {
    providers: [...new Set(catalog.map(row => row.provider))],
    models: catalog.map(row => ({
      route: `${row.provider}/${row.model}`,
      usable: row.usable,
      ...(row.name === row.model ? {} : { name: row.name }),
      ...(row.note === undefined ? {} : { note: row.note }),
    })),
    selected: chosen.map(route => `${route.provider}/${route.model}`),
    policy: {
      preset: cfg.preset,
      presetLabel: cfg.presetLabel,
      variants: cfg.cloud.variants,
      concurrency: cfg.cloud.concurrency,
      chunkChars: cfg.cloud.chunkChars,
      maxCalls: cfg.cloud.maxCalls,
      maxInputChars: cfg.cloud.maxInputChars,
      timeoutMs: cfg.cloud.timeoutMs,
      refineRounds: cfg.cloud.refineRounds,
      temperature: cfg.cloud.temperature,
    },
    spend: spendNow(),
    modes: Object.keys(MODES),
  }
}

/** Accept a `revised` field, or fall back to the raw text when the model ignored the shape. */
function pickRevised(value, raw, degraded) {
  if (value !== undefined && typeof value.revised === 'string' && value.revised.trim().length > 0) return value.revised.trim()
  if (value !== undefined) return undefined
  const text = String(raw ?? '').trim()
  return degraded && text.length > 0 && !text.startsWith('{') ? text : undefined
}

/** Higher is safer; used to keep the better refine attempt. */
function rankGuard(guard) {
  return (guard.verdict === 'pass' ? 2 : guard.verdict === 'warn' ? 1 : 0) * 10 - guard.violations.length
}

/** Sum two usage records. */
function addUsage(a, b) {
  const out = { ...(a ?? {}), ...(b ?? {}) }
  out.inputTokens = (a?.inputTokens ?? 0) + (b?.inputTokens ?? 0)
  out.outputTokens = (a?.outputTokens ?? 0) + (b?.outputTokens ?? 0)
  return out
}

/** Dominant language of a span. */
function detectTarget(text) {
  const latin = (text.match(/[A-Za-z]/g) ?? []).length
  const cjk = (text.match(/[\u4e00-\u9fff]/g) ?? []).length
  return latin > cjk * 1.5 ? 'en' : 'zh'
}

function severityRank(value) {
  return value === 'high' ? 2 : value === 'medium' ? 1 : 0
}

function clampInt(value, low, high) {
  const num = Number(value)
  return Number.isFinite(num) ? Math.max(low, Math.min(high, Math.floor(num))) : low
}
