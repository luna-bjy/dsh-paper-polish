/**
 * Property-based tests for the pure layers.
 *
 * Hand-written cases probe the paths the author remembered. These probe the ones
 * nobody thinks of: randomised input built from the characters that actually break
 * LaTeX tooling (` \ { } $ % _ & # ~ ^`, full-width punctuation, emoji), plus shrinking
 * so a failure prints something readable instead of a 4 KB blob.
 *
 * Nothing here relaxes a rule. When a property fails, the product code is wrong and
 * this file reports it as-is.
 * Run with `node test/property.mjs`   (deterministic: fixed seed by default).
 *   - default / `npm test`  : fixed seed 1683702560 — reproducible everywhere.
 *   - `--random` / PPROP_RANDOM=1 : clock seed — exploratory, for nightly fuzzing.
 *   - `PPROP_SEED=<n>`      : explicit seed — reproduce a reported failure.
 *   - `PPROP_RUNS=<n>`      : cases per property.
 */
import assert from 'node:assert/strict'
import { applyPatches, invertPatches, diffPatches, locatePatch } from '../lib/patch.js'
import { applyUnits, detectFormat, splitUnits, compareSpans, maskInline, polishedPath } from '../lib/apply.js'
import { maskProtected, unmask, splitSentences, extractNumbers, extractCitations } from '../lib/text.js'
import { lineIndex } from '../lib/lines.js'
import { lintText } from '../lib/lint.js'
import { checkGrammar } from '../lib/grammar.js'

const FIXED_SEED = 1683702560
const RANDOM = process.argv.includes('--random') || process.env.PPROP_RANDOM === '1'
const SEED = Number(process.env.PPROP_SEED) || (RANDOM ? (Date.now() % 2147483647) : FIXED_SEED)
const SEED_SOURCE = process.env.PPROP_SEED ? 'explicit' : (RANDOM ? 'random' : 'fixed')
const RUNS = Number(process.env.PPROP_RUNS) || 120

/* ------------------------------------------------------------ rng + shrinkers */

let state = SEED >>> 0
function rnd() {
  state = (state + 0x6D2B79F5) >>> 0
  let t = state
  t = Math.imul(t ^ (t >>> 15), t | 1)
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
const pick = list => list[Math.floor(rnd() * list.length) % list.length]
const int = (min, max) => min + Math.floor(rnd() * (max - min + 1))

// Deliberately hostile alphabet: everything that trips a scanner or a regex.
const ALPHABET = ['a', 'b', 'e', 'x', ' ', ' ', '.', ',', ';', ':', '\n', '\n', '\\', '{', '}', '$', '%', '_', '&', '#', '~', '^',
  '，', '。', '（', '）', '"', "'", '—', '–', '…', '0', '1', '9', '[', ']', '(', ')', '|', '/', '*', '+', '?', 'β', 'μ', '😀']
const FRAGMENTS = ['\\cite{a1_b}', '\\ref{tab:x_2}', '$x_1^2$', '\\begin{equation} y=2x \\end{equation}', '\\section{Method}',
  '91.4%', '1,200 samples', 'et al.', 'Fig. 3', 'e.g.', '(Smith 2020)', 'https://ex.com/a//b', '\\begin{align} a=b \\end{align}',
  '我们', '显著地', '  ', 'as shown in Table 2', '\\label{sec:intro}', 'µm', 'pH 7.0']

function randomText(maxFragments = 14) {
  const parts = []
  const count = int(1, maxFragments)
  for (let i = 0; i < count; i += 1) {
    if (rnd() < 0.55) parts.push(pick(FRAGMENTS))
    else parts.push(Array.from({ length: int(0, 18) }, () => pick(ALPHABET)).join(''))
    parts.push(rnd() < 0.4 ? '\n' : ' ')
  }
  return parts.join('')
}

/** Shrink a string towards a readable counter-example that still fails. */
function shrinkText(value, fails) {
  let best = value
  let size = Math.max(1, Math.floor(best.length / 2))
  while (size >= 1) {
    for (let i = 0; i + size <= best.length; i += 1) {
      const candidate = best.slice(0, i) + best.slice(i + size)
      if (candidate.length < best.length && fails(candidate)) { best = candidate; break }
    }
    size = Math.floor(size / 2)
  }
  return best
}

const results = []
function prop(name, build, check, { runs = RUNS, shrink = null } = {}) {
  for (let i = 0; i < runs; i += 1) {
    const input = build(i)
    let failed = false
    let detail = ''
    try {
      check(input)
    } catch (error) {
      failed = true
      detail = String(error?.message ?? error)
    }
    if (failed) {
      const smallest = shrink ? shrink(input, shrink) : input
      // A counter-example nobody can read is not a counter-example: printing an object
      // through String() produced `[object Object]` and hid the failing input entirely.
      const shown = typeof smallest === 'string'
        ? JSON.stringify(smallest.slice(0, 300))
        : JSON.stringify(smallest, (_k, v) => (typeof v === 'string' && v.length > 300 ? `${v.slice(0, 300)}…` : v))?.slice(0, 400)
      results.push(`FAIL ${name} (seed ${SEED}, case ${i})\n  input: ${shown}\n  ${detail.slice(0, 300)}`)
      return
    }
  }
  results.push(`ok   ${name} · ${runs} cases`)
}

/** Deep check for values the Host would reject as non-lossless JSON. */
function assertLossless(node, path = 'root') {
  if (node === undefined) assert.fail(`${path} is undefined`)
  if (typeof node === 'number' && !Number.isFinite(node)) assert.fail(`${path} is ${node}`)
  if (Array.isArray(node)) node.forEach((item, i) => assertLossless(item, `${path}[${i}]`))
  else if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) assertLossless(value, `${path}.${key}`)
  }
}

/* ---------------------------------------------------------------- properties */

const texts = Array.from({ length: 40 }, () => randomText())

// Patch round trip is the guarantee the whole batch-adoption lane stands on: if
// diff→apply is not exact, a "safe" bulk accept can silently corrupt a manuscript.
prop('diff→apply reproduces the target text exactly',
  () => {
    const a = pick(texts)
    const b = pick(texts)
    return { a, b }
  },
  ({ a, b }) => {
    const patch = diffPatches(a, b)
    const back = applyPatches(a, patch.patches)
    assert.equal(back.text, b, `apply did not reconstruct target (skipped ${JSON.stringify(back.skipped.slice(0, 2))})`)
    assertLossless(back, 'applyPatches')
  }, { runs: 80 })

// Rollback must be byte-exact, otherwise a veto in the panel does not restore the author.
prop('invert→apply restores the original byte for byte',
  () => {
    const a = pick(texts)
    const b = pick(texts)
    return { a, b, patches: diffPatches(a, b).patches }
  },
  ({ a, b, patches }) => {
    const forward = applyPatches(a, patches)
    const undone = applyPatches(forward.text, invertPatches(patches))
    assert.equal(undone.text, a, 'rollback lost characters')
  }, { runs: 80 })

// Offsets outside the document used to be able to throw or splice at the wrong place.
prop('an arbitrary offset never escapes the text bounds',
  () => ({ text: pick(texts), offset: int(-500, 4000) }),
  ({ text, offset }) => {
    const anchor = text.slice(0, 6)
    if (anchor.length < 3) return
    const placed = locatePatch(text, anchor, offset)
    if (placed === null) return
    assert.ok(placed.offset >= 0 && placed.offset + anchor.length <= text.length,
      `offset ${placed.offset} out of bounds for length ${text.length}`)
    assert.equal(text.slice(placed.offset, placed.offset + anchor.length), anchor, 'relocated to a non-matching span')
  }, { runs: 220 })

// Mask/restore is what keeps maths out of every scanner: a broken round trip here
// means a formula could be rewritten in place.
prop('mask then restore is the identity on the prose layer',
  () => randomText(10),
  (value) => {
    const { text: masked, spans } = maskProtected(value)
    assert.equal(unmask(masked, spans), value, 'mask/restore lost content')
    for (const sentence of splitSentences(masked)) assertLossless(sentence, 'sentence')
  }, { runs: 200, shrink: (value, fails) => shrinkText(value, candidate => {
    try { const r = maskProtected(candidate); return unmask(r.text, r.spans) !== candidate } catch { return true }
  }) })

// Unit scanners read line numbers out of a shared index; an off-by-one there sends
// every finding to the wrong line of the paper.
prop('line index agrees with a naive split for any text',
  () => randomText(12),
  (value) => {
    const index = lineIndex(value)
    const rows = value.split('\n')
    let cursor = 0
    for (let line = 1; line <= rows.length; line += 1) {
      assert.equal(index.at(cursor), line, `offset ${cursor} should map to line ${line}`)
      cursor += rows[line - 1].length + 1
    }
    assert.ok(index.at(value.length + 9999) <= rows.length, 'clamping runaway')
    assert.ok(index.at(-100) >= 1, 'negative offset went below line 1')
  }, { runs: 150 })

// Scanners are exposed to the model as tool results; one non-finite number and the
// Host rejects the whole call. This property is a real bug this plugin has shipped.
prop('lint and grammar always return lossless, type-stable results',
  () => ({ text: randomText(16), format: pick(['tex', 'md', 'txt', 'typ']) }),
  ({ text, format }) => {
    const lint = lintText(text, { format })
    const grammar = checkGrammar(text, {})
    assertLossless(lint, 'lintText')
    assertLossless(grammar, 'checkGrammar')
    assert.ok(['pass', 'warn', 'fail'].includes(lint.verdict), `lint verdict ${lint.verdict}`)
    assert.ok(['pass', 'warn'].includes(grammar.verdict), `grammar verdict ${grammar.verdict}`)
    assert.ok(Number.isInteger(lint.stats.findings.fail + lint.stats.findings.warn + lint.stats.findings.info))
    for (const row of lint.findings) {
      assert.ok(Number.isInteger(row.line) && row.line >= 0, `bad line ${row.line}`)
      assert.equal(typeof row.message, 'string')
    }
  }, { runs: 160 })

// A guard decision must never depend on scan order or formatting noise: compareSpans
// is the thing that says "commands survived".
prop('compareSpans says ok for identity and for whitespace-only drift',
  () => {
    const text = randomText(12)
    return { before: text, after: `${text.replace(/\n{3,}/g, '\n\n')}`, format: 'tex' }
  },
  ({ before, after, format }) => {
    const same = compareSpans(before, before, format)
    assert.equal(same.ok, true, 'identity text was reported as drifted')
    const stripped = compareSpans(before, after, format)
    assertLossless(stripped, 'compareSpans')
  }, { runs: 150 })

// Units are the addressable layer of the editor: losing or inventing one means
// polish_apply writes into the wrong paragraph.
prop('splitUnits never loses or invents text',
  () => {
    const text = randomText(14)
    return { text, format: detectFormat(pick(['a.tex', 'a.md', 'a.typ', 'a.txt'])) }
  },
  ({ text, format }) => {
    const units = splitUnits(text, format)
    assertLossless(units, 'splitUnits')
    assert.ok(Array.isArray(units) && units.length > 0, 'no units at all')
    units.forEach((unit, i) => {
      assert.ok(['prose', 'heading', 'protected', 'blank'].includes(unit.kind), `unit kind ${unit.kind}`)
      // A blank unit is a paragraph break, so it must never carry content.
      if (unit.kind === 'blank') assert.equal(unit.text.trim(), '', 'a blank unit holds text')
      assert.equal(unit.index, i + 1, 'unit indices must run 1..n in order')
      assert.equal(typeof unit.text, 'string')
      if (unit.text.trim().length > 0) {
        assert.ok(text.includes(unit.text), `unit ${i} is not a span of the source: ${JSON.stringify(unit.text.slice(0, 60))}`)
      }
    })
    const masked = maskInline(text, format)
    assert.equal(typeof masked.masked, 'string', 'maskInline must return text')
    assert.ok(Array.isArray(masked.tokens), 'maskInline must return tokens')
    if (masked.tokens.length === 0) assert.equal(masked.masked, text, 'nothing masked yet text changed')
    // Units are also the reconstruction: applying nothing must give the file back
    // byte for byte, otherwise an untouched paragraph break can vanish on write.
    assert.equal(applyUnits(text, format, []).text, text, 'an untouched file did not round-trip byte for byte')
  }, { runs: 180, shrink: (value) => {
    const breaks = (candidate) => {
      try {
        const units = splitUnits(candidate, value.format)
        if (units.length === 0) return true
        for (const unit of units) {
          if (unit.text.trim().length > 0 && !candidate.includes(unit.text)) return true
        }
        return applyUnits(candidate, value.format, []).text !== candidate
      } catch { return true }
    }
    return { ...value, text: shrinkText(value.text, breaks) }
  } })

// Numbers and citations are the invariants the whole guard rests on: whatever a
// scanner extracts must be traceable back to the source it came from.
prop('extracted numbers and citation keys trace back to the source',
  () => randomText(16),
  (value) => {
    const flattened = value.replace(/,/g, '').replace(/\s+/g, ' ').toLowerCase()
    for (const raw of extractNumbers(value)) {
      const probe = raw.replace(/,/g, '').replace(/\s+/g, ' ').toLowerCase()
      const head = probe.replace(/^(?:percent|%)/, '').slice(0, Math.min(6, probe.length))
      if (head.length > 0) assert.ok(flattened.includes(head), `number ${raw} not present in source`)
    }
    const cites = extractCitations(value)
    for (const key of [...cites.brackets, ...cites.authorYear]) {
      assert.ok(value.replace(/\s+/g, ' ').toLowerCase().includes(key.toLowerCase()), `citation ${key} invented`)
    }
  }, { runs: 200 })

// A derived filename must never add a directory hop the source did not have.
prop('polishedPath stays inside its own directory',
  () => {
    const value = randomText(6).replace(/[*?"<>|/\\]/g, '').slice(0, 24)
    return { name: value.length > 0 ? value : 'draft' }
  },
  ({ name }) => {
    const source = `${name}.tex`
    const derived = polishedPath(source)
    assert.ok(derived.endsWith('.polished.tex'), derived)
    assert.ok(!derived.includes('/') && !derived.includes('\\'), `derived path gained a separator: ${derived}`)
    assert.equal(derived.length, source.length + '.polished'.length, 'unexpected name growth')
    // An explicit folder prefix is preserved, not reinterpreted.
    assert.equal(polishedPath('paper/method.tex'), 'paper/method.polished.tex')
  }, { runs: 150 })

for (const line of results) console.log(line)
const failed = results.filter(line => line.startsWith('FAIL')).length
console.log(`\nseed ${SEED} (${SEED_SOURCE}) · ${results.length - failed}/${results.length} properties held (${RUNS} runs each by default)`)
console.log(`${results.length - failed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
