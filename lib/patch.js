/**
 * Structured, character-exact patches for the zero-token repair passes.
 *
 * `deai` / `deGpt` historically returned only a whole rewritten paragraph: an
 * author who agreed with one fix and disagreed with another had no way to take
 * just one. This module turns a before/after pair into an edit script whose rows
 * carry the coordinates a reviewer needs — `offset` into the ORIGINAL text,
 * the exact `original` span and its `replacement` — plus an optional `tell`
 * (GPT_TELL id) and `why` copied from the pass that produced it.
 *
 * Two properties make it safe to adopt row-by-row:
 *   - patches are non-overlapping and sorted by ascending original offset;
 *   - applying them from the END backwards keeps every remaining offset valid,
 *     so any accept/reject subset still lands on the right characters.
 *
 * `invertPatches` produces the rollback script (offsets translated into the
 * post-edit coordinate space), so a round trip before → after → before is exact.
 * Nothing here touches facts on its own — callers run the fact guard on the
 * assembled text, exactly as they do for any other rewrite.
 * @module
 */

/**
 * Diff two strings into ordered non-overlapping patches.
 * @param {string} before - original text.
 * @param {string} after - rewritten text.
 * @param {{ idPrefix?: string, maxCells?: number }} [options] - id prefix and LCS cell budget.
 * @returns {{ patches: object[], changed: boolean, equal: boolean }} edit script.
 */
export function diffPatches(before, after, options = {}) {
  const a = String(before ?? '')
  const b = String(after ?? '')
  const maxCells = Number.isFinite(options.maxCells) ? options.maxCells : 4_000_000
  const ops = diffOps(a, b, maxCells)
  const patches = []
  let offset = 0
  let i = 0
  while (i < ops.length) {
    const op = ops[i]
    if (op.op === 'equal') { offset += op.text.length; i += 1; continue }
    let removed = ''
    let inserted = ''
    while (i < ops.length && ops[i].op !== 'equal') {
      if (ops[i].op === 'delete') removed += ops[i].text
      else inserted += ops[i].text
      i += 1
    }
    patches.push({
      seq: patches.length + 1,
      id: options.idPrefix ? `${options.idPrefix}-p${patches.length + 1}` : `p${patches.length + 1}`,
      offset,
      original: removed,
      replacement: inserted,
    })
    offset += removed.length
  }
  return { patches, changed: patches.length > 0, equal: a === b }
}

/**
 * Find the row's real position. An exact hit at the recorded offset always wins;
 * otherwise the original span is searched in a narrow window, because a panel that
 * adopts rows one by one across a session routinely carries an offset that drifted
 * by a few characters. A window with no match, or with more than one match, is
 * refused rather than guessed — an ambiguous relocation could edit the wrong
 * sentence, which is worse than skipping the row.
 * @param {string} text - current text.
 * @param {string} original - exact span the patch must replace.
 * @param {number} at - recorded offset.
 * @param {number} [window] - how far to search on each side.
 * @returns {{ offset: number, relocated: boolean }|null} position, or null.
 */
export function locatePatch(text, original, at, window = 64) {
  const haystack = String(text ?? '')
  const needle = String(original ?? '')
  // A recorded offset is a coordinate, not a Python-style index: `slice(-5, 1)` reads
  // from the END of the string, so a negative or non-finite `at` used to forge an
  // exact match (slice(-len, -len+n) === the first n characters) and hand back a
  // negative offset that a caller would then splice at the wrong place. Refuse to
  // guess instead — the caller reports the row as unmoved.
  const pos = Number.isFinite(Number(at)) ? Math.trunc(Number(at)) : NaN
  if (!Number.isFinite(pos) || pos < 0) return null
  // An empty span is a pure insertion: there is nothing to match, so the recorded
  // offset is the only available coordinate.
  if (needle.length === 0) return { offset: Math.max(0, Math.min(pos, haystack.length)), relocated: false }
  if (haystack.slice(pos, pos + needle.length) === needle) return { offset: pos, relocated: false }
  const from = Math.max(0, pos - window)
  const to = Math.min(haystack.length, pos + window)
  const slice = haystack.slice(from, to)
  const first = slice.indexOf(needle)
  if (first < 0) return null
  if (slice.indexOf(needle, first + 1) >= 0) return null
  return { offset: from + first, relocated: true }
}

/**
 * Apply a subset of patches. Offsets are in the ORIGINAL coordinate space, so
 * edits are applied from the end backwards; skipping a row cannot shift a later
 * row's target. A row whose `original` no longer matches its offset is relocated
 * inside a small window when that match is unique, and reported as skipped
 * otherwise — never silently applied somewhere else.
 * @param {string} text - original text.
 * @param {object[]} patches - rows from {@link diffPatches}.
 * @param {{ accept?: Array|Set, reject?: Array|Set }} [options] - choose rows.
 * @returns {{ text: string, applied: object[], skipped: object[] }} result.
 */
export function applyPatches(text, patches, options = {}) {
  const accept = options.accept === undefined || options.accept === null ? null : toSet(options.accept)
  const reject = options.reject === undefined || options.reject === null ? null : toSet(options.reject)
  const applied = []
  const skipped = []
  const rows = (Array.isArray(patches) ? patches : []).slice().sort((x, y) => Number(y.offset) - Number(x.offset))
  let out = String(text ?? '')
  for (const patch of rows) {
    const id = patch.id
    if (reject !== null && reject.has(id)) { skipped.push({ id, reason: 'rejected' }); continue }
    if (accept !== null && !accept.has(id)) { skipped.push({ id, reason: 'not-adopted' }); continue }
    const at = Math.max(0, Math.min(Number(patch.offset) || 0, out.length))
    const original = String(patch.original ?? '')
    const placed = locatePatch(out, original, at)
    if (placed === null) {
      skipped.push({
        id,
        reason: out.split(original).length > 2 ? 'original-ambiguous' : 'original-mismatch',
        at,
        expected: clip(original),
        found: clip(out.slice(at, at + original.length)),
      })
      continue
    }
    out = out.slice(0, placed.offset) + String(patch.replacement ?? '') + out.slice(placed.offset + original.length)
    applied.push(placed.relocated ? { ...patch, offset: placed.offset, relocated: true } : patch)
  }
  applied.sort((x, y) => Number(x.offset) - Number(y.offset))
  return { text: out, applied, skipped }
}

/**
 * Build the rollback script for a patch set. Offsets are translated into the
 * AFTER coordinate space so the result can be applied to the rewritten text.
 * @param {object[]} patches - forward rows from {@link diffPatches}.
 * @returns {object[]} reverse rows carrying `reverse: true`.
 */
export function invertPatches(patches) {
  let shift = 0
  return (Array.isArray(patches) ? patches : []).slice()
    .sort((a, b) => Number(a.offset) - Number(b.offset))
    .map(patch => {
      const reverse = {
        seq: patch.seq,
        id: patch.id,
        offset: Number(patch.offset) + shift,
        original: String(patch.replacement ?? ''),
        replacement: String(patch.original ?? ''),
        reverse: true,
      }
      for (const key of ['kind', 'why', 'tell', 'label', 'family']) {
        if (patch[key] !== undefined) reverse[key] = patch[key]
      }
      shift += String(patch.replacement ?? '').length - String(patch.original ?? '').length
      return reverse
    })
}

/**
 * Attach the audit metadata a repair pass recorded (kind / why / tell) to each
 * patch by matching the exact replaced span against the pass's edit log.
 * @param {object[]} patches - rows from {@link diffPatches}.
 * @param {object[]} edits - `{ kind, why, from, to, tell }` rows from deai/deGpt.
 * @returns {object[]} patches with metadata where a match was found.
 */
export function attachEdits(patches, edits = []) {
  const log = Array.isArray(edits) ? edits : []
  const byFrom = new Map()
  for (const edit of log) {
    const from = String(edit?.from ?? '').replace(/\s+/g, '')
    if (from.length > 0 && !byFrom.has(from)) byFrom.set(from, edit)
  }
  return patches.map((patch, index) => {
    const span = String(patch.original ?? '')
    const key = span.replace(/\s+/g, '')
    // 1) exact normalised span, 2) the edit whose truncated `from` contains or
    // equals this span, 3) positional fallback when the log order matches the
    // diff order. The fallback is deliberately last: a fuzzy match on a one-char
    // span would otherwise steal metadata from a neighbouring, unrelated edit.
    let hit = byFrom.get(key)
    if (hit === undefined) {
      hit = log.find(edit => {
        const from = String(edit?.from ?? '')
        return from.length > 0 && span.length > 0
          && (from.includes(span) || span.includes(from))
          && from.length >= span.length
      })
    }
    if (hit === undefined && log[index] !== undefined && log.length === patches.length) hit = log[index]
    if (hit === undefined) return patch
    const out = { ...patch }
    for (const key2 of ['kind', 'why', 'tell']) {
      if (hit[key2] !== undefined) out[key2] = hit[key2]
    }
    return out
  })
}

/* ------------------------------------------------------------------ internals */

/** Common-prefix/suffix trim, then a bounded LCS for the middle, then normalise. */
function diffOps(a, b, maxCells) {
  let pre = 0
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre += 1
  let suf = 0
  while (suf < a.length - pre && suf < b.length - pre
    && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf += 1
  const midA = a.slice(pre, a.length - suf)
  const midB = b.slice(pre, b.length - suf)
  const ops = []
  if (pre > 0) ops.push({ op: 'equal', text: a.slice(0, pre) })
  if (midA.length === 0 && midB.length > 0) ops.push({ op: 'insert', text: midB })
  else if (midB.length === 0 && midA.length > 0) ops.push({ op: 'delete', text: midA })
  else if (midA.length > 0 && midB.length > 0) {
    if (midA.length * midB.length <= maxCells) pushLcs(ops, midA, midB)
    else ops.push({ op: 'delete', text: midA }, { op: 'insert', text: midB })
  }
  if (suf > 0) ops.push({ op: 'equal', text: a.slice(a.length - suf) })
  return ops
}

/** LCS dynamic program, collapsed into alternating equal/delete/insert runs. */
function pushLcs(sink, a, b) {
  const n = a.length
  const m = b.length
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j]
        ? dp[i + 1][j + 1] + 1
        : Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }
  let i = 0
  let j = 0
  let op = null
  let buf = ''
  const flush = () => { if (buf.length > 0) { sink.push({ op, text: buf }); buf = '' } }
  const emit = (next, char) => {
    if (next !== op) flush()
    op = next
    buf += char
  }
  while (i < n && j < m) {
    if (a[i] === b[j]) { emit('equal', a[i]); i += 1; j += 1 }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { emit('delete', a[i]); i += 1 }
    else { emit('insert', b[j]); j += 1 }
  }
  while (i < n) { emit('delete', a[i]); i += 1 }
  while (j < m) { emit('insert', b[j]); j += 1 }
  flush()
}

function toSet(value) {
  return value instanceof Set ? value : new Set(Array.isArray(value) ? value : [value])
}

function clip(value) {
  const text = String(value ?? '')
  return text.length > 60 ? `${text.slice(0, 60)}…` : text
}
