/**
 * Snapshot and per-unit review state for one manuscript.
 *
 * Every polishing round that writes a file also writes a snapshot (timestamp +
 * change report + content blob), so any earlier version can be recovered. Alongside
 * it, each paragraph carries a review state — pending / adopted / rejected /
 * needs-rewrite — so a long paper can be finished across sessions instead of being
 * re-read every time.
 *
 * Storage stays inside the plugin's own workspace folder `.dsh-paper-polish/`;
 * the manuscript itself is only ever replaced through restore(overwrite=true),
 * which snapshots the current content first.
 * @module
 */

import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { readJson, writeText, exists } from './store.js'

/** Relative path of the version index. */
export const VERSIONS_RELATIVE = '.dsh-paper-polish/versions.json'

/** Relative directory holding snapshot blobs. */
export const SNAPSHOTS_DIR = '.dsh-paper-polish/snapshots'

/** Review states a paragraph can hold. */
export const UNIT_STATES = ['pending', 'adopted', 'rejected', 'rewrite']

/** Labels for panels and tool output. */
export const STATE_LABELS = {
  pending: '待审核',
  adopted: '已采纳',
  rejected: '已驳回',
  rewrite: '待重写',
}

/** How many snapshots to keep per file. */
const KEEP = 40

/** Empty index shape. */
function emptyDoc() {
  return { version: 1, files: {}, units: {} }
}

/** Coerce whatever is on disk into the document contract. */
function normalise(parsed) {
  const doc = { files: {}, units: {} }
  for (const [rel, entry] of Object.entries(parsed?.files ?? {})) {
    if (entry === null || typeof entry !== 'object') continue
    doc.files[rel] = {
      snapshots: (Array.isArray(entry.snapshots) ? entry.snapshots : [])
        .filter(row => row !== null && typeof row === 'object')
        .map(row => ({
          id: String(row.id ?? ''),
          at: Number.isFinite(Number(row.at)) ? Number(row.at) : 0,
          bytes: Number.isFinite(Number(row.bytes)) ? Number(row.bytes) : 0,
          sha: String(row.sha ?? ''),
          source: String(row.source ?? 'manual'),
          ...(row.report === null || row.report === undefined || typeof row.report !== 'object'
            ? {} : { report: row.report }),
        }))
        .filter(row => row.id.length > 0),
    }
  }
  for (const [rel, map] of Object.entries(parsed?.units ?? {})) {
    if (map === null || typeof map !== 'object') continue
    doc.units[rel] = {}
    for (const [key, row] of Object.entries(map)) {
      if (row === null || typeof row !== 'object') continue
      if (!UNIT_STATES.includes(String(row.status))) continue
      doc.units[rel][key] = {
        status: String(row.status),
        index: Number.isFinite(Number(row.index)) ? Number(row.index) : 0,
        at: Number.isFinite(Number(row.at)) ? Number(row.at) : 0,
        ...(row.note ? { note: String(row.note) } : {}),
        ...(row.snapshotId ? { snapshotId: String(row.snapshotId) } : {}),
      }
    }
  }
  return doc
}

/** Read the version index for one workspace. */
export async function loadVersions(cwd) {
  const path = join(cwd, VERSIONS_RELATIVE)
  const { value, exists: present, error } = await readJson(path, emptyDoc())
  return { doc: normalise(value), path, exists: present, ...(error === undefined ? {} : { error }) }
}

/** Write the version index atomically. */
export async function saveVersions(cwd, doc) {
  const path = join(cwd, VERSIONS_RELATIVE)
  const out = await writeText(path, `${JSON.stringify(normalise(doc), null, 2)}\n`)
  return { ...out, path }
}

/** Word files are binary; a text snapshot is never a valid version of one. */
function isWordName(rel) {
  return /\.(docx|docm)$/i.test(String(rel ?? ''))
}

/** Keep the library guard as explicit as the tool-layer one. */
function wordVersionError() {
  return 'polish_versions 对 .docx/.docm 不保存文本快照也不恢复：快照里是从 Word 抽取的正文，写回会破坏二进制文件；请用工作区的 docx-bridge 管理 Word 版本'
}

/**
 * Record one snapshot of a manuscript file.
 * @param {string} cwd - workspace root.
 * @param {string} rel - manuscript path relative to the workspace.
 * @param {string} text - the content to keep.
 * @param {{ source?: string, report?: object, id?: string }} [meta] - where it came from and what changed.
 * @returns {Promise<{ ok: boolean, row?: object, path?: string, error?: string }>} the outcome.
 */
export async function snapshotFile(cwd, rel, text, meta = {}) {
  if (isWordName(rel)) return { ok: false, error: wordVersionError() }
  const sha = createHash('sha1').update(String(text ?? ''), 'utf8').digest('hex')
  const located = join(cwd, SNAPSHOTS_DIR, `${sha.slice(0, 16)}.txt`)
  const loaded = await loadVersions(cwd)
  const doc = loaded.doc
  const entry = doc.files[rel] ?? { snapshots: [] }
  const id = String(meta.id ?? newId())
  const row = {
    id,
    at: Date.now(),
    bytes: Buffer.byteLength(String(text ?? ''), 'utf8'),
    sha,
    source: String(meta.source ?? 'manual'),
    ...(meta.report === undefined ? {} : { report: meta.report }),
  }
  const saved = await writeText(located, String(text ?? ''))
  if (!saved.ok) return { ok: false, error: saved.error }
  entry.snapshots.unshift(row)
  if (entry.snapshots.length > KEEP) entry.snapshots.length = KEEP
  doc.files[rel] = entry
  const out = await saveVersions(cwd, doc)
  return { ok: out.ok !== false, row, path: located, ...(out.error ? { error: out.error } : {}) }
}

/**
 * List snapshots, either for one file or across the workspace.
 * @param {object} doc - index from {@link loadVersions}.
 * @param {string} [rel] - restrict to one manuscript.
 * @returns {Array<{ rel: string, id: string, at: number, bytes: number, source: string, report?: object }>} newest first.
 */
export function listSnapshots(doc, rel) {
  const rows = []
  for (const [file, entry] of Object.entries(doc.files ?? {})) {
    if (rel !== undefined && file !== rel) continue
    for (const snapshot of entry.snapshots) {
      rows.push({ rel: file, id: snapshot.id, at: snapshot.at, bytes: snapshot.bytes, source: snapshot.source, ...(snapshot.report ? { report: snapshot.report } : {}) })
    }
  }
  return rows.sort((a, b) => b.at - a.at)
}

/**
 * Read one snapshot's content.
 * @param {string} cwd - workspace root.
 * @param {object} doc - index.
 * @param {string} rel - manuscript path.
 * @param {string} id - snapshot id.
 * @returns {Promise<{ text?: string, row?: object, error?: string }>} the blob.
 */
export async function readSnapshot(cwd, doc, rel, id) {
  const row = (doc.files[rel]?.snapshots ?? []).find(item => item.id === String(id))
  if (row === undefined) return { error: `找不到 ${rel} 的快照 ${id}` }
  try {
    const { readFile } = await import('node:fs/promises')
    return { text: await readFile(join(cwd, SNAPSHOTS_DIR, `${row.sha.slice(0, 16)}.txt`), 'utf8'), row }
  } catch (error) {
    return { error: `快照内容缺失：${String(error?.message ?? error)}` }
  }
}

/**
 * Restore one snapshot.
 * @param {string} cwd - workspace root.
 * @param {string} rel - manuscript path.
 * @param {string} id - snapshot id.
 * @param {{ overwrite?: boolean }} [options] - overwrite replaces the live file after snapshotting it.
 * @returns {Promise<{ ok: boolean, path?: string, warning?: string, error?: string, snapshot?: object }>} the outcome.
 */
export async function restoreSnapshot(cwd, rel, id, options = {}) {
  if (isWordName(rel)) return { ok: false, error: wordVersionError() }
  const loaded = await loadVersions(cwd)
  const found = await readSnapshot(cwd, loaded.doc, rel, id)
  if (found.error !== undefined) return { ok: false, error: found.error }
  if (options.overwrite !== true) {
    const target = restoredPath(rel, id)
    const out = await writeText(join(cwd, target), found.text)
    return out.ok
      ? { ok: true, path: target, warning: '原件未改动：这是恢复副本。要覆盖原件请传 overwrite=true。' }
      : { ok: false, error: out.error }
  }
  const current = await exists(join(cwd, rel))
  if (current) {
    try {
      const { readFile } = await import('node:fs/promises')
      const before = await readFile(join(cwd, rel), 'utf8')
      const guard = await snapshotFile(cwd, rel, before, { source: `pre-restore:${id}` })
      if (!guard.ok) return { ok: false, error: `覆盖前快照失败：${guard.error}` }
    } catch (error) {
      return { ok: false, error: `读取原件失败：${String(error?.message ?? error)}` }
    }
  }
  const out = await writeText(join(cwd, rel), found.text)
  return out.ok
    ? { ok: true, path: rel, snapshot: found.row }
    : { ok: false, error: out.error }
}

/**
 * Set per-paragraph review states.
 * @param {string} cwd - workspace root.
 * @param {string} rel - manuscript path.
 * @param {Array<{ index: number, status: string, note?: string, snapshotId?: string }>} rows - the decisions.
 * @returns {Promise<{ ok: boolean, applied: object[], invalid: object[], counts: object, error?: string }>} the outcome.
 */
export async function setUnitStates(cwd, rel, rows) {
  const loaded = await loadVersions(cwd)
  const doc = loaded.doc
  const map = doc.units[rel] ?? {}
  const applied = []
  const invalid = []
  for (const row of rows ?? []) {
    const index = Number(row?.index)
    const status = String(row?.status ?? '')
    if (!Number.isFinite(index) || index < 1) { invalid.push({ index: row?.index ?? 0, status, reason: '段号无效' }); continue }
    if (!UNIT_STATES.includes(status)) { invalid.push({ index, status, reason: `状态必须是 ${UNIT_STATES.join('/')}` }); continue }
    const key = `${index}`
    map[key] = {
      status,
      index,
      at: Date.now(),
      ...(row.note ? { note: String(row.note) } : {}),
      ...(row.snapshotId ? { snapshotId: String(row.snapshotId) } : {}),
    }
    applied.push({ index, status })
  }
  doc.units[rel] = map
  const out = await saveVersions(cwd, doc)
  return { ok: out.ok !== false, applied, invalid, counts: countStates(map), ...(out.error ? { error: out.error } : {}) }
}

/**
 * Read paragraph states, optionally filtered.
 * @param {object} doc - index.
 * @param {string} rel - manuscript path.
 * @param {string} [status] - only this state.
 * @returns {Array<{ index: number, status: string, at: number, note?: string, snapshotId?: string }>} ordered rows.
 */
export function getUnitStates(doc, rel, status) {
  const map = doc.units?.[rel] ?? {}
  return Object.values(map)
    .filter(row => status === undefined || row.status === status)
    .sort((a, b) => a.index - b.index)
}

/** Counts per state, always including every state. */
export function countStates(map) {
  const out = {}
  for (const state of UNIT_STATES) out[state] = 0
  for (const row of Object.values(map ?? {})) out[row.status] = (out[row.status] ?? 0) + 1
  return out
}

/** Review board summary for one manuscript. */
export function reviewSummary(doc, rel) {
  const map = doc.units?.[rel] ?? {}
  const rows = Object.values(map).sort((a, b) => a.index - b.index)
  return { rel, total: rows.length, counts: countStates(map), rows: rows.slice(0, 200) }
}

/** Sibling path for a restored version. */
export function restoredPath(rel, id) {
  const clean = String(rel)
  const dot = clean.lastIndexOf('.')
  const slash = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'))
  const tag = String(id).slice(0, 8)
  if (dot <= slash) return `${clean}.restored-${tag}`
  return `${clean.slice(0, dot)}.restored-${tag}${clean.slice(dot)}`
}

/** Sortable unique id. */
function newId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}
