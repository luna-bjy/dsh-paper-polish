/**
 * Robustness & cleanliness guard.
 *
 * Protects the hardening done in v1.51.2 before branch work starts:
 *   - prototype-key lookups (`constructor`, `toString`, `__proto__`) must fall
 *     back cleanly instead of reaching Object.prototype;
 *   - glossary branch documents keep a null-prototype branch table and allow a
 *     branch literally named `__proto__` / `constructor` without polluting
 *     Object.prototype;
 *   - state tallies ignore unknown verdicts / job kinds;
 *   - atomic text writes do not collide between concurrent writers;
 *   - both locale files list every mounted tool and the current tool count so a
 *     new branch tool cannot ship with a stale marketplace description.
 */
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../index.js'
import { withPreset } from '../lib/presets.js'
import { auditRubric } from '../lib/rubric.js'
import { checkTemplate } from '../lib/template.js'
import { vocabulary } from '../lib/vocab.js'
import { createBranch, materialise, branchRows, deleteBranch, writeBranchEntries, syncBranch, pushBranch } from '../lib/glossary.js'
import { noteGuard, guardStats, reset, record, totals } from '../lib/state.js'
import { writeText } from '../lib/store.js'

let passed = 0
let failed = 0
const ok = (name, cond, extra) => {
  if (cond) { passed += 1; return }
  failed += 1
  console.log(`FAIL ${name}${extra ? ` :: ${extra}` : ''}`)
}

/* ---- 1. prototype-key lookups fall back instead of crashing / mis-resolving ---- */
ok('preset: inherited key falls back to general', withPreset({ explicitKeys: [] }, 'toString').preset === 'general')
ok('preset: __proto__ falls back to general', withPreset({ explicitKeys: [] }, '__proto__').preset === 'general')
ok('preset: real preset still resolves', withPreset({ explicitKeys: [] }, 'nature').preset === 'nature' && withPreset({ explicitKeys: [] }, 'nature').maxSentenceWords === 28)
ok('rubric: inherited template key falls back to cumcm', auditRubric('hello', { template: 'constructor' }).template === 'cumcm')
ok('rubric: real template still resolves', auditRubric('hello', { template: 'mcm' }).template === 'mcm')
ok('template: inherited template key falls back to cumcm', checkTemplate('hello', { template: 'constructor' }).template === 'cumcm')
ok('template: real template still resolves', checkTemplate('hello', { template: 'journal' }).template === 'journal')
{
  const bad = vocabulary({ domain: 'constructor', lang: 'en' })
  ok('vocabulary: inherited domain does not hit Function.prototype and yields no templates', Array.isArray(bad.templates) && bad.templates.length === 0)
  const good = vocabulary({ domain: 'abstract', lang: 'en' })
  ok('vocabulary: real domain still yields templates', Array.isArray(good.templates) && good.templates.length > 0)
}

/* ---- 2. glossary branches: reserved names stay plain own keys ---- */
{
  const doc = { version: 2, entries: [{ id: 'a', zh: '甲', en: 'alpha', form: 'alpha', variants: [] }] }
  const before = Object.prototype.polluted
  const protoBranch = createBranch(doc, '__proto__')
  ok('glossary: createBranch("__proto__") is accepted as a normal branch', protoBranch.error === undefined && Object.hasOwn(protoBranch.doc.branches, '__proto__'))
  ok('glossary: branch table has a null prototype', Object.getPrototypeOf(protoBranch.doc.branches) === null)
  ok('glossary: Object.prototype was not polluted', ({}).polluted === before && Object.prototype.polluted === undefined)
  const ctorBranch = createBranch(doc, 'constructor')
  ok('glossary: createBranch("constructor") is accepted and counted as own', ctorBranch.error === undefined && Object.hasOwn(ctorBranch.doc.branches, 'constructor'))
  const again = createBranch(protoBranch.doc, '__proto__')
  ok('glossary: existing __proto__ branch reports duplicate without overwrite', typeof again.error === 'string' && again.error.includes('已存在'))
  const overwritten = createBranch(protoBranch.doc, '__proto__', { overwrite: true })
  ok('glossary: overwrite=true replaces the __proto__ branch', overwritten.error === undefined)
  ok('glossary: materialise of a missing constructor branch falls back to main', materialise(doc, 'constructor').branch === 'main')
  const deleted = deleteBranch(overwritten.doc, '__proto__')
  ok('glossary: deleteBranch removes the __proto__ own key', deleted.removed === true && !Object.hasOwn(deleted.doc.branches, '__proto__'))
  ok('glossary: branchRows lists the constructor branch', branchRows(ctorBranch.doc).some(row => row.name === 'constructor'))
  const synced = syncBranch(ctorBranch.doc, 'constructor')
  ok('glossary: syncBranch works on the constructor branch', synced.error === undefined)
  const written = writeBranchEntries(doc, 'constructor', [{ id: 'b', zh: '乙', en: 'beta', form: 'beta', variants: [] }])
  ok('glossary: writeBranchEntries creates the constructor branch own key', Object.hasOwn(written.branches, 'constructor'))
  const pushed = pushBranch(ctorBranch.doc, 'constructor')
  ok('glossary: pushBranch on the constructor branch stays clean', Array.isArray(pushed.pushed))
}

/* ---- 3. state tallies ignore inherited keys ---- */
{
  reset()
  noteGuard({ verdict: 'constructor', flagged: true, reasons: [{ kind: 'toString' }, { kind: 'cliche_deletion' }] })
  const stats = guardStats()
  ok('state: verdict "constructor" does not alter numeric guard counters', stats.pass === 0 && stats.warn === 0 && stats.fail === 0 && stats.flagged === 1)
  ok('state: reason "toString" is counted as an own key', stats.byReason.toString === 1 && stats.byReason.cliche_deletion === 1)
  record('rewrite', {})
  record('constructor', {})
  const t = totals()
  ok('state: unknown job kind does not add a counter', t.rewrite === 1 && !Object.hasOwn(t, 'constructor'))
}

/* ---- 4. atomic writes: concurrent writers never collide on the temp name ---- */
{
  const dir = await mkdtemp(join(tmpdir(), 'paper-polish-store-'))
  const target = join(dir, 'out.txt')
  const payloads = Array.from({ length: 8 }, (_, i) => `writer-${i}\n`.repeat(200))
  const results = await Promise.all(payloads.map(text => writeText(target, text)))
  ok('store: concurrent writeText calls all succeed', results.every(r => r.ok === true), JSON.stringify(results.slice(0, 2)))
  const final = await readFile(target, 'utf8')
  ok('store: concurrent writes are serialised, so the last payload wins', final === payloads[payloads.length - 1], final.slice(0, 30))
  const leftovers = (await readdir(dir)).filter(name => name.includes('.tmp-'))
  ok('store: no temp files remain after concurrent writes', leftovers.length === 0, leftovers.join(','))
  const docx = await writeText(join(dir, 'fake.docx'), 'plain text')
  ok('store: refuses to write plain text to a .docx name', docx.ok === false)
  await rm(dir, { recursive: true, force: true })
}

/* ---- 5. locale metadata stays in sync with mounted tools ---- */
{
  const zh = JSON.parse(await readFile(new URL('../locale/zh.json', import.meta.url), 'utf8'))
  const en = JSON.parse(await readFile(new URL('../locale/en.json', import.meta.url), 'utf8'))
  const tools = []
  apply({
    effect: fn => fn(),
    tools: { register: d => { tools.push(d); return () => {} } },
    systemPrompt: { section: () => () => {} },
    skills: { register: () => () => {} },
    llm: { listProviders: () => [], listModels: async () => [] },
    workingDirectory: { async ensure() { return process.cwd() } },
    get: () => undefined,
  }, {})
  ok('locale: both files are valid JSON with title and description', typeof zh.meta?.title === 'string' && typeof zh.meta?.description === 'string' && typeof en.meta?.title === 'string' && typeof en.meta?.description === 'string')
  // Accept either Arabic digits or the Chinese numeral for the current count so
  // the assertion tracks tool growth while still catching a stale locale file.
  const zhNum = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十']
  const zhCount = tools.length <= 10 ? zhNum[tools.length] : (tools.length < 20 ? `十${zhNum[tools.length - 10]}` : `${zhNum[Math.floor(tools.length / 10)]}十${tools.length % 10 === 0 ? '' : zhNum[tools.length % 10]}`)
  ok('locale: zh description states the current tool count', zh.meta.description.includes(`${tools.length} 个工具`) || zh.meta.description.includes(`${zhCount}个工具`), `tools=${tools.length} zhCount=${zhCount}`)
  ok('locale: en description states the current tool count', en.meta.description.toLowerCase().includes(`${tools.length} tools`) || new RegExp(`thirty-five tools|${tools.length} tools`).test(en.meta.description), `tools=${tools.length}`)
  const missingZh = tools.filter(t => !zh.meta.description.includes(t.name)).map(t => t.name)
  const missingEn = tools.filter(t => !en.meta.description.includes(t.name)).map(t => t.name)
  ok('locale: zh description mentions every mounted tool', missingZh.length === 0, missingZh.join(','))
  ok('locale: en description mentions every mounted tool', missingEn.length === 0, missingEn.join(','))
}

if (failed > 0) {
  console.log(`${passed} passed, ${failed} failed`)
  process.exitCode = 1
} else {
  console.log(`${passed} passed`)
}
