/**
 * Shared line index for deterministic scanners.
 *
 * Naive `for (i = 0; i < hit; i++) if (text[i] === '\n') line++` makes a scan
 * O(chars × hits): on a 260 KB manuscript that alone cost 81 seconds. Build the
 * offsets once per inspection and answer each lookup in O(log lines).
 * @module
 */

/** A few recently built indexes, keyed by the immutable source string. */
const INDEX_CACHE = new Map()
const INDEX_CACHE_MAX = 4
/** Do not retain the indexes of very large documents across calls. */
const INDEX_CACHE_MAX_CHARS = 1_000_000

/**
 * @param {string} text - source to index.
 * @returns {{ at(index: number): number, text(line: number): string, raw(line: number): string }}
 */
export function lineIndex(text) {
  const source = String(text ?? '')
  const cached = INDEX_CACHE.get(source)
  if (cached !== undefined) {
    // Refresh recency so a report's shared manuscript stays resident while the
    // many probes of one pass ask for it.
    INDEX_CACHE.delete(source)
    INDEX_CACHE.set(source, cached)
    return cached
  }
  const starts = [0]
  // indexOf is native; the per-character JS loop this replaces showed up as the
  // single largest self-time hotspot of a full report on a 260k-character draft.
  for (let nl = source.indexOf('\n'); nl !== -1; nl = source.indexOf('\n', nl + 1)) starts.push(nl + 1)
  const rows = source.split('\n')

  const index = {
    /** 1-based line containing a 0-based character offset. Newline characters belong to the line they end. */
    at(position) {
      const target = Math.max(0, Math.min(Number(position) || 0, source.length))
      let lo = 0
      let hi = starts.length - 1
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1
        if (starts[mid] <= target) lo = mid; else hi = mid - 1
      }
      return lo + 1
    },
    /** Trimmed text of a 1-based line. */
    text(line) {
      return (rows[Math.max(0, (Number(line) || 1) - 1)] ?? '').trim()
    },
    /** Raw text of a 1-based line. */
    raw(line) {
      return rows[Math.max(0, (Number(line) || 1) - 1)] ?? ''
    },
  }
  if (source.length <= INDEX_CACHE_MAX_CHARS) {
    if (INDEX_CACHE.size >= INDEX_CACHE_MAX) INDEX_CACHE.delete(INDEX_CACHE.keys().next().value)
    INDEX_CACHE.set(source, index)
  }
  return index
}
