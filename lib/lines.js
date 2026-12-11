/**
 * Shared line index for deterministic scanners.
 *
 * Naive `for (i = 0; i < hit; i++) if (text[i] === '\n') line++` makes a scan
 * O(chars × hits): on a 260 KB manuscript that alone cost 81 seconds. Build the
 * offsets once per inspection and answer each lookup in O(log lines).
 * @module
 */

/**
 * @param {string} text - source to index.
 * @returns {{ at(index: number): number, text(line: number): string, raw(line: number): string }}
 */
export function lineIndex(text) {
  const source = String(text ?? '')
  const starts = [0]
  for (let i = 0; i < source.length; i += 1) if (source[i] === '\n') starts.push(i + 1)
  const rows = source.split('\n')

  return {
    /** 1-based line containing a 0-based character offset. Newline characters belong to the line they end. */
    at(index) {
      const target = Math.max(0, Math.min(Number(index) || 0, source.length))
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
}
