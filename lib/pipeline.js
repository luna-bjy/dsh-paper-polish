/**
 * Whole-document pipeline: parse a manuscript into editable units, rewrite each
 * unit through the cloud lane while keeping every command and formula byte-identical,
 * run a cross-unit terminology pass, and emit a polished copy, a Markdown report,
 * and an HTML adopt/keep panel. The source file is never modified.
 * @module
 */

import { join } from 'node:path'
import { cloudRewrite } from './revise.js'
import { spendNow } from './cloud.js'
import { scan } from './scan.js'
import { check } from './check.js'
import { guardUnit } from './guard.js'
import { classifyUnit, routingTable } from './router.js'
import { detectFormat, splitUnits, maskInline, restore, applyUnits, renderReport, polishedPath } from './apply.js'
import { renderPanel } from './panel.js'
import { loadGlossary, learnTerms, mergeEntries, auditText, glossaryBlock, findConflicts, materialise, withProjectEntries } from './glossary.js'
import { insideWorkspace, readText, writeText } from './store.js'
import { isDocxName } from './docx.js'

/**
 * Run the pipeline.
 * @param {object} llm - the Host `llm` service.
 * @param {{ fs: object, cwd: string }} deps - file service and workspace root.
 * @param {{ file?: string, text?: string, format?: string, mode?: string, target?: string, preset?: string, write?: boolean, normalize?: boolean, glossary?: boolean, maxUnits?: number, models?: string[] }} input - request.
 * @param {object} cfg - resolved plugin config.
 * @param {AbortSignal} [signal] - cancellation.
 * @returns {Promise<object>} outcome with per-unit records, artifacts, and spend.
 */
export async function runPipeline(llm, deps, input, cfg, signal) {
  const source = typeof input.file === 'string' && input.file.trim().length > 0 ? input.file.trim() : ''
  // The tool layer refuses Word files, but the library is also called by the
  // background runner: reject here too so no caller can turn extracted text
  // into a fake .polished.docx.
  if (isDocxName(source)) {
    return {
      status: 'error',
      error: 'runPipeline 对 .docx/.docm 只做只读体检，不会把抽取出的正文写成伪 Word 文件',
      hint: '先用 docx-bridge export 导出 Markdown 镜像，跑流水线后再 apply-pipeline 回填',
    }
  }
  let raw = ''
  let absolute = ''
  if (source !== '') {
    const located = insideWorkspace(deps.cwd, source)
    if (located.error !== undefined) return { status: 'error', error: located.error, hint: '路径需位于会话工作目录内，或直接传 text。' }
    absolute = located.path
    try {
      raw = await readText(located.path, signal)
    } catch (error) {
      return { status: 'error', error: `读取 ${source} 失败：${String(error?.message ?? error)}`, hint: '确认文件存在且可读；也可直接传 text。' }
    }
  } else {
    raw = String(input.text ?? '')
  }
  if (raw.trim().length === 0) return { status: 'error', error: '没有内容可处理' }
  if (raw.length > cfg.cloud.maxInputChars * 4) {
    return { status: 'error', error: `文档 ${raw.length} 字过大（上限 ${cfg.cloud.maxInputChars * 4}）`, hint: '按章节分次处理，或提高 cloud.maxInputChars' }
  }

  const format = input.format !== undefined ? detectFormat(input.format) : (source !== '' ? detectFormat(source) : 'txt')
  const units = splitUnits(raw, format)
  const proseAll = []
  let headingTrail = ''
  for (const unit of units) {
    if (unit.kind === 'heading') headingTrail = unit.heading ?? unit.text.replace(/^[#=\s\\]+/, '').replace(/[{}]/g, '').trim().slice(0, 60)
    else if (unit.kind === 'prose') proseAll.push({ unit, heading: headingTrail })
  }
  const prose = proseAll.map(row => row.unit)
  if (prose.length === 0) {
    return { status: 'noop', error: '没有可改写的正文段（全是公式、表格、标题或代码）', stats: unitStats(units) }
  }
  const limit = Math.max(1, Math.min(Number(input.maxUnits) || cfg.pipelineMaxUnits, prose.length))
  const queue = proseAll.slice(0, limit)

  let glossaryDoc = materialise((await loadGlossary(deps.cwd)).doc, input.branch ?? 'main')
  // Project-declared terms (`.polishrc` glossary) are read-only defaults; the stored
  // table still wins on the same term, and these entries never block the run by
  // themselves unless they conflict with the stored table.
  if (Array.isArray(input.projectGlossary) && input.projectGlossary.length > 0) {
    glossaryDoc = withProjectEntries(glossaryDoc, input.projectGlossary)
  }
  const learnOn = input.glossary !== false
  if (learnOn && glossaryDoc.entries.length === 0) {
    const candidates = learnTerms(raw).filter(row => row.confidence === 'high').slice(0, 20)
    if (candidates.length > 0) glossaryDoc = mergeEntries(glossaryDoc, candidates).doc
  }

  // A terminology conflict stops the run before a single token is spent.
  const conflicts = input.blockOnConflicts === false ? [] : findConflicts(glossaryDoc)
  if (conflicts.length > 0) {
    return {
      status: 'blocked-conflict',
      format,
      source: source || '(inline)',
      conflicts: conflicts.slice(0, 20),
      glossary: glossaryDoc.entries.length,
      stats: unitStats(units),
      hint: '先用 polish_glossary(action=conflicts) 看清冲突，统一写法后重跑（或传 blockOnConflicts=false 强行继续）。',
      spend: spendNow(),
    }
  }

  const records = []
  const rewrites = []
  const panelBlocks = []
  const kindCensus = new Map()
  let guard = { verdict: 'pass', violations: [] }

  for (const row of queue) {
    const unit = row.unit
    const classified = classifyUnit(unit.text, { heading: row.heading, format, position: records.length + 1, total: prose.length })
    kindCensus.set(classified.kind, (kindCensus.get(classified.kind) ?? 0) + 1)
    const { masked, tokens } = maskInline(unit.text, format)
    const block = glossaryBlock(glossaryDoc, masked)
    const result = await cloudRewrite(llm, {
      text: masked,
      mode: input.mode ?? 'academic',
      target: input.target ?? 'auto',
      format,
      heading: row.heading,
      unitKind: input.unitKind ?? classified.kind,
      ...(input.models !== undefined ? { models: input.models } : {}),
      ...(block.keepTerms.length > 0 ? { keepTerms: block.keepTerms } : {}),
      chunk: false,
      ...(block.block ? { note: block.block } : {}),
    }, cfg, signal)

    const record = {
      unit: unit.index,
      before: unit.text,
      beforeScore: scan(unit.text, { maxWords: cfg.maxSentenceWords, maxChars: cfg.maxSentenceChars }).score,
      status: 'kept',
      after: unit.text,
      afterScore: 0,
      kind: classified.kind,
      routes: result.routes ?? [],
      routeSource: result.routing?.source ?? 'auto',
    }

    if (result.status === 'ok' || result.status === 'partial') {
      const restored = restore(result.best ?? '', tokens)
      if (!restored.ok) {
        record.status = 'rejected-protected-span'
        record.detail = `命令/公式不守恒：缺 ${restored.missing.slice(0, 3).join(' | ') || '无'} 多 ${restored.added.slice(0, 3).join(' | ') || '无'}`
      } else {
        const outcome = guardUnit(unit.text, restored.text, format, {
          ...(cfg.guard?.minRetention === undefined ? {} : { minRetention: cfg.guard.minRetention }),
          maxChangeRatio: cfg.maxChangeRatio,
          protectedPhrases: cfg.guard?.protectedPhrases ?? [],
          forbidden: cfg.forbidden ?? [],
          formulaIsolation: cfg.guard?.formulaIsolation !== false,
          heading: row.heading,
        })
        if (outcome.verdict === 'fail') {
          record.status = 'rejected-by-guard'
          record.detail = [...new Set(outcome.reasons.map(item => item.kind))].join(', ')
        } else if (outcome.flagged) {
          record.status = 'flagged-low-retention'
          record.detail = `内容保留 ${Math.round(outcome.keepRatio * 100)}% 低于阈值 ${Math.round(outcome.minRetention * 100)}%，待重写`
        } else {
          record.status = 'rewritten'
          record.after = restored.text
          record.guard = { verdict: outcome.verdict, retention: outcome.retention, change: outcome.changeRatio }
          rewrites.push({ index: unit.index, text: restored.text })
        }
        record.afterScore = scan(restored.text, { maxWords: cfg.maxSentenceWords, maxChars: cfg.maxSentenceChars }).score
      }
      panelBlocks.push({
        id: unit.index,
        kind: classified.kind,
        original: unit.text,
        candidates: (result.candidates ?? []).map(cand => {
          const back = restore(cand.revised ?? '', tokens)
          return {
            route: cand.route,
            text: back.ok ? back.text : (cand.revised ?? ''),
            verdict: back.ok ? cand.verdict : 'fail',
            score: cand.score,
            retention: cand.retention,
            change: cand.change,
            ...(cand.refined ? { refined: true } : {}),
            ...(cand.flagged ? { flagged: true } : {}),
            ...(cand.spare ? { spare: true } : {}),
            ...(back.ok ? (cand.unresolved?.length ? { note: cand.unresolved.join(' / ') } : {}) : { note: '命令或公式不守恒' }),
          }
        }),
      })
    } else {
      record.status = result.status === 'unavailable' || result.status === 'failed' ? 'cloud-unavailable' : 'skipped'
      // Keep the machine-readable cause (e.g. 'over-budget') next to the prose detail so
      // stats and the queue summary can count why a unit was left untouched.
      record.reason = result.status
      record.detail = result.error ?? result.status
    }
    records.push(record)
    // Progress is reported per paragraph so a background queue task can show where it
    // is. The callback may be async; it is never awaited, and a failure there must not
    // abort the run.
    if (typeof deps.onProgress === 'function') {
      try {
        Promise.resolve(deps.onProgress({
          processed: records.length,
          total: queue.length,
          rewritten: records.filter(row => row.status === 'rewritten').length,
          flagged: records.filter(row => row.status === 'flagged-low-retention').length,
        })).catch(() => {})
      } catch {
        // progress reporting is advisory
      }
    }
  }

  const applied = applyUnits(raw, format, rewrites)
  let normalized = []
  let finalText = applied.text

  if (input.normalize !== false) {
    const audit = auditText(applied.text, glossaryDoc)
    const replacements = groupViolations(audit.violations)
    for (const item of replacements) {
      const before = finalText
      finalText = replaceLiteral(finalText, item.used, item.term)
      if (finalText !== before) normalized.push({ from: item.used, to: item.term, count: item.count })
    }
  }

  if (source !== '' && (input.normalize !== false || rewrites.length > 0)) {
    const recheck = check(raw, finalText, { maxChangeRatio: 0.95, maxRows: 8 })
    guard = { verdict: recheck.verdict, violations: recheck.violations.slice(0, 8), metrics: recheck.metrics }
  }

  const outPath = source !== '' ? polishedPath(source) : null
  const reportPath = outPath === null ? null : polishedPath(source, 'polish-report')
  const panelPath = outPath === null ? null : polishedPath(source, 'polish-panel')
  const artifacts = []

  if (input.write === true && source !== '') {
    const report = renderReport(applied.log, applied.rejected, {
      source,
      output: outPath,
      format,
      stats: { ...unitStats(units), normalized: normalized.length },
    })
    const panel = renderPanel({ title: `${source} 润色候选`, source, meta: { 格式: format, 段数: String(units.length), 改写: String(rewrites.length) }, blocks: panelBlocks })
    const writes = [
      { path: outPath, content: finalText },
      { path: reportPath, content: report },
      { path: panelPath, content: panel },
    ]
    for (const file of writes) {
      const out = await writeText(join(deps.cwd, file.path), file.content)
      artifacts.push(out.ok ? file.path : `${file.path} (写入失败: ${out.error})`)
    }
  }

  const rewritten = records.filter(row => row.status === 'rewritten')
  return {
    status: records.length === 0 ? 'noop' : 'ok',
    format,
    source: source || '(inline)',
    stats: {
      ...unitStats(units),
      processed: records.length,
      rewritten: rewritten.length,
      kept: records.length - rewritten.length,
      flagged: records.filter(row => row.status === 'flagged-low-retention').length,
      skipped: records.filter(row => row.status === 'skipped').length,
      overBudget: records.filter(row => row.reason === 'over-budget').length,
      guard: guard.verdict,
      scoreBefore: average(rewritten.map(row => row.beforeScore)),
      scoreAfter: average(rewritten.map(row => row.afterScore)),
    },
    kinds: Object.fromEntries(kindCensus),
    routing: routingTable(cfg),
    normalized,
    guard,
    records: records.slice(0, 40),
    withheld: Math.max(0, records.length - 40),
    remaining: prose.length - queue.length,
    glossary: glossaryDoc.entries.length,
    artifacts,
    spend: spendNow(),
  }
}

/** Collapse repeated variant rows into one replacement instruction. */
function groupViolations(violations) {
  const map = new Map()
  for (const row of violations ?? []) {
    const key = `${row.used}\u0000${row.term}`
    const hit = map.get(key)
    if (hit === undefined) map.set(key, { used: row.used, term: row.term, count: 1 })
    else hit.count += 1
  }
  return [...map.values()].sort((a, b) => b.count - a.count).slice(0, 20)
}

/** Literal, whole-word aware replacement used by the terminology pass. */
function replaceLiteral(text, from, to) {
  if (!from || !to || from === to) return text
  if (/[A-Za-z0-9]/.test(from[0])) {
    const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return text.replace(new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, 'g'), to)
  }
  return text.split(from).join(to)
}

/** Unit census by kind. */
function unitStats(units) {
  const counts = { units: units.length, prose: 0, heading: 0, protected: 0, blank: 0 }
  for (const unit of units) counts[unit.kind] = (counts[unit.kind] ?? 0) + 1
  return counts
}

/** Rounded mean. */
function average(list) {
  const values = list.filter(Number.isFinite)
  return values.length === 0 ? 0 : Math.round(values.reduce((a, b) => a + b, 0) / values.length)
}
