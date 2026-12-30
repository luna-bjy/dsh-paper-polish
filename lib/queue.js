/**
 * Background batch queue.
 *
 * Polishing twenty papers one at a time is miserable: each run costs tokens and
 * minutes, and the session has to sit and watch. This module keeps a durable task
 * list under `.dsh-paper-polish/queue.json`, runs the pipeline for each queued
 * manuscript in the background (one at a time by default so the token budget stays
 * predictable), and lets the caller list progress or cancel any task between units.
 *
 * State is on disk, so a restart shows what finished, what failed, and what was
 * interrupted instead of pretending nothing happened.
 * @module
 */

import { join } from 'node:path'
import { readJson, writeText } from './store.js'
import { runPipeline } from './pipeline.js'

/** Where the queue document lives. */
export const QUEUE_RELATIVE = '.dsh-paper-polish/queue.json'

/** Task states. */
export const TASK_STATES = ['queued', 'running', 'done', 'failed', 'cancelled', 'interrupted', 'skipped']

/** In-flight controllers, keyed by task id. */
const active = new Map()

/**
 * Workspaces that already own a running task. Two enqueue calls landing back to
 * back each spawn runNext(); without this latch they both pick the first queued
 * row and run two cloud pipelines at once, doubling the token spend the queue is
 * supposed to keep predictable.
 */
const activeCwds = new Set()

/** Empty queue shape. */
function emptyDoc() {
  return { version: 1, tasks: [] }
}

/** Coerce anything on disk into the queue contract. */
function normalise(parsed) {
  const doc = { version: 1, tasks: [] }
  for (const row of Array.isArray(parsed?.tasks) ? parsed.tasks : []) {
    if (row === null || typeof row !== 'object') continue
    const id = String(row.id ?? '')
    if (id.length === 0) continue
    const progress = normaliseProgress(row.progress)
    doc.tasks.push({
      id,
      file: String(row.file ?? ''),
      status: TASK_STATES.includes(String(row.status)) ? String(row.status) : 'queued',
      at: Number.isFinite(Number(row.at)) ? Number(row.at) : 0,
      startedAt: Number.isFinite(Number(row.startedAt)) ? Number(row.startedAt) : 0,
      finishedAt: Number.isFinite(Number(row.finishedAt)) ? Number(row.finishedAt) : 0,
      ...(row.opts === null || row.opts === undefined || typeof row.opts !== 'object' ? {} : { opts: row.opts }),
      ...(row.result === null || row.result === undefined || typeof row.result !== 'object' ? {} : { result: row.result }),
      ...(row.error === undefined ? {} : { error: String(row.error).slice(0, 300) }),
      ...(progress === undefined ? {} : { progress }),
    })
  }
  return doc
}

/**
 * Coerce a persisted progress record. Queue files are user-editable, so every counter
 * is clamped to a non-negative integer and an all-zero record is dropped rather than
 * shown as "0/0 paragraphs".
 * @param {unknown} value - the raw field from disk.
 * @returns {object|undefined} a safe record, or undefined when absent or meaningless.
 */
function normaliseProgress(value) {
  if (value === null || typeof value !== 'object') return undefined
  const count = (key) => {
    const n = Number(value[key])
    return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0
  }
  const record = {
    processed: count('processed'),
    total: count('total'),
    rewritten: count('rewritten'),
    flagged: count('flagged'),
    at: count('at'),
  }
  return record.total === 0 ? undefined : record
}

/**
 * Read the queue, repairing stale running rows when this process does not own them.
 * @param {string} cwd - workspace root.
 * @returns {Promise<{ doc: object, path: string, exists: boolean, repaired: number, error?: string }>} the document.
 */
export async function loadQueue(cwd) {
  const path = join(cwd, QUEUE_RELATIVE)
  const { value, exists, error } = await readJson(path, emptyDoc())
  const doc = normalise(value)
  let repaired = 0
  for (const task of doc.tasks) {
    if (task.status === 'running' && !active.has(task.id)) {
      task.status = 'interrupted'
      task.error = '本进程没有该任务的运行句柄（上次运行时进程退出）'
      task.finishedAt = Date.now()
      repaired += 1
    }
  }
  if (repaired > 0) await writeText(path, `${JSON.stringify(doc, null, 2)}\n`)
  return { doc, path, exists, repaired, ...(error === undefined ? {} : { error }) }
}

/** Persist the queue. */
async function save(cwd, doc) {
  const out = await writeText(join(cwd, QUEUE_RELATIVE), `${JSON.stringify(normalise(doc), null, 2)}\n`)
  return out
}

/** Sortable unique id. */
function newId() {
  return `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

/**
 * Enqueue manuscripts for background polishing.
 * @param {{ llm: object, cwd: string, cfg: object }} deps - services and workspace.
 * @param {{ files: string[], opts?: object, maxTasks?: number, autoStart?: boolean }} input - what to queue.
 * @returns {Promise<{ ok: boolean, queued: object[], busy: object[], error?: string }>} the accepted rows.
 */
export async function enqueue(deps, input) {
  const files = (Array.isArray(input.files) ? input.files : []).map(value => String(value).trim()).filter(Boolean)
  if (files.length === 0) return { ok: false, queued: [], busy: [], error: '没有文件可排队' }
  const docxFiles = files.filter(file => /\.(docx|docm)$/i.test(file))
  if (docxFiles.length > 0) {
    return {
      ok: false, queued: [], busy: [],
      error: `polish_queue 不接受 .docx/.docm：${docxFiles.join('、')}；后台流水线会把抽取出的文本写成假 Word 文件`,
      hint: '先用 docx-bridge export 导出 Markdown 镜像，把镜像排入队列，回填时再 apply-pipeline',
    }
  }
  const doc = (await loadQueue(deps.cwd)).doc
  const maxTasks = Math.max(1, Math.min(Number(input.maxTasks) || 40, 200))
  if (doc.tasks.filter(task => task.status === 'queued' || task.status === 'running').length + files.length > maxTasks) {
    return { ok: false, queued: [], busy: [], error: `队列上限 ${maxTasks} 个未完成任务，先取消或清理` }
  }
  const queued = []
  for (const file of files) {
    const task = {
      id: newId(),
      file,
      status: 'queued',
      at: Date.now(),
      startedAt: 0,
      finishedAt: 0,
      ...(input.opts === undefined ? {} : { opts: input.opts }),
    }
    doc.tasks.push(task)
    queued.push({ id: task.id, file })
  }
  const out = await save(deps.cwd, doc)
  if (!out.ok) return { ok: false, queued: [], busy: [], error: out.error }
  if (input.autoStart !== false) runNext(deps)
  return { ok: true, queued, busy: [...active.keys()] }
}

/**
 * Queue census for the tool and the panel.
 * @param {string} cwd - workspace root.
 * @returns {Promise<{ tasks: object[], counts: object, running: string[], progress: object }>} summary.
 */
export async function inspectQueue(cwd) {
  const { doc } = await loadQueue(cwd)
  const counts = {}
  for (const state of TASK_STATES) counts[state] = 0
  for (const task of doc.tasks) counts[task.status] = (counts[task.status] ?? 0) + 1
  const finished = doc.tasks.filter(task => ['done', 'failed', 'cancelled', 'skipped'].includes(task.status)).length
  return {
    tasks: doc.tasks.slice().reverse(),
    counts,
    running: [...active.keys()],
    progress: { total: doc.tasks.length, finished, pending: doc.tasks.length - finished },
  }
}

/**
 * Ask a task to stop. Queued tasks are marked immediately; a running one is aborted
 * at its next paragraph boundary.
 * @param {string} cwd - workspace root.
 * @param {string} id - task id.
 * @returns {Promise<{ ok: boolean, status?: string, error?: string }>} the outcome.
 */
export async function cancelTask(cwd, id) {
  const loaded = await loadQueue(cwd)
  const task = loaded.doc.tasks.find(row => row.id === String(id))
  if (task === undefined) return { ok: false, error: `找不到任务 ${id}` }
  if (['done', 'failed', 'cancelled'].includes(task.status)) return { ok: true, status: task.status }
  task.status = 'cancelled'
  task.finishedAt = Date.now()
  const controller = active.get(task.id)
  if (controller !== undefined) controller.abort(new Error('cancelled by user'))
  await save(cwd, loaded.doc)
  return { ok: true, status: 'cancelled' }
}

/**
 * Forget finished tasks (optionally every task).
 * @param {string} cwd - workspace root.
 * @param {{ all?: boolean }} [options] - also drop running and queued rows.
 * @returns {Promise<{ ok: boolean, removed: number, remaining: number }>} the outcome.
 */
export async function clearQueue(cwd, options = {}) {
  const loaded = await loadQueue(cwd)
  const keep = new Set(['queued', 'running'])
  const before = loaded.doc.tasks.length
  const tasks = options.all === true ? [] : loaded.doc.tasks.filter(task => keep.has(task.status))
  const out = await save(cwd, { version: 1, tasks })
  return { ok: out.ok !== false, removed: before - tasks.length, remaining: tasks.length }
}

/** Pick the next queued task and run it, then recurse. */
function runNext(deps) {
  const token = Symbol('run')
  return (async () => {
    // Fast path and post-read re-check: JS is single-threaded, but loadQueue()
    // yields, so a second runNext() can pass the first check while this one reads.
    if (activeCwds.has(deps.cwd)) return undefined
    const loaded = await loadQueue(deps.cwd)
    if (activeCwds.has(deps.cwd)) return undefined
    const next = loaded.doc.tasks.find(task => task.status === 'queued')
    if (next === undefined) return undefined
    activeCwds.add(deps.cwd)
    const controller = new AbortController()
    active.set(next.id, controller)
    const doc = loaded.doc
    const task = doc.tasks.find(row => row.id === next.id)
    task.status = 'running'
    task.startedAt = Date.now()
    try {
      await save(deps.cwd, doc)
    } catch (error) {
      // Never leave the serialisation latch or the controller behind on a write
      // failure; the next enqueue must still be able to start this workspace.
      active.delete(next.id)
      activeCwds.delete(deps.cwd)
      throw error
    }
    // Persist paragraph progress at most once a second, serialized so two updates can
    // never interleave a read-modify-write on the same document.
    let lastWrite = 0
    let chain = Promise.resolve()
    const onProgress = (info) => {
      const at = Date.now()
      const final = info.processed >= info.total
      if (!final && at - lastWrite < 1_000) return
      lastWrite = at
      chain = chain.then(async () => {
        const snap = await loadQueue(deps.cwd)
        const row = snap.doc.tasks.find(item => item.id === task.id)
        if (row === undefined || row.status !== 'running') return
        row.progress = { ...info, at }
        await save(deps.cwd, snap.doc)
      }).catch((error) => {
        if (process.env.PP_DEBUG) console.error('[queue] progress write failed:', String(error?.message ?? error))
      })
    }
    try {
      const out = await runPipeline(deps.llm, { cwd: deps.cwd, onProgress }, { file: task.file, ...(task.opts ?? {}), write: true }, deps.cfg, controller.signal)
      // Let an in-flight progress write land first: it rewrites the whole document from
      // its own snapshot, so writing the final state before it would be overwritten.
      await chain
      const fresh = await loadQueue(deps.cwd)
      const row = fresh.doc.tasks.find(item => item.id === task.id)
      if (row !== undefined) {
        if (row.status === 'cancelled' || controller.signal.aborted) {
          row.status = 'cancelled'
        } else if (out.status === 'ok') {
          row.status = 'done'
        } else {
          row.status = out.status === 'error' ? 'failed' : 'done'
        }
        row.finishedAt = Date.now()
        row.result = {
          pipelineStatus: out.status,
          rewritten: out.stats?.rewritten,
          processed: out.stats?.processed,
          flagged: out.stats?.flagged,
          skipped: out.stats?.skipped,
          overBudget: out.stats?.overBudget,
          guard: out.guard?.verdict,
          artifacts: (out.artifacts ?? []).length,
          calls: out.spend?.calls,
          inputTokens: out.spend?.inputTokens,
          outputTokens: out.spend?.outputTokens,
        }
        if (out.error !== undefined) row.error = String(out.error).slice(0, 240)
        await save(deps.cwd, fresh.doc)
      }
    } catch (error) {
      await chain
      const fresh = await loadQueue(deps.cwd)
      const row = fresh.doc.tasks.find(item => item.id === task.id)
      if (row !== undefined) {
        row.status = controller.signal.aborted ? 'cancelled' : 'failed'
        row.finishedAt = Date.now()
        row.error = String(error?.message ?? error).slice(0, 240)
        await save(deps.cwd, fresh.doc)
      }
    } finally {
      active.delete(task.id)
      activeCwds.delete(deps.cwd)
    }
    runNext(deps)
    return token
  })().catch(() => undefined)
}

/** Ids this process is currently running (used by tests and the panel). */
export function activeIds() {
  return [...active.keys()]
}
