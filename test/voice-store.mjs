/**
 * Persistent voice-profile tests. Run with `node test/voice-store.mjs`.
 */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, readdir, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  VOICE_RELATIVE, emptyProfile, loadProfile, refreshBaseline, recordDecision,
  deriveHabits, voicePromptBlock, resetProfile,
} from '../lib/voice-store.js'

let passed = 0
let failed = 0
const ok = (name, cond, extra) => {
  if (cond) { passed += 1; return }
  failed += 1
  console.log(`FAIL ${name}${extra ? ` :: ${extra}` : ''}`)
}

const workspace = await mkdtemp(join(tmpdir(), 'voice-'))
const sentences = count => Array.from({ length: count }, (_, i) => `The catalyst converts substrate ${i + 1} at ${20 + i} percent under the stated conditions.`).join(' ')

ok('the profile path stays in the plugin folder', VOICE_RELATIVE.startsWith('.dsh-paper-polish/'))

const fresh = await loadProfile(workspace)
ok('a first run reports no file but a usable shape', fresh.exists === false && fresh.profile.baseline.sentences === 0 && Array.isArray(fresh.profile.habits))
ok('emptyProfile is self-consistent', emptyProfile().version === 1 && emptyProfile().learned.decisions === 0)

const bad = await refreshBaseline(workspace, [{ label: 'tiny', text: 'too short' }])
ok('a sample that is too small is refused', bad.ok === false && bad.error.includes('40') && bad.added === 0)

const first = await refreshBaseline(workspace, [
  { label: 'intro.tex', text: sentences(26) },
  { label: 'method.tex', text: sentences(14) },
])
ok('sampling writes a profile', first.ok === true && first.added === 2 && first.profile.baseline.sentences === 40, JSON.stringify(first.profile.baseline.length))
ok('two sources are recorded', first.profile.sources.length === 2 && first.profile.sources[0].label === 'intro.tex')
ok('the merged mean is numeric and finite', Number.isFinite(first.profile.baseline.length.mean) && first.profile.baseline.length.mean > 0)
ok('the file really exists on disk', JSON.parse(await readFile(join(workspace, VOICE_RELATIVE), 'utf8')).samples === 2)

const second = await refreshBaseline(workspace, [{ label: 'si.tex', text: sentences(10) }])
ok('a later sample adds weight instead of replacing', second.ok === true && second.profile.baseline.sentences === 50 && second.profile.samples === 3)
const replaced = await refreshBaseline(workspace, [{ label: 'only.tex', text: sentences(12) }], { replace: true })
ok('replace drops the earlier merge', replaced.profile.baseline.sentences === 12 && replaced.profile.sources.length === 1)
await refreshBaseline(workspace, [{ label: 'back.tex', text: sentences(30) }], { replace: true })

const skipMix = await refreshBaseline(workspace, [{ label: 'x', text: 'short' }, { label: 'y', text: sentences(5) }])
ok('invalid rows are skipped while valid ones count', skipMix.added === 1 && skipMix.skipped === 1)

const idem = await recordDecision(workspace, { patchId: 'p1', kind: 'diction', adopted: true, original: 'leverage', replacement: 'use' })
ok('an adoption is recorded', idem.ok === true && idem.recorded === true && idem.learned.kinds.diction.adopted === 1)
const again = await recordDecision(workspace, { patchId: 'p1', kind: 'diction', adopted: true, original: 'leverage', replacement: 'use' })
ok('the same patch id is not double counted', again.recorded === false && again.reason === 'already-recorded' && again.learned.kinds.diction.adopted === 1)
const noop = await recordDecision(workspace, { patchId: 'p2', kind: 'diction', adopted: true, original: 'same', replacement: 'same' })
ok('a no-op decision is discarded', noop.recorded === false && noop.reason === 'no-op')
const missing = await recordDecision(workspace, { kind: 'diction', adopted: true, original: 'a', replacement: 'b' })
ok('a decision without an id errors cleanly', missing.ok === false && missing.reason === 'missing-id')

for (let i = 0; i < 6; i += 1) {
  await recordDecision(workspace, { patchId: `v${i}`, kind: 'throat-clearing', adopted: false, original: 'It is worth noting that x', replacement: 'x' })
}
for (let i = 0; i < 5; i += 1) {
  await recordDecision(workspace, { patchId: `a${i}`, kind: 'diction', adopted: true, original: 'leverage the', replacement: 'use the' })
}
const tells = await recordDecision(workspace, { patchId: 't1', kind: 'structure', tell: 'emdash', adopted: false, original: 'a — b', replacement: 'a, b' })
ok('a tell is tracked alongside the kind', tells.learned.tells.emdash.rejected === 1 && tells.learned.kinds.structure.rejected === 1)
ok('the decision ledger counts', tells.learned.decisions === 13, String(tells.learned.decisions))

const habits = await deriveHabits(workspace)
ok('habits are derived from a real sample set', habits.ok === true && habits.habits.length >= 3, JSON.stringify(habits.habits))
ok('a repeatedly vetoed kind becomes an avoid rule', habits.habits.some(row => row.text.includes('throat-clearing') && row.text.includes('不要')))
ok('a repeatedly adopted kind becomes a batch rule', habits.habits.some(row => row.text.includes('diction') && row.text.includes('批量')))
ok('sentence rhythm is stated with its basis', habits.habits.some(row => row.text.includes('句长') && row.basis.length > 0))
ok('confidence rises with evidence', habits.confidence !== 'low', habits.confidence)
const persisted = await loadProfile(workspace)
ok('derived habits persist', persisted.profile.habits.length === habits.habits.length)

const block = voicePromptBlock(persisted.profile)
ok('the prompt block carries the habits', block.includes('作者声音画像') && block.includes('throat-clearing') && block.includes('服从'))

// Weak evidence must be labelled, never asserted as fact.
const thin = await mkdtemp(join(tmpdir(), 'voice-thin-'))
await refreshBaseline(thin, [{ label: 'one.tex', text: sentences(6) }])
const thinHabits = await deriveHabits(thin)
ok('a thin sample yields low confidence', thinHabits.confidence === 'low' && thinHabits.habits.every(row => row.basis.length > 0), JSON.stringify(thinHabits))
ok('the fallback prompt says so', voicePromptBlock(thinHabits.profile ?? await loadProfile(thin)).includes('画像'))
ok('no profile at all still gives usable guidance', voicePromptBlock(emptyProfile()).includes('尚未建立'))
ok('a profile with sentences but no habits degrades gracefully', voicePromptBlock({ baseline: { sentences: 30 }, habits: [], learned: { decisions: 0 } }).includes('通用学术规范'))

// A damaged file is parked, not silently replaced.
const wrecked = await mkdtemp(join(tmpdir(), 'voice-broken-'))
await mkdir(join(wrecked, '.dsh-paper-polish'), { recursive: true })
await writeFile(join(wrecked, VOICE_RELATIVE), '{ this is not json', 'utf8')
const broken = await loadProfile(wrecked)
ok('a corrupt profile reports an error', broken.error.includes('合法 JSON'), broken.error)
ok('the corrupt bytes are parked in a backup', broken.backup !== undefined && (await readdir(join(wrecked, '.dsh-paper-polish'))).some(name => name.includes('.corrupt-')))
ok('the reader still gets a usable shape', broken.profile.baseline !== undefined && Array.isArray(broken.profile.habits))
const refused = await refreshBaseline(wrecked, [{ label: 'n.tex', text: sentences(10) }])
ok('a fresh sample recovers the store after the backup', refused.ok === true && refused.profile.baseline.sentences > 0)

const cleared = await resetProfile(workspace)
ok('reset empties the file but keeps it', cleared.ok === true && (await loadProfile(workspace)).profile.habits.length === 0)
ok('writing resumes after reset', (await recordDecision(workspace, { patchId: 'z1', kind: 'unit', adopted: true, original: '10 %', replacement: '10%' })).recorded === true)

const shape = await loadProfile(workspace)
const json = JSON.stringify(shape.profile)
ok('the profile survives a JSON round trip', JSON.stringify(JSON.parse(json)) === json)
ok('the profile holds no undefined or NaN', !/undefined|NaN/.test(json))
ok('every numeric leaf is finite', (() => {
  const walk = node => {
    if (typeof node === 'number') return Number.isFinite(node)
    if (Array.isArray(node)) return node.every(walk)
    if (node && typeof node === 'object') return Object.values(node).every(walk)
    return true
  }
  return walk(shape.profile)
})())

console.log(`${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
