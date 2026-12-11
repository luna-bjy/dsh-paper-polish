/**
 * Roll-up report for one polishing round.
 *
 * The pieces are measured elsewhere — token spend in `cloud.js`, cache hit rate in
 * `cache.js`, routing and degradation in `state.js`, guard tallies in `state.js`,
 * terminology edits in `state.js`, plus the maths/reference/trace scanners.
 *
 * This module has exactly one measurement layer, {@link collectAudit}, and two
 * renderers on top of it: {@link buildAudit} for the Markdown a human reads, and the
 * dashboard panel's audit board. Both consume the same object, so the report and the
 * board can never disagree about how much was spent or how many blocks failed.
 * @module
 */

/**
 * Measure one round into a single structured object. Every field is JSON-safe and
 * every missing input degrades to an explicit zero or `null`, never a guess.
 * @param {{
 *   source?: string, format?: string, template?: string, durationMs?: number,
 *   spend?: object, cache?: object, cacheTop?: object[],
 *   totals?: object, jobs?: object[], routing?: object, fallbacks?: object[], terms?: object[], guards?: object,
 *   pipeline?: object, apply?: object, diff?: object, math?: object, refs?: object, trace?: object, rubric?: object,
 *   lint?: object, preflight?: object, glossary?: object, artifacts?: string[], todos?: string[]
 * }} input - collected facts (any part may be absent).
 * @returns {object} structured audit data.
 */
export function collectAudit(input = {}) {
  const warnings = []
  const pipeline = input.pipeline ?? {}
  const stats = pipeline.stats ?? {}
  const spend = input.spend ?? {}
  const cache = input.cache ?? {}
  const routingLog = input.routing?.log ?? {}
  const guards = input.guards ?? {}
  const math = input.math ?? {}
  const refs = input.refs ?? {}
  const trace = input.trace ?? {}
  const lint = input.lint ?? {}
  const rubric = input.rubric ?? {}
  const preflight = input.preflight ?? {}

  const calls = num(spend.calls)
  const tokensIn = num(spend.inputTokens)
  const tokensOut = num(spend.outputTokens)
  const perCall = calls > 0 ? Math.round((tokensIn + tokensOut) / calls) : 0
  const rewritten = num(stats.rewritten)
  const flagged = num(stats.flagged ?? guards.flagged)
  const rate = cache.hitRate === null || cache.hitRate === undefined ? null : Math.round(Number(cache.hitRate) * 100)

  if (calls === 0) warnings.push('本轮没有任何模型调用记录：如果确实没跑云端，报告里的成本为零是准确的。')
  if (num(input.glossary?.conflicts) > 0) warnings.push(`术语表存在 ${num(input.glossary.conflicts)} 组冲突，流水线会停在起点：先用 polish_glossary(action=conflicts) 处理。`)
  if (flagged > 0) warnings.push(`${flagged} 段因保留率低于阈值未采纳（状态=待重写）：用 polish_versions(action=states, status=rewrite) 取出清单。`)
  if (num(refs.stats?.high ?? 0) > 0) warnings.push(`存在 ${num(refs.stats.high)} 处高危引用问题（断链/虚引），编译前必须处理。`)
  // A preflight already folds lint in: don't emit both a lint warning and a
  // preflight warning for the same hard fault.
  if (input.preflight === undefined) {
    if (input.lint?.verdict === 'fail') {
      warnings.push(`交付前写作门 FAIL：${(input.lint.todos ?? []).length} 处硬伤（LaTeX 转义/全角标点/引用格式等），见「交付前写作门」段，polish_lint 的 todos 清零再投。`)
    } else if (input.lint?.verdict === 'warn') {
      warnings.push(`写作 lint 有 ${num(input.lint?.stats?.findings?.warn)} 处 WARN：多为无数据强断词或 GPT 句式，建议处理。`)
    }
  } else if (preflight.verdict === 'fail') {
    warnings.push(`投稿前体检 FAIL：${(preflight.blockers ?? []).length} 项阻断（${(preflight.blockers ?? []).join('、')}），见「投稿前体检」段，修完再投。`)
  } else if (preflight.verdict === 'warn') {
    warnings.push(`投稿前体检 WARN：${(preflight.advisories ?? []).length} 项建议复核（${(preflight.advisories ?? []).join('、')}），准备度 ${num(preflight.score)}/100，无阻断。`)
  }

  if (num(input.humanize?.residual) > 0) {
    warnings.push(`${num(input.humanize.residual)} 处引导套话或空转评价仍在：polish_humanize(action=deai) 零成本去掉能自动处理的部分，其余按处方人工改。`)
  }

  if (input.math === undefined && input.refs === undefined && input.trace === undefined && input.lint === undefined) {
    warnings.push('本轮没有稿件被扫描（未指定文件，或扫描器被关闭）：成本、缓存、守卫与路由仍然准确，稿件风险四项为空。')
  }

  const terms = input.terms ?? []
  const preflightTodos = (preflight.todo ?? []).map(String).slice(0, 8)
  // When preflight is present it already carries the lint findings with a
  // [写作门（lint）] prefix. Keep only lint todos that are NOT already covered,
  // then de-duplicate the merged list without losing insertion order.
  const lintFailTodos = (input.lint?.todos ?? []).map(String).slice(0, 8).filter(
    item => input.preflight === undefined || !preflightTodos.some(row => row.includes(item)),
  )
  const todos = [...new Set([
    ...(input.todos ?? []), ...(rubric.todos ?? []), ...lintFailTodos, ...preflightTodos,
  ].map(String))]

  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    source: input.source ?? '(未指定)',
    format: input.format ?? '',
    template: input.template ?? 'general',

    overview: {
      units: num(stats.units),
      prose: num(stats.prose),
      processed: num(stats.processed),
      rewritten,
      kept: num(stats.kept),
      flagged,
      scoreBefore: num(stats.scoreBefore),
      scoreAfter: num(stats.scoreAfter),
      durationMs: Number.isFinite(Number(input.durationMs)) ? num(input.durationMs) : null,
      artifacts: input.artifacts ?? [],
    },

    tokens: {
      calls,
      failed: num(spend.failed),
      cached: num(spend.cached),
      in: tokensIn,
      out: tokensOut,
      total: tokensIn + tokensOut,
      perCall,
      perRewritten: rewritten > 0 ? Math.round((tokensIn + tokensOut) / rewritten) : 0,
      ms: num(spend.ms),
      msPerCall: calls > 0 ? Math.round(num(spend.ms) / calls) : 0,
    },

    cache: {
      lookups: num(cache.lookups),
      hits: num(cache.hits),
      misses: num(cache.misses),
      hitRate: rate,
      entries: num(cache.entries),
      bytes: num(cache.bytes),
      maxEntries: num(cache.limits?.maxEntries),
      maxBytes: num(cache.limits?.maxBytes),
      ttlSeconds: Math.round(num(cache.limits?.defaultTtlMs) / 1000),
      stored: num(cache.stored),
      evicted: num(cache.evicted),
      expired: num(cache.expired),
      byNamespace: Object.entries(cache.byNamespace ?? {}).map(([ns, count]) => ({ ns, count: num(count) })),
      top: (input.cacheTop ?? []).slice(0, 6).map(row => ({
        namespace: String(row.namespace ?? ''),
        hits: num(row.hits),
        bytes: num(row.bytes),
        ageMs: num(row.ageMs),
      })),
      lowHitRate: rate !== null && rate < 10 && num(cache.lookups) > 5,
    },

    routing: {
      decisions: num((routingLog.table ?? []).reduce((sum, row) => sum + num(row.decisions), 0)),
      routed: num(input.totals?.routed),
      kinds: (routingLog.table ?? []).map(row => ({
        kind: String(row.kind ?? ''),
        decisions: num(row.decisions),
        routes: (row.routes ?? []).map(item => ({ route: String(item.route ?? ''), count: num(item.count) })),
      })),
      presets: (input.routing?.table ?? []).map(row => ({
        kind: String(row.kind ?? ''),
        label: String(row.label ?? (input.routing?.labels ?? {})[row.kind] ?? row.kind ?? ''),
        // Preset rows carry bare route strings; decision rows carry {route,count}.
        // Normalise here so no renderer can ever print "[object Object]".
        routes: (Array.isArray(row.routes) ? row.routes : [])
          .map(item => (typeof item === 'string' ? item : String(item?.route ?? '')))
          .filter(Boolean),
        source: String(row.source ?? 'auto'),
      })),
      fallbacks: (input.fallbacks ?? []).slice(0, 12).map(row => ({
        from: String(row.from ?? '(none)'),
        to: String(row.to ?? '(none)'),
        reason: String(row.reason ?? ''),
        at: Number.isFinite(Number(row.at)) ? Number(row.at) : null,
      })),
    },

    guards: {
      pass: num(guards.pass),
      warn: num(guards.warn),
      fail: num(guards.fail),
      flagged,
      formulas: num(guards.formulas),
      reasons: Object.entries(guards.byReason ?? {}).sort((a, b) => num(b[1]) - num(a[1]))
        .map(([kind, count]) => ({ kind, count: num(count) })),
      diffText: input.diff?.text ?? '',
      applied: input.apply === undefined ? null : num(input.apply.applied),
      rejected: input.apply === undefined ? null : num((input.apply.rejected ?? []).length),
    },

    terms: {
      entries: num(input.glossary?.entries),
      events: terms.length,
      added: [...new Set(terms.flatMap(row => row.added ?? []))],
      updated: [...new Set(terms.flatMap(row => row.updated ?? []))],
      removed: [...new Set(terms.flatMap(row => row.removed ?? []))],
      conflicts: num(input.glossary?.conflicts),
      violations: num(input.glossary?.violations),
    },

    rules: {
      protectedPhrases: (input.rules?.protectedPhrases ?? []).map(String),
      forbiddenKeywords: (input.rules?.forbiddenKeywords ?? []).map(String),
      minRetention: num(input.rules?.minRetention),
      formulaIsolation: input.rules?.formulaIsolation !== false,
    },

    scanners: {
      math: {
        verdict: math.verdict ?? '未检查',
        formulas: num(math.stats?.formulas),
        undefinedSymbols: num(math.stats?.undefinedSymbols),
        conflicts: num(math.stats?.conflicts),
        unitIssues: num(math.stats?.unitIssues),
        refIssues: num(math.stats?.refIssues),
        high: (math.findings ?? []).filter(row => row.severity === 'high').slice(0, 8)
          .map(row => ({ where: String(row.where ?? ''), kind: String(row.kind ?? ''), detail: String(row.detail ?? '') })),
        rest: (math.findings ?? []).filter(row => row.severity !== 'high').slice(0, 6)
          .map(row => ({ where: String(row.where ?? ''), kind: String(row.kind ?? ''), detail: String(row.detail ?? '') })),
      },
      refs: {
        verdict: refs.verdict ?? '未检查',
        labels: num(refs.stats?.labels),
        referenced: num(refs.stats?.referenced),
        figures: num(refs.stats?.figures),
        tables: num(refs.stats?.tables),
        captions: num(refs.stats?.captions),
        bibitems: num(refs.stats?.bibitems),
        cited: num(refs.stats?.cited),
        high: num(refs.stats?.high),
        findings: (refs.findings ?? []).slice(0, 10)
          .map(row => ({
            severity: String(row.severity ?? 'low'),
            where: String(row.where ?? ''),
            kind: String(row.kind ?? ''),
            target: String(row.target ?? ''),
            detail: String(row.detail ?? ''),
          })),
      },
      trace: {
        score: num(trace.score),
        verdict: trace.verdict ?? '未检查',
        sentences: num(trace.stats?.sentences),
        risky: num(trace.stats?.risky),
        lengthCV: num(trace.stats?.lengthCV),
        hotspots: (trace.hotspots ?? []).slice(0, 8).map(row => ({
          line: num(row.line),
          risk: num(row.risk),
          flags: (row.flags ?? []).map(String),
          text: String(row.text ?? '').slice(0, 70),
        })),
      },
      rubric: {
        templateLabel: rubric.templateLabel ?? '未检查',
        score: num(rubric.score),
        requiredMissing: num(rubric.stats?.requiredMissing),
        missing: (rubric.missing ?? []).filter(row => row.required).map(row => String(row.label ?? '')),
      },
      lint: {
        verdict: lint.verdict ?? '未检查',
        lang: String(lint.lang ?? ''),
        fail: num(lint.stats?.findings?.fail),
        warn: num(lint.stats?.findings?.warn),
        info: num(lint.stats?.findings?.info),
        latexUnescaped: num(lint.stats?.latexUnescaped),
        fullwidthInLatin: num(lint.stats?.fullwidthInLatin),
        citationGlue: num(lint.stats?.citationGlue),
        hedgeNoData: num(lint.stats?.hedgeNoData),
        gptScore: num(lint.stats?.gptScore),
        todos: (lint.todos ?? []).map(String).slice(0, 8),
      },
      preflight: {
        verdict: preflight.verdict ?? '未检查',
        score: num(preflight.score),
        blocking: (preflight.blockers ?? []).map(String),
        advisory: (preflight.advisories ?? []).map(String),
        checks: (preflight.checks ?? []).slice(0, 12).map(row => ({
          id: String(row.id ?? ''),
          status: String(row.status ?? ''),
          blocking: row.blocking === true,
          summary: String(row.summary ?? '').slice(0, 160),
        })),
        todo: (preflight.todo ?? []).map(String).slice(0, 8),
      },
    },

    humanize: {
      score: num(input.humanize?.score),
      verdict: String(input.humanize?.verdict ?? '未检查'),
      residual: num(input.humanize?.residual),
      cliches: num(input.humanize?.features?.cliches?.hits),
      tells: num(input.humanize?.features?.tells?.count),
      burstiness: num(input.humanize?.features?.burstiness?.cv),
      burstVerdict: String(input.humanize?.features?.burstiness?.verdict ?? ''),
      openerDiversity: num(input.humanize?.features?.openers?.diversity),
      evidence: Math.round(num(input.humanize?.features?.evidence?.ratio) * 100),
      unhedged: num(input.humanize?.features?.stance?.unhedged),
      paragraphs: String(input.humanize?.features?.structure?.verdict ?? ''),
      examples: (input.humanize?.features?.tells?.examples ?? []).slice(0, 5)
        .map(row => ({ text: String(row.text ?? ''), why: String(row.why ?? '') })),
    },

    todos,
    warnings,

    // Flat copy for the tool contract and the panel header line.
    stats: {
      calls,
      tokensIn,
      tokensOut,
      cached: num(spend.cached),
      cacheHitRate: rate,
      rewritten,
      flagged,
      guardFail: num(guards.fail),
      mathVerdict: math.verdict ?? '',
      refsVerdict: refs.verdict ?? '',
      traceScore: num(trace.score),
      rubricScore: num(rubric.score),
      lintVerdict: String(lint.verdict ?? ''),
      lintFail: num(lint.stats?.findings?.fail),
      preflightVerdict: String(preflight.verdict ?? ''),
      preflightScore: num(preflight.score),
      preflightBlocking: (preflight.blockers ?? []).length,
      preflightReused: num(preflight.stats?.reused),
      todos: todos.length,
    },
  }
}

/**
 * Render an already-measured audit object. Split out so a caller that measured once
 * can render both the Markdown and the panel without re-reading the files.
 * @param {object} data - output of {@link collectAudit}.
 * @returns {{ ok: boolean, markdown: string, sections: object[], warnings: string[], stats: object }} the report.
 */
export function renderAudit(data) {
  const sections = renderSections(data)
  const header = [
    '# 润色审计报告',
    '',
    `- 时间：${new Date(data.generatedAt).toLocaleString()}`,
    `- 稿件：${data.source} · 模板：${data.template}`,
    '',
  ]
  const body = sections.map(section => `## ${section.title}\n\n${section.lines.join('\n')}`).join('\n\n')
  const footer = data.warnings.length > 0 ? `\n\n## 需要注意\n\n${data.warnings.map(line => `- ⚠ ${line}`).join('\n')}` : ''
  return {
    ok: true,
    markdown: `${header.join('\n')}${body}${footer}\n`,
    sections: sections.map(section => ({ title: section.title, lines: section.lines })),
    warnings: data.warnings,
    stats: data.stats,
    data,
  }
}

/**
 * Build the audit report: measure once with {@link collectAudit}, then render it.
 * @param {object} input - same shape as {@link collectAudit}.
 * @returns {{ ok: boolean, markdown: string, sections: object[], warnings: string[], stats: object, data: object }} the report.
 */
export function buildAudit(input = {}) {
  return renderAudit(collectAudit(input))
}

/** Render the structured data back into the human-readable section list. */
function renderSections(d) {
  const sections = []
  const push = (title, lines) => sections.push({
    title,
    lines: lines.filter(line => line !== undefined && line !== null && String(line).length > 0),
  })

  push('运行概览', [
    `- 稿件：${d.source}${d.format ? ` · 格式 ${d.format}` : ''}`,
    `- 段落：共 ${d.overview.units} · prose ${d.overview.prose} · 处理 ${d.overview.processed} · 改写 ${d.overview.rewritten} · 保留 ${d.overview.kept} · ⚑ 待重写 ${d.overview.flagged}`,
    `- 评分：${d.overview.scoreBefore} → ${d.overview.scoreAfter}（启发式，仅同稿可比）`,
    `- 耗时：${ms(d.overview.durationMs)}`,
    `- 产物：${d.overview.artifacts.length > 0 ? d.overview.artifacts.join('、') : '本轮未写文件'}`,
  ])

  push('Token 消耗', [
    `- 模型调用：${d.tokens.calls} 次（失败 ${d.tokens.failed} · 命中缓存 ${d.tokens.cached} 次未计费）`,
    `- 用量：${d.tokens.in} in / ${d.tokens.out} out tokens · 合计 ${d.tokens.total} · 单次均值 ${d.tokens.perCall}`,
    `- 墙钟：${ms(d.tokens.ms)} · 平均每调用 ${d.tokens.msPerCall} ms`,
    `- 每改写段平均：${d.tokens.perRewritten} tokens`,
  ])

  push('缓存命中率', [
    `- 查找 ${d.cache.lookups} 次 · 命中 ${d.cache.hits} · 未命中 ${d.cache.misses} · 命中率 ${d.cache.hitRate === null ? '（尚无查询）' : `${d.cache.hitRate}%`}`,
    `- 容量：${d.cache.entries} 条 / ${(d.cache.bytes / 1024).toFixed(1)} KB · 上限 ${d.cache.maxEntries} 条 / ${(d.cache.maxBytes / 1024 / 1024).toFixed(1)} MB · TTL ${d.cache.ttlSeconds}s`,
    `- 写入 ${d.cache.stored} · 逐出 ${d.cache.evicted} · 过期 ${d.cache.expired}`,
    `- 分布：${d.cache.byNamespace.map(row => `${row.ns}×${row.count}`).join(' ') || '（空）'}`,
    ...d.cache.top.map(row => `  · ${row.namespace} 命中 ${row.hits} 次 · ${(row.bytes / 1024).toFixed(1)} KB · ${Math.round(row.ageMs / 1000)}s 前`),
    d.cache.lowHitRate ? '- 建议：命中率偏低，可在面板或 polish_cache(action=prune) 清掉零命中条目，或降低 variants 复用相同 prompt' : undefined,
  ])

  push('路由分发', [
    `- 分派决策 ${d.routing.decisions} 次（本实例累计 routed ${d.routing.routed}）`,
    ...d.routing.kinds.map(row => `- ${row.kind}：${row.decisions} 次 → ${row.routes.map(item => `${item.route}×${item.count}`).join(' ')}`),
    `- 预设表：${d.routing.presets.map(row => `${row.label}=${row.routes.length > 0 ? row.routes.join('+') : 'auto'}`).join(' · ') || '（全部 auto）'}`,
    d.routing.fallbacks.length > 0
      ? [`- 降级事件 ${d.routing.fallbacks.length} 次：`, ...d.routing.fallbacks.map(row => `  · ${row.from || '(none)'} → ${row.to || '(none)'} · ${row.reason}`)]
      : ['- 降级事件：无'],
  ])

  push('段落守卫', [
    `- 判定：pass ${d.guards.pass} · warn ${d.guards.warn} · fail ${d.guards.fail} · 低保留标记 ${d.guards.flagged}`,
    `- 公式隔离：${d.guards.formulas} 处公式按字节保留，未进入模型`,
    `- 生效规则：锁定短语 ${d.rules.protectedPhrases.length} 条（${d.rules.protectedPhrases.slice(0, 6).join('、') || '无'}）、禁用词 ${d.rules.forbiddenKeywords.length} 个（${d.rules.forbiddenKeywords.slice(0, 6).join('、') || '无'}）、保留率下限 ${Math.round(d.rules.minRetention * 100)}%`,
    `- 阻断原因：${d.guards.reasons.length > 0 ? d.guards.reasons.map(row => `${row.kind}×${row.count}`).join(' ') : '（无）'}`,
    d.guards.diffText ? `- 改动量：${d.guards.diffText}` : undefined,
    d.guards.applied !== null ? `- polish_apply：应用 ${d.guards.applied} 段，拒绝 ${d.guards.rejected} 段` : undefined,
  ])

  push('术语变更', [
    `- 表内条目 ${d.terms.entries}；本实例变更记录 ${d.terms.events} 次`,
    `- 新增 ${d.terms.added.length}：${d.terms.added.slice(0, 12).join('、') || '无'}`,
    `- 更新 ${d.terms.updated.length}：${d.terms.updated.slice(0, 12).join('、') || '无'}`,
    `- 删除 ${d.terms.removed.length}：${d.terms.removed.slice(0, 12).join('、') || '无'}`,
    `- 冲突：${d.terms.conflicts} 组${d.terms.violations > 0 ? ` · 违反首选写法 ${d.terms.violations} 处` : ''}`,
  ])

  push('数学风险', [
    `- 结论：${d.scanners.math.verdict} · 公式 ${d.scanners.math.formulas} · 未定义符号 ${d.scanners.math.undefinedSymbols} · 记号冲突 ${d.scanners.math.conflicts} · 单位问题 ${d.scanners.math.unitIssues} · 引用问题 ${d.scanners.math.refIssues}`,
    ...d.scanners.math.high.map(row => `  ‼ ${row.where} [${row.kind}] ${row.detail}`),
    ...d.scanners.math.rest.map(row => `  ⚠ ${row.where} [${row.kind}] ${row.detail}`),
  ])

  push('交叉引用', [
    `- 结论：${d.scanners.refs.verdict} · 标签 ${d.scanners.refs.labels}（引用 ${d.scanners.refs.referenced}）· 图 ${d.scanners.refs.figures}/表 ${d.scanners.refs.tables}/题注 ${d.scanners.refs.captions} · 文献 ${d.scanners.refs.bibitems}（引用 ${d.scanners.refs.cited}）`,
    ...d.scanners.refs.findings.map(row => `  ${row.severity === 'high' ? '‼' : '⚠'} ${row.where} [${row.kind}] ${row.target ? `${row.target} ` : ''}${row.detail}`),
  ])

  push('AI 痕迹', [
    `- 风险分：${d.scanners.trace.score}/100（${d.scanners.trace.verdict}）· 句数 ${d.scanners.trace.sentences} · 高风险句 ${d.scanners.trace.risky} · 句长均匀度 ${d.scanners.trace.lengthCV}`,
    ...d.scanners.trace.hotspots.map(row => `  · 行 ${row.line} [${row.risk}] ${row.flags.join('/')}：${row.text}`),
  ])

  push('交付前写作门', [
    `- 判定：${d.scanners.lint.verdict}${d.scanners.lint.lang ? `（${d.scanners.lint.lang}）` : ''} · FAIL ${d.scanners.lint.fail} · WARN ${d.scanners.lint.warn} · INFO ${d.scanners.lint.info}`,
    `- 明细：LaTeX 未转义 ${d.scanners.lint.latexUnescaped} · 全角混拉丁 ${d.scanners.lint.fullwidthInLatin} · 引用粘连 ${d.scanners.lint.citationGlue} · 无数据强断 ${d.scanners.lint.hedgeNoData} · GPT 句式 ${d.scanners.lint.gptScore}`,
    ...(d.scanners.lint.verdict === '未检查' ? [] : d.scanners.lint.todos.map(item => `  ‼ ${item}`)),
  ])

  push('投稿前体检', [
    `- 结论：${d.scanners.preflight.verdict} · 准备度 ${d.scanners.preflight.score}/100 · 阻断 ${d.scanners.preflight.blocking.length} · 建议 ${d.scanners.preflight.advisory.length}`,
    `- 检查 ${d.scanners.preflight.checks.length} 项：${d.scanners.preflight.checks.map(row => `${row.id}=${row.status.toUpperCase()}${row.blocking ? '(阻断)' : ''}`).join(' · ') || '未检查'}`,
    ...d.scanners.preflight.blocking.map(id => `  ‼ 阻断 ${id}`),
    ...d.scanners.preflight.advisory.map(id => `  ⚠ 建议复核 ${id}`),
    ...(d.scanners.preflight.verdict === '未检查' ? [] : d.scanners.preflight.todo.map(item => `  · ${item}`)),
  ])

  push('人味与机器腔', [
    `- 人味分：${d.humanize.score}/100（${d.humanize.verdict}）· 残留套话 ${d.humanize.residual} 处 · 词表痕迹 ${d.humanize.cliches} · 空转评价 ${d.humanize.tells}`,
    `- 节奏 CV ${d.humanize.burstiness}（${d.humanize.burstVerdict || '—'}，目标 0.5–0.9）· 句首多样性 ${d.humanize.openerDiversity} · 带数字或引文的句子 ${d.humanize.evidence}% · 段落形状 ${d.humanize.paragraphs || '—'}`,
    `- 无据强断言 ${d.humanize.unhedged} 处（需补限定或补数值）`,
    ...d.humanize.examples.map(row => `  ⚠ 「${row.text}」：${row.why}`),
  ])

  push('评分点自查', [
    `- 模板：${d.scanners.rubric.templateLabel} · 覆盖 ${d.scanners.rubric.score}/100`,
    `- 缺项 ${d.scanners.rubric.requiredMissing} 个必补：${d.scanners.rubric.missing.join('、') || '无'}`,
  ])

  push('待办', d.todos.length > 0 ? d.todos.map(item => `- [ ] ${item}`) : ['- 无遗留待办'])

  return sections
}

/** Numeric coercion for the report. */
function num(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

/** Duration text. */
function ms(value) {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return '未记录'
  return n < 1000 ? `${Math.round(n)} ms` : `${Math.round(n / 100) / 10} s`
}
