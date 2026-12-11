/**
 * Panel augmentation tests: the citation-support matrix, grouped batch adoption,
 * the author-voice card and the dry-run bar. Run with `node test/panel2.mjs`.
 */
import assert from 'node:assert/strict'
import { renderPanel, panelFromPatches } from '../lib/panel.js'

let passed = 0
let failed = 0
const ok = (name, cond, extra) => {
  if (cond) { passed += 1; return }
  failed += 1
  console.log(`FAIL ${name}${extra ? ` :: ${extra}` : ''}`)
}

/** Claim coverage shaped like lib/bibcontext.js claimCoverage output. */
const coverage = {
  claims: [
    { id: 1, text: 'Accuracy reaches 91.4%', line: 12, keys: ['lee2021'], covered: true },
    { id: 2, text: 'The method is universally robust', line: 30, keys: [], covered: false },
  ],
  keys: ['lee2021', 'smith2020'],
  omitted: 7,
}

const matrixPage = renderPanel({ title: '矩阵页', blocks: [], coverage })
ok('matrix renders a table', matrixPage.includes('<table class="matrix"'), 'no matrix table')
ok('matrix marks covered cells', matrixPage.includes('class="yes"') && matrixPage.includes('class="no"'))
ok('an unsupported claim row is highlighted as a gap', matrixPage.includes('class="gap"'))
ok('matrix header counts gaps', matrixPage.includes('缺口 1'))
ok('omitted rows are disclosed', matrixPage.includes('另有 7 条主张未列出'))
ok('matrix region is keyboard reachable and labelled', /class="matrixwrap" tabindex="0" role="region" aria-label=/.test(matrixPage))
ok('empty coverage falls back to guidance, not a blank page', renderPanel({ title: 'x', blocks: [], coverage: { claims: [], keys: [] } }).includes('还没找到带强断词的引用句'))
ok('claim text is escaped', renderPanel({
  title: 'x', blocks: [],
  coverage: { claims: [{ id: 1, text: '<script>alert(1)</script>', keys: [] }], keys: [] },
}).includes('&lt;script&gt;'))

const patched = panelFromPatches('We leverage X to validate, reaching 91.4% (see [3]).', {
  patches: [
    { id: 'p1', kind: 'diction', original: 'We leverage', replacement: 'We use', why: '词表' },
    { id: 'p2', kind: 'number', original: 'reaching 91.4%', replacement: 'reaching 92.4%', why: '数字' },
  ],
  skipped: [{ id: 's1', reason: 'original-mismatch' }],
}, { dryRun: { adopted: 2, skipped: 1, groups: [{ label: 'diction', count: 1 }], note: '预览，未写入' }, coverage, voice: { samples: 30, confidence: 'high', habits: [{ text: '作者句长中位 18 词', basis: '26 句样本' }] } })

const patchPage = renderPanel(patched)
ok('patch panel groups rows by kind', patchPage.includes('data-group="diction"') && patchPage.includes('data-group="number"'))
ok('batch controls exist per group', patchPage.includes('整组否决') && patchPage.includes('整组保留'))
ok('a changed number is flagged as a fact', patchPage.includes('factwarn'))
ok('fact tokens are highlighted in the diff', /<mark class="fact">91\.4%<\/mark>/.test(patchPage), patchPage.match(/.{0,60}91\.4.{0,40}/)?.[0])
ok('skipped rows join their own group', patchPage.includes('data-group="skipped"'))
ok('dry-run bar shows adopted and skipped counts', /将采纳 <b>2<\/b>/.test(patchPage) && /跳过 <b>1<\/b>/.test(patchPage))
ok('dry-run bar is labelled as not written', patchPage.includes('未写入'))
ok('voice card lists habits with their basis', patchPage.includes('作者句长中位 18 词') && patchPage.includes('26 句样本'))
ok('gpt patch rows keep individual veto checkboxes', (patchPage.match(/class="veto"/g) ?? []).length === 3)
ok('panel data is JSON round-trippable', JSON.parse(JSON.stringify(patched)) && true)

const emptyVoice = renderPanel({ title: 'v', blocks: [], voice: { samples: 0, missing: true } })
ok('missing voice profile explains how to build one', emptyVoice.includes('尚未建立画像') && emptyVoice.includes('polish_voice'))

// Grouped rows widen the window; the flat changelog keeps its old 12-row cap.
const many = Array.from({ length: 90 }, (_, i) => ({ id: `p${i}`, kind: i % 2 ? 'diction' : 'structure', original: `a${i}`, replacement: `b${i}`, why: '' }))
const wide = renderPanel({ title: 'w', blocks: [{ id: 1, original: 'x', candidates: [], changes: many }] })
ok('grouped changelog shows beyond the flat cap', (wide.match(/data-gkey=/g) ?? []).length > 20, String((wide.match(/data-gkey=/g) ?? []).length))
const flat = renderPanel({
  title: 'f',
  blocks: [{ id: 1, original: 'x', candidates: [], changes: Array.from({ length: 90 }, (_, i) => ({ seq: i + 1, id: `t${i}`, label: 'l', from: 'a', to: 'b', why: '' })) }],
})
ok('flat changelog is still capped at 12 rows', (flat.match(/class="change"/g) ?? []).length === 12, String((flat.match(/class="change"/g) ?? []).length))

// Balanced tags: a broken panel page is worse than no panel.
for (const [label, page] of [['matrix page', matrixPage], ['patch page', patchPage], ['flat page', flat]]) {
  const opens = (page.match(/<details\b/g) ?? []).length
  const closes = (page.match(/<\/details>/g) ?? []).length
  ok(`${label} closes every details tag`, opens === closes, `${opens} vs ${closes}`)
  ok(`${label} has no unresolved template marker`, !page.includes('${'), 'leftover interpolation')
}

console.log(`${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
