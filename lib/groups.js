/**
 * Batch adoption for structured patches.
 *
 * `polish_apply action=patch` can adopt one row at a time, which is the right
 * granularity for a review of three edits and the wrong one for a review of
 * thirty. This module groups rows by what they actually are, turns a rule into an
 * id set without touching the text, and applies a chosen subset while re-checking
 * the fact invariant after every single edit — because a batch is exactly where a
 * stray number change stops being visible.
 *
 * Nothing here edits files or calls a model; it is pure decision support on top of
 * the patch engine in lib/patch.js.
 * @module
 */

import { applyPatches } from './patch.js'
import { extractNumbers, extractCitations } from './text.js'

/** Dimensions a reviewer can group by. Unknown values fall back to 'kind'. */
export const GROUP_DIMENSIONS = ['kind', 'tell', 'risk', 'probe', 'section', 'size']

/** A change this short is a typo-level touch; this long usually re-casts a clause. */
const MICRO_CHARS = 3
const CLAUSE_CHARS = 40

/** A patch row is normalised into this shape before grouping. */
function rowOf(patch, index) {
  const original = String(patch?.original ?? '')
  const replacement = String(patch?.replacement ?? '')
  const delta = Math.abs(replacement.length - original.length)
  const size = delta <= MICRO_CHARS ? 'micro' : delta <= CLAUSE_CHARS ? 'clause' : 'recast'
  return {
    id: String(patch?.id ?? `p${index + 1}`),
    offset: Number.isFinite(Number(patch?.offset)) ? Number(patch?.offset) : 0,
    original,
    replacement,
    kind: String(patch?.kind ?? patch?.label ?? 'edit'),
    ...(patch?.tell !== undefined ? { tell: String(patch.tell) } : {}),
    ...(patch?.probe !== undefined ? { probe: String(patch.probe) } : {}),
    ...(patch?.line !== undefined ? { line: Number(patch.line) || 0 } : {}),
    ...(patch?.why !== undefined ? { why: String(patch.why) } : {}),
    size,
    risk: riskOf(original, replacement),
  }
}

/** Citation markers as a flat list (lib/text.js returns them split by style). */
function citeSet(text) {
  const found = extractCitations(text)
  return [...(found?.brackets ?? []), ...(found?.authorYear ?? [])]
}

/**
 * Does this edit move a fact? Numbers and citation keys are the two things a
 * rewrite may not change on its own, so they decide the risk class up front.
 * @param {string} original - text being replaced.
 * @param {string} replacement - proposed text.
 * @returns {'safe'|'needs-eye'|'blocked'} risk class.
 */
export function riskOf(original, replacement) {
  const from = String(original ?? '')
  const to = String(replacement ?? '')
  const numbersBefore = extractNumbers(from)
  const numbersAfter = extractNumbers(to)
  const citesBefore = citeSet(from)
  const citesAfter = citeSet(to)
  const same = (a, b) => [...a].sort().join('|') === [...b].sort().join('|')
  if (numbersBefore.length > 0 && !same(numbersBefore, numbersAfter)) return 'blocked'
  if (citesBefore.length > 0 && !same(citesBefore, citesAfter)) return 'blocked'
  if (numbersBefore.length > 0 || citesBefore.length > 0) return 'needs-eye'
  // Capitalisation of a proper noun is a fact too: GitHub -> github breaks a build.
  if (/^[A-Z][A-Za-z0-9]*[A-Z]/.test(from) && from !== to && /^[a-z]/.test(to)) return 'needs-eye'
  return 'safe'
}

/** Nearest heading above an offset, so grouping can follow the paper's own structure. */
function sectionOf(source, offset) {
  const before = String(source ?? '').slice(0, Math.max(0, offset))
  const headings = [...before.matchAll(/\\(?:section|subsection|subsubsection|paragraph)\{([^}]*)\}|^#\s+(.+)$/gm)]
  const last = headings[headings.length - 1]
  return last ? (last[1] ?? last[2] ?? '').trim().slice(0, 40) || 'front' : 'front'
}

function keyFor(row, dimension, source) {
  switch (dimension) {
    case 'risk': return row.risk
    case 'size': return row.size
    case 'tell': return row.tell ?? 'no-tell'
    case 'probe': return row.probe ?? 'unlabelled'
    case 'section': return source === undefined ? 'unknown' : sectionOf(source, row.offset)
    default: return row.kind
  }
}

const GROUP_LABELS = {
  safe: '不触碰事实',
  'needs-eye': '含数字/引用但值未变',
  blocked: '改动数字或引用键',
  micro: '微改（≤3 字）',
  clause: '同句改写',
  recast: '跨句重铸',
  front: '文首/无章节',
  unknown: '未提供原文',
  edit: '一般改动',
  'no-tell': '无指纹标签',
  unlabelled: '未标注来源',
}

/**
 * Group patch rows for batch decisions.
 * @param {object[]} patches - rows carrying at least id/original/replacement.
 * @param {{ by?: string|string[], source?: string }} [options] - grouping dimension(s); a list crosses them.
 * @returns {{ groups: Array<{ key: string, label: string, count: number, ids: string[], kinds: string[], risk: string, sample: string }>, totals: object }} result.
 */
export function groupPatches(patches, options = {}) {
  const list = (Array.isArray(patches) ? patches : []).map(rowOf)
  const wanted = (Array.isArray(options.by) ? options.by : [options.by ?? 'kind'])
    .map(dim => (GROUP_DIMENSIONS.includes(dim) ? dim : 'kind'))
  const groups = new Map()
  for (const row of list) {
    const key = wanted.map(dim => keyFor(row, dim, options.source)).join(' / ')
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(row)
  }
  const rows = [...groups.entries()].map(([key, members]) => ({
    key,
    label: key.split(' / ').map(part => GROUP_LABELS[part] ?? part).join(' · '),
    count: members.length,
    ids: members.map(member => member.id),
    kinds: [...new Set(members.map(member => member.kind))],
    risk: members.some(member => member.risk === 'blocked') ? 'blocked'
      : members.some(member => member.risk === 'needs-eye') ? 'needs-eye' : 'safe',
    sample: `${(members[0]?.original ?? '').slice(0, 40)} → ${(members[0]?.replacement ?? '').slice(0, 40)}`,
  })).sort((a, b) => b.count - a.count)
  const counts = key => rows.filter(row => row.risk === key).reduce((sum, row) => sum + row.count, 0)
  return {
    groups: rows,
    totals: {
      patches: list.length,
      groups: rows.length,
      dimensions: wanted,
      safe: counts('safe'),
      needsEye: counts('needs-eye'),
      blocked: counts('blocked'),
    },
  }
}

/** Coerce a list-or-set criterion into a Set of strings, or null when absent. */
function toList(value) {
  if (value === undefined || value === null) return null
  const arr = Array.isArray(value) ? value : [...value]
  const set = new Set(arr.map(item => String(item)))
  return set.size === 0 ? null : set
}

/**
 * Decide which rows to adopt from rules, without touching any text (dry run).
 * @param {object[]} patches - candidate rows.
 * @param {object} [criteria] - include/exclude by kind, tell, risk or id, plus size limits.
 * @param {{ source?: string }} [options] - pass the manuscript to enable section-based rules.
 * @returns {{ adopt: string[], skip: Array<{ id: string, reason: string }>, preview: string, matched: number, groups: object }} decision.
 */
export function planAdoption(patches, criteria = {}, options = {}) {
  const list = (Array.isArray(patches) ? patches : []).map(rowOf)
  const includeKinds = toList(criteria.includeKinds)
  const excludeKinds = toList(criteria.excludeKinds)
  const includeTells = toList(criteria.includeTells)
  const excludeTells = toList(criteria.excludeTells)
  const includeRisk = toList(criteria.includeRisk)
  const includeIds = toList(criteria.ids)
  const excludeIds = toList(criteria.excludeIds)
  const maxChars = Number.isFinite(Number(criteria.maxChangeChars)) && Number(criteria.maxChangeChars) > 0
    ? Number(criteria.maxChangeChars) : null
  const minChars = Number.isFinite(Number(criteria.minChangeChars)) && Number(criteria.minChangeChars) > 0
    ? Number(criteria.minChangeChars) : null
  const conservative = criteria.prefer === 'conservative'

  const adopt = []
  const skip = []
  for (const row of list) {
    const chars = Math.abs(row.replacement.length - row.original.length)
    let reason = ''
    if (includeIds !== null && !includeIds.has(row.id)) reason = 'not-listed'
    else if (excludeIds?.has(row.id)) reason = 'excluded-id'
    else if (includeKinds !== null && !includeKinds.has(row.kind)) reason = 'kind-not-asked'
    else if (excludeKinds?.has(row.kind)) reason = 'kind-excluded'
    else if (includeTells !== null && !includeTells.has(row.tell ?? '')) reason = 'tell-not-asked'
    else if (excludeTells?.has(row.tell ?? '')) reason = 'tell-excluded'
    else if (includeRisk !== null && !includeRisk.has(row.risk)) reason = 'risk-not-asked'
    else if (row.risk === 'blocked') reason = 'blocked-fact'
    else if (conservative && row.risk !== 'safe') reason = 'not-safe-for-conservative'
    else if (maxChars !== null && chars > maxChars) reason = 'too-large'
    else if (minChars !== null && chars < minChars) reason = 'too-small'
    if (reason === '') adopt.push(row.id)
    else skip.push({ id: row.id, reason })
  }

  const grouped = groupPatches(list, { by: criteria.groupBy ?? 'kind', source: options.source })
  const byId = new Map(list.map(row => [row.id, row]))
  const adoptedSet = new Set(adopt)
  const preview = [
    `采纳 ${adopt.length} 条 / 共 ${list.length} 条，跳过 ${skip.length} 条`,
    ...grouped.groups.map(group => {
      const taken = group.ids.filter(id => adoptedSet.has(id)).length
      return `· ${group.label}：采纳 ${taken}/${group.count}${taken === 0 ? '（整组跳过）' : ''}`
    }),
    ...adopt.slice(0, 12).map(id => {
      const row = byId.get(id)
      return `  ✓ ${id} ${row.original.slice(0, 40)} → ${row.replacement.slice(0, 40)}`
    }),
    ...(adopt.length > 12 ? [`  … 另有 ${adopt.length - 12} 条未列出`] : []),
    ...skip.slice(0, 8).map(row => `  ✗ ${row.id}: ${row.reason}`),
  ].join('\n')

  return { adopt, skip, preview, matched: adopt.length, groups: grouped }
}

/** Fact fingerprint used for the conservation check. */
function factsOf(text) {
  return `${[...extractNumbers(text)].sort().join('|')}##${citeSet(text).sort().join('|')}`
}

/**
 * Apply a rule-selected subset in one go. Rows are tried from the largest offset
 * downwards and each one is kept only if the manuscript's number/citation
 * fingerprint still matches the source, so a batch cannot smuggle a factual edit
 * past the reviewer.
 * @param {string} source - original manuscript text.
 * @param {object[]} patches - candidate rows.
 * @param {object} [criteria] - see {@link planAdoption}.
 * @param {{ dryRun?: boolean, sourceLabel?: string }} [options] - dryRun computes the result without the caller writing it.
 * @returns {{ text: string, applied: object[], skipped: object[], adopted: string[], groups: object, adoptedCount: number, skippedCount: number, dryRun: boolean, conservation: object, error?: string }} outcome.
 */
export function applyGroups(source, patches, criteria = {}, options = {}) {
  const src = String(source ?? '')
  const list = (Array.isArray(patches) ? patches : []).map(rowOf)
  if (src.trim().length === 0) {
    return {
      text: src, applied: [], skipped: [], adopted: [],
      groups: groupPatches([]), adoptedCount: 0, skippedCount: 0,
      dryRun: options.dryRun === true, conservation: { ok: true, checked: 0 },
      error: '没有原文可应用',
    }
  }
  const plan = planAdoption(list, criteria, { source: src })
  const baseline = factsOf(src)
  const byId = new Map(list.map(row => [row.id, row]))
  const ordered = plan.adopt
    .map(id => byId.get(id))
    .filter(Boolean)
    .sort((a, b) => b.offset - a.offset)

  let text = src
  const applied = []
  const skipped = [...plan.skip]
  let checked = 0
  for (const row of ordered) {
    const outcome = applyPatches(text, [row], {})
    if (outcome.applied.length === 0) {
      skipped.push({ id: row.id, reason: outcome.skipped[0]?.reason ?? 'unreachable' })
      continue
    }
    checked += 1
    if (factsOf(outcome.text) !== baseline) {
      skipped.push({ id: row.id, reason: 'conservation', detail: '该改动会移动数字或引文键，已回滚' })
      continue
    }
    text = outcome.text
    applied.push(...outcome.applied)
  }

  return {
    text,
    applied,
    skipped,
    adopted: applied.map(row => row.id),
    groups: groupPatches(list, { by: criteria.groupBy ?? 'kind', source: src }),
    adoptedCount: applied.length,
    skippedCount: skipped.length,
    dryRun: options.dryRun === true,
    conservation: { ok: factsOf(text) === baseline, checked, baseline: 'numbers+citations' },
  }
}
