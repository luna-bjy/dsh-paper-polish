/**
 * Word (.docx) read-only extraction tests. Run with `node test/docx.mjs`.
 *
 * Builds real ZIP archives in memory (deflate + stored), feeds them through
 * lib/docx.js, and mounts the plugin once against a temp workspace to prove a
 * .docx manuscript can be linted/reported while rewrite tools refuse to touch it.
 */
import assert from 'node:assert/strict'
import { deflateRawSync } from 'node:zlib'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { extractDocxText, documentXmlToText, findZipEntry, isDocxName } from '../lib/docx.js'
import { enqueue } from '../lib/queue.js'
import { restoreSnapshot, snapshotFile } from '../lib/versions.js'
import { runPipeline } from '../lib/pipeline.js'
import { apply } from '../index.js'

let passed = 0
let failed = 0
function ok(name, cond, detail = '') {
  if (cond) { passed += 1; return }
  failed += 1
  console.log(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`)
}

/* ------------------------------------------------------------- zip builder */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()
function crc32(buf) {
  let c = 0xFFFFFFFF
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xFF] ^ (c >>> 8)
  return (c ^ 0xFFFFFFFF) >>> 0
}
function buildZip(entries, { method = 8 } = {}) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const { name, data } of entries) {
    const raw = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8')
    const nameBuf = Buffer.from(name, 'utf8')
    const body = method === 8 ? deflateRawSync(raw) : raw
    const crc = crc32(raw)
    const lh = Buffer.alloc(30)
    lh.writeUInt32LE(0x04034b50, 0)
    lh.writeUInt16LE(20, 4)
    lh.writeUInt16LE(method, 8)
    lh.writeUInt32LE(crc, 14)
    lh.writeUInt32LE(body.length, 18)
    lh.writeUInt32LE(raw.length, 22)
    lh.writeUInt16LE(nameBuf.length, 26)
    locals.push(lh, nameBuf, body)
    const ch = Buffer.alloc(46)
    ch.writeUInt32LE(0x02014b50, 0)
    ch.writeUInt16LE(20, 4)
    ch.writeUInt16LE(20, 6)
    ch.writeUInt16LE(method, 10)
    ch.writeUInt32LE(crc, 16)
    ch.writeUInt32LE(body.length, 20)
    ch.writeUInt32LE(raw.length, 24)
    ch.writeUInt16LE(nameBuf.length, 28)
    ch.writeUInt32LE(offset, 42)
    centrals.push(ch, nameBuf)
    offset += 30 + nameBuf.length + body.length
  }
  const cd = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cd.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cd, eocd])
}

const DOC_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:body>
<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Introduction</w:t></w:r></w:p>
<w:p><w:r><w:t xml:space="preserve">We train a model on </w:t></w:r><w:r><w:t>five seeds</w:t></w:r><w:r><w:tab/><w:t>and evaluate it.</w:t></w:r></w:p>
<w:p><w:r><w:t>Accuracy reaches 91.4% &amp; latency stays low.</w:t></w:r></w:p>
<w:p><w:pPr><w:outlineLvl w:val="1"/></w:pPr><w:r><w:t>Methods</w:t></w:r></w:p>
<w:p><w:r><w:t>Keep </w:t></w:r><w:ins w:id="1"><w:r><w:t>inserted</w:t></w:r></w:ins><w:del w:id="2"><w:r><w:delText>deleted</w:delText></w:r></w:del></w:p>
<w:p><w:r><w:instrText> TOC \\o "1-3" </w:instrText><w:t>Body text after field.</w:t></w:r></w:p>
<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/></w:numPr></w:pPr><w:r><w:t>First item</w:t></w:r></w:p>
<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Model</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Score</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
<w:sectPr/>
</w:body></w:document>`

const docx = buildZip([
  { name: 'word/document.xml', data: DOC_XML },
  { name: '[Content_Types].xml', data: '<Types/>' },
])
const extracted = extractDocxText(docx)
ok('a valid docx extracts', extracted.ok === true && extracted.error === '', JSON.stringify(extracted))
ok('headings map from style and outline level', extracted.text.includes('# Introduction') && extracted.text.includes('## Methods'), extracted.text)
ok('runs are joined and tabs survive', extracted.text.includes('We train a model on five seeds\tand evaluate it.'), JSON.stringify(extracted.text))
ok('xml entities are decoded', extracted.text.includes('Accuracy reaches 91.4% & latency stays low.'), extracted.text)
ok('tracked insertions stay and deletions are skipped', extracted.text.includes('Keep inserted') && !extracted.text.includes('deleted'), extracted.text)
ok('field codes are skipped but their result text stays', extracted.text.includes('Body text after field.') && !extracted.text.includes('TOC'), extracted.text)
ok('numbered paragraphs become list items', extracted.text.includes('- First item'), extracted.text)
ok('table cell text is included', extracted.text.includes('Model') && extracted.text.includes('Score'), extracted.text)
ok('counts are reported', extracted.paragraphs === 9 && extracted.headings === 2 && extracted.tables === 1, JSON.stringify({ p: extracted.paragraphs, h: extracted.headings, t: extracted.tables }))

const stored = buildZip([{ name: 'word/document.xml', data: DOC_XML }], { method: 0 })
ok('stored (uncompressed) entries work too', extractDocxText(stored).ok === true && extractDocxText(stored).text.includes('# Introduction'))
ok('findZipEntry locates the document part', findZipEntry(docx, 'word/document.xml')?.method === 8)
ok('a non-zip buffer fails with a clear error', extractDocxText(Buffer.from('not a docx')).ok === false && extractDocxText(Buffer.from('not a docx')).error.includes('ZIP'))
const noDoc = buildZip([{ name: 'word/styles.xml', data: '<x/>' }])
ok('a zip without document.xml fails cleanly', extractDocxText(noDoc).ok === false && extractDocxText(noDoc).error.includes('document.xml'))
ok('isDocxName matches docx/docm only', isDocxName('paper.docx') && isDocxName('A.DOCM') && !isDocxName('paper.doc') && !isDocxName('paper.tex'))

const cn = documentXmlToText('<w:body><w:p><w:r><w:t>中文摘要 &#x4E2D;文。</w:t></w:r></w:p><w:p/><w:p/><w:p><w:r><w:t>第二段</w:t></w:r></w:p></w:body>')
ok('Chinese text and numeric entities decode; blank paragraphs collapse', cn === '中文摘要 中文。\n\n第二段', JSON.stringify(cn))

/* ----------------------------------------------- mounted plugin integration */
const workspace = await mkdtemp(join(tmpdir(), 'paper-polish-docx-'))
const docxPaper = buildZip([{
  name: 'word/document.xml',
  data: `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Results</w:t></w:r></w:p>
<w:p><w:r><w:t>We discuss about the design and accuracy reaches 50 % on the split.</w:t></w:r></w:p>
<w:p><w:r><w:t>The the model is stable.</w:t></w:r></w:p>
<w:p><w:r><w:t>The method is significantly better than the baseline.</w:t></w:r></w:p>
</w:body></w:document>`,
}])
await writeFile(join(workspace, 'paper.docx'), docxPaper)

const tools = []
const routes = []
const ctx = {
  effect: (fn) => fn(),
  tools: { register: (definition) => { tools.push(definition); return () => {} } },
  systemPrompt: { section: () => () => {} },
  skills: { register: () => () => {} },
  llm: { listProviders: () => [], listModels: async () => [], prepareCall: async () => { throw new Error('stub') } },
  workingDirectory: { async ensure() { return workspace } },
  get: (name) => (name === 'webServer' ? { register: (route) => { routes.push(route); return () => {} } } : undefined),
}
apply(ctx, { maxSentenceWords: 30 })
const find = name => tools.find(tool => tool.name === name)
const exec = { agent: {} }

const lint = await find('polish_lint').execute({ file: 'paper.docx' }, exec)
ok('polish_lint reads a .docx manuscript', lint.error === '' && lint.source === 'paper.docx' && lint.format === 'md', JSON.stringify({ error: lint.error, source: lint.source, format: lint.format }))
ok('lint findings surface from the docx body', (lint.findings ?? []).some(f => f.id === 'hedge_no_data'), JSON.stringify(lint.findings?.map(f => f.id)))
const grammar = await find('polish_grammar').execute({ file: 'paper.docx' }, exec)
ok('polish_grammar reads a .docx manuscript', grammar.error === '' && (grammar.findings ?? []).some(f => f.id === 'discuss_about' || f.id === 'doubled_word'), JSON.stringify(grammar.findings?.map(f => f.id)))
const report = await find('polish_report').execute({ file: 'paper.docx' }, exec)
ok('polish_report runs its probes on a .docx manuscript', report.error === '' && (report.stats?.findings ?? 0) > 0, JSON.stringify({ error: report.error, findings: report.stats?.findings }))
const scan = await find('polish_scan').execute({ file: 'paper.docx' }, exec)
ok('polish_scan accepts a .docx manuscript', scan.source === 'paper.docx' && scan.format === 'md' && typeof scan.score === 'number', JSON.stringify({ source: scan.source, format: scan.format, score: scan.score }))

const panelRes = { statusCode: 0, headers: {}, body: '', setHeader(key, value) { this.headers[key] = value }, end(body) { this.body = body } }
await routes[0].handler({ method: 'POST', url: '/paper-polish/api/report' }, panelRes)
const panelPayload = JSON.parse(panelRes.body)
ok('dashboard measures the last Word file through the read-only extractor', panelRes.statusCode === 200 && panelPayload.data?.source === 'paper.docx' && panelPayload.data?.format === 'md', JSON.stringify({ status: panelRes.statusCode, source: panelPayload.data?.source, format: panelPayload.data?.format, error: panelPayload.error }))

const applyOut = await find('polish_apply').execute({ action: 'plan', file: 'paper.docx' }, exec)
ok('polish_apply refuses to rewrite .docx and explains why', typeof applyOut.error === 'string' && applyOut.error.includes('只读'), JSON.stringify(applyOut.error))
const pipelineOut = await find('polish_pipeline').execute({ file: 'paper.docx' }, exec)
ok('polish_pipeline refuses .docx with a hint', pipelineOut.status === 'error' && String(pipelineOut.hint).includes('polish_report'), JSON.stringify({ status: pipelineOut.status, hint: pipelineOut.hint }))

/* ------------------------------------- read-only Word diff and guard checks */
const wordXml = (text) => `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`
const originalText = 'The model reaches 91.4% on the split. YOLOv8 detects defects.'
const revisedText = 'The proposed model reaches 95.0% on the split. YOLOv8 detects defects.'
await writeFile(join(workspace, 'diff.docx'), buildZip([{ name: 'word/document.xml', data: wordXml(originalText) }]))
await writeFile(join(workspace, 'diff.polished.docx'), buildZip([{ name: 'word/document.xml', data: wordXml(revisedText) }]))
await writeFile(join(workspace, 'lonely.docx'), buildZip([{ name: 'word/document.xml', data: wordXml(originalText) }]))

const docxDiff = await find('polish_diff').execute({ file: 'diff.docx', view: 'all' }, exec)
ok('polish_diff compares a .docx with its .polished.docx sibling', docxDiff.status === 'ok' && docxDiff.changed === true && docxDiff.format === 'md', JSON.stringify({ status: docxDiff.status, changed: docxDiff.changed, format: docxDiff.format, error: docxDiff.error }))
ok('polish_diff renders both sides of the Word change', String(docxDiff.unified).includes('91.4%') && String(docxDiff.unified).includes('95.0%') && String(docxDiff.inlineHtml).includes('95.0%'), String(docxDiff.unified).slice(0, 200))

const docxGuard = await find('polish_check').execute({ beforeFile: 'diff.docx', afterFile: 'diff.polished.docx' }, exec)
ok('polish_check reads Word files and catches number drift', docxGuard.verdict === 'fail' && (docxGuard.violations ?? []).some(v => v.kind === 'number_lost'), JSON.stringify({ verdict: docxGuard.verdict, violations: docxGuard.violations?.map(v => v.kind), note: docxGuard.note }))

const lonelyDiff = await find('polish_diff').execute({ file: 'lonely.docx', view: 'summary' }, exec)
ok('polish_diff explains a missing .polished.docx sibling', lonelyDiff.status === 'error' && String(lonelyDiff.error).includes('lonely.polished.docx'), JSON.stringify({ status: lonelyDiff.status, error: lonelyDiff.error }))

const inlineDocxDiff = await find('polish_diff').execute({ before: originalText, polished: 'diff.polished.docx', view: 'summary' }, exec)
ok('polish_diff accepts inline before plus an explicit .docx polished path', inlineDocxDiff.status === 'ok' && inlineDocxDiff.changed === true && inlineDocxDiff.format === 'md', JSON.stringify({ status: inlineDocxDiff.status, changed: inlineDocxDiff.changed, format: inlineDocxDiff.format, error: inlineDocxDiff.error }))

const explicitDocxDiff = await find('polish_diff').execute({ file: 'diff.docx', polished: 'diff.polished.docx', view: 'summary' }, exec)
ok('polish_diff accepts a .docx file plus an explicit polished path', explicitDocxDiff.status === 'ok' && explicitDocxDiff.changed === true && explicitDocxDiff.source === 'diff.docx', JSON.stringify({ status: explicitDocxDiff.status, changed: explicitDocxDiff.changed, source: explicitDocxDiff.source, error: explicitDocxDiff.error }))

const htmlIntoDocx = await find('polish_diff').execute({ before: originalText, after: 'Accuracy reaches 92.0% (revised).', htmlFile: 'diff-panel.docx', view: 'summary' }, exec)
ok('polish_diff refuses to write its HTML page into a .docx name', htmlIntoDocx.status === 'error' && String(htmlIntoDocx.error).includes('伪 Word') && htmlIntoDocx.htmlPath === undefined, JSON.stringify({ status: htmlIntoDocx.status, error: htmlIntoDocx.error, htmlPath: htmlIntoDocx.htmlPath }))

/* ------------------------------------------- no fake Word files from writers */
const humanizeWrite = await find('polish_humanize').execute({ action: 'deai', file: 'paper.docx', write: true }, exec)
ok('polish_humanize refuses to write a .humanized.docx text file', String(humanizeWrite.error).includes('只做只读') && humanizeWrite.path === '', JSON.stringify({ error: humanizeWrite.error, path: humanizeWrite.path }))

const gptWrite = await find('polish_gpt').execute({ action: 'repair', file: 'paper.docx', write: true }, exec)
ok('polish_gpt refuses to write a .degpt.docx text file', String(gptWrite.error).includes('只做只读') && gptWrite.path === '', JSON.stringify({ error: gptWrite.error, path: gptWrite.path }))

const translateWrite = await find('polish_translate').execute({ file: 'paper.docx', write: true }, exec)
ok('polish_translate refuses to write a .en.docx text file', translateWrite.status === 'error' && String(translateWrite.error).includes('只做只读') && String(translateWrite.hint).includes('docx-bridge'), JSON.stringify({ status: translateWrite.status, error: translateWrite.error, hint: translateWrite.hint }))

const readableAssess = await find('polish_humanize').execute({ action: 'assess', file: 'paper.docx' }, exec)
ok('read-only humanize still analyses a .docx manuscript', readableAssess.ok === true && readableAssess.source === 'paper.docx', JSON.stringify({ ok: readableAssess.ok, source: readableAssess.source, error: readableAssess.error }))

const queueEnqueue = await find('polish_queue').execute({ action: 'enqueue', files: ['paper.docx'] }, exec)
ok('polish_queue rejects .docx before the background pipeline', queueEnqueue.status === 'error' && String(queueEnqueue.hint).includes('docx-bridge'), JSON.stringify({ status: queueEnqueue.status, error: queueEnqueue.error, hint: queueEnqueue.hint }))

const libQueue = await enqueue({ llm: {}, cwd: workspace, cfg: {} }, { files: ['paper.docx'], autoStart: false })
ok('queue library rejects .docx so retry cannot bypass the guard', libQueue.ok === false && String(libQueue.hint).includes('docx-bridge'), JSON.stringify({ ok: libQueue.ok, error: libQueue.error, hint: libQueue.hint }))

const libPipeline = await runPipeline({}, { cwd: workspace }, { file: 'paper.docx', write: true }, {})
ok('pipeline library rejects .docx before reading binary text', libPipeline.status === 'error' && String(libPipeline.hint).includes('docx-bridge'), JSON.stringify(libPipeline))

const versionSave = await find('polish_versions').execute({ action: 'save', file: 'paper.docx' }, exec)
ok('polish_versions refuses to save a text snapshot for .docx', String(versionSave.error).includes('不保存文本快照'), JSON.stringify(versionSave))

const versionRestore = await find('polish_versions').execute({ action: 'restore', file: 'paper.docx', snapshotId: 'whatever' }, exec)
ok('polish_versions refuses to restore text into a .docx', String(versionRestore.error).includes('不保存文本快照'), JSON.stringify(versionRestore))

const libSnapshot = await snapshotFile(workspace, 'paper.docx', 'extracted text', { source: 'bypass-attempt' })
ok('snapshot library rejects .docx so no caller can bypass the versions guard', libSnapshot.ok === false && String(libSnapshot.error).includes('docx-bridge'), JSON.stringify(libSnapshot))
const libRestore = await restoreSnapshot(workspace, 'paper.docx', 'whatever', { overwrite: true })
ok('restore library rejects .docx before reading or writing any binary', libRestore.ok === false && String(libRestore.error).includes('docx-bridge'), JSON.stringify(libRestore))

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)
