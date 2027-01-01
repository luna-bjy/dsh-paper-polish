/**
 * File access for the plugin's own artifacts (glossary, polished copies, reports,
 * panels). This goes through Node's filesystem API, the same channel other
 * installed plugins use for their store files — the Host `fs` service is the
 * approval-aware tool channel, not a plugin persistence API.
 *
 * Two invariants hold here: callers resolve paths through insideWorkspace before
 * writing, and plain text is never written to a .docx/.docm name (that would be a
 * fake Word file). Derived artifacts may overwrite their own generated files.
 * @module
 */

import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'

/**
 * Resolve a user-supplied path and prove it stays inside the workspace.
 * @param {string} cwd - absolute workspace directory.
 * @param {string} target - relative path (or absolute path inside the workspace).
 * @returns {{ path: string, rel: string }|{ error: string }} the resolved path or the refusal.
 */
export function insideWorkspace(cwd, target) {
  const raw = String(target ?? '').trim()
  if (raw.length === 0) return { error: '路径为空' }
  if (/[*?"<>|]/.test(raw)) return { error: '路径含非法字符' }
  const root = resolve(cwd)
  const absolute = isAbsolute(raw) ? resolve(raw) : resolve(root, raw)
  if (absolute !== root && !absolute.startsWith(root + sep)) {
    return { error: `只能处理工作区内的文件（${root}），收到 ${absolute}` }
  }
  return { path: absolute, rel: absolute === root ? '.' : absolute.slice(root.length + 1).split(sep).join('/') }
}

/**
 * Read a UTF-8 text file.
 * @param {string} path - absolute path.
 * @param {AbortSignal} [signal] - cancellation.
 * @returns {Promise<string>} the content.
 */
export async function readText(path, signal) {
  return readFile(path, { encoding: 'utf8', signal })
}

/**
 * Read and parse a JSON file, returning a fallback when it is absent or damaged.
 * @param {string} path - absolute path.
 * @param {any} fallback - value used when the file does not exist.
 * @returns {Promise<{ value: any, exists: boolean, error?: string }>} the outcome.
 */
export async function readJson(path, fallback) {
  let raw
  try {
    raw = await readFile(path, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return { value: fallback, exists: false }
    return { value: fallback, exists: false, error: String(error?.message ?? error) }
  }
  try {
    return { value: JSON.parse(raw), exists: true }
  } catch (error) {
    return { value: fallback, exists: true, error: `文件不是合法 JSON：${String(error?.message ?? error)}` }
  }
}

/** In-process write queue per target path: two concurrent writers to the same
 * file would otherwise race on replace-over-existing (EPERM/EBUSY on Windows). */
const writeLocks = new Map()

/**
 * Write a UTF-8 text file atomically, creating the parent directory when needed.
 * Concurrent calls for the same resolved path are serialised (last call wins).
 * @param {string} path - absolute path.
 * @param {string} content - full file text.
 * @returns {Promise<{ ok: boolean, error?: string }>} the outcome.
 */
export async function writeText(path, content) {
  if (/\.(docx|docm)$/i.test(String(path ?? ''))) {
    return { ok: false, error: '插件只写文本产物，不会把纯文本写入 .docx/.docm；请用工作区的 docx-bridge 回填 Word' }
  }
  const key = resolve(String(path ?? ''))
  const previous = writeLocks.get(key) ?? Promise.resolve()
  const task = previous.catch(() => {}).then(async () => {
    let temp
    try {
      await mkdir(dirname(path), { recursive: true })
      // Unique temp name: two concurrent writers in the same process must not
      // share a `.tmp-<pid>` file and clobber each other's half-written content.
      temp = `${path}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`
      await writeFile(temp, content, 'utf8')
      await rename(temp, path)
      return { ok: true }
    } catch (error) {
      if (temp !== undefined) await unlink(temp).catch(() => {})
      return { error: String(error?.message ?? error), ok: false }
    }
  })
  const tail = task.finally(() => {
    if (writeLocks.get(key) === tail) writeLocks.delete(key)
  })
  writeLocks.set(key, tail)
  return task
}

/**
 * Whether a path exists as a file.
 * @param {string} path - absolute path.
 * @returns {Promise<boolean>} existence.
 */
export async function exists(path) {
  try {
    await readFile(path)
    return true
  } catch {
    return false
  }
}
