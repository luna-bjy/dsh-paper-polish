/**
 * Persistent author-voice profile.
 *
 * lib/voice.js computes a fingerprint from whatever text you hand it, which means
 * every rewrite session starts from zero and the "distance from the author" figure
 * is really "distance from this one passage". A writer's habits are stable across
 * papers, and the plugin already knows more than any single passage: which edits the
 * author adopted and which they vetoed, one row at a time, across sessions.
 *
 * This module stores that. Two inputs build the profile:
 *   - `baseline` — a sentence-length / connective / contraction fingerprint merged
 *     over the manuscripts the author sampled;
 *   - `learned`  — counts of adopted vs rejected edits, keyed by edit kind.
 * Only the second one makes it personal rather than generic: a category the author
 * keeps vetoing turns into an explicit "don't do this again" instruction for the
 * cloud lane, and a category they keep accepting stops being worth flagging.
 *
 * Nothing here rewrites text or calls a model. Files go through lib/store.js so the
 * path stays inside the workspace and writes are atomic.
 * @module
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { voiceProfile } from './voice.js'
import { insideWorkspace, readJson, writeText } from './store.js'

/** Where the profile lives, relative to the workspace. */
export const VOICE_RELATIVE = '.dsh-paper-polish/voice.json'

/** A habit line needs this many independent observations before it is asserted. */
const HABIT_MIN_SAMPLES = 24
/** A veto pattern needs this many decisions before it becomes an instruction. */
const HABIT_MIN_DECISIONS = 4
/** Rejection must outweigh acceptance by this factor before we say "avoid". */
const VETO_RATIO = 1.5
/** Bound the decision ledger so the file stays a review aid, not a growth log. */
const DECISION_LOG_LIMIT = 400

/**
 * A fresh, usable profile. Every field is present so callers never guard against
 * undefined on a first run.
 * @returns {object} empty profile.
 */
export function emptyProfile() {
  return {
    version: 1,
    updatedAt: 0,
    samples: 0,
    sources: [],
    baseline: {
      sentences: 0, lang: 'unknown',
      length: { histogram: [0, 0, 0, 0, 0], mean: 0, cv: 0, buckets: [8, 16, 26, 40] },
      connectives: { total: 0, contrast: 0, causal: 0, additive: 0, summary: 0 },
      contractions: { total: 0, informal: 0, acronym: 0 },
    },
    learned: { decisions: 0, kinds: {}, tells: {} },
    habits: [],
    seen: [],
  }
}

/** Read the stored profile, tolerating an absent or damaged file. */
export async function loadProfile(cwd) {
  const located = insideWorkspace(cwd, VOICE_RELATIVE)
  if (located.error !== undefined) return { profile: emptyProfile(), exists: false, error: located.error }
  const loaded = await readJson(located.path, emptyProfile())
  if (loaded.error !== undefined) {
    // Never silently overwrite a file we cannot parse: park the damaged copy first.
    let damaged = ''
    try {
      damaged = await readFile(located.path, 'utf8')
    } catch {
      damaged = ''
    }
    const backup = `${located.path}.corrupt-${Date.now()}`
    const saved = damaged === '' ? { ok: false } : await writeText(backup, damaged)
    return {
      profile: emptyProfile(), exists: false,
      error: `${loaded.error}${saved.ok ? `（原文件已备份为 ${backup.split(/[\\/]/).pop()}）` : '（备份失败，未覆盖原文件，请手工检查）'}`,
      backup: saved.ok ? backup : '',
    }
  }
  return { profile: normalise(loaded.value), exists: loaded.exists, error: '' }
}

/** Coerce whatever is on disk into the current profile shape. */
function normalise(value) {
  const base = emptyProfile()
  if (value === null || typeof value !== 'object') return base
  const profile = {
    ...base,
    ...value,
    baseline: { ...base.baseline, ...(value.baseline ?? {}) },
    learned: { ...base.learned, ...(value.learned ?? {}) },
  }
  profile.baseline.length = { ...base.baseline.length, ...(value.baseline?.length ?? {}) }
  profile.baseline.length.histogram = asNumbers(profile.baseline.length.histogram, 5)
  profile.baseline.connectives = { ...base.baseline.connectives, ...(value.baseline?.connectives ?? {}) }
  profile.baseline.contractions = { ...base.baseline.contractions, ...(value.baseline?.contractions ?? {}) }
  profile.sources = Array.isArray(value.sources) ? value.sources.slice(0, 40).map(row => ({
    label: String(row?.label ?? 'untitled'), sentences: number(row?.sentences, 0), at: number(row?.at, 0),
  })) : []
  profile.habits = Array.isArray(value.habits) ? value.habits.slice(0, 40).map(row => ({
    text: String(row?.text ?? ''), basis: String(row?.basis ?? ''), confidence: row?.confidence === 'high' ? 'high' : row?.confidence === 'medium' ? 'medium' : 'low',
  })).filter(row => row.text !== '') : []
  profile.learned.kinds = sanitizeCounts(value.learned?.kinds)
  profile.learned.tells = sanitizeCounts(value.learned?.tells)
  profile.seen = Array.isArray(value.seen) ? value.seen.slice(-DECISION_LOG_LIMIT).map(String) : []
  profile.samples = number(value.samples, profile.sources.length)
  profile.updatedAt = number(value.updatedAt, 0)
  profile.learned.decisions = number(profile.learned.decisions, 0)
  profile.version = 1
  return profile
}

/** Keep only finite numeric entries of a fixed-length array. */
function asNumbers(value, length) {
  const list = Array.isArray(value) ? value : []
  return Array.from({ length }, (_, index) => Math.max(0, number(list[index], 0)))
}

/** Numeric map with non-negative integers only. */
function sanitizeCounts(map) {
  const out = {}
  for (const [key, value] of Object.entries(map ?? {})) {
    if (value === null || typeof value !== 'object') continue
    out[String(key).slice(0, 60)] = {
      adopted: Math.max(0, Math.round(number(value.adopted, 0))),
      rejected: Math.max(0, Math.round(number(value.rejected, 0))),
      chars: Math.max(0, Math.round(number(value.chars, 0))),
    }
  }
  return out
}

function number(value, fallback) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

async function save(cwd, profile) {
  const located = insideWorkspace(cwd, VOICE_RELATIVE)
  if (located.error !== undefined) return { ok: false, error: located.error, path: '' }
  profile.updatedAt = Date.now()
  const written = await writeText(located.path, JSON.stringify(profile, null, 2))
  return written.ok ? { ok: true, path: located.path, error: '', profile } : { ok: false, error: written.error, path: located.path, profile }
}

/**
 * Merge sampled manuscripts into the baseline profile.
 * @param {string} cwd - workspace root.
 * @param {Array<{ label?: string, text: string }>} samples - the author's own prose.
 * @param {{ replace?: boolean }} [options] - replace discards the earlier merge instead of adding weight to it.
 * @returns {Promise<{ ok: boolean, profile: object, added: number, skipped: number, error: string, path: string }>} outcome.
 */
export async function refreshBaseline(cwd, samples, options = {}) {
  const list = Array.isArray(samples) ? samples : []
  const loaded = await loadProfile(cwd)
  if (loaded.error !== undefined && loaded.error !== '' && !loaded.backup) {
    // The damaged file could not be parked; refuse to write over it.
    return { ok: false, profile: loaded.profile, added: 0, skipped: 0, error: loaded.error, path: '' }
  }
  const profiles = []
  let skipped = 0
  for (const sample of list) {
    const text = String(sample?.text ?? '')
    if (text.trim().length < 40) { skipped += 1; continue }
    const profile = voiceProfile(text)
    if (profile.sentences === 0) { skipped += 1; continue }
    profiles.push({ label: String(sample?.label ?? `sample-${profiles.length + 1}`).slice(0, 60), profile })
  }
  if (profiles.length === 0) {
    return { ok: false, profile: loaded.profile, added: 0, skipped, error: '没有可用的采样文本（每份至少 40 字符且能切出句子）', path: '' }
  }
  const previous = options.replace === true ? null : loaded.profile
  const weighted = previous !== null && previous.baseline.sentences > 0
    ? [{ label: '(stored)', profile: previous.baseline }, ...profiles]
    : profiles
  const baseline = merge(weighted.map(row => row.profile))
  const merged = {
    ...loaded.profile,
    baseline,
    samples: number(loaded.profile.samples, 0) + profiles.length,
    sources: [...(previous?.sources ?? []), ...profiles.map((row, index) => ({
      label: row.label, sentences: row.profile.sentences, at: Date.now() + index,
    }))].slice(-40),
  }
  const stored = await save(cwd, merged)
  return {
    ok: stored.ok, profile: stored.profile ?? merged, added: profiles.length, skipped,
    error: stored.error ?? '', path: stored.path ?? '',
  }
}

/** Weighted merge of voice profiles (weight = sentence count). */
function merge(profiles) {
  const list = profiles.filter(row => row && number(row.sentences, 0) > 0)
  const total = list.reduce((sum, row) => sum + number(row.sentences, 0), 0)
  if (total === 0) return emptyProfile().baseline
  /** Weighted mean of `read(row, path)` across the sample set. */
  const wmean = path => round3(list.reduce((sum, row) => sum + number(read(row, path), 0) * (number(row.sentences, 0) / total), 0))
  const histogram = Array.from({ length: 5 }, (_, index) => round3(list.reduce((sum, row) => sum + number(row.length?.histogram?.[index], 0) * (number(row.sentences, 0) / total), 0)))
  const langs = list.map(row => row.lang ?? 'unknown')
  const count = value => langs.filter(item => item === value).length
  const lang = count('mixed') > list.length / 2 ? 'mixed'
    : count('zh') > count('en') ? 'zh' : count('en') > count('zh') ? 'en' : 'mixed'
  return {
    sentences: total,
    lang,
    length: {
      histogram,
      mean: wmean('length.mean'),
      cv: wmean('length.cv'),
      buckets: list[0]?.length?.buckets ?? [8, 16, 26, 40],
    },
    connectives: {
      total: wmean('connectives.total'), contrast: wmean('connectives.contrast'),
      causal: wmean('connectives.causal'), additive: wmean('connectives.additive'),
      summary: wmean('connectives.summary'),
    },
    contractions: {
      total: wmean('contractions.total'), informal: wmean('contractions.informal'),
      acronym: wmean('contractions.acronym'),
    },
  }
}

function read(obj, path) {
  return path.split('.').reduce((node, key) => (node === null || node === undefined ? undefined : node[key]), obj)
}

function round3(value) { return Math.round(Number(value) * 1000) / 1000 }

/**
 * Record one adopt / veto decision. Idempotent per patch id, so a panel that
 * re-submits the same row cannot skew the profile.
 * @param {string} cwd - workspace root.
 * @param {{ patchId: string, kind?: string, tell?: string, adopted: boolean, original?: string, replacement?: string, file?: string }} decision - what happened.
 * @returns {Promise<{ ok: boolean, recorded: boolean, reason: string, learned: object, error: string, path: string }>} outcome.
 */
export async function recordDecision(cwd, decision) {
  const patchId = String(decision?.patchId ?? '').trim()
  if (patchId === '') return { ok: false, recorded: false, reason: 'missing-id', learned: {}, error: '需要 patchId', path: '' }
  const original = String(decision?.original ?? '')
  const replacement = String(decision?.replacement ?? '')
  if (original === replacement) {
    return { ok: true, recorded: false, reason: 'no-op', learned: {}, error: '', path: '' }
  }
  const loaded = await loadProfile(cwd)
  const profile = loaded.profile
  if (profile.seen.includes(patchId)) {
    return { ok: true, recorded: false, reason: 'already-recorded', learned: profile.learned, error: '', path: '' }
  }
  const kind = String(decision?.kind ?? 'edit').slice(0, 60) || 'edit'
  const bucket = profile.learned.kinds[kind] ?? { adopted: 0, rejected: 0, chars: 0 }
  const adopted = decision?.adopted === true
  if (adopted) bucket.adopted += 1
  else bucket.rejected += 1
  bucket.chars += Math.abs(replacement.length - original.length)
  profile.learned.kinds[kind] = bucket
  if (decision?.tell) {
    const tell = String(decision.tell).slice(0, 60)
    const t = profile.learned.tells[tell] ?? { adopted: 0, rejected: 0, chars: 0 }
    if (adopted) t.adopted += 1
    else t.rejected += 1
    t.chars += Math.abs(replacement.length - original.length)
    profile.learned.tells[tell] = t
  }
  profile.learned.decisions += 1
  profile.seen = [...profile.seen, patchId].slice(-DECISION_LOG_LIMIT)
  const stored = await save(cwd, profile)
  return { ok: stored.ok, recorded: true, reason: adopted ? 'adopted' : 'rejected', learned: profile.learned, error: stored.error ?? '', path: stored.path ?? '' }
}

/**
 * Turn the merged baseline and the decision ledger into habit lines a model can obey.
 * Deliberately conservative: a signal has to repeat before it is stated, and weak
 * evidence is labelled `low` rather than hidden.
 * @param {string} cwd - workspace root.
 * @param {{ persist?: boolean }} [options] - persist writes the refreshed habits back.
 * @returns {Promise<{ ok: boolean, habits: object[], added: number, removed: number, confidence: string, error: string, path: string }>} outcome.
 */
export async function deriveHabits(cwd, options = {}) {
  const loaded = await loadProfile(cwd)
  const profile = loaded.profile
  const before = profile.habits.length
  const habits = []
  const baseline = profile.baseline ?? {}
  const sentences = number(baseline.sentences, 0)

  if (sentences >= HABIT_MIN_SAMPLES) {
    const mean = number(baseline.length?.mean, 0)
    const cv = number(baseline.length?.cv, 0)
    if (mean > 0) habits.push({ text: `作者句长中位约 ${Math.round(mean)} 词，改写后不要普遍变长`, basis: `${sentences} 句样本的句长均值`, confidence: sentences >= HABIT_MIN_SAMPLES * 4 ? 'high' : 'medium' })
    if (cv > 0) habits.push({ text: `句长参差度 ${round3(cv)}（CV）：${cv < 0.28 ? '作者本身节奏偏均匀，不必强行拉大参差' : '作者节奏起伏明显，改写别磨平'}`, basis: '句长变异系数', confidence: sentences >= HABIT_MIN_SAMPLES * 4 ? 'high' : 'medium' })
    const conn = baseline.connectives ?? {}
    const leading = ['contrast', 'causal', 'additive', 'summary']
      .map(key => ({ key, value: number(conn[key], 0) }))
      .sort((a, b) => b.value - a.value)[0]
    const NAMES = { contrast: '转折', causal: '因果', additive: '递进', summary: '总结' }
    if (leading && leading.value > 0.12) {
      habits.push({ text: `作者惯用${NAMES[leading.key]}型衔接（每句 ${round3(leading.value)} 次），保留这种桥梁类型而不是换成别的`, basis: '连接词分类计数', confidence: 'medium' })
    }
    if (number(baseline.contractions?.informal, 0) < 0.02) {
      habits.push({ text: '作者不用缩写式口语（don\'t 类），改写也不要引入', basis: '非正式缩写密度≈0', confidence: 'medium' })
    }
  }

  for (const [kind, counts] of Object.entries(profile.learned?.kinds ?? {})) {
    const total = counts.adopted + counts.rejected
    if (total < HABIT_MIN_DECISIONS) continue
    if (counts.rejected >= counts.adopted * VETO_RATIO && counts.rejected >= 2) {
      habits.push({ text: `作者反复否决「${kind}」类改动（${counts.rejected} 拒 / ${counts.adopted} 采），除非明确要求不要做这类改动`, basis: `${total} 次逐条决策`, confidence: total >= HABIT_MIN_DECISIONS * 3 ? 'high' : 'medium' })
    } else if (counts.adopted >= counts.rejected * VETO_RATIO && counts.adopted >= 3) {
      habits.push({ text: `作者稳定接受「${kind}」类改动（${counts.adopted} 采 / ${counts.rejected} 拒），可以批量处理`, basis: `${total} 次逐条决策`, confidence: total >= HABIT_MIN_DECISIONS * 3 ? 'high' : 'medium' })
    }
  }

  const profile2 = { ...profile, habits: habits.slice(0, 20) }
  let path = ''
  let error = ''
  if (options.persist !== false) {
    const stored = await save(cwd, profile2)
    path = stored.path
    error = stored.error
    if (!stored.ok) return { ok: false, habits, added: 0, removed: before, confidence: 'low', error, path }
  }
  const confidence = sentences < HABIT_MIN_SAMPLES || (profile.learned?.decisions ?? 0) < HABIT_MIN_DECISIONS ? 'low'
    : habits.some(row => row.confidence === 'high') ? 'high' : 'medium'
  return { ok: true, habits, added: habits.length, removed: Math.max(0, before - habits.length), confidence, error, path }
}

/**
 * Rewrite-lane contract text built from the profile (mirrors glossaryBlock).
 * @param {object} profile - a loaded profile.
 * @returns {string} instructions to inject, or an explicit fallback note.
 */
export function voicePromptBlock(profile) {
  const habits = Array.isArray(profile?.habits) ? profile.habits : []
  const sentences = number(profile?.baseline?.sentences, 0)
  if (habits.length === 0) {
    return sentences === 0
      ? '作者声音画像：尚未建立（无样本）。按通用学术规范改写，并在结果里保留原文节奏，不要臆造个人风格。'
      : `作者声音画像：样本 ${sentences} 句但习惯尚未稳定，本次按通用学术规范改写，不要主动改变句长节奏。`
  }
  return [
    `作者声音画像（基于 ${sentences} 句样本与 ${number(profile?.learned?.decisions, 0)} 次逐条采纳决定）：`,
    ...habits.map(row => `- ${row.text}${row.confidence === 'low' ? '（低置信，可覆盖）' : ''}`),
    '改写必须服从以上习惯；与之冲突时优先保留作者习惯，其次才是风格统一。',
  ].join('\n')
}

/**
 * Wipe the profile but keep the file (so the shape stays reviewable in git).
 * @param {string} cwd - workspace root.
 * @returns {Promise<{ ok: boolean, error: string, path: string }>} outcome.
 */
export async function resetProfile(cwd) {
  const stored = await save(cwd, emptyProfile())
  return { ok: stored.ok, error: stored.error, path: stored.path }
}
