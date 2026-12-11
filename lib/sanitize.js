/**
 * Make a tool result lossless JSON: the Host rejects an output value that cannot
 * survive a JSON round-trip, so `undefined` fields and non-finite numbers must
 * never reach it. Optional fields are dropped instead of being set to undefined.
 * @module
 */

const MAX_DEPTH = 8

/**
 * Recursively normalise a value for the tool output channel.
 * @param {any} value - anything a tool returned.
 * @param {number} [depth] - recursion guard.
 * @returns {any} a JSON-safe value, or undefined when the input carries no value.
 */
export function plain(value, depth = 0) {
  if (value === undefined) return undefined
  if (depth >= MAX_DEPTH) return null
  if (value === null) return null
  const kind = typeof value
  if (kind === 'number') return Number.isFinite(value) ? value : null
  if (kind === 'bigint') return String(value)
  if (kind === 'boolean' || kind === 'string') return value
  if (kind === 'function' || kind === 'symbol') return undefined
  if (value instanceof Date) return value.toISOString()
  if (Array.isArray(value)) return value.map(item => (item === undefined ? null : plain(item, depth + 1)))
  if (value instanceof Map) return Object.fromEntries([...value].map(([key, item]) => [String(key), plain(item, depth + 1)]))
  if (value instanceof Set) return [...value].map(item => plain(item, depth + 1))
  const out = {}
  for (const [key, item] of Object.entries(value)) {
    const clean = plain(item, depth + 1)
    if (clean !== undefined) out[key] = clean
  }
  return out
}

/**
 * Wrap a tool definition so its result always round-trips.
 * @param {object} tool - a registered tool definition.
 * @returns {object} the same tool with a sanitising execute.
 */
export function withSanitize(tool) {
  const run = tool.execute
  tool.execute = async (args, exec) => {
    const clean = plain(await run(args, exec))
    return clean === undefined ? { status: 'noop', error: '工具没有返回内容' } : clean
  }
  return tool
}
