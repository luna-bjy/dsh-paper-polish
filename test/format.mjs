/**
 * Explicit `format` must beat the file extension. Run with `node test/format.mjs`.
 *
 * This is a regression suite for the file-scoped tools: a caller who says
 * "this .txt file is actually LaTeX" must not be silently downgraded to txt,
 * while callers who omit the override still get extension-based detection.
 */
import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, resolveConfig } from '../index.js'
import { runPipeline } from '../lib/pipeline.js'

let passed = 0
let failed = 0
function ok(name, cond, detail = '') {
  if (cond) { passed += 1; return }
  failed += 1
  console.log(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`)
}

const cwd = await mkdtemp(join(tmpdir(), 'paper-polish-format-'))
await writeFile(join(cwd, 'math.txt'), '$$x^2$$\n', 'utf8')
await writeFile(join(cwd, 'plain.txt'), 'The method is stable.', 'utf8')
await writeFile(join(cwd, 'revised.txt'), 'The method improved.', 'utf8')

const tools = []
apply({
  effect: (fn) => fn(),
  tools: { register: (definition) => { tools.push(definition); return () => {} } },
  systemPrompt: { section: () => () => {} },
  skills: { register: () => () => {} },
  llm: { listProviders: () => [], listModels: async () => [], prepareCall: async () => { throw new Error('stub') } },
  workingDirectory: { async ensure() { return cwd } },
  get: () => undefined,
}, {})
const find = name => tools.find(tool => tool.name === name)
const exec = { agent: {} }

const plan = await find('polish_apply').execute({ action: 'plan', file: 'math.txt', format: 'tex' }, exec)
ok('apply honours explicit format over the .txt extension', (plan.error === undefined || plan.error === '') && plan.format === 'tex', JSON.stringify({ format: plan.format, error: plan.error }))
const inferred = await find('polish_apply').execute({ action: 'plan', file: 'math.txt' }, exec)
ok('apply still infers txt when no override is given', (inferred.error === undefined || inferred.error === '') && inferred.format === 'txt', JSON.stringify({ format: inferred.format, error: inferred.error }))

const diff = await find('polish_diff').execute({ file: 'math.txt', after: 'changed', format: 'tex', view: 'summary' }, exec)
ok('diff honours explicit format over the .txt extension', diff.format === 'tex' && diff.error === undefined, JSON.stringify({ format: diff.format, error: diff.error }))

// A formula-only file is protected in tex but would be editable prose in txt.
// The no-op response proves translate actually used the override before any LLM call.
const translated = await find('polish_translate').execute({ file: 'math.txt', format: 'tex', target: 'en' }, exec)
ok('translate uses explicit tex to protect formula-only files', translated.status === 'noop' && translated.format === 'tex', JSON.stringify({ status: translated.status, format: translated.format, error: translated.error }))

const piped = await runPipeline({}, { cwd }, { file: 'math.txt', format: 'tex' }, resolveConfig({ cloud: { maxCalls: 1 } }))
ok('pipeline honours explicit format before splitting units', piped.status === 'noop', JSON.stringify({ status: piped.status, error: piped.error }))

const inlinePolished = await find('polish_diff').execute({ before: 'The method is stable.', polished: 'revised.txt', view: 'summary' }, exec)
ok('diff accepts inline before plus an explicit polished file', inlinePolished.status === 'ok' && inlinePolished.changed === true && inlinePolished.format === 'txt', JSON.stringify({ status: inlinePolished.status, changed: inlinePolished.changed, format: inlinePolished.format, error: inlinePolished.error }))

const filePolished = await find('polish_diff').execute({ file: 'plain.txt', polished: 'revised.txt', view: 'summary' }, exec)
ok('diff accepts a file plus an explicitly named polished file', filePolished.status === 'ok' && filePolished.changed === true && filePolished.source === 'plain.txt', JSON.stringify({ status: filePolished.status, changed: filePolished.changed, source: filePolished.source, error: filePolished.error }))

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)
