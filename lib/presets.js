/**
 * Journal style presets: per-venue thresholds and a style contract that is
 * injected into every cloud rewrite/review prompt, so output follows the venue
 * instead of generic academic English.
 * @module
 */

export const PRESETS = {
  general: {
    label: '通用学术',
    maxSentenceWords: 35,
    maxSentenceChars: 62,
    maxChangeRatio: 0.65,
    styleNote: 'Follow standard research-journal prose: active voice preferred, no promotional wording, numbers with units, citations kept verbatim.',
  },
  nature: {
    label: 'Nature 系列',
    maxSentenceWords: 28,
    maxSentenceChars: 55,
    maxChangeRatio: 0.6,
    styleNote: 'Nature-style: first person active voice ("We show…"), short declarative sentences, methods summarised not narrated, no abbreviations before definition, spell out numbers below ten, no "significant" without a test.',
  },
  ieee: {
    label: 'IEEE / ACM',
    maxSentenceWords: 32,
    maxSentenceChars: 58,
    maxChangeRatio: 0.6,
    styleNote: 'IEEE-style: American spelling, "Fig. 1" / "Table I" forms, passive voice acceptable for methods but claims must stay hedged, define acronyms at first use, do not start sentences with numerals.',
  },
  elsevier: {
    label: 'Elsevier 系列期刊',
    maxSentenceWords: 34,
    maxSentenceChars: 60,
    maxChangeRatio: 0.65,
    styleNote: 'Elsevier-style: British or American spelling consistently, Results in past tense for the authors\' actions, Discussion separates interpretation from speculation, no bullet lists in the abstract.',
  },
  cncore: {
    label: '中文核心期刊',
    maxSentenceWords: 34,
    maxSentenceChars: 58,
    maxChangeRatio: 0.65,
    styleNote: '中文期刊规范：全角标点；"本文/该文"替代"我们"；术语首次出现给英文对照；禁用"随着…的不断发展/具有重要意义"类套话；图表编号与正文引用一一对应；结论不引入新数据。',
  },
  thesis: {
    label: '学位论文',
    maxSentenceWords: 38,
    maxSentenceChars: 66,
    maxChangeRatio: 0.7,
    styleNote: '学位论文规范：章节编号完整、术语与符号表一致、"进行/给予+名词"结构尽量动词化、每章首段给出路线图式说明、参考文献引用格式与学校模板一致。',
  },
}

/**
 * Resolve one preset, tolerating unknown names.
 * @param {string} name - preset id.
 * @returns {object} preset record with its id.
 */
export function resolvePreset(name) {
  const key = typeof name === 'string' && PRESETS[name] !== undefined ? name : 'general'
  return { id: key, ...PRESETS[key] }
}

/** Preset ids, for tool descriptions. */
export const PRESET_IDS = Object.keys(PRESETS)

/**
 * Apply a preset over resolved config, leaving any threshold the user set
 * explicitly in the patch untouched.
 * @param {object} cfg - config from {@link resolveConfig}.
 * @param {string} [name] - per-call override.
 * @returns {object} config carrying `styleNote` and preset-adjusted thresholds.
 */
export function withPreset(cfg, name) {
  const preset = resolvePreset(name ?? cfg.preset)
  const explicit = cfg.explicitKeys ?? []
  const pick = (key) => (name === undefined && explicit.includes(key) ? cfg[key] : preset[key])
  return {
    ...cfg,
    preset: preset.id,
    presetLabel: preset.label,
    styleNote: preset.styleNote,
    maxSentenceWords: pick('maxSentenceWords'),
    maxSentenceChars: pick('maxSentenceChars'),
    maxChangeRatio: pick('maxChangeRatio'),
  }
}
