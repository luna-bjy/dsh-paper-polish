/**
 * Batch-adoption tests: grouping, rule-based selection, and the per-edit fact
 * re-check that makes a batch as safe as reading every row.
 * Run with `node test/groups.mjs`.
 */
import assert from 'node:assert/strict'
import { groupPatches, planAdoption, applyGroups, riskOf } from '../lib/groups.js'

let passed = 0
let failed = 0
const ok = (name, cond, extra) => {
  if (cond) { passed += 1; return }
  failed += 1
  console.log(`FAIL ${name}${extra ? ` :: ${extra}` : ''}`)
}

const SOURCE = '\\section{Method}\nWe leverage the attention module to embed the sequence. '
  + 'Accuracy reaches 91.4% on the test split [3]. We note that the loss is 0.021.\n'
  + '\\section{Results}\nThe model attains 40x speed-up, which is significant.\n'

const PATCHES = [
  { id: 'a1', kind: 'diction', offset: 17, original: 'We leverage', replacement: 'We use', why: '词表' },
  { id: 'a2', kind: 'diction', offset: 40, original: 'embed', replacement: 'fold in' },
  { id: 'b1', kind: 'throat', offset: 100, original: 'We note that ', replacement: '' },
  { id: 'n1', kind: 'number', offset: 74, original: '91.4%', replacement: '92.0%' },
  { id: 'c1', kind: 'cite', offset: 88, original: '[3]', replacement: '[4]' },
  { id: 's1', kind: 'structure', offset: 150, original: 'significant', replacement: 'notable', tell: 'academic-vague' },
]

const byKind = groupPatches(PATCHES, { by: 'kind', source: SOURCE })
ok('grouping counts every row once', byKind.groups.reduce((sum, row) => sum + row.count, 0) === PATCHES.length)
ok('diction group holds two rows', byKind.groups.find(row => row.key === 'diction')?.count === 2, JSON.stringify(byKind.groups))
ok('totals report the fact classes', byKind.totals.blocked === 2 && byKind.totals.safe > 0, JSON.stringify(byKind.totals))
ok('a group carrying a fact edit is labelled blocked', byKind.groups.find(row => row.key === 'number')?.risk === 'blocked')
const crossed = groupPatches(PATCHES, { by: ['kind', 'size'], source: SOURCE })
ok('crossed dimensions widen the key space', crossed.totals.groups >= byKind.totals.groups, `${crossed.totals.groups} vs ${byKind.totals.groups}`)
ok('section grouping uses the manuscript headings', groupPatches(PATCHES, { by: 'section', source: SOURCE }).groups.some(row => row.key === 'Method'))
const unknown = groupPatches(PATCHES, { by: 'bogus-dimension' })
ok('an unknown dimension degrades to kind instead of crashing', unknown.groups.every(row => PATCHES.some(p => p.kind === row.key)))
ok('grouping an empty list is safe', groupPatches([]).groups.length === 0 && groupPatches(null).totals.patches === 0)

ok('riskOf blocks a number change', riskOf('reaches 91.4%', 'reaches 92.0%') === 'blocked')
ok('riskOf blocks a citation change', riskOf('split [3]', 'split [4]') === 'blocked')
ok('riskOf keeps a number that survives as needs-eye', riskOf('91.4% on test', '91.4% on held-out') === 'needs-eye')
ok('riskOf calls a plain word swap safe', riskOf('We leverage', 'We use') === 'safe')
ok('riskOf flags a proper noun lowercased', riskOf('GitHub Actions', 'github actions') === 'needs-eye')

const plan = planAdoption(PATCHES, { excludeKinds: ['number', 'cite'] }, { source: SOURCE })
ok('rules drop the fact edits', !plan.adopt.includes('n1') && !plan.adopt.includes('c1'), JSON.stringify(plan.adopt))
ok('dropped rows carry a reason', plan.skip.every(row => typeof row.reason === 'string' && row.reason.length > 0))
const only = planAdoption(PATCHES, { ids: ['a1', 'a2'] })
ok('an explicit id list adopts nothing else', only.adopt.join(',') === 'a1,a2', JSON.stringify(only.adopt))
const byTell = planAdoption(PATCHES, { includeTells: ['academic-vague'] })
ok('tell filters reach rows that carry a tell', byTell.adopt.join(',') === 's1', JSON.stringify(byTell.adopt))
const capped = planAdoption(PATCHES, { maxChangeChars: 3 })
ok('a size cap rejects the long deletion but keeps the short swap', !capped.adopt.includes('b1') && capped.adopt.includes('a2'), JSON.stringify(capped.skip))
const floored = planAdoption(PATCHES, { minChangeChars: 5 })
ok('a floor rejects a two-character touch', !floored.adopt.includes('a2') && floored.adopt.includes('b1'), JSON.stringify(floored.skip))
const guarded = PATCHES.concat([
  { id: 'e1', kind: 'diction', offset: 74, original: '91.4% on the test', replacement: '91.4% on held-out' },
  { id: 'x1', kind: 'diction', offset: 150, original: 'significant', replacement: 'significant enough' },
])
ok('a value-preserving number edit is needs-eye', riskOf('91.4% on the test', '91.4% on held-out') === 'needs-eye')
const conservative = planAdoption(guarded, { prefer: 'conservative' })
ok('conservative mode takes only fully safe rows', conservative.adopt.includes('x1') && !conservative.adopt.includes('e1') && !conservative.adopt.includes('n1'), JSON.stringify(conservative.skip))
ok('conservative names the reason', conservative.skip.find(row => row.id === 'e1')?.reason === 'not-safe-for-conservative')
ok('conservative does not drop an innocent edit', conservative.adopt.includes('a1'))
const naked = planAdoption(PATCHES, { includeRisk: ['safe'] })
ok('a risk filter keeps only safe rows', naked.adopt.every(id => !['n1', 'c1'].includes(id)) && naked.matched === naked.adopt.length)
ok('preview text is human readable', plan.preview.includes('采纳') && plan.preview.includes('跳过'))
ok('an empty candidate list plans cleanly', planAdoption([]).adopt.length === 0 && planAdoption([]).preview.includes('共 0 条'))

const frozen = SOURCE
const applied = applyGroups(SOURCE, PATCHES, { excludeKinds: ['number', 'cite'] })
ok('batch apply leaves the source untouched in memory', SOURCE === frozen)
ok('safe edits land', applied.text.includes('We use') && applied.text.includes('fold in') && !applied.text.includes('We note that'), applied.text)
ok('fact edits never land', !applied.text.includes('92.0%') && !applied.text.includes('[4]'))
ok('the source still carries its numbers', applied.text.includes('91.4%') && applied.text.includes('0.021'))
ok('counts add up', applied.adoptedCount === applied.applied.length && applied.skippedCount === applied.skipped.length)
ok('conservation passes for the accepted batch', applied.conservation.ok === true && applied.conservation.checked >= 3, JSON.stringify(applied.conservation))

// A second layer must catch the case the risk class let through: the original
// span has no digits, but the replacement invents one.
const smuggled = applyGroups(SOURCE, [{ id: 'evil', kind: 'diction', offset: 17, original: 'We leverage', replacement: 'We 2x leverage' }])
ok('an invented number is rolled back by the fact re-check', smuggled.adoptedCount === 0 && smuggled.text === SOURCE, JSON.stringify(smuggled.skipped))
ok('the rollback names its cause', smuggled.skipped.some(row => row.id === 'evil' && row.reason === 'conservation'))

const doubled = applyGroups(SOURCE, [
  { id: 'q1', kind: 'a', offset: 25, original: 'attention module', replacement: 'encoder block' },
  { id: 'q2', kind: 'b', offset: 25, original: 'attention module', replacement: 'residual stack' },
])
ok('two edits on the same span cannot both win', doubled.adoptedCount === 1 && doubled.skippedCount === 1, JSON.stringify(doubled))
ok('the loser is reported, not silently dropped', doubled.skipped.some(row => row.id === 'q2'))

const dry = applyGroups(SOURCE, PATCHES, { excludeKinds: ['number', 'cite'] }, { dryRun: true })
ok('a dry run is labelled as such', dry.dryRun === true && dry.text === applied.text)
const emptyApply = applyGroups('', PATCHES)
ok('apply without a source errors instead of throwing', emptyApply.error !== undefined && emptyApply.adoptedCount === 0)
// Shift the whole text by four characters without touching the span the patch
// names, so only the recorded offset is stale.
const drifted = applyGroups(SOURCE.replace('Method', 'M1'), [{ id: 'd1', kind: 'diction', offset: 17, original: 'We leverage', replacement: 'We borrow' }])
ok('a drifted offset is still applied via relocation', drifted.adoptedCount === 1 && drifted.text.includes('We borrow'), JSON.stringify(drifted.skipped))

for (const [label, value] of [['groups', byKind], ['plan', plan], ['applied', applied], ['smuggled', smuggled], ['dry', dry], ['empty', emptyApply]]) {
  const copy = JSON.parse(JSON.stringify(value))
  ok(`${label} survives a JSON round trip`, JSON.stringify(copy) === JSON.stringify(value))
  ok(`${label} holds no undefined or NaN`, !/undefined|NaN|Infinity/.test(JSON.stringify(value)))
}

console.log(`${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
