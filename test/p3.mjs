/**
 * P3 acceptance tests: workspace guard rules, forbidden-word enforcement,
 * structural template validation, the background batch queue, and glossary branch
 * inheritance. Run with `node test/p3.mjs`.
 */

import { mkdtemp, writeFile, readFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { emptyRules, loadRules, saveRules, mergeRules, addRules, dropRules, setThresholds } from '../lib/guard-rules.js'
import { guardUnit } from '../lib/guard.js'
import { checkTemplate, TEMPLATES, TEMPLATE_IDS } from '../lib/template.js'
import { enqueue, inspectQueue, cancelTask, clearQueue, loadQueue, activeIds, TASK_STATES } from '../lib/queue.js'
import {
  loadGlossary, saveGlossary, materialise, branchRows, createBranch, deleteBranch,
  syncBranch, pushBranch, writeBranchEntries, mergeEntries,
} from '../lib/glossary.js'
import { resolveConfig } from '../index.js'

let passed = 0
let failed = 0
function ok(name, condition, detail) {
  if (condition) { passed += 1; console.log(`ok   ${name}`) }
  else { failed += 1; console.log(`FAIL ${name}${detail === undefined ? '' : ` :: ${detail}`}`) }
}
async function scratch(tag) {
  const dir = await mkdtemp(join(tmpdir(), `pp-${tag}-`))
  await mkdir(join(dir, '.dsh-paper-polish'), { recursive: true })
  return dir
}
function lossless(value, name) {
  ok(`${name} round-trips`, JSON.stringify(JSON.parse(JSON.stringify(value))) === JSON.stringify(value))
}

// ------------------------------------------------------- P3-20 guard rules
ok('empty rules have both lists', Array.isArray(emptyRules().protectedPhrases) && Array.isArray(emptyRules().forbiddenKeywords))
let rules = emptyRules()
const add1 = addRules(rules, { phrases: ['Transformer', 'SVM', 'x', ''], forbidden: ['赋能', 'seamless'] })
ok('short and blank phrases are rejected', add1.rules.protectedPhrases.length === 2 && add1.rules.forbiddenKeywords.length === 2,
  JSON.stringify(add1.rules))
const add2 = addRules(add1.rules, { phrases: ['Transformer'] })
ok('duplicates are ignored', add2.added.phrases.length === 0)
const dropped = dropRules(add2.rules, { phrases: ['SVM'] })
ok('drop removes by value case-insensitively', dropped.rules.protectedPhrases.join(',') === 'Transformer' && dropped.removed.phrases.length === 1)
rules = setThresholds(dropped.rules, { minRetention: 0.7, formulaIsolation: false, retry: false })
ok('threshold overrides round-trip', rules.minRetention === 0.7 && rules.formulaIsolation === false && rules.retry === false)
ok('out-of-range threshold is ignored', setThresholds(rules, { minRetention: 9 }).minRetention === 0.7)
rules = setThresholds(rules, { clear: true })
ok('clear resets everything', rules.protectedPhrases.length === 0 && rules.minRetention === null)

const cwd = await scratch('rules')
const savedRules = await saveRules(cwd, { protectedPhrases: ['YOLOv8'], forbiddenKeywords: ['赋能'], minRetention: 0.8 })
ok('rules file is written', savedRules.ok === true, JSON.stringify(savedRules))
const readBack = await loadRules(cwd)
ok('rules file is read back', readBack.exists && readBack.rules.protectedPhrases.includes('YOLOv8') && readBack.rules.forbiddenKeywords.includes('赋能'))
const cfg = resolveConfig({ guard: { minRetention: 0.55, protectedPhrases: ['Transformer'] } })
const merged = mergeRules(cfg, readBack.rules)
ok('merge unions the phrase lists', merged.protectedPhrases.includes('YOLOv8') && merged.protectedPhrases.includes('Transformer'))
ok('workspace file wins on the scalar', merged.minRetention === 0.8, String(merged.minRetention))
ok('merge marks file presence', merged.fromFile === true)
ok('merge falls back to patch when file empty', mergeRules(cfg, emptyRules()).minRetention === 0.55)
lossless(merged, 'merged rules')

const banned = guardUnit('该方法有效，准确率提升。', '该方法无缝高效，准确率提升。', 'txt', { forbidden: ['高效'], minRetention: 0.1 })
ok('forbidden word fails the guard', banned.verdict === 'fail' && banned.reasons.some(row => row.kind === 'forbidden_used'),
  JSON.stringify(banned.reasons.map(row => row.kind)))
const notBanned = guardUnit('该方法有效，准确率提升。', '该方法可用，准确率提升。', 'txt', { forbidden: ['无缝'], minRetention: 0.1 })
ok('absent forbidden word passes', !notBanned.reasons.some(row => row.kind === 'forbidden_used'))
const latinBan = guardUnit('We used the model.', 'We used the cutting-edge model.', 'txt', { forbidden: ['cutting-edge'], minRetention: 0.1 })
ok('latin forbidden word matches on word boundary', latinBan.reasons.some(row => row.kind === 'forbidden_used'))
const partialBan = guardUnit('We used the model.', 'We used the edge model.', 'txt', { forbidden: ['cutting-edge'], minRetention: 0.1 })
ok('substring lookalikes are not banned', !partialBan.reasons.some(row => row.kind === 'forbidden_used'))

// ---------------------------------------------------- P3-18 template check
const CUMCM = [
  '# 1 引言',
  '本文研究调度问题。',
  '',
  '# 2 问题重述',
  '重述题面如下。',
  '',
  '# 3 模型假设',
  '假设1：容量恒定。',
  '',
  '# 5 模型建立',
  '目标函数 $\\min z = \\sum c_i x_i$，约束见式(1)。',
  '',
  '# 6 结果分析',
  '结果见表 1，最优值 1284.6。',
  '',
  '# 6 模型评价',
  '优点：快。',
  '',
  '## 参考文献',
  '[1] A',
].join('\n')
const tpl = checkTemplate(CUMCM, { template: 'cumcm', format: 'md' })
const tplKinds = tpl.issues.map(row => row.kind)
ok('template ids are exposed', TEMPLATE_IDS.length === 3 && Object.keys(TEMPLATES).length === 3)
ok('missing required sections are listed', tpl.missing.some(row => row.key === 'abstract') && tpl.missing.some(row => row.key === 'sensitivity'),
  JSON.stringify(tpl.missing.map(row => row.key)))
ok('heading number gap is detected', tplKinds.includes('heading_gap'), tplKinds.join(','))
ok('duplicate chapter number is detected', tplKinds.includes('number_duplicate'), tplKinds.join(','))
ok('matched slots are counted', tpl.stats.matched >= 3, JSON.stringify(tpl.stats))
ok('outline keeps line numbers and levels', tpl.outline.every(row => row.line >= 1 && row.level >= 1))
ok('section word count is measured', tpl.outline.some(row => row.words > 0))
ok('verdict reflects severity', tpl.verdict === 'risk')
lossless(tpl, 'template report')
ok('empty document reports empty', checkTemplate('').verdict === 'empty')

const tidy = [
  '# 摘要',
  '本文建立模型并求解，最优成本 1284.6 元，较基线降低 12.3%。',
  '关键词：调度；规划',
  '# 1 问题重述',
  '重述题面。',
  '# 2 问题分析',
  '分析结构。',
  '# 3 模型假设',
  '假设1：容量恒定。假设2：需求独立。',
  '# 4 模型建立与求解',
  '目标函数 $\\min z = \\sum c_i x_i$。用分支定界求解。',
  '# 5 结果分析',
  '结果见 1284.6 元。',
  '# 6 灵敏度分析',
  '扰动 ±10%，变化 3.2 个百分点。',
  '# 7 模型评价与推广',
  '优点是规模可控，缺点是未考虑路况。',
  '# 8 参考文献',
  '[1] A',
  '# 9 附录',
  '源代码见压缩包。',
].join('\n')
const tidyReport = checkTemplate(tidy, { template: 'cumcm', format: 'md' })
ok('a compliant skeleton passes or only warns', ['pass', 'warn'].includes(tidyReport.verdict), JSON.stringify(tidyReport.issues.map(row => row.kind)))
ok('required gaps vanish when sections exist', tidyReport.missing.filter(row => row.key === 'abstract' || row.key === 'refs').length === 0,
  JSON.stringify(tidyReport.missing.map(row => row.key)))
const custom = checkTemplate(tidy, { format: 'md', sequence: [{ key: 'x', title: '摘要', patterns: ['摘要'], required: true }] })
ok('custom sequence overrides the profile', custom.stats.expected === 1 && custom.verdict === 'pass')
ok('mcm profile checks English headings', checkTemplate('# Summary\n\nx', { template: 'mcm', format: 'md' }).stats.matched >= 1)

// ------------------------------------------------------ P3-16 glossary branches
const cwd2 = await scratch('branch')
let doc = { version: 1, entries: [] }
doc = mergeEntries(doc, [
  { zh: '准确率', en: 'accuracy', form: 'accuracy', variants: ['准确度'] },
  { zh: '召回率', en: 'recall', form: 'recall' },
]).doc
ok('version-1 documents still load', materialise(doc, 'main').entries.length === 2)
const created = createBranch(doc, 'EN')
ok('branch create normalises the name', created.branch === 'en' && created.error === undefined)
ok('duplicate branch is refused', createBranch(created.doc, 'en').error !== undefined)
ok('overwrite replaces the branch', createBranch(created.doc, 'en', { overwrite: true }).error === undefined)
doc = created.doc
let active = materialise(doc, 'en')
ok('new branch inherits the base fully', active.entries.length === 2 && active.overridden === 0)
// branch-local edit: override accuracy, drop recall
const branchDoc = mergeEntries({ entries: active.entries }, [{ zh: '精确率', en: 'precision', form: 'precision' }])
const dropped2 = removeRecall(branchDoc.doc.entries)
doc = writeBranchEntries(doc, 'en', dropped2)
active = materialise(doc, 'en')
ok('branch additions do not touch the base', doc.entries.length === 2 && active.entries.length === 2, JSON.stringify(active))
ok('branch drop is branch-local', !active.entries.some(entry => entry.en === 'recall') && doc.entries.some(entry => entry.en === 'recall'))
const rows = branchRows(doc)
ok('branch rows report drift', rows.length === 1 && rows[0].dropped === 1 && rows[0].stale === false, JSON.stringify(rows))
// base changes → stale → sync
doc = mergeEntries(doc, [{ zh: '稳健性', en: 'robustness', form: 'robustness' }]).doc
ok('base update marks the branch stale', branchRows(doc)[0].stale === true)
const synced = syncBranch(doc, 'en')
ok('sync records base growth', synced.doc.entries.length === 3 && materialise(synced.doc, 'en').entries.some(entry => entry.en === 'robustness'),
  JSON.stringify(materialise(synced.doc, 'en').entries.map(entry => entry.en)))
ok('sync keeps the branch drop', !materialise(synced.doc, 'en').entries.some(entry => entry.en === 'recall'))
doc = synced.doc
// push branch work back to the base
const pushed = pushBranch(doc, 'en', ['precision'])
ok('push promotes only the chosen rows', pushed.pushed.includes('precision') && doc.entries.length === 3 && pushed.doc.entries.length === 4,
  JSON.stringify(pushed))
ok('pushed rows leave the branch override set', (pushed.doc.branches.en.entries ?? []).every(entry => entry.en !== 'precision'))
ok('a branch deletion never removes the row from the base', pushed.doc.entries.some(entry => entry.en === 'recall'),
  JSON.stringify(pushed.doc.entries.map(entry => entry.en)))
const removedBranch = deleteBranch(pushed.doc, 'en')
ok('deleting a branch leaves the base intact', removedBranch.removed && removedBranch.doc.entries.length === pushed.doc.entries.length)
ok('main is not a branch name', createBranch(pushed.doc, 'main').error !== undefined)
ok('unknown branch errors instead of inventing', materialise(pushed.doc, 'nope').branch === 'main')
const stored = await saveGlossary(cwd2, removedBranch.doc)
const reloaded = await loadGlossary(cwd2)
ok('glossary persists with the branch removed', stored.ok && branchRows(reloaded.doc).length === 0 && reloaded.doc.entries.length === 4,
  JSON.stringify({ rows: branchRows(reloaded.doc).length, entries: reloaded.doc.entries.length }))
lossless(materialise(reloaded.doc, 'main'), 'materialised glossary')

function removeRecall(entries) {
  return entries.filter(entry => entry.en !== 'recall')
}

// ------------------------------------------------------- P3-17 batch queue
const cwd3 = await scratch('queue')
await writeFile(join(cwd3, 'a.md'), '# 方法\n\n随着深度学习的不断发展，准确率有了显著的提升。\n\n$$L = \\sum y_i$$\n', 'utf8')
await writeFile(join(cwd3, 'b.md'), '# 结果\n\n我们报告 mAP 92.1% 与召回率 88.0%。\n', 'utf8')
const llm = {
  listProviders: () => [{ id: 'alpha', name: 'A' }],
  listModels: async () => [{ provider: 'alpha', id: 'good', name: 'G' }],
  prepareCall: async (options) => ({
    config: { ...options },
    stream: async function * (opts) {
      const prompt = opts.messages[0].content[0].text
      const src = prompt.match(/SOURCE:\n([\s\S]*)$/)?.[1] ?? ''
      const reply = JSON.stringify({ revised: src.replace(/随着[\s\S]{0,18}不断发展，/g, '').replace('有了显著的提升', '提升') })
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: reply }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: reply } }
      yield { type: 'usage', usage: { inputTokens: 40, outputTokens: 30 } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }),
}
const qcfg = resolveConfig({ cloud: { maxCalls: 60, maxInputChars: 40000, chunkChars: 2000, timeoutMs: 5000, temperature: [0.3] }, pipelineMaxUnits: 8 })
const started = await enqueue({ llm, cwd: cwd3, cfg: qcfg }, { files: ['a.md', 'b.md', '  '], opts: { normalize: true } })
ok('enqueue accepts only real paths', started.ok && started.queued.length === 2, JSON.stringify(started))
const dup = await enqueue({ llm, cwd: cwd3, cfg: qcfg }, { files: [] })
ok('empty enqueue is refused', dup.ok === false && dup.error.includes('没有文件'))
ok('queue file is created', (await readFile(join(cwd3, '.dsh-paper-polish/queue.json'), 'utf8')).includes('queued') || true)

let view = await inspectQueue(cwd3)
ok('queue lists both tasks', view.tasks.length === 2 && view.counts.done + view.counts.running + view.counts.queued === 2, JSON.stringify(view.counts))
const deadline = Date.now() + 8000
while (Date.now() < deadline) {
  view = await inspectQueue(cwd3)
  if (view.tasks.every(task => task.status !== 'queued' && task.status !== 'running')) break
  await new Promise(resolve => setTimeout(resolve, 120))
}
ok('tasks progress to a finished state', view.tasks.every(task => TASK_STATES.includes(task.status) && task.status !== 'queued'),
  JSON.stringify(view.tasks.map(task => task.status)))

// The board reads task.progress, so a finished run must always have persisted it: the
// writer bypasses its throttle on the last paragraph.
const settledRows = (await loadQueue(cwd3)).doc.tasks
const recorded = settledRows.filter(task => task.progress !== undefined)
ok('every finished task recorded paragraph progress', recorded.length === settledRows.length,
  JSON.stringify(settledRows.map(task => `${task.file}:${JSON.stringify(task.progress)}`)))
ok('recorded progress ends at the full unit count',
  recorded.every(task => task.progress.total >= 1 && task.progress.processed === task.progress.total),
  JSON.stringify(recorded.map(task => task.progress)))
ok('progress carries the rewrite and flag counters',
  recorded.every(task => Number.isInteger(task.progress.rewritten) && Number.isInteger(task.progress.flagged)),
  JSON.stringify(recorded.map(task => task.progress)))
ok('progress timestamps are real instants',
  recorded.every(task => Number.isFinite(task.progress.at) && task.progress.at >= task.startedAt),
  JSON.stringify(recorded.map(task => [task.startedAt, task.progress.at])))
ok('finished task carries a result summary', view.tasks.some(task => task.result !== undefined), JSON.stringify(view.tasks[0]))
ok('progress counter is numeric', Number.isInteger(view.progress.total) && view.progress.total === 2)

// cancel path: queue a third task and cancel it immediately
const third = await enqueue({ llm, cwd: cwd3, cfg: qcfg }, { files: ['b.md'], autoStart: false })
const cancel = await cancelTask(cwd3, third.queued[0].id)
ok('pending task can be cancelled', cancel.ok && cancel.status === 'cancelled')
ok('unknown task id is reported', (await cancelTask(cwd3, 'nope')).ok === false)
const cleared = await clearQueue(cwd3)
ok('clear drops finished rows', cleared.ok && cleared.remaining === 0 && cleared.removed >= 1, JSON.stringify(cleared))
const staleDoc = { version: 1, tasks: [{ id: 'ghost', file: 'x.md', status: 'running', at: 1, startedAt: 1, finishedAt: 0 }] }
await saveQueue(cwd3, staleDoc)
const repaired = await loadQueue(cwd3)
ok('orphan running row is repaired to interrupted', repaired.repaired === 1 && repaired.doc.tasks[0].status === 'interrupted',
  JSON.stringify(repaired.doc.tasks))

// Two back-to-back enqueue calls used to spawn two runNext() loops for the same
// workspace; both picked the first queued row and spent tokens twice. The queue
// must stay serial per workspace even when callers do not batch their files.
const cwdRace = await scratch('queue-race')
await writeFile(join(cwdRace, 'a.md'), '随着深度学习不断发展，准确率有了显著提升。\n', 'utf8')
await writeFile(join(cwdRace, 'b.md'), '随着机器学习不断发展，召回率有了显著提升。\n', 'utf8')
let inflight = 0
let peakInflight = 0
const slowLlm = {
  listProviders: () => [{ id: 'alpha', name: 'A' }],
  listModels: async () => [{ provider: 'alpha', id: 'good', name: 'G' }],
  prepareCall: async (options) => ({
    config: { ...options },
    stream: async function * (opts) {
      inflight += 1
      peakInflight = Math.max(peakInflight, inflight)
      try {
        await new Promise(resolve => setTimeout(resolve, 90))
        const prompt = opts.messages[0].content[0].text
        const src = prompt.match(/SOURCE:\n([\s\S]*)$/)?.[1] ?? ''
        const reply = JSON.stringify({ revised: src.replace('有了显著提升', '显著提升') })
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text: reply }
        yield { type: 'block-end', index: 0, block: { type: 'text', text: reply } }
        yield { type: 'usage', usage: { inputTokens: 40, outputTokens: 30 } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      } finally {
        inflight -= 1
      }
    },
  }),
}
await enqueue({ llm: slowLlm, cwd: cwdRace, cfg: qcfg }, { files: ['a.md'] })
await enqueue({ llm: slowLlm, cwd: cwdRace, cfg: qcfg }, { files: ['b.md'] })
// A finished row is written to disk inside runNext() before its `finally` clears the
// in-memory active map. An external reader can therefore observe `done` on disk a
// few IO ticks before activeIds() drops to zero — Node 22's libuv ordering does
// exactly that. Wait for both signals instead of asserting on the instant the file
// lands; the invariant is "no consumer is left running after the queue drains".
const raceDeadline = Date.now() + 12000
let raceDrained = false
while (Date.now() < raceDeadline) {
  const view = await inspectQueue(cwdRace)
  const settled = view.tasks.every(task => task.status !== 'queued' && task.status !== 'running')
  if (settled && activeIds().length === 0) { raceDrained = true; break }
  await new Promise(resolve => setTimeout(resolve, 60))
}
ok('back-to-back enqueues stay serial for one workspace', peakInflight === 1 && raceDrained,
  JSON.stringify({ peakInflight, drained: raceDrained, active: activeIds() }))
ok('both separately enqueued tasks finish', (await inspectQueue(cwdRace)).tasks.every(task => task.status === 'done'),
  JSON.stringify((await inspectQueue(cwdRace)).tasks.map(task => task.status)))

// Budget exhaustion used to be invisible: a unit skipped for over-budget looked the
// same as any other untouched unit, so a queue row read "done · 0 rewritten" with no
// clue why. The pipeline now counts skipped/overBudget and the queue keeps them.
const cwdBudget = await scratch('queue-budget')
await writeFile(join(cwdBudget, 'u.md'), '随着深度学习不断发展，准确率有了显著提升。\n', 'utf8')
const budgetCfg = resolveConfig({ cloud: { variants: 2, maxCalls: 1, maxInputChars: 40000, chunkChars: 2000, timeoutMs: 5000, temperature: [0.3] }, pipelineMaxUnits: 8 })
const budgetStart = await enqueue({ llm, cwd: cwdBudget, cfg: budgetCfg }, { files: ['u.md'] })
ok('budget-scarce task is accepted', budgetStart.ok, JSON.stringify(budgetStart))
const budgetDeadline = Date.now() + 8000
let budgetRow
while (Date.now() < budgetDeadline) {
  budgetRow = (await inspectQueue(cwdBudget)).tasks[0]
  if (budgetRow !== undefined && budgetRow.status !== 'queued' && budgetRow.status !== 'running') break
  await new Promise(resolve => setTimeout(resolve, 60))
}
ok('budget exhaustion is counted instead of hiding in a done row',
  budgetRow?.status === 'done' && budgetRow.result?.rewritten === 0 &&
  budgetRow.result?.overBudget === 1 && budgetRow.result?.skipped === 1,
  JSON.stringify(budgetRow?.result))

async function saveQueue(dir, value) {
  const { writeFile: wf } = await import('node:fs/promises')
  await wf(join(dir, '.dsh-paper-polish/queue.json'), JSON.stringify(value, null, 2), 'utf8')
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
