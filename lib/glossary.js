/**
 * Project glossary: a persisted term table scoped to the workspace, used to keep
 * terminology stable across sections, across models, and across sessions.
 *
 * Storage goes through the Host `fs` service (never Node `fs`), so the sandbox,
 * the file-observation policy, and the atomic write path stay in force.
 * @module
 */

import { join } from 'node:path'
import { maskProtected, counts } from './text.js'
import { frequentTerms } from './facts.js'
import { detectVariants } from './scan.js'
import { readJson, writeText } from './store.js'

/** Relative location of the glossary inside a workspace (plugin-owned folder). */
const GLOSSARY_RELATIVE = '.dsh-paper-polish/glossary.json'

/** Empty document shape. */
function emptyDoc() {
  return { version: 1, entries: [] }
}

/**
 * Read the glossary for one workspace.
 * @param {string} cwd - absolute workspace directory.
 * @returns {Promise<{ doc: object, path: string, exists: boolean, error?: string }>} the document.
 */
export async function loadGlossary(cwd) {
  const path = join(cwd, GLOSSARY_RELATIVE)
  const { value, exists, error } = await readJson(path, emptyDoc())
  return { doc: normalise(value), path, exists, ...(error === undefined ? {} : { error }) }
}

/**
 * Write the glossary back atomically.
 * @param {string} cwd - absolute workspace directory.
 * @param {object} doc - the document to persist.
 * @returns {Promise<{ ok: boolean, path: string, error?: string }>} the outcome.
 */
export async function saveGlossary(cwd, doc) {
  const path = join(cwd, GLOSSARY_RELATIVE)
  const out = await writeText(path, `${JSON.stringify(normalise(doc), null, 2)}\n`)
  return { ...out, path }
}

/** Coerce an unknown stored shape into the document contract. */
function normalise(parsed) {
  const entries = Array.isArray(parsed?.entries) ? parsed.entries : []
  const doc = {
    version: 2,
    entries: entries
      .filter(entry => entry !== null && typeof entry === 'object')
      .map(entry => ({
        id: String(entry.id ?? slug(entry.form ?? entry.en ?? entry.zh ?? 'term')),
        zh: String(entry.zh ?? ''),
        en: String(entry.en ?? ''),
        form: String(entry.form ?? entry.en ?? entry.zh ?? ''),
        variants: Array.isArray(entry.variants) ? entry.variants.map(String) : [],
        ...(entry.note ? { note: String(entry.note) } : {}),
      }))
      .filter(entry => entry.form.length > 0),
    // Null prototype: a branch named `__proto__` / `constructor` must stay a
    // plain own key instead of reaching Object.prototype.
    branches: Object.create(null),
  }
  for (const [name, branch] of Object.entries(parsed?.branches ?? {})) {
    if (branch === null || typeof branch !== 'object') continue
    doc.branches[normaliseBranchName(name)] = {
      entries: normalise({ entries: branch.entries }).entries,
      removed: Array.isArray(branch.removed) ? branch.removed.map(String) : [],
      baseDigest: String(branch.baseDigest ?? ''),
      ...(branch.note ? { note: String(branch.note) } : {}),
      at: Number.isFinite(Number(branch.at)) ? Number(branch.at) : 0,
    }
  }
  return doc
}

/** Branch names are conservative slugs. */
function normaliseBranchName(value) {
  return String(value ?? '').trim().toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff._-]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'main'
}

/**
 * The entries one branch actually sees: the inherited base minus what the branch
 * dropped, plus what the branch overrode or added. Everything downstream keeps
 * working on a plain document, so no other module needs to know about branches.
 * @param {object} doc - glossary document.
 * @param {string} [branch] - branch name; absent or 'main' means the base table.
 * @returns {{ version: number, entries: object[], branch: string, inherited: number, overridden: number, dropped: number }} active document.
 */
export function materialise(doc, branch) {
  const full = normalise(doc)
  const name = normaliseBranchName(branch ?? 'main')
  if (name === 'main' || !Object.hasOwn(full.branches, name)) {
    return { version: 2, entries: full.entries, branch: 'main', inherited: full.entries.length, overridden: 0, dropped: 0 }
  }
  const target = full.branches[name]
  const dropped = new Set(target.removed)
  const inherited = full.entries.filter(entry => !dropped.has(entry.id))
  const byId = new Map(inherited.map(entry => [entry.id, { ...entry }]))
  let overridden = 0
  for (const entry of target.entries) {
    if (byId.has(entry.id)) {
      const before = byId.get(entry.id)
      if (JSON.stringify(before) !== JSON.stringify(entry)) overridden += 1
    } else {
      overridden += 1
    }
    byId.set(entry.id, { ...entry })
  }
  return {
    version: 2,
    entries: [...byId.values()],
    branch: name,
    inherited: inherited.length,
    overridden,
    dropped: full.entries.length - inherited.length,
  }
}

/**
 * Digest used to detect what changed in the base table since a branch last synced.
 * @param {object[]} entries - base entries.
 * @returns {string} short hash.
 */
function digest(entries) {
  return entries.map(entry => `${entry.id}:${entry.form}:${entry.zh}:${entry.en}`).join('|').slice(0, 400)
}

/**
 * Create a branch from the current base table.
 * @param {object} doc - glossary document.
 * @param {string} name - branch name.
 * @param {{ overwrite?: boolean }} [options] - replace an existing branch.
 * @returns {{ doc: object, branch: string, error?: string }} the result.
 */
export function createBranch(doc, name, options = {}) {
  const full = normalise(doc)
  const key = normaliseBranchName(name)
  if (key === 'main') return { doc: full, branch: key, error: 'main 是主表名，换一个' }
  if (Object.hasOwn(full.branches, key) && options.overwrite !== true) {
    return { doc: full, branch: key, error: `分支 ${key} 已存在（覆盖请传 overwrite=true）` }
  }
  full.branches[key] = { entries: [], removed: [], baseDigest: digest(full.entries), at: Date.now() }
  return { doc: full, branch: key }
}

/**
 * Drop a branch. The base table is never affected.
 * @param {object} doc - glossary document.
 * @param {string} name - branch name.
 * @returns {{ doc: object, removed: boolean }} the result.
 */
export function deleteBranch(doc, name) {
  const full = normalise(doc)
  const key = normaliseBranchName(name)
  const removed = key !== 'main' && delete full.branches[key]
  return { doc: full, removed }
}

/**
 * Re-express a branch document as overrides relative to the base table.
 * @param {object} doc - document carrying base entries.
 * @param {string} branch - branch name.
 * @param {object[]} entries - the branch's full working set (from materialise + edits).
 * @returns {object} document with the branch rewritten.
 */
export function writeBranchEntries(doc, branch, entries) {
  const full = normalise(doc)
  const key = normaliseBranchName(branch)
  if (key === 'main') return full
  const baseIds = new Set(full.entries.map(entry => entry.id))
  const wanted = normalise({ entries }).entries
  const wantedIds = new Set(wanted.map(entry => entry.id))
  const target = Object.hasOwn(full.branches, key)
    ? full.branches[key]
    : { entries: [], removed: [], baseDigest: digest(full.entries), at: 0 }
  target.entries = wanted.filter(entry => !baseIds.has(entry.id) || !sameEntry(full.entries.find(row => row.id === entry.id), entry))
  target.removed = [...baseIds].filter(id => !wantedIds.has(id))
  target.at = Date.now()
  full.branches[key] = target
  return full
}

/** Entry identity comparison. */
function sameEntry(a, b) {
  if (a === undefined || b === undefined) return false
  return a.form === b.form && a.zh === b.zh && a.en === b.en && a.note === b.note
    && JSON.stringify([...a.variants].sort()) === JSON.stringify([...b.variants].sort())
}

/**
 * Pull base-table changes into a branch, keeping the branch's own overrides.
 * @param {object} doc - glossary document.
 * @param {string} branch - branch name.
 * @returns {{ doc: object, added: string[], updated: string[], kept: string[], error?: string }} sync report.
 */
export function syncBranch(doc, branch) {
  const full = normalise(doc)
  const key = normaliseBranchName(branch)
  if (key === 'main') return { doc: full, added: [], updated: [], kept: [], error: '主表无需同步' }
  const target = Object.hasOwn(full.branches, key) ? full.branches[key] : undefined
  if (target === undefined) return { doc: full, added: [], updated: [], kept: [], error: `没有分支 ${key}` }
  const active = materialise(full, key)
  const branchOwn = new Set(target.entries.map(entry => entry.id))
  const dropped = new Set(target.removed)
  const base = new Map(full.entries.map(entry => [entry.id, entry]))
  const added = []
  const updated = []
  const kept = []
  for (const entry of active.entries) {
    if (branchOwn.has(entry.id)) kept.push(entry.id)
  }
  for (const [id, entry] of base) {
    if (dropped.has(id)) continue
    if (branchOwn.has(id)) continue
    if (!active.entries.some(row => row.id === id)) added.push(id)
  }
  for (const entry of active.entries) {
    const inBase = base.get(entry.id)
    if (inBase !== undefined && !sameEntry(inBase, entry) && !branchOwn.has(entry.id)) updated.push(entry.id)
  }
  // Adopt the merged view as the new branch state and remember the base digest.
  full.branches[key] = { ...target, entries: target.entries, removed: target.removed, baseDigest: digest(full.entries), at: Date.now() }
  return { doc: full, added, updated, kept }
}

/**
 * Promote selected branch entries into the base table (explicit, never automatic).
 * @param {object} doc - glossary document.
 * @param {string} branch - branch name.
 * @param {string[]} [keys] - entry ids or forms; omit to push every branch-only or overridden row.
 * @returns {{ doc: object, pushed: string[], skipped: string[], error?: string }} push report.
 */
export function pushBranch(doc, branch, keys) {
  const full = normalise(doc)
  const key = normaliseBranchName(branch)
  if (key === 'main') return { doc: full, pushed: [], skipped: [], error: '主表无需回推' }
  const target = Object.hasOwn(full.branches, key) ? full.branches[key] : undefined
  if (target === undefined) return { doc: full, pushed: [], skipped: [], error: `没有分支 ${key}` }
  const wanted = Array.isArray(keys) && keys.length > 0
    ? keys.map(value => String(value).toLowerCase())
    : null
  const skipped = []
  const pushed = []
  for (const entry of target.entries) {
    const hit = wanted === null || wanted.includes(entry.id.toLowerCase()) || wanted.includes(entry.form.toLowerCase())
    if (!hit) { skipped.push(entry.form); continue }
    const existing = full.entries.find(row => row.id === entry.id)
    if (existing === undefined) full.entries.push({ ...entry })
    else Object.assign(existing, entry)
    pushed.push(entry.form)
  }
  for (const id of target.removed) {
    const index = full.entries.findIndex(row => row.id === id)
    if (index >= 0 && (wanted === null || wanted.includes(id.toLowerCase()))) {
      skipped.push(full.entries[index].form)
      full.entries.splice(index, 1)
    }
  }
  // What was pushed is no longer a branch-local difference.
  target.entries = target.entries.filter(entry => !pushed.includes(entry.form))
  target.removed = target.removed.filter(id => !skipped.includes(id))
  target.baseDigest = digest(full.entries)
  target.at = Date.now()
  full.branches[key] = target
  return { doc: full, pushed, skipped }
}

/**
 * Branch census for the tool output and the panel.
 * @param {object} doc - glossary document.
 * @returns {Array<{ name: string, entries: number, overridden: number, dropped: number, stale: boolean, at: number }>} rows.
 */
export function branchRows(doc) {
  const full = normalise(doc)
  return Object.entries(full.branches).map(([name, branch]) => ({
    name,
    entries: materialise(full, name).entries.length,
    overridden: branch.entries.length,
    dropped: branch.removed.length,
    stale: branch.baseDigest !== digest(full.entries),
    at: branch.at,
  }))
}

/** Verbs and function words that cling to a Chinese term in running prose. */
const ZH_NOISE_PREFIX = /^(?:本文提出|本文所提|所提出的|所提|所采用|所设计|用于|使用|采用|提出|基于|通过|引入|设计|构建|建立|开发|实现|本文|该文|所述|对|在|一种|一个|该|其|此|我们)+/
const ZH_NOISE_SUFFIX = /(?:等|等等|方面|领域|中|上|下)+$/

/**
 * Trim a Chinese span down to the term itself.
 * @param {string} value - raw captured span.
 * @returns {string} the cleaned term.
 */
function cleanZh(value) {
  const trimmed = String(value).trim().replace(/[，,。.；;：:、()（）]+$/g, '')
  const stripped = trimmed.replace(ZH_NOISE_PREFIX, '').replace(ZH_NOISE_SUFFIX, '')
  return stripped.length >= 2 ? stripped : trimmed
}
/** Stable id from a surface form. */
function slug(value) {
  return String(value).toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'term'
}

/**
 * Merge supplied entries into the document (case-insensitive dedupe).
 * @param {object} doc - current document.
 * @param {Array<{ zh?: string, en?: string, form?: string, variants?: string[], note?: string }>} incoming - new rows.
 * @returns {{ doc: object, added: string[], updated: string[] }} merge report.
 */
export function mergeEntries(doc, incoming) {
  const next = normalise(doc)
  const added = []
  const updated = []
  for (const raw of incoming ?? []) {
    if (raw === null || typeof raw !== 'object') continue
    const zh = String(raw.zh ?? '').trim()
    const en = String(raw.en ?? '').trim()
    const form = String(raw.form ?? en ?? zh).trim()
    if (form.length === 0) continue
    const id = slug(raw.id ?? form)
    const existing = next.entries.find(entry => entry.id === id
      || (zh && entry.zh === zh)
      || (en && entry.en.toLowerCase() === en.toLowerCase()))
    const variants = [...new Set([...(raw.variants ?? []).map(String), form].filter(Boolean))]
    if (existing === undefined) {
      next.entries.push({ id, zh, en, form, variants, ...(raw.note ? { note: String(raw.note) } : {}) })
      added.push(form)
    } else {
      existing.zh = zh || existing.zh
      existing.en = en || existing.en
      existing.form = form || existing.form
      existing.variants = [...new Set([...existing.variants, ...variants])]
      if (raw.note) existing.note = String(raw.note)
      updated.push(form)
    }
  }
  return { doc: next, added, updated }
}

/**
 * Overlay project-declared entries (`.polishrc.json` → `glossary`) onto an active
 * table. The stored table wins: an entry already present by id, zh, en or surface
 * form is left untouched, so a writer can still override a project default with
 * `polish_glossary(action=add)`. Returns a new document; the input is not mutated.
 * @param {object} doc - active (already materialised) glossary document.
 * @param {Array<{ id?: string, zh?: string, en?: string, form?: string, variants?: string[], note?: string }>} incoming - project entries.
 * @returns {object} document including the project entries that were not already stored.
 */
export function withProjectEntries(doc, incoming) {
  const next = normalise(doc)
  if (!Array.isArray(incoming) || incoming.length === 0) return next
  for (const raw of incoming) {
    if (raw === null || typeof raw !== 'object') continue
    const zh = String(raw.zh ?? '').trim()
    const en = String(raw.en ?? '').trim()
    const form = String(raw.form ?? en ?? zh).trim()
    if (form.length === 0) continue
    const id = slug(raw.id ?? form)
    const known = next.entries.some(entry => entry.id === id
      || (zh !== '' && entry.zh === zh)
      || (en !== '' && entry.en.toLowerCase() === en.toLowerCase())
      || entry.form.toLowerCase() === form.toLowerCase())
    if (known) continue
    const variants = [...new Set([...(Array.isArray(raw.variants) ? raw.variants : []).map(String), form].filter(Boolean))]
    next.entries.push({ id, zh, en, form, variants, ...(raw.note ? { note: String(raw.note) } : {}) })
  }
  return next
}

/**
 * Drop entries by id or surface form.
 * @param {object} doc - current document.
 * @param {string[]} targets - ids or surface forms.
 * @returns {{ doc: object, removed: string[], missing: string[] }} removal report.
 */
export function removeEntries(doc, targets) {
  const next = normalise(doc)
  const removed = []
  const missing = []
  for (const target of targets ?? []) {
    const key = String(target).trim().toLowerCase()
    const index = next.entries.findIndex(entry => entry.id.toLowerCase() === key
      || entry.form.toLowerCase() === key
      || (entry.zh && entry.zh === target)
      || entry.en.toLowerCase() === key)
    if (index < 0) missing.push(String(target))
    else removed.push(next.entries.splice(index, 1)[0].form)
  }
  return { doc: next, removed, missing }
}

/**
 * Learn term candidates from a passage: explicit bilingual definitions plus
 * high-frequency vocabulary and known variant groups.
 * @param {string} text - manuscript excerpt.
 * @returns {Array<{ zh: string, en: string, form: string, variants: string[], note: string, confidence: string }>} candidates.
 */
export function learnTerms(text) {
  const { text: masked } = maskProtected(text)
  const found = new Map()
  const add = (zh, en, confidence, note) => {
    const zhTerm = cleanZh(zh)
    const enTerm = String(en ?? '').trim().replace(/[，,。.；;：:]+$/, '')
    if (!zhTerm || !enTerm || zhTerm.length > 24 || enTerm.length > 60) return
    if (/[{}\\$]/.test(enTerm)) return
    const key = `${zhTerm.toLowerCase()}|${enTerm.toLowerCase()}`
    if (!found.has(key)) found.set(key, { zh: zhTerm, en: enTerm, form: enTerm, variants: [zhTerm, enTerm], note, confidence })
  }
  for (const match of masked.matchAll(/([\u4e00-\u9fff][\u4e00-\u9fffA-Za-z0-9\-/]{1,22})\s*[（(]\s*([A-Za-z][A-Za-z0-9\-\s/]{2,50}?)\s*[)）]/g)) {
    add(match[1], match[2], 'high', '正文中以括注定义的对照术语')
  }
  for (const match of masked.matchAll(/\b([A-Z][A-Za-z0-9\-\s]{2,40}?)\s*[（(]\s*([\u4e00-\u9fff][\u4e00-\u9fffA-Za-z0-9\-/]{1,22})\s*[)）]/g)) {
    add(match[2], match[1], 'high', '正文中以括注定义的对照术语')
  }
  for (const term of frequentTerms(masked).slice(0, 25)) {
    if (/^[a-z]/.test(term) && !found.has(`|${term}`)) {
      found.set(`freq-${term}`, { zh: '', en: term, form: term, variants: [term], note: '高频出现，建议固定写法', confidence: 'medium' })
    }
  }
  for (const group of detectVariants(masked)) {
    const key = `variant-${group.preferred.toLowerCase()}`
    found.set(key, {
      zh: '',
      en: group.preferred,
      form: group.preferred,
      variants: group.used,
      note: `同一概念存在 ${group.used.length} 种写法，需统一`,
      confidence: 'high',
    })
  }
  return [...found.values()].slice(0, 40)
}

/**
 * Find terminology conflicts inside the table: one concept with several
 * translations, one translation reused for several concepts, duplicate surface
 * forms, and variants that collide with another entry's preferred form. The
 * pipeline blocks on a non-empty result so a rewrite never picks a side silently.
 * @param {object} doc - glossary document.
 * @returns {Array<{ kind: string, term: string, forms: string[], ids: string[], detail: string, fix: string }>} conflict rows.
 */
export function findConflicts(doc) {
  const entries = normalise(doc).entries
  const conflicts = []
  const groupBy = (pick) => {
    const map = new Map()
    for (const entry of entries) {
      const key = pick(entry)
      if (!key) continue
      const list = map.get(key) ?? []
      list.push(entry)
      map.set(key, list)
    }
    return map
  }
  for (const [en, list] of groupBy(entry => entry.en.toLowerCase())) {
    const zhSet = [...new Set(list.map(entry => entry.zh).filter(Boolean))]
    if (zhSet.length > 1) {
      conflicts.push({
        kind: 'one_term_many_translations',
        term: list[0].en,
        forms: zhSet,
        ids: list.map(entry => entry.id),
        detail: `英文术语 ${list[0].en} 对应多个中文写法：${zhSet.join(' / ')}`,
        fix: '确定唯一中文写法，或拆成两条并加限定语区分',
      })
    }
  }
  for (const [zh, list] of groupBy(entry => entry.zh)) {
    const enSet = [...new Set(list.map(entry => entry.en).filter(Boolean))]
    if (enSet.length > 1) {
      conflicts.push({
        kind: 'one_translation_many_terms',
        term: list[0].zh,
        forms: enSet,
        ids: list.map(entry => entry.id),
        detail: `中文「${list[0].zh}」被映射到多个英文术语：${enSet.join(' / ')}`,
        fix: '保留一个英文对应词，另一个改用不同中文表述',
      })
    }
  }
  for (const [form, list] of groupBy(entry => entry.form.toLowerCase())) {
    if (list.length > 1) {
      conflicts.push({
        kind: 'duplicate_form',
        term: list[0].form,
        forms: list.map(entry => entry.form),
        ids: list.map(entry => entry.id),
        detail: `统一写法「${list[0].form}」重复定义 ${list.length} 次`,
        fix: '合并为一条，或改名字',
      })
    }
  }
  for (const entry of entries) {
    const clashing = entries.filter(other => other.id !== entry.id
      && other.variants.some(variant => variant && sameScript(variant, entry.form) && variant.toLowerCase() === entry.form.toLowerCase()))
    for (const other of clashing) {
      conflicts.push({
        kind: 'variant_collides_with_form',
        term: entry.form,
        forms: [entry.form, other.form],
        ids: [entry.id, other.id],
        detail: `「${other.form}」把「${entry.form}」列为禁用写法，但「${entry.form}」自己是首选写法`,
        fix: '三者（首选/别名/禁用）之间不要交叉引用，确定唯一层级',
      })
    }
  }
  return conflicts
}

/**
 * Batch term extraction for a whole document: candidates with frequency, first
 * line, and whether the table already covers them, so a human can approve a list
 * in one pass instead of one passage at a time.
 * @param {string} text - full manuscript text.
 * @param {object} [doc] - current glossary document, used to mark known rows.
 * @param {{ limit?: number, minCount?: number }} [options] - filters.
 * @returns {Array<{ zh: string, en: string, form: string, variants: string[], note: string, confidence: string, count: number, firstLine: number, known: boolean }>} candidates.
 */
export function extractTerms(text, doc = null, options = {}) {
  const limit = Number.isFinite(Number(options.limit)) ? Math.floor(Number(options.limit)) : 60
  const minCount = Number.isFinite(Number(options.minCount)) ? Math.max(1, Math.floor(Number(options.minCount))) : 2
  const lines = String(text ?? '').split('\n')
  const known = new Set((doc?.entries ?? []).flatMap(entry => [entry.form, entry.zh, entry.en].filter(Boolean).map(value => value.toLowerCase())))
  const rows = learnTerms(text).map(row => {
    const probe = row.form || row.en || row.zh
    let count = 0
    let firstLine = 0
    lines.forEach((line, index) => {
      for (const part of line.split(/[^A-Za-z0-9\u4e00-\u9fff]+/)) {
        if (part && probe && part.toLowerCase() === String(probe).toLowerCase()) {
          count += 1
          if (firstLine === 0) firstLine = index + 1
        }
      }
      if (row.zh && line.includes(row.zh)) {
        count += 1
        if (firstLine === 0) firstLine = index + 1
      }
    })
    return { ...row, count, firstLine, known: known.has(String(probe ?? '').toLowerCase()) }
  })
  return rows
    .filter(row => row.count >= minCount || row.confidence === 'high')
    .sort((a, b) => severityOf(b) - severityOf(a) || b.count - a.count)
    .slice(0, limit)
}

/** Ranking weight so bilingual, high-confidence candidates come first. */
function severityOf(row) {
  return (row.confidence === 'high' ? 2 : 1) + (row.zh && row.en ? 1 : 0)
}

/**
 * The surface form a passage should use, given its language.
 * @param {object} entry - glossary row.
 * @param {boolean} zhDominant - whether the passage is mostly Chinese.
 * @returns {string} the preferred form.
 */
function preferredForm(entry, zhDominant) {
  const cjkForm = entry.zh || (hasCjk(entry.form) ? entry.form : '')
  const latinForm = entry.en || (!hasCjk(entry.form) ? entry.form : '')
  return (zhDominant ? cjkForm : latinForm) || latinForm || cjkForm || entry.form
}

/** Whether a passage is dominated by Chinese characters. */
function zhDominantIn(masked) {
  const tally = counts(masked)
  return tally.cjk > tally.words
}

/**
 * Audit a passage against the glossary.
 * @param {string} text - manuscript excerpt.
 * @param {object} doc - glossary document.
 * @returns {{ violations: Array<{ term: string, used: string, sentence: number, excerpt: string }>, missing: string[] }} audit rows.
 */
export function auditText(text, doc) {
  const { text: masked } = maskProtected(text)
  const zhDominant = zhDominantIn(masked)
  const sentences = masked.split(/(?<=[。！？!?.])\s+|\n+/).map(part => part.trim()).filter(Boolean)
  const violations = []
  const missing = []
  for (const entry of normalise(doc).entries) {
    const preferred = preferredForm(entry, zhDominant)
    const preferredPresent = mentions(masked, preferred)
    const aliases = [...new Set([entry.zh, entry.en, entry.form, ...entry.variants])]
      .filter(form => form && form !== preferred && sameScript(form, preferred))
    if (!preferredPresent && aliases.some(form => mentions(masked, form))) {
      missing.push(preferred)
    }
    if (!preferredPresent && aliases.length === 0) continue
    for (const variant of aliases) {
      if (!mentions(masked, variant)) continue
      const index = sentences.findIndex(sentence => mentions(sentence, variant))
      violations.push({
        term: preferred,
        used: variant,
        sentence: index + 1,
        excerpt: (index >= 0 ? sentences[index] : variant).slice(0, 90),
      })
    }
  }
  return { violations: violations.slice(0, 30), missing: missing.slice(0, 20) }
}

/**
 * Compiled matchers for Latin-script forms, keyed by the exact form string.
 * `mentions()` is called for every entry × every form × every paragraph of a
 * manuscript; compiling a fresh RegExp each time dominated glossary audits
 * (500 paragraphs × 200 terms ≈ 330 ms, of which ~270 ms was `new RegExp`).
 * The matcher depends only on the form, so a bounded cache is safe and turns the
 * hot loop into plain `.test()` calls. Cleared wholesale at the cap to avoid
 * unbounded growth in long-lived hosts.
 */
const MENTION_RE_CACHE = new Map()
const MENTION_RE_CACHE_MAX = 4096

function mentionPattern(form) {
  let re = MENTION_RE_CACHE.get(form)
  if (re === undefined) {
    const escaped = form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    re = new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, 'i')
    if (MENTION_RE_CACHE.size >= MENTION_RE_CACHE_MAX) MENTION_RE_CACHE.clear()
    MENTION_RE_CACHE.set(form, re)
  }
  return re
}

/**
 * Whether a surface form occurs in a span, tolerant of word boundaries.
 * @param {string} span - text to search.
 * @param {string} form - literal surface form (never a regex).
 * @returns {boolean} true when the form is mentioned as a whole token (Latin) or substring (CJK).
 */
export function mentions(span, form) {
  if (!form) return false
  const text = String(form)
  if (/[A-Za-z0-9]/.test(text[0])) return mentionPattern(text).test(span)
  return span.includes(text)
}

/**
 * Render the glossary block injected into cloud prompts and returned to the model.
 * @param {object} doc - glossary document.
 * @param {string} text - the passage being processed.
 * @returns {{ block: string, keepTerms: string[] }} prompt fragment and protected terms.
 */
export function glossaryBlock(doc, text) {
  const { text: masked } = maskProtected(text)
  const zhDominant = zhDominantIn(masked)
  const rows = normalise(doc).entries.filter(entry => mentions(masked, entry.form)
    || mentions(masked, entry.zh)
    || mentions(masked, entry.en)
    || entry.variants.some(variant => mentions(masked, variant)))
  if (rows.length === 0) return { block: '', keepTerms: [] }
  const keepTerms = []
  const lines = rows.slice(0, 30).map(entry => {
    const preferred = preferredForm(entry, zhDominant)
    if (!keepTerms.includes(preferred)) keepTerms.push(preferred)
    const pair = entry.zh && entry.en ? `${entry.zh} = ${entry.en}` : preferred
    const banned = [...new Set(entry.variants)].filter(variant => variant
      && variant !== preferred && sameScript(variant, preferred))
    return `- ${pair}（本文统一写作「${preferred}」${banned.length ? `，不用 ${banned.join(' / ')}` : ''}）`
  })
  return { block: `PROJECT GLOSSARY (binding):\n${lines.join('\n')}`, keepTerms }
}

/**
 * Cross-section abbreviation consistency against the project glossary.
 *
 * Beyond "was the acronym expanded on first use", this checks three drift
 * patterns that survive a per-section pass:
 *   1. one concept written several ways (glossary variants + form all present);
 *   2. the acronym's first occurrence comes after the full term, or is never
 *      introduced at all in a section that uses it;
 *   3. case drift — the same acronym appears as SVM / Svm / svm.
 *
 * Advisory only; nothing is rewritten. JSON-lossless.
 * @param {string} text - manuscript prose spanning one or more sections.
 * @param {object} doc - glossary document (entries drive the判定).
 * @returns {{ verdict: string, findings: Array<object>, stats: object, note: string }}
 */
export function auditAbbreviations(text, doc) {
  const source = String(text ?? '')
  const { text: masked } = maskProtected(source)
  const findings = []
  const entries = normalise(doc).entries
  const push = (kind, severity, line, detail, fix, excerpt = '') => {
    findings.push({ kind, severity, line, detail, fix, excerpt: String(excerpt).replace(/\s+/g, ' ').trim().slice(0, 100) })
  }
  const lineOf = (needle) => {
    const at = masked.indexOf(needle)
    if (at < 0) return 0
    return masked.slice(0, at).split('\n').length
  }

  // Glossary rows that name an acronym (short uppercase form) plus their full form.
  const acronymRows = entries.filter(entry => {
    const probe = String(entry.form ?? entry.en ?? '')
    return /^[A-Z][A-Z0-9]{1,7}$/.test(probe)
  })

  for (const entry of acronymRows) {
    const acronym = String(entry.form ?? entry.en)
    const full = String(entry.en ?? '').trim()
    const fullWords = full.split(/\s+/).filter(word => word.length > 2)
    const aliases = [...new Set([entry.zh, entry.en, entry.form, ...entry.variants])].filter(Boolean)

    // 1. One concept written several ways. A normal "Full Name (ACRONYM)"
    //    expansion is legitimate; only a listed variant spelling is drift.
    const bannedUsed = entry.variants.filter(variant => variant && mentions(masked, variant))
    const preferred = preferredForm(entry, false)
    if (bannedUsed.length >= 1) {
      push('multi_form', 'medium', lineOf(bannedUsed[0]),
        `同一概念出现禁用写法：${bannedUsed.join(' / ')}（应为「${preferred}」）`,
        `全文统一为「${preferred}」`, bannedUsed[0])
    }

    // 2. Case drift of the acronym token itself.
    const caseBag = new Map()
    const re = new RegExp(`(?<![A-Za-z0-9])${acronym.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9])`, 'gi')
    for (const match of masked.matchAll(re)) caseBag.set(match[0], (caseBag.get(match[0]) ?? 0) + 1)
    const spellings = [...caseBag.keys()]
    if (spellings.length > 1 && spellings.includes(acronym)) {
      const drift = spellings.filter(s => s !== acronym)
      push('case_drift', 'medium', lineOf(drift[0]),
        `缩写 ${acronym} 存在大小写漂移：${spellings.join(' / ')}`,
        `全文统一为 ${acronym}`, drift[0])
    }

    // 3. First-occurrence position: full term must appear at or before the acronym.
    const acronymAt = masked.search(new RegExp(`(?<![A-Za-z0-9])${acronym}(?![A-Za-z0-9])`))
    if (acronymAt < 0) continue
    const fullAt = fullWords.length >= 2
      ? masked.toLowerCase().indexOf(fullWords.slice(0, 2).join(' ').toLowerCase())
      : masked.toLowerCase().indexOf(acronym.toLowerCase())
    // A parenthetical counts as the expansion only when it actually spells the
    // term out (initials match the acronym, or the full name is inside it);
    // "(see Table 1)" next to the acronym is not an expansion.
    const near = masked.slice(Math.max(0, acronymAt - 80), acronymAt + acronym.length + 80)
    const expandedNear = [...near.matchAll(/\(([^)]{3,})\)/g)].some(match => {
      const body = match[1]
      const words = body.split(/\s+/).map(word => word.replace(/[^A-Za-z]/g, '')).filter(word => word.length > 1)
      if (words.length >= 2 && words.map(word => word[0].toUpperCase()).join('').includes(acronym)) return true
      return fullWords.length >= 2 && body.replace(/-/g, ' ').toLowerCase().includes(fullWords.slice(0, 2).join(' ').toLowerCase())
    })
    if (fullWords.length >= 2 && fullAt < 0 && !expandedNear) {
      push('missing_expansion', 'low', lineOf(acronym),
        `缩写 ${acronym} 首次出现时未见全称（${entry.zh || full || 'glossary'}）`,
        `首次出现写成「Full Name (${acronym})」，其后直接用缩写`, acronym)
    } else if (fullAt > acronymAt && !expandedNear) {
      push('first_use_order', 'low', lineOf(acronym),
        `缩写 ${acronym} 在全称之前先出现（全称在更后面）`,
        `把「Full Name (${acronym})」提到首次出现处`, acronym)
    }
  }

  const verdict = findings.some(f => f.severity === 'medium') ? 'warn'
    : findings.length > 0 ? 'warn' : 'pass'
  return {
    verdict,
    findings,
    stats: { glossaryEntries: entries.length, acronymRows: acronymRows.length, findings: findings.length },
    note: findings.length === 0
      ? '缩写写法与 glossary 一致：未发现多写法、首字母位置或大小写漂移。'
      : `${findings.length} 条缩写一致性建议，基于 glossary 判定，均为 advisory。`,
  }
}

/** Whether a form contains Chinese characters. */
function hasCjk(value) {
  return /[\u4e00-\u9fff]/.test(String(value ?? ''))
}

/** Whether two forms are written in the same script family. */
function sameScript(a, b) {
  return hasCjk(a) === hasCjk(b)
}
