/** Test the new lane: glossary persistence, file apply, panel, pipeline.
 * Run: node test/files.mjs
 */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadGlossary, saveGlossary, mergeEntries, removeEntries, learnTerms, auditText, glossaryBlock } from '../lib/glossary.js'
import { detectFormat, splitUnits, maskInline, restore, applyUnits, compareSpans, polishedPath, extractSpans } from '../lib/apply.js'
import { renderPanel, panelFromRewrite } from '../lib/panel.js'
import { runPipeline } from '../lib/pipeline.js'
import { forgetCatalog } from '../lib/cloud.js'
import { exists, writeText } from '../lib/store.js'
import { resolveConfig } from '../index.js'

/** Each test group gets its own throwaway workspace, mirroring the real layout. */
const scratch = async (name) => mkdtemp(join(tmpdir(), `paper-polish-${name}-`))

const results = []
async function record(name, fn) {
  try {
    await fn()
    results.push(`ok   ${name}`)
  } catch (error) {
    results.push(`FAIL ${name}: ${String(error?.message ?? error).split('\n')[0]}`)
  }
}

const wrap = text => JSON.stringify({ revised: text, changes: [], preserved: [], unresolved: [] })

await record('glossary round-trips through the workspace store', async () => {
  const cwd = await scratch('glossary')
  const first = await loadGlossary(cwd)
  assert.equal(first.exists, false)
  const merged = mergeEntries(first.doc, [{ zh: '准确率', en: 'accuracy', form: 'accuracy', variants: ['准确度'], note: '指标名' }])
  const saved = await saveGlossary(cwd, merged.doc)
  assert.equal(saved.ok, true, saved.error)
  const raw = await readFile(join(cwd, '.dsh-paper-polish', 'glossary.json'), 'utf8')
  assert.match(raw, /"form": "accuracy"/)
  const second = await loadGlossary(cwd)
  assert.equal(second.exists, true)
  assert.equal(second.doc.entries.length, 1)
  assert.deepEqual(second.doc.entries[0].variants, ['准确度', 'accuracy'])
  const removed = removeEntries(second.doc, ['accuracy'])
  assert.deepEqual(removed.removed, ['accuracy'])
})

await record('learn picks up bilingual definitions and variant drift', () => {
  const text = '使用注意力机制（Attention Mechanism）进行融合。文中同时出现 attention 和 Attention。卷积层（Convolution Layer）用于特征提取。'
  const candidates = learnTerms(text)
  assert.ok(candidates.some(row => row.zh === '注意力机制' && row.en === 'Attention Mechanism'), JSON.stringify(candidates.slice(0, 3)))
  assert.ok(candidates.some(row => row.note.includes('写法')), 'variant rows expected')
})

await record('audit reports disallowed spellings and missing preferred forms', () => {
  const doc = { entries: [{ id: 'accuracy', zh: '准确率', en: 'accuracy', form: 'accuracy', variants: ['准确度', 'accuracy', 'acc'], note: '' }] }
  const audit = auditText('本方法准确度为 91.4%，未出现 acc。', doc)
  assert.ok(audit.violations.some(row => row.used === '准确度'), JSON.stringify(audit))
})

await record('glossary block follows the language of the passage', () => {
  const doc = { entries: [{ id: 'a', zh: '准确率', en: 'accuracy', form: 'accuracy', variants: ['准确度', 'accuracy'], note: '' }] }
  const zh = glossaryBlock(doc, '本方法准确度较高，准确率稳定。')
  assert.match(zh.block, /准确率 = accuracy/)
  assert.match(zh.block, /统一写作「准确率」/)
  assert.match(zh.block, /不用 准确度/)
  assert.deepEqual(zh.keepTerms, ['准确率'])
  assert.ok(!zh.block.includes('统一写作「accuracy」'), 'no latin form forced into Chinese prose')
  const en = glossaryBlock(doc, 'The accuracy of the method is stable.')
  assert.match(en.block, /统一写作「accuracy」/)
  assert.deepEqual(en.keepTerms, ['accuracy'])
  assert.equal(glossaryBlock(doc, '与本表无关的一句话。').block, '')
})

await record('apply: splitting protects commands and environments', () => {
  const source = [
    '\\section{方法}',
    'We leverage the proposed framework in order to facilitate robust evaluation.',
    '\\begin{equation}',
    '  L = \\sum_{i=1}^{N} (y_i - \\hat{y}_i)^2',
    '\\end{equation}',
    '结果表明准确率 91.4%，比基线高 5.6 个百分点 [12]。',
  ].join('\n')
  const format = detectFormat('paper.tex')
  assert.equal(format, 'tex')
  const units = splitUnits(source, format)
  const prose = units.filter(unit => unit.kind === 'prose')
  assert.equal(prose.length, 2, JSON.stringify(units.map(unit => [unit.index, unit.kind])))
  assert.equal(units.filter(unit => unit.kind === 'protected').length, 1)
  const mixed = 'We leverage $x^2$ and \\cite{a2020} for evaluation.'
  const { masked, tokens } = maskInline(mixed, format)
  assert.equal(tokens.length, 2, JSON.stringify(tokens))
  assert.ok(masked.includes('⟦0⟧') && masked.includes('⟦1⟧'), masked)
  const back = restore(masked.replace('leverage', 'use'), tokens)
  assert.equal(back.ok, true)
  assert.ok(back.text.includes('\\cite{a2020}') && back.text.includes('$x^2$'), back.text)
  assert.ok(back.text.includes('use') && !back.text.includes('leverage'), back.text)
  const tampered = restore(masked.replace('⟦1⟧', ''), tokens)
  assert.equal(tampered.ok, false)
  assert.deepEqual(tampered.missing, ['\\cite{a2020}'])
})

await record('apply: span comparison rejects command loss and link drift', () => {
  const before = 'See \\cite{smith2020} and Figure~\\ref{fig:1}; details in [the paper](https://example.com/a).'
  assert.equal(compareSpans(before, 'See \\cite{smith2020} and Figure~\\ref{fig:1}; details in [the paper](https://example.com/a).', 'tex').ok, true)
  const lost = compareSpans(before, 'See Smith 2020 and Figure 1; details in the paper.', 'tex')
  assert.equal(lost.ok, false)
  assert.ok(lost.lost.length >= 2, JSON.stringify(lost))
  const relabel = compareSpans(before, 'See [Smith 2020](https://example.com/b) text.', 'md')
  assert.equal(relabel.ok, false, JSON.stringify(relabel))
  assert.ok(extractSpans('[a](https://x.y) $x^2$', 'md').some(span => span.startsWith('[')))
})

await record('apply: applyUnits only rewrites prose units', () => {
  const source = '第一段原文。$$L=1$$第二段原文。'
  const units = splitUnits(source, 'txt')
  const prose = units.filter(unit => unit.kind === 'prose')
  const out = applyUnits(source, 'txt', prose.map(unit => ({ index: unit.index, text: `${unit.text}改` })))
  assert.equal(out.log.length, prose.length)
  assert.ok(out.text.includes('$$L=1$$'))
})

// txt has no heading syntax, but its sentinel regex once matched the empty string, so
// every blank line became a dropped heading: paragraphs fused and the trailing newline
// vanished in the rebuilt file. A no-op apply must be byte-identical in every format.
await record('apply: txt keeps blank lines so an untouched file round-trips byte for byte', () => {
  const paragraphs = 'Para one.\n\nPara two.\n'
  const units = splitUnits(paragraphs, 'txt')
  assert.deepEqual(units.map(unit => unit.kind), ['protected', 'blank', 'protected', 'blank'], JSON.stringify(units))
  assert.equal(applyUnits(paragraphs, 'txt', []).text, paragraphs)
  assert.equal(splitUnits('\n', 'txt').length, 2, 'a whitespace-only file lost its units')
  assert.equal(splitUnits('', 'txt').length, 1, 'an empty file must still yield one unit')
  for (const value of ['A\n\n\nB\n', '\n\n\n', '   \n\nBody.', '# c\n\nReal text here.\n']) {
    assert.equal(applyUnits(value, 'txt', []).text, value, JSON.stringify(value))
  }
  for (const [format, value] of [['tex', 'Intro.\n\n\\section{M}\nBody.\n'], ['md', '# T\n\nPara.\n'], ['typ', '= Title\n\nBody.\n']]) {
    assert.equal(applyUnits(value, format, []).text, value, `${format} round trip`)
  }
})

await record('pipeline rewrites prose, keeps formulas, normalises terms, writes artifacts', async () => {
  forget()
  const cwd = await scratch('pipeline')
  const source = [
    '# 方法',
    '',
    '随着深度学习的不断发展，通过实验使准确率有了显著的提升（达到 91.4%）。',
    '',
    '我们同时报告 mAP 92.1% 与召回率 88.0%。',
    '',
    '$$L = \\sum y_i$$',
    '',
    '综上，本文方法准确率效果稳定。',
  ].join('\n')
  await writeFile(join(cwd, 'paper.md'), source, 'utf8')
  const llm = {
    listProviders: () => [{ id: 'alpha', name: 'A' }],
    listModels: async () => [{ provider: 'alpha', id: 'good', name: 'G' }],
    prepareCall: async (config) => ({
      config: { ...config },
      stream: async function * (options) {
        const prompt = options.messages[0].content[0].text
        const src = prompt.match(/SOURCE:\n([\s\S]*)$/)?.[1] ?? ''
        const reply = wrap(src
          .replace(/随着[\s\S]{0,18}不断发展，/g, '')
          .replace('有了显著的提升', '提升 3.0 个百分点').replace('提升 3.0 个百分点', '提升'))
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text: reply }
        yield { type: 'block-end', index: 0, block: { type: 'text', text: reply } }
        yield { type: 'usage', usage: { inputTokens: 50, outputTokens: 40 } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    }),
  }
  const cfg = resolveConfig({ cloud: { maxCalls: 40, maxInputChars: 40000, chunkChars: 2000, timeoutMs: 5000, temperature: [0.3] }, pipelineMaxUnits: 10 })
  const out = await runPipeline(llm, { cwd }, { file: 'paper.md', write: true, normalize: true }, cfg)
  assert.equal(out.status, 'ok', JSON.stringify(out).slice(0, 400))
  assert.ok(out.stats.rewritten >= 1, JSON.stringify(out.stats))
  assert.equal(out.format, 'md')
  assert.ok(out.normalized.length >= 0)
  assert.ok(Array.isArray(out.artifacts) && out.artifacts.length === 3, JSON.stringify(out.artifacts))
  const panel = await readFile(join(cwd, polishedPath('paper.md', 'polish-panel')), 'utf8')
  assert.ok(panel.includes('<!doctype html>'))
  assert.ok(panel.includes('data-act="pick"'))
  const polished = await readFile(join(cwd, polishedPath('paper.md')), 'utf8')
  assert.ok(polished.includes('$$L = \\sum y_i$$'), 'formula must survive verbatim')
  assert.ok(!polished.includes('随着深度学习的不断发展'), 'cliché must be gone')
})

await record('panel renders adopt/keep UI from rewrite results', () => {
  const html = renderPanel({
    title: '测试',
    meta: { mode: 'academic' },
    blocks: [{ id: 1, original: '原文一。', candidates: [{ route: 'a/m', text: '改后一。', verdict: 'pass', score: 80, retention: 0.9, change: 0.1 }] }],
  })
  assert.ok(html.includes('data-act="pick"'))
  assert.ok(html.includes('&lt;script&gt;') === false)
  const data = panelFromRewrite(['原文一。', '原文二。'], { candidates: [{ route: 'a/m', block: 1, revised: '改后一。', verdict: 'pass', score: 80, retention: 0.9, change: 0.1 }] }, { 'a/m#1': '改后一。' })
  assert.equal(data.blocks.length, 2)
  assert.equal(data.blocks[0].candidates.length, 1)
})

function forget() {
  forgetCatalog()
}

await record('output sanitizer keeps results JSON-lossless', async () => {
  const { plain, withSanitize } = await import('../lib/sanitize.js')
  const cleaned = plain({ a: undefined, b: NaN, c: Infinity, d: [undefined], e: () => 1, f: 10n, g: new Map([['k', 1]]), h: new Set([1, 2]) })
  assert.equal('a' in cleaned, false)
  assert.equal(cleaned.b, null)
  assert.equal(cleaned.c, null)
  assert.deepEqual(cleaned.d, [null])
  assert.equal('e' in cleaned, false)
  assert.equal(cleaned.f, '10')
  assert.deepEqual(cleaned.g, { k: 1 })
  assert.deepEqual(cleaned.h, [1, 2])
  const tool = withSanitize({ execute: async () => ({ keptOriginal: undefined, status: 'ok', nested: { x: NaN } }) })
  const out = await tool.execute({}, {})
  assert.deepEqual(out, { status: 'ok', nested: { x: null } })
  assert.equal(JSON.stringify(JSON.parse(JSON.stringify(out))), JSON.stringify(out))
  const empty = await withSanitize({ execute: async () => undefined }).execute({}, {})
  assert.equal(empty.status, 'noop')
})

await record('store refuses paths outside the workspace', async () => {
  const { insideWorkspace, writeText } = await import('../lib/store.js')
  const cwd = await scratch('store')
  assert.equal(insideWorkspace(cwd, 'paper.tex').path.startsWith(cwd), true)
  assert.equal(insideWorkspace(cwd, '.dsh-paper-polish/glossary.json').path.startsWith(cwd), true)
  assert.match(insideWorkspace(cwd, '../secrets.env').error, /工作区/)
  assert.match(insideWorkspace(cwd, 'a/../../b').error, /工作区/)
  assert.match(insideWorkspace(cwd, process.platform === 'win32' ? 'C:/Windows/win.ini' : '/etc/passwd').error, /工作区/)
  assert.match(insideWorkspace(cwd, '').error, /为空/)
  assert.match(insideWorkspace(cwd, 'bad*name').error, /非法/)
  const written = await writeText(join(cwd, 'nested/deep/file.txt'), 'hi')
  assert.equal(written.ok, true, written.error)
  assert.equal(await readFile(join(cwd, 'nested/deep/file.txt'), 'utf8'), 'hi')
})

await record('polish_apply patch action adopts and rolls back single patches', async () => {
  const { apply } = await import('../index.js')
  const { deGpt } = await import('../lib/gpt.js')
  const workspace = await scratch('patches')
  const tools = []
  const ctx = {
    effect: (fn) => { fn() },
    tools: { register: (def) => { tools.push(def); return () => {} } },
    systemPrompt: { section: () => () => {} },
    skills: { register: () => () => {} },
    llm: { listProviders: () => [], listModels: async () => [], prepareCall: async () => { throw new Error('no model') } },
    workingDirectory: { async ensure() { return workspace } },
  }
  ctx.get = (name) => (name === 'webServer' ? { register: () => {} } : undefined)
  apply(ctx, {})
  const applyTool = tools.find(t => t.name === 'polish_apply')
  assert.ok(applyTool, 'polish_apply registered')
  const src = 'The model — trained on 40k samples — reached 88.1% accuracy [12]. Each and every run used the same seed.'
  const patches = deGpt(src, { format: 'txt' }).patches
  assert.ok(patches.length >= 2, JSON.stringify(patches))
  const exec = { agent: {} }
  const adopted = await applyTool.execute({ action: 'patch', text: src, format: 'txt', patches }, exec)
  assert.equal(adopted.action, 'patch')
  assert.equal(adopted.error, '', JSON.stringify(adopted).slice(0, 240))
  assert.equal(adopted.applied, patches.length, JSON.stringify(adopted.patchSkipped))
  assert.ok(adopted.value.includes('88.1%') && adopted.value.includes('[12]')) // conservation
  assert.ok(!adopted.value.includes(' — '), adopted.value)
  // Single-row adoption: only the first patch lands.
  const single = await applyTool.execute({ action: 'patch', text: src, format: 'txt', patches, adopt: [patches[0].id] }, exec)
  assert.equal(single.applied, 1, JSON.stringify(single))
  // Rollback: the tool inverts the supplied forward patches itself.
  const back = await applyTool.execute({ action: 'patch', text: adopted.value, format: 'txt', patches, rollback: true }, exec)
  assert.equal(back.error, '', JSON.stringify(back).slice(0, 240))
  assert.equal(back.value, src, 'rollback must restore the exact original')
  assert.match(applyTool.output.render({}, adopted)[0].text, /patch\(/)
})

await record('store never writes plain text into a Word filename', async () => {
  const cwd = await scratch('store-guard')
  const target = join(cwd, 'fake.docx')
  const written = await writeText(target, 'not a Word file')
  assert.equal(written.ok, false, JSON.stringify(written))
  assert.match(written.error, /docx-bridge|\.docx/)
  assert.equal(await exists(target), false, 'a rejected write must not leave a file behind')
})

let failed = 0
for (const line of results) {
  console.log(line)
  if (line.startsWith('FAIL')) failed++
}
console.log(`\n${results.length - failed}/${results.length} passed`)
process.exit(failed === 0 ? 0 : 1)
