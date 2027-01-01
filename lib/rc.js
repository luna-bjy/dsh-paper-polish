/**
 * Project-level detector configuration (`.polishrc.json`).
 *
 * Every vocabulary in this plugin started as a curated list, but a list tuned for
 * one advisor's taste is wrong for another journal. Before this module a project
 * could only react by editing the plugin source, which is not something a writer
 * should ever have to do. `.polishrc.json` is the escape hatch: word lists and
 * thresholds, per project, with every effective value traceable to whoever set it.
 *
 * Boundary with lib/guard-rules.js, deliberately kept narrow:
 *   - guard-rules answers "what must a rewrite never touch" (protected phrases,
 *     forbidden words, retention floor, formula isolation) and is editable from the
 *     Plugin panel.
 *   - rc answers "what should the detectors consider a problem" (which words count
 *     as buzzwords, how long a sentence may run, whether a rule is enabled at all).
 *   The one overlap is a forbidden-word list, so {@link mergeRc} unions those two
 *   sources instead of letting either win, and says so in `warnings`.
 * @module
 */

import { readFile } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'

/** Filenames tried in order, nearest directory first. */
export const RC_FILENAMES = ['.polishrc.json', '.polishrc']

/** How many directories above the workspace to look (a monorepo root is enough). */
const MAX_ANCESTORS = 3

/** Thresholds that must be finite positive numbers to be honoured. */
const LIMIT_KEYS = [
  'maxSentenceWords', 'maxSentenceChars', 'passiveLimit', 'shortSectionWords',
  'minWords', 'pileUp', 'minSentenceTopics', 'window', 'threshold', 'maxWords', 'minWordsAbstract',
  'hedgingLimit', 'gptLimit',
  'closerShare', 'transitionShare', 'openerShare', 'rhythmCv', 'loopOverlap', 'minParagraphs',
  'minOverlap', 'minSectionWords',
]

/** Word-list slots a project may override, and the probe each one feeds. */
export const VOCAB_SLOTS = {
  strongClaims: 'polish_lint 的无数据强断词（STRONG）',
  buzzwords: 'polish_trace / polish_humanize 的模型腔词汇，也是 polish_scan 的 cliche_en / cliche_zh 词表：extend 追加、replace 用项目词表替换内置词法表',
  cliches: 'polish_humanize 的套话词表，也是 polish_scan 的 cliche_en / cliche_zh 词表：extend 追加检测、replace 替换内置词典并停用内置词典替换式改写',
  hedges: 'polish_lint 的限定词表：项目配置后，强断词局部窗口内出现这些词即视为已限定，不计入 hedge_no_data',
  acronymsAllow: 'polish_english 的缩写白名单（首次出现不强制展开；extend 追加到内置豁免，replace 只用项目列表）',
  acronymsDeny: 'polish_english 强制要求展开的缩写（优先于白名单与内置豁免）',
  forbidden: '禁用词（与 guard-rules 的 forbidden 合并，不互相覆盖）',
}

/** Detector families that can be switched off wholesale. */
const DETECT_KEYS = [
  'gptMarketing', 'gptAcademic', 'gptChat', 'texTidote', 'passiveDensity',
  'uncomparables', 'redundantAcronyms', 'fullwidth', 'hardPaging', 'absPaths',
  'shortSections', 'loneSubsection', 'sentenceRhythm', 'nominalisation',
]

/** Strip line and block comments without breaking them inside strings. */
function stripComments(text) {
  const src = String(text ?? '')
  let out = ''
  let inString = false
  let inBlock = false
  let quote = ''
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i]
    const next = src[i + 1]
    if (inBlock) {
      if (ch === '*' && next === '/') { inBlock = false; i += 1; out += ' ' }
      else if (ch === '\n') { out += '\n' }
      continue
    }
    if (inString) {
      out += ch
      if (ch === '\\') { out += src[i + 1] ?? ''; i += 1; continue }
      if (ch === quote) inString = false
      continue
    }
    if (ch === '"') { inString = true; quote = ch; out += ch; continue }
    if (ch === "'") { inString = true; quote = ch; out += ch; continue }
    if (ch === '/' && next === '/') { while (i < src.length && src[i] !== '\n') i += 1; out += '\n'; continue }
    if (ch === '/' && next === '*') { inBlock = true; i += 1; out += ' '; continue }
    out += ch
  }
  return out
}

/** Remove trailing commas before a closing brace or bracket. */
function dropTrailingCommas(text) {
  return String(text ?? '').replace(/,(\s*[}\]])/g, '$1')
}

/**
 * Parse rc text tolerantly (JSONC-ish: comments and trailing commas allowed).
 * @param {string} text - file content.
 * @returns {{ value: object|null, error: string }} either a parsed object or the reason it failed.
 */
export function parseRc(text) {
  const raw = String(text ?? '')
  if (raw.trim().length === 0) return { value: null, error: '文件为空' }
  try {
    const value = JSON.parse(dropTrailingCommas(stripComments(raw)))
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return { value: null, error: '顶层必须是对象（{…}）' }
    }
    return { value, error: '' }
  } catch (error) {
    return { value: null, error: `不是合法 JSON：${String(error?.message ?? error).slice(0, 160)}` }
  }
}

/**
 * Walk up from the workspace, reading the first rc file found.
 * @param {string} cwd - absolute workspace directory.
 * @param {{ path?: string, fs?: { readFile?: Function } }} [options] - explicit path (tests, monorepo pin) or injected reader.
 * @returns {Promise<{ found: boolean, path: string, rel: string, raw: string, tried: string[], error: string }>} the outcome.
 */
export async function findRc(cwd, options = {}) {
  const root = resolve(String(cwd ?? '.'))
  const tried = []
  const targets = []
  if (typeof options.path === 'string' && options.path !== '') targets.push(resolve(root, options.path))
  else {
    let dir = root
    for (let depth = 0; depth <= MAX_ANCESTORS; depth += 1) {
      for (const name of RC_FILENAMES) targets.push(join(dir, name))
      const parent = dirname(dir)
      if (parent === dir) break
      dir = parent
    }
  }
  const read = options.fs?.readFile ?? readFile
  for (const target of targets) {
    // An explicit path may not climb out of the workspace; discovered ancestors may.
    if (options.path !== undefined && !target.startsWith(root + sep) && target !== root) {
      return { found: false, path: '', rel: '', raw: '', tried, error: `配置路径越出工作区（${root}）` }
    }
    tried.push(target)
    try {
      const raw = await read(target, 'utf8')
      return { found: true, path: target, rel: target.startsWith(root + sep) ? target.slice(root.length + 1).split(sep).join('/') : target, raw: String(raw), tried, error: '' }
    } catch {
      // absent or unreadable: keep looking
    }
  }
  return { found: false, path: '', rel: '', raw: '', tried, error: '' }
}

/** True for a finite positive number. */
function positive(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

/** Normalise one word-list slot. */
function listSlot(input, warnings, name) {
  if (input === undefined || input === null) return null
  if (typeof input === 'string') return { extend: [input], replace: null }
  if (Array.isArray(input)) return { extend: input.map(String), replace: null }
  const extend = Array.isArray(input.extend) ? input.extend.map(String) : []
  const replace = Array.isArray(input.replace) ? input.replace.map(String) : null
  if (extend.length > 0 && replace !== null) {
    warnings.push({ key: `words.${name}`, reason: '同时给了 extend 与 replace，按 replace 覆盖为准', used: 'replace' })
    return { extend: [], replace }
  }
  if (extend.length === 0 && replace === null) return null
  return { extend, replace }
}

/**
 * Whitelist-normalise a parsed rc object. Unknown keys are reported, never applied
 * silently, and never fatal — a typo in a config must not disable the whole tool.
 * @param {object} obj - parsed rc content.
 * @returns {{ config: object, ignoredKeys: string[], warnings: Array<{ key: string, reason: string, used?: string }> }} normalised shape.
 */
export function normalizeRc(obj) {
  const src = obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {}
  const warnings = []
  const known = ['preset', 'project', 'limits', 'words', 'sections', 'detect', 'verify', 'glossary', 'language']
  const ignoredKeys = Object.keys(src).filter(key => !known.includes(key))
  for (const key of ignoredKeys) warnings.push({ key, reason: '未知配置项，已忽略（见 README 的 .polishrc 章节）' })

  const config = {
    preset: typeof src.preset === 'string' ? src.preset : '',
    project: typeof src.project === 'string' ? src.project.slice(0, 80) : (typeof src.project?.name === 'string' ? src.project.name.slice(0, 80) : ''),
    language: src.language === 'zh' || src.language === 'en' ? src.language : 'auto',
    limits: {},
    words: {},
    sections: { require: {}, tolerateEmpty: {} },
    detect: {},
    verify: {},
    glossary: Array.isArray(src.glossary) ? src.glossary.filter(row => row && typeof row === 'object') : [],
  }

  for (const [key, value] of Object.entries(src.limits ?? {})) {
    if (!LIMIT_KEYS.includes(key)) { warnings.push({ key: `limits.${key}`, reason: '未知阈值名，已忽略' }); continue }
    // `window` is a sentence distance: 0 legitimately means "same sentence only"
    // (see lib/bibcontext.js claimCoverage), so it is the one limit where zero is
    // a value rather than a missing threshold.
    const zeroAllowed = key === 'window' && value === 0
    if (typeof value !== 'number' || !Number.isFinite(value) || (value <= 0 && !zeroAllowed)) {
      warnings.push({ key: `limits.${key}`, reason: `阈值必须是有限正数${key === 'window' ? '（或 0）' : ''}，收到 ${JSON.stringify(value)}`, used: 'default' })
      continue
    }
    if (key === 'passiveLimit' && value > 1) { warnings.push({ key: `limits.${key}`, reason: 'passiveLimit 是 0-1 的占比，按 1 处理', used: '1' }); config.limits[key] = 1; continue }
    if (key === 'minOverlap' && value > 1) { warnings.push({ key: `limits.${key}`, reason: 'minOverlap 是 0-1 的占比，按 1 处理', used: '1' }); config.limits[key] = 1; continue }
    config.limits[key] = value
  }

  for (const [slot, note] of Object.entries(VOCAB_SLOTS)) {
    // acronyms.allow / deny are nested under `words.acronyms`; every other slot is flat.
    const rawValue = slot === 'acronymsAllow' ? src.words?.acronyms?.allow
      : slot === 'acronymsDeny' ? src.words?.acronyms?.deny
        : src.words?.[slot]
    const normalized = listSlot(rawValue, warnings, slot)
    if (normalized !== null) config.words[slot] = { ...normalized, feeds: note }
  }

  const sectionsSrc = src.sections && typeof src.sections === 'object' && !Array.isArray(src.sections) ? src.sections : null
  if (src.sections !== undefined && sectionsSrc === null) {
    warnings.push({ key: 'sections', reason: 'sections 必须是对象（{ require, tolerateEmpty }）', used: 'default' })
  }
  for (const [key, value] of Object.entries(sectionsSrc ?? {})) {
    if (key !== 'require' && key !== 'tolerateEmpty') { warnings.push({ key: `sections.${key}`, reason: '只支持 require / tolerateEmpty' }); continue }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      warnings.push({ key: `sections.${key}`, reason: '必须是「章节名 → 布尔值」的对象', used: 'default' })
      continue
    }
    for (const [section, flag] of Object.entries(value)) {
      const name = String(section).trim()
      if (name.length === 0) continue
      if (typeof flag !== 'boolean') { warnings.push({ key: `sections.${key}.${name}`, reason: '开关必须是布尔值', used: 'default' }); continue }
      config.sections[key][name] = flag
    }
  }

  for (const [key, value] of Object.entries(src.detect ?? {})) {
    if (!DETECT_KEYS.includes(key)) { warnings.push({ key: `detect.${key}`, reason: '未知探针开关，已忽略' }); continue }
    if (typeof value !== 'boolean') { warnings.push({ key: `detect.${key}`, reason: '开关必须是布尔值' }); continue }
    config.detect[key] = value
  }

  const verifySrc = src.verify && typeof src.verify === 'object' && !Array.isArray(src.verify) ? src.verify : null
  if (src.verify !== undefined && verifySrc === null) {
    warnings.push({ key: 'verify', reason: 'verify 必须是对象（{ checks, strict, maxScoreDrop }）', used: 'default' })
  }
  for (const [key, value] of Object.entries(verifySrc ?? {})) {
    if (key === 'checks') {
      if (!Array.isArray(value)) {
        warnings.push({ key: 'verify.checks', reason: 'checks 必须是模块 id 字符串数组', used: 'default' })
        continue
      }
      const rawChecks = value.filter(item => typeof item === 'string').map(item => item.trim().toLowerCase()).filter(Boolean)
      const checks = [...new Set(rawChecks)]
      if (checks.length === 0) {
        warnings.push({ key: 'verify.checks', reason: 'checks 为空或没有有效字符串，按默认全部模块', used: 'default' })
        continue
      }
      config.verify.checks = checks
      if (rawChecks.length !== value.length) {
        warnings.push({ key: 'verify.checks', reason: '已忽略非字符串或空白的模块 id', used: `${checks.length} 个` })
      }
    } else if (key === 'strict') {
      if (typeof value !== 'boolean') {
        warnings.push({ key: 'verify.strict', reason: '开关必须是布尔值', used: 'default' })
        continue
      }
      config.verify.strict = value
    } else if (key === 'maxScoreDrop') {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
        warnings.push({ key: 'verify.maxScoreDrop', reason: 'maxScoreDrop 必须是非负有限数', used: 'default' })
        continue
      }
      config.verify.maxScoreDrop = value
    } else {
      warnings.push({ key: `verify.${key}`, reason: '只支持 checks / strict / maxScoreDrop，已忽略' })
    }
  }

  return { config, ignoredKeys, warnings }
}

/** Copy-on-write merge helper that records where each key came from. */
function absorb(target, incoming, origin, overridden) {
  for (const [key, value] of Object.entries(incoming ?? {})) {
    if (value === undefined) continue
    if (target[key] !== undefined && target[key] !== value) overridden.push({ key, from: origin })
    target[key] = value
  }
}

/**
 * Layer the four configuration sources into what a run will actually use.
 * Precedence: built-in defaults &lt; preset &lt; `.polishrc` &lt; workspace guard-rules &lt; per-call arguments.
 * @param {{ defaults?: object, preset?: object, rc?: object, rules?: object, call?: object }} layers - whatever is available; absent layers are skipped.
 * @returns {{ effective: object, sources: object, overridden: Array<{ key: string, from: string }>, warnings: Array<object>, ignoredKeys: string[], forbidden: string[] }} merged view.
 */
export function mergeRc(layers = {}) {
  const overridden = []
  const warnings = []
  const ignoredKeys = []
  const sources = {}
  const effective = { limits: {}, words: {}, detect: {}, verify: {}, sections: { require: {}, tolerateEmpty: {} }, glossary: [] }

  const apply = (name, cfg) => {
    if (!cfg) return
    if (Object.keys(cfg.limits ?? {}).length > 0) sources.limits ??= name
    absorb(effective.limits, cfg.limits, name, overridden)
    for (const [slot, value] of Object.entries(cfg.words ?? {})) {
      if (effective.words[slot] === undefined) effective.words[slot] = { extend: [], replace: null, ...(value.feeds ? { feeds: value.feeds } : {}) }
      const target = effective.words[slot]
      if (Array.isArray(value.replace)) { target.replace = value.replace; target.extend = []; target.from = name }
      if (Array.isArray(value.extend) && value.extend.length > 0) target.extend = [...new Set([...target.extend, ...value.extend])]
      if (value.from === undefined && target.extend.length > 0) target.from = name
      sources.words ??= name
    }
    absorb(effective.detect, cfg.detect, name, overridden)
    if (Object.keys(cfg.verify ?? {}).length > 0) sources.verify ??= name
    absorb(effective.verify, cfg.verify, name, overridden)
    absorb(effective.sections.require, cfg.sections?.require, name, overridden)
    absorb(effective.sections.tolerateEmpty, cfg.sections?.tolerateEmpty, name, overridden)
    if (Array.isArray(cfg.glossary) && cfg.glossary.length > 0) effective.glossary = cfg.glossary
    if (cfg.preset && !effective.preset) effective.preset = cfg.preset
    if (cfg.project && !effective.project) effective.project = cfg.project
    if (cfg.language && cfg.language !== 'auto' && !effective.language) effective.language = cfg.language
  }

  apply('defaults', layers.defaults)
  if (layers.preset) {
    sources.preset = layers.preset.source ?? 'preset'
    apply(layers.preset.source ?? 'preset', layers.preset.config ?? layers.preset)
  }
  if (layers.rc) {
    sources.rc = layers.rc.path ?? '.polishrc'
    apply('rc', layers.rc.config ?? layers.rc)
    ignoredKeys.push(...(layers.rc.ignoredKeys ?? []))
    warnings.push(...(layers.rc.warnings ?? []))
  }
  // guard-rules.json stores the list as `forbiddenKeywords`; older callers may
  // pass a plain `forbidden` array. Accept both so the workspace ban list is
  // never silently dropped from the merged result.
  const rulesForbidden = Array.isArray(layers.rules?.forbiddenKeywords)
    ? layers.rules.forbiddenKeywords.map(String)
    : (Array.isArray(layers.rules?.forbidden) ? layers.rules.forbidden.map(String) : [])
  if (layers.rules) {
    const rules = layers.rules
    sources.rules = 'guard-rules.json'
    const fromRules = { limits: {}, words: {} }
    if (positive(rules.minRetention)) fromRules.limits.minRetention = rules.minRetention
    if (positive(rules.maxChangeRatio)) fromRules.limits.maxChangeRatio = rules.maxChangeRatio
    if (Array.isArray(rules.protectedPhrases) && rules.protectedPhrases.length > 0) fromRules.words.protectedPhrases = { extend: rules.protectedPhrases.map(String) }
    if (rulesForbidden.length > 0) fromRules.words.forbidden = { extend: [...rulesForbidden] }
    apply('rules', fromRules)
  }
  if (layers.call) {
    sources.call = '本次调用参数'
    apply('call', layers.call)
  }

  // A forbidden list is additive on purpose: whichever source wrote it, the writer
  // meant "never let this word through". An rc layer may arrive wrapped by
  // normalizeRc (`{ config, warnings }`), so unwrap each layer the same way `apply`
  // already does.
  const unwrap = layer => layer?.config ?? layer
  const rcView = unwrap(layers.rc)
  const forbidden = new Set()
  for (const slot of [layers.defaults?.words?.forbidden, rcView?.words?.forbidden, { extend: rulesForbidden }, layers.call?.words?.forbidden]) {
    for (const word of slot?.extend ?? slot?.replace ?? slot ?? []) forbidden.add(String(word))
  }
  const merged = [...forbidden]
  if (rulesForbidden.length > 0 && rcView?.words?.forbidden) {
    warnings.push({ key: 'words.forbidden', reason: 'guard-rules 与 .polishrc 都给了禁用词，已合并去重（不互相覆盖）', used: `${merged.length} 条` })
  }

  return { effective, sources, overridden, warnings, ignoredKeys, forbidden: merged }
}

/**
 * Human-readable summary of what is in force, for the tool output and the panel.
 * @param {{ effective: object, sources: object, forbidden?: string[] }} merged - output of {@link mergeRc}.
 * @returns {string} Chinese summary lines.
 */
export function describeRc(merged) {
  const eff = merged?.effective ?? {}
  const limits = Object.entries(eff.limits ?? {})
  const words = Object.entries(eff.words ?? {})
  const off = Object.entries(eff.detect ?? {}).filter(([, value]) => value === false).map(([key]) => key)
  const verify = eff.verify ?? {}
  const verifyBits = [
    Array.isArray(verify.checks) && verify.checks.length > 0 ? `checks=${verify.checks.join(',')}` : '',
    verify.strict === true ? 'strict=true' : '',
    verify.maxScoreDrop !== undefined ? `maxScoreDrop=${verify.maxScoreDrop}` : '',
  ].filter(Boolean)
  return [
    eff.preset ? `preset=${eff.preset}` : 'preset=默认',
    limits.length ? `阈值 ${limits.map(([key, value]) => `${key}=${value}`).join(' ')}` : '阈值全部默认',
    words.length ? `词表 ${words.map(([slot, value]) => `${slot}${value.replace ? `[覆盖 ${value.replace.length}]` : `[+${value.extend.length}]`}`).join(' ')}` : '词表全部内置',
    merged?.forbidden?.length ? `禁用词 ${merged.forbidden.length} 条` : '',
    off.length ? `已关闭探针 ${off.join(',')}` : '',
    verifyBits.length ? `二次验证 ${verifyBits.join(' ')}` : '',
    Object.keys(merged?.sources ?? {}).length ? `来源 ${Object.entries(merged.sources).map(([key, value]) => `${key}:${value}`).join(' ')}` : '',
  ].filter(Boolean).join(' · ')
}

/**
 * Resolve one vocabulary slot into the list a detector should actually use.
 * @param {object} effective - `merged.effective`.
 * @param {string} slot - a key of {@link VOCAB_SLOTS}.
 * @param {string[]} fallback - the built-in list.
 * @returns {{ list: string[], mode: 'builtin'|'extended'|'replaced' }} resolved vocabulary.
 */
export function vocabulary(effective, slot, fallback = []) {
  const entry = effective?.words?.[slot]
  if (!entry) return { list: [...fallback], mode: 'builtin' }
  if (Array.isArray(entry.replace) && entry.replace.length > 0) return { list: [...entry.replace], mode: 'replaced' }
  return { list: [...new Set([...fallback, ...entry.extend])], mode: 'extended' }
}

/**
 * Read one threshold with the same precedence used everywhere else.
 * @param {object} effective - `merged.effective`.
 * @param {string} key - limit name.
 * @param {number} fallback - built-in value.
 * @returns {number} the effective number.
 */
export function limit(effective, key, fallback) {
  const value = effective?.limits?.[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

/**
 * Whether a detector family is switched on.
 * @param {object} effective - `merged.effective`.
 * @param {string} key - a {@link DETECT_KEYS} entry.
 * @returns {boolean} true unless explicitly disabled.
 */
export function enabled(effective, key) {
  return effective?.detect?.[key] !== false
}
