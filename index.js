/**
 * dsh-paper-polish — paper-polishing capability for the DeepSeek Harness.
 *
 * Local deterministic lane (no model, no network):
 *  - `polish_scan`   diagnostics plus a comparable heuristic score;
 *  - `polish_check`  before/after guard proving facts survived;
 *  - `polish_vocab`  substitution dictionary and section skeletons.
 * Cloud lane (side-channel calls through the Host `llm` service):
 *  - `polish_models`  which routes exist, which are usable, what is selected;
 *  - `polish_rewrite` fan-out rewrite, guard-gated, refined once on failure,
 *    best candidate chosen by measured evidence rather than by the model;
 *  - `polish_review`  independent reviewers, consensus findings, per-dimension
 *    scores cross-checked against the local scanner.
 * Guidance: one short always-on section, one on-demand `paper-polish` skill.
 * @module
 */

import { scan } from './lib/scan.js'
import { check } from './lib/check.js'
import { vocabulary, DOMAINS } from './lib/vocab.js'
import { guidanceSection, polishSkill } from './lib/guidance.js'
import { MODES } from './lib/prompts.js'
import { cloudRewrite, cloudReview, cloudStatus } from './lib/revise.js'
import { withPreset, PRESET_IDS } from './lib/presets.js'
import { loadGlossary, saveGlossary, mergeEntries, removeEntries, learnTerms, extractTerms, findConflicts, auditText, auditAbbreviations, glossaryBlock, withProjectEntries } from './lib/glossary.js'
import { detectFormat, splitUnits, compareSpans, maskInline, restore, applyUnits, renderReport, polishedPath } from './lib/apply.js'
import { applyPatches as applyStructuredPatches, invertPatches } from './lib/patch.js'
import { applyGroups, groupPatches, planAdoption } from './lib/groups.js'
import { renderPanel, panelFromDeGpt } from './lib/panel.js'
import { runPipeline } from './lib/pipeline.js'
import { inspectMath, inspectMathProse, MATH_FINDING_KINDS } from './lib/math.js'
import { wordDiff, renderUnified, renderInlineHtml, renderSideBySideHtml, diffSummary } from './lib/diff.js'
import { extractFormulas } from './lib/formula.js'
import { guardUnit, hardReasons, DEFAULT_MIN_RETENTION } from './lib/guard.js'
import { routingTable, UNIT_KINDS, UNIT_LABELS } from './lib/router.js'
import { insideWorkspace, readText, writeText } from './lib/store.js'
import { extractDocxText, isDocxName } from './lib/docx.js'
import { readdir, readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join, relative, sep } from 'node:path'
import { auditRubric, RUBRIC_IDS } from './lib/rubric.js'
import { checkRefs, REF_KINDS } from './lib/refs.js'
import { traceScore } from './lib/trace.js'
import { assess, prescribe, deai } from './lib/humanize.js'
import { voiceProfile, voiceFidelity } from './lib/voice.js'
import { gptSignature, gptPrescribe, deGpt } from './lib/gpt.js'
import { collectAudit, renderAudit } from './lib/audit.js'
import { statsNow as cacheStats, top as cacheTop, clear as cacheClear, prune as cachePrune, configure as cacheConfigure } from './lib/cache.js'
import { loadRules, saveRules, mergeRules, addRules, dropRules, setThresholds, RULES_RELATIVE } from './lib/guard-rules.js'
import { checkTemplate, TEMPLATE_IDS, TEMPLATES } from './lib/template.js'
import { inspectQueue, enqueue, cancelTask, clearQueue } from './lib/queue.js'
import {
  materialise, branchRows, createBranch, deleteBranch, syncBranch, pushBranch, writeBranchEntries,
} from './lib/glossary.js'
import {
  loadVersions, snapshotFile, listSnapshots, restoreSnapshot,
  setUnitStates, reviewSummary, UNIT_STATES, STATE_LABELS, VERSIONS_RELATIVE,
} from './lib/versions.js'
import { withSanitize } from './lib/sanitize.js'
import { recent, record, reset, totals, routingLog, fallbackLog, termLog, guardStats, noteTerm, setWorkspace, lastWorkspace, setSource, lastSource } from './lib/state.js'
import { forgetCatalog, spendNow, selectRoutes, callModel, parseJsonObject } from './lib/cloud.js'
import { extractNumbers } from './lib/text.js'
import { lintText } from './lib/lint.js'
import { captionPrompt, lintCaption, buildCaptionMessages, captionRefEcho, CAPTION_MAX_WORDS } from './lib/caption.js'
import { checkBib } from './lib/bib.js'
import { matchCiteContext, citeDensity, bibFreshness, claimCoverage, crossCheckIds, verifyMetadata } from './lib/bibcontext.js'
import { checkGrammar } from './lib/grammar.js'
import { checkStats } from './lib/stats.js'
import { runPreflight, renderPreflight, PREFLIGHT_CHECKS } from './lib/preflight.js'
import { assessEnglish, sectionPlan, inspectAbstract, sectionVoice, SECTION_MOVES } from './lib/english.js'
import { inspectCitations, inferReferenceTypes } from './lib/citation.js'
import { runReport, renderReport as renderSummaryReport } from './lib/report.js'
import { scanDiscourse, discourseBlock } from './lib/discourse.js'
import { checkFigureNumbers, figmatchTodos } from './lib/figmatch.js'
import { loadProfile, refreshBaseline, recordDecision, deriveHabits, resetProfile, voicePromptBlock } from './lib/voice-store.js'
import { findRc, parseRc, normalizeRc, mergeRc, limit as pickLimit } from './lib/rc.js'
import { verifyRevision, summarizeVerify, VERIFY_MODULES } from './lib/verify.js'
import { renderVerifyHtml, renderVerifyMarkdown } from './lib/verify-view.js'

/** Stable Loader identity. */
export const name = 'dsh-paper-polish'

/** Required Host services; the plugin stays inactive where one is absent. */
export const inject = ['tools', 'systemPrompt', 'skills', 'llm', 'workingDirectory']

/** Default tunables; the bundle patch layer may override any of them. */
const DEFAULTS = Object.freeze({
  maxSentenceWords: 35,
  maxSentenceChars: 62,
  maxChangeRatio: 0.65,
  issueLimit: 40,
  tableRows: 24,
  preset: 'general',
  pipelineMaxUnits: 40,
  panelFile: '.dsh-paper-polish/panel.html',
  guidance: true,
  skill: true,
  guard: Object.freeze({
    minRetention: DEFAULT_MIN_RETENTION,
    formulaIsolation: true,
    retry: true,
    protectedPhrases: [],
  }),
  routing: Object.freeze({
    description: [],
    derivation: [],
    abstract_conclusion: [],
    error_analysis: [],
  }),
  cloud: Object.freeze({
    models: [],
    variants: 2,
    concurrency: 3,
    timeoutMs: 90_000,
    maxCalls: 12,
    maxInputChars: 16_000,
    chunkChars: 2_600,
    refineRounds: 1,
    maxTokens: 2_000,
    temperature: [0.25, 0.6],
  }),
})

/** Merge patch config over defaults, with a deep merge for `cloud`. */
export function resolveConfig(config) {
  const merged = {
    ...DEFAULTS,
    cloud: { ...DEFAULTS.cloud },
    guard: { ...DEFAULTS.guard, protectedPhrases: [...DEFAULTS.guard.protectedPhrases] },
    routing: { ...DEFAULTS.routing },
    explicitKeys: [],
  }
  for (const kind of UNIT_KINDS) merged.routing[kind] = [...(DEFAULTS.routing[kind] ?? [])]
  if (config === undefined || config === null || typeof config !== 'object') return withPreset(merged)
  for (const key of Object.keys(DEFAULTS)) {
    const value = config[key]
    if (value === undefined) continue
    if (key === 'cloud' && typeof value === 'object' && value !== null) {
      for (const [inner, given] of Object.entries(value)) {
        if (inner in DEFAULTS.cloud && given !== undefined && given !== null) merged.cloud[inner] = given
      }
      continue
    }
    if (key === 'guard' && typeof value === 'object' && value !== null) {
      for (const [inner, given] of Object.entries(value)) {
        if (!(inner in DEFAULTS.guard) || given === undefined || given === null) continue
        if (inner === 'protectedPhrases') {
          if (Array.isArray(given)) merged.guard.protectedPhrases = given.map(String).filter(Boolean)
          continue
        }
        if (typeof DEFAULTS.guard[inner] === 'boolean' && typeof given === 'boolean') merged.guard[inner] = given
        else if (typeof DEFAULTS.guard[inner] === 'number' && Number.isFinite(given) && given > 0 && given <= 1) {
          merged.guard[inner] = Number(given)
          merged.explicitKeys.push(`guard.${inner}`)
        }
      }
      continue
    }
    if (key === 'routing' && typeof value === 'object' && value !== null && !Array.isArray(value)) {
      for (const [kind, list] of Object.entries(value)) {
        if (!UNIT_KINDS.includes(kind) || !Array.isArray(list)) continue
        merged.routing[kind] = list.map(String).filter(Boolean)
      }
      continue
    }
    if (key === 'preset' && typeof value === 'string') { merged.preset = value; continue }
    if (typeof DEFAULTS[key] === 'string' && typeof value === 'string' && value.trim().length > 0) merged[key] = value.trim()
    else if (typeof DEFAULTS[key] === 'boolean' && typeof value === 'boolean') merged[key] = value
    else if (typeof DEFAULTS[key] === 'number' && Number.isFinite(value) && Number(value) > 0) {
      merged[key] = Number.isInteger(DEFAULTS[key]) ? Math.floor(value) : Number(value)
      merged.explicitKeys.push(key)
    }
  }
  if (!Array.isArray(merged.cloud.models)) merged.cloud.models = []
  if (!Array.isArray(merged.cloud.temperature)) merged.cloud.temperature = [Number(merged.cloud.temperature) || 0.4]
  return withPreset(merged)
}

const SEV_MARK = { high: '‼', medium: '⚠', low: '·' }

/**
 * Output-schema fields for the `.polishrc` receipt every config-aware tool may return
 * (see {@link configReceipt}). Kept in one place so a receipt field cannot be added to
 * one tool schema and forgotten in the others.
 */
const RC_RECEIPT_PROPS = Object.freeze({
  configPath: { type: 'string' },
  configWarnings: { type: 'array', items: { type: 'object', additionalProperties: true } },
  ignoredKeys: { type: 'array', items: { type: 'string' } },
})

/** Text content block helper. */
function text(lines) {
  return [{ type: 'text', text: lines.filter(Boolean).join('\n') }]
}

/** The scanner tool. */
function scanTool(config, ctx) {
  return {
    name: 'polish_scan',
    description: 'Diagnose a manuscript excerpt before or after polishing: sentence-length outliers, AI-flavoured diction, vague quantifiers without data, nominalisations, colloquial phrasing, format drift (punctuation, units, thousand separators), terminology variants, and a heuristic 0-100 score comparable between runs. Accepts inline text or a workspace file. Read-only and deterministic; formulas and code are excluded automatically, and for .tex/.typ sources the markup is stripped to running prose first so the sentence statistics mean something. Run it on the original first, then again after revision to confirm the score improved and no new high-severity issues appeared. Also accepts .docx/.docm as read-only input: the body text is extracted with built-in zlib and mapped to Markdown-style lines, without rewriting the Word file.',
    parameters: {
      text: { type: 'string', description: 'Manuscript excerpt to diagnose (Markdown or LaTeX tolerated). Use file for a whole document.' },
      file: { type: 'string', description: 'Path relative to the session working directory.' },
      format: { type: 'string', enum: ['tex', 'typ', 'md', 'txt'], description: 'Override format detection for the file/source handling.' },
      stripLatex: { type: 'boolean', description: 'For tex/typ: reduce markup to running prose before counting sentences; default true. Set false to scan the raw source.' },
      maxSentenceWords: { type: 'integer', description: `English long-sentence threshold in words; default ${config.maxSentenceWords}.` },
      maxSentenceChars: { type: 'integer', description: `Chinese long-sentence threshold in characters; default ${config.maxSentenceChars}.` },
      issueLimit: { type: 'integer', description: `Maximum issues returned; default ${config.issueLimit}.` },
      preset: { type: 'string', enum: PRESET_IDS, description: `Venue style preset that sets the length thresholds; default "${config.preset ?? 'general'}".` },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          lang: { type: 'string' },
          score: { type: 'integer' },
          source: { type: 'string' },
          format: { type: 'string' },
          stripped: { type: 'boolean' },
          stats: { type: 'object', additionalProperties: true },
          counters: { type: 'object', additionalProperties: true },
          issues: { type: 'array', items: { type: 'object', additionalProperties: true } },
          omitted: { type: 'integer' },
          note: { type: 'string' },
          ...RC_RECEIPT_PROPS,
        },
      },
      render: (_args, value) => text([
        value.note,
        `${value.source ?? '(inline)'} · ${value.format ?? 'txt'}${value.stripped ? '（已剥离 LaTeX/Typst 标记后统计）' : ''}`,
        `lang=${value.lang} score=${value.score}/100 · ${value.stats?.sentences ?? 0} sentences · ${value.stats?.words ?? 0} words / ${value.stats?.cjkChars ?? 0} chars · avg ${value.stats?.avgUnits ?? 0} · max ${value.stats?.maxUnits ?? 0}`,
        `issues=${(value.issues ?? []).length}${(value.issues ?? []).length > 0 ? ` · high ${(value.issues ?? []).filter(item => item.severity === 'high').length} / medium ${(value.issues ?? []).filter(item => item.severity === 'medium').length} / low ${(value.issues ?? []).filter(item => item.severity === 'low').length}` : ''}${value.omitted ? ` (+${value.omitted} 未列出)` : ''}`,
        ...(value.issues ?? []).map(issue => `${SEV_MARK[issue.severity] ?? '·'} S${issue.sentence || '-'} [${issue.severity}] ${issue.rule}: ${issue.note}${issue.fix ? ` → ${issue.fix}` : ''} | ${issue.excerpt}`),
        value.omitted > 0 ? `… ${value.omitted} more issues withheld; raise issueLimit to see them.` : '',
      ]),
    },
    async execute(args, exec) {
      // Project config sits between the venue preset and the explicit call
      // arguments: `.polishrc.json` may choose a preset, override its thresholds,
      // and an argument on this call still wins over both.
      const rc = await projectConfig(ctx, exec)
      const rcEff = rc.merged?.effective ?? {}
      const rcPreset = typeof rcEff.preset === 'string' && rcEff.preset !== '' ? rcEff.preset : undefined
      const eff = withPreset(config, args?.preset ?? rcPreset)
      const loaded = await loadSource(ctx, args, exec, 'SCAN')
      if (loaded.error !== undefined) {
        const blank = scan('', {})
        return { ...blank, source: String(args?.file ?? '(inline)'), format: loaded.format ?? 'txt', stripped: false, note: loaded.error }
      }
      const markable = loaded.format === 'tex' || loaded.format === 'typ'
      const strip = markable && args?.stripLatex !== false
      const body = strip ? stripMarkup(loaded.raw) : loaded.raw
      const out = scan(body, {
        maxWords: args?.maxSentenceWords ?? pickLimit(rcEff, 'maxSentenceWords', eff.maxSentenceWords),
        maxChars: args?.maxSentenceChars ?? pickLimit(rcEff, 'maxSentenceChars', eff.maxSentenceChars),
        issueLimit: args?.issueLimit ?? eff.issueLimit,
        ...scanWordsFrom(rcEff),
      })
      return { ...out, source: loaded.source, format: loaded.format, stripped: strip, ...configReceipt(rc) }
    },
  }
}

/**
 * Reduce LaTeX/Typst markup to running prose so sentence statistics describe the
 * text a reader sees, not the preamble: environments and commands vanish, the
 * argument text of a command survives, math and comments are dropped.
 * @param {string} source - raw source.
 * @returns {string} prose-ish text.
 */
function stripMarkup(source) {
  return String(source ?? '')
    .replace(/(^|\n)\s*%.*$/g, '$1 ')
    .replace(/(^|\n)\s*\/\/.*$/g, '$1 ')
    .replace(/\\(?:begin|end)\{[^{}]*\}(\[[^\]]*\])?/g, ' ')
    .replace(/\\(?:item|newline|linebreak|quad|qquad|,|;|:|!)\b/g, ' ')
    .replace(/\\[A-Za-z@]+\*?\{([^{}]*)\}/g, ' $1 ')
    .replace(/\\[A-Za-z@]+\*?(\[[^\]]*\])?/g, ' ')
    .replace(/\$[^$]*\$/g, ' ')
    .replace(/\$\$[\s\S]{0,4000}?\$\$/g, ' ')
    .replace(/[{}~]/g, ' ')
    .replace(/\\([\\&_%#])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
}

/** Why a text-writing tool refuses to put plain text into a .docx filename. */
function docxWriteError(tool, suffix) {
  return `${tool} 对 .docx/.docm 只做只读体检，不会写出纯文本的 ${suffix} 伪 Word 文件；请先用工作区的 docx-bridge 导出镜像或另存为文本`
}

/** A schema-valid failure for comparison tools that cannot load their inputs. */
function comparisonFailure(message) {
  return {
    verdict: 'fail', metrics: {}, violations: [{ kind: 'source', detail: message }],
    advisories: [], table: [], reasons: [], flagged: false, retry: false, note: message,
  }
}

/** Read one side of a before/after comparison, including read-only Word files. */
async function readComparisonText(ctx, exec, file, format, label) {
  const loaded = await loadSource(ctx, {
    file: String(file),
    ...(format === undefined ? {} : { format }),
  }, exec, label)
  if (loaded.error !== undefined) return { error: `读取 ${file} 失败：${loaded.error}` }
  return { text: loaded.raw, format: loaded.format }
}

/** The revision guard tool. */
function checkTool(config, ctx) {
  return {
    name: 'polish_check',
    description: 'Guard a revision: align the original excerpt with the polished rewrite and verify that numbers, citation markers, named entities, term variants, and claim strength survived. Pass before/after text, or beforeFile/afterFile paths (including .docx/.docm, read through the same text extractor as the lint tools). Returns verdict pass/warn/fail with retention, change ratio, length ratio, score delta, and a sentence-level alignment table. A fail means lost or invented facts — restore them before showing the user anything. Run it after every small batch, and let polish_rewrite run it for you automatically.',
    parameters: {
      before: { type: 'string', description: 'Original text exactly as it was before the batch edit.' },
      after: { type: 'string', description: 'Rewritten text to validate against `before`.' },
      beforeFile: { type: 'string', description: 'Path to the original file instead of inline `before`; .docx/.docm is read-only body text.' },
      afterFile: { type: 'string', description: 'Path to the revised file instead of inline `after`; .docx/.docm is read-only body text.' },
      maxRows: { type: 'integer', description: `Alignment rows to return; default ${config.tableRows}.` },
      maxChangeRatio: { type: 'number', description: `Ratio above which a batch counts as over-rewritten; default ${config.maxChangeRatio}.` },
      minRetention: { type: 'number', description: `Retention floor (0-1); below it the batch fails. Default ${config.guard.minRetention} in strict mode, 0.35 otherwise.` },
      strict: { type: 'boolean', description: `Also apply the paragraph guard: formulas byte-identical, model assumptions and the ${config.guard.protectedPhrases.length} locked phrase(s) intact, retention floor enforced; default false.` },
      format: { type: 'string', enum: ['tex', 'typ', 'md', 'txt'], description: 'Format used for formula isolation in strict mode; default tex.' },
      preset: { type: 'string', enum: PRESET_IDS, description: `Venue preset used when maxChangeRatio is omitted; default "${config.preset ?? 'general'}".` },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          verdict: { type: 'string', enum: ['pass', 'warn', 'fail'] },
          metrics: { type: 'object', additionalProperties: true },
          violations: { type: 'array', items: { type: 'object', additionalProperties: true } },
          advisories: { type: 'array', items: { type: 'object', additionalProperties: true } },
          table: { type: 'array', items: { type: 'object', additionalProperties: true } },
          reasons: { type: 'array', items: { type: 'object', additionalProperties: true } },
          flagged: { type: 'boolean' },
          retry: { type: 'boolean' },
          omitted: { type: 'integer' },
          note: { type: 'string' },
        },
      },
      render: (_args, value) => {
        const m = value.metrics ?? {}
        return text([
          `${value.verdict.toUpperCase()} — ${value.note}`,
          `retention=${m.retention} change=${m.changeRatio} length=${m.lengthRatio}× sentences=${m.sentencesBefore}→${m.sentencesAfter} score=${m.scoreBefore}→${m.scoreAfter} pairs=${m.matchedPairs}`,
          ...(value.flagged ? [`⚑ 保留率低于阈值，建议重试而不是采纳`] : []),
          ...(value.reasons ?? []).map(row => `▪ ${row.kind}: ${row.detail}${row.fix ? ` → ${row.fix}` : ''}`),
          ...(value.violations ?? []).map(row => `✗ ${row.kind}: ${row.detail} → ${row.fix}`),
          ...(value.advisories ?? []).map(row => `⚠ ${row.kind}: ${row.detail} → ${row.fix}`),
          ...(value.table ?? []).map(row => `${row.before ?? '—'}→${row.after ?? '—'} [${row.change} ${row.similarity}] ${row.excerpt}`),
          value.omitted > 0 ? `… ${value.omitted} alignment rows withheld.` : '',
        ])
      },
    },
    async execute(args, exec) {
      let eff = withPreset(config, args?.preset)
      let before = typeof args?.before === 'string' ? args.before : undefined
      let after = typeof args?.after === 'string' ? args.after : undefined
      let sourceFormat = args?.format
      if (args?.beforeFile !== undefined && String(args.beforeFile).trim() !== '') {
        const original = await readComparisonText(ctx, exec, args.beforeFile, sourceFormat, 'CHECK-BEFORE')
        if (original.error !== undefined) return comparisonFailure(original.error)
        before = original.text
        sourceFormat ??= original.format
      }
      if (args?.afterFile !== undefined && String(args.afterFile).trim() !== '') {
        const revised = await readComparisonText(ctx, exec, args.afterFile, sourceFormat, 'CHECK-AFTER')
        if (revised.error !== undefined) return comparisonFailure(revised.error)
        after = revised.text
        sourceFormat ??= revised.format
      }
      if (before === undefined || after === undefined) {
        return comparisonFailure('需要 before/after 文本，或 beforeFile/afterFile 路径；两侧都必须提供')
      }
      before = String(before)
      after = String(after)
      const guardFormat = sourceFormat ?? 'tex'
      if (args?.strict === true) {
        const where = await workspaceOf(ctx, exec)
        if (where.cwd !== undefined) {
          const loadedRules = await loadRules(where.cwd)
          const merged = mergeRules(eff, loadedRules.rules)
          eff = { ...eff, guard: merged, forbidden: merged.forbiddenKeywords }
        }
        const outcome = guardUnit(before, after, guardFormat, {
          minRetention: args?.minRetention ?? eff.guard.minRetention,
          maxChangeRatio: args?.maxChangeRatio ?? eff.maxChangeRatio,
          protectedPhrases: eff.guard.protectedPhrases,
          forbidden: eff.forbidden ?? [],
          formulaIsolation: eff.guard.formulaIsolation,
          checkRows: args?.maxRows ?? eff.tableRows,
        })
        record('check', { strict: true, verdict: outcome.verdict, flagged: outcome.flagged })
        return {
          ...outcome.guard,
          verdict: outcome.verdict,
          flagged: outcome.flagged,
          retry: outcome.retry,
          reasons: outcome.reasons,
          note: outcome.verdict === 'fail'
            ? '未通过：公式、假设或事实有变动，先还原再谈风格。'
            : outcome.flagged
              ? '事实与公式守恒，但改动幅度过大：建议按更小的批次重试。'
              : outcome.guard.note,
        }
      }
      return check(before, after, {
        maxRows: args?.maxRows,
        maxChangeRatio: args?.maxChangeRatio ?? eff.maxChangeRatio,
        ...(args?.minRetention === undefined ? {} : { minRetention: Number(args.minRetention) }),
      })
    },
  }
}

/** The dictionary tool. */
function vocabTool() {
  return {
    name: 'polish_vocab',
    description: `Look up academic substitutions and section skeletons: colloquial→written, nominalisation→verb, AI cliché→plain phrasing, vague quantifier→metric placeholder, connective sets, and sentence templates for ${DOMAINS.join('/')}. Use it while rewriting instead of guessing a substitute.`,
    parameters: {
      text: { type: 'string', description: 'Scan this excerpt for every dictionary hit (ranked by count).' },
      query: { type: 'string', description: 'Single phrase to look up, e.g. “进行…的分析” or “utilize”.' },
      lang: { type: 'string', enum: ['zh', 'en'], description: 'Restrict to one language; default both.' },
      domain: { type: 'string', description: `Section name for sentence skeletons: ${DOMAINS.join('/')}.` },
      limit: { type: 'integer', description: 'Maximum entries returned; default 12.' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          matches: { type: 'array', items: { type: 'object', additionalProperties: true } },
          hits: { type: 'array', items: { type: 'object', additionalProperties: true } },
          categories: { type: 'object', additionalProperties: true },
          templates: { type: 'array', items: { type: 'object', additionalProperties: true } },
          note: { type: 'string' },
        },
      },
      render: (_args, value) => text([
        value.note,
        ...(value.hits ?? []).map(hit => `⚡ ${hit.lang}/${hit.family} 「${hit.from}」 ×${hit.count} @ ${hit.where} → ${hit.to.join(' / ')}`),
        ...(value.matches ?? []).map(match => `↔ ${match.lang}/${match.family} 「${match.from}」 → ${match.to.join(' / ')}${match.note ? ` (${match.note})` : ''}`),
        ...(value.templates ?? []).map(template => `¶ [${template.lang}] ${template.text}`),
      ]),
    },
    async execute(args) {
      return vocabulary({ text: args?.text, query: args?.query, lang: args?.lang, domain: args?.domain, limit: args?.limit })
    },
  }
}

/** Cloud capability discovery tool. */
function modelsTool(config, llm) {
  return {
    name: 'polish_models',
    description: 'Report which model routes the cloud lane of this plugin can reach: registered providers, advertised models, which are text-capable, which the selector would pick for polish_rewrite / polish_review, the active fan-out policy, and cumulative token spend for this plugin instance. Use it before a large rewrite job, and with refresh=true right after the user changes model or provider settings.',
    parameters: {
      refresh: { type: 'boolean', description: `Force rediscovery; default false (cached ${Math.round(config.cloud.timeoutMs / 1000)}s).` },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          providers: { type: 'array', items: { type: 'string' } },
          models: { type: 'array', items: { type: 'object', additionalProperties: true } },
          selected: { type: 'array', items: { type: 'string' } },
          policy: { type: 'object', additionalProperties: true },
          spend: { type: 'object', additionalProperties: true },
          modes: { type: 'array', items: { type: 'string' } },
        },
      },
      render: (_args, value) => text([
        `providers: ${value.providers.join(', ') || '(none)'}`,
        `selected for fan-out: ${value.selected.join(', ') || '(none usable)'}`,
        ...(value.models ?? []).map(model => `${model.usable ? '✓' : '✗'} ${model.route}${model.name ? ` — ${model.name}` : ''}${model.note ? ` (${model.note})` : ''}`),
        `policy: variants=${value.policy?.variants} concurrency=${value.policy?.concurrency} chunkChars=${value.policy?.chunkChars} maxCalls=${value.policy?.maxCalls} timeoutMs=${value.policy?.timeoutMs} refine=${value.policy?.refineRounds}`,
        `spend so far: ${value.spend?.calls ?? 0} calls, ${value.spend?.inputTokens ?? 0} in / ${value.spend?.outputTokens ?? 0} out tokens, ${value.spend?.failed ?? 0} failed, ${(Math.round((value.spend?.ms ?? 0) / 100) / 10)}s`,
        `modes: ${value.modes.join('/')}`,
      ]),
    },
    async execute(args) {
      return cloudStatus(llm, config, args?.refresh === true)
    },
  }
}

/** The cloud rewrite tool. */
function rewriteTool(config, llm, ctx) {
  return {
    name: 'polish_rewrite',
    description: 'Rewrite a manuscript excerpt through several cloud models at once, then keep only what passes the deterministic guard: every candidate is checked with the same before/after fact-preservation test used by polish_check, failures are sent back to the model once with the checker report, and the winner is chosen by measured score, retention, and violation count — not by the model claiming it is good. Every candidate is then re-scored for style regression with gptSignature + assess: a mild voice loss is downweighted, a severe one is inadmissible and the original text is kept. Each adopted rewrite returns an auditable per-sentence changes[] with stable GPT tell ids, shown in the optional decision panel where individual rows can be vetoed. Long input is chunked with a shared fact sheet so terminology stays consistent. Use it when the current model is weak at academic prose, when the user asks for a better version or alternatives, or after polish_scan shows many high-severity issues. Costs cloud tokens; check polish_models first for big jobs.',
    parameters: {
      text: { type: 'string', required: true, description: 'Excerpt to rewrite. Chunked automatically above cloud.chunkChars.' },
      mode: {
        type: 'string',
        enum: Object.keys(MODES),
        description: `conservative = minimal fixes; academic = formal journal register (default); concise = cut redundancy; native = native-author rewrite; translate = cross-language submission; rebuttal = reviewer response.`,
      },
      target: { type: 'string', enum: ['auto', 'zh', 'en'], description: 'Output language; auto keeps the source language.' },
      models: { type: 'array', items: { type: 'string' }, description: 'Explicit "provider/model" routes; omitted uses cloud.models then auto-selection.' },
      variants: { type: 'integer', description: `Number of routes to fan out over, 1-4; default ${config.cloud.variants}.` },
      keepTerms: { type: 'array', items: { type: 'string' }, description: 'Terms that must appear unchanged.' },
      note: { type: 'string', description: 'Extra author instruction (style, venue, journal word limits). Obeyed only when it cannot change facts.' },
      branch: { type: 'string', description: 'Glossary branch scope to inject (draft/en/final…); omit for the base table.' },
      refine: { type: 'boolean', description: `Send guard failures back for one repair round; default true (cloud.refineRounds=${config.cloud.refineRounds}).` },
      chunk: { type: 'boolean', description: 'Set false to forbid paragraph chunking.' },
      preset: { type: 'string', enum: PRESET_IDS, description: `Venue contract for the rewrite and its guard; default "${config.preset ?? 'general'}".` },
      unitKind: { type: 'string', enum: UNIT_KINDS, description: `Force the paragraph class for routing (${UNIT_KINDS.join('/')}); default auto-detected by the router.` },
      format: { type: 'string', enum: ['tex', 'typ', 'md', 'txt'], description: 'Source format, used to isolate formulas from the rewrite; default tex.' },
      section: { type: 'string', description: 'Override section detection for the English move checklist (abstract/introduction/methods/results/discussion/conclusion).' },
      minRetention: { type: 'number', description: `Paragraph retention floor; below it the unit is flagged and retried. Default ${config.guard.minRetention}.` },
      includeText: { type: 'boolean', description: 'Return each candidate text (needed for panels and manual merge); default true.' },
      panel: { type: 'boolean', description: `Also write an HTML adopt/keep page to ${config.panelFile}; default false.` },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          status: { type: 'string' },
          best: { type: 'string' },
          keptOriginal: { type: 'string' },
          guard: { type: 'object', additionalProperties: true },
          perBlock: { type: 'array', items: { type: 'object', additionalProperties: true } },
          candidates: { type: 'array', items: { type: 'object', additionalProperties: true } },
          failures: { type: 'array', items: { type: 'object', additionalProperties: true } },
          routes: { type: 'array', items: { type: 'string' } },
          rejected: { type: 'array', items: { type: 'string' } },
          facts: { type: 'string' },
          blocks: { type: 'integer' },
          mode: { type: 'string' },
          target: { type: 'string' },
          unitKind: { type: 'string' },
          routing: { type: 'object', additionalProperties: true },
          flagged: { type: 'integer' },
          guardNotes: { type: 'array', items: { type: 'object', additionalProperties: true } },
          english: { type: 'object', additionalProperties: true },
          spend: { type: 'object', additionalProperties: true },
          error: { type: 'string' },
          hint: { type: 'string' },
          unchanged: { type: 'integer' },
          verbatim: { type: 'integer' },
          changed: { type: 'integer' },
          changes: { type: 'array', items: { type: 'object', additionalProperties: true } },
          style: { type: 'object', additionalProperties: true },
          styleFallback: { type: 'integer' },
          note: { type: 'string' },
          panelPath: { type: 'string' },
          panelError: { type: 'string' },
          glossary: { type: 'integer' },
        },
      },
      render: (_args, value) => {
        if (value.status !== 'ok' && value.status !== 'partial') {
          return text([
            `REWRITE ${String(value.status).toUpperCase()}: ${value.error ?? '未完成'}`,
            value.unitKind ? `段落类型：${UNIT_LABELS[value.unitKind] ?? value.unitKind}` : '',
            ...(value.rejected ?? []).map(item => `· 忽略路由 ${item}`),
            value.hint ? `→ ${value.hint}` : '',
            value.guard?.violations?.length ? `守卫仍判定失败：${value.guard.violations.map(v => `${v.kind}(${v.detail})`).join('; ')}` : '',
            hardReasons(value.guardNotes).length > 0
              ? `守卫阻断项：${hardReasons(value.guardNotes).map(r => r.kind).join(', ')}` : '',
            (value.guardNotes ?? []).some(row => row.kind === 'cliche_deletion')
              ? `精简豁免：${value.guardNotes.find(row => row.kind === 'cliche_deletion').detail}` : '',
            value.keptOriginal ? '原文保持不变，可改用 polish_scan + polish_check 手工分批润色，或提高 cloud 预算后重试。' : '',
          ])
        }
        const g = value.guard ?? {}
        const m = g.metrics ?? {}
        return text([
          `${value.status === 'partial' ? 'PARTIAL' : 'OK'} — ${value.routes?.length ?? 0} routes × ${value.blocks ?? 1} blocks · ${value.mode}/${value.target} · ${value.facts}`,
          value.unitKind ? `段落类型：${UNIT_LABELS[value.unitKind] ?? value.unitKind}（路由来源 ${value.routing?.source ?? 'auto'}）→ ${(value.routing?.routes ?? value.routes ?? []).join(', ')}` : '',
          `guard: ${g.verdict} retention=${m.retention} change=${m.changeRatio} score=${m.scoreBefore}→${m.scoreAfter}${value.flagged ? ` · ⚑ ${value.flagged} 段低于阈值待重写` : ''}${value.unchanged ? ` · ⚠ ${value.unchanged} 块候选未作任何改写` : ''}${value.verbatim ? ` · ${value.verbatim} 块纯公式原样保留` : ''}`,
          value.style ? `风格准入：句式分 ${value.style.before?.gpt}→${value.style.after?.gpt} · 人声分 ${value.style.before?.human}→${value.style.after?.human}${value.styleFallback ? ` · ⚠ ${value.styleFallback} 段风格劣化已回落原文` : ''}` : '',
          value.english ? `英文写作：${String(value.english.verdict).toUpperCase()} · ${value.english.score ?? 100}/100 · ${(value.english.section ?? '未识别章节')} · ${(value.english.todos ?? []).slice(0, 2).join('；') || '无段落级待改'}` : '',
          value.unchanged && value.unchanged === value.blocks - (value.verbatim ?? 0)
            ? '本轮模型没有实际改动正文：常见于候选只回填公式占位或拒绝改写。建议换 mode（native/concise）、提高 variants，或手工指定 models 路由。'
            : '',
          ...(hardReasons(value.guardNotes).length > 0
            ? [hardReasons(value.guardNotes).map(row => `${row.kind}: ${row.detail}`).join(' | ')]
            : []),
          (value.guardNotes ?? []).some(row => row.kind === 'formula_isolated')
            ? `公式隔离：${value.guardNotes.find(row => row.kind === 'formula_isolated').detail}` : '',
          value.glossary ? `glossary: ${value.glossary} 条术语已作为硬约束注入` : '',
          ...(g.violations ?? []).map(row => `✗ ${row.kind}: ${row.detail}`),
          ...(g.advisories ?? []).slice(0, 5).map(row => `⚠ ${row.kind}: ${row.detail}`),
          ...(value.perBlock ?? []).map(row => `block ${row.block}: ${row.adopted ? 'adopted' : 'KEPT ORIGINAL'}${row.flagged ? ' ⚑' : ''}${row.styleRegressed ? ' (style-regressed → original)' : ''} ${row.best} [${row.options.map(o => `${o.route}=${o.score}${o.verdict === 'fail' ? '!' : ''}${o.flagged ? '?' : ''}${o.styleRejected ? '(style!)' : ''}${o.spare ? '(spare)' : ''}`).join(' ')}]`),
          ...(value.changes ?? []).slice(0, 6).map(row => `  #${row.seq} [${row.id}] ${row.from} → ${row.to} · ${row.why}`),
          ...(value.failures ?? []).map(row => `✗ ${row.route}${row.block ? ` block ${row.block}` : ''}: ${row.error}`),
          value.panelPath ? `决策页：${value.panelPath}` : (value.panelError ? `决策页未写入：${value.panelError}` : ''),
          '',
          'BEST:',
          value.best ?? '',
          `spend: ${value.spend?.calls ?? 0} calls total for this plugin (${value.spend?.inputTokens ?? 0} in / ${value.spend?.outputTokens ?? 0} out tokens)`,
        ])
      },
    },
    async execute(args, exec) {
      let eff = withPreset(config, args?.preset)
      const input = { ...(args ?? {}) }
      delete input.preset
      delete input.minRetention
      // Workspace guard rules extend the profile patch before anything is judged.
      let glossaryHits = 0
      let injected = 0
      const where = await workspaceOf(ctx, exec)
      if (where.cwd !== undefined) {
        const loadedRules = await loadRules(where.cwd)
        const merged = mergeRules(eff, loadedRules.rules)
        eff = { ...eff, guard: merged, forbidden: merged.forbiddenKeywords }
      }
      const floor = Number(args?.minRetention)
      if (Number.isFinite(floor) && floor > 0 && floor <= 1) eff = { ...eff, guard: { ...eff.guard, minRetention: floor } }
      if (where.cwd !== undefined) {
        const rc = await projectConfig(ctx, exec)
        const rcEff = rc.merged?.effective ?? {}
        if (input.target === undefined && (rcEff.language === 'zh' || rcEff.language === 'en')) {
          input.target = rcEff.language
        }
        const { doc: stored } = await loadGlossary(where.cwd)
        const block = glossaryBlock(withRcGlossary(materialise(stored, String(args?.branch ?? 'main')), rcEff), String(input.text ?? ''))
        if (block.block.length > 0) {
          glossaryHits = block.keepTerms.length
          input.keepTerms = [...new Set([...(input.keepTerms ?? []), ...block.keepTerms])]
          input.note = [input.note, block.block].filter(Boolean).join('\n')
        }
        // The writer's own habits (sampled manuscripts plus every edit they adopted or
        // vetoed) and the paragraph moulds this draft actually shows travel into the
        // prompt, so the cloud lane stops fighting preferences the author already
        // expressed. Both are advisory: an unreadable profile never blocks a rewrite.
        const extra = []
        try {
          const stored = await loadProfile(where.cwd)
          const voiceBlock = voicePromptBlock(stored.profile)
          if (stored.exists && !voiceBlock.includes('尚未建立')) extra.push(voiceBlock)
        } catch {
          // no persisted voice: rewrite under the general academic contract
        }
        try {
          const disc = scanDiscourse(String(input.text ?? ''), { format: detectFormat(String(args?.format ?? args?.file ?? 'txt')) })
          const mould = discourseBlock(disc)
          if (mould !== '') extra.push(mould)
        } catch {
          // cross-paragraph shape is a bonus, not a prerequisite
        }
        if (extra.length > 0) input.note = [input.note, ...extra].filter(Boolean).join('\n')
        injected = extra.length
      }
      const out = await cloudRewrite(llm, input, eff, exec?.signal)
      out.glossary = glossaryHits
      // The effective output language is part of the contract; report it even when
      // the cloud lane was unavailable before any block could be planned.
      if (out.target === undefined) out.target = ['en', 'zh', 'auto'].includes(input.target) ? input.target : 'auto'
      record('rewrite', {
        voiceInjected: injected,
        status: out.status,
        mode: out.mode,
        kind: out.unitKind,
        routeSource: out.routing?.source,
        flagged: out.flagged,
        routes: (out.routes ?? []).length,
        blocks: out.blocks ?? 0,
        guard: out.guard?.verdict,
        score: out.guard?.metrics ? `${out.guard.metrics.scoreBefore}→${out.guard.metrics.scoreAfter}` : undefined,
        panel: out.panelPath,
        terms: out.glossary,
      })
      if (args?.panel === true && Array.isArray(out.perBlock) && out.perBlock.length > 0) {
        const where = await workspaceOf(ctx, exec)
        if (where.cwd === undefined) {
          out.panelError = where.error
          return out
        }
        const blocks = out.perBlock.map((row, i) => {
          const candidates = (out.candidates ?? [])
            .filter(cand => (cand.block ?? 1) === (row.block ?? i + 1))
            .map(cand => ({
              route: cand.route,
              text: cand.revised ?? '',
              verdict: cand.verdict,
              score: cand.score,
              retention: cand.retention,
              change: cand.change,
              changes: cand.changes ?? [],
              ...(cand.refined ? { refined: true } : {}),
            }))
          return {
            id: row.block ?? i + 1,
            original: row.source ?? '',
            // A style-rejected block has no adoptable candidate text, so show the
            // rejected route's changelog at block level for per-row veto.
            changes: candidates.length === 0 ? (row.changes ?? []) : [],
            candidates,
          }
        })
        try {
          const html = renderPanel({
            title: 'polish_rewrite 候选对照',
            meta: { 模式: out.mode, 状态: out.status, 守卫: out.guard?.verdict ?? '-' },
            blocks,
          })
          const absolute = join(where.cwd, config.panelFile)
          const saved = await writeText(absolute, html)
          if (saved.ok) out.panelPath = absolute
          else out.panelError = saved.error
        } catch (error) {
          out.panelError = String(error?.message ?? error)
        }
      }
      return out
    },
  }
}

/** The cloud review panel tool. */
function reviewTool(config, llm) {
  return {
    name: 'polish_review',
    description: 'Ask several cloud models to review a manuscript excerpt independently against a fixed rubric (clarity, logic, evidence match, terminology, quantification, register, reproducibility, figures), then merge their findings locally: repeated findings become consensus, single-reviewer ones are marked as dissent, and the local scanner score is reported next to them so a reviewer praising weak text is visible. Use it before submission, when the user asks "how good is this", or to find issues rewriting cannot fix. It does not change the text.',
    parameters: {
      text: { type: 'string', required: true, description: 'Excerpt to review.' },
      focus: { type: 'string', description: 'What to prioritise, e.g. "reviewer 2 objections", "statistical reporting", "caption self-containment".' },
      models: { type: 'array', items: { type: 'string' }, description: 'Explicit "provider/model" reviewers; omitted uses cloud.models.' },
      variants: { type: 'integer', description: `Reviewer count 1-4; default ${config.cloud.variants}.` },
      preset: { type: 'string', enum: PRESET_IDS, description: `Venue contract reviewers judge against; default "${config.preset ?? 'general'}".` },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          status: { type: 'string' },
          reviewers: { type: 'array', items: { type: 'string' } },
          failures: { type: 'array', items: { type: 'object', additionalProperties: true } },
          scores: { type: 'object', additionalProperties: true },
          rubric: { type: 'array', items: { type: 'object', additionalProperties: true } },
          consensus: { type: 'array', items: { type: 'object', additionalProperties: true } },
          dissent: { type: 'array', items: { type: 'string' } },
          localScore: { type: 'integer' },
          localCounters: { type: 'object', additionalProperties: true },
          spend: { type: 'object', additionalProperties: true },
          error: { type: 'string' },
        },
      },
      render: (_args, value) => {
        if (value.status !== 'ok') {
          return text([`REVIEW ${String(value.status).toUpperCase()}: ${value.error ?? ''}`, `本地扫描分 ${value.localScore ?? '-'}`])
        }
        return text([
          `REVIEW — ${value.reviewers.length} reviewers · local scan ${value.localScore}/100`,
          `scores: ${Object.entries(value.scores).map(([key, score]) => `${key}=${score ?? '?'}`).join(' ')}`,
          ...value.consensus.map(row => `${SEV_MARK[row.severity] ?? '·'} [${row.dimension}] ×${row.votes} ${row.where} → ${row.fix}`),
          value.dissent.length > 0 ? `仅一家提出: ${value.dissent.join('; ')}` : '',
          ...(value.failures ?? []).map(row => `✗ ${row.route}: ${row.error}`),
          `spend: ${value.spend?.calls ?? 0} calls (${value.spend?.outputTokens ?? 0} output tokens)`,
        ])
      },
    },
    async execute(args, exec) {
      const out = await cloudReview(llm, args ?? {}, withPreset(config, args?.preset), exec?.signal)
      record('review', {
        status: out.status,
        reviewers: (out.reviewers ?? []).length,
        consensus: (out.consensus ?? []).length,
        localScore: out.localScore,
      })
      return out
    },
  }
}

/**
 * Workspace root for the file-scoped tools.
 * @param {object} ctx - host context.
 * @param {object} exec - tool execution handle.
 * @returns {Promise<{ cwd?: string, error?: string }>} the directory or a reason.
 */
async function workspaceOf(ctx, exec) {
  if (exec?.agent === undefined) return { error: '此工具需要 agent 会话上下文来定位工作目录' }
  try {
    const cwd = await ctx.workingDirectory.ensure(exec.agent, exec.signal)
    setWorkspace(cwd)
    return { cwd }
  } catch (error) {
    return { error: `工作目录解析失败：${String(error?.message ?? error)}` }
  }
}

/** The project glossary tool. */
function glossaryTool(config, ctx) {
  return {
    name: 'polish_glossary',
    description: 'Keep a project-level terminology table so wording stays identical across sections, across cloud routes, and across sessions. Stored atomically in the workspace at .dsh-paper-polish/glossary.json. Actions: show (current table), learn (extract bilingual definition candidates from a passage, writes nothing), add (merge entries), remove, audit (report where a passage violates the agreed forms), audit-abbrev (cross-section acronym consistency: multiple forms, first-use position, case drift, judged against the glossary). polish_rewrite and polish_pipeline read the same table automatically, so building it early pays off on long manuscripts.',
    parameters: {
      action: { type: 'string', required: true, enum: ['show', 'learn', 'extract', 'conflicts', 'add', 'remove', 'audit', 'audit-abbrev', 'branch-list', 'branch-create', 'branch-delete', 'branch-sync', 'branch-push'], description: 'What to do: table work, or branch management (list/create/delete/sync/pull base updates/push selected rows back).' },
      text: { type: 'string', description: 'Passage for learn and audit.' },
      file: { type: 'string', description: 'Manuscript path for extract (whole-document candidate scan).' },
      branch: { type: 'string', description: 'Branch scope for show/add/remove/audit (e.g. draft, en, final). Omit or “main” for the base table.' },
      name: { type: 'string', description: 'Branch name for branch-create/branch-delete.' },
      keys: { type: 'array', items: { type: 'string' }, description: 'For branch-push: entry ids or forms to promote into the base table; omit to push every differing row.' },
      overwrite: { type: 'boolean', description: 'For branch-create: replace an existing branch.' },
      minCount: { type: 'integer', description: 'For extract: minimum occurrences to list a candidate; default 2.' },
      entries: {
        type: 'array',
        description: 'Rows for add: zh/en/form/variants/note.',
        items: {
          type: 'object', additionalProperties: false,
          properties: {
            zh: { type: 'string', description: 'Chinese label.' },
            en: { type: 'string', description: 'English label.' },
            form: { type: 'string', description: 'Surface form that must be used; defaults to en or zh.' },
            variants: { type: 'array', items: { type: 'string' }, description: 'Disallowed alternative spellings.' },
            note: { type: 'string', description: 'Usage constraint worth remembering.' },
          },
        },
      },
      targets: { type: 'array', items: { type: 'string' }, description: 'Ids or surface forms to remove.' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          action: { type: 'string' },
          path: { type: 'string' },
          exists: { type: 'boolean' },
          source: { type: 'string' },
          branch: { type: 'string' },
          branches: { type: 'array', items: { type: 'object', additionalProperties: true } },
          inherited: { type: 'integer' },
          overridden: { type: 'integer' },
          dropped: { type: 'integer' },
          pushed: { type: 'array', items: { type: 'string' } },
          skipped: { type: 'array', items: { type: 'string' } },
          kept: { type: 'array', items: { type: 'string' } },
          entries: { type: 'array', items: { type: 'object', additionalProperties: true } },
          candidates: { type: 'array', items: { type: 'object', additionalProperties: true } },
          conflicts: { type: 'array', items: { type: 'object', additionalProperties: true } },
          added: { type: 'array', items: { type: 'string' } },
          updated: { type: 'array', items: { type: 'string' } },
          removed: { type: 'array', items: { type: 'string' } },
          missing: { type: 'array', items: { type: 'string' } },
          violations: { type: 'array', items: { type: 'object', additionalProperties: true } },
          findings: { type: 'array', items: { type: 'object', additionalProperties: true } },
          verdict: { type: 'string' },
          stats: { type: 'object', additionalProperties: true },
          note: { type: 'string' },
          source: { type: 'string' },
          saved: { type: 'boolean' },
          error: { type: 'string' },
          ...RC_RECEIPT_PROPS,
        },
      },
      render: (_args, value) => {
        if (value.error !== undefined) return text([`GLOSSARY ${String(value.action).toUpperCase()}: ${value.error}`])
        if (value.action === 'learn') {
          return text([
            `从该段落抽出 ${value.candidates.length} 个候选（未写入）`,
            ...value.candidates.slice(0, 20).map(row => `· ${row.zh || '(无中文)'} = ${row.en} [${row.confidence}] ${row.note}`),
            '确认后用 action=add 提交。',
          ])
        }
        if (value.action === 'extract') {
          return text([
            `全文候选术语 ${value.candidates.length} 个（来自 ${value.source ?? '(inline)'}，未写入）`,
            ...value.candidates.slice(0, 40).map((row, i) => `${i + 1}. ${row.zh || '(无中文)'} = ${row.en || row.form} ×${row.count}${row.firstLine ? ` @行${row.firstLine}` : ''} [${row.confidence}]${row.known ? ' 已在表内' : ''} ${row.note ?? ''}`),
            value.candidates.length > 40 ? `… ${value.candidates.length - 40} 条未列出` : '',
            '把要采纳的行用 action=add 提交（entries 传同一批 zh/en/form），即可入库。',
          ])
        }
        if (value.action === 'conflicts') {
          return text([
            value.conflicts.length === 0 ? '术语表没有发现冲突。' : `发现 ${value.conflicts.length} 组冲突：`,
            ...value.conflicts.map(row => `‼ ${row.kind}：${row.detail}（${row.forms.join(' / ')}）→ ${row.fix}`),
            value.conflicts.length > 0 ? '冲突未解决时 polish_pipeline 会停在起点不消耗 token。' : '',
          ])
        }
        if (value.action === 'audit') {
          return text([
            `审计 ${value.path}`,
            ...(value.violations ?? []).map(row => `‼ 段 ${row.sentence} 用了「${row.used}」，应为「${row.term}」 | ${row.excerpt}`),
            ...(value.missing ?? []).map(row => `⚠ 表内术语「${row}」在文中一次都没出现首选写法`),
            (value.violations ?? []).length === 0 && (value.missing ?? []).length === 0 ? '未发现术语违反。' : '',
          ])
        }
        if (value.action === 'audit-abbrev') {
          return text([
            `缩写一致性 · ${value.source ?? '(inline)'} · glossary ${value.stats?.glossaryEntries ?? 0} 条 / 缩写 ${value.stats?.acronymRows ?? 0} 条 · ${value.verdict?.toUpperCase() ?? ''}`,
            ...(value.findings ?? []).map(row => `  ${row.severity === 'medium' ? '⚠' : '·'} 行${row.line} [${row.kind}] ${row.detail} → ${row.fix}`),
            (value.findings ?? []).length === 0 ? '缩写写法与 glossary 一致。' : '',
            value.note,
          ])
        }
        if (value.action === 'add') return text([`已保存 ${value.path}`, `新增 ${value.added.join(', ') || '无'}；更新 ${value.updated.join(', ') || '无'}；表内共 ${value.entries.length} 条`])
        if (value.action === 'remove') return text([`已保存 ${value.path}`, `删除 ${value.removed.join(', ') || '无'}；未找到 ${value.missing.join(', ') || '无'}；余 ${value.entries.length} 条`])
        if (value.action.startsWith('branch-')) {
          const rows = value.branches ?? []
          return text([
            `${value.action}：${value.error ?? `分支表共 ${rows.length} 个分支`}`,
            ...rows.map(row => `· ${row.name}：生效 ${row.entries} 条（覆写 ${row.overridden} / 剔除 ${row.dropped}）${row.stale ? ' ⚠ 主表已更新，可 branch-sync' : ''} · ${row.at ? new Date(row.at).toLocaleDateString() : '—'}`),
            value.pushed?.length ? `已回推主表：${value.pushed.join('、')}` : '',
            value.skipped?.length ? `未处理：${value.skipped.join('、')}` : '',
            value.added?.length || value.updated?.length ? `同步：新增 ${value.added.length}、更新 ${value.updated.length}、保留分支自有 ${value.kept.length}` : '',
          ])
        }
        return text([
          `${value.exists ? '已存在' : '尚未创建'} ${value.path}${value.branch && value.branch !== 'main' ? ` · 分支 ${value.branch}（继承 ${value.inherited}，覆写 ${value.overridden}，剔除 ${value.dropped}）` : ''}`,
          ...(value.entries ?? []).map(entry => `· ${entry.zh || '(—)'} = ${entry.en || '(—)'} → 统一写作「${entry.form}」${entry.variants?.length ? `（避免 ${entry.variants.filter(v => v !== entry.form).join('/') || '—'}）` : ''}${entry.note ? ` · ${entry.note}` : ''}`),
          value.entries?.length === 0 ? '空表：用 action=learn 从正文抽候选，再 action=add 落表。' : '',
        ])
      },
    },
    async execute(args, exec) {
      const action = String(args?.action ?? 'show')
      const where = await workspaceOf(ctx, exec)
      if (where.error !== undefined) return { action, error: where.error }
      const loaded = await loadGlossary(where.cwd)
      const rc = await projectConfig(ctx, exec)
      const rcEff = rc.merged?.effective ?? {}
      const scope = (String(args?.branch ?? 'main').trim().toLowerCase() || 'main')
      // Mutating actions work on the stored table only; read-only actions see the
      // project overlay from `.polishrc` glossary on top of it.
      const storedActive = action.startsWith('branch-') ? null : materialise(loaded.doc, scope)
      const active = storedActive === null ? null : withRcGlossary(storedActive, rcEff)
      let result
      if (action === 'branch-list') {
        result = { action, path: loaded.path, exists: loaded.exists, branch: 'main', entries: loaded.doc.entries, branches: branchRows(loaded.doc) }
      } else if (action === 'branch-create') {
        const out = createBranch(loaded.doc, args?.name, { overwrite: args?.overwrite === true })
        const saved = out.error === undefined ? await saveGlossary(where.cwd, out.doc) : { ok: false, path: loaded.path, error: out.error }
        result = {
          action, path: saved.path, branches: branchRows(out.doc),
          ...(out.error === undefined ? { branch: out.branch, entries: materialise(out.doc, out.branch).entries } : { error: out.error }),
          ...(saved.error === undefined ? {} : { error: saved.error }),
        }
      } else if (action === 'branch-delete') {
        const out = deleteBranch(loaded.doc, args?.name)
        const saved = await saveGlossary(where.cwd, out.doc)
        result = {
          action, path: saved.path, branches: branchRows(out.doc), entries: out.doc.entries,
          ...(out.removed ? {} : { error: `没有分支 ${String(args?.name ?? '')}` }),
        }
      } else if (action === 'branch-sync') {
        const out = syncBranch(loaded.doc, scope)
        const saved = await saveGlossary(where.cwd, out.doc)
        result = {
          action, path: saved.path, branch: scope, added: out.added, updated: out.updated, kept: out.kept,
          entries: materialise(out.doc, scope).entries, branches: branchRows(out.doc),
          ...(out.error === undefined ? {} : { error: out.error }),
        }
      } else if (action === 'branch-push') {
        const out = pushBranch(loaded.doc, scope, args?.keys)
        const saved = await saveGlossary(where.cwd, out.doc)
        result = {
          action, path: saved.path, branch: scope, pushed: out.pushed, skipped: out.skipped,
          entries: out.doc.entries, branches: branchRows(out.doc),
          ...(out.error === undefined ? {} : { error: out.error }),
        }
      } else if (action === 'learn') {
        result = { action, path: loaded.path, candidates: learnTerms(String(args?.text ?? '')) }
      } else if (action === 'extract') {
        const found = await loadSource(ctx, args, exec, 'GLOSSARY')
        if (found.error !== undefined) return { action, path: loaded.path, error: found.error, candidates: [] }
        result = {
          action,
          path: loaded.path,
          source: found.source,
          candidates: extractTerms(found.raw, active ?? loaded.doc, { minCount: args?.minCount, limit: args?.limit }),
        }
      } else if (action === 'conflicts') {
        result = {
          action, path: loaded.path, exists: loaded.exists, branch: scope,
          entries: active.entries, conflicts: findConflicts(active),
        }
      } else if (action === 'audit') {
        const audit = auditText(String(args?.text ?? ''), active)
        result = { action, path: loaded.path, branch: scope, violations: audit.violations, missing: audit.missing }
      } else if (action === 'audit-abbrev') {
        const found = await loadSource(ctx, args, exec, 'GLOSSARY')
        if (found.error !== undefined) return { action, path: loaded.path, error: found.error, findings: [] }
        const audit = auditAbbreviations(found.raw, active)
        result = { action, path: loaded.path, branch: scope, source: found.source, ...audit }
      } else if (action === 'add') {
        const merged = mergeEntries(storedActive ?? loaded.doc, args?.entries ?? [])
        if (scope === 'main') {
          const saved = await saveGlossary(where.cwd, merged.doc)
          result = {
            action, path: saved.path, exists: true, saved: saved.ok,
            entries: merged.doc.entries, added: merged.added, updated: merged.updated,
            ...(saved.error ? { error: saved.error } : {}),
          }
        } else {
          const doc2 = writeBranchEntries(loaded.doc, scope, merged.doc.entries)
          const saved = await saveGlossary(where.cwd, doc2)
          result = {
            action, branch: scope, path: saved.path, exists: true, saved: saved.ok,
            entries: materialise(doc2, scope).entries, added: merged.added, updated: merged.updated,
            branches: branchRows(doc2),
            ...(saved.error ? { error: saved.error } : {}),
          }
        }
      } else if (action === 'remove') {
        const cut = removeEntries(storedActive ?? loaded.doc, args?.targets ?? [])
        if (scope === 'main') {
          const saved = await saveGlossary(where.cwd, cut.doc)
          result = {
            action, path: saved.path, exists: true, saved: saved.ok,
            entries: cut.doc.entries, removed: cut.removed, missing: cut.missing,
            ...(saved.error ? { error: saved.error } : {}),
          }
        } else {
          const doc2 = writeBranchEntries(loaded.doc, scope, cut.doc.entries)
          const saved = await saveGlossary(where.cwd, doc2)
          result = {
            action, branch: scope, path: saved.path, exists: true, saved: saved.ok,
            entries: materialise(doc2, scope).entries, removed: cut.removed, missing: cut.missing,
            branches: branchRows(doc2),
            ...(saved.error ? { error: saved.error } : {}),
          }
        }
      } else {
        result = {
          action: 'show', path: loaded.path, exists: loaded.exists, branch: scope,
          entries: active.entries, inherited: active.inherited, overridden: active.overridden, dropped: active.dropped,
          branches: branchRows(loaded.doc),
        }
      }
      if (result.action === 'add' || result.action === 'remove') {
        noteTerm({
          action: result.action,
          ...(result.added === undefined ? {} : { added: result.added }),
          ...(result.updated === undefined ? {} : { updated: result.updated }),
          ...(result.removed === undefined ? {} : { removed: result.removed }),
          entries: result.entries?.length ?? 0,
        })
      }
      record('glossary', {
        action: result.action,
        entries: result.entries?.length,
        added: result.added?.length,
        candidates: result.candidates?.length,
        conflicts: result.conflicts?.length,
        violations: result.violations?.length,
        saved: result.saved,
      })
      return { ...result, ...configReceipt(rc) }
    },
  }
}

/** The file-level editing tool. */
function applyTool(config, ctx) {
  return {
    name: 'polish_apply',
    description: 'Apply rewrites to a manuscript file without ever touching the original. action=plan lists editable units (prose / heading / protected) so you know what may change; action=edit takes units [{index, text}], rejects any unit whose LaTeX/Typst/Markdown commands, formulas, labels, or link targets drifted, rejects units failing polish_check, applies the survivors, and writes a sibling .polished file plus a .polish-report review document when write=true. action=patch adopts structured patches [{id, offset, original, replacement}] from polish_gpt repair / polish_humanize deai one row at a time: adopt=[ids] keeps only those rows, reject=[ids] rolls those back, rollback=true inverts the whole set. action=batch does the same for a WHOLE CLASS at once — group the rows (groupBy=kind/tell/risk/size/section), select them with include/exclude rules plus a change-size window, preview the decision with dryRun=true, then apply; every accepted row is re-checked against the manuscript number/citation fingerprint and a row that would move a fact is rolled back and reported. Every row is re-located by its original span and the assembled text passes the fact guard. Use this instead of hand-editing a .tex file, where a stray brace is easy to introduce. .docx/.docm is read-only here: the tool refuses to rewrite the binary Word file and points to the workspace docx-bridge instead.',
    parameters: {
      action: { type: 'string', required: true, enum: ['plan', 'edit', 'patch', 'batch'], description: 'Inspect units, apply whole-unit edits, adopt structured patches row-by-row, or adopt a rule-selected group of them.' },
      file: { type: 'string', description: 'Path relative to the session working directory (.tex/.typ/.md/.txt).' },
      text: { type: 'string', description: 'Inline source when no file is used.' },
      format: { type: 'string', description: 'Override format detection: tex/typ/md/txt.' },
      units: {
        type: 'array',
        description: 'For edit: replacements keyed by the unit index from plan.',
        items: {
          type: 'object', additionalProperties: false,
          properties: {
            index: { type: 'integer', required: true, description: 'Unit index reported by plan.' },
            text: { type: 'string', required: true, description: 'Rewritten unit text, commands intact.' },
          },
        },
      },
      write: { type: 'boolean', description: 'Write the polished copy and report; default false (preview only).' },
      patches: {
        type: 'array',
        description: 'For patch: structured rows {id, offset, original, replacement} from polish_gpt repair / polish_humanize deai.',
        items: { type: 'object', additionalProperties: true },
      },
      adopt: { type: 'array', items: { type: 'string' }, description: 'For patch: patch ids to accept (default all).' },
      reject: { type: 'array', items: { type: 'string' }, description: 'For patch: patch ids to roll back (left as original).' },
      rollback: { type: 'boolean', description: 'For patch: invert the supplied patches (undo a repair) instead of applying them.' },
      groupBy: { type: 'array', items: { type: 'string' }, description: 'For batch: grouping dimensions — kind/tell/risk/size/section (default kind). A list crosses them.' },
      includeKinds: { type: 'array', items: { type: 'string' }, description: 'For batch: only adopt rows whose kind is listed, e.g. ["zh_buzzword"].' },
      excludeKinds: { type: 'array', items: { type: 'string' }, description: 'For batch: skip these kinds, e.g. ["structure"] to leave clause-length edits alone.' },
      includeTells: { type: 'array', items: { type: 'string' }, description: 'For batch: only adopt rows carrying one of these GPT tell ids.' },
      excludeTells: { type: 'array', items: { type: 'string' }, description: 'For batch: never adopt rows carrying these tell ids.' },
      includeRisk: { type: 'array', items: { type: 'string' }, description: 'For batch: risk classes to accept — safe / needs-eye / blocked (blocked is always refused).' },
      ids: { type: 'array', items: { type: 'string' }, description: 'For batch: explicit allow-list; nothing else is adopted.' },
      excludeIds: { type: 'array', items: { type: 'string' }, description: 'For batch: explicit deny-list.' },
      maxChangeChars: { type: 'integer', description: 'For batch: refuse rows whose edit is longer than this many characters.' },
      minChangeChars: { type: 'integer', description: 'For batch: refuse rows whose edit is shorter than this many characters.' },
      prefer: { type: 'string', enum: ['aggressive', 'conservative'], description: 'For batch: conservative also skips needs-eye rows, aggressive keeps them.' },
      dryRun: { type: 'boolean', description: 'For batch: compute the decision and the resulting text without writing; default true.' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          action: { type: 'string' },
          format: { type: 'string' },
          patchApplied: { type: 'array', items: { type: 'object', additionalProperties: true } },
          patchSkipped: { type: 'array', items: { type: 'object', additionalProperties: true } },
          units: { type: 'array', items: { type: 'object', additionalProperties: true } },
          applied: { type: 'integer' },
          rejected: { type: 'array', items: { type: 'object', additionalProperties: true } },
          formulas: { type: 'integer' },
          marks: { type: 'array', items: { type: 'object', additionalProperties: true } },
          polishedPath: { type: 'string' },
          reportPath: { type: 'string' },
          snapshot: { type: 'string' },
          preview: { type: 'string' },
          value: { type: 'string' },
          groups: { type: 'object', additionalProperties: true },
          adopted: { type: 'array', items: { type: 'string' } },
          adoptCount: { type: 'integer' },
          skipCount: { type: 'integer' },
          conservation: { type: 'object', additionalProperties: true },
          dryRun: { type: 'boolean' },
          decision: { type: 'string' },
          error: { type: 'string' },
        },
      },
      render: (_args, value) => {
        // A non-empty `error` on plan/edit is a hard failure worth its own line; on
        // patch/batch it is a guard note that belongs under the change list.
        const hardError = value.error !== undefined && value.error !== '' && value.action !== 'patch' && value.action !== 'batch'
        if (hardError) return text([`APPLY ${String(value.action).toUpperCase()}: ${value.error}`])
        if (value.action === 'batch') {
          const grouped = value.groups ?? {}
          return text([
            `batch(${value.format}): 采纳 ${value.adoptCount ?? 0} / ${(grouped.totals?.patches ?? 0)} 条，跳过 ${value.skipCount ?? 0} 条${value.dryRun ? ' · dry-run（未写入）' : ''}${value.error ? ` · ${value.error}` : ''}`,
            ...(grouped.groups ?? []).slice(0, 12).map(row => `  ▸ ${row.label}：${row.count} 条（风险 ${row.risk}）`),
            ...(value.patchApplied ?? []).slice(0, 10).map(row => `  ✓ ${row.id} @${row.offset}${row.relocated ? '(重定位)' : ''} ${String(row.original ?? '').slice(0, 36)} → ${String(row.replacement ?? '').slice(0, 36)}`),
            ...(value.patchSkipped ?? []).slice(0, 8).map(row => `  ✗ ${row.id}: ${row.reason}`),
            value.decision ? `---\n${value.decision}` : '',
            value.polishedPath && value.polishedPath !== '(未写入)' ? `输出：${value.polishedPath}` : '',
          ])
        }
        if (value.action === 'patch') {
          return text([
            `patch(${value.format}): 采纳 ${value.applied} / ${(value.patchApplied ?? []).length + (value.patchSkipped ?? []).length} 条，跳过 ${(value.patchSkipped ?? []).length} 条${value.error ? ` · ${value.error}` : ''}`,
            ...(value.patchApplied ?? []).map(row => `  ✓ ${row.id} @${row.offset}${row.relocated ? '(重定位)' : ''} ${String(row.original ?? '').slice(0, 40)} → ${String(row.replacement ?? '').slice(0, 40)}${row.why ? ` (${row.why})` : ''}`),
            ...(value.patchSkipped ?? []).map(row => `  ✗ ${row.id}: ${row.reason}`),
            value.polishedPath && value.polishedPath !== '(未写入)' ? `输出：${value.polishedPath}` : '',
            `---\n${value.value ?? ''}`,
          ])
        }
        if (value.action === 'plan') {
          return text([
            `format=${value.format} · ${value.units.length} 段（prose 可改，heading/protected 不动）`,
            ...value.units.slice(0, 60).map(unit => `[${unit.index}] ${unit.kind}${unit.heading ? ` «${unit.heading}»` : ''} ${unit.chars}字 · ${unit.preview}`),
            value.units.length > 60 ? `… ${value.units.length - 60} 段未列出` : '',
          ])
        }
        return text([
          `edit(${value.format}): 应用 ${value.applied} 段，拒绝 ${value.rejected.length} 段 · 公式 ${value.formulas ?? 0} 处按字节保留`,
          ...value.rejected.map(row => `✗ 段 ${row.index}: ${row.reason}`),
          ...(value.marks ?? []).slice(0, 20).map(row => `段 ${row.index}: ${row.text}`),
          value.write === undefined ? '' : `输出：${value.polishedPath} / ${value.reportPath}`,
          value.snapshot ? `快照：${value.snapshot}（polish_versions action=list 可回退）` : '',
          value.preview ? `---\n${value.preview}` : '',
        ])
      },
    },
    async execute(args, exec) {
      const action = String(args?.action ?? 'plan')
      const where = await workspaceOf(ctx, exec)
      if (where.error !== undefined) return { action, error: where.error }
      const source = String(args?.file ?? '')
      if (isDocxName(source)) {
        return { action, error: '插件对 .docx 只做只读体检，不改写二进制 Word 文件；体检请用 polish_lint / polish_report / polish_preflight，改写请先用工作区的 docx-bridge 或另存为文本' }
      }
      let raw = ''
      if (source.length > 0) {
        const located = insideWorkspace(where.cwd, source)
        if (located.error !== undefined) return { action, error: located.error }
        try {
          raw = await readText(located.path, exec.signal)
        } catch (error) {
          return { action, error: `读取 ${source} 失败：${String(error?.message ?? error)}` }
        }
      } else {
        raw = String(args?.text ?? '')
      }
      if (raw.trim().length === 0) return { action, error: '没有内容' }
      const format = args?.format !== undefined ? detectFormat(args.format) : (source !== '' ? detectFormat(source) : 'txt')
      const units = splitUnits(raw, format)
      if (action === 'batch') {
        // Rule-selected batch adoption. The decision is computed first and shown
        // before anything is written, because a batch hides a factual change far
        // more easily than a single row does.
        const supplied = Array.isArray(args?.patches) ? args.patches : []
        const groupedEmpty = { groups: [], totals: { patches: 0, groups: 0, safe: 0, needsEye: 0, blocked: 0 } }
        if (supplied.length === 0) {
          return {
            action, format, patchApplied: [], patchSkipped: [], adopted: [], adoptCount: 0, skipCount: 0,
            groups: groupedEmpty, conservation: { ok: true, checked: 0 }, dryRun: true, decision: '',
            units, value: raw, preview: '', polishedPath: '(未写入)', formulas: extractFormulas(raw, format).length,
            error: 'batch 需要 patches（来自 polish_gpt repair / polish_humanize deai 的 structured rows）',
          }
        }
        const list = arr => (Array.isArray(arr) ? arr.filter(x => typeof x === 'string') : undefined)
        const criteria = {
          groupBy: list(args?.groupBy) ?? 'kind',
          ...(list(args?.includeKinds) ? { includeKinds: list(args.includeKinds) } : {}),
          ...(list(args?.excludeKinds) ? { excludeKinds: list(args.excludeKinds) } : {}),
          ...(list(args?.includeTells) ? { includeTells: list(args.includeTells) } : {}),
          ...(list(args?.excludeTells) ? { excludeTells: list(args.excludeTells) } : {}),
          ...(list(args?.includeRisk) ? { includeRisk: list(args.includeRisk) } : {}),
          ...(list(args?.ids) ? { ids: list(args.ids) } : {}),
          ...(list(args?.excludeIds) ? { excludeIds: list(args.excludeIds) } : {}),
          ...(Number(args?.maxChangeChars) > 0 ? { maxChangeChars: Number(args.maxChangeChars) } : {}),
          ...(Number(args?.minChangeChars) > 0 ? { minChangeChars: Number(args.minChangeChars) } : {}),
          ...(args?.prefer === 'conservative' || args?.prefer === 'aggressive' ? { prefer: args.prefer } : {}),
        }
        const dryRun = args?.dryRun !== false && args?.write !== true
        const out = applyGroups(raw, supplied, criteria, { dryRun })
        const spans = compareSpans(raw, out.text, format)
        const view = groupPatches(supplied, { by: criteria.groupBy, source: raw })
        const decision = planAdoption(supplied, criteria, { source: raw }).preview
        let batchPath = ''
        if (args?.write === true && !dryRun && out.conservation.ok && spans.ok && out.text !== raw && source.length > 0) {
          const where = await workspaceOf(ctx, exec)
          if (where.cwd !== undefined) {
            const saved = await writeText(join(where.cwd, polishedPath(source)), out.text)
            if (saved.ok) batchPath = polishedPath(source)
          }
        }
        record('apply', { file: source || '(inline)', action: 'batch', adopted: out.adoptedCount, skipped: out.skippedCount, conserved: out.conservation.ok })
        const fault = !out.conservation.ok ? '守恒校验未通过：仅预览，未写入' : spans.ok ? '' : '命令/公式漂移：仅预览，未写入'
        return {
          action,
          format,
          patchApplied: out.applied.map(row => ({ id: row.id, offset: row.offset, original: row.original, replacement: row.replacement, ...(row.relocated ? { relocated: true } : {}) })),
          patchSkipped: out.skipped,
          adopted: out.adopted,
          adoptCount: out.adoptedCount,
          skipCount: out.skippedCount,
          groups: view,
          conservation: out.conservation,
          dryRun,
          decision,
          units,
          value: out.text,
          preview: out.text,
          polishedPath: batchPath || '(未写入)',
          formulas: extractFormulas(raw, format).length,
          error: out.error ?? fault,
        }
      }
      if (action === 'patch') {
        // Structured patches adopt/rollback single changes by stable id. Every
        // accepted row is re-located against the current text by its original
        // span; a mismatch is reported, never applied. The assembled text still
        // goes through the same fact/spans guard as whole-unit edits.
        const supplied = Array.isArray(args?.patches) ? args.patches : []
        const rows = args?.rollback === true ? invertPatches(supplied) : supplied
        const result = applyStructuredPatches(raw, rows, {
          ...(Array.isArray(args?.adopt) ? { accept: args.adopt } : {}),
          ...(Array.isArray(args?.reject) ? { reject: args.reject } : {}),
        })
        const base = withPreset(config, args?.preset)
        const spans = compareSpans(raw, result.text, format)
        // A rollback restores earlier text rather than producing a new rewrite;
        // its conservation is guaranteed by the patch engine's original-span match,
        // so the retention-style rewrite guard (which would reject a reversal) is not
        // applicable. Both directions still require the command/formula spans to hold.
        const isRollback = args?.rollback === true
        const outcome = isRollback ? null : guardUnit(raw, result.text, format, {
          minRetention: base.guard.minRetention,
          maxChangeRatio: base.maxChangeRatio,
          protectedPhrases: base.guard.protectedPhrases ?? [],
          forbidden: base.forbidden ?? [],
          formulaIsolation: base.guard.formulaIsolation,
          checkRows: 4,
        })
        const conserved = spans.ok && (isRollback || (hardReasons(outcome.reasons).length === 0 && outcome.verdict !== 'fail'))
        const guardNote = conserved ? '' : `守恒校验未通过（${spans.ok ? '' : '命令/公式漂移 '}${isRollback ? '' : (outcome.reasons ?? []).map(r => r.kind).filter(Boolean).join('/')}）：仅预览，未写入`
        let patchPath = ''
        if (args?.write === true && conserved && source.length > 0 && result.text !== raw) {
          const outPath = polishedPath(source)
          const where = await workspaceOf(ctx, exec)
          if (where.cwd !== undefined) {
            const saved = await writeText(join(where.cwd, outPath), result.text)
            if (saved.ok) patchPath = outPath
          }
        }
        record('apply', { file: source || '(inline)', action: 'patch', applied: result.applied.length, skipped: result.skipped.length, conserved })
        return {
          action,
          format,
          patchApplied: result.applied.map(row => ({ id: row.id, offset: row.offset, original: row.original, replacement: row.replacement, kind: row.kind, why: row.why, ...(row.relocated ? { relocated: true } : {}) })),
          patchSkipped: result.skipped,
          applied: result.applied.length,
          formulas: extractFormulas(raw, format).length,
          value: result.text,
          polishedPath: patchPath || '(未写入)',
          error: guardNote === '' ? '' : guardNote,
          preview: result.text,
        }
      }
      if (action === 'plan') {
        return {
          action,
          format,
          units: units.map(unit => ({
            index: unit.index,
            kind: unit.kind,
            chars: unit.text.length,
            ...(unit.heading ? { heading: unit.heading } : {}),
            preview: unit.text.replace(/\s+/g, ' ').slice(0, 70),
          })),
        }
      }
      const base = withPreset(config, args?.preset)
      const loadedRules = await loadRules(where.cwd)
      const mergedGuard = mergeRules(base, loadedRules.rules)
      const eff = { ...base, guard: mergedGuard, forbidden: mergedGuard.forbiddenKeywords }
      const accepted = []
      const rejected = []
      const marks = []
      let formulasKept = 0
      for (const item of args?.units ?? []) {
        const unit = units.find(row => row.index === Number(item?.index))
        if (unit === undefined) { rejected.push({ index: item?.index, reason: '段号不存在' }); continue }
        if (unit.kind !== 'prose') { rejected.push({ index: unit.index, reason: `${unit.kind} 段不可改` }); continue }
        if (typeof item.text !== 'string' || item.text.trim().length === 0) { rejected.push({ index: unit.index, reason: '替换文本为空' }); continue }
        const spans = compareSpans(unit.text, item.text, format)
        if (!spans.ok) {
          rejected.push({ index: unit.index, reason: `命令/公式不守恒 缺:${spans.lost.join(' ') || '无'} 多:${spans.gained.join(' ') || '无'}` })
          continue
        }
        const outcome = guardUnit(unit.text, item.text, format, {
          minRetention: eff.guard.minRetention,
          maxChangeRatio: eff.maxChangeRatio,
          protectedPhrases: eff.guard.protectedPhrases,
          forbidden: eff.forbidden ?? [],
          formulaIsolation: eff.guard.formulaIsolation,
          heading: headingBefore(units, unit.index),
          checkRows: 4,
        })
        const factKinds = [...new Set((outcome.guard.violations ?? []).map(row => row.kind))]
        const blockKinds = [...new Set(hardReasons(outcome.reasons).map(row => row.kind))]
        const blockers = [...new Set([...blockKinds, ...factKinds])]
        if (outcome.verdict === 'fail' || outcome.flagged) {
          const prefix = factKinds.length > 0 ? '事实守卫' : outcome.flagged && factKinds.length === 0 ? '保留率低于阈值' : '守卫失败'
          rejected.push({ index: unit.index, reason: `${prefix}：${blockers.join(', ') || outcome.verdict}` })
          continue
        }
        accepted.push({ index: unit.index, text: item.text })
        formulasKept += extractFormulas(unit.text, format).length
        marks.push({ index: unit.index, ...diffSummary(unit.text, item.text, { format }) })
      }
      const applied = applyUnits(raw, format, accepted)
      const outPath = source.length > 0 ? polishedPath(source) : ''
      const reportPath = outPath.length > 0 ? polishedPath(source, 'polish-report') : ''
      const report = renderReport(applied.log, applied.rejected, {
        source: source || '(inline)',
        output: outPath || '(not written)',
        format,
        stats: {
          units: units.length,
          prose: units.filter(row => row.kind === 'prose').length,
        },
      })
      let written = false
      let snapshotId = ''
      if (args?.write === true && applied.log.length > 0 && source.length > 0) {
        const first = await writeText(join(where.cwd, outPath), applied.text)
        const second = await writeText(join(where.cwd, reportPath), report)
        if (!first.ok || !second.ok) {
          return { action, format, applied: applied.log.length, rejected, error: `写入失败：${first.error ?? second.error}` }
        }
        written = true
        const snap = await snapshotFile(where.cwd, outPath, applied.text, {
          source: 'apply',
          report: { applied: applied.log.length, rejected: rejected.length, formulas: formulasKept, verdict: rejected.length > 0 ? 'warn' : 'pass' },
        })
        if (snap.ok) snapshotId = snap.row.id
        await setUnitStates(where.cwd, source, [
          ...accepted.map(row => ({ index: Number(row.index), status: 'adopted', ...(snapshotId ? { snapshotId } : {}) })),
          ...rejected.map(row => ({
            index: Number(row.index),
            status: String(row.reason ?? '').includes('保留率') ? 'rewrite' : 'rejected',
            ...(row.reason ? { note: String(row.reason).slice(0, 120) } : {}),
          })),
        ])
      }
      record('apply', {
        file: source || '(inline)',
        format,
        applied: applied.log.length,
        rejected: rejected.length,
        formulas: formulasKept,
        written,
        ...(snapshotId ? { snapshot: snapshotId } : {}),
      })
      return {
        action,
        format,
        applied: applied.log.length,
        rejected,
        formulas: formulasKept,
        marks: marks.slice(0, 30),
        polishedPath: written ? outPath : '(未写入)',
        reportPath: written ? reportPath : '(未写入)',
        ...(snapshotId ? { snapshot: snapshotId } : {}),
        preview: applied.log.slice(0, 6).map(row => `段 ${row.index}\n- ${row.before.replace(/\s+/g, ' ').slice(0, 120)}\n+ ${row.after.replace(/\s+/g, ' ').slice(0, 120)}`).join('\n'),
      }
    },
  }
}

/** Nearest heading above a unit, used for assumption and routing context. */
function headingBefore(units, index) {
  let heading = ''
  for (const unit of units) {
    if (unit.index >= index) break
    if (unit.kind === 'heading') heading = unit.heading ?? unit.text.replace(/^[#=\s\\]+/, '').replace(/[{}]/g, '').trim()
  }
  return heading
}

/** The whole-document pipeline tool. */
function pipelineTool(config, ctx, llm) {
  return {
    name: 'polish_pipeline',
    description: 'Run the whole job on one file: split into editable units, learn or load the project glossary, rewrite each prose unit through the cloud lane with the glossary and venue preset injected, refuse any unit whose commands, formulas, or facts drifted, run a cross-document terminology normalisation pass, then write a .polished copy, a .polish-report review document, and a .polish-panel HTML page for block-by-block adopt/keep decisions. The original file is never modified. Costs cloud tokens: budget is bounded by cloud.maxCalls and maxUnits, and remaining units are reported so a long paper can continue. .docx/.docm is read-only and rejected here; use a text export or the workspace docx-bridge for Word rewrite.',
    parameters: {
      file: { type: 'string', description: 'Manuscript path relative to the session working directory.' },
      text: { type: 'string', description: 'Inline source when there is no file.' },
      format: { type: 'string', description: 'Override format detection: tex/typ/md/txt.' },
      mode: { type: 'string', enum: Object.keys(MODES), description: 'Rewrite mode per unit; default academic.' },
      target: { type: 'string', enum: ['auto', 'zh', 'en'], description: 'Output language per unit.' },
      preset: { type: 'string', enum: PRESET_IDS, description: `Venue contract; default "${config.preset}".` },
      maxUnits: { type: 'integer', description: `Prose units to process in this call; default ${config.pipelineMaxUnits}.` },
      branch: { type: 'string', description: 'Glossary branch scope for this run; omit for the base table.' },
      normalize: { type: 'boolean', description: 'Run the terminology normalisation pass; default true.' },
      glossary: { type: 'boolean', description: 'Learn candidate terms when the project table is empty; default true.' },
      blockOnConflicts: { type: 'boolean', description: 'Stop before spending tokens when the glossary has one-to-many translation conflicts; default true.' },
      write: { type: 'boolean', description: 'Write the polished file, report, and HTML panel; default false (dry run).' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          status: { type: 'string' },
          format: { type: 'string' },
          source: { type: 'string' },
          stats: { type: 'object', additionalProperties: true },
          kinds: { type: 'object', additionalProperties: true },
          routing: { type: 'array', items: { type: 'object', additionalProperties: true } },
          conflicts: { type: 'array', items: { type: 'object', additionalProperties: true } },
          snapshot: { type: 'string' },
          lint: { type: 'object', additionalProperties: true },
          preflight: { type: 'object', additionalProperties: true },
          verify: { type: 'object', additionalProperties: true },
          normalized: { type: 'array', items: { type: 'object', additionalProperties: true } },
          guard: { type: 'object', additionalProperties: true },
          records: { type: 'array', items: { type: 'object', additionalProperties: true } },
          withheld: { type: 'integer' },
          remaining: { type: 'integer' },
          glossary: { type: 'integer' },
          artifacts: { type: 'array', items: { type: 'string' } },
          spend: { type: 'object', additionalProperties: true },
          error: { type: 'string' },
          hint: { type: 'string' },
        },
      },
      render: (_args, value) => {
        if (value.status === 'error' || value.status === 'noop') {
          return text([`PIPELINE ${value.status.toUpperCase()}: ${value.error ?? ''}`, value.hint ? `→ ${value.hint}` : ''])
        }
        if (value.status === 'blocked-conflict') {
          return text([
            'PIPELINE BLOCKED — 术语表存在冲突，未消耗任何 token',
            ...value.conflicts.map(row => `‼ ${row.kind}: ${row.detail}（${row.forms.join(' / ')}）→ ${row.fix}`),
            `→ ${value.hint}`,
          ])
        }
        const s = value.stats ?? {}
        return text([
          `PIPELINE — ${value.source} (${value.format}) · 段 ${s.units} prose ${s.prose} 处理 ${s.processed} 改写 ${s.rewritten} 保留 ${s.kept}${s.flagged ? ` ⚑待重写 ${s.flagged}` : ''}${s.skipped ? ` 跳过 ${s.skipped}${s.overBudget ? `（预算用尽 ${s.overBudget}）` : ''}` : ''}`,
          value.kinds ? `路由分发：${Object.entries(value.kinds).map(([kind, n]) => `${UNIT_LABELS[kind] ?? kind}×${n}`).join(' ')}` : '',
          (value.routing ?? []).some(row => row.routes.length > 0)
            ? `路由表：${value.routing.filter(row => row.routes.length > 0).map(row => `${row.label}→${row.routes.join('+')}`).join(' · ')}` : '',
          `平均分 ${s.scoreBefore}→${s.scoreAfter} · 全文守卫 ${value.guard?.verdict} · 术语表 ${value.glossary} 条 · 统一替换 ${value.normalized.length} 处`,
          ...value.records.map(row => `${row.status === 'rewritten' ? '✓' : row.status.startsWith('flagged') ? '⚑' : '·'} 段 ${row.unit} [${row.status}]${row.kind ? ` ${UNIT_LABELS[row.kind] ?? row.kind}` : ''}${row.routeSource && row.routeSource !== 'auto' ? ` via ${row.routeSource}` : ''} ${row.beforeScore}→${row.afterScore ?? row.beforeScore}${row.detail ? ` ${row.detail}` : ''}`),
          value.withheld > 0 ? `… ${value.withheld} 段记录未列出` : '',
          value.remaining > 0 ? `还有 ${value.remaining} 段未处理：再次调用 polish_pipeline 继续。` : '',
          ...(value.artifacts ?? []).map(row => `产物：${row}`),
          value.snapshot ? `快照：${value.snapshot} · 段落状态已写入看板（polish_versions action=states）` : '',
          value.lint ? `交付门（polish_lint 成稿）：${value.lint.verdict.toUpperCase()} · FAIL ${value.lint.fail} / WARN ${value.lint.warn} · LaTeX未转义 ${value.lint.latexUnescaped} · 全角混拉丁 ${value.lint.fullwidthInLatin} · 无数据强断 ${value.lint.hedgeNoData}${value.lint.todos?.length ? `｜待修：${value.lint.todos.slice(0, 3).join('；')}` : ''}` : '',
          value.preflight ? `投稿前体检：${value.preflight.verdict.toUpperCase()} · 准备度 ${value.preflight.score}/100 · 阻断 ${value.preflight.blockers.join('、') || '无'} · 建议 ${value.preflight.advisories.join('、') || '无'}${value.preflight.todo.length ? `｜优先修：${value.preflight.todo.slice(0, 2).join('；')}` : ''}` : '',
          value.verify ? `二次验证（polish_verify）：${String(value.verify.verdict ?? '').toUpperCase()} · 综合质量分 ${value.verify.scoreBefore} → ${value.verify.scoreAfter}（${Number(value.verify.scoreDelta) >= 0 ? '+' : ''}${value.verify.scoreDelta}）· 新引入问题 ${value.verify.introduced?.total ?? 0} 条（high ${value.verify.introduced?.high ?? 0}）${value.verify.reportRel ? ` · 报告 ${value.verify.reportRel}` : ''}` : '',
          `spend: ${value.spend?.calls ?? 0} calls (${value.spend?.inputTokens ?? 0} in / ${value.spend?.outputTokens ?? 0} out)`,
        ])
      },
    },
    async execute(args, exec) {
      const where = await workspaceOf(ctx, exec)
      if (where.error !== undefined) return { status: 'error', error: where.error }
      const base = withPreset(config, args?.preset)
      const loadedRules = await loadRules(where.cwd)
      const mergedGuard = mergeRules(base, loadedRules.rules)
      const eff = {
        ...base,
        guard: mergedGuard,
        forbidden: mergedGuard.forbiddenKeywords,
        pipelineMaxUnits: args?.maxUnits ?? config.pipelineMaxUnits,
      }
      if (isDocxName(args?.file)) {
        return { status: 'error', error: '插件对 .docx 只做只读体检，不改写二进制 Word 文件', hint: '用 polish_lint / polish_report / polish_preflight 直接体检 .docx；改写请先用 docx-bridge 或另存为文本' }
      }
      const rc = await projectConfig(ctx, exec)
      const rcEff = rc.merged?.effective ?? {}
      // Project-declared output language and terminology apply unless this call says otherwise.
      const callInput = {
        ...(args ?? {}),
        ...(Array.isArray(rcEff.glossary) && rcEff.glossary.length > 0 ? { projectGlossary: rcEff.glossary } : {}),
        ...(args?.target === undefined && (rcEff.language === 'zh' || rcEff.language === 'en') ? { target: rcEff.language } : {}),
      }
      const out = await runPipeline(llm, { cwd: where.cwd }, callInput, eff, exec?.signal)
      const rel = String(args?.file ?? '').trim()
      if (out.status === 'ok' && args?.write === true && rel.length > 0) {
        const polished = insideWorkspace(where.cwd, polishedPath(rel))
        if (polished.error === undefined) {
          try {
            const body = await readText(polished.path, exec?.signal)
            const snap = await snapshotFile(where.cwd, polished.rel, body, {
              source: 'pipeline',
              report: {
                rewritten: out.stats?.rewritten, flagged: out.stats?.flagged, processed: out.stats?.processed,
                verdict: out.guard?.verdict, kinds: out.kinds,
              },
            })
            if (snap.ok) out.snapshot = snap.row.id
            // Delivery gate: lint the polished copy that was just written, so the run reports
            // whether the result is submission-clean, not just how many paragraphs were rewritten.
            const lr = lintText(body, { format: out.format ?? 'tex', limit: 10, ...lintOptionsFrom(rcEff, {}) })
            out.lint = {
              verdict: lr.verdict,
              lang: lr.lang,
              fail: lr.stats.findings.fail,
              warn: lr.stats.findings.warn,
              info: lr.stats.findings.info,
              latexUnescaped: lr.stats.latexUnescaped,
              fullwidthInLatin: lr.stats.fullwidthInLatin,
              citationGlue: lr.stats.citationGlue,
              hedgeNoData: lr.stats.hedgeNoData,
              gptScore: lr.stats.gptScore,
              todos: lr.todos.slice(0, 8),
            }
            const pf = runPreflight(body, {
              format: out.format ?? 'tex',
              template: args?.template ?? config.preset,
              precomputed: { lint: lr },
              templateOpts: templateOptionsFrom(rcEff),
              rubricOpts: rubricOptionsFrom(rcEff),
            })
            out.preflight = {
              verdict: pf.verdict,
              score: pf.score,
              blockers: pf.blockers,
              advisories: pf.advisories,
              todo: pf.todo.slice(0, 8),
            }
            // Second-opinion verification: compare the original with the polished
            // copy the same way polish_verify would, using the same .polishrc policy.
            const origin = insideWorkspace(where.cwd, rel)
            if (origin.error === undefined) {
              const originalBody = await readText(origin.path, exec?.signal)
              const vr = verifyRevision(originalBody, body, {
                format: out.format ?? 'tex',
                ...verifyPolicyFrom(rcEff),
                rules: {
                  minRetention: pickLimit(rcEff, 'minRetention', mergedGuard.minRetention ?? 0.55),
                  maxChangeRatio: pickLimit(rcEff, 'maxChangeRatio', base.maxChangeRatio ?? 0.65),
                  formulaIsolation: mergedGuard.formulaIsolation !== false,
                  protectedPhrases: mergedGuard.protectedPhrases ?? [],
                  forbidden: mergedGuard.forbiddenKeywords ?? [],
                },
                ...verifyInputsFrom(rcEff, base),
              })
              const verifyHtml = renderVerifyHtml({ ...vr, issues: vr.allIssues ?? vr.issues }, {
                before: originalBody, after: body, format: out.format ?? 'tex', source: rel,
              })
              const digest = createHash('sha1').update(verifyHtml).digest('hex').slice(0, 10)
              const reportRel = `.dsh-paper-polish/verify/verify-${digest}.html`
              const written = await writeText(join(where.cwd, reportRel), verifyHtml)
              out.verify = {
                verdict: vr.verdict,
                summary: vr.summary,
                scoreBefore: vr.scoreBefore,
                scoreAfter: vr.scoreAfter,
                scoreDelta: vr.scoreDelta,
                checks: vr.checks,
                introduced: vr.introduced,
                improvedModules: vr.improvedModules,
                regressedModules: vr.regressedModules,
                blockers: vr.blockers,
                warnings: vr.warnings,
                reportRel: written.ok ? reportRel : '',
              }
              if (written.ok) out.artifacts = [...(out.artifacts ?? []), reportRel]
            }
          } catch {
            // no polished copy on disk yet, so nothing to snapshot or lint
          }
        }
        if (Array.isArray(out.records) && out.records.length > 0) {
          await setUnitStates(where.cwd, rel, out.records.map(row => ({
            index: Number(row.unit),
            status: row.status === 'rewritten' ? 'adopted'
              : String(row.status).startsWith('flagged') ? 'rewrite'
              : String(row.status).startsWith('rejected') ? 'rejected' : 'pending',
            ...(row.detail ? { note: String(row.detail).slice(0, 120) } : {}),
            ...(out.snapshot ? { snapshotId: out.snapshot } : {}),
          })))
        }
      }
      record('pipeline', {
        status: out.status,
        file: out.source,
        format: out.format,
        rewritten: out.stats?.rewritten,
        processed: out.stats?.processed,
        flagged: out.stats?.flagged,
        kinds: out.kinds ? Object.entries(out.kinds).map(([kind, n]) => `${kind}×${n}`).join(' ') : undefined,
        guard: out.guard?.verdict,
        artifacts: (out.artifacts ?? []).length,
      })
      return out
    },
  }
}

/** The maths statics tool. */
function mathTool(config, ctx) {
  return {
    name: 'polish_math',
    description: 'Statically inspect the mathematics of a manuscript or file: symbols used without a definition, one symbol carrying two meanings, upper/lower case collisions, unit misuse and mixed unit families (mm vs m, K vs °C), subscript and index-range drift, unbalanced braces or unclosed maths environments, and broken or duplicated label references. prose=true adds the math-prose conventions check — Eq. (n)/Equation (n)/(n) style uniformity, variable-definition sentences, and Chinese-style connectives next to formulas — sharing the same line index. Read-only and warning-only — it never rewrites a formula, and formula blocks are never sent to a model, so a notation problem is reported with its line number for a human to decide. Run it before submission, after a rewrite, and whenever a reviewer says the notation is inconsistent.',
    parameters: {
      text: { type: 'string', description: 'Manuscript excerpt to inspect (use file instead for a whole document).' },
      file: { type: 'string', description: 'Path relative to the session working directory.' },
      format: { type: 'string', enum: ['tex', 'typ', 'md', 'txt'], description: 'Override format detection.' },
      limit: { type: 'integer', description: `Maximum findings returned; default ${config.issueLimit}.` },
      checkRefs: { type: 'boolean', description: 'Also validate \\label / \\eqref and Typst <label> / @refs; default true.' },
      prose: { type: 'boolean', description: 'Also run the math-prose conventions check (eq-ref style, variable definitions, Chinese connectives near formulas); default false.' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          verdict: { type: 'string', enum: ['clean', 'warn', 'risk'] },
          source: { type: 'string' },
          format: { type: 'string' },
          stats: { type: 'object', additionalProperties: true },
          findings: { type: 'array', items: { type: 'object', additionalProperties: true } },
          symbols: { type: 'array', items: { type: 'object', additionalProperties: true } },
          formulas: { type: 'array', items: { type: 'object', additionalProperties: true } },
          proseReport: { type: 'object', additionalProperties: true },
          kinds: { type: 'array', items: { type: 'string' } },
          omitted: { type: 'integer' },
          note: { type: 'string' },
          error: { type: 'string' },
        },
      },
      render: (_args, value) => {
        if (value.error !== undefined) return text([`MATH: ${value.error}`])
        const s = value.stats ?? {}
        return text([
          `${value.verdict.toUpperCase()} — ${value.note}`,
          `${value.source} (${value.format}) · 公式 ${s.formulas ?? 0}（块 ${s.blockFormulas ?? 0} / 行内 ${s.inlineFormulas ?? 0}）· 符号 ${s.symbols ?? 0}（已定义 ${s.defined ?? 0}）· 单位 ${s.units ?? 0} · 未定义 ${s.undefinedSymbols ?? 0} · 重名 ${s.conflicts ?? 0} · 引用问题 ${s.refIssues ?? 0}`,
          ...(value.findings ?? []).map(row => `${row.severity === 'high' ? '‼' : row.severity === 'medium' ? '⚠' : '·'} ${row.where} [${row.kind}] ${row.detail}${row.fix ? ` → ${row.fix}` : ''}${row.excerpt ? ` | ${row.excerpt}` : ''}`),
          value.omitted > 0 ? `… ${value.omitted} 条未列出（提高 limit 查看）。` : '',
          (value.symbols ?? []).length > 0 ? `符号表 top: ${value.symbols.slice(0, 12).map(row => `${row.display}×${row.count}${row.defined ? '' : '?'}`).join(' ')}` : '',
          value.proseReport ? `数学叙述规范 · ${value.proseReport.verdict?.toUpperCase()} · 引用写法 ${(value.proseReport.stats?.eqStyles ?? []).join('/') || '无'} · 未定义变量 ${value.proseReport.stats?.undefVars ?? 0} · 中文式连接 ${value.proseReport.stats?.zhConnectives ?? 0}` : '',
          ...(value.proseReport?.findings ?? []).map(row => `  ${row.severity === 'medium' ? '⚠' : '·'} 行${row.line} [${row.kind}] ${row.detail}${row.fix ? ` → ${row.fix}` : ''}`),
        ])
      },
    },
    async execute(args, exec) {
      const loaded = await loadSource(ctx, args, exec, 'MATH')
      if (loaded.error !== undefined) return { verdict: 'clean', error: loaded.error, stats: {}, findings: [], symbols: [], omitted: 0, note: '', source: loaded.source ?? '', format: loaded.format ?? 'tex' }
      const format = loaded.format
      const out = inspectMath(loaded.raw, { format, limit: args?.limit, checkRefs: args?.checkRefs !== false })
      const proseReport = args?.prose === true
        ? inspectMathProse(loaded.raw, { format, limit: args?.limit })
        : undefined
      record('math', { source: loaded.source, verdict: out.verdict, findings: out.findings.length, formulas: out.stats.formulas })
      return {
        ...out,
        source: loaded.source || '(inline)',
        format,
        kinds: MATH_FINDING_KINDS,
        formulas: extractFormulas(loaded.raw, format).map(span => ({ kind: span.kind, line: span.line, raw: span.raw.slice(0, 120) })),
        ...(proseReport ? { proseReport } : {}),
      }
    },
  }
}

/** The change-view tool. */
function diffTool(config, ctx) {
  return {
    name: 'polish_diff',
    description: 'Show exactly what a polishing pass changed: word-level add/delete highlights for prose, and formulas pulled out into their own register so maths can never be silently edited. Give before/after text, a source file plus its .polished sibling (written by polish_apply / polish_pipeline / docx-bridge), or an inline `before` plus an explicit `polished` path. .docx/.docm files are read through the same text extractor as the lint tools, so a Word original can be compared with its .polished.docx sibling without touching either binary. Returns a unified text view, an inline HTML highlight, and a two-column HTML view ready for a review page. Read-only.',
    parameters: {
      before: { type: 'string', description: 'Original text (or use file).' },
      after: { type: 'string', description: 'Polished text (or use polished file).' },
      file: { type: 'string', description: 'Original file path relative to the working directory.' },
      polished: { type: 'string', description: 'Polished file path; defaults to the .polished sibling of file.' },
      format: { type: 'string', enum: ['tex', 'typ', 'md', 'txt'], description: 'Override format detection.' },
      view: { type: 'string', enum: ['all', 'unified', 'inline', 'side-by-side', 'summary'], description: 'Which renderings to return; default all.' },
      htmlFile: { type: 'string', description: 'Also write a standalone HTML comparison page to this workspace path.' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          status: { type: 'string' },
          changed: { type: 'boolean' },
          stats: { type: 'object', additionalProperties: true },
          ops: { type: 'array', items: { type: 'object', additionalProperties: true } },
          summary: { type: 'string' },
          unified: { type: 'string' },
          inlineHtml: { type: 'string' },
          sideHtml: { type: 'string' },
          htmlPath: { type: 'string' },
          source: { type: 'string' },
          format: { type: 'string' },
          error: { type: 'string' },
        },
      },
      render: (_args, value) => {
        if (value.error !== undefined) return text([`DIFF: ${value.error}`])
        const s = value.stats ?? {}
        return text([
          `${value.changed ? 'CHANGED' : 'IDENTICAL'} — ${value.summary}`,
          `公式 ${s.formulaUnchanged ?? 0} 处未改动${s.formulaChanged ? ` · ‼ ${s.formulaChanged} 处有差异，需人工核对` : '（公式不参与文字 diff）'}`,
          value.unified ? '--- unified ---' : '',
          ...(value.unified ? value.unified.split('\n').slice(0, 60) : []),
          value.htmlPath ? `对照页：${value.htmlPath}` : '',
        ])
      },
    },
    async execute(args, exec) {
      const view = ['all', 'unified', 'inline', 'side-by-side', 'summary'].includes(args?.view) ? args.view : 'all'
      let before = args?.before
      let after = args?.after
      let format = args?.format !== undefined ? detectFormat(args.format) : undefined
      let primaryFormat = undefined
      let revisedFormat = undefined
      const fileLabel = String(args?.file ?? '')
      const polishedLabel = args?.polished !== undefined ? String(args.polished) : ''
      let fileLocated = null
      let polishedLocated = null
      if (fileLabel !== '' || polishedLabel !== '') {
        const where = await workspaceOf(ctx, exec)
        if (where.error !== undefined) return { status: 'error', error: where.error, stats: {}, ops: [], changed: false }
        if (fileLabel !== '') {
          fileLocated = insideWorkspace(where.cwd, fileLabel)
          if (fileLocated.error !== undefined) return { status: 'error', error: fileLocated.error, stats: {}, ops: [], changed: false }
        }
        if (polishedLabel !== '') {
          polishedLocated = insideWorkspace(where.cwd, polishedLabel)
          if (polishedLocated.error !== undefined) return { status: 'error', error: polishedLocated.error, stats: {}, ops: [], changed: false }
        }
        if (before === undefined) {
          if (fileLocated === null) {
            return { status: 'error', error: '需要 before 或 file 才能与 polished 对照', stats: {}, ops: [], changed: false }
          }
          const primary = await readComparisonText(ctx, exec, fileLocated.rel, format, 'DIFF-BEFORE')
          if (primary.error !== undefined) return { status: 'error', error: primary.error, stats: {}, ops: [], changed: false }
          before = primary.text
          primaryFormat = primary.format
        }
        if (after === undefined) {
          let target = polishedLocated
          if (target === null && fileLocated !== null) {
            target = insideWorkspace(where.cwd, polishedPath(fileLocated.rel))
          }
          if (target === null || target.error !== undefined) {
            return { status: 'error', error: target?.error ?? '需要 after 或存在的 .polished 文件', stats: {}, ops: [], changed: false }
          }
          const revised = await readComparisonText(ctx, exec, target.rel, format, 'DIFF-AFTER')
          if (revised.error !== undefined) {
            const reason = polishedLocated === null ? `未找到或无法读取润色副本 ${target.rel}：${revised.error}` : revised.error
            return { status: 'error', error: reason, stats: {}, ops: [], changed: false }
          }
          after = revised.text
          revisedFormat = revised.format
        }
        format ??= primaryFormat ?? revisedFormat ?? detectFormat(fileLabel !== '' ? fileLabel : polishedLabel)
      }
      format ??= 'tex'
      const options = { format }
      const result = wordDiff(String(before ?? ''), String(after ?? ''), options)
      const out = {
        status: 'ok',
        changed: result.changed,
        stats: result.stats,
        ops: result.ops.slice(0, 200),
        summary: diffSummary(String(before ?? ''), String(after ?? ''), options).text,
        format,
        source: fileLabel || '(inline)',
      }
      if (view === 'all' || view === 'unified') out.unified = renderUnified(String(before ?? ''), String(after ?? ''), options)
      if (view === 'all' || view === 'inline') out.inlineHtml = renderInlineHtml(String(before ?? ''), String(after ?? ''), options)
      if (view === 'all' || view === 'side-by-side') out.sideHtml = renderSideBySideHtml(String(before ?? ''), String(after ?? ''), options)
      if (args?.htmlFile) {
        const where = await workspaceOf(ctx, exec)
        if (where.cwd !== undefined) {
          const located = insideWorkspace(where.cwd, String(args.htmlFile))
          if (located.error !== undefined) {
            out.error = located.error
          } else if (isDocxName(located.rel)) {
            out.status = 'error'
            out.error = docxWriteError('polish_diff', located.rel)
          } else {
            const html = `<!doctype html><meta charset="utf-8"><title>润色改动对照</title><style>body{font:15px/1.7 system-ui,"Microsoft YaHei",sans-serif;margin:24px;color:#1a1d24}del{background:#ffe3e3;text-decoration:line-through}ins{background:#e3f6e9;text-decoration:none}.formula{display:inline-block;background:#eef2ff;border:1px solid #c7d2fe;border-radius:6px;padding:0 6px;font-family:ui-monospace,Consolas,monospace}.diff-cols{display:grid;grid-template-columns:1fr 1fr;gap:16px}.col{border:1px solid #dfe3ea;border-radius:10px;padding:12px}.body{white-space:pre-wrap}.formula-register{margin-top:20px;border-top:2px solid #dfe3ea;padding-top:12px}.formula-register ul{list-style:none;padding:0}.formula-register li{display:flex;gap:8px;align-items:baseline;padding:4px 0;flex-wrap:wrap}.formula-register code{font-family:ui-monospace,Consolas,monospace;background:#f4f6fb;padding:2px 6px;border-radius:6px}.tag{font-size:12px;color:#5b6473}.changed code{background:#ffe3e3}.ln{margin-left:auto;font-size:12px;color:#5b6473}</style><h1>${escapeAttribute(out.source)} 改动对照</h1><p class="sub">${out.summary}</p>${out.sideHtml ?? renderSideBySideHtml(String(before ?? ''), String(after ?? ''), options)}`
            const saved = await writeText(located.path, html)
            if (saved.ok) out.htmlPath = located.path
            else out.error = `写入失败：${saved.error}`
          }
        } else {
          out.error = where.error
        }
      }
      record('diff', { source: out.source, changed: out.changed, added: out.stats.tokensAdded, removed: out.stats.tokensRemoved, formulaChanged: out.stats.formulaChanged })
      return out
    },
  }
}

/**
 * Read a located file, with .docx/.docm going through the read-only extractor.
 * Both the tool layer and the dashboard measurement path use this one reader, so
 * a Word file can never be decoded as UTF-8 in one of the two paths.
 * @param {{path: string, rel: string}} located - workspace-checked path.
 * @param {string} file - label used in error messages.
 * @param {string} [format] - explicit format from the caller.
 * @param {AbortSignal} [signal] - cancellation.
 * @returns {Promise<{ raw: string, format: string, source: string }|{ error: string }>} text or refusal.
 */
async function readLocatedSource(located, file, format, signal) {
  // Word files are read-only inputs: extract the body text (headings mapped to
  // Markdown) so every analysis tool works on .docx without a manual export.
  if (isDocxName(located.rel)) {
    const buffer = signal === undefined ? await readFile(located.path) : await readFile(located.path, { signal })
    const doc = extractDocxText(buffer)
    if (!doc.ok) return { error: `读取 ${file} 失败：${doc.error}` }
    if (doc.text.trim().length === 0) return { error: `读取 ${file} 失败：文档里没有可抽取的正文文本` }
    return { raw: doc.text, format: format ?? 'md', source: located.rel }
  }
  return { raw: await readText(located.path, signal), format: format ?? detectFormat(located.rel), source: located.rel }
}

/** Read a manuscript from file or inline text for the file-scoped tools. */
async function loadSource(ctx, args, exec, label) {
  const source = String(args?.file ?? '')
  if (source.length === 0) {
    const raw = String(args?.text ?? '')
    if (raw.trim().length === 0) return { error: '需要 text 或 file' }
    return { raw, format: args?.format ?? 'txt', source: '(inline)' }
  }
  const where = await workspaceOf(ctx, exec)
  if (where.error !== undefined) return { error: where.error }
  const located = insideWorkspace(where.cwd, source)
  if (located.error !== undefined) return { error: located.error }
  const loaded = await readLocatedSource(located, source, args?.format, exec?.signal).catch(error => ({ error: `读取 ${source} 失败：${String(error?.message ?? error)}` }))
  if (loaded.error !== undefined) return loaded
  setSource(located.rel)
  return loaded
}

/** Escape one line for embedding in HTML text. */
function escapeAttribute(value) {
  return String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

/** The snapshot and per-paragraph review-state tool. */
function versionsTool(config, ctx) {
  return {
    name: 'polish_versions',
    description: 'Version and review ledger for a manuscript. Every round that writes a polished copy also stores a snapshot (timestamp + change report + content), and every paragraph carries a review state — 待审核 pending / 已采纳 adopted / 已驳回 rejected / 待重写 rewrite — so a long paper can be finished across sessions instead of re-read from scratch. Actions: list (browse snapshots), save (snapshot now), restore (roll a file back to one snapshot; default writes a restored copy, overwrite=true replaces the original after snapshotting the current content), states (read the board, filterable), set (batch-update paragraph states). Stored under .dsh-paper-polish/versions.json plus snapshot blobs; the manuscript itself is only touched by an explicit overwrite restore.',
    parameters: {
      action: { type: 'string', required: true, enum: ['list', 'save', 'restore', 'states', 'set'], description: 'What to do.' },
      file: { type: 'string', description: 'Manuscript path relative to the working directory.' },
      snapshotId: { type: 'string', description: 'Snapshot id for restore.' },
      overwrite: { type: 'boolean', description: 'For restore: replace the original file (a pre-restore snapshot is taken first); default false.' },
      status: { type: 'string', enum: UNIT_STATES, description: 'For states: only this review state.' },
      units: {
        type: 'array',
        description: 'For set: paragraph decisions.',
        items: {
          type: 'object', additionalProperties: false,
          properties: {
            index: { type: 'integer', required: true, description: 'Paragraph number from polish_apply plan.' },
            status: { type: 'string', required: true, enum: UNIT_STATES, description: 'Decision to record.' },
            note: { type: 'string', description: 'Why (guard reason, reviewer comment).' },
          },
        },
      },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          action: { type: 'string' },
          file: { type: 'string' },
          snapshotId: { type: 'string' },
          path: { type: 'string' },
          exists: { type: 'boolean' },
          snapshots: { type: 'array', items: { type: 'object', additionalProperties: true } },
          snapshot: { type: 'object', additionalProperties: true },
          restoredPath: { type: 'string' },
          warning: { type: 'string' },
          rows: { type: 'array', items: { type: 'object', additionalProperties: true } },
          counts: { type: 'object', additionalProperties: true },
          applied: { type: 'array', items: { type: 'object', additionalProperties: true } },
          invalid: { type: 'array', items: { type: 'object', additionalProperties: true } },
          files: { type: 'array', items: { type: 'string' } },
          error: { type: 'string' },
        },
      },
      render: (_args, value) => {
        if (value.error !== undefined) return text([`VERSIONS ${String(value.action).toUpperCase()}: ${value.error}`])
        if (value.action === 'list') {
          return text([
            `${value.exists ? '' : '（尚无快照）'}${value.path}`,
            ...value.snapshots.slice(0, 30).map(row => `· ${row.id}  ${new Date(row.at).toLocaleString()}  ${row.rel}  ${(row.bytes / 1024).toFixed(1)}KB  [${row.source}]${row.report?.verdict ? ` guard=${row.report.verdict}` : ''}${row.report?.rewritten !== undefined ? ` 改写 ${row.report.rewritten}` : ''}`),
            value.snapshots.length > 30 ? `… ${value.snapshots.length - 30} 条未列出` : '',
          ])
        }
        if (value.action === 'save') {
          return text([`已存快照 ${value.snapshot?.id ?? ''}（${((value.snapshot?.bytes ?? 0) / 1024).toFixed(1)}KB）`, value.snapshot?.report?.verdict ? `守卫 ${value.snapshot.report.verdict}` : '', value.error ?? ''])
        }
        if (value.action === 'restore') {
          return text([
            `已恢复 ${value.file ?? ''} → 快照 ${value.snapshotId}`,
            value.warning ? `→ ${value.warning}` : '原件已覆盖（覆盖前的当前内容已自动存为新快照）。',
            `路径：${value.restoredPath}`,
          ])
        }
        if (value.action === 'set') {
          return text([
            `段落状态已更新：${value.applied.map(row => `${row.index}→${STATE_LABELS[row.status] ?? row.status}`).join(' ') || '无变更'}`,
            ...(value.invalid ?? []).map(row => `✗ 段 ${row.index}: ${row.reason}`),
            `看板：待审核 ${value.counts.pending} / 已采纳 ${value.counts.adopted} / 已驳回 ${value.counts.rejected} / 待重写 ${value.counts.rewrite}`,
          ])
        }
        return text([
          `${value.file ?? '(全部)'} 审核看板 · 共 ${value.rows.length} 段`,
          `待审核 ${value.counts.pending} · 已采纳 ${value.counts.adopted} · 已驳回 ${value.counts.rejected} · 待重写 ${value.counts.rewrite}`,
          ...value.rows.slice(0, 50).map(row => `[${row.index}] ${STATE_LABELS[row.status] ?? row.status}${row.note ? ` · ${row.note}` : ''} · ${new Date(row.at).toLocaleTimeString()}`),
        ])
      },
    },
    async execute(args, exec) {
      const action = String(args?.action ?? 'list')
      const where = await workspaceOf(ctx, exec)
      if (where.error !== undefined) return { action, error: where.error }
      const rel = String(args?.file ?? '').trim()
      if (action === 'save' || action === 'restore' || action === 'states' || action === 'set') {
        if (rel.length === 0) return { action, error: '这些操作需要 file' }
        const located = insideWorkspace(where.cwd, rel)
        if (located.error !== undefined) return { action, error: located.error }
      }
      if (isDocxName(rel) && (action === 'save' || action === 'restore')) {
        return { action, error: 'polish_versions 对 .docx/.docm 不保存文本快照也不恢复：快照里是从 Word 抽取的正文，写回会破坏二进制文件；请用工作区的 docx-bridge 管理 Word 版本' }
      }
      if (action === 'save') {
        const source = await loadSource(ctx, { file: rel }, exec, 'VERSIONS')
        if (source.error !== undefined) return { action, error: source.error }
        const out = await snapshotFile(where.cwd, rel, source.raw, { source: 'manual' })
        return out.ok
          ? { action, snapshot: { ...out.row, rel }, path: out.path, restoredPath: rel }
          : { action, error: out.error }
      }
      if (action === 'restore') {
        const id = String(args?.snapshotId ?? '')
        if (id.length === 0) return { action, error: 'restore 需要 snapshotId（先用 action=list 查看）' }
        const out = await restoreSnapshot(where.cwd, rel, id, { overwrite: args?.overwrite === true })
        return out.ok
          ? { action, file: rel, snapshotId: id, restoredPath: out.path, ...(out.warning ? { warning: out.warning } : {}), ...(out.snapshot ? { snapshot: out.snapshot } : {}) }
          : { action, error: out.error }
      }
      if (action === 'set') {
        const out = await setUnitStates(where.cwd, rel, args?.units ?? [])
        return {
          action, file: rel, path: VERSIONS_RELATIVE, applied: out.applied, invalid: out.invalid, counts: out.counts,
          ...(out.error ? { error: out.error } : {}),
        }
      }
      const loaded = await loadVersions(where.cwd)
      if (action === 'list') {
        const rows = listSnapshots(loaded.doc, rel.length > 0 ? rel : undefined)
        return { action, path: loaded.path, exists: loaded.exists, snapshots: rows, files: Object.keys(loaded.doc.files), rows: [], counts: {} }
      }
      if (rel.length === 0) return { action, error: 'states 需要 file' }
      const board = reviewSummary(loaded.doc, rel)
      const rows = args?.status ? board.rows.filter(row => row.status === args.status) : board.rows
      return {
        action, file: rel, path: loaded.path, exists: loaded.exists,
        rows: rows.map(row => ({ index: row.index, status: row.status, at: row.at, ...(row.note ? { note: row.note } : {}), ...(row.snapshotId ? { snapshotId: row.snapshotId } : {}) })),
        counts: board.counts, snapshots: [],
      }
    },
  }
}

/** Score a manuscript against a competition rubric. */
function rubricTool(config, ctx) {
  return {
    name: 'polish_rubric',
    description: 'Scan a math-modelling or research paper against a scoring-point template (cumcm 国赛 / mcm 美赛 / generic) and output the missing-item to-do list: 模型假设是否可核验、是否有灵敏度分析、稳健性检验、误差分析、优缺点两侧、参考文献条数、图表与公式密度、摘要是否含具体指标。Each block reports present/partial, the line it was found on, the evidence sentence, and what a grader would mark down. Read-only: it never adds content on the author’s behalf.',
    parameters: {
      text: { type: 'string', description: 'Paper text to audit (use file for a whole document).' },
      file: { type: 'string', description: 'Path relative to the session working directory.' },
      template: { type: 'string', enum: RUBRIC_IDS, description: 'Scoring profile; default cumcm.' },
      format: { type: 'string', enum: ['tex', 'typ', 'md', 'txt'], description: 'Override format detection.' },
      withMath: { type: 'boolean', description: 'Fold the maths statics into the to-do list; default true.' },
      minWordsAbstract: { type: 'integer', description: 'Override the abstract length floor (default per profile: cumcm 150 / mcm 180 / generic 120); .polishrc limits.minWordsAbstract also sets it.' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          score: { type: 'integer' },
          template: { type: 'string' },
          templateLabel: { type: 'string' },
          source: { type: 'string' },
          format: { type: 'string' },
          blocks: { type: 'array', items: { type: 'object', additionalProperties: true } },
          missing: { type: 'array', items: { type: 'object', additionalProperties: true } },
          todos: { type: 'array', items: { type: 'string' } },
          stats: { type: 'object', additionalProperties: true },
          note: { type: 'string' },
          error: { type: 'string' },
          ...RC_RECEIPT_PROPS,
        },
      },
      render: (_args, value) => {
        if (value.error !== undefined) return text([`RUBRIC: ${value.error}`])
        return text([
          `${value.score}/100 · ${value.templateLabel} · ${value.source}`,
          `章节 ${value.stats.headings} · 公式 ${value.stats.formulas} · 图表引用 ${value.stats.figures} · 文献 ${value.stats.references} · 字数 ${value.stats.words}`,
          ...value.blocks.map(row => `${row.present ? '✓' : row.partial ? '△' : '✗'} ${row.label}（${row.weight}分）${row.line ? ` 行${row.line}` : ''}${row.items ? ` ×${row.items}` : ''}${row.checks.length ? ` → ${row.checks.join('；')}` : ''}`),
          value.todos.length > 0 ? `待补 ${value.todos.length} 项：` : '评分点齐备。',
          ...value.todos.slice(0, 14).map(line => `  - ${line}`),
          value.note,
        ])
      },
    },
    async execute(args, exec) {
      const rc = await projectConfig(ctx, exec)
      const rcEff = rc.merged?.effective ?? {}
      const loaded = await loadSource(ctx, args, exec, 'RUBRIC')
      if (loaded.error !== undefined) return { error: loaded.error, score: 0, blocks: [], missing: [], todos: [], stats: {}, template: args?.template ?? 'cumcm', templateLabel: '', source: '', note: '', ...configReceipt(rc) }
      const math = args?.withMath === false ? undefined : inspectMath(loaded.raw, { format: loaded.format })
      const argFloor = Number(args?.minWordsAbstract)
      const out = auditRubric(loaded.raw, {
        template: args?.template,
        format: loaded.format,
        ...(math ? { mathReport: math } : {}),
        ...rubricOptionsFrom(rcEff),
        ...(Number.isFinite(argFloor) && argFloor > 0 ? { minWordsAbstract: Math.floor(argFloor) } : {}),
      })
      record('rubric', { source: loaded.source, score: out.score, template: out.template, missing: out.missing.length })
      return { ...out, source: loaded.source, format: loaded.format, ...configReceipt(rc) }
    },
  }
}

/** Cross-reference integrity tool. */
function refsTool(config, ctx) {
  return {
    name: 'polish_refs',
    description: 'Check every cross-reference in a manuscript: figure/table/equation numbering gaps, references to labels that do not exist, duplicate or never-cited labels, figures without a caption, \cite keys missing from the bibliography, bibitems nobody cites, broken reference numbering, and Markdown image paths that are not in the workspace. Lists positions only — nothing is rewritten, because a wrong renumber can silently change what a claim points at.',
    parameters: {
      text: { type: 'string', description: 'Source text (use file for a whole document).' },
      file: { type: 'string', description: 'Path relative to the session working directory.' },
      format: { type: 'string', enum: ['tex', 'typ', 'md', 'txt'], description: 'Override format detection.' },
      checkImages: { type: 'boolean', description: 'Verify Markdown image paths against the workspace listing; default true when file is given.' },
      checkUnused: { type: 'boolean', description: 'Also report labels and bibitems that are never referenced; default true.' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          verdict: { type: 'string', enum: ['clean', 'warn', 'risk'] },
          source: { type: 'string' },
          format: { type: 'string' },
          stats: { type: 'object', additionalProperties: true },
          findings: { type: 'array', items: { type: 'object', additionalProperties: true } },
          inventory: { type: 'object', additionalProperties: true },
          kinds: { type: 'array', items: { type: 'string' } },
          omitted: { type: 'integer' },
          note: { type: 'string' },
          error: { type: 'string' },
        },
      },
      render: (_args, value) => {
        if (value.error !== undefined) return text([`REFS: ${value.error}`])
        const s = value.stats ?? {}
        return text([
          `${value.verdict.toUpperCase()} — ${value.note}`,
          `${value.source} (${value.format}) · 标签 ${s.labels}/被引 ${s.referenced} · 图 ${s.figures} 表 ${s.tables} 题注 ${s.captions} · 编号公式 ${s.equations} · 文献 ${s.bibitems}/被引 ${s.cited} · 图片 ${s.images}（缺失 ${s.imagesMissing}）`,
          ...value.findings.map(row => `${row.severity === 'high' ? '‼' : row.severity === 'medium' ? '⚠' : '·'} ${row.where} [${row.kind}] ${row.target ? `${row.target} ` : ''}${row.detail} → ${row.fix}`),
          value.findings.length > 25 ? `… ${value.findings.length - 25} 条未列出` : '',
        ])
      },
    },
    async execute(args, exec) {
      const loaded = await loadSource(ctx, args, exec, 'REFS')
      if (loaded.error !== undefined) return { verdict: 'clean', error: loaded.error, stats: {}, findings: [], inventory: {}, kinds: REF_KINDS, omitted: 0, note: '', source: '', format: loaded.format ?? 'tex' }
      let files
      const rel = String(args?.file ?? '').trim()
      if (args?.checkImages !== false && rel.length > 0) {
        const where = await workspaceOf(ctx, exec)
        if (where.cwd !== undefined) files = await listWorkspaceFiles(where.cwd)
      }
      const out = checkRefs(loaded.raw, { format: loaded.format, checkUnused: args?.checkUnused !== false, ...(files === undefined ? {} : { files }) })
      record('refs', { source: loaded.source, verdict: out.verdict, findings: out.findings.length, high: out.stats.high })
      return { ...out, source: loaded.source, format: loaded.format, kinds: REF_KINDS }
    },
  }
}

/** AI-trace assessment tool. */
function traceTool(config, ctx) {
  return {
    name: 'polish_trace',
    description: 'Estimate how templated the prose looks and highlight the exact sentences that carry the fingerprint: connector-opened runs, uniform sentence length, model-favourite vocabulary (delve/leverage/seamless/具有重要意义/随着…不断发展), three-item parallel structures, repeated openers and repeated phrases, and evaluative sentences with no numbers. Returns a 0-100 risk score, per-sentence risk, and hotspot positions. It deliberately does not rewrite: the fix for AI flavour is a human who knows the field.',
    parameters: {
      text: { type: 'string', description: 'Passage to assess (use file for a whole document).' },
      file: { type: 'string', description: 'Path relative to the session working directory.' },
      format: { type: 'string', enum: ['tex', 'typ', 'md', 'txt'], description: 'Override format detection.' },
      limit: { type: 'integer', description: 'Hotspots to return; default 40.' },
      threshold: { type: 'integer', description: 'Per-sentence risk that counts as a hotspot; default 6.' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          score: { type: 'integer' },
          verdict: { type: 'string', enum: ['low', 'medium', 'high'] },
          source: { type: 'string' },
          format: { type: 'string' },
          stats: { type: 'object', additionalProperties: true },
          signals: { type: 'array', items: { type: 'object', additionalProperties: true } },
          sentences: { type: 'array', items: { type: 'object', additionalProperties: true } },
          hotspots: { type: 'array', items: { type: 'object', additionalProperties: true } },
          omitted: { type: 'integer' },
          note: { type: 'string' },
          error: { type: 'string' },
          ...RC_RECEIPT_PROPS,
        },
      },
      render: (_args, value) => {
        if (value.error !== undefined) return text([`TRACE: ${value.error}`])
        const s = value.stats ?? {}
        return text([
          `${String(value.score).padStart(3, ' ')}? — AI 痕迹 ${value.score}/100（${value.verdict}）· ${value.source}`,
          `句 ${s.sentences} · 高风险 ${s.risky}（${Math.round((s.riskyRatio ?? 0) * 100)}%）· 句长均匀度 ${s.lengthCV} · 平均 ${s.avgWords} · 重复句首 ${s.repeatedOpeners} · 重复短语 ${s.repeatedPhrases}`,
          ...(value.signals ?? []).slice(0, 8).map(row => `· 词库命中 ${row.label} ×${row.count}`),
          ...(value.hotspots ?? []).slice(0, 18).map(row => `  ⚑ 行 ${row.line} 句 ${row.index} [${row.risk}] ${row.flags.join('/')} | ${row.text.slice(0, 80)}`),
          value.omitted > 0 ? `… ${value.omitted} 处未列出` : '',
          value.note,
        ])
      },
    },
    async execute(args, exec) {
      const loaded = await loadSource(ctx, args, exec, 'TRACE')
      if (loaded.error !== undefined) return { score: 0, verdict: 'low', error: loaded.error, stats: {}, signals: [], sentences: [], hotspots: [], omitted: 0, note: '', source: '', format: loaded.format ?? 'tex' }
      const rc = await projectConfig(ctx, exec)
      const rcEff = rc.merged?.effective ?? {}
      const out = traceScore(loaded.raw, {
        limit: args?.limit,
        threshold: args?.threshold ?? pickLimit(rcEff, 'threshold', 6),
        ...(rcWordList(rcEff, 'buzzwords') ? { buzzwords: rcWordList(rcEff, 'buzzwords') } : {}),
      })
      record('trace', { source: loaded.source, score: out.score, risky: out.stats.risky })
      return { ...out, source: loaded.source, format: loaded.format, ...configReceipt(rc) }
    },
  }
}

/** Human-voice measurement, fix list, zero-token de-AI pass and cloud rewrite. */
function humanizeTool(config, ctx) {
  const schema = {
    type: 'object', additionalProperties: false,
    properties: {
      action: { type: 'string' },
      ok: { type: 'boolean' },
      score: { type: 'integer' },
      verdict: { type: 'string' },
      residual: { type: 'integer' },
      aiFlavour: { type: 'integer' },
      evidence: { type: 'integer' },
      source: { type: 'string' },
      format: { type: 'string' },
      features: { type: 'object', additionalProperties: true },
      rhythm: { type: 'object', additionalProperties: true },
      stance: { type: 'object', additionalProperties: true },
      voice: { type: 'object', additionalProperties: true },
      voiceFidelity: { type: 'object', additionalProperties: true },
      trace: { type: 'object', additionalProperties: true },
      rows: { type: 'array', items: { type: 'object', additionalProperties: true } },
      note: { type: 'string' },
      items: { type: 'array', items: { type: 'object', additionalProperties: true } },
      counts: { type: 'object', additionalProperties: true },
      summary: { type: 'string' },
      omitted: { type: 'integer' },
      text: { type: 'string' },
      changed: { type: 'boolean' },
      strength: { type: 'string' },
      edits: { type: 'array', items: { type: 'object', additionalProperties: true } },
      patches: { type: 'array', items: { type: 'object', additionalProperties: true } },
      skipped: { type: 'array', items: { type: 'object', additionalProperties: true } },
      scoreBefore: { type: 'integer' },
      scoreAfter: { type: 'integer' },
      delta: { type: 'integer' },
      verdictBefore: { type: 'string' },
      verdictAfter: { type: 'string' },
      residualAfter: { type: 'integer' },
      aiFlavourBefore: { type: 'integer' },
      aiFlavourAfter: { type: 'integer' },
      burstinessBefore: { type: 'number' },
      burstinessAfter: { type: 'number' },
      remaining: { type: 'object', additionalProperties: true },
      cloud: { type: 'string' },
      cloudError: { type: 'string' },
      guard: { type: 'object', additionalProperties: true },
      routes: { type: 'array', items: { type: 'string' } },
      path: { type: 'string' },
      error: { type: 'string' },
      ...RC_RECEIPT_PROPS,
    },
  }
  const empty = (message) => ({
    ok: false, action: '', score: 0, verdict: '', residual: 0, aiFlavour: 0, evidence: 0,
    source: '', format: '', features: {}, items: [], counts: {}, omitted: 0, summary: '',
    text: '', changed: false, strength: '', edits: [], skipped: [],
    scoreBefore: 0, scoreAfter: 0, delta: 0, verdictBefore: '', verdictAfter: '',
    residualAfter: 0, aiFlavourBefore: 0, aiFlavourAfter: 0, burstinessBefore: 0, burstinessAfter: 0,
    remaining: {}, cloud: '', guard: {}, routes: [], path: '', note: '', error: message,
  })

  return {
    name: 'polish_humanize',
    description: 'Make the manuscript read like a person wrote it. Measures six human-voice dimensions a reviewer actually notices — sentence-length burstiness, opening variety, evidence anchoring, dictionary clichés, stance calibration (unhedged absolutes and hedge soup alike), paragraph symmetry — and scores 人味 0–100. Actions: assess (numbers only), prescribe (an ordered fix list with the exact move per line), deai (a deterministic zero-token rewrite that only strips framing clichés, compresses nominalisations and swaps model-favourite words; every edit is re-checked and rolled back if it disturbs a number, citation, formula or locked phrase), rewrite (deai first, then a cloud pass pointed at the remaining prescriptions, guard-gated, falls back to the local text if the cloud fails). Boilerplate that needs a fact to replace it is never auto-deleted: it is listed for the author. assess also returns a cross-document author-voice profile (sentence-length histogram, connective balance, contraction habit); deai/rewrite return voiceFidelity — the distance from the result back to the original author voice — so a rewrite that scores higher but sounds like someone else is flagged.',
    parameters: {
      action: { type: 'string', required: true, enum: ['assess', 'prescribe', 'deai', 'rewrite'], description: 'What to do.' },
      text: { type: 'string', description: 'Passage (use file for a whole document).' },
      file: { type: 'string', description: 'Manuscript path relative to the working directory.' },
      format: { type: 'string', enum: ['tex', 'typ', 'md', 'txt'], description: 'Override format detection.' },
      preset: { type: 'string', enum: PRESET_IDS, description: `Venue preset for thresholds and guard policy; default "${config.preset ?? 'general'}".` },
      strength: { type: 'string', enum: ['light', 'standard', 'strong'], description: 'deai/rewrite eagerness: light strips framing only, strong opens the whole dictionary. Default standard.' },
      limit: { type: 'integer', description: 'Prescription items or edits to return; default 24 / 400.' },
      write: { type: 'boolean', description: 'For deai/rewrite: write a sibling .humanized file. The original is never touched.' },
      threshold: { type: 'integer', description: 'Per-sentence risk that counts as a hotspot; default 6.' },
    },
    output: {
      schema,
      render: (_args, value) => {
        if (value.error !== undefined && value.error !== '') return text([`HUMANIZE: ${value.error}`])
        const f = value.features ?? {}
        const head = `${String(value.score).padStart(3, ' ')}? — 人味 ${value.score}/100（${value.verdict}）· AI 味 ${value.aiFlavour} · 残留套话 ${value.residual} · ${value.source}`
        if (value.action === 'assess' || value.action === 'rewrite' && value.text === '') {
          return text([
            head,
            `节奏 CV ${f.burstiness?.cv}（目标 0.5–0.9，${f.burstiness?.verdict}）· 句首多样 ${f.openers?.diversity}（${f.openers?.verdict}）· 证据句占比 ${Math.round((f.evidence?.ratio ?? 0) * 100)}%（${f.evidence?.verdict}）`,
            `词表痕迹 ${f.cliches?.hits} 处（${f.cliches?.verdict}）· 空转评价 ${f.tells?.count} 处（${f.tells?.verdict}）· 段落形状 ${f.structure?.verdict}（句数标准差 ${f.structure?.sd}）`,
            `立场：无据强断言 ${f.stance?.unhedged} · 限定堆叠 ${f.stance?.overHedged}（${f.stance?.verdict}）`,
            value.voice ? `作者声音画像：${value.voice.lang} · 句长直方图 [${(value.voice.length?.histogram ?? []).join(', ')}] · 连接词 ${value.voice.connectives?.total}/句（转折 ${value.voice.connectives?.contrast} / 因果 ${value.voice.connectives?.causal}）` : '',
            value.note,
          ])
        }
        if (value.action === 'prescribe') {
          const rank = { high: '‼', medium: '⚠', low: '·' }
          return text([
            head,
            value.summary,
            ...(value.items ?? []).map((item, index) => `  ${index + 1}. ${rank[item.severity] ?? '·'} [${item.kind}] ${item.where} ${item.issue}\n     → ${item.move}｜${item.suggestion}`),
            value.omitted > 0 ? `… 另有 ${value.omitted} 条未列出（提高 limit）` : '',
          ])
        }
        const lines = [
          head,
          `${value.strength} 本地改写：改动 ${value.edits.length} 处 · 安全校验跳过 ${value.skipped.length} 处 · 人味 ${value.scoreBefore} → ${value.scoreAfter}（${value.delta >= 0 ? '+' : ''}${value.delta}）· 判定 ${value.verdictBefore} → ${value.verdictAfter}`,
          ...(value.edits ?? []).slice(0, 24).map(edit => `  ✓ L${edit.line} [${edit.kind}] ${edit.from} → ${edit.to}   (${edit.why})`),
          ...(value.skipped ?? []).slice(0, 8).map(skip => `  ✗ 跳过 [${skip.kind}] ${skip.from}：${skip.reason}`),
          value.edits.length > 24 ? `… 另有 ${value.edits.length - 24} 处改动` : '',
          value.voiceFidelity ? `作者声音保真：距离 ${value.voiceFidelity.distance}/${value.voiceFidelity.threshold}（${value.voiceFidelity.preserved ? '保持' : '偏离，建议回落'}）` : '',
        ]
        if (value.action === 'rewrite') {
          lines.push(`云端：${value.cloud}${value.routes?.length ? ` · 采纳 ${(value.routes ?? []).join(' → ')}` : ''}${value.guard?.verdict ? ` · 守卫 ${value.guard.verdict}（保留率 ${value.guard.retention === undefined ? '—' : `${Math.round(value.guard.retention * 100)}%`}${(value.guard.reasons ?? []).length ? ` · ${value.guard.reasons.join('/')}` : ''}）` : ''}${value.cloudError ? ` · 云端未采纳：${value.cloudError}` : ''}`)
        }
        if (value.path !== '') lines.push(`已写出 ${value.path}（原件未改动）`)
        const left = value.remaining?.items ?? []
        if (left.length > 0) lines.push(`仍需人工处理：${left.map(item => item.kind).join('、')}`)
        lines.push(value.note)
        return text(lines)
      },
    },
    async execute(args, exec) {
      const action = ['assess', 'prescribe', 'deai', 'rewrite'].includes(args?.action) ? args.action : 'assess'
      const eff = withPreset(config, args?.preset)
      const rc = await projectConfig(ctx, exec)
      const rcEff = rc.merged?.effective ?? {}
      // One hotspot threshold for every humanize action, including deai and the
      // rewrite closing assessment; the single-call argument still wins.
      const rcHumanize = rcDetectorOptions(rcEff).humanize
      const policy = { ...rcHumanize, threshold: args?.threshold ?? rcHumanize.threshold }
      // A workspace is only needed for the per-project guard rules. Inline text in a
      // session that never opened a file must still be measurable and de-AI-able.
      const bound = await withWorkspaceRules(ctx, eff, exec)
      const loaded = await loadSource(ctx, args, exec, 'HUMANIZE')
      if (loaded.error !== undefined) return empty(loaded.error)
      if (isDocxName(loaded.source) && args?.write === true) return empty(docxWriteError('polish_humanize', '.humanized.docx'))
      const format = loaded.format ?? 'tex'
      const guard = bound.cfg?.guard ?? eff.guard ?? {}
      const base = {
        action,
        ok: true,
        source: loaded.source || '(inline)',
        format,
        strength: args?.strength ?? 'standard',
        error: '',
        cloud: '',
        cloudError: '',
        path: '',
        text: '',
        changed: false,
        edits: [],
        patches: [],
        skipped: [],
        scoreBefore: 0,
        scoreAfter: 0,
        delta: 0,
        verdictBefore: '',
        verdictAfter: '',
        residualAfter: 0,
        voice: undefined,
        voiceFidelity: undefined,
        aiFlavourBefore: 0,
        aiFlavourAfter: 0,
        burstinessBefore: 0,
        burstinessAfter: 0,
        remaining: {},
        guard: {},
        routes: [],
        ...configReceipt(rc),
      }

      if (action === 'assess' || action === 'prescribe') {
        const report = assess(loaded.raw, policy)
        record('humanize', { action, score: report.score, verdict: report.verdict })
        if (action === 'assess') {
          return {
            ...base,
            score: report.score,
            verdict: report.verdict,
            residual: report.residual,
            aiFlavour: report.aiFlavour,
            evidence: report.evidence,
            features: report.features,
            rhythm: report.rhythm,
            stance: report.stance,
            voice: voiceProfile(loaded.raw),
            trace: report.trace,
            note: report.note,
          }
        }
        const plan = prescribe(loaded.raw, { limit: args?.limit, ...policy })
        return {
          ...base,
          score: plan.score,
          verdict: plan.verdict,
          residual: report.residual,
          aiFlavour: plan.aiFlavour,
          features: report.features,
          items: plan.items,
          counts: plan.counts,
          omitted: plan.omitted,
          summary: plan.summary,
          note: report.note,
        }
      }

      const local = deai(loaded.raw, {
        format,
        strength: args?.strength,
        ...policy,
        protectedPhrases: guard.protectedPhrases ?? [],
        ...(args?.limit === undefined ? {} : { limit: args.limit }),
      })
      let final = local
      let cloudNote = ''
      let cloudError = ''
      let cloudGuard = {}
      let cloudRoutes = []

      if (action === 'rewrite') {
        const prescription = (local.remaining.items ?? [])
          .slice(0, 10)
          .map(item => `${item.kind}：${item.issue}（改法：${item.move}）`)
          .join('；')
        try {
          const cloudMode = (local.gptScoreAfter ?? 0) >= 40 ? 'degpt' : 'native'
          const cloud = await cloudRewrite(ctx.llm, {
            text: local.text,
            mode: cloudMode,
            target: 'auto',
            format,
            chunk: true,
            unitKind: 'abstract_conclusion',
            keepTerms: guard.protectedPhrases ?? [],
            note: `让这段更像真人写的：长短句交错、句首别重复、删掉空转评价并换成可核对的说法、无数据的程度词补上数值或删除。绝对不要改动任何数字、公式、引文键、术语与结论强度，不要新增内容。${prescription.length > 0 ? `已知问题：${prescription}` : ''}`,
          }, bound.cfg, exec?.signal)
          if (cloud.status === 'ok' || cloud.status === 'partial') {
            const body = String(cloud.best ?? '')
            const outcome = guardUnit(local.text, body, format, {
              minRetention: guard.minRetention,
              maxChangeRatio: eff.maxChangeRatio ?? guard.maxChangeRatio,
              protectedPhrases: guard.protectedPhrases ?? [],
              forbidden: bound.cfg.forbidden ?? [],
              formulaIsolation: guard.formulaIsolation,
            })
            if (hardReasons(outcome.reasons ?? []).length === 0 && outcome.verdict !== 'fail') {
              final = { ...local, text: body }
              cloudGuard = {
                verdict: outcome.verdict,
                retention: outcome.retention,
                changeRatio: outcome.changeRatio,
                reasons: (outcome.reasons ?? []).map(row => row.kind).filter(Boolean),
              }
              cloudRoutes = (cloud.routes ?? []).filter(Boolean)
              cloudNote = '云端在本地打底上继续改了节奏与空转评价'
            } else {
              cloudError = `云端结果未过守卫（${(outcome.reasons ?? []).join('/')}），已回落到本地版本`
            }
          } else {
            // Say why the cloud text was refused, not merely that it was.
            const notes = (cloud.guardNotes ?? []).map(row => row.kind).filter(Boolean)
            const tried = (cloud.routes ?? []).join('、')
            cloudError = `云端结果被守卫拒绝${notes.length > 0 ? `（${[...new Set(notes)].join('、')}）` : `（${cloud.error ?? cloud.status}）`}${tried.length > 0 ? `，已尝试 ${tried}` : ''}，保留本地版本`
            cloudRoutes = cloud.routes ?? []
          }
        } catch (error) {
          cloudError = `云端不可用，已回落到本地：${String(error?.message ?? error)}`
        }
      }

      const after = action === 'rewrite' ? assess(final.text, policy) : null
      const scoreAfter = after === null ? final.scoreAfter : after.score
      const verdictAfter = after === null ? final.verdictAfter : after.verdict
      let path = ''
      if (args?.write === true && final.changed) {
        if (bound.cwd === undefined) {
          cloudError = `${cloudError}${cloudError === '' ? '' : ' / '}本会话还没有工作区，改写结果只返回文本`
        } else {
        const where = bound.cwd
        const extension = loaded.source.match(/\.[^.]*$/)
        const target = `${loaded.source.replace(/\.[^.]*$/, '')}.humanized${extension ? extension[0] : '.txt'}`
        const out = await writeText(join(where, target), final.text)
        if (out.ok) path = target
        else cloudError = `${cloudError}${cloudError === '' ? '' : ' / '}改写结果写入失败：${out.error}`
        }
      }
      record('humanize', { action, score: final.scoreAfter, verdict: verdictAfter })
      // The closing sentence must quote the measured end state, not the local stage's
      // own summary — otherwise the header and the note report two different scores.
      const note = action !== 'rewrite'
        ? final.note
        : `本地打底 ${final.edits.length} 处${final.skipped.length > 0 ? `（${final.skipped.length} 处可能伤及事实已跳过）` : ''}${cloudNote ? '，云端继续改节奏与空转评价' : '，云端结果未采纳'}：人味 ${final.scoreBefore} → ${scoreAfter}，判定 ${final.verdictBefore} → ${verdictAfter}${after !== null && after.residual > 0 ? `；仍有 ${after.residual} 处要人来改，删词替代不了` : '；机器痕迹已清'}`

      return {
        ...base,
        score: scoreAfter,
        verdict: verdictAfter,
        residual: after === null ? final.residualAfter : after.residual,
        aiFlavour: after === null ? final.aiFlavourAfter : after.aiFlavour,
        features: after?.features ?? {},
        text: final.text,
        changed: final.changed,
        edits: final.edits,
        patches: final.patches ?? [],
        skipped: final.skipped,
        scoreBefore: final.scoreBefore,
        scoreAfter,
        delta: scoreAfter - final.scoreBefore,
        verdictBefore: final.verdictBefore,
        verdictAfter,
        residualAfter: final.residualAfter,
        aiFlavourBefore: final.aiFlavourBefore,
        aiFlavourAfter: final.aiFlavourAfter,
        burstinessBefore: final.burstinessBefore,
        burstinessAfter: after?.features?.burstiness?.cv ?? final.burstinessAfter,
        voice: voiceProfile(loaded.raw),
        voiceFidelity: final.changed ? voiceFidelity(loaded.raw, final.text) : undefined,
        remaining: final.remaining,
        cloud: action === 'rewrite' ? (cloudNote || '未采纳云端结果') : '',
        cloudError,
        guard: cloudGuard,
        routes: cloudRoutes,
        path,
        note,
      }
    },
  }
}

/** Recursively list workspace-relative file paths, bounded. */
async function listWorkspaceFiles(cwd) {
  const out = []
  const queue = [cwd]
  let visited = 0
  while (queue.length > 0 && out.length < 4000 && visited < 600) {
    const dir = queue.pop()
    visited += 1
    let entries = []
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
      const full = dir + sep + entry.name
      if (entry.isDirectory()) queue.push(full)
      else if (entry.isFile()) out.push(relative(cwd, full).split(sep).join('/'))
      if (out.length >= 4000) break
    }
  }
  return out
}

/** GPT-syntax fingerprint: detect, prescribe, or repair the model's sentence construction. */
function gptTool(config, ctx) {
  const schema = {
    type: 'object', additionalProperties: false,
    properties: {
      action: { type: 'string' },
      ok: { type: 'boolean' },
      source: { type: 'string' },
      format: { type: 'string' },
      score: { type: 'integer' },
      verdict: { type: 'string' },
      density: { type: 'number' },
      families: { type: 'object', additionalProperties: true },
      openingScore: { type: 'integer' },
      signals: { type: 'array', items: { type: 'object', additionalProperties: true } },
      rows: { type: 'array', items: { type: 'object', additionalProperties: true } },
      omitted: { type: 'integer' },
      stats: { type: 'object', additionalProperties: true },
      items: { type: 'array', items: { type: 'object', additionalProperties: true } },
      counts: { type: 'object', additionalProperties: true },
      safeAutoCount: { type: 'integer' },
      paragraphs: { type: 'object', additionalProperties: true },
      summary: { type: 'string' },
      text: { type: 'string' },
      changed: { type: 'boolean' },
      edits: { type: 'array', items: { type: 'object', additionalProperties: true } },
      changes: { type: 'array', items: { type: 'object', additionalProperties: true } },
      skipped: { type: 'array', items: { type: 'object', additionalProperties: true } },
      patches: { type: 'array', items: { type: 'object', additionalProperties: true } },
      scoreBefore: { type: 'integer' },
      scoreAfter: { type: 'integer' },
      delta: { type: 'integer' },
      verdictBefore: { type: 'string' },
      verdictAfter: { type: 'string' },
      densityBefore: { type: 'number' },
      densityAfter: { type: 'number' },
      remaining: { type: 'object', additionalProperties: true },
      note: { type: 'string' },
      path: { type: 'string' },
      panelPath: { type: 'string' },
      panelError: { type: 'string' },
      error: { type: 'string' },
      ...RC_RECEIPT_PROPS,
    },
  }
  return {
    name: 'polish_gpt',
    description: 'Target the reason a GPT-written paper “does not read like a person”, which is sentence CONSTRUCTION, not vocabulary. detect scores the model’s structural tells — em-dash parentheticals, “not just X but Y”, “not only … but also”, A/B-and-C tricolons, “, thereby underscoring …” participle tails, rhetorical self-answers, “plays a pivotal role”, “a testament to”, “in the realm of”, “By leveraging X, we …”, uniform sentence length — with per-sentence rows and density. prescribe turns each hit into an ordered structural fix (the rewrite move, never silently applied). repair is a deterministic zero-token pass that only performs provably safe edits (em-dash → comma, tautology pairs, empty sentence-initial framing), re-checking every change so a number, citation, formula or locked phrase can never move, and rolling the edit back if it would. detect also scores paragraph-level templates (three look-alike blocks, uplift closers, generalize→turn→elevate moulds) that a sentence scanner cannot see. repair returns a per-sentence changes[] whose tell ids all resolve in GPT_TELL_SUMMARY, plus structured patches [{id, offset, original, replacement}] that polish_apply(action=patch) can adopt or roll back one row at a time; panel=true writes an HTML page with a veto checkbox per change. Use this when the text “sounds like ChatGPT wrote it” — run detect, repair the free wins, then hand the remaining structural prescriptions to polish_rewrite (mode native) or to the author.',
    parameters: {
      action: { type: 'string', required: true, enum: ['detect', 'prescribe', 'repair'], description: 'detect = score + rows; prescribe = structural fix list; repair = safe deterministic pass.' },
      text: { type: 'string', description: 'Passage (use file for a whole document).' },
      file: { type: 'string', description: 'Manuscript path relative to the working directory.' },
      format: { type: 'string', enum: ['tex', 'typ', 'md', 'txt'], description: 'Override format detection.' },
      limit: { type: 'integer', description: 'Rows / prescriptions / edits to return; default 40-200.' },
      write: { type: 'boolean', description: 'For repair: write a sibling .degpt file. The original is never touched.' },
      panel: { type: 'boolean', description: 'For repair: also write an HTML page listing each changelog row with a veto checkbox; default false.' },
    },
    output: {
      schema,
      render: (_args, value) => {
        if (value.error !== undefined && value.error !== '') return text([`GPT: ${value.error}`])
        const st = value.stats ?? {}
        const head = `${String(value.score).padStart(3, ' ')}? — GPT 句式 ${value.score}/100（${value.verdict}）· 密度 ${value.density}/句 · ${value.source ?? ''}`
        if (value.action === 'detect') {
          const fam = value.families ?? {}
          return text([
            head,
            `句 ${st.sentences} · 命中 ${st.hits} · 构造类型 ${st.distinctConstructs} · 破折号 ${st.emDashes} · 句长CV ${st.lengthCV} · 高风险句 ${st.heavy}`,
            (fam.marketing || fam.academic || fam.zh)
              ? `营销腔 ${fam.marketing?.hits ?? 0} 处（${fam.marketing?.constructs ?? 0} 类）｜学术腔 ${fam.academic?.hits ?? 0} 处（${fam.academic?.per100 ?? 0}/100 句${fam.academic?.cluster ? ' · 共现签名 ⚑' : ''}）｜中文腔 ${fam.zh?.hits ?? 0} 处（${fam.zh?.constructs ?? 0} 类${fam.zh?.score ? ` · 分 ${Math.round(fam.zh.score)}` : ''}）${(value.openingScore != null && value.openingScore !== value.score) ? ` · 开篇/摘要分 ${value.openingScore}` : ''}`
              : '',
            ...(value.signals ?? []).slice(0, 12).map(s => `  · [${s.lang}] ${s.label} ×${s.count}（权 ${s.weight}）— ${s.move}`),
            (value.rows ?? []).filter(r => r.risk >= 6).slice(0, 10).map(r => `  ⚑ 行 ${r.line} 句 ${r.index} [${r.risk}] ${r.flags.join('/')} | ${r.excerpt}`),
            (value.paragraphs?.signals ?? []).map(s => `  ¶ [${s.id}] ${s.label} ×${s.count}：${s.why}`),
            value.omitted > 0 ? `… 另有 ${value.omitted} 行未列出` : '',
            value.note,
          ])
        }
        if (value.action === 'prescribe') {
          const rank = { high: '‼', medium: '⚠', low: '·' }
          return text([
            head,
            value.summary,
            ...(value.items ?? []).map((item, i) => `  ${i + 1}. ${rank[item.severity] ?? '·'} [${item.label}] ×${item.count}\n     → ${item.move}｜${item.why}${(item.examples ?? []).length ? `\n     例：${item.examples.join(' ‖ ')}` : ''}`),
            value.omitted > 0 ? `… 另有 ${value.omitted} 类未列出` : '',
          ])
        }
        // repair
        return text([
          head,
          `本地结构改写：改动 ${value.edits.length} 处 · 跳过 ${value.skipped.length} 处可能伤及事实 · 句式分 ${value.scoreBefore} → ${value.scoreAfter}（${value.delta >= 0 ? '+' : ''}${value.delta}）· 判定 ${value.verdictBefore} → ${value.verdictAfter}`,
          ...(value.changes ?? []).slice(0, 24).map(row => `  ✓ #${row.seq} [${row.id}] ${row.from} → ${row.to}   (${row.why})`),
          ...(value.skipped ?? []).slice(0, 6).map(s => `  ✗ 跳过 ${s.from}：${s.reason}`),
          value.path !== '' && value.path !== undefined ? `已写出 ${value.path}（原件未改动）` : '',
          value.panelPath ? `逐句否决页：${value.panelPath}` : (value.panelError ? `否决页未写入：${value.panelError}` : ''),
          (value.remaining?.items ?? []).length > 0 ? `仍需结构改写：${(value.remaining.items ?? []).map(i => i.label).join('、')}` : '',
          value.note,
        ])
      },
    },
    async execute(args, exec) {
      const action = ['detect', 'prescribe', 'repair'].includes(args?.action) ? args.action : 'detect'
      const loaded = await loadSource(ctx, args, exec, 'GPT')
      if (loaded.error !== undefined) {
        return { action, ok: false, score: 0, verdict: '', density: 0, families: {}, paragraphs: {}, openingScore: 0, signals: [], rows: [], omitted: 0, stats: {}, items: [], counts: {}, safeAutoCount: 0, summary: '', text: '', changed: false, edits: [], changes: [], skipped: [], scoreBefore: 0, scoreAfter: 0, delta: 0, verdictBefore: '', verdictAfter: '', densityBefore: 0, densityAfter: 0, remaining: {}, path: '', panelPath: '', panelError: '', note: '', source: String(args?.file ?? '(inline)'), format: loaded.format ?? 'tex', error: loaded.error }
      }
      if (isDocxName(loaded.source) && args?.write === true) {
        return {
          action, ok: false, score: 0, verdict: '', density: 0, families: {}, paragraphs: {}, openingScore: 0,
          signals: [], rows: [], omitted: 0, stats: {}, items: [], counts: {}, safeAutoCount: 0, summary: '',
          text: '', changed: false, edits: [], changes: [], skipped: [], scoreBefore: 0, scoreAfter: 0, delta: 0,
          verdictBefore: '', verdictAfter: '', densityBefore: 0, densityAfter: 0, remaining: {}, path: '', panelPath: '',
          panelError: '', note: '', source: loaded.source || '(inline)', format: loaded.format ?? 'md',
          error: docxWriteError('polish_gpt', '.degpt.docx'),
        }
      }
      const format = loaded.format ?? 'tex'
      const rc = await projectConfig(ctx, exec)
      const rcGpt = rcDetectorOptions(rc.merged?.effective ?? {}).gpt
      const receipt = configReceipt(rc)
      if (action === 'detect') {
        const out = gptSignature(loaded.raw, { limit: args?.limit ?? 40, ...rcGpt })
        record('gpt', { action, score: out.score, density: out.density })
        return { action, ok: true, error: '', source: loaded.source || '(inline)', format, score: out.score, verdict: out.verdict, density: out.density, families: out.families, paragraphs: out.paragraphs, openingScore: out.openingScore ?? out.score, signals: out.signals, rows: out.rows, omitted: out.omitted, stats: out.stats, note: out.note, ...receipt }
      }
      if (action === 'prescribe') {
        const out = gptPrescribe(loaded.raw, { limit: args?.limit ?? 24, ...rcGpt })
        record('gpt', { action, score: out.score, items: out.items.length })
        return { action, ok: true, error: '', source: loaded.source || '(inline)', format, score: out.score, verdict: out.verdict, density: out.density, families: out.families, paragraphs: out.paragraphs, openingScore: out.openingScore ?? out.score, items: out.items, omitted: out.omitted, counts: out.counts, safeAutoCount: out.safeAutoCount, stats: out.stats, summary: out.summary, note: out.note, ...receipt }
      }
      // repair
      const out = deGpt(loaded.raw, { format, limit: args?.limit ?? 200 })
      let path = ''
      if (args?.write === true && out.changed && loaded.source && !loaded.source.startsWith('(')) {
        const extension = loaded.source.match(/\.[^.]*$/)
        const target = `${loaded.source.replace(/\.[^.]*$/, '')}.degpt${extension ? extension[0] : '.txt'}`
        const where = await workspaceOf(ctx, exec)
        if (where.cwd !== undefined) {
          const saved = await writeText(join(where.cwd, target), out.text)
          if (saved.ok) path = target
        }
      }
      let panelPath = ''
      let panelError = ''
      if (args?.panel === true) {
        const where = await workspaceOf(ctx, exec)
        if (where.cwd === undefined) panelError = where.error
        else {
          try {
            const html = renderPanel(panelFromDeGpt(loaded.raw, out))
            const target = config.panelFile.replace(/\.html$/, '.degpt.html')
            const saved = await writeText(join(where.cwd, target), html)
            if (saved.ok) panelPath = join(where.cwd, target)
            else panelError = saved.error
          } catch (error) {
            panelError = String(error?.message ?? error)
          }
        }
      }
      record('gpt', { action, from: out.scoreBefore, to: out.scoreAfter, edits: out.edits.length, changes: out.changes.length })
      return { action, ok: true, error: '', source: loaded.source || '(inline)', format, text: out.text, changed: out.changed, edits: out.edits, changes: out.changes, patches: out.patches, skipped: out.skipped, scoreBefore: out.scoreBefore, scoreAfter: out.scoreAfter, delta: out.delta, verdictBefore: out.verdictBefore, verdictAfter: out.verdictAfter, densityBefore: out.densityBefore, densityAfter: out.densityAfter, density: out.densityAfter, remaining: out.remaining, score: out.scoreAfter, verdict: out.verdictAfter, path, panelPath, panelError, note: out.note, ...receipt }
    },
  }
}

/** The roll-up audit report tool. */
function auditTool(config, ctx, llm) {
  return {
    name: 'polish_audit',
    description: 'Produce the end-of-round report for one manuscript: token spend and per-call cost, cache hit rate and what is holding it, terminology additions/updates/removals and conflicts, maths risks from the static checker, cross-reference integrity, AI-trace score, guard block reasons, the differentiated routing table with degradation events, and the outstanding to-do list. Everything is measured from this plugin instance — no invented numbers. write=true saves it as a Markdown file next to the manuscript without touching it.',
    parameters: {
      file: { type: 'string', description: 'Manuscript to scan while reporting (optional).' },
      text: { type: 'string', description: 'Inline source instead of a file.' },
      format: { type: 'string', enum: ['tex', 'typ', 'md', 'txt'], description: 'Override format detection.' },
      template: { type: 'string', enum: RUBRIC_IDS, description: 'Rubric profile for the scoring-point section; default cumcm.' },
      includeScans: { type: 'boolean', description: 'Run maths/refs/trace/rubric scanners before reporting; default true when a source is given.' },
      write: { type: 'boolean', description: 'Save the report as .dsh-paper-polish/audit-<timestamp>.md; default false.' },
      markdown: { type: 'boolean', description: 'Return the full Markdown text; default true.' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          stats: { type: 'object', additionalProperties: true },
          sections: { type: 'array', items: { type: 'object', additionalProperties: true } },
          warnings: { type: 'array', items: { type: 'string' } },
          markdown: { type: 'string' },
          path: { type: 'string' },
          error: { type: 'string' },
        },
      },
      render: (_args, value) => {
        if (value.error !== undefined) return text([`AUDIT: ${value.error}`])
        const s = value.stats ?? {}
        return text([
          `AUDIT — ${value.source ?? ''} · 调用 ${s.calls} 次 ${s.tokensIn} in / ${s.tokensOut} out · 缓存命中 ${s.cacheHitRate ?? '—'}% · 改写 ${s.rewritten} 段 · ⚑ ${s.flagged}`,
          `守卫 pass ${s.guardPass ?? ''}${s.guardFail !== undefined ? ` / fail ${s.guardFail}` : ''} · 数学 ${s.mathVerdict || '—'} · 引用 ${s.refsVerdict || '—'} · 痕迹 ${s.traceScore ?? '—'} · 评分点 ${s.rubricScore ?? '—'} · 写作门 ${s.lintVerdict || '—'}${s.lintFail ? `（FAIL ${s.lintFail}）` : ''}`,
          `投稿前体检 ${s.preflightVerdict || '—'} · 准备度 ${s.preflightScore ?? '—'}/100 · 阻断 ${s.preflightBlocking ?? 0} · 待办 ${s.todos}`,
          ...value.sections.map(section => `## ${section.title}\n${section.lines.map(line => `  ${line}`).join('\n')}`),
          value.warnings.length > 0 ? `注意：\n${value.warnings.map(line => `  ⚠ ${line}`).join('\n')}` : '',
          value.path ? `已写出：${value.path}` : '',
        ])
      },
    },
    async execute(args, exec) {
      const where = await workspaceOf(ctx, exec)
      if (where.error !== undefined) return { ok: false, error: where.error, stats: {}, sections: [], warnings: [] }
      const rel = String(args?.file ?? '').trim()
      let loaded = { raw: '', format: args?.format ?? 'tex', source: rel || '(未指定)' }
      if (rel.length > 0 || String(args?.text ?? '').length > 0) {
        const found = await loadSource(ctx, args, exec, 'AUDIT')
        if (found.error !== undefined) return { ok: false, error: found.error, stats: {}, sections: [], warnings: [] }
        loaded = found
      }
      // One measurement path for the report and the panel, so the two can never disagree.
      const out = await collectRoundAudit(where.cwd, config, {
        text: loaded.raw,
        label: loaded.source || rel || '(未指定)',
        format: loaded.format,
        ...(args?.template === undefined ? {} : { template: args.template }),
        runScans: args?.includeScans !== false,
      })
      if (out.error !== undefined) return { ok: false, error: out.error, stats: {}, sections: [], warnings: [] }
      const audit = renderAudit(out.data)
      reportCache = { cwd: where.cwd, data: out.data, at: Date.now(), error: '' }
      record('audit', { source: audit.stats.calls, sections: audit.sections.length, warnings: audit.warnings.length, todos: audit.stats.todos })
      let path = ''
      if (args?.write === true) {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
        const target = `.dsh-paper-polish/audit-${stamp}.md`
        const written = await writeText(join(where.cwd, target), audit.markdown)
        if (written.ok) path = target
        else return { ok: false, stats: audit.stats, sections: audit.sections, warnings: audit.warnings, markdown: audit.markdown, path: '', error: `报告写入失败：${written.error}` }
      }
      return {
        ok: audit.ok,
        stats: { ...audit.stats, source: loaded.source || rel || '(未指定)' },
        sections: audit.sections,
        warnings: audit.warnings,
        ...(args?.markdown === false ? {} : { markdown: audit.markdown }),
        path,
      }
    },
  }
}

/** Cache inspection and management tool. */
function cacheTool(config) {
  return {
    name: 'polish_cache',
    description: 'Inspect and manage the plugin’s side-channel result cache: hit rate, entries, bytes, per-namespace split, most-reused keys, plus clear/prune/limits. Repeated prompts on the same paragraph are answered from cache and are not billed, so this is where token savings show up. Never stores manuscript text, only the returned draft per exact prompt fingerprint.',
    parameters: {
      action: { type: 'string', required: true, enum: ['stats', 'list', 'clear', 'prune', 'configure'], description: 'What to do.' },
      namespace: { type: 'string', description: 'Limit clear/prune to one lane (call/discover/translate).' },
      maxEntries: { type: 'integer', description: 'For configure: entry budget (1-5000).' },
      maxBytes: { type: 'integer', description: 'For configure: byte budget.' },
      ttlMs: { type: 'integer', description: 'For configure: default lifetime in ms.' },
      minHits: { type: 'integer', description: 'For prune: keep rows reused at least this many times; default 1.' },
      maxIdleMs: { type: 'integer', description: 'For prune: drop rows idle longer than this; default 5 min.' },
      limit: { type: 'integer', description: 'For list: how many rows; default 10.' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          action: { type: 'string' },
          stats: { type: 'object', additionalProperties: true },
          rows: { type: 'array', items: { type: 'object', additionalProperties: true } },
          cleared: { type: 'integer' },
          freedBytes: { type: 'integer' },
          limits: { type: 'object', additionalProperties: true },
          error: { type: 'string' },
        },
      },
      render: (_args, value) => {
        if (value.error !== undefined) return text([`CACHE ${String(value.action).toUpperCase()}: ${value.error}`])
        const s = value.stats ?? {}
        const rate = s.hitRate === null || s.hitRate === undefined ? '—' : `${Math.round(s.hitRate * 100)}%`
        return text([
          `${value.action}: 查找 ${s.lookups ?? 0} · 命中 ${s.hits ?? 0} · 命中率 ${rate} · 条目 ${s.entries ?? 0}/${s.limits?.maxEntries ?? '—'} · ${((s.bytes ?? 0) / 1024).toFixed(1)}KB · 逐出 ${s.evicted ?? 0} · 过期 ${s.expired ?? 0}`,
          ...(value.rows ?? []).map(row => `· ${row.namespace} hits ${row.hits} · ${(row.bytes / 1024).toFixed(1)}KB · ${Math.round(row.ageMs / 1000)}s ago`),
          value.cleared !== undefined ? `清理 ${value.cleared} 条，释放 ${((value.freedBytes ?? 0) / 1024).toFixed(1)}KB` : '',
        ])
      },
    },
    async execute(args) {
      const action = String(args?.action ?? 'stats')
      if (action === 'clear') {
        const out = cacheClear(args?.namespace)
        return { action, cleared: out.cleared, stats: cacheStats(), rows: [] }
      }
      if (action === 'prune') {
        const out = cachePrune({ ...(args?.minHits === undefined ? {} : { minHits: Number(args.minHits) }), ...(args?.maxIdleMs === undefined ? {} : { maxIdleMs: Number(args.maxIdleMs) }), ...(args?.namespace === undefined ? {} : { namespace: String(args.namespace) }) })
        return { action, cleared: out.cleared, freedBytes: out.freedBytes, stats: cacheStats(), rows: [] }
      }
      if (action === 'configure') {
        const limits = cacheConfigure({ ...(args?.maxEntries === undefined ? {} : { maxEntries: args.maxEntries }), ...(args?.maxBytes === undefined ? {} : { maxBytes: args.maxBytes }), ...(args?.ttlMs === undefined ? {} : { defaultTtlMs: args.ttlMs }) })
        return { action, limits, stats: cacheStats(), rows: [] }
      }
      const stats = cacheStats()
      if (action === 'list') return { action, stats, rows: cacheTop(args?.limit ?? 10).map(row => ({ namespace: row.namespace, hits: row.hits, bytes: row.bytes, ageMs: row.ageMs })) }
      return { action: 'stats', stats, rows: cacheTop(args?.limit ?? 6).map(row => ({ namespace: row.namespace, hits: row.hits, bytes: row.bytes, ageMs: row.ageMs })) }
    },
  }
}

/** Translation lane: same terminology, separate file, source untouched. */
function translateTool(config, ctx, llm) {
  return {
    name: 'polish_translate',
    description: 'Translate a manuscript into the other language as an independent lane: 中→en or en→中, paragraph by paragraph, reusing the project glossary so 准确率/accuracy and every other agreed term stay aligned across the two versions. Formulas, numbers, citation keys, labels and code stay byte-identical — the guard refuses any paragraph that changed one. The result is written to a NEW file (paper.en.tex beside paper.tex); the source file is never modified, and the report lists per-paragraph status plus the terminology audit of the translation.',
    parameters: {
      file: { type: 'string', description: 'Source manuscript path relative to the working directory.' },
      text: { type: 'string', description: 'Inline source instead of a file.' },
      format: { type: 'string', enum: ['tex', 'typ', 'md', 'txt'], description: 'Override format detection.' },
      target: { type: 'string', enum: ['en', 'zh'], description: 'Target language; auto-detected from the source when omitted.' },
      maxUnits: { type: 'integer', description: `Paragraphs per call; default ${config.pipelineMaxUnits}.` },
      models: { type: 'array', items: { type: 'string' }, description: 'Explicit "provider/model" routes for the translation lane.' },
      branch: { type: 'string', description: 'Glossary branch whose agreed terms the translation must follow; omit for the base table.' },
      tone: { type: 'string', description: 'Extra register note, e.g. “IEEE conference style”.' },
      write: { type: 'boolean', description: 'Write the translated copy; default false (preview only).' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          status: { type: 'string' },
          source: { type: 'string' },
          outputPath: { type: 'string' },
          format: { type: 'string' },
          target: { type: 'string' },
          stats: { type: 'object', additionalProperties: true },
          records: { type: 'array', items: { type: 'object', additionalProperties: true } },
          terms: { type: 'object', additionalProperties: true },
          remaining: { type: 'integer' },
          preview: { type: 'string' },
          error: { type: 'string' },
          hint: { type: 'string' },
        },
      },
      render: (_args, value) => {
        if (value.error !== undefined) return text([`TRANSLATE ${String(value.status).toUpperCase()}: ${value.error}`, value.hint ? `→ ${value.hint}` : ''])
        const s = value.stats ?? {}
        return text([
          `${value.status.toUpperCase()} — ${value.source} → ${value.target}（${value.format}）· 段 ${s.units} prose ${s.prose} 处理 ${s.processed} 译成 ${s.translated} 保留 ${s.kept}`,
          `公式 ${s.formulas} 处逐字保留 · 数值 ${s.numbers} 处守恒 · 术语命中 ${s.termsUsed} 条`,
          ...(value.records ?? []).slice(0, 30).map(row => `${row.status === 'translated' ? '✓' : '·'} 段 ${row.unit} [${row.status}]${row.detail ? ` ${row.detail}` : ''}`),
          (value.terms?.violations ?? []).length > 0 ? `术语不一致：${value.terms.violations.map(row => `${row.used}→${row.term}`).join('、')}` : '术语一致。',
          value.remaining > 0 ? `还有 ${value.remaining} 段未处理：再次调用继续。` : '',
          value.outputPath ? `输出：${value.outputPath}（原件未改动）` : '(未写入)',
          value.preview ? `---\n${value.preview}` : '',
        ])
      },
    },
    async execute(args, exec) {
      const where = await workspaceOf(ctx, exec)
      if (where.error !== undefined) return { status: 'error', error: where.error }
      const rel = String(args?.file ?? '').trim()
      let loaded = null
      if (rel.length > 0) {
        loaded = await loadSource(ctx, args, exec, 'TRANSLATE')
      } else {
        const raw = String(args?.text ?? '')
        loaded = raw.trim().length === 0 ? { error: '需要 file 或 text' } : { raw, format: args?.format ?? 'txt', source: '(inline)' }
      }
      if (loaded.error !== undefined) return { status: 'error', error: loaded.error }
      if (isDocxName(loaded.source) && args?.write === true) {
        return {
          status: 'error', error: docxWriteError('polish_translate', `.${String(args?.target ?? 'en')}.docx`),
          hint: '用 docx-bridge export 导出 Markdown 镜像，翻译镜像后再 apply-pipeline 回填；或先把 Word 另存为文本',
          source: loaded.source, format: loaded.format ?? 'md', target: String(args?.target ?? ''), stats: {}, records: [],
        }
      }
      const format = loaded.format ?? 'txt'
      const sourceLang = (() => {
        const cjk = (loaded.raw.match(/[\u4e00-\u9fff]/g) ?? []).length
        const latin = (loaded.raw.match(/[A-Za-z]/g) ?? []).length
        return cjk > latin / 3 ? 'zh' : 'en'
      })()
      const target = ['en', 'zh'].includes(args?.target) ? args.target : (sourceLang === 'zh' ? 'en' : 'zh')
      const units = splitUnits(loaded.raw, format)
      const editable = units.filter(unit => unit.kind === 'prose' || unit.kind === 'heading')
      if (editable.length === 0) return { status: 'noop', error: '没有可翻译的正文段', source: loaded.source, format, target, stats: {}, records: [] }
      const limit = Math.max(1, Math.min(Number(args?.maxUnits) || config.pipelineMaxUnits, editable.length))
      const queue = editable.slice(0, limit)
      const rc = await projectConfig(ctx, exec)
      const { doc: stored } = await loadGlossary(where.cwd)
      const glossaryDoc = withRcGlossary(materialise(stored, String(args?.branch ?? 'main')), rc.merged?.effective ?? {})
      const records = []
      const rewrites = []
      let formulas = 0
      let numbers = 0
      let termsUsed = 0

      for (const unit of queue) {
        const { masked, tokens } = maskInline(unit.text, format)
        const block = glossaryBlock(glossaryDoc, masked)
        if (block.keepTerms.length > 0) termsUsed += block.keepTerms.length
        const result = await cloudRewrite(llm, {
          text: masked,
          mode: 'translate',
          target,
          format,
          chunk: false,
          ...(args?.models !== undefined ? { models: args.models } : {}),
          ...(block.keepTerms.length > 0 ? { keepTerms: block.keepTerms } : {}),
          note: [block.block, `Translate faithfully into ${target === 'en' ? 'academic English' : '中文'}; keep every number, unit, citation key, label and formula identical.`, args?.tone ?? ''].filter(Boolean).join('\n'),
        }, { ...config, guard: { ...config.guard, minRetention: 0.05 } }, exec?.signal)

        const row = { unit: unit.index, status: 'kept', kind: unit.kind }
        if (result.status === 'ok' || result.status === 'partial') {
          const restored = restore(result.best ?? '', tokens)
          if (!restored.ok) {
            row.status = 'rejected-protected-span'
            row.detail = `公式/命令不守恒：缺 ${(restored.missing ?? []).length} 多 ${(restored.added ?? []).length}`
          } else {
            const outcome = guardUnit(unit.text, restored.text, format, {
              minRetention: 0.05,
              maxChangeRatio: 0.98,
              protectedPhrases: config.guard.protectedPhrases,
              formulaIsolation: config.guard.formulaIsolation,
              checkRows: 4,
            })
            if (outcome.verdict === 'fail') {
              row.status = 'rejected-by-guard'
              row.detail = [...new Set(hardReasons(outcome.reasons).concat(outcome.guard.violations.map(v => ({ kind: v.kind }))).map(r => r.kind))].join(', ')
            } else {
              row.status = 'translated'
              rewrites.push({ index: unit.index, text: restored.text })
              formulas += extractFormulas(unit.text, format).length
              numbers += extractNumbers(unit.text).length
            }
          }
        } else {
          row.status = result.status === 'unavailable' || result.status === 'failed' ? 'cloud-unavailable' : 'skipped'
          row.detail = result.error ?? result.status
        }
        records.push(row)
      }

      const applied = applyUnits(loaded.raw, format, rewrites)
      const termAudit = target === 'en' || target === 'zh' ? auditText(applied.text, glossaryDoc) : { violations: [], missing: [] }
      const outPath = rel.length > 0 ? insertSuffix(rel, `.${target}`) : ''
      let written = false
      if (args?.write === true && rewrites.length > 0 && outPath.length > 0) {
        const out = await writeText(join(where.cwd, outPath), applied.text)
        if (!out.ok) return { status: 'error', error: `写入 ${outPath} 失败：${out.error}`, source: loaded.source, format, target, stats: {}, records: [] }
        written = true
        await snapshotFile(where.cwd, outPath, applied.text, { source: 'translate', report: { translated: rewrites.length, target, formulas } })
      }
      record('translate', { source: loaded.source, target, translated: rewrites.length, kept: records.length - rewrites.length, terms: termsUsed })
      return {
        status: rewrites.length === 0 ? 'noop' : records.length === queue.length && rewrites.length === queue.length ? 'ok' : 'partial',
        source: loaded.source,
        format,
        target,
        stats: {
          units: units.length, prose: editable.length, processed: records.length,
          translated: rewrites.length, kept: records.length - rewrites.length, formulas, numbers, termsUsed,
        },
        records,
        terms: { violations: termAudit.violations.slice(0, 12), missing: termAudit.missing.slice(0, 12), entries: glossaryDoc.entries.length },
        remaining: Math.max(0, editable.length - queue.length),
        outputPath: written ? outPath : '(未写入)',
        preview: rewrites.slice(0, 4).map(row => `段 ${row.index} → ${row.text.replace(/\s+/g, ' ').slice(0, 160)}`).join('\n'),
      }
    },
  }
}

/** Add a language marker before the extension: paper.tex → paper.en.tex. */
function insertSuffix(path, suffix) {
  const clean = String(path)
  const dot = clean.lastIndexOf('.')
  const slash = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'))
  if (dot <= slash) return `${clean}${suffix}`
  return `${clean.slice(0, dot)}${suffix}${clean.slice(dot)}`
}

/** Fold workspace guard rules into a resolved config. */
async function withWorkspaceRules(ctx, cfg, exec) {
  const where = await workspaceOf(ctx, exec)
  if (where.cwd === undefined) return { cfg, rules: null, error: where.error }
  const loaded = await loadRules(where.cwd)
  const merged = mergeRules(cfg, loaded.rules)
  return {
    cfg: { ...cfg, guard: merged, forbidden: merged.forbiddenKeywords },
    rules: loaded.rules,
    merged,
    cwd: where.cwd,
    path: loaded.path,
    exists: loaded.exists,
  }
}

/** Custom guard-rule editor (phrases to lock, words to ban, thresholds). */
function guardTool(config, ctx) {
  return {
    name: 'polish_guard',
    description: 'Read and edit the workspace guard rules — the phrases that must survive every rewrite verbatim (model names, dataset names, defined notation), the words that must never appear in the output (banned clichés, marketing terms, a journal’s forbidden phrasing), plus per-project overrides of the retention floor and formula isolation. Rules persist in .dsh-paper-polish/guard-rules.json and are merged with the profile patch (lists as a union, scalars from this file), so polish_check(strict), polish_apply, polish_rewrite and polish_pipeline all enforce them without repeating them in every prompt. Actions: show, add, drop, set, reset.',
    parameters: {
      action: { type: 'string', required: true, enum: ['show', 'add', 'drop', 'set', 'reset'], description: 'What to do.' },
      phrases: { type: 'array', items: { type: 'string' }, description: 'Protected phrases to add or drop (must survive verbatim).' },
      forbidden: { type: 'array', items: { type: 'string' }, description: 'Banned words to add or drop (must not appear).' },
      minRetention: { type: 'number', description: 'For set: retention floor override (0-1).' },
      formulaIsolation: { type: 'boolean', description: 'For set: force formula isolation on or off.' },
      retry: { type: 'boolean', description: 'For set: whether a failing candidate retries once.' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          action: { type: 'string' },
          path: { type: 'string' },
          exists: { type: 'boolean' },
          rules: { type: 'object', additionalProperties: true },
          effective: { type: 'object', additionalProperties: true },
          added: { type: 'object', additionalProperties: true },
          removed: { type: 'object', additionalProperties: true },
          saved: { type: 'boolean' },
          error: { type: 'string' },
        },
      },
      render: (_args, value) => {
        if (value.error !== undefined) return text([`GUARD ${String(value.action).toUpperCase()}: ${value.error}`])
        const r = value.rules ?? {}
        const e = value.effective ?? {}
        return text([
          `${value.exists ? '已存在' : '尚未创建'} ${value.path}`,
          `锁定短语 ${r.protectedPhrases?.length ?? 0}：${(r.protectedPhrases ?? []).slice(0, 12).join('、') || '（无）'}`,
          `禁用词 ${r.forbiddenKeywords?.length ?? 0}：${(r.forbiddenKeywords ?? []).slice(0, 12).join('、') || '（无）'}`,
          `本工作区覆盖：minRetention=${r.minRetention ?? '沿用 patch'} · formulaIsolation=${r.formulaIsolation ?? '沿用 patch'} · retry=${r.retry ?? '沿用 patch'}`,
          `实际生效：保留率 ≥ ${Math.round((e.minRetention ?? 0) * 100)}%、公式隔离 ${e.formulaIsolation ? '开' : '关'}、锁定 ${e.protectedPhrases?.length ?? 0} 条、禁用 ${e.forbiddenKeywords?.length ?? 0} 条`,
          value.action === 'add' && value.added ? `新增：${[...value.added.phrases, ...value.added.forbidden].join('、') || '无（已存在或太短）'}` : '',
          value.action === 'drop' && value.removed ? `删除：${[...value.removed.phrases, ...value.removed.forbidden].join('、') || '无'}` : '',
          value.action === 'reset' ? '规则已清空，回到 patch 配置。' : '',
        ])
      },
    },
    async execute(args, exec) {
      const action = String(args?.action ?? 'show')
      const where = await workspaceOf(ctx, exec)
      if (where.error !== undefined) return { action, error: where.error }
      const loaded = await loadRules(where.cwd)
      let rules = loaded.rules
      let added
      let removed
      if (action === 'add') {
        const out = addRules(rules, { phrases: args?.phrases, forbidden: args?.forbidden })
        rules = setThresholds(out.rules, {
          ...(args?.minRetention === undefined ? {} : { minRetention: args.minRetention }),
          ...(args?.formulaIsolation === undefined ? {} : { formulaIsolation: args.formulaIsolation }),
          ...(args?.retry === undefined ? {} : { retry: args.retry }),
        })
        added = out.added
      } else if (action === 'drop') {
        const out = dropRules(rules, { phrases: args?.phrases, forbidden: args?.forbidden })
        rules = out.rules
        removed = out.removed
      } else if (action === 'set') {
        rules = setThresholds(rules, {
          ...(args?.minRetention === undefined ? {} : { minRetention: args.minRetention }),
          ...(args?.formulaIsolation === undefined ? {} : { formulaIsolation: args.formulaIsolation }),
          ...(args?.retry === undefined ? {} : { retry: args.retry }),
        })
      } else if (action === 'reset') {
        rules = setThresholds(rules, { clear: true })
      }
      const saved = action === 'show' ? { ok: true, path: loaded.path } : await saveRules(where.cwd, rules)
      const effective = mergeRules(config, rules)
      record('guard', { action, phrases: rules.protectedPhrases.length, forbidden: rules.forbiddenKeywords.length, saved: saved.ok })
      return {
        action,
        path: saved.path ?? RULES_RELATIVE,
        exists: action === 'show' ? loaded.exists : true,
        rules,
        effective,
        ...(added === undefined ? {} : { added }),
        ...(removed === undefined ? {} : { removed }),
        saved: saved.ok === true,
        ...(saved.error === undefined ? {} : { error: saved.error }),
      }
    },
  }
}

/** Structural template checker. */
function templateTool(config, ctx) {
  return {
    name: 'polish_template',
    description: 'Validate the manuscript skeleton against a template (cumcm 国赛 / mcm 美赛 / journal IMRaD, or a caller-supplied sequence): required sections present, their relative order against the template, duplicated titles, continuous chapter numbering, missing numbers, skipped heading levels, sections with no real content, and whether the abstract sits at the front. Reports issues with line numbers and a fix note; it never moves or renames a heading. Run it before polish_rubric — structure first, then scoring points.',
    parameters: {
      text: { type: 'string', description: 'Source text (use file for a whole document).' },
      file: { type: 'string', description: 'Path relative to the session working directory.' },
      format: { type: 'string', enum: ['tex', 'typ', 'md', 'txt'], description: 'Override format detection.' },
      template: { type: 'string', enum: TEMPLATE_IDS, description: `Built-in profile; default cumcm. Available: ${Object.values(TEMPLATES).map(row => row.label).join(' / ')}.` },
      sections: {
        type: 'array',
        description: 'Custom expected outline; overrides the built-in profile.',
        items: {
          type: 'object', additionalProperties: false,
          properties: {
            key: { type: 'string', description: 'Stable id for this slot.' },
            title: { type: 'string', description: 'Human label.' },
            patterns: { type: 'array', items: { type: 'string' }, description: 'Regex strings matched against headings.' },
            required: { type: 'boolean', description: 'Absence is an error; default true.' },
            first: { type: 'boolean', description: 'Must appear near the top.' },
          },
        },
      },
      minSectionWords: { type: 'integer', description: 'Sections shorter than this many characters count as empty_section (default 20); .polishrc limits.minSectionWords also sets it.' },
      requireSections: { type: 'object', additionalProperties: true, description: 'Call-level override of .polishrc sections.require: { slotKey: true|false }. Existing template slots can be promoted or demoted; an unknown name set to true becomes a new required slot matched literally (order-free).' },
      tolerateEmpty: { type: 'array', items: { type: 'string' }, description: 'Call-level override of .polishrc sections.tolerateEmpty: slot keys or titles allowed to be empty without an empty_section issue.' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          verdict: { type: 'string', enum: ['pass', 'warn', 'risk', 'empty'] },
          template: { type: 'string' },
          templateLabel: { type: 'string' },
          source: { type: 'string' },
          format: { type: 'string' },
          stats: { type: 'object', additionalProperties: true },
          outline: { type: 'array', items: { type: 'object', additionalProperties: true } },
          issues: { type: 'array', items: { type: 'object', additionalProperties: true } },
          missing: { type: 'array', items: { type: 'object', additionalProperties: true } },
          note: { type: 'string' },
          error: { type: 'string' },
          ...RC_RECEIPT_PROPS,
        },
      },
      render: (_args, value) => {
        if (value.error !== undefined) return text([`TEMPLATE: ${value.error}`])
        return text([
          `${value.verdict.toUpperCase()} — ${value.templateLabel} · ${value.source}`,
          `标题 ${value.stats.headings} · 模板槽 ${value.stats.expected} · 命中 ${value.stats.matched} · 模板外 ${value.stats.offTemplate} · 高危 ${value.stats.high}`,
          ...value.outline.map(row => `[${row.order}] 行${row.line} L${row.level}${row.number ? ` #${row.number}` : ''} ${row.title}${row.templateTitle ? ` → ${row.templateTitle}` : ' → （模板外）'} · ${row.words}字`),
          ...value.issues.map(row => `${row.severity === 'high' ? '‼' : row.severity === 'medium' ? '⚠' : '·'} ${row.where} [${row.kind}] ${row.detail} → ${row.fix}`),
          value.note,
        ])
      },
    },
    async execute(args, exec) {
      const rc = await projectConfig(ctx, exec)
      const rcEff = rc.merged?.effective ?? {}
      const loaded = await loadSource(ctx, args, exec, 'TEMPLATE')
      if (loaded.error !== undefined) return { verdict: 'empty', error: loaded.error, stats: {}, outline: [], issues: [], missing: [], template: args?.template ?? 'cumcm', templateLabel: '', source: '', format: loaded.format ?? 'tex', note: '', ...configReceipt(rc) }
      const argFloor = Number(args?.minSectionWords)
      const rcTemplate = templateOptionsFrom(rcEff)
      const argRequire = args?.requireSections && typeof args.requireSections === 'object' && !Array.isArray(args.requireSections) ? args.requireSections : null
      const argTolerate = Array.isArray(args?.tolerateEmpty) ? args.tolerateEmpty : null
      const out = checkTemplate(loaded.raw, {
        template: args?.template,
        format: loaded.format,
        ...rcTemplate,
        ...(Number.isFinite(argFloor) && argFloor > 0 ? { minSectionWords: Math.floor(argFloor) } : {}),
        ...(argRequire ? { require: { ...(rcTemplate.require ?? {}), ...argRequire } } : {}),
        ...(argTolerate && argTolerate.length > 0 ? { tolerateEmpty: argTolerate } : {}),
        ...(Array.isArray(args?.sections) && args.sections.length > 0 ? { sequence: args.sections } : {}),
      })
      record('template', { source: loaded.source, verdict: out.verdict, issues: out.issues.length, missing: out.missing.length })
      return { ...out, source: loaded.source, format: loaded.format, ...configReceipt(rc) }
    },
  }
}

/** Batch polishing queue. */
function queueTool(config, ctx, llm) {
  return {
    name: 'polish_queue',
    description: 'Queue several manuscripts and let the pipeline work through them in the background instead of blocking the conversation: enqueue files, poll the task list (queued / running / done / failed / cancelled / interrupted, with per-task artifact and token summary), cancel a pending or running task at its next paragraph boundary, and clear finished rows. State persists to .dsh-paper-polish/queue.json so progress survives a restart, and a row left running by a crash is reported as interrupted rather than silently kept. Tasks run one at a time to keep token spend predictable.',
    parameters: {
      action: { type: 'string', required: true, enum: ['list', 'enqueue', 'cancel', 'clear', 'retry'], description: 'What to do.' },
      files: { type: 'array', items: { type: 'string' }, description: 'For enqueue: manuscript paths relative to the working directory.' },
      id: { type: 'string', description: 'For cancel/retry: task id.' },
      mode: { type: 'string', enum: Object.keys(MODES), description: 'For enqueue: rewrite mode per paper.' },
      target: { type: 'string', enum: ['auto', 'zh', 'en'], description: 'For enqueue: output language.' },
      preset: { type: 'string', enum: PRESET_IDS, description: 'For enqueue: venue contract.' },
      maxUnits: { type: 'integer', description: 'For enqueue: paragraph budget per paper.' },
      maxTasks: { type: 'integer', description: 'Queue depth limit; default 40.' },
      all: { type: 'boolean', description: 'For clear: also drop queued/running rows.' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          action: { type: 'string' },
          status: { type: 'string' },
          tasks: { type: 'array', items: { type: 'object', additionalProperties: true } },
          counts: { type: 'object', additionalProperties: true },
          progress: { type: 'object', additionalProperties: true },
          running: { type: 'array', items: { type: 'string' } },
          queued: { type: 'array', items: { type: 'object', additionalProperties: true } },
          removed: { type: 'integer' },
          remaining: { type: 'integer' },
          error: { type: 'string' },
          hint: { type: 'string' },
        },
      },
      render: (_args, value) => {
        if (value.error !== undefined) return text([`QUEUE ${String(value.action).toUpperCase()}: ${value.error}`, value.hint ? `→ ${value.hint}` : ''])
        const mark = { queued: '·', running: '▶', done: '✓', failed: '✗', cancelled: '⊘', interrupted: '⚠', skipped: '-' }
        return text([
          `QUEUE ${value.action} — 共 ${value.progress?.total ?? 0} · 完成 ${value.progress?.finished ?? 0} · 待处理 ${value.progress?.pending ?? 0}`,
          `计数：${Object.entries(value.counts ?? {}).filter(([, n]) => n > 0).map(([state, n]) => `${state}×${n}`).join(' ') || '（空）'}`,
          ...(value.tasks ?? []).slice(0, 25).map(row => `${mark[row.status] ?? '·'} ${row.id} ${row.file} [${row.status}]${row.result?.rewritten !== undefined ? ` 改写 ${row.result.rewritten}/${row.result.processed}` : ''}${row.result?.skipped ? ` 跳过 ${row.result.skipped}${row.result.overBudget ? `（预算用尽 ${row.result.overBudget}）` : ''}` : ''}${row.result?.artifacts !== undefined ? ` 产物 ${row.result.artifacts}` : ''}${row.result?.calls !== undefined ? ` ${row.result.calls} 次调用` : ''}${row.error ? ` · ${row.error.slice(0, 80)}` : ''}`),
          (value.tasks ?? []).length > 25 ? `… ${value.tasks.length - 25} 条未列出` : '',
          value.queued?.length ? `已入队 ${value.queued.length} 个：${value.queued.map(row => row.file).join('、')}` : '',
          value.removed !== undefined ? `清理 ${value.removed} 条，余 ${value.remaining}` : '',
          (value.tasks ?? []).some(row => row.status === 'queued' || row.status === 'running') ? '后台继续推进中，稍后用 action=list 查进度。' : '',
        ])
      },
    },
    async execute(args, exec) {
      const action = String(args?.action ?? 'list')
      const where = await workspaceOf(ctx, exec)
      if (where.error !== undefined) return { action, status: 'error', error: where.error, tasks: [], counts: {}, progress: {} }
      if (action === 'enqueue') {
        const requested = (Array.isArray(args?.files) ? args.files : []).map(file => String(file))
        const docxFiles = requested.filter(file => isDocxName(file))
        if (docxFiles.length > 0) {
          const after = await inspectQueue(where.cwd)
          return {
            action, status: 'error', ...after,
            error: `polish_queue 不接受 .docx/.docm：${docxFiles.join('、')}；后台流水线会把抽取出的文本写成假 Word 文件`,
            hint: '先用 docx-bridge export 导出 Markdown 镜像，把镜像排入队列，回填时再 apply-pipeline',
          }
        }
        const eff = withPreset(config, args?.preset)
        // Snapshot the project rules at enqueue time: the background runner reuses
        // these opts (including retry), so the queued job sees the same terminology
        // and default output language the caller saw.
        const rcQueued = await projectConfig(ctx, exec)
        const rcQueuedEff = rcQueued.merged?.effective ?? {}
        const opts = {
          ...(args?.mode === undefined ? {} : { mode: args.mode }),
          ...(args?.target === undefined
            ? (rcQueuedEff.language === 'zh' || rcQueuedEff.language === 'en' ? { target: rcQueuedEff.language } : {})
            : { target: args.target }),
          ...(args?.maxUnits === undefined ? {} : { maxUnits: args.maxUnits }),
          ...(Array.isArray(rcQueuedEff.glossary) && rcQueuedEff.glossary.length > 0 ? { projectGlossary: rcQueuedEff.glossary } : {}),
        }
        const out = await enqueue({ llm, cwd: where.cwd, cfg: eff }, {
          files: args?.files ?? [],
          ...(Object.keys(opts).length > 0 ? { opts } : {}),
          maxTasks: args?.maxTasks,
        })
        record('queue', { action, queued: out.queued?.length ?? 0, error: out.error })
        const after = await inspectQueue(where.cwd)
        return {
          action,
          status: out.ok ? 'started' : 'error',
          queued: out.queued ?? [],
          ...after,
          ...(out.error === undefined ? {} : { error: out.error, hint: out.hint ?? '确认文件在工作区内，或先 list 看现有队列' }),
        }
      }
      if (action === 'cancel') {
        const out = await cancelTask(where.cwd, String(args?.id ?? ''))
        record('queue', { action, cancelled: out.ok })
        if (!out.ok) return { action, status: 'error', error: out.error, tasks: [], counts: {}, progress: {} }
      }
      if (action === 'clear') {
        const out = await clearQueue(where.cwd, { all: args?.all === true })
        record('queue', { action, removed: out.removed })
        const view = await inspectQueue(where.cwd)
        return { action, status: 'ok', removed: out.removed, remaining: out.remaining, ...view }
      }
      if (action === 'retry') {
        const view = await inspectQueue(where.cwd)
        const task = view.tasks.find(row => row.id === String(args?.id ?? ''))
        if (task === undefined) return { action, status: 'error', error: `找不到任务 ${args?.id ?? ''}`, ...view }
        const out = await enqueue({ llm, cwd: where.cwd, cfg: withPreset(config, task.opts?.preset) }, { files: [task.file], ...(task.opts === undefined ? {} : { opts: task.opts }) })
        record('queue', { action, retried: task.id })
        return { action, status: out.ok ? 'started' : 'error', queued: out.queued ?? [], ...view, ...(out.error === undefined ? {} : { error: out.error, hint: out.hint }) }
      }
      const view = await inspectQueue(where.cwd)
      record('queue', { action: 'list', tasks: view.tasks.length })
      return { action: 'list', status: 'ok', ...view }
    },
  }
}

/**
 * Measure one round for both the tool and the dashboard panel. Reads the manuscript
 * from disk (no agent context required), runs the deterministic scanners, and folds
 * in the live counters. It never calls a model, so the panel can re-run it freely.
 * @param {string} cwd - workspace root.
 * @param {object} config - resolved plugin config.
 * @param {{ file?: string, text?: string, format?: string, template?: string, runScans?: boolean }} [options] - what to measure.
 * @returns {Promise<{ data?: object, error?: string }>} structured audit or the failure.
 */
async function collectRoundAudit(cwd, config, options = {}) {
  const runScans = options.runScans !== false
  let loaded = { raw: '', source: '(未指定)', format: 'tex' }
  if (typeof options.text === 'string' && options.text.length > 0) {
    const label = options.label ?? '(inline)'
    loaded = { raw: options.text, source: label, format: options.format ?? detectFormat(label) }
  } else if (typeof options.file === 'string' && options.file.length > 0) {
    const located = insideWorkspace(cwd, options.file)
    if (located.error !== undefined) return { error: located.error }
    try {
      const found = await readLocatedSource(located, options.file, options.format)
      if (found.error !== undefined) return { error: found.error }
      loaded = found
    } catch (error) {
      return { error: `读取 ${options.file} 失败：${String(error?.message ?? error)}` }
    }
  }
  const scan = runScans && loaded.raw.length > 0
  // `config.preset` is a style preset (general/academic/...), not a rubric or
  // section-template id. Never leak it into the deterministic scanners.
  const rubricId = RUBRIC_IDS.includes(options.template) ? options.template : 'cumcm'
  const templateId = TEMPLATE_IDS.includes(options.template) ? options.template : rubricId
  // The board and the audit report must measure under the same project rulebook
  // as the standalone tools. Reading `.polishrc` here is one small file read and
  // keeps a disabled family / custom vocabulary from reappearing on the panel.
  let rcEff = {}
  try {
    const foundRc = await findRc(cwd)
    if (foundRc.found) {
      const parsedRc = parseRc(foundRc.raw)
      if (parsedRc.value) rcEff = mergeRc({ rc: { ...normalizeRc(parsedRc.value), path: foundRc.path } }).effective
    }
  } catch {
    rcEff = {}
  }
  const rcOpts = rcDetectorOptions(rcEff)
  const math = scan ? inspectMath(loaded.raw, { format: loaded.format }) : undefined
  const refsResult = scan ? checkRefs(loaded.raw, { format: loaded.format, files: await listWorkspaceFiles(cwd) }) : undefined
  const trace = scan ? traceScore(loaded.raw, { format: loaded.format, ...rcOpts.trace }) : undefined
  const lint = scan ? lintText(loaded.raw, { format: loaded.format, limit: 10, ...lintOptionsFrom(rcEff, {}) }) : undefined
  const templateCheck = scan ? checkTemplate(loaded.raw, { template: templateId, format: loaded.format, ...templateOptionsFrom(rcEff) }) : undefined
  const grammarCheck = scan ? checkGrammar(loaded.raw, { limit: 10 }) : undefined
  const rubric = scan ? auditRubric(loaded.raw, { template: rubricId, format: loaded.format, mathReport: math, ...rubricOptionsFrom(rcEff) }) : undefined
  // The board already measured every gate except template/grammar; hand those
  // results to preflight instead of scanning the same manuscript twice.
  const preflight = scan ? runPreflight(loaded.raw, {
    format: loaded.format,
    template: templateId,
    precomputed: { lint, refs: refsResult, math, template: templateCheck, rubric, trace, grammar: grammarCheck },
  }) : undefined
  // Human-voice measurement is local and deterministic, so the board and the report can
  // carry it without spending a token.
  // `trace` was just measured with the same rc options the humanize probe would use,
  // so hand it over instead of scanning the manuscript a second time.
  const voice = scan ? assess(loaded.raw, { ...rcOpts.humanize, ...(trace === undefined ? {} : { precomputed: { trace } }) }) : undefined
  const glossaryDoc = withRcGlossary((await loadGlossary(cwd)).doc, rcEff)
  const violations = loaded.raw.length > 0 ? auditText(loaded.raw, glossaryDoc).violations.length : 0
  const rulesFile = (await loadRules(cwd)).rules
  // Show what is actually enforced, not the raw file: the patch floor and the
  // profile's protected-phrase list are part of the effective rule set.
  const rules = mergeRules(config, rulesFile)
  const spend = spendNow()
  const data = collectAudit({
    source: loaded.source,
    format: loaded.format,
    template: rubricId,
    spend,
    cache: cacheStats(),
    cacheTop: cacheTop(6),
    totals: totals(),
    jobs: recent(),
    // The audit contract wants the preset table and the decision log as separate fields.
    // Passing routingLog() here made the board render log rows as if they were presets.
    routing: { table: routingTable(config), labels: UNIT_LABELS, log: routingLog() },
    fallbacks: fallbackLog(),
    terms: termLog(),
    guards: guardStats(),
    rules,
    glossary: { entries: glossaryDoc.entries.length, conflicts: findConflicts(glossaryDoc).length, violations },
    ...(math === undefined ? {} : { math }),
    ...(refsResult === undefined ? {} : { refs: refsResult }),
    ...(trace === undefined ? {} : { trace }),
    ...(lint === undefined ? {} : { lint }),
    ...(preflight === undefined ? {} : { preflight }),
    ...(rubric === undefined ? {} : { rubric }),
    ...(voice === undefined ? {} : { humanize: voice }),
    durationMs: spend.ms > 0 ? spend.ms : undefined,
  })
  return { data }
}

/** Last audit snapshot, so the dashboard does not re-scan on every poll. */
let reportCache = { cwd: '', data: null, at: 0, error: '' }

/** Reuse the snapshot for this long before re-measuring. */
const REPORT_TTL_MS = 45_000

/** Re-measure this often while the queue still has work in flight. */
const REPORT_LIVE_TTL_MS = 3_000

/** Queue signature at the last dashboard poll, so a status change re-measures at once. */
let lastQueueSig = ''

/**
 * Get the panel's audit snapshot, refreshing it when stale.
 * @param {string} cwd - workspace root.
 * @param {object} config - resolved plugin config.
 * @param {{ force?: boolean, file?: string, ttl?: number }} [options] - bypass the cache, name a manuscript, shorten the stale window.
 * @returns {Promise<{ data: object|null, generatedAt: string, ageMs: number, fromCache: boolean, nextRefreshMs: number, error?: string }>} the snapshot.
 */
async function panelReport(cwd, config, options = {}) {
  const ttl = Number.isFinite(options.ttl) && options.ttl > 0 ? options.ttl : REPORT_TTL_MS
  const ageMs = Date.now() - reportCache.at
  if (!options.force && reportCache.cwd === cwd && reportCache.data !== null && ageMs < ttl) {
    return {
      data: reportCache.data,
      generatedAt: reportCache.data.generatedAt ?? '',
      ageMs,
      fromCache: true,
      nextRefreshMs: Math.max(0, ttl - ageMs),
      ...(reportCache.error === '' ? {} : { error: reportCache.error }),
    }
  }
  const file = options.file ?? lastSource() ?? ''
  const out = await collectRoundAudit(cwd, config, { ...(file.length > 0 ? { file } : {}) })
  reportCache = { cwd, data: out.data ?? null, at: Date.now(), error: out.error ?? '' }
  return {
    data: out.data ?? null,
    generatedAt: out.data?.generatedAt ?? '',
    ageMs: 0,
    fromCache: false,
    nextRefreshMs: ttl,
    ...(out.error === undefined ? {} : { error: out.error }),
  }
}

/**
 * Answer the plugin's own dashboard requests (same-origin, local GUI only).
 * Read-only status plus cache invalidation: no manuscript content is served and
 * no state a user has not already produced is touched.
 * @param {object} ctx - host context.
 * @param {object} config - resolved config.
 * @returns {(req: object, res: object) => Promise<void>} the handler.
 */
function dashboardHandler(ctx, config) {
  return async (req, res) => {
    const path = String(req.url ?? '').split('?')[0].replace(/\/+$/, '')
    const method = String(req.method ?? 'GET').toUpperCase()
    if (method === 'GET' && path === '/paper-polish/api/dashboard') {
      let cloud
      try {
        cloud = await cloudStatus(ctx.llm, config, false)
      } catch (error) {
        cloud = { providers: [], models: [], selected: [], error: String(error?.message ?? error) }
      }
      const cwd = lastWorkspace()
      let rules = null
      let effective = null
      let queue = null
      let report = null
      if (cwd !== undefined) {
        try {
          rules = (await loadRules(cwd)).rules
          effective = mergeRules(config, rules)
          const view = await inspectQueue(cwd)
          queue = { counts: view.counts, running: view.running, progress: view.progress, tasks: view.tasks.slice(0, 12) }
        } catch {
          // the panel still reports everything that did load
        }
        // A queue status change re-measures at once; while work is in flight the stale
        // window shrinks so paragraph progress reaches the board within seconds.
        const active = (queue?.running ?? []).length > 0 || (queue?.counts?.queued ?? 0) > 0
        const sig = (queue?.tasks ?? []).map(task => `${task.id}:${task.status}`).join('|')
        const changed = sig !== lastQueueSig
        lastQueueSig = sig
        // A queue in flight names its own manuscript, so the board measures what is
        // actually being polished even in a fresh session that never opened a file.
        const hint = lastSource()
          ?? (queue?.tasks ?? []).find(task => task.status === 'running')?.file
          ?? (queue?.tasks ?? []).find(task => typeof task.file === 'string' && task.file.length > 0)?.file
        try {
          const snap = await panelReport(cwd, config, {
            ttl: active ? REPORT_LIVE_TTL_MS : REPORT_TTL_MS,
            force: changed,
            ...(typeof hint === 'string' && hint.length > 0 ? { file: hint } : {}),
          })
          report = { ...snap, live: active }
        } catch {
          report = null
        }
      }
      writeJson(res, 200, {
        ok: true,
        preset: config.preset,
        presetLabel: config.presetLabel,
        styleNote: config.styleNote,
        thresholds: {
          maxSentenceWords: config.maxSentenceWords,
          maxSentenceChars: config.maxSentenceChars,
          maxChangeRatio: config.maxChangeRatio,
          minRetention: config.guard.minRetention,
        },
        guard: {
          minRetention: config.guard.minRetention,
          formulaIsolation: config.guard.formulaIsolation,
          retry: config.guard.retry,
          protectedPhrases: config.guard.protectedPhrases,
        },
        routing: {
          table: routingTable(config),
          labels: UNIT_LABELS,
          log: routingLog(),
        },
        fallbacks: fallbackLog(),
        cache: cacheStats(),
        cacheTop: cacheTop(5).map(row => ({ namespace: row.namespace, hits: row.hits, bytes: row.bytes, ageMs: row.ageMs })),
        guards: guardStats(),
        terms: termLog().slice(0, 6),
        workspace: cwd ?? null,
        rules,
        effective,
        queue,
        report,
        cloud,
        jobs: recent(),
        totals: totals(),
      })
      return
    }
    if (method === 'POST' && path === '/paper-polish/api/refresh') {
      forgetCatalog()
      writeJson(res, 200, { ok: true })
      return
    }
    if (method === 'POST' && path === '/paper-polish/api/reset') {
      reset()
      writeJson(res, 200, { ok: true })
      return
    }
    if (method === 'POST' && path === '/paper-polish/api/cache-clear') {
      const cleared = cacheClear()
      forgetCatalog()
      writeJson(res, 200, { ok: true, cleared: cleared.cleared })
      return
    }
    if (method === 'POST' && path === '/paper-polish/api/report') {
      const target = lastWorkspace()
      if (target === undefined) {
        writeJson(res, 400, { ok: false, error: '本实例还没有工作区：先在对话里跑一次 polish_pipeline、polish_apply 或 polish_audit' })
        return
      }
      try {
        const body = await readJsonBody(req)
        const file = typeof body?.file === 'string' && body.file.length > 0 ? body.file : undefined
        const out = await panelReport(target, config, { force: true, ...(file === undefined ? {} : { file }) })
        if (out.error !== undefined) {
          writeJson(res, 400, { ok: false, error: out.error })
          return
        }
        writeJson(res, 200, { ok: true, generatedAt: out.generatedAt, data: out.data })
      } catch (error) {
        writeJson(res, 400, { ok: false, error: String(error?.message ?? error) })
      }
      return
    }
    if (method === 'POST' && path === '/paper-polish/api/rules') {
      const target = lastWorkspace()
      if (target === undefined) {
        writeJson(res, 400, { ok: false, error: '本实例还没有工作区：先在对话里跑一次 polish_guard 或 polish_apply' })
        return
      }
      try {
        const body = await readJsonBody(req)
        const loaded = await loadRules(target)
        let rules = loaded.rules
        if (body.reset === true) rules = setThresholds(rules, { clear: true })
        if (body.add !== undefined) rules = addRules(rules, body.add).rules
        if (body.drop !== undefined) rules = dropRules(rules, body.drop).rules
        if (body.set !== undefined) rules = setThresholds(rules, body.set)
        const saved = await saveRules(target, rules)
        writeJson(res, saved.ok ? 200 : 500, {
          ok: saved.ok, rules, path: saved.path, effective: mergeRules(config, rules),
          ...(saved.error === undefined ? {} : { error: saved.error }),
        })
      } catch (error) {
        writeJson(res, 400, { ok: false, error: String(error?.message ?? error) })
      }
      return
    }
    writeJson(res, 404, { ok: false, error: 'unknown paper-polish api method' })
  }
}

/** JSON response helper. */
function writeJson(res, status, body) {  const payload = JSON.stringify(body)
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(payload)
}

/** Read a bounded JSON request body from the plugin's own same-origin route. */
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    if (typeof req.on !== 'function') {
      resolve({})
      return
    }
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > 65_536) {
        reject(new Error('请求体过大（>64KB）'))
        req.destroy?.()
        return
      }
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
    })
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({})
        return
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        resolve(parsed !== null && typeof parsed === 'object' ? parsed : {})
      } catch (error) {
        reject(new Error(`请求体不是合法 JSON：${String(error?.message ?? error)}`))
      }
    })
    req.on('error', reject)
  })
}

/** Pull every \caption{…} body out of a LaTeX source, brace-matched. */
function captionBodies(text) {
  const out = []
  const s = String(text ?? '')
  for (let i = s.indexOf('\\caption'); i >= 0; i = s.indexOf('\\caption', i + 1)) {
    let j = i + '\\caption'.length
    while (j < s.length && /\s/.test(s[j])) j += 1
    if (s[j] !== '{') continue
    let depth = 0
    const start = j
    for (; j < s.length; j += 1) {
      if (s[j] === '{') depth += 1
      else if (s[j] === '}') { depth -= 1; if (depth === 0) break }
    }
    out.push(s.slice(start + 1, j))
    i = j
  }
  return out
}

/** Deterministic pre-delivery writing lint (zero-token, offline, read-only). */
function lintTool(config, ctx) {
  return {
    name: 'polish_lint',
    description: '机器化写作 lint：交付前跑一遍，确定性挑出格式/转义/全角标点/多余空格/引用格式/无数据强断词/GPT 句式/AI 味的硬伤，输出 PASS/WARN/FAIL + findings + todos。纯本地零 token、不联网、绝不改原文。tex 才查裸 % _ & #（且已屏蔽 $...$ 公式内合法字符，不误报）；中文全角标点不会被当成"拉丁混全角"。另按 TeXtidote 的 sh:* 规则查 LaTeX 结构：章节标题首字母大小写与句末标点、题注是否以句点结尾、\\cite/\\ref 前后间距、Figure 3/表 1 这类硬编码编号（应改 \\ref）、\\includegraphics 绝对路径、\\newpage 硬分页、堆叠标题与层级跳级、单子节、章节正文不足 100 词（shortSectionWords 可调）；英文另查被动语态占比（passiveLimit 可调，默认 35%，≥8 句才判）、不可比形容词（very unique）与冗余缩写（PIN number）。判定遵循"信号≠证据、看共现"：GPT 分或 hedge 单独最多 warn，≥2 项软信号叠加或有机械硬伤才 fail。LLM 必须按 FAIL 的 todos 逐条修。传 .docx/.docm 时只读抽取正文体检，不改写 Word 文件。',
    parameters: {
      file: { type: 'string', description: 'Manuscript path relative to the working directory.' },
      text: { type: 'string', description: 'Inline source instead of a file.' },
      format: { type: 'string', enum: ['tex', 'typ', 'md', 'txt'], description: 'Override format detection; tex/typ enable LaTeX-escape checks.' },
      gptLimit: { type: 'integer', description: 'Cap on GPT rows fed to gptSignature; default 45.' },
      hedgingLimit: { type: 'integer', description: 'Allowed un-backed strong claims before a hedge soft-signal fires; default 2.' },
      passiveLimit: { type: 'number', description: 'Passive-voice sentence ratio that triggers the advisory passive_density finding; default 0.35 (needs >=8 sentences).' },
      shortSectionWords: { type: 'integer', description: 'Sections whose body is shorter than this many words are reported as section_short; default 100 (TeXtidote sh:seclen). .polishrc limits.shortSectionWords also sets it.' },
      limit: { type: 'integer', description: 'Max findings returned; default 80.' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          verdict: { type: 'string', enum: ['pass', 'warn', 'fail'] },
          lang: { type: 'string', enum: ['en', 'zh', 'mixed', 'unknown'] },
          stats: { type: 'object', additionalProperties: true },
          findings: { type: 'array', items: {
            type: 'object', additionalProperties: false,
            properties: {
              id: { type: 'string' },
              severity: { type: 'string', enum: ['fail', 'warn', 'info'] },
              line: { type: 'integer' },
              excerpt: { type: 'string' },
              message: { type: 'string' },
              fix: { type: 'string' },
            },
          } },
          omitted: { type: 'integer' },
          todos: { type: 'array', items: { type: 'string' } },
          note: { type: 'string' },
          source: { type: 'string' },
          format: { type: 'string' },
          ...RC_RECEIPT_PROPS,
          error: { type: 'string' },
        },
      },
      render: (_a, v) => {
        if (v.error !== undefined && v.error !== '') return text([`LINT: ${v.error}`])
        const st = v.stats ?? {}
        const f = st.findings ?? {}
        const badge = { pass: '✓ PASS', warn: '⚠ WARN', fail: '‼ FAIL' }[v.verdict] ?? v.verdict
        const mark = { fail: '‼', warn: '⚠', info: '·' }
        return text([
          `${badge} — 写作 lint（${v.lang}）· ${v.source ?? ''}`,
          `句 ${st.sentences ?? 0} · 词 ${st.words ?? 0} · FAIL ${f.fail ?? 0} / WARN ${f.warn ?? 0} / INFO ${f.info ?? 0}`,
          `LaTeX未转义 ${st.latexUnescaped ?? 0} · 全角混拉丁 ${st.fullwidthInLatin ?? 0} · 双空格 ${st.doubleSpace ?? 0} · 引用粘连 ${st.citationGlue ?? 0} · 结构 ${st.structureIssues ?? 0} · 风格 ${st.styleIssues ?? 0} · 无数据强断 ${st.hedgeNoData ?? 0} · GPT句式 ${st.gptScore ?? 0}${st.readingGrade !== undefined ? ` · 可读年级 ${st.readingGrade}` : ''}`,
          ...(v.findings ?? []).slice(0, 30).map(x => `  ${mark[x.severity] ?? '·'} ${x.line ? `行${x.line} ` : ''}[${x.id}] ${x.message}${x.fix ? ` → ${x.fix}` : ''}`),
          v.omitted ? `… 另有 ${v.omitted} 条未列出` : '',
          (v.todos ?? []).length ? `修复清单（FAIL）:\n${v.todos.map((t, i) => `  ${i + 1}. ${t}`).join('\n')}` : '无需强制修复。',
          v.note,
        ])
      },
    },
    async execute(args, exec) {
      const loaded = await loadSource(ctx, args, exec, 'LINT')
      if (loaded.error !== undefined) {
        return {
          ok: false, verdict: 'pass', lang: 'unknown', stats: {}, findings: [], todos: [],
          note: '', source: String(args?.file ?? '(inline)'), format: loaded.format ?? 'tex', error: loaded.error,
        }
      }
      const format = loaded.format ?? 'tex'
      const rc = await projectConfig(ctx, exec)
      const eff = rc.merged?.effective ?? {}
      const out = lintText(loaded.raw, {
        format,
        ...lintOptionsFrom(eff, args),
        limit: args?.limit ?? 80,
      })
      return {
        ...out, source: loaded.source || '(inline)', format, error: '',
        ...configReceipt(rc),
      }
    },
  }
}

/** Figure/table caption drafting (cloud) + deterministic linting. */
function captionTool(config, ctx, llm) {
  return {
    name: 'polish_caption',
    description: 'Draft and check LaTeX figure/table captions. action=echo checks caption↔body integration (every \\caption must be \\ref-referenced from the body and share its topical terms with the prose). action=draft builds a top-conference caption prompt (bold \\textbf{Short Title} lead, 2–4 sentences: what it shows, the takeaway with the number, how to read axes/units/legend, present tense, <80 words for a figure / <60 for a table, (a)(b) subfigure walkthrough, \\cite/\\ref/\\label keys untouched, numbers and units byte-identical, no Markdown bold), sends it through the cloud lane, then lints the result. action=lint only runs the mechanical checks — on args.caption, args.text, or every \\caption{} found in the file. Verdict is fail (Markdown bold/heading/list, empty) > warn (past tense, hollow phrasing, over the cap, missing bold title) > pass (only info: undefined acronyms, table columns/units unexplained, a lone (a), no self-reference). Nothing is written to disk; the original manuscript is never modified.',
    parameters: {
      action: { type: 'string', required: true, enum: ['draft', 'lint', 'echo'], description: 'draft = ask a model then lint; lint = mechanical caption check; echo = caption↔body ref/term integration.' },
      kind: { type: 'string', enum: ['figure', 'table'], description: 'Caption kind; decides the word cap (80 / 60). Default figure.' },
      file: { type: 'string', description: 'LaTeX source to read (for lint: its \\caption{} blocks are all checked).' },
      text: { type: 'string', description: 'Inline caption text, or the source excerpt draft must stay faithful to.' },
      caption: { type: 'string', description: 'For lint: the exact caption string to check (wins over text/file).' },
      subject: { type: 'string', description: 'What the figure/table is about.' },
      method: { type: 'string', description: 'Method/dataset the artifact comes from.' },
      xLabel: { type: 'string', description: 'X-axis meaning.' },
      yLabel: { type: 'string', description: 'Y-axis meaning.' },
      units: { type: 'string', description: 'Units, or for a table the per-column meaning+unit list.' },
      keyNumbers: { type: 'array', items: { type: 'string' }, description: 'Numbers that must appear verbatim.' },
      takeaways: { type: 'array', items: { type: 'string' }, description: 'Conclusions the caption must state.' },
      subfigures: { type: 'array', items: { type: 'string' }, description: 'Panels in order → (a) … (b) …' },
      definedAcronyms: { type: 'array', items: { type: 'string' }, description: 'Acronyms already defined elsewhere in the paper; anything else is listed as info.' },
      maxWords: { type: 'integer', description: 'Override the length cap (default 80 figure / 60 table).' },
      minOverlap: { type: 'number', description: 'For action=echo: minimum caption↔body term overlap (0..1, default 0.12).' },
      lang: { type: 'string', enum: ['en', 'zh'], description: 'Caption language; LaTeX markup stays LaTeX either way.' },
      styleNote: { type: 'string', description: 'Venue contract to obey in wording.' },
      models: { type: 'array', items: { type: 'string' }, description: 'Explicit "provider/model" routes for draft.' },
      variants: { type: 'integer', description: 'Routes to try for draft (1-4); default 2.' },
      format: { type: 'string', description: 'Override format detection for the loaded file.' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          status: { type: 'string' },
          action: { type: 'string' },
          kind: { type: 'string' },
          source: { type: 'string' },
          format: { type: 'string' },
          verdict: { type: 'string' },
          ok: { type: 'boolean' },
          stats: { type: 'object', additionalProperties: true },
          findings: { type: 'array', items: { type: 'object', additionalProperties: true } },
          captions: { type: 'array', items: { type: 'object', additionalProperties: true } },
          caption: { type: 'string' },
          shortTitle: { type: 'string' },
          label: { type: 'string' },
          howToRead: { type: 'string' },
          prompt: { type: 'object', additionalProperties: true },
          routes: { type: 'array', items: { type: 'object', additionalProperties: true } },
          attempts: { type: 'array', items: { type: 'object', additionalProperties: true } },
          warning: { type: 'string' },
          note: { type: 'string' },
          error: { type: 'string' },
          hint: { type: 'string' },
          ...RC_RECEIPT_PROPS,
        },
      },
      render: (_args, value) => {
        if (value.action === 'echo' && (value.error === undefined || value.error === '')) {
          return text([
            `${value.verdict === 'pass' ? '✓ PASS' : '⚠ WARN'} — 题注正文呼应 · ${value.source ?? ''} · caption ${value.stats?.captions ?? 0} · 被引用 ${value.stats?.referenced ?? 0}`,
            ...(value.captions ?? []).map(c => `  #${c.index} 行${c.line} label=${c.label ?? '(无)'} 术语重合 ${c.overlap == null ? '-' : `${Math.round(c.overlap * 100)}%`}`),
            ...(value.findings ?? []).map(f => `  ${f.severity === 'medium' ? '⚠' : '·'} 行${f.line} [${f.id}] ${f.detail} → ${f.fix}`),
            value.note,
          ])
        }
        return text([
        value.error !== undefined && value.error !== '' ? `CAPTION ${String(value.status).toUpperCase()}: ${value.error}` : '',
        (value.error === undefined || value.error === '') ? [
          `CAPTION ${String(value.status).toUpperCase()} · ${value.action} · ${value.kind} · ${value.source ?? '(inline)'}`,
          value.verdict !== undefined ? `verdict=${value.verdict.toUpperCase()} · ${value.stats?.words ?? 0}/${value.stats?.maxWords ?? '-'} words · 加粗标题 ${value.stats?.hasBoldTitle ? 'yes' : 'no'} · 时态 ${JSON.stringify(value.stats?.tenseIssues ?? [])} · 未定义缩写 ${JSON.stringify(value.stats?.undefinedAcronyms ?? [])}` : '',
          ...(value.findings ?? []).map(f => `${f.severity === 'fail' ? '✗' : f.severity === 'warn' ? '!' : '·'} [${f.severity}] ${f.id}: ${f.message}${f.fix ? ` → ${f.fix}` : ''}`),
          value.caption ? `---\n${value.caption}` : '',
          (value.routes ?? []).length > 0 ? `routes: ${value.routes.map(r => `${r.provider}/${r.model}`).join(', ')}` : '',
          (value.attempts ?? []).length > 0 ? `attempts: ${value.attempts.map(a => `${a.route}=${a.verdict ?? a.error}`).join(', ')}` : '',
          (value.captions ?? []).length > 0 ? `\\caption blocks: ${value.captions.map(c => `#${c.index}=${c.verdict}`).join(' ')}` : '',
          value.label ? `建议 \\label{${value.label}} · 短标题 ${value.shortTitle ?? '-'}` : '',
          value.warning ? `⚠ ${value.warning}` : '',
          value.hint ? `→ ${value.hint}` : '',
        ].filter(Boolean).join('\n') : '',
        ])
      }
    },
    async execute(args, exec) {
      const rc = await projectConfig(ctx, exec)
      const captionCfg = captionOptionsFrom(rc.merged?.effective ?? {})
      const receipt = configReceipt(rc)
      const done = value => ({ ...value, ...receipt })
      const argMax = Number(args?.maxWords)
      const maxWords = Number.isFinite(argMax) && argMax > 0 ? Math.trunc(argMax) : captionCfg.maxWords
      const kind = args?.kind === 'table' ? 'table' : 'figure'
      const defined = Array.isArray(args?.definedAcronyms) ? args.definedAcronyms : []
      const lintOpts = { kind, ...(maxWords !== undefined ? { maxWords } : {}), definedAcronyms: defined }
      const loaded = await loadSource(ctx, args, exec, 'CAPTION')
      const base = { action: String(args?.action ?? 'lint'), kind, source: loaded.source ?? '(inline)', format: loaded.format ?? 'txt' }
      if (loaded.error !== undefined && String(args?.caption ?? args?.text ?? '').trim().length === 0) {
        return done({ ...base, status: 'error', ok: false, error: loaded.error, findings: [], stats: {} })
      }
      const raw = loaded.raw ?? ''

      if (args?.action === 'echo') {
        const minOverlap = args?.minOverlap ?? captionCfg.minOverlap
        const out = captionRefEcho(raw, { minOverlap })
        return done({ ...base, action: 'echo', status: 'ok', ok: out.verdict === 'pass', ...out })
      }

      if (args?.action !== 'draft') {
        const one = String(args?.caption ?? args?.text ?? '')
        if (one.trim().length > 0) {
          const out = lintCaption(one, lintOpts)
          return done({ ...base, action: 'lint', status: 'ok', ...out })
        }
        const bodies = captionBodies(raw)
        if (bodies.length === 0) {
          return done({ ...base, action: 'lint', status: 'empty', ok: false, verdict: 'warn',
            stats: { words: 0, maxWords: lintOpts.maxWords ?? CAPTION_MAX_WORDS[kind] }, findings: [],
            error: '没有找到 \\caption{}，且未提供 caption/text', hint: '传 file=.tex 批量检查，或直接给 caption="…"。' })
        }
        const rows = bodies.map((body, index) => { const r = lintCaption(body, lintOpts); return { index: index + 1, text: body.slice(0, 240), verdict: r.verdict, ok: r.ok, stats: r.stats, findings: r.findings } })
        const worst = rows.some(r => r.verdict === 'fail') ? 'fail' : rows.some(r => r.verdict === 'warn') ? 'warn' : 'pass'
        const first = rows[0] ?? { stats: {}, findings: [] }
        return done({ ...base, action: 'lint', status: 'ok', ok: worst === 'pass', verdict: worst,
          stats: { ...first.stats, blocks: rows.length }, findings: rows.flatMap(r => r.findings.map(f => ({ ...f, caption: r.index }))), captions: rows })
      }

      const pair = captionPrompt({
        kind, subject: args?.subject, method: args?.method, xLabel: args?.xLabel, yLabel: args?.yLabel,
        units: args?.units, keyNumbers: args?.keyNumbers, takeaways: args?.takeaways, subfigures: args?.subfigures,
        lang: args?.lang ?? captionCfg.lang, styleNote: args?.styleNote ?? config.styleNote ?? '', maxWords,
      })
      const promptOut = { system: pair.system, user: pair.user }
      if (llm == null || typeof selectRoutes !== 'function') {
        const out = lintCaption(String(args?.caption ?? args?.text ?? ''), lintOpts)
        return done({ ...base, action: 'draft', status: 'degraded', ...out, prompt: promptOut,
          warning: '无可用 llm 服务：只返回提示词与（若有）题注自检。', hint: '把 prompt.user 交给模型，再 action=lint 复查输出。' })
      }
      const picked = await selectRoutes(llm, {
        models: Array.isArray(args?.models) ? args.models.filter(Boolean) : [],
        count: Math.max(1, Math.min(4, Number(args?.variants ?? config.cloud?.variants ?? 2) || 1)),
        refresh: Array.isArray(args?.models) && args.models.length > 0,
      }).catch(() => ({ chosen: [], rejected: ['路由发现失败'] }))
      if (picked.chosen.length === 0) {
        const out = lintCaption(String(args?.caption ?? args?.text ?? ''), lintOpts)
        return done({ ...base, action: 'draft', status: 'unavailable', ...out, prompt: promptOut,
          warning: `没有可用模型路由${(picked.rejected ?? []).length ? `：${picked.rejected.join('；')}` : ''}。`,
          hint: '用 polish_models 看已注册 provider，或传 models=["provider/model"]。' })
      }
      const messages = buildCaptionMessages(pair, String(args?.text ?? raw ?? ''))
      const attempts = []
      let best = null
      for (const route of picked.chosen) {
        try {
          const reply = await callModel(llm, {
            provider: route.provider, model: route.model,
            system: messages[0].content, user: messages[1].content,
            maxTokens: 512, ...(exec?.signal ? { signal: exec.signal } : {}),
          })
          const parsed = parseJsonObject(reply.text)
          const value = parsed.value ?? {}
          const body = typeof value.caption === 'string' ? value.caption : reply.text
          const lint = lintCaption(body, lintOpts)
          attempts.push({ route: `${route.provider}/${route.model}`, verdict: lint.verdict, words: lint.stats.words })
          const candidate = {
            caption: body,
            ...(typeof value.shortTitle === 'string' && value.shortTitle ? { shortTitle: value.shortTitle } : {}),
            ...(typeof value.label === 'string' && value.label ? { label: value.label } : {}),
            ...(typeof value.howToRead === 'string' && value.howToRead ? { howToRead: value.howToRead } : {}),
            ...lint,
          }
          const rank = { pass: 2, warn: 1, fail: 0 }[lint.verdict] ?? 0
          if (best === null || rank > best.rank) best = { rank, route: `${route.provider}/${route.model}`, candidate }
          if (rank === 2) break
        } catch (error) {
          attempts.push({ route: `${route.provider}/${route.model}`, error: String(error?.message ?? error).slice(0, 200) })
        }
      }
      if (best === null) {
        return done({ ...base, action: 'draft', status: 'error', ok: false, verdict: 'fail', stats: {}, findings: [],
          prompt: promptOut, routes: picked.chosen.map(r => ({ provider: r.provider, model: r.model })), attempts,
          error: '所有路由都没返回可用题注', hint: '看 attempts 里的错误；或改用 action=lint 自检已有题注。' })
      }
      const c = best.candidate
      return done({
        ...base, action: 'draft', status: 'ok',
        ok: c.ok, verdict: c.verdict, stats: c.stats, findings: c.findings,
        caption: c.caption,
        ...(c.shortTitle ? { shortTitle: c.shortTitle } : {}),
        ...(c.label ? { label: c.label } : {}),
        ...(c.howToRead ? { howToRead: c.howToRead } : {}),
        prompt: promptOut,
        routes: picked.chosen.map(r => ({ provider: r.provider, model: r.model })),
        attempts,
        ...(c.verdict === 'pass' ? {} : { warning: `题注自检为 ${c.verdict.toUpperCase()}：按 findings 让模型重写，或手工改后再 action=lint。` }),
      })
    },
  }
}

/**
 * Deterministic BibTeX hygiene (zero-token, offline, read-only).
 * Rule set follows biblint's `check` / `dups` (Kingsford-Group/biblint).
 */
function bibTool(config, ctx) {
  // Caller-owned cache: successful DOI lookups are reused across verify calls
  // in the same plugin instance. `refresh=true` clears it for a fresh check.
  const verifyCache = {}
  return {
    name: 'polish_bib',
    description: 'BibTeX 文献库体检：零 token、纯本地、只读（联网核验除外，需显式开启）。action=check 按 biblint 规则做确定性检查——重复键、缺必填字段、字段重复、括号未闭合、year 非四位整数、页码单连字符/倒置、author 写 et al、$ 奇偶不配对、@string 重名、标题重复，并可交叉核对正文 \\cite 键。action=context 把每个 \\cite 所在句的主题词与条目标题/关键词比对，零重合提示"可能挂错文献"。action=density 按章节统计每千词引用数，单段堆 ≥6 个引用键或引言/讨论段零引用时告警。action=freshness 给出近五年占比与最早/最新/中位年份——只报告分布，不凭年份断言缺经典。action=claims 把强断言词（与 polish_lint 同一词表）映射到邻近 cite，输出覆盖矩阵与缺口清单。action=crosscheck 做 DOI/arXiv/卷期页离线互校：DOI 格式、arXiv 编号与年份一致性、卷期页组合合理性、URL 与 DOI 冲突。action=verify 接 Crossref/Semantic Scholar 在线核对标题/作者/年份（需网络授权；无网或全部失败时自动降级为 crosscheck 的离线检查），成功查到的 DOI 元数据在实例内缓存、重复核验不重复联网，refresh=true 可强制刷新。除 verify 外全部零 token，只报告不改文件。',
    parameters: {
      action: { type: 'string', enum: ['check', 'context', 'density', 'freshness', 'claims', 'crosscheck', 'verify'], description: 'check（默认）biblint 规则体检；context 引用语境匹配；density 引用密度分布；freshness 年份分布；claims 主张—引文覆盖矩阵；crosscheck 标识符离线互校；verify 在线元数据核验（需网络）。' },
      file: { type: 'string', description: 'Path to the .bib file, relative to the working directory.' },
      text: { type: 'string', description: 'Inline .bib source instead of a file.' },
      tex: { type: 'string', description: 'Inline manuscript source, to cross-check \\cite keys and to host the sentences for context/density/claims.' },
      texFile: { type: 'string', description: 'Manuscript path for the same cross-check (wins over nothing; tex is used if both are given).' },
      limit: { type: 'integer', description: 'Max findings returned; default 80.' },
      minSentenceTopics: { type: 'integer', description: 'action=context：句子主题词低于此数不判定（默认 5，下限 3）；.polishrc limits.minSentenceTopics 也生效。' },
      pileUp: { type: 'integer', description: 'action=density：单段引用键上限（默认 6）；.polishrc limits.pileUp 也生效。' },
      minWords: { type: 'integer', description: 'action=density：章节零引用告警的最少词数（默认 120）；.polishrc limits.minWords 也生效。' },
      window: { type: 'integer', description: 'action=claims：引用可在其后多少句内出现（默认 1）；.polishrc limits.window 也生效。' },
      nowYear: { type: 'integer', description: 'Override the current year for freshness/crosscheck (tests). Defaults to the system year.' },
      verify: { type: 'boolean', description: 'action=verify must set this true to touch the network; otherwise the call degrades to offline crosscheck.' },
      provider: { type: 'string', enum: ['crossref', 's2'], description: 'Metadata provider for action=verify; default crossref.' },
      timeoutMs: { type: 'integer', description: 'Per-request timeout for action=verify; default 9000.' },
      maxVerify: { type: 'integer', description: 'Max entries verified online per call; default 10.' },
      mailto: { type: 'string', description: 'Contact e-mail for Crossref polite pool; optional.' },
      refresh: { type: 'boolean', description: 'For action=verify: clear the cached DOI metadata before this call.' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          action: { type: 'string' },
          verdict: { type: 'string', enum: ['pass', 'warn', 'fail'] },
          source: { type: 'string' },
          format: { type: 'string' },
          stats: { type: 'object', additionalProperties: true },
          findings: { type: 'array', items: { type: 'object', additionalProperties: true } },
          matrix: { type: 'array', items: { type: 'object', additionalProperties: true } },
          gaps: { type: 'array', items: { type: 'object', additionalProperties: true } },
          checked: { type: 'array', items: { type: 'object', additionalProperties: true } },
          online: { type: 'boolean' },
          degraded: { type: 'boolean' },
          reason: { type: 'string' },
          omitted: { type: 'integer' },
          todos: { type: 'array', items: { type: 'string' } },
          note: { type: 'string' },
          error: { type: 'string' },
          ...RC_RECEIPT_PROPS,
        },
      },
      render: (_args, v) => {
        if (v.error !== undefined && v.error !== '') return text([`BIB ${v.action ?? 'check'}: ${v.error}`])
        const st = v.stats ?? {}
        const badge = { pass: '✓ PASS', warn: '⚠ WARN', fail: '‼ FAIL' }[v.verdict] ?? v.verdict
        const mark = { high: '‼', medium: '⚠', fail: '‼', warn: '⚠', low: '·', info: '·' }
        if (v.action === 'context') {
          return text([
            `${badge} — 引用语境匹配 · ${v.source ?? ''}`,
            `引用键 ${st.cites ?? 0} · 核对 ${st.checked ?? 0} · 零重合 ${st.flagged ?? 0}（多键引用跳过 ${st.multiKeySkipped ?? 0}）`,
            ...(v.findings ?? []).slice(0, 15).map(x => `  ⚠ 行${x.line} [${x.key}] ${x.message}`),
            (v.findings ?? []).length > 15 ? `… 另有 ${(v.findings).length - 15} 条` : '',
            v.note,
          ])
        }
        if (v.action === 'density') {
          const rows = st.rows ?? []
          return text([
            `${badge} — 引用密度分布 · ${v.source ?? ''}`,
            `全文 ${st.words ?? 0} 词 / ${st.cites ?? 0} 处引用（${st.per1k ?? 0}/千词）`,
            ...rows.slice(0, 12).map(row => `  行${row.line ?? '?'} ${clipText(row.section, 30)}：${row.words} 词 ${row.cites} 引（${row.per1k}/千词）`),
            rows.length > 12 ? `… 另有 ${rows.length - 12} 节` : '',
            ...(v.findings ?? []).slice(0, 15).map(x => `  ⚠ 行${x.line} [${x.id}] ${x.message}`),
            v.note,
          ])
        }
        if (v.action === 'freshness') {
          const b = Object.entries(st.buckets ?? {}).map(([range, n]) => `${range}:${n}`).join(' ')
          return text([
            `${badge} — 年份分布 · ${v.source ?? ''}`,
            `近五年占比 ${Math.round((st.recent5Ratio ?? 0) * 100)}%（${st.recent5 ?? 0}/${st.withYear ?? 0}）· 最早 ${st.earliest ?? '—'} · 最新 ${st.latest ?? '—'} · 中位 ${st.median ?? '—'} · 缺年份 ${st.missingYear ?? 0}`,
            b !== '' ? `分布（五年一段）：${b}` : '',
            v.note,
          ])
        }
        if (v.action === 'claims') {
          return text([
            `${badge} — 主张—引文覆盖 · ${v.source ?? ''}`,
            `强主张 ${st.claims ?? 0} 条 · 有引用 ${st.covered ?? 0} · 缺口 ${st.uncovered ?? 0}（覆盖率 ${Math.round((st.coverageRatio ?? 1) * 100)}%）`,
            ...(v.matrix ?? []).slice(0, 14).map(row => `  行${row.line} ${row.covered ? '✓' : '✗'} 「${(row.claims ?? []).join('/')}」${(row.cites ?? []).length > 0 ? ` ← ${row.cites.join(', ')}` : '（无邻近 cite）'} | ${clipText(row.excerpt, 70)}`),
            (v.matrix ?? []).length > 14 ? `… 另有 ${v.matrix.length - 14} 行` : '',
            v.note,
          ])
        }
        if (v.action === 'crosscheck' || (v.action === 'verify' && v.degraded === true)) {
          return text([
            `${badge} — 标识符互校${v.degraded ? '（已降级为离线）' : ''} · ${v.source ?? ''}`,
            v.degraded === true ? `原因：${v.reason ?? ''}` : '',
            `条目 ${st.entries ?? 0} · 疑点 ${st.flagged ?? 0}`,
            ...(v.findings ?? []).slice(0, 20).map(x => `  ${mark[x.severity] ?? '·'} 行${x.line} [${x.key ?? ''}] ${x.message}${x.fix ? ` → ${x.fix}` : ''}`),
            (v.findings ?? []).length > 20 ? `… 另有 ${(v.findings).length - 20} 条` : '',
            v.note,
          ])
        }
        if (v.action === 'verify') {
          return text([
            `${badge} — 在线元数据核验（${st.provider === 's2' ? 'Semantic Scholar' : 'Crossref'}）· ${v.source ?? ''}`,
            `核对 ${st.verified ?? 0}/${st.candidates ?? 0} · 疑点 ${st.mismatches ?? 0} · 网络失败 ${st.networkErrors ?? 0} · 无 DOI 跳过 ${st.skippedNoDoi ?? 0}`,
            ...(v.findings ?? []).slice(0, 15).map(x => `  ⚠ [${x.key ?? ''}] ${x.message}`),
            v.note,
          ])
        }
        const f = st.findings ?? {}
        return text([
          `${badge} — BibTeX 体检 · ${v.source ?? ''}`,
          `条目 ${st.entries ?? 0} · 字段 ${st.fields ?? 0} · 重复键 ${st.duplicateKeys ?? 0} · 缺必填 ${st.missingRequired ?? 0} · 未被引用 ${st.unused ?? 0} · 缺条目 ${st.missingCites ?? 0}`,
          `FAIL ${f.fail ?? 0} / WARN ${f.warn ?? 0} / INFO ${f.info ?? 0}`,
          ...(v.findings ?? []).slice(0, 30).map(x => `  ${mark[x.severity] ?? '·'} ${x.line ? `行${x.line} ` : ''}[${x.id}]${x.key ? ` ${x.key}:` : ''} ${x.message}${x.fix ? ` → ${x.fix}` : ''}`),
          v.omitted ? `… 另有 ${v.omitted} 条未列出` : '',
          (v.todos ?? []).length ? `修复清单（FAIL）:\n${v.todos.map((t, i) => `  ${i + 1}. ${t}`).join('\n')}` : '无需强制修复。',
          v.note,
        ])
      },
    },
    async execute(args, exec) {
      const action = String(args?.action ?? 'check')
      const rc = await projectConfig(ctx, exec)
      const rcEff = rc.merged?.effective ?? {}
      const loaded = await loadSource(ctx, args, exec, 'BIB')
      if (loaded.error !== undefined) {
        return { ok: false, action, verdict: 'pass', source: String(args?.file ?? '(inline)'), format: 'bib', stats: {}, findings: [], todos: [], note: '', error: loaded.error, ...configReceipt(rc) }
      }
      let tex = String(args?.tex ?? '')
      if (tex.trim().length === 0 && typeof args?.texFile === 'string' && args.texFile !== '') {
        const other = await loadSource(ctx, { file: args.texFile }, exec, 'BIB')
        if (other.error === undefined) tex = other.raw
      }
      const common = { source: loaded.source || '(inline)', format: 'bib', error: '', ...configReceipt(rc) }
      // Project limits fill the gaps only; an explicit call argument always wins.
      const minSentenceTopics = args?.minSentenceTopics ?? pickLimit(rcEff, 'minSentenceTopics', undefined)
      const pileUp = args?.pileUp ?? pickLimit(rcEff, 'pileUp', undefined)
      const minWords = args?.minWords ?? pickLimit(rcEff, 'minWords', undefined)
      const window = args?.window ?? pickLimit(rcEff, 'window', undefined)
      if (action === 'context') return { ...matchCiteContext(tex, loaded.raw, { minSentenceTopics, limit: args?.limit }), action, ...common }
      if (action === 'density') return { ...citeDensity(tex, { pileUp, minWords, limit: args?.limit }), action, ...common }
      if (action === 'freshness') return { ...bibFreshness(loaded.raw, { nowYear: args?.nowYear, limit: args?.limit }), action, ...common }
      if (action === 'claims') return { ...claimCoverage(tex, { window, limit: args?.limit }), action, ...common }
      if (action === 'crosscheck') return { ...crossCheckIds(loaded.raw, { nowYear: args?.nowYear, limit: args?.limit }), action, ...common }
      if (action === 'verify') {
        if (args?.refresh === true) {
          for (const k of Object.keys(verifyCache)) delete verifyCache[k]
        }
        const out = await verifyMetadata(loaded.raw, {
          verify: args?.verify === true,
          provider: args?.provider,
          timeoutMs: args?.timeoutMs,
          maxVerify: args?.maxVerify,
          mailto: args?.mailto,
          nowYear: args?.nowYear,
          limit: args?.limit,
          cache: verifyCache,
        })
        return { ...out, action, ...common }
      }
      const out = checkBib(loaded.raw, { tex, limit: args?.limit ?? 80 })
      return { ...out, action: 'check', ...common }
    },
  }
}

/** Clip for tool render (bibTool lives below the generic clip helpers). */
function clipText(value, size = 60) {
  const t = String(value ?? '').replace(/\s+/g, ' ').trim()
  return t.length > size ? `${t.slice(0, size)}…` : t
}

/**
 * Deterministic English grammar & usage checks (zero-token, offline, read-only).
 * Rule inventory: write-good (illusion/tooWordy), Academic-Writing-Check,
 * proselint (misc/redundancy) and the TeXtidote style family.
 */
function grammarTool(config, ctx) {
  return {
    name: 'polish_grammar',
    description: '英文语法与用法体检：零 token、纯本地、只读。规则型检查（不靠词表也不靠模型）——冠词 a/an（句首 A/An 同样检查；an MRI / an 8-core / a university / a European / a hour-long 的发音与复合词规则；变量 a and b 不误判）、重复词（the the）、经典易混词（its/it’s、their/there、then/than、affect/effect、lead/led、comprised of、consist of）、中式搭配（discuss about、emphasize on、can be able to、despite of、although…but、because…so、the reason is because）、标点空格（逗号/句号后缺空格、标点前多空格，自动跳过 e.g./Fig./LaTeX 键名）、小写 i 与专名大小写（GitHub/LaTeX/Python）、英式美式混用、冗词短语（in order to/due to the fact that）、单位写法（10 %、5 mins）。数学公式、代码、URL 与 \\cite{a,b} 键名内部自动屏蔽。只报 warn/info，不做 subject-verb agreement 这类需要词表的猜测；原文绝不修改。',
    parameters: {
      file: { type: 'string', description: 'Manuscript path relative to the working directory.' },
      text: { type: 'string', description: 'Inline source instead of a file.' },
      limit: { type: 'integer', description: 'Max findings returned; default 80.' },
      format: { type: 'string', description: 'Override format detection (tex/typ/md/txt).' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          verdict: { type: 'string', enum: ['pass', 'warn'] },
          lang: { type: 'string' },
          stats: { type: 'object', additionalProperties: true },
          findings: { type: 'array', items: {
            type: 'object', additionalProperties: false,
            properties: {
              id: { type: 'string' },
              severity: { type: 'string', enum: ['warn', 'info'] },
              line: { type: 'integer' },
              excerpt: { type: 'string' },
              message: { type: 'string' },
              fix: { type: 'string' },
            },
          } },
          omitted: { type: 'integer' },
          note: { type: 'string' },
          source: { type: 'string' },
          format: { type: 'string' },
          error: { type: 'string' },
        },
      },
      render: (_args, v) => {
        if (v.error !== undefined && v.error !== '') return text([`GRAMMAR: ${v.error}`])
        const st = v.stats ?? {}
        const f = st.findings ?? {}
        const badge = { pass: '✓ PASS', warn: '⚠ WARN' }[v.verdict] ?? v.verdict
        const mark = { warn: '⚠', info: '·' }
        return text([
          `${badge} — 语法体检 · ${v.source ?? ''}`,
          `词 ${st.words ?? 0} · WARN ${f.warn ?? 0} / INFO ${f.info ?? 0} · 命中规则 ${(st.rules ?? []).length}`,
          ...(v.findings ?? []).slice(0, 30).map(x => `  ${mark[x.severity] ?? '·'} ${x.line ? `行${x.line} ` : ''}[${x.id}] ${x.message}${x.fix ? ` → ${x.fix}` : ''}`),
          v.omitted ? `… 另有 ${v.omitted} 条未列出` : '',
          v.note,
        ])
      },
    },
    async execute(args, exec) {
      const loaded = await loadSource(ctx, args, exec, 'GRAMMAR')
      if (loaded.error !== undefined) {
        return { ok: false, verdict: 'pass', lang: 'en', stats: {}, findings: [], note: '', source: String(args?.file ?? '(inline)'), format: 'txt', error: loaded.error }
      }
      const out = checkGrammar(loaded.raw, { limit: args?.limit ?? 80 })
      return { ...out, source: loaded.source || '(inline)', format: loaded.format ?? 'txt', error: '' }
    },
  }
}

/**
 * Deterministic statistical-reporting checks (zero-token, offline, read-only).
 * p-values, confidence intervals, effect sizes, sample sizes, multiple-testing
 * disclosure — style advice is info, unambiguous errors are warn.
 */
function statsTool(config, ctx) {
  return {
    name: 'polish_stats',
    description: '统计报告体检：零 token、纯本地、只读。检查 p 值写法（前导零、大小写 P/p、p = 0 的错误、比较符空格，并抓出同一稿件混用 0.05/.05 或 P/p）、置信区间（95% CI 的 % 空格、建议方括号、区间连字符）、效应量（d/r 与等号空格、标签与数值矛盾如 large 配 d=0.2、η² 记法混用）、样本量（n/N 空格与大小写混用）、mean ± SD 空格、检验统计量写法（t(28) = 2.31、F(2, 45)、r(48)、χ²(1) 的自由度逗号与等号空格、χ2/χ^2 记法）、以及多重比较是否说明校正。数学公式、代码、URL 与 \\cite 键内部自动屏蔽，但 LaTeX 斜体符号 \\textit{p} 与转义百分号 95\\% CI 照常识别。严格区分体例建议（info）与确定错误（warn）；style=numeric（默认，0.05）或 apa（.05）；原文绝不修改。',
    parameters: {
      file: { type: 'string', description: 'Manuscript path relative to the working directory.' },
      text: { type: 'string', description: 'Inline source instead of a file.' },
      style: { type: 'string', enum: ['numeric', 'apa'], description: "Leading-zero convention: 'numeric' (default, p < 0.05) or 'apa' (p < .05). Mixed forms are always flagged." },
      limit: { type: 'integer', description: 'Max findings returned; default 80.' },
      format: { type: 'string', description: 'Override format detection (tex/typ/md/txt).' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          verdict: { type: 'string', enum: ['pass', 'warn'] },
          style: { type: 'string', enum: ['numeric', 'apa'] },
          stats: { type: 'object', additionalProperties: true },
          findings: { type: 'array', items: {
            type: 'object', additionalProperties: false,
            properties: {
              id: { type: 'string' },
              severity: { type: 'string', enum: ['warn', 'info'] },
              line: { type: 'integer' },
              excerpt: { type: 'string' },
              message: { type: 'string' },
              fix: { type: 'string' },
            },
          } },
          omitted: { type: 'integer' },
          note: { type: 'string' },
          source: { type: 'string' },
          format: { type: 'string' },
          error: { type: 'string' },
        },
      },
      render: (_args, v) => {
        if (v.error !== undefined && v.error !== '') return text([`STATS: ${v.error}`])
        const st = v.stats ?? {}
        const f = st.findings ?? {}
        const badge = { pass: '✓ PASS', warn: '⚠ WARN' }[v.verdict] ?? v.verdict
        const mark = { warn: '⚠', info: '·' }
        return text([
          `${badge} — 统计报告体检 · ${v.source ?? ''} · 体例 ${v.style ?? 'numeric'}`,
          `p 值 ${st.pValues ?? 0} · 区间 ${st.ciCount ?? 0} · 效应量 ${st.effectCount ?? 0} · 检验统计量 ${st.testStats ?? 0} · WARN ${f.warn ?? 0} / INFO ${f.info ?? 0}`,
          ...(v.findings ?? []).slice(0, 30).map(x => `  ${mark[x.severity] ?? '·'} ${x.line ? `行${x.line} ` : ''}[${x.id}] ${x.message}${x.fix ? ` → ${x.fix}` : ''}`),
          v.omitted ? `… 另有 ${v.omitted} 条未列出` : '',
          v.note,
        ])
      },
    },
    async execute(args, exec) {
      const loaded = await loadSource(ctx, args, exec, 'STATS')
      if (loaded.error !== undefined) {
        return { ok: false, verdict: 'pass', style: 'numeric', stats: {}, findings: [], note: '', source: String(args?.file ?? '(inline)'), format: 'txt', error: loaded.error }
      }
      const out = checkStats(loaded.raw, { limit: args?.limit ?? 80, style: args?.style ?? 'numeric' })
      return { ...out, source: loaded.source || '(inline)', format: loaded.format ?? 'txt', error: '' }
    },
  }
}

/**
 * English academic writing coach: paragraph- and section-level advice beyond
 * the sentence-level grammar / lint / GPT scanners.
 */
function englishTool(config, ctx) {
  return {
    name: 'polish_english',
    description: '英文学术写作教练：零 token、纯本地、只读、只给建议。assess 检查段落与章节层面——段内连续同词开头、句长过于均匀、名词化密度、缩写首次出现缺全称、段落主题漂移、Methods/Results 时态一致性（图表与当下事实的现在时除外）、相邻段落衔接，并按检测到的 IMRaD 章节（abstract/introduction/methods/results/discussion/conclusion）核对必备写作 move（背景、缺口、目标、方法、结果、局限等）；abstract 对摘要做专项体检（词数区间、具体数值、背景/方法/结果/结论四段配比、时态约定）；citation 检查引用句断言强度/时态/文献类型匹配（综述文献不得写成实证证据，类型来自 referenceTypes 或 bib）；voice 按 IMRaD 分段统计被动占比（方法段容忍、讨论/结论段过多被动改主动）；plan 返回该章节应写的 move 清单与英文起句模板；sections 列出可用章节。score 0-100 与 todos 全为 advisory，不阻断交付，也不改原文。',
    parameters: {
      action: { type: 'string', enum: ['assess', 'plan', 'sections', 'abstract', 'citation', 'voice'], description: 'assess（默认）评估稿件；abstract 摘要专项体检；citation 引用句措辞；voice 分章节语态分布；plan 取章节 move 清单；sections 列可用章节。' },
      file: { type: 'string', description: 'Manuscript path relative to the working directory.' },
      text: { type: 'string', description: 'Inline source instead of a file.' },
      section: { type: 'string', description: 'Override section detection (abstract/introduction/methods/results/discussion/conclusion).' },
      format: { type: 'string', enum: ['tex', 'typ', 'md', 'txt'], description: 'Override format detection.' },
      limit: { type: 'integer', description: 'Max hotspots returned; default 20.' },
      minWords: { type: 'integer', description: 'Abstract word-count lower bound for action=abstract; default 150.' },
      maxWords: { type: 'integer', description: 'Abstract word-count upper bound for action=abstract; default 250.' },
      referenceTypes: { type: 'object', additionalProperties: { type: 'string' }, description: 'For action=citation: citation key → type (review/empirical/...). Overrides bib inference.' },
      bib: { type: 'string', description: 'For action=citation: BibTeX source to infer reference types from when referenceTypes is absent.' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          action: { type: 'string' },
          verdict: { type: 'string', enum: ['pass', 'warn', 'fail'] },
          score: { type: 'integer' },
          omitted: { type: 'integer' },
          section: { type: 'string' },
          hotspots: { type: 'array', items: {
            type: 'object', additionalProperties: false,
            properties: {
              kind: { type: 'string' },
              severity: { type: 'string', enum: ['low', 'medium', 'high'] },
              line: { type: 'integer' },
              detail: { type: 'string' },
              fix: { type: 'string' },
              excerpt: { type: 'string' },
            },
          } },
          findings: { type: 'array', items: {
            type: 'object', additionalProperties: false,
            properties: {
              id: { type: 'string' },
              kind: { type: 'string' },
              severity: { type: 'string', enum: ['low', 'medium', 'high', 'warn'] },
              line: { type: 'integer' },
              detail: { type: 'string' },
              fix: { type: 'string' },
              excerpt: { type: 'string' },
            },
          } },
          cited: { type: 'array', items: { type: 'object', additionalProperties: true } },
          voiceSections: { type: 'array', items: { type: 'object', additionalProperties: true } },
          stats: { type: 'object', additionalProperties: true },
          todos: { type: 'array', items: { type: 'string' } },
          note: { type: 'string' },
          moves: { type: 'array', items: {
            type: 'object', additionalProperties: false,
            properties: {
              id: { type: 'string' },
              label: { type: 'string' },
              stems: { type: 'array', items: { type: 'string' } },
            },
          } },
          sections: { type: 'array', items: { type: 'string' } },
          source: { type: 'string' },
          format: { type: 'string' },
          error: { type: 'string' },
          ...RC_RECEIPT_PROPS,
        },
      },
      render: (_args, v) => {
        if (v.error !== undefined && v.error !== '') return text([`ENGLISH: ${v.error}`])
        if (v.action === 'sections') return text([`可用章节：${(v.sections ?? []).join('、')}`])
        if (v.action === 'plan') {
          return text([
            `写作清单 · ${v.section ?? ''}`,
            ...(v.moves ?? []).map((row, i) => `  ${i + 1}. ${row.label} (${row.id})：${row.stems[0] ?? ''}`),
            v.note,
          ])
        }
        if (v.action === 'voice') {
          const rows = v.voiceSections ?? []
          const mark = { high: '✗', medium: '⚠', low: '·' }
          return text([
            `${v.verdict === 'pass' ? '✓ PASS' : '⚠ WARN'} — 分章节语态分布 · ${v.source ?? ''}`,
            ...rows.map(row => `  ${row.over ? '⚠' : '✓'} ${row.heading} [${row.section}]：${row.passiveSentences}/${row.sentences} 句含被动 ${Math.round(row.share * 100)}%（参考线 ${Math.round(row.comfort * 100)}%）`),
            ...(v.findings ?? []).map(row => `  ${mark[row.severity] ?? '·'} 行${row.line} ${row.detail} → ${row.fix}`),
            v.note,
          ])
        }
        if (v.action === 'citation') {
          const s = v.stats ?? {}
          const mark = { high: '✗', medium: '⚠', low: '·' }
          return text([
            `${v.verdict === 'pass' ? '✓ PASS' : v.verdict === 'fail' ? '✗ FAIL' : '⚠ WARN'} — 引用句措辞 · ${v.source ?? ''}`,
            `引用句 ${s.citationSentences ?? 0} · 引用 ${s.citations ?? 0} · 综述文献被引 ${s.reviewCitations ?? 0} · 强断言 ${s.strongClaims ?? 0}`,
            ...(v.findings ?? []).map(row => `  ${mark[row.severity] ?? '·'} 行${row.line} [${row.kind ?? row.id}] ${row.detail} → ${row.fix}`),
            v.note,
          ])
        }
        if (v.action === 'abstract') {
          const s = v.stats ?? {}
          const share = key => `${key} ${Math.round((s.moveShares?.[key] ?? 0) * 100)}%`
          return text([
            `${v.verdict === 'pass' ? '✓ PASS' : '⚠ WARN'} — 摘要专项体检 · ${v.source ?? ''} · ${v.score ?? 100}/100`,
            `词数 ${s.words ?? 0}（建议 ${s.minWords ?? 150}–${s.maxWords ?? 250}）· 具体数值 ${(s.numbers ?? []).length} 处 · 句 ${s.sentences ?? 0}`,
            `四段配比：${share('background')} / ${share('method')} / ${share('result')} / ${share('conclusion')}${share('other')}`,
            ...(v.findings ?? []).map(row => `  ${row.severity === 'warn' ? '⚠' : '·'} 行${row.line} [${row.id}] ${row.detail} → ${row.fix}`),
            v.note,
          ])
        }
        const badge = { pass: '✓ PASS', warn: '⚠ WARN' }[v.verdict] ?? v.verdict
        return text([
          `${badge} — 英文写作体检 · ${v.source ?? ''} · ${v.section || '未识别章节'} · ${v.score ?? 100}/100`,
          `句 ${v.stats?.sentences ?? 0} · 段 ${v.stats?.paragraphs ?? 0} · 词 ${v.stats?.words ?? 0} · 名词化 ${v.stats?.nominalisationPer100 ?? 0}/100`,
          ...(v.stats?.tense !== undefined && v.stats.tense !== null
            ? [`时态：现在 ${v.stats.tense.present ?? 0} / 过去 ${v.stats.tense.past ?? 0}`] : []),
          ...(v.hotspots ?? []).map(row => `  ${row.severity === 'medium' ? '⚠' : '·'} 行${row.line} [${row.kind}] ${row.detail} → ${row.fix}`),
          (v.todos ?? []).length > 0 ? `待改：\n${v.todos.map((row, i) => `  ${i + 1}. ${row}`).join('\n')}` : '无待改项。',
          v.note,
        ])
      },
    },
    async execute(args, exec) {
      const action = String(args?.action ?? 'assess')
      if (action === 'sections') {
        return { ok: true, action, sections: Object.keys(SECTION_MOVES), note: '以上章节均可用 plan 取写作 move 清单。', error: '' }
      }
      if (action === 'plan') {
        const out = sectionPlan(args?.section)
        return { ok: true, action, section: out.section, moves: out.moves, note: out.note, error: '' }
      }
      const loaded = await loadSource(ctx, args, exec, 'ENGLISH')
      if (loaded.error !== undefined) {
        return { ok: false, action, verdict: 'pass', score: 100, hotspots: [], stats: {}, todos: [], note: '', source: String(args?.file ?? '(inline)'), format: 'txt', error: loaded.error }
      }
      const rc = await projectConfig(ctx, exec)
      const rcEnglish = rcDetectorOptions(rc.merged?.effective ?? {}).english
      const receipt = configReceipt(rc)
      if (action === 'abstract') {
        const report = inspectAbstract(loaded.raw, {
          format: loaded.format ?? 'txt',
          minWords: args?.minWords,
          maxWords: args?.maxWords,
        })
        return { ...report, ok: true, action, source: loaded.source || '(inline)', format: loaded.format ?? 'txt', error: '', ...receipt }
      }
      if (action === 'voice') {
        const report = sectionVoice(loaded.raw, { format: loaded.format ?? 'txt' })
        const { sections: _rows, ...rest } = report
        return { ...rest, voiceSections: _rows, ok: true, action, source: loaded.source || '(inline)', format: loaded.format ?? 'txt', error: '', ...receipt }
      }
      if (action === 'citation') {
        let types = args?.referenceTypes
        if ((types === undefined || types === null || Object.keys(types).length === 0) && typeof args?.bib === 'string' && args.bib !== '') {
          types = inferReferenceTypes(args.bib)
        }
        const report = inspectCitations(loaded.raw, { format: loaded.format ?? 'txt', referenceTypes: types ?? {} })
        return { ...report, ok: true, action, source: loaded.source || '(inline)', format: loaded.format ?? 'txt', error: '', ...receipt }
      }
      const out = assessEnglish(loaded.raw, {
        format: loaded.format ?? 'txt',
        section: args?.section,
        limit: args?.limit ?? 20,
        ...rcEnglish,
      })
      // `assessEnglish` uses `section: null` when it cannot identify an IMRaD
      // section; the tool schema declares `section` as a string.
      return { ...out, section: out.section ?? '', ok: true, action, source: loaded.source || '(inline)', format: loaded.format ?? 'txt', error: '', ...receipt }
    },
  }
}

/**
 * Submission preflight: one call, one verdict across every deterministic gate.
 */
function preflightTool(config, ctx) {
  return {
    name: 'polish_preflight',
    description: '投稿前一键体检：把确定性检查合成一个结论。一次调用跑 lint（写作门）、refs（交叉引用）、math（公式符号）、template（章节结构）、rubric（评分点）、trace（AI 痕迹）、grammar（英文用法）、stats（统计报告），可选 bib（文献库，传 bib 路径）；统一 pass/warn/fail 与 0-100 准备度，给出阻断项与按优先级排序的待修清单。阻断策略：lint FAIL、refs 高危、bib FAIL 必阻断；math/template 的风险只在 strict=true 时阻断（记号和章节顺序可能是有意的）；rubric/trace/grammar 永远只是建议。纯本地零 token、只读，.docx/.docm 直接抽取正文体检而不改写 Word；write=true 时把 Markdown 报告写到 .dsh-paper-polish/preflight-<时间>.md。',
    parameters: {
      file: { type: 'string', description: 'Manuscript path relative to the working directory.' },
      text: { type: 'string', description: 'Inline source instead of a file.' },
      bib: { type: 'string', description: 'Optional .bib path; enables the bib check and the unused/missing-key cross-check.' },
      template: { type: 'string', enum: ['cumcm', 'mcm', 'generic'], description: 'Rubric/template profile; default cumcm.' },
      format: { type: 'string', enum: ['tex', 'typ', 'md', 'txt'], description: 'Override format detection.' },
      strict: { type: 'boolean', description: 'Promote math/template risk to blocking; default false.' },
      checks: { type: 'array', items: { type: 'string' }, description: `Subset of checks to run: ${PREFLIGHT_CHECKS.join(', ')}.` },
      write: { type: 'boolean', description: 'Save the Markdown report under .dsh-paper-polish/; default false.' },
      markdown: { type: 'boolean', description: 'Include the Markdown report in the response; default true.' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          verdict: { type: 'string', enum: ['pass', 'warn', 'fail'] },
          score: { type: 'integer' },
          checks: { type: 'array', items: {
            type: 'object', additionalProperties: false,
            properties: {
              id: { type: 'string' },
              label: { type: 'string' },
              status: { type: 'string', enum: ['pass', 'warn', 'fail'] },
              blocking: { type: 'boolean' },
              summary: { type: 'string' },
              top: { type: 'array', items: { type: 'object', additionalProperties: true } },
              stats: { type: 'object', additionalProperties: true },
            },
          } },
          blockers: { type: 'array', items: { type: 'string' } },
          advisories: { type: 'array', items: { type: 'string' } },
          todo: { type: 'array', items: { type: 'string' } },
          note: { type: 'string' },
          stats: { type: 'object', additionalProperties: true },
          source: { type: 'string' },
          format: { type: 'string' },
          markdown: { type: 'string' },
          path: { type: 'string' },
          error: { type: 'string' },
          ...RC_RECEIPT_PROPS,
        },
      },
      render: (_args, v) => {
        if (v.error !== undefined && v.error !== '') return text([`PREFLIGHT: ${v.error}`])
        const badge = { pass: '✓ PASS', warn: '⚠ WARN', fail: '‼ FAIL' }[v.verdict] ?? v.verdict
        const mark = { pass: '✓', warn: '⚠', fail: '‼' }
        return text([
          `${badge} — 投稿前体检 · ${v.source ?? ''} · 准备度 ${v.score ?? 0}/100`,
          `检查 ${v.stats?.checks ?? 0}：pass ${v.stats?.pass ?? 0} / warn ${v.stats?.warn ?? 0} / fail ${v.stats?.fail ?? 0}`,
          ...(v.checks ?? []).map(c => `  ${mark[c.status] ?? '·'} ${c.label}${c.blocking ? '（阻断）' : c.status === 'fail' ? '（非阻断建议）' : ''} — ${c.summary}`),
          (v.todo ?? []).length > 0 ? `待修：\n${v.todo.map((t, i) => `  ${i + 1}. ${t}`).join('\n')}` : '无待修项。',
          v.path ? `报告已写入 ${v.path}` : '',
          v.note,
        ])
      },
    },
    async execute(args, exec) {
      const loaded = await loadSource(ctx, args, exec, 'PREFLIGHT')
      if (loaded.error !== undefined) {
        return { ok: false, verdict: 'fail', score: 0, checks: [], blockers: [], advisories: [], todo: [], note: '', stats: {}, source: String(args?.file ?? '(inline)'), format: 'txt', error: loaded.error }
      }
      let bib = ''
      if (typeof args?.bib === 'string' && args.bib !== '') {
        const other = await loadSource(ctx, { file: args.bib }, exec, 'PREFLIGHT')
        if (other.error !== undefined) {
          return { ok: false, verdict: 'fail', score: 0, checks: [], blockers: [], advisories: [], todo: [], note: '', stats: {}, source: loaded.source || '(inline)', format: loaded.format ?? 'tex', error: `读取 ${args.bib} 失败：${other.error}` }
        }
        bib = other.raw
      }
      const rc = await projectConfig(ctx, exec)
      const rcEff = rc.merged?.effective ?? {}
      const rcOpts = rcDetectorOptions(rcEff)
      const out = runPreflight(loaded.raw, {
        format: loaded.format ?? 'tex',
        template: args?.template ?? 'cumcm',
        strict: args?.strict === true,
        checks: Array.isArray(args?.checks) ? args.checks.filter(x => typeof x === 'string') : undefined,
        bib,
        lint: lintOptionsFrom(rcEff, {}),
        trace: rcOpts.trace,
        templateOpts: templateOptionsFrom(rcEff),
        rubricOpts: rubricOptionsFrom(rcEff),
      })
      const markdown = renderPreflight(out, loaded.source || '(inline)')
      let path = ''
      if (args?.write === true) {
        const where = await workspaceOf(ctx, exec)
        if (where.error === undefined) {
          const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
          const target = `.dsh-paper-polish/preflight-${stamp}.md`
          const written = await writeText(join(where.cwd, target), markdown)
          if (written.ok) path = target
          else return { ...out, source: loaded.source || '(inline)', format: loaded.format ?? 'tex', markdown, path: '', error: `报告写入失败：${written.error}`, ...configReceipt(rc) }
        }
      }
      return { ...out, source: loaded.source || '(inline)', format: loaded.format ?? 'tex', ...(args?.markdown === false ? {} : { markdown }), path, error: '', ...configReceipt(rc) }
    },
  }
}

/**
 * The receipt a detector returns when a project config was found: which file was
 * read, what was ignored, and every non-fatal warning. Kept in one place so the
 * single tools and the one-pass report answer "where did this threshold come from"
 * with the same shape.
 * @param {{ found: boolean, path: string, warnings: object[], ignoredKeys: string[] }} rc - output of {@link projectConfig}.
 * @returns {object} receipt fields, or an empty object when no config exists.
 */
function configReceipt(rc) {
  return rc?.found ? { configPath: rc.path, configWarnings: rc.warnings ?? [], ignoredKeys: rc.ignoredKeys ?? [] } : {}
}

/**
 * One vocabulary slot from the effective project config, in the `{ extend, replace }`
 * shape the detectors accept. Returns `undefined` when the project never set it,
 * so the detector's built-in list (and default behaviour) stays untouched.
 * @param {object} eff - `merged.effective` from projectConfig.
 * @param {string} slot - a key of VOCAB_SLOTS.
 * @returns {{ extend: string[], replace: string[]|null }|undefined} resolved slot or undefined.
 */
function rcWordList(eff, slot) {
  const entry = eff?.words?.[slot]
  if (!entry || typeof entry !== 'object') return undefined
  return {
    extend: Array.isArray(entry.extend) ? entry.extend : [],
    replace: Array.isArray(entry.replace) ? entry.replace : null,
  }
}

/**
 * The `detect.*` off-switches that are actually present, or undefined when the
 * project said nothing about them. Passed verbatim to lint / gpt / humanize /
 * english so a disabled family contributes no hits anywhere.
 * @param {object} eff - `merged.effective` from projectConfig.
 * @returns {object|undefined} boolean switches.
 */
function rcDetect(eff) {
  const detect = eff?.detect
  return detect && typeof detect === 'object' && Object.keys(detect).length > 0 ? detect : undefined
}

/**
 * Resolve the project vocabulary into each detector's option shape.
 * @param {object} eff - `merged.effective` from projectConfig.
 * @returns {{ lim: object, trace: object, humanize: object, gpt: object, english: object }} options for lintText, traceScore, assess/prescribe/deai, gptSignature and assessEnglish. Empty objects mean "built-in defaults".
 */
function rcDetectorOptions(eff) {
  const detect = rcDetect(eff)
  const cliches = rcWordList(eff, 'cliches')
  const buzzwords = rcWordList(eff, 'buzzwords')
  const allow = rcWordList(eff, 'acronymsAllow')
  const deny = rcWordList(eff, 'acronymsDeny')
  const allowList = allow ? (allow.replace ?? allow.extend) : undefined
  const denyList = deny ? (deny.replace ?? deny.extend) : undefined
  const threshold = pickLimit(eff, 'threshold', 6)
  return {
    lint: {
      ...(rcWordList(eff, 'hedges') ? { hedges: rcWordList(eff, 'hedges') } : {}),
      ...(detect ? { detect } : {}),
    },
    trace: {
      threshold,
      ...(buzzwords ? { buzzwords } : {}),
    },
    humanize: {
      threshold,
      ...(cliches ? { cliches } : {}),
      ...(buzzwords ? { buzzwords } : {}),
      ...(detect ? { detect } : {}),
    },
    gpt: detect ? { detect } : {},
    english: {
      ...(detect ? { detect } : {}),
      ...(allow || deny ? {
        acronyms: {
          ...(allowList ? { allow: allowList } : {}),
          ...(allow && allow.replace === null ? { keepDefaultAllow: true } : {}),
          ...(allow && allow.replace !== null ? { keepDefaultAllow: false } : {}),
          ...(denyList ? { deny: denyList } : {}),
        },
      } : {}),
    },
  }
}

/**
 * The `.polishrc` `verify` policy (project defaults for `polish_verify`). Only
 * keys the project actually set are returned, so library defaults stay intact.
 * @param {object} eff - `merged.effective` from projectConfig.
 * @returns {{ checks?: string[], strict?: boolean, maxScoreDrop?: number }} verification policy.
 */
function verifyPolicyFrom(eff) {
  const verify = eff?.verify
  if (!verify || typeof verify !== 'object') return {}
  return {
    ...(Array.isArray(verify.checks) && verify.checks.length > 0 ? { checks: verify.checks } : {}),
    ...(typeof verify.strict === 'boolean' ? { strict: verify.strict } : {}),
    ...(Number.isFinite(verify.maxScoreDrop) ? { maxScoreDrop: verify.maxScoreDrop } : {}),
  }
}

/**
 * `.polishrc` limit overrides for the cross-paragraph scanner, shared by
 * `polish_report`, `polish_discourse` and `polish_verify` so the three agree.
 * @param {object} eff - `merged.effective` from projectConfig.
 * @returns {object} limits fragment (only configured keys).
 */
function discourseLimitsFrom(eff) {
  const limits = eff?.limits ?? {}
  const out = {}
  for (const key of ['closerShare', 'transitionShare', 'openerShare', 'rhythmCv', 'loopOverlap', 'minParagraphs']) {
    if (Number.isFinite(limits[key])) out[key] = limits[key]
  }
  return out
}

/**
 * Detector knobs for `verifyRevision`, resolved from `.polishrc` and the
 * resolved plugin config. `polish_verify` and the pipeline's post-run check
 * both call this, so the same workspace measures both versions identically.
 * @param {object} eff - effective project config.
 * @param {object} config - resolved plugin config (sentence thresholds fallback).
 * @returns {object} options fragment for verifyRevision.
 */
function verifyInputsFrom(eff, config) {
  const rcOpts = rcDetectorOptions(eff)
  return {
    threshold: rcOpts.trace.threshold,
    ...(rcOpts.trace.buzzwords === undefined ? {} : { buzzwords: rcOpts.trace.buzzwords }),
    ...(rcOpts.humanize.cliches === undefined ? {} : { cliches: rcOpts.humanize.cliches }),
    ...(rcOpts.humanize.detect === undefined ? {} : { detect: rcOpts.humanize.detect }),
    ...(rcOpts.lint.hedges === undefined ? {} : { hedges: rcOpts.lint.hedges }),
    ...(rcOpts.english.acronyms === undefined ? {} : { acronyms: rcOpts.english.acronyms }),
    discourseLimits: discourseLimitsFrom(eff),
    maxSentenceWords: pickLimit(eff, 'maxSentenceWords', config.maxSentenceWords ?? 35),
    maxSentenceChars: pickLimit(eff, 'maxSentenceChars', config.maxSentenceChars ?? 62),
  }
}

/**
 * `.polishrc` limits for the structural probes (`polish_template`, `polish_rubric`,
 * `polish_caption`, `polish_bib`) and the scan word lists. Each helper returns only
 * the keys the project actually set, so an unconfigured workspace leaves the
 * library defaults untouched and no tool receives `undefined` fields.
 * @param {object} eff - `merged.effective` from projectConfig.
 * @returns {object} option fragment for the library call.
 */
function templateOptionsFrom(eff) {
  const out = {}
  const value = eff?.limits?.minSectionWords
  if (Number.isFinite(value)) out.minSectionWords = value
  const require = eff?.sections?.require
  if (require && typeof require === 'object' && Object.keys(require).length > 0) out.require = { ...require }
  const tolerateEmpty = eff?.sections?.tolerateEmpty
  if (tolerateEmpty && typeof tolerateEmpty === 'object' && Object.keys(tolerateEmpty).length > 0) out.tolerateEmpty = { ...tolerateEmpty }
  return out
}

/**
 * The project glossary: stored table layered with `.polishrc` `glossary` entries.
 * Project entries are read-only defaults; an entry already in the stored table
 * (same id / zh / en / form) is never overwritten.
 * @param {object} doc - active glossary document (already materialised to a branch).
 * @param {object} eff - `merged.effective` from projectConfig.
 * @returns {object} glossary document with project entries appended.
 */
function withRcGlossary(doc, eff) {
  const entries = eff?.glossary
  return Array.isArray(entries) && entries.length > 0 ? withProjectEntries(doc, entries) : doc
}
function rubricOptionsFrom(eff) {
  const value = eff?.limits?.minWordsAbstract
  return Number.isFinite(value) ? { minWordsAbstract: value } : {}
}
function captionOptionsFrom(eff) {
  const maxWords = eff?.limits?.maxWords
  const minOverlap = eff?.limits?.minOverlap
  return {
    ...(Number.isFinite(maxWords) ? { maxWords } : {}),
    ...(Number.isFinite(minOverlap) ? { minOverlap } : {}),
    ...(eff?.language === 'zh' || eff?.language === 'en' ? { lang: eff.language } : {}),
  }
}
function scanWordsFrom(eff) {
  const cliches = rcWordList(eff, 'cliches')
  const buzzwords = rcWordList(eff, 'buzzwords')
  return {
    ...(cliches ? { cliches } : {}),
    ...(buzzwords ? { buzzwords } : {}),
  }
}

/**
 * Translate the effective project configuration into `lintText` options. Explicit
 * call arguments win over `.polishrc`. `polish_lint` and `polish_report` share
 * this function so the single-tool verdict and the report's lint probe cannot
 * drift apart on the same manuscript.
 * @param {object} eff - `merged.effective` from projectConfig.
 * @param {object} [args] - explicit call arguments.
 * @returns {object} options for `lintText`.
 */
function lintOptionsFrom(eff, args = {}) {
  const strongWords = eff?.words?.strongClaims
  return {
    gptLimit: args?.gptLimit ?? pickLimit(eff, 'gptLimit', 45),
    shortSectionWords: Number.isFinite(Number(args?.shortSectionWords)) && Number(args.shortSectionWords) > 0
      ? Math.floor(Number(args.shortSectionWords))
      : pickLimit(eff, 'shortSectionWords', 100),
    hedgingLimit: Number.isFinite(Number(args?.hedgingLimit))
      ? Math.max(0, Math.floor(Number(args.hedgingLimit)))
      : pickLimit(eff, 'hedgingLimit', 2),
    ...(Number.isFinite(Number(args?.passiveLimit))
      ? { passiveLimit: Number(args.passiveLimit) }
      : (eff?.limits?.passiveLimit !== undefined ? { passiveLimit: eff.limits.passiveLimit } : {})),
    ...(strongWords?.replace?.length
      ? { strongWords: strongWords.replace }
      : (strongWords?.extend?.length ? { extraStrong: strongWords.extend } : {})),
    ...rcDetectorOptions(eff).lint,
  }
}

/**
 * Read the project's `.polishrc.json` (if any) and merge it under the workspace
 * guard-rules, so a detector call knows this project's thresholds and house word
 * lists without anyone editing the plugin. Explicit call arguments still win —
 * this only fills the gaps.
 * @param {object} ctx - Cordis host context.
 * @param {object} exec - tool execution scope.
 * @returns {Promise<{ merged: object|null, found: boolean, path: string, warnings: object[], ignoredKeys: string[], error: string }>} resolved project configuration.
 */
async function projectConfig(ctx, exec) {
  const where = await workspaceOf(ctx, exec)
  if (where.error !== undefined) return { merged: null, found: false, path: '', warnings: [], ignoredKeys: [], error: where.error }
  const found = await findRc(where.cwd)
  const parsed = found.found ? parseRc(found.raw) : { value: null, error: '' }
  const normalized = parsed.value ? normalizeRc(parsed.value) : { config: null, ignoredKeys: [], warnings: [] }
  let rules = null
  try {
    rules = (await loadRules(where.cwd))?.rules ?? null
  } catch {
    rules = null
  }
  const merged = mergeRc({
    ...(normalized.config ? { rc: { ...normalized, path: found.path } } : {}),
    ...(rules ? { rules } : {}),
  })
  return {
    merged: normalized.config || rules ? merged : null,
    found: found.found,
    path: found.path,
    warnings: [...(merged.warnings ?? []), ...(parsed.error ? [{ key: '.polishrc', reason: parsed.error }] : [])],
    ignoredKeys: normalized.ignoredKeys,
    error: '',
  }
}

/**
 * Second-opinion verification of a polish result with visual reporting.
 * Pure local computation on the verification itself (zero model calls).
 */
function verifyTool(config, ctx) {
  const moduleSchema = {
    type: 'object', additionalProperties: false,
    properties: {
      id: { type: 'string' },
      label: { type: 'string' },
      hint: { type: 'string' },
      scoreBefore: { type: 'number' },
      scoreAfter: { type: 'number' },
      delta: { type: 'number' },
      status: { type: 'string', enum: ['improved', 'unchanged', 'regressed', 'na'] },
      verdictBefore: { type: 'string' },
      verdictAfter: { type: 'string' },
      countsBefore: { type: 'object', additionalProperties: true },
      countsAfter: { type: 'object', additionalProperties: true },
      metricsBefore: { type: 'object', additionalProperties: true },
      metricsAfter: { type: 'object', additionalProperties: true },
    },
  }
  const emptyResult = (action, extra = {}) => ({
    ok: false, action, mode: 'single', verdict: 'pass', summary: '', format: String(extra.format ?? 'txt'),
    source: '', beforeSource: '', strict: false, scoreBefore: -1, scoreAfter: 0, scoreDelta: 0,
    maxScoreDrop: 8,
    checks: [], modules: [], blockers: [], warnings: [],
    introduced: { high: 0, medium: 0, low: 0, total: 0 },
    issuesTotal: 0, issuesOmitted: 0, issues: [], paragraphs: [],
    formulas: { before: 0, after: 0, unchanged: 0, lost: [], added: [] },
    guard: { verdict: 'skipped', flagged: false, retention: 0, keepRatio: 0, changeRatio: 0, minRetention: 0.55, maxChangeRatio: 0.65, reasons: [] },
    metrics: {}, reportPath: '', reportRel: '', markdownPath: '', html: '', htmlChars: 0,
    notes: [], note: '', error: '',
    ...extra,
  })
  return {
    name: 'polish_verify',
    description: '检测模块 + 润色结果二次验证 + 可视化报告（纯本地零 token、确定性规则；不改写你的文件）。对「原稿 before / beforeFile vs 润色稿 after / text / file」同时跑两层检测：①保真层（数值/引文/主张强度核对 check + 段落守卫 guardUnit：公式隔离、假设句保护、锁定短语、禁用词、保留率下限）；②质量层 9 个可勾选检测模块（scan 表达可读性、lint 交付写作门、grammar 语法搭配、stats 统计体例、english 英文学术写作教练、discourse 跨段模板、trace AI 痕迹、gpt 句式指纹、humanize 人味六维）。每条问题自动标记 origin 为「润色新引入 introduced」还是「原稿已有 preexisting」，一眼看出润色到底修好了什么、又搞坏了什么。verdict 判定：事实/守卫硬失败必 FAIL；默认（非 strict）新增 lint FAIL、新引入高严重度问题或综合质量分显著下滑记 WARN（strict=true 时这些也判 FAIL）。不给原稿时自动做单稿深度检测；file 是 *.polished.* 时默认自动寻找同名原稿对比。输出一份完全离线、自包含的可视化 HTML 报告（雷达图 + 仪表盘 + 模块对比表 + 可筛选问题清单 + 全文内联词级高亮 diff + 公式隔离核对 + 一键复制 Markdown），默认写入 .dsh-paper-polish/verify/verify-<内容哈希>.html，返回精简结论与路径（加 includeHtml=true 才回传完整 HTML 字符串，避免占满上下文）。自动读取项目 .polishrc.json 与 guard-rules.json（阈值、词表、detect 开关、保留率、锁定短语、禁用词全部同源；.polishrc 的 verify 段可设项目默认 checks/strict/maxScoreDrop，本次调用参数优先）。action=modules 列出全部可用检测模块。',
    parameters: {
      action: { type: 'string', enum: ['verify', 'modules'], description: 'verify（默认）：二次验证/检测并生成可视化报告；modules：列出可用检测模块清单。' },
      before: { type: 'string', description: '原稿文本（对比模式）。未给 beforeFile/before 且 file 为 *.polished.* 时会尝试自动匹配原稿。' },
      beforeFile: { type: 'string', description: '原稿文件路径（相对工作区，支持 .tex/.typ/.md/.txt 以及 .docx 只读抽取）。' },
      after: { type: 'string', description: '润色后文本（与 text 等价，优先于 text；方便直接传 before/after 对）。' },
      afterFile: { type: 'string', description: '润色后文件路径（与 file 等价，优先于 file）。' },
      text: { type: 'string', description: '润色后文本（未给 after 时使用）。' },
      file: { type: 'string', description: '润色后文件路径（相对工作区；未给 afterFile 时使用，支持 .docx 只读）。' },
      format: { type: 'string', enum: ['tex', 'typ', 'md', 'txt'], description: '格式（tex/typ/md/txt）；不给则按文件扩展名或 tex 默认推断。' },
      checks: { type: 'array', items: { type: 'string' }, description: '质量检测模块子集：scan, lint, grammar, stats, english, discourse, trace, gpt, humanize。默认全部 9 个（未给时读 .polishrc verify.checks，再退回默认）。' },
      strict: { type: 'boolean', description: 'true 时，新增 lint FAIL、新增高严重度问题或综合质量分下滑超 maxScoreDrop 也判 fail；未给时读 .polishrc verify.strict，再退回 false（这些只给 warn，仅事实/守卫硬失败给 fail）。' },
      maxScoreDrop: { type: 'number', description: '综合质量分允许下滑的最大分值；未给时读 .polishrc verify.maxScoreDrop，再退回 8。' },
      minRetention: { type: 'number', description: '内容保留率下限（0-1），默认读 .polishrc / guard-rules 或 0.55。' },
      protectedPhrases: { type: 'array', items: { type: 'string' }, description: '额外指定的锁定短语（不给时读配置合并结果）。' },
      forbidden: { type: 'array', items: { type: 'string' }, description: '额外指定的禁用词（不给时读配置合并结果）。' },
      write: { type: 'boolean', description: '是否把 HTML 报告写入工作区文件，默认 true；write=false 只返回结果不写盘。' },
      outDir: { type: 'string', description: '报告输出目录（相对工作区），默认 .dsh-paper-polish/verify。' },
      markdown: { type: 'boolean', description: 'true 时除 HTML 外再写一份同名 .md 报告，默认 false。' },
      includeHtml: { type: 'boolean', description: 'true 时在返回值 html 字段附上完整 HTML 字符串，默认 false（只给路径省 token）。' },
      limit: { type: 'integer', description: '返回 JSON 中 issues 最多条数（默认 40；HTML 报告始终展示完整清单）。' },
      diffLimit: { type: 'integer', description: '段落概览最多保留段数，默认 60。' },
      autoOriginal: { type: 'boolean', description: 'file 为 *.polished.* 且未给原稿时是否自动匹配同名原稿，默认 true。' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          action: { type: 'string' },
          mode: { type: 'string', enum: ['single', 'compare'] },
          verdict: { type: 'string', enum: ['pass', 'warn', 'fail'] },
          summary: { type: 'string' },
          format: { type: 'string' },
          source: { type: 'string' },
          beforeSource: { type: 'string' },
          strict: { type: 'boolean' },
          scoreBefore: { type: 'number' },
          scoreAfter: { type: 'number' },
          scoreDelta: { type: 'number' },
          maxScoreDrop: { type: 'number' },
          checks: { type: 'array', items: { type: 'string' } },
          modules: { type: 'array', items: moduleSchema },
          blockers: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { code: { type: 'string' }, detail: { type: 'string' }, fix: { type: 'string' }, source: { type: 'string' } } } },
          warnings: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { code: { type: 'string' }, detail: { type: 'string' }, fix: { type: 'string' }, source: { type: 'string' } } } },
          introduced: { type: 'object', additionalProperties: false, properties: { high: { type: 'integer' }, medium: { type: 'integer' }, low: { type: 'integer' }, total: { type: 'integer' } } },
          issuesTotal: { type: 'integer' },
          issuesOmitted: { type: 'integer' },
          issues: { type: 'array', items: {
            type: 'object', additionalProperties: false,
            properties: {
              module: { type: 'string' }, id: { type: 'string' },
              severity: { type: 'string', enum: ['high', 'medium', 'low'] },
              level: { type: 'string' },
              origin: { type: 'string', enum: ['introduced', 'preexisting', 'single'] },
              line: { type: 'integer' }, unit: { type: 'integer' },
              message: { type: 'string' }, fix: { type: 'string' }, excerpt: { type: 'string' },
            },
          } },
          paragraphs: { type: 'array', items: {
            type: 'object', additionalProperties: false,
            properties: {
              index: { type: 'integer' }, change: { type: 'string' }, similarity: { type: 'number' },
              added: { type: 'integer' }, removed: { type: 'integer' },
              beforeChars: { type: 'integer' }, afterChars: { type: 'integer' },
              beforePreview: { type: 'string' }, afterPreview: { type: 'string' },
            },
          } },
          formulas: { type: 'object', additionalProperties: false, properties: { before: { type: 'integer' }, after: { type: 'integer' }, unchanged: { type: 'integer' }, lost: { type: 'array', items: { type: 'string' } }, added: { type: 'array', items: { type: 'string' } } } },
          guard: { type: 'object', additionalProperties: false, properties: {
            verdict: { type: 'string' }, flagged: { type: 'boolean' }, retention: { type: 'number' }, keepRatio: { type: 'number' },
            changeRatio: { type: 'number' }, minRetention: { type: 'number' }, maxChangeRatio: { type: 'number' },
            reasons: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { kind: { type: 'string' }, detail: { type: 'string' }, fix: { type: 'string' } } } },
          } },
          metrics: { type: 'object', additionalProperties: true },
          reportPath: { type: 'string' },
          reportRel: { type: 'string' },
          markdownPath: { type: 'string' },
          html: { type: 'string' },
          htmlChars: { type: 'integer' },
          notes: { type: 'array', items: { type: 'string' } },
          note: { type: 'string' },
          error: { type: 'string' },
          ...RC_RECEIPT_PROPS,
        },
      },
      render: (_args, v) => {
        if (v.error) return text([`VERIFY: ${v.error}`])
        if (v.action === 'modules') {
          return text([
            `可用检测模块（${(v.modules ?? []).length} 个，纯本地零 token）：`,
            ...(v.modules ?? []).map(m => `  - ${m.id.padEnd(10)} ${m.label}：${m.hint}`),
            v.note,
          ])
        }
        const lines = summarizeVerify(v)
        lines.push(`问题清单返回 ${(v.issues ?? []).length} / ${v.issuesTotal ?? 0} 条。`)
        if (v.reportPath) lines.push(`可视化 HTML 报告：${v.reportRel || v.reportPath}`)
        if (v.markdownPath) lines.push(`Markdown 报告：${v.markdownPath}`)
        if (v.note) lines.push(v.note)
        return text(lines)
      },
    },
    async execute(args, exec) {
      const action = args?.action === 'modules' ? 'modules' : 'verify'
      if (action === 'modules') {
        const modules = VERIFY_MODULES.map(row => ({
          id: row.id, label: row.label, hint: row.hint, scoreBefore: -1, scoreAfter: 0, delta: 0, status: 'na',
          verdictBefore: '', verdictAfter: '', countsBefore: {}, countsAfter: {}, metricsBefore: {}, metricsAfter: {},
        }))
        return emptyResult('modules', { ok: true, modules, checks: modules.map(m => m.id), note: '以上模块均本地确定性运行；verifiable 保真层（数值/公式/引文/守卫）在有 before 时自动附加。' })
      }
      const formatArg = args?.format
      const afterArgs = (args?.after !== undefined && String(args.after).trim() !== '')
        ? { text: String(args.after), ...(formatArg ? { format: formatArg } : {}) }
        : (args?.afterFile ? { file: String(args.afterFile), ...(formatArg ? { format: formatArg } : {}) }
          : (args?.file ? { file: String(args.file), ...(formatArg ? { format: formatArg } : {}) }
            : { text: String(args?.text ?? ''), ...(formatArg ? { format: formatArg } : {}) }))
      const afterLoaded = await loadSource(ctx, afterArgs, exec, 'VERIFY')
      if (afterLoaded.error !== undefined) {
        return emptyResult('verify', { format: formatArg ?? 'txt', error: `润色稿读取失败：${afterLoaded.error}（请传 after 文本，或 file/text 指定润色稿）` })
      }
      const afterRaw = afterLoaded.raw
      const format = afterLoaded.format ?? formatArg ?? 'txt'

      // Resolve `before` explicitly, else try matching `*.polished.*` source.
      let beforeRaw = ''
      let beforeSource = ''
      const notesExtra = []
      if (args?.before !== undefined && String(args.before).trim() !== '') {
        beforeRaw = String(args.before)
        beforeSource = '(inline before)'
      } else if (args?.beforeFile !== undefined && String(args.beforeFile).trim() !== '') {
        const beforeLoaded = await loadSource(ctx, { file: String(args.beforeFile), ...(formatArg ? { format: formatArg } : {}) }, exec, 'VERIFY_BEFORE')
        if (beforeLoaded.error !== undefined) {
          return emptyResult('verify', { format, source: afterLoaded.source || '(inline)', error: `原稿读取失败：${beforeLoaded.error}` })
        }
        beforeRaw = beforeLoaded.raw
        beforeSource = beforeLoaded.source || String(args.beforeFile)
      } else if (args?.autoOriginal !== false && typeof args?.file === 'string' && args.file.includes('.polished.')) {
        const candidate = args.file.replace('.polished.', '.')
        const beforeLoaded = await loadSource(ctx, { file: candidate }, exec, 'VERIFY_BEFORE')
        if (beforeLoaded.error === undefined && beforeLoaded.raw.trim().length > 0) {
          beforeRaw = beforeLoaded.raw
          beforeSource = beforeLoaded.source || candidate
          notesExtra.push(`自动匹配同名原稿：${candidate}（传 beforeFile 可指定其他原稿，或 autoOriginal=false 关闭自动匹配）。`)
        } else {
          notesExtra.push(`未找到同名原稿 ${candidate}，已按单稿检测（可传 before 或 beforeFile 指定原稿）。`)
        }
      }

      const rc = await projectConfig(ctx, exec)
      const eff = rc.merged?.effective ?? {}
      const rcVerify = verifyPolicyFrom(eff)
      const asList = (value) => {
        if (Array.isArray(value)) return value.map(String)
        if (Array.isArray(value?.replace)) return value.replace.map(String)
        if (Array.isArray(value?.extend)) return value.extend.map(String)
        return undefined
      }
      const protectedPhrases = args?.protectedPhrases !== undefined
        ? asList(args.protectedPhrases)
        : (asList(rcWordList(eff, 'protectedPhrases')) ?? config.guard?.protectedPhrases ?? [])
      const forbidden = args?.forbidden !== undefined
        ? asList(args.forbidden)
        : ((Array.isArray(rc.merged?.forbidden) && rc.merged.forbidden.length > 0) ? rc.merged.forbidden : (config.forbidden ?? []))
      const rules = {
        minRetention: args?.minRetention ?? pickLimit(eff, 'minRetention', config.guard?.minRetention ?? 0.55),
        maxChangeRatio: args?.maxChangeRatio ?? pickLimit(eff, 'maxChangeRatio', config.maxChangeRatio ?? 0.65),
        formulaIsolation: config.guard?.formulaIsolation !== false,
        protectedPhrases: protectedPhrases ?? [],
        forbidden: forbidden ?? [],
      }
      const report = verifyRevision(beforeRaw, afterRaw, {
        format,
        ...(args?.checks !== undefined ? { checks: args.checks } : (rcVerify.checks === undefined ? {} : { checks: rcVerify.checks })),
        strict: args?.strict !== undefined ? args.strict === true : rcVerify.strict === true,
        ...(args?.maxScoreDrop !== undefined ? { maxScoreDrop: args.maxScoreDrop } : (rcVerify.maxScoreDrop === undefined ? {} : { maxScoreDrop: rcVerify.maxScoreDrop })),
        limit: args?.limit ?? 40,
        diffLimit: args?.diffLimit ?? 60,
        rules,
        ...verifyInputsFrom(eff, config),
      })
      report.notes = [...report.notes, ...notesExtra]

      // Render from the full issue list (before slicing for the JSON channel).
      const html = renderVerifyHtml({ ...report, issues: report.allIssues ?? report.issues }, {
        before: beforeRaw, after: afterRaw, format, source: afterLoaded.source || '(inline)',
      })
      const md = args?.markdown === true ? renderVerifyMarkdown({ ...report, issues: report.allIssues ?? report.issues }) : ''

      let reportPath = ''
      let reportRel = ''
      let markdownPath = ''
      let writeNote = ''
      if (args?.write !== false) {
        const where = await workspaceOf(ctx, exec)
        if (where.error !== undefined) {
          writeNote = `未写盘（无法定位工作目录：${where.error}）；可加 includeHtml=true 取完整 HTML。`
        } else {
          const dirRel = String(args?.outDir ?? '.dsh-paper-polish/verify').trim() || '.dsh-paper-polish/verify'
          const dirLoc = insideWorkspace(where.cwd, dirRel)
          if (dirLoc.error !== undefined) {
            writeNote = `报告目录被拒绝（${dirLoc.error}），未写盘。`
          } else {
            // Deterministic name: same report content → same file, no pile-up.
            const digest = createHash('sha1').update(html).digest('hex').slice(0, 10)
            const htmlPath = join(dirLoc.path, `verify-${digest}.html`)
            const written = await writeText(htmlPath, html)
            if (written.ok) {
              reportPath = htmlPath
              reportRel = relative(where.cwd, htmlPath).split(sep).join('/')
            } else {
              writeNote = `HTML 写入失败：${written.error ?? '未知原因'}`
            }
            if (md.length > 0 && written.ok) {
              const mdFile = `${htmlPath.slice(0, -5)}.md`
              const mdWritten = await writeText(mdFile, md)
              if (mdWritten.ok) markdownPath = mdFile
            }
          }
        }
      }

      return {
        ok: true,
        action: 'verify',
        mode: report.mode,
        verdict: report.verdict,
        summary: report.summary,
        format: report.format,
        source: afterLoaded.source || '(inline)',
        beforeSource: beforeSource || (report.mode === 'compare' ? '(before)' : ''),
        strict: report.strict,
        scoreBefore: report.scoreBefore,
        scoreAfter: report.scoreAfter,
        scoreDelta: report.scoreDelta,
        maxScoreDrop: report.maxScoreDrop,
        checks: report.checks,
        modules: report.modules,
        blockers: report.blockers,
        warnings: report.warnings,
        introduced: report.introduced,
        issuesTotal: report.issuesTotal,
        issuesOmitted: report.issuesOmitted,
        issues: report.issues,
        paragraphs: report.paragraphs,
        formulas: report.formulas,
        guard: report.guard,
        metrics: report.metrics,
        reportPath,
        reportRel,
        markdownPath,
        html: args?.includeHtml === true ? html : '',
        htmlChars: html.length,
        notes: report.notes,
        note: writeNote,
        error: '',
        ...configReceipt(rc),
      }
    },
  }
}

/**
 * One-pass report: every zero-token probe flattened into one ranked work queue.
 */
function reportTool(config, ctx) {
  return {
    name: 'polish_report',
    description: '论文一键总体检（纯本地零 token，只读）：一次跑完 lint / refs / math / template / caption / bib / grammar / rubric / trace / gpt / humanize / english / scan，再加跨段落模板（polish_discourse）与图表数字核对（polish_figmatch）。与 polish_preflight 的区别是它按【单条问题】归约——所有发现统一成 severity=high→medium→low→info 的排序列表，再按「同一原因」聚成修复批次，每批标注代价（instant 可机械修 / manual 需判断 / rewrite 需改写 / evidence 需补事实）与应该调用哪个现成工具，输出「先修什么、后修什么、用什么修」的工作队列。阻断判定与 preflight 一致（只看 lint FAIL / refs 高危 / bib FAIL），不会因为启发式分数就说不许投。传 bibFile 才会跑文献库探针，传 checks 可只跑子集。原文绝不修改（.docx/.docm 同样只读抽取正文体检）；write=true 时另存 .dsh-paper-polish/report-<时间>.md。',
    parameters: {
      file: { type: 'string', description: 'Manuscript path relative to the working directory.' },
      text: { type: 'string', description: 'Inline source instead of a file.' },
      format: { type: 'string', description: 'Override format detection (tex/typ/md/txt).' },
      template: { type: 'string', description: 'Rubric/template profile used by the template and rubric probes; default cumcm.' },
      bib: { type: 'string', description: 'Inline BibTeX source.' },
      bibFile: { type: 'string', description: 'Path to a .bib file, enabling the bib probe.' },
      checks: { type: 'array', items: { type: 'string' }, description: 'Subset of probes to run; omit for all of them.' },
      limit: { type: 'integer', description: 'Max findings passed to each probe; default 400.' },
      write: { type: 'boolean', description: 'Save the Markdown report next to the manuscript.' },
      markdown: { type: 'boolean', description: 'Include the Markdown text in the result; default true.' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          verdict: { type: 'string', enum: ['pass', 'warn', 'fail'] },
          score: { type: 'integer' },
          findings: { type: 'array', items: { type: 'object', additionalProperties: true } },
          fixOrder: { type: 'array', items: { type: 'object', additionalProperties: true } },
          bySeverity: { type: 'object', additionalProperties: true },
          probes: { type: 'array', items: { type: 'object', additionalProperties: true } },
          stats: { type: 'object', additionalProperties: true },
          note: { type: 'string' },
          source: { type: 'string' },
          format: { type: 'string' },
          markdown: { type: 'string' },
          path: { type: 'string' },
          error: { type: 'string' },
          ...RC_RECEIPT_PROPS,
        },
      },
      render: (_args, v) => {
        if (v.error !== undefined && v.error !== '') return text([`REPORT: ${v.error}`])
        const badge = { pass: '✓ PASS', warn: '⚠ WARN', fail: '‼ FAIL' }[v.verdict] ?? v.verdict
        const b = v.bySeverity ?? {}
        return text([
          `${badge} — 总体检 ${v.score}/100 · ${v.source ?? ''}`,
          `问题 ${v.stats?.findings ?? 0} 条（high ${b.high ?? 0} / medium ${b.medium ?? 0} / low ${b.low ?? 0} / info ${b.info ?? 0}）· 探针 ${v.stats?.probes ?? 0}（pass ${v.stats?.pass ?? 0} / warn ${v.stats?.warn ?? 0} / fail ${v.stats?.fail ?? 0}）`,
          ...(v.fixOrder ?? []).slice(0, 10).map(row => `  ${row.batch}. [${row.label}${row.lines.length ? ` L${row.lines.slice(0, 3).join(',')}` : ''}] ${row.rule} ×${row.count}（${row.severity}/${row.cost}）→ ${row.tool}`),
          (v.fixOrder ?? []).length > 10 ? `… 另有 ${v.fixOrder.length - 10} 批` : '',
          v.path ? `报告已写入 ${v.path}` : '',
          v.note,
        ])
      },
    },
    async execute(args, exec) {
      const loaded = await loadSource(ctx, args, exec, 'REPORT')
      if (loaded.error !== undefined) {
        return { ok: false, verdict: 'pass', score: 0, findings: [], fixOrder: [], bySeverity: {}, probes: [], stats: {}, note: '', source: String(args?.file ?? '(inline)'), format: 'txt', path: '', error: loaded.error }
      }
      const format = loaded.format ?? 'tex'
      const rc = await projectConfig(ctx, exec)
      const eff = rc.merged?.effective ?? {}
      // Resolve the same effective limits the standalone detectors use, so
      // polish_report(src) and polish_lint / polish_scan / polish_trace agree on
      // one manuscript instead of silently measuring different rulebooks.
      const scanBase = withPreset(config, typeof eff.preset === 'string' && eff.preset !== '' ? eff.preset : undefined)
      const lintOverrides = lintOptionsFrom(eff, {})
      const rcOpts = rcDetectorOptions(eff)
      const discourseLimits = discourseLimitsFrom(eff)
      let bib = String(args?.bib ?? '')
      if (bib.trim().length === 0 && typeof args?.bibFile === 'string' && args.bibFile !== '') {
        const other = await loadSource(ctx, { file: args.bibFile }, exec, 'REPORT')
        if (other.error === undefined) bib = other.raw
      }
      const extras = {}
      try {
        extras.discourse = scanDiscourse(loaded.raw, { format, limits: discourseLimits })
      } catch {
        // an unavailable cross-paragraph scan simply leaves that probe out
      }
      try {
        extras.figmatch = checkFigureNumbers(loaded.raw, { format })
      } catch {
        // same: figure reconciliation needs floats, many excerpts have none
      }
      const out = runReport(loaded.raw, {
        format,
        template: args?.template ?? 'cumcm',
        bib,
        checks: Array.isArray(args?.checks) ? args.checks.filter(x => typeof x === 'string') : undefined,
        limit: args?.limit ?? 400,
        extras,
        lint: lintOverrides,
        trace: rcOpts.trace,
        humanize: rcOpts.humanize,
        gpt: rcOpts.gpt,
        english: rcOpts.english,
        scan: {
          maxWords: pickLimit(eff, 'maxSentenceWords', scanBase.maxSentenceWords),
          maxChars: pickLimit(eff, 'maxSentenceChars', scanBase.maxSentenceChars),
          ...scanWordsFrom(eff),
        },
        templateOpts: templateOptionsFrom(eff),
        captionOpts: captionOptionsFrom(eff),
        rubricOpts: rubricOptionsFrom(eff),
      })
      const markdown = renderSummaryReport(out, loaded.source || '(inline)')
      let path = ''
      if (args?.write === true) {
        const where = await workspaceOf(ctx, exec)
        if (where.error === undefined) {
          const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
          const target = `.dsh-paper-polish/report-${stamp}.md`
          const written = await writeText(join(where.cwd, target), markdown)
          if (written.ok) path = target
          else return { ...out, source: loaded.source || '(inline)', format, markdown, path: '', error: `报告写入失败：${written.error}`, ...configReceipt(rc) }
        }
      }
      return { ...out, source: loaded.source || '(inline)', format, ...(args?.markdown === false ? {} : { markdown }), path, error: '', ...configReceipt(rc) }
    },
  }
}

/**
 * Cross-paragraph template scanner.
 */
function discourseTool(config, ctx) {
  return {
    name: 'polish_discourse',
    description: '跨段落 AI 痕迹检测（零 token、纯本地、只读）：单段探针看不见的分布模式——连续多段同一收尾句式（closer-monotony）、每段都以同一个转折词开头（transition-spam）、段内节奏过于均匀（uniform-paragraphs/uniform-length）、多段同一句式起头（opening-monotony）、相邻段近乎同义重写（loop-paraphrase）。所有判定一律用「占比 + 最小段数」双条件，段数不足会把结论降级为 low 并写进 limitations，绝不因为两段落重复就判整篇模板化。公式、\\cite、代码在签名计算前屏蔽，避免结构骨架被符号污染。loop-paraphrase 只表述冗余，不构成任何抄袭判断。',
    parameters: {
      file: { type: 'string', description: 'Manuscript path relative to the working directory.' },
      text: { type: 'string', description: 'Inline source instead of a file.' },
      format: { type: 'string', description: 'Override format detection (tex/typ/md/txt).' },
      closerShare: { type: 'number', description: 'Share of paragraphs sharing a closer before it is flagged; default 0.45.' },
      transitionShare: { type: 'number', description: 'Share of paragraphs opening with one bridge word; default 0.5.' },
      rhythmCv: { type: 'number', description: 'Below this coefficient of variation the rhythm is uniform; default 0.22.' },
      minParagraphs: { type: 'integer', description: 'Minimum paragraphs for a distribution claim; default 4.' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          verdict: { type: 'string', enum: ['clean', 'mixed', 'templated'] },
          score: { type: 'integer' },
          stats: { type: 'object', additionalProperties: true },
          rows: { type: 'array', items: { type: 'object', additionalProperties: true } },
          todos: { type: 'array', items: { type: 'string' } },
          limitations: { type: 'array', items: { type: 'string' } },
          coverage: { type: 'object', additionalProperties: true },
          note: { type: 'string' },
          source: { type: 'string' },
          format: { type: 'string' },
          error: { type: 'string' },
          ...RC_RECEIPT_PROPS,
        },
      },
      render: (_args, v) => {
        if (v.error !== undefined && v.error !== '') return text([`DISCOURSE: ${v.error}`])
        const BADGE = { clean: '✓ 未见跨段模板', mixed: '⚠ 部分模板化', templated: '‼ 明显模板化' }
        return text([
          `${BADGE[v.verdict] ?? v.verdict} · 跨段结构 ${v.score}/100 · ${v.stats?.paragraphs ?? 0} 段 · ${v.source ?? ''}`,
          ...(v.rows ?? []).slice(0, 12).map(row => `  ${row.severity === 'high' ? '‼' : row.severity === 'medium' ? '⚠' : '·'} [${row.rule}] ${row.message}${row.fix ? ` → ${row.fix}` : ''}`),
          (v.rows ?? []).length > 12 ? `… 另有 ${v.rows.length - 12} 处` : '',
          ...(v.limitations ?? []).map(note => `※ ${note}`),
          v.note,
        ])
      },
    },
    async execute(args, exec) {
      const loaded = await loadSource(ctx, args, exec, 'DISCOURSE')
      if (loaded.error !== undefined) {
        return { ok: false, verdict: 'clean', score: 0, stats: {}, rows: [], todos: [], limitations: [], coverage: {}, note: '', source: String(args?.file ?? '(inline)'), format: 'txt', error: loaded.error }
      }
      const rc = await projectConfig(ctx, exec)
      const eff = rc.merged?.effective ?? {}
      const out = scanDiscourse(loaded.raw, {
        format: loaded.format ?? 'tex',
        limits: {
          ...discourseLimitsFrom(eff),
          ...(positiveNumber(args?.closerShare) ? { closerShare: args.closerShare } : {}),
          ...(positiveNumber(args?.transitionShare) ? { transitionShare: args.transitionShare } : {}),
          ...(positiveNumber(args?.rhythmCv) ? { rhythmCv: args.rhythmCv } : {}),
          ...(positiveNumber(args?.minParagraphs) ? { minParagraphs: args.minParagraphs } : {}),
        },
      })
      return { ...out, source: loaded.source || '(inline)', format: loaded.format ?? 'tex', error: '', ...configReceipt(rc) }
    },
  }
}

/**
 * Body-claim versus figure/table number reconciliation.
 */
function figmatchTool(config, ctx) {
  return {
    name: 'polish_figmatch',
    description: '正文数字与图表数字一致性核对（零 token、纯本地、只读）：抽出每个 figure/table 的题注与表体数值，再抽出正文里引用了它并给出数字的句子，逐条比对，报出六类问题——absent（正文给了具体数值但图表里一个数都没有）、drift（正文 40% 而表里 35%）、ambiguity（0.4 倍 / 40% / 40 个百分点数值相同但语义不同）、unit（单位不同族且数值不对应）、direction（正文称下降而表内首末值递增）、unmatched/dangling（无法唯一配对 / 引用了源里不存在的图表）。配对先按量纲分桶（百分比只与百分比、倍数只与倍数、带单位量只与带单位量），所以一句里有两个数也能各自核对，且同量纲唯一配对的每一对都单独判定，不会只看第一对；40% 永远不会拿去和 120 epochs 比。正文引用支持 \\ref 标签、Figure/Table 编号、图/表与 Fig./Tab. 缩写，数字编号（如 Table 2）按文档顺序解析到第 N 个同类图表，与 \\label 命名无关；判定仍然保守：凑不出唯一同量纲配对就报 unmatched 交人工，宁可漏判也不编造冲突；\\cite 键、年份、章节号、$公式$ 内的数字全部排除。图片像素里的数值不可见，这类边界写进 limitations。',
    parameters: {
      file: { type: 'string', description: 'Manuscript path relative to the working directory.' },
      text: { type: 'string', description: 'Inline source instead of a file.' },
      format: { type: 'string', description: 'Override format detection (tex/typ/md/txt).' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          verdict: { type: 'string', enum: ['clean', 'warn', 'risk'] },
          stats: { type: 'object', additionalProperties: true },
          artifacts: { type: 'array', items: { type: 'object', additionalProperties: true } },
          rows: { type: 'array', items: { type: 'object', additionalProperties: true } },
          todos: { type: 'array', items: { type: 'string' } },
          limitations: { type: 'array', items: { type: 'string' } },
          note: { type: 'string' },
          source: { type: 'string' },
          format: { type: 'string' },
          error: { type: 'string' },
        },
      },
      render: (_args, v) => {
        if (v.error !== undefined && v.error !== '') return text([`FIGMATCH: ${v.error}`])
        const s = v.stats ?? {}
        const badge = { clean: '✓ 一致', warn: '⚠ 待核', risk: '‼ 冲突' }[v.verdict] ?? v.verdict
        return text([
          `${badge} — 图表数字核对 · ${v.source ?? ''}`,
          `图 ${s.figures ?? 0} · 表 ${s.tables ?? 0} · 带数字的引用句 ${s.claims ?? 0} · 可配对 ${s.compared ?? 0}（一致 ${s.matched ?? 0}）`,
          `冲突 ${s.conflicts ?? 0} · 表述歧义 ${s.ambiguities ?? 0} · 无法判定 ${s.unknown ?? 0}${s.omitted ? ` · 截断 ${s.omitted}` : ''}`,
          ...(v.rows ?? []).slice(0, 12).map(row => `  ${row.severity === 'high' ? '‼' : row.severity === 'medium' ? '⚠' : '·'} [${row.rule}] ${row.key} 行${row.bodyLine ?? row.line ?? 0} ${row.message}${row.fix ? ` → ${row.fix}` : ''}`),
          ...(v.limitations ?? []).map(note => `※ ${note}`),
          v.note,
        ])
      },
    },
    async execute(args, exec) {
      const loaded = await loadSource(ctx, args, exec, 'FIGMATCH')
      if (loaded.error !== undefined) {
        return { ok: false, verdict: 'clean', stats: {}, artifacts: [], rows: [], todos: [], limitations: [], note: '', source: String(args?.file ?? '(inline)'), format: 'txt', error: loaded.error }
      }
      const out = checkFigureNumbers(loaded.raw, { format: loaded.format ?? 'tex' })
      const { error: _drop, ...rest } = out
      return { ...rest, todos: figmatchTodos(out), source: loaded.source || '(inline)', format: loaded.format ?? 'tex', error: String(out.error ?? '') }
    },
  }
}

/**
 * Persistent author-voice profile: sample the writer, learn their decisions.
 */
function voiceTool(config, ctx) {
  return {
    name: 'polish_voice',
    description: '作者声音画像（按项目持久化）：把 lib/voice 的指纹从「每次现算」变成越用越准的个人画像。action=show 读当前画像；action=refresh 采样若干份作者自己的稿件（files 或 sampleText）合并成 baseline；action=record 上报一次逐条采纳/否决决定（patchId/kind/tell/adopted/original/replacement），同一个 patchId 只记一次；action=derive 从 baseline + 决策账本推出习惯短句（样本不足时只给 low 置信，不硬编偏好），并可拿到注入云端改写提示词的契约文本；action=reset 清空。画像写在工作区 .dsh-paper-polish/voice.json，损坏时先备份再重建，绝不静默覆盖用户数据。polish_humanize 与 polish_rewrite 会自动读这份画像并把「离本人多远」带进结果。',
    parameters: {
      action: { type: 'string', enum: ['show', 'refresh', 'record', 'derive', 'reset'], description: 'What to do; default show.' },
      files: { type: 'array', items: { type: 'string' }, description: 'action=refresh: author manuscripts (workspace-relative) to sample.' },
      sampleText: { type: 'string', description: 'action=refresh: one inline sample instead of files.' },
      patchId: { type: 'string', description: 'action=record: stable id of the patch row.' },
      kind: { type: 'string', description: 'action=record: edit class (diction/throat-clearing/emdash/…).' },
      tell: { type: 'string', description: 'action=record: GPT tell id when known.' },
      adopted: { type: 'boolean', description: 'action=record: true when the author kept the edit.' },
      original: { type: 'string', description: 'action=record: text before the edit.' },
      replacement: { type: 'string', description: 'action=record: text after the edit.' },
      persist: { type: 'boolean', description: 'action=derive: write habits back; default true.' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          action: { type: 'string' },
          exists: { type: 'boolean' },
          samples: { type: 'integer' },
          sentences: { type: 'integer' },
          decisions: { type: 'integer' },
          confidence: { type: 'string', enum: ['low', 'medium', 'high'] },
          habits: { type: 'array', items: { type: 'object', additionalProperties: true } },
          learned: { type: 'object', additionalProperties: true },
          baseline: { type: 'object', additionalProperties: true },
          sources: { type: 'array', items: { type: 'object', additionalProperties: true } },
          prompt: { type: 'string' },
          recorded: { type: 'boolean' },
          reason: { type: 'string' },
          added: { type: 'integer' },
          skipped: { type: 'integer' },
          removed: { type: 'integer' },
          path: { type: 'string' },
          error: { type: 'string' },
        },
      },
      render: (_args, v) => {
        if (v.error !== undefined && v.error !== '') return text([`VOICE(${v.action}): ${v.error}`])
        return text([
          `声音画像 · ${v.action} · ${v.exists ? '已建立' : '尚无画像'}`,
          `样本 ${v.samples ?? 0} 份 / ${v.sentences ?? 0} 句 · 逐条决定 ${v.decisions ?? 0} 次 · 置信 ${v.confidence ?? 'low'}`,
          ...(v.habits ?? []).slice(0, 10).map(row => `  · ${row.text}${row.confidence === 'low' ? '（低置信）' : ''}`),
          v.reason ? `→ ${v.reason}` : '',
          v.path ? `落盘：${v.path}` : '',
        ])
      },
    },
    async execute(args, exec) {
      const action = String(args?.action ?? 'show')
      const where = await workspaceOf(ctx, exec)
      if (where.error !== undefined) {
        return { ok: false, action, exists: false, samples: 0, sentences: 0, decisions: 0, confidence: 'low', habits: [], learned: {}, baseline: {}, sources: [], prompt: '', recorded: false, reason: '', added: 0, skipped: 0, removed: 0, path: '', error: where.error }
      }
      const cwd = where.cwd
      const fail = (error, extra = {}) => ({ ok: false, action, exists: false, samples: 0, sentences: 0, decisions: 0, confidence: 'low', habits: [], learned: {}, baseline: {}, sources: [], prompt: '', recorded: false, reason: '', added: 0, skipped: 0, removed: 0, path: '', error, ...extra })
      if (action === 'refresh') {
        const list = Array.isArray(args?.files) ? args.files.filter(x => typeof x === 'string' && x !== '') : []
        const samples = []
        for (const rel of list.slice(0, 12)) {
          const one = await loadSource(ctx, { file: rel }, exec, 'VOICE')
          if (one.error === undefined) samples.push({ label: rel, text: one.raw })
        }
        if (typeof args?.sampleText === 'string' && args.sampleText.trim() !== '') samples.push({ label: '(inline)', text: args.sampleText })
        if (samples.length === 0) return fail('没有可采样的文本：传 files 或 sampleText')
        const out = await refreshBaseline(cwd, samples, { replace: args?.replace === true })
        const profile = out.profile ?? {}
        return {
          ok: out.ok, action, exists: true, samples: profile.samples ?? 0,
          sentences: profile.baseline?.sentences ?? 0, decisions: profile.learned?.decisions ?? 0,
          confidence: (profile.baseline?.sentences ?? 0) >= 24 ? 'medium' : 'low',
          habits: profile.habits ?? [], learned: profile.learned ?? {}, baseline: profile.baseline ?? {},
          sources: profile.sources ?? [], prompt: voicePromptBlock(profile),
          recorded: false, reason: '', added: out.added, skipped: out.skipped, removed: 0,
          path: out.path ?? '', error: out.error ?? '',
        }
      }
      if (action === 'record') {
        const out = await recordDecision(cwd, {
          patchId: String(args?.patchId ?? ''),
          kind: String(args?.kind ?? 'edit'),
          ...(args?.tell ? { tell: String(args.tell) } : {}),
          adopted: args?.adopted === true,
          original: String(args?.original ?? ''),
          replacement: String(args?.replacement ?? ''),
        })
        const stored = await loadProfile(cwd)
        return {
          ok: out.ok, action, exists: true, samples: stored.profile.samples ?? 0,
          sentences: stored.profile.baseline?.sentences ?? 0, decisions: stored.profile.learned?.decisions ?? 0,
          confidence: 'low', habits: stored.profile.habits ?? [], learned: out.learned ?? stored.profile.learned ?? {},
          baseline: stored.profile.baseline ?? {}, sources: stored.profile.sources ?? [],
          prompt: voicePromptBlock(stored.profile), recorded: out.recorded === true,
          reason: out.reason ?? '', added: 0, skipped: 0, removed: 0, path: out.path ?? '', error: out.error ?? '',
        }
      }
      if (action === 'derive') {
        const out = await deriveHabits(cwd, { persist: args?.persist !== false })
        const stored = await loadProfile(cwd)
        return {
          ok: out.ok, action, exists: true, samples: stored.profile.samples ?? 0,
          sentences: stored.profile.baseline?.sentences ?? 0, decisions: stored.profile.learned?.decisions ?? 0,
          confidence: out.confidence ?? 'low', habits: out.habits ?? [], learned: stored.profile.learned ?? {},
          baseline: stored.profile.baseline ?? {}, sources: stored.profile.sources ?? [],
          prompt: voicePromptBlock({ ...stored.profile, habits: out.habits ?? [] }),
          recorded: false, reason: '', added: out.added ?? 0, skipped: 0, removed: out.removed ?? 0,
          path: out.path ?? '', error: out.error ?? '',
        }
      }
      if (action === 'reset') {
        const out = await resetProfile(cwd)
        return { ...fail(out.error ?? '', { ok: out.ok, path: out.path ?? '' }) }
      }
      const stored = await loadProfile(cwd)
      const profile = stored.profile
      return {
        ok: true, action, exists: stored.exists === true, samples: profile.samples ?? 0,
        sentences: profile.baseline?.sentences ?? 0, decisions: profile.learned?.decisions ?? 0,
        confidence: (profile.habits ?? []).some(row => row.confidence === 'high') ? 'high' : (profile.baseline?.sentences ?? 0) >= 24 ? 'medium' : 'low',
        habits: profile.habits ?? [], learned: profile.learned ?? {}, baseline: profile.baseline ?? {},
        sources: profile.sources ?? [], prompt: voicePromptBlock(profile),
        recorded: false, reason: '', added: 0, skipped: 0, removed: 0, path: '', error: stored.error ?? '',
      }
    },
  }
}

/** A finite number greater than zero. */
function positiveNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

/**
 * Register tools, the always-on loop section, and the on-demand skill.
 * @param {object} ctx - Cordis host context.
 * @param {object} [config] - bundle row config (the patch layer wins over defaults).
 */
export function apply(ctx, config) {
  const cfg = resolveConfig(config)

  ctx.effect(() => ctx.tools.register(withSanitize(scanTool(cfg, ctx))), 'paper-polish: polish_scan tool')
  ctx.effect(() => ctx.tools.register(withSanitize(checkTool(cfg, ctx))), 'paper-polish: polish_check tool')
  ctx.effect(() => ctx.tools.register(withSanitize(vocabTool())), 'paper-polish: polish_vocab tool')
  ctx.effect(() => ctx.tools.register(withSanitize(modelsTool(cfg, ctx.llm))), 'paper-polish: polish_models tool')
  ctx.effect(() => ctx.tools.register(withSanitize(rewriteTool(cfg, ctx.llm, ctx))), 'paper-polish: polish_rewrite tool')
  ctx.effect(() => ctx.tools.register(withSanitize(reviewTool(cfg, ctx.llm))), 'paper-polish: polish_review tool')
  ctx.effect(() => ctx.tools.register(withSanitize(glossaryTool(cfg, ctx))), 'paper-polish: polish_glossary tool')
  ctx.effect(() => ctx.tools.register(withSanitize(applyTool(cfg, ctx))), 'paper-polish: polish_apply tool')
  ctx.effect(() => ctx.tools.register(withSanitize(pipelineTool(cfg, ctx, ctx.llm))), 'paper-polish: polish_pipeline tool')
  ctx.effect(() => ctx.tools.register(withSanitize(mathTool(cfg, ctx))), 'paper-polish: polish_math tool')
  ctx.effect(() => ctx.tools.register(withSanitize(diffTool(cfg, ctx))), 'paper-polish: polish_diff tool')
  ctx.effect(() => ctx.tools.register(withSanitize(versionsTool(cfg, ctx))), 'paper-polish: polish_versions tool')
  ctx.effect(() => ctx.tools.register(withSanitize(rubricTool(cfg, ctx))), 'paper-polish: polish_rubric tool')
  ctx.effect(() => ctx.tools.register(withSanitize(refsTool(cfg, ctx))), 'paper-polish: polish_refs tool')
  ctx.effect(() => ctx.tools.register(withSanitize(traceTool(cfg, ctx))), 'paper-polish: polish_trace tool')
  ctx.effect(() => ctx.tools.register(withSanitize(humanizeTool(cfg, ctx))), 'paper-polish: polish_humanize tool')
  ctx.effect(() => ctx.tools.register(withSanitize(gptTool(cfg, ctx))), 'paper-polish: polish_gpt tool')
  ctx.effect(() => ctx.tools.register(withSanitize(translateTool(cfg, ctx, ctx.llm))), 'paper-polish: polish_translate tool')
  ctx.effect(() => ctx.tools.register(withSanitize(auditTool(cfg, ctx, ctx.llm))), 'paper-polish: polish_audit tool')
  ctx.effect(() => ctx.tools.register(withSanitize(cacheTool(cfg))), 'paper-polish: polish_cache tool')
  ctx.effect(() => ctx.tools.register(withSanitize(guardTool(cfg, ctx))), 'paper-polish: polish_guard tool')
  ctx.effect(() => ctx.tools.register(withSanitize(templateTool(cfg, ctx))), 'paper-polish: polish_template tool')
  ctx.effect(() => ctx.tools.register(withSanitize(queueTool(cfg, ctx, ctx.llm))), 'paper-polish: polish_queue tool')
  ctx.effect(() => ctx.tools.register(withSanitize(lintTool(cfg, ctx))), 'paper-polish: polish_lint tool')
  ctx.effect(() => ctx.tools.register(withSanitize(captionTool(cfg, ctx, ctx.llm))), 'paper-polish: polish_caption tool')
  ctx.effect(() => ctx.tools.register(withSanitize(bibTool(cfg, ctx))), 'paper-polish: polish_bib tool')
  ctx.effect(() => ctx.tools.register(withSanitize(grammarTool(cfg, ctx))), 'paper-polish: polish_grammar tool')
  ctx.effect(() => ctx.tools.register(withSanitize(statsTool(cfg, ctx))), 'paper-polish: polish_stats tool')
  ctx.effect(() => ctx.tools.register(withSanitize(preflightTool(cfg, ctx))), 'paper-polish: polish_preflight tool')
  ctx.effect(() => ctx.tools.register(withSanitize(reportTool(cfg, ctx))), 'paper-polish: polish_report tool')
  ctx.effect(() => ctx.tools.register(withSanitize(discourseTool(cfg, ctx))), 'paper-polish: polish_discourse tool')
  ctx.effect(() => ctx.tools.register(withSanitize(figmatchTool(cfg, ctx))), 'paper-polish: polish_figmatch tool')
  ctx.effect(() => ctx.tools.register(withSanitize(voiceTool(cfg, ctx))), 'paper-polish: polish_voice tool')
  ctx.effect(() => ctx.tools.register(withSanitize(englishTool(cfg, ctx))), 'paper-polish: polish_english tool')
  ctx.effect(() => ctx.tools.register(withSanitize(verifyTool(cfg, ctx))), 'paper-polish: polish_verify tool')

  if (cfg.guidance) {
    ctx.effect(() => ctx.systemPrompt.section(guidanceSection(cfg)), 'paper-polish: loop section')
  }
  if (cfg.skill) {
    ctx.effect(() => ctx.skills.register(polishSkill()), 'paper-polish: skill')
  }

  // Optional: profiles without a web server still get every tool above.
  const web = ctx.get?.('webServer')
  if (web !== undefined) {
    ctx.effect(() => web.register({ kind: 'prefix', path: '/paper-polish/api', handler: dashboardHandler(ctx, cfg) }),
      'paper-polish: dashboard api')
  }
}
