/**
 * `.polishrc.json` wiring into the deterministic detectors.
 *
 * The normaliser and merge rules already have their own suite. These assertions
 * drive the mounted tools against a real workspace config and check the things a
 * user actually notices: a threshold changes the finding, a call argument still
 * wins, the receipt says where the threshold came from, and polish_report's probes
 * agree with the standalone tools on the same manuscript.
 */
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../index.js'

let passed = 0
let failed = 0
const ok = (name, cond, extra) => {
  if (cond) { passed += 1; return }
  failed += 1
  console.log(`FAIL ${name}${extra ? ` :: ${extra}` : ''}`)
}

const workspace = await mkdtemp(join(tmpdir(), 'paper-polish-rc-wiring-'))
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
apply(ctx, {})
const find = name => tools.find(tool => tool.name === name)
const exec = { agent: {} }
const rcPath = join(workspace, '.polishrc.json')

// Sentence 1 is 8 words, sentence 2 is 13. Only the latter is over a 12-word cap.
const LONG_EN = 'It is worth noting that the method shows improvement. One two three four five six seven eight nine ten eleven twelve thirteen.'
// 52 CJK characters, no sentence punctuation before the final stop.
const LONG_ZH = '这是一个用来测试中文字符阈值是否生效的超长句子我们继续补充很多文字直到它确定超过三十个汉字为止。'
const THIRTY = `${Array.from({ length: 30 }, () => 'word').join(' ')}.`

/* ------------------------------------------------------ no config, baseline */
let scanOut = await find('polish_scan').execute({ text: LONG_EN }, exec)
ok('without .polishrc there is no config receipt', scanOut.error === undefined && scanOut.configPath === undefined, JSON.stringify({ error: scanOut.error, configPath: scanOut.configPath }))
ok('without .polishrc the 13-word sentence clears the default 35-word cap', !(scanOut.issues ?? []).some(issue => issue.rule === 'long_sentence'))

let traceOut = await find('polish_trace').execute({ text: LONG_EN }, exec)
const riskyRow = (traceOut.sentences ?? []).find(row => row.risk >= 6 && row.risk < 12)
ok('without .polishrc the default threshold of 6 flags the 7-risk sentence', riskyRow !== undefined && traceOut.hotspots.length === 1, JSON.stringify({ rows: traceOut.sentences, hotspots: traceOut.hotspots }))

let humOut = await find('polish_humanize').execute({ action: 'assess', text: LONG_EN }, exec)
ok('without .polishrc humanize scores with the default trace threshold', humOut.configPath === undefined && humOut.trace?.stats?.risky === 1, JSON.stringify({ receipt: humOut.configPath, trace: humOut.trace?.stats }))

/* ---------------------------------------------------------------- with rc */
await writeFile(rcPath, JSON.stringify({
  preset: 'nature',
  limits: { maxSentenceWords: 12, maxSentenceChars: 30, threshold: 12, hedgingLimit: 0 },
  words: { strongClaims: { extend: ['superb'] } },
  unknownThing: 1,
}))

scanOut = await find('polish_scan').execute({ text: LONG_EN }, exec)
ok('scan applies rc maxSentenceWords over the preset floor', (scanOut.issues ?? []).some(issue => issue.rule === 'long_sentence'), JSON.stringify(scanOut.issues))
ok('scan returns the config receipt with unknown keys surfaced', scanOut.configPath === rcPath && Array.isArray(scanOut.configWarnings) && scanOut.configWarnings.some(row => row.key === 'unknownThing') && scanOut.ignoredKeys.includes('unknownThing'), JSON.stringify({ path: scanOut.configPath, warnings: scanOut.configWarnings, ignored: scanOut.ignoredKeys }))

let zhScan = await find('polish_scan').execute({ text: LONG_ZH }, exec)
ok('scan applies rc maxSentenceChars to Chinese prose', (zhScan.issues ?? []).some(issue => issue.rule === 'long_sentence'), JSON.stringify(zhScan.issues))
let zhOverride = await find('polish_scan').execute({ text: LONG_ZH, maxSentenceChars: 200 }, exec)
ok('explicit maxSentenceChars beats rc', !(zhOverride.issues ?? []).some(issue => issue.rule === 'long_sentence'), JSON.stringify(zhOverride.issues))
let enOverride = await find('polish_scan').execute({ text: LONG_EN, maxSentenceWords: 100 }, exec)
ok('explicit maxSentenceWords beats rc', !(enOverride.issues ?? []).some(issue => issue.rule === 'long_sentence'), JSON.stringify(enOverride.issues))

traceOut = await find('polish_trace').execute({ text: LONG_EN }, exec)
ok('trace applies rc threshold=12 so the risk-7 sentence is not a hotspot', traceOut.hotspots.length === 0 && (traceOut.sentences ?? []).some(row => row.risk >= 6 && row.risk < 12), JSON.stringify({ hotspots: traceOut.hotspots, rows: traceOut.sentences }))
ok('trace returns the config receipt', traceOut.configPath === rcPath, JSON.stringify({ path: traceOut.configPath }))
let traceOverride = await find('polish_trace').execute({ text: LONG_EN, threshold: 6 }, exec)
ok('explicit trace threshold beats rc', traceOverride.hotspots.length === 1, JSON.stringify(traceOverride.hotspots))

humOut = await find('polish_humanize').execute({ action: 'assess', text: LONG_EN }, exec)
ok('humanize assess applies rc threshold to its trace', humOut.trace?.stats?.risky === 0 && humOut.configPath === rcPath, JSON.stringify({ risky: humOut.trace?.stats?.risky, path: humOut.configPath }))
let humOverride = await find('polish_humanize').execute({ action: 'assess', text: LONG_EN, threshold: 6 }, exec)
ok('explicit humanize threshold beats rc', humOverride.trace?.stats?.risky === 1, JSON.stringify(humOverride.trace?.stats))
let prescribeOut = await find('polish_humanize').execute({ action: 'prescribe', text: LONG_EN }, exec)
ok('humanize prescribe carries the config receipt', prescribeOut.configPath === rcPath && prescribeOut.ok === true, JSON.stringify({ path: prescribeOut.configPath, ok: prescribeOut.ok, error: prescribeOut.error }))

const lintOut = await find('polish_lint').execute({ text: LONG_EN }, exec)
ok('lint applies rc hedgingLimit=0 and reports the unsupported strong claim', (lintOut.findings ?? []).some(row => row.id === 'hedge_no_data'), JSON.stringify(lintOut.findings?.map(row => row.id)))
ok('lint returns the config receipt', lintOut.configPath === rcPath && lintOut.ignoredKeys?.includes('unknownThing'), JSON.stringify({ path: lintOut.configPath, ignored: lintOut.ignoredKeys }))

const reportOut = await find('polish_report').execute({ text: LONG_EN, checks: ['lint', 'scan', 'trace'], markdown: false }, exec)
ok('report scan probe uses rc maxSentenceWords', (reportOut.findings ?? []).some(row => row.rule === 'long_sentence'), JSON.stringify({ findings: reportOut.findings?.map(row => ({ probe: row.probe, rule: row.rule })), probes: reportOut.probes }))
const lintProbe = (reportOut.probes ?? []).find(row => row.id === 'lint')
const traceProbe = (reportOut.probes ?? []).find(row => row.id === 'trace')
ok('report lint probe agrees with polish_lint on the same config', lintProbe && lintProbe.findings === lintOut.findings.length, JSON.stringify({ probe: lintProbe, lint: lintOut.findings.length }))
ok('report trace probe agrees with polish_trace on the same config', traceProbe && traceProbe.findings === traceOut.hotspots.length, JSON.stringify({ probe: traceProbe, trace: traceOut.hotspots.length }))
ok('report returns the config receipt', reportOut.configPath === rcPath && reportOut.ignoredKeys?.includes('unknownThing'), JSON.stringify({ path: reportOut.configPath }))

/* ------------------------------------------- preset fallback and call override */
await writeFile(rcPath, JSON.stringify({ preset: 'nature' }))
const presetScan = await find('polish_scan').execute({ text: THIRTY }, exec)
ok('rc preset=nature lowers the sentence cap to 28 for scan', (presetScan.issues ?? []).some(issue => issue.rule === 'long_sentence'), JSON.stringify(presetScan.issues))
const generalScan = await find('polish_scan').execute({ text: THIRTY, preset: 'general' }, exec)
ok('an explicit preset argument beats rc preset', !(generalScan.issues ?? []).some(issue => issue.rule === 'long_sentence'), JSON.stringify(generalScan.issues))

/* ------------------------------------------------------------------- summary */
if (failed > 0) {
  console.log(`${passed} passed, ${failed} failed`)
  process.exitCode = 1
} else {
  console.log(`${passed} passed`)
}
