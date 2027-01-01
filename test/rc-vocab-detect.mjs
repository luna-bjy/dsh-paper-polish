/**
 * `.polishrc.json` vocabulary slots and detect.* off-switches, end to end.
 *
 * v1.44 wired the numeric thresholds. This suite covers the rest of the
 * documented config surface: project buzzwords/cliches/hedges/acronym lists and
 * the boolean switches that retire a rule family. It drives both the libraries
 * and the mounted tools (including report / preflight) so a slot that is only
 * normalised but never read fails here.
 */
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../index.js'
import { gptSignature } from '../lib/gpt.js'
import { lintText } from '../lib/lint.js'
import { traceScore } from '../lib/trace.js'
import { assess as assessHumanize } from '../lib/humanize.js'

let passed = 0
let failed = 0
const ok = (name, cond, extra) => {
  if (cond) { passed += 1; return }
  failed += 1
  console.log(`FAIL ${name}${extra ? ` :: ${extra}` : ''}`)
}

const workspace = await mkdtemp(join(tmpdir(), 'paper-polish-rc-vocab-'))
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
const setRc = (value) => writeFile(rcPath, JSON.stringify(value))
const lintIds = out => (out.findings ?? []).map(row => row.id)
const engKinds = out => (out.hotspots ?? []).map(row => row.kind)

/* ---------------------------------------------------------------- fixtures */
const CHAT = 'Certainly! I hope this helps. As of my last training, this is the answer.'
const REAL = 'We report the conditional distribution and never a vote count. The concentration is estimated rather than assumed. That narrowing is not measurement of individual support; it is the prior asserting near-equality. The comparison is conditional sensitivity rather than prediction, and the quantiles are prior dependent, not identified bounds. Only relative shares can be identified; absolute counts cannot. Compatibility is 100% by construction.'
const MKT = 'This is not just fast, it is seamless. It plays a pivotal role and underscores the importance.'
const UNIFORM = 'Accuracy improves. Latency decreases. Memory drops. Training stabilizes. Inference accelerates. Results generalize. Baselines weaken. Errors vanish.'
const NOMINAL = new Array(20).fill('The evaluation and implementation of the optimization require measurement, validation, computation, interpretation, and representation.').join(' ')
const HEDGED = 'The method plausibly significantly improves accuracy.'
const BARE = 'The method significantly improves accuracy.'
const LINT_EN = 'This is a very unique PIN number method.'
const PASSIVE = 'The samples were collected. The tubes were sealed. The results were recorded. The data were analysed. The models were trained. The scores were computed. The tables were written. The figures were drawn. The PIN number was verified.'
const TEX = '\\section{introduction.}\nSome text.\n\\newpage\n\\includegraphics{C:/tmp/fig.png}'
const LONE = '\\section{Introduction}\nIntro text here.\n\\subsection{Only child}\nMore text here.'
const ACR = 'We use QZX and AI in this study.'
const FROB = 'Our frobnicate pipeline is quick. The rain in Spain is plain.'
const DELVE = 'We delve into the problem deeply.'

/* ------------------------------------------------------------ baselines (no rc) */
const baseTrace = await find('polish_trace').execute({ text: FROB, format: 'txt' }, exec)
ok('without rc a project word is not a trace signal', !(baseTrace.signals ?? []).some(row => row.label === 'frobnicate'), JSON.stringify(baseTrace.signals))
const baseLint = await find('polish_lint').execute({ text: HEDGED, format: 'txt' }, exec)
ok('without rc the bare strong claim is flagged as no-data', lintIds(baseLint).includes('hedge_no_data'), JSON.stringify(lintIds(baseLint)))
const baseGpt = await find('polish_gpt').execute({ action: 'detect', text: CHAT }, exec)
ok('without rc chat residue is detected', baseGpt.families?.chat?.hits > 0 && baseGpt.stats?.smoking === true, JSON.stringify(baseGpt.families?.chat))
const baseEng = await find('polish_english').execute({ text: UNIFORM, format: 'txt' }, exec)
ok('without rc uniform rhythm is flagged', engKinds(baseEng).includes('length_uniform'), JSON.stringify(engKinds(baseEng)))

/* ------------------------------------ vocabulary extensions + family switches */
await setRc({
  limits: { hedgingLimit: 0 },
  words: {
    buzzwords: { extend: ['frobnicate'] },
    cliches: { extend: ['quixotic phrase'] },
    hedges: { extend: ['plausibly'] },
    acronyms: { allow: ['QZX'], deny: ['AI'] },
  },
  detect: { gptChat: false, sentenceRhythm: false, texTidote: false, uncomparables: false },
})

let out = await find('polish_trace').execute({ text: FROB, format: 'txt' }, exec)
ok('trace extend adds the project buzzword', (out.signals ?? []).some(row => row.label === 'frobnicate' && row.count === 1), JSON.stringify(out.signals))
ok('trace receipt names the project config', out.configPath === rcPath && Array.isArray(out.configWarnings), JSON.stringify({ path: out.configPath }))
ok('custom ASCII buzzword keeps a word boundary (no hit inside "Spain")', out.signals.length === 1, JSON.stringify(out.signals))

out = await find('polish_humanize').execute({ action: 'assess', text: 'This is a quixotic phrase.', format: 'txt' }, exec)
ok('humanize extend counts the project cliché', (out.features?.cliches?.top ?? []).some(row => row.label === 'quixotic phrase'), JSON.stringify(out.features?.cliches))
ok('humanize returns the config receipt', out.configPath === rcPath, String(out.configPath))
out = await find('polish_humanize').execute({ action: 'deai', text: 'This is a quixotic phrase. We delve into the details.', format: 'txt' }, exec)
ok('deai keeps a project cliché (it has no replacement target)', out.text.includes('quixotic phrase'), JSON.stringify(out.text))
ok('deai still swaps built-in clichés when the list is only extended', out.text.includes('examine') && !out.text.includes('delve'), JSON.stringify(out.text))
const humChatBase = assessHumanize(CHAT, {})
out = await find('polish_humanize').execute({ action: 'assess', text: CHAT, format: 'txt' }, exec)
ok('humanize forwards detect.gptChat=false into its embedded GPT score', humChatBase.gpt.score > 0 && out.features?.gpt?.score === 0, JSON.stringify({ rc: out.features?.gpt?.score, plain: humChatBase.gpt.score }))

out = await find('polish_lint').execute({ text: HEDGED, format: 'txt' }, exec)
ok('rc hedges soften a strong claim in their window', !lintIds(out).includes('hedge_no_data') && out.stats?.hedgeNoData === 0, JSON.stringify(lintIds(out)))
const bareOut = await find('polish_lint').execute({ text: BARE, format: 'txt' }, exec)
ok('an unqualified strong claim is still flagged', lintIds(bareOut).includes('hedge_no_data'), JSON.stringify(lintIds(bareOut)))

const baselineStyle = lintText(LINT_EN, { format: 'txt' })
const baseStyleIds = baselineStyle.findings.map(row => row.id)
ok('baseline flags very unique and PIN number', baseStyleIds.includes('uncomparable') && baseStyleIds.includes('redundant_acronym'), JSON.stringify(baseStyleIds))
out = await find('polish_lint').execute({ text: LINT_EN, format: 'txt' }, exec)
ok('detect.uncomparables=false removes only that advisory', !lintIds(out).includes('uncomparable') && lintIds(out).includes('redundant_acronym'), JSON.stringify(lintIds(out)))

const baseTex = lintText(TEX, { format: 'tex' })
const baseTexIds = baseTex.findings.map(row => row.id)
ok('baseline tex reports structure findings', baseTexIds.includes('section_title_case') && baseTexIds.includes('section_title_punct') && baseTexIds.includes('absolute_path') && baseTexIds.includes('hard_pagebreak'), JSON.stringify(baseTexIds))
out = await find('polish_lint').execute({ text: TEX, format: 'tex' }, exec)
ok('detect.texTidote=false retires the TeXtidote structure family', !['section_title_case', 'section_title_punct', 'absolute_path', 'hard_pagebreak', 'section_short'].some(id => lintIds(out).includes(id)), JSON.stringify(lintIds(out)))
ok('texTidote=false does not silence non-structure spacing rules', lintIds(out).includes('double_space'), JSON.stringify(lintIds(out)))

out = await find('polish_gpt').execute({ action: 'detect', text: CHAT }, exec)
ok('detect.gptChat=false zeroes the chat family', out.families?.chat?.hits === 0 && out.stats?.smoking === false && out.score === 0, JSON.stringify({ fam: out.families?.chat, score: out.score }))
ok('gpt detect returns the config receipt', out.configPath === rcPath, String(out.configPath))
out = await find('polish_gpt').execute({ action: 'prescribe', text: CHAT }, exec)
ok('gpt prescribe forwards the family switch', out.families?.chat?.hits === 0 && !(out.items ?? []).some(row => ['chatbot_residue', 'knowledge_disclaimer'].includes(row.id)), JSON.stringify({ fam: out.families?.chat, items: (out.items ?? []).map(row => row.id) }))
ok('gpt prescribe returns the config receipt', out.configPath === rcPath, String(out.configPath))
const lintChatBase = lintText(CHAT, { format: 'txt' })
ok('baseline lint reports the chat-driven GPT structure signal', lintChatBase.findings.some(row => row.id === 'gpt_structure'), JSON.stringify(lintChatBase.findings.map(row => row.id)))
out = await find('polish_lint').execute({ text: CHAT, format: 'txt' }, exec)
ok('lint forwards detect.gptChat=false into its GPT gate', !lintIds(out).includes('gpt_structure'), JSON.stringify(lintIds(out)))
out = await find('polish_gpt').execute({ action: 'repair', text: MKT }, exec)
ok('gpt repair also carries the config receipt', out.ok === true && out.configPath === rcPath, JSON.stringify({ ok: out.ok, path: out.configPath, error: out.error }))

out = await find('polish_english').execute({ text: UNIFORM, format: 'txt' }, exec)
ok('detect.sentenceRhythm=false removes length_uniform', !engKinds(out).includes('length_uniform'), JSON.stringify(engKinds(out)))
ok('english returns the config receipt', out.configPath === rcPath, String(out.configPath))

out = await find('polish_english').execute({ text: ACR, format: 'txt' }, exec)
const acrDetails = (out.hotspots ?? []).map(row => `${row.kind}:${row.detail}`)
ok('acronym allow exempts a project token', !acrDetails.some(row => row.includes('QZX')), JSON.stringify(acrDetails))
ok('acronym deny forces expansion of a normally exempt token', acrDetails.some(row => row.includes('AI') && row.startsWith('acronym_unexpanded')), JSON.stringify(acrDetails))

/* ------------------------------------------------------------ selective switches */
await setRc({ detect: { gptAcademic: false, gptMarketing: false, hardPaging: false } })
out = await find('polish_gpt').execute({ action: 'detect', text: REAL }, exec)
ok('detect.gptAcademic=false zeroes the academic family and its cluster', out.families?.academic?.hits === 0 && out.families?.academic?.cluster === false, JSON.stringify(out.families?.academic))
out = await find('polish_gpt').execute({ action: 'detect', text: MKT }, exec)
ok('detect.gptMarketing=false zeroes the marketing family', out.families?.marketing?.hits === 0 && out.score === 0, JSON.stringify({ fam: out.families?.marketing, score: out.score }))
out = await find('polish_lint').execute({ text: TEX, format: 'tex' }, exec)
ok('detect.hardPaging=false removes only hard page breaks', !lintIds(out).includes('hard_pagebreak') && lintIds(out).includes('section_title_case') && lintIds(out).includes('absolute_path'), JSON.stringify(lintIds(out)))

await setRc({ detect: { loneSubsection: false, shortSections: false, absPaths: false, passiveDensity: false, redundantAcronyms: false } })
const loneBase = lintText(LONE, { format: 'tex' }).findings.map(row => row.id)
ok('baseline flags a lone subsection and a short section', loneBase.includes('lone_subsection') && loneBase.includes('section_short'), JSON.stringify(loneBase))
out = await find('polish_lint').execute({ text: LONE, format: 'tex' }, exec)
ok('detect.loneSubsection / shortSections switch off their own rules', !lintIds(out).includes('lone_subsection') && !lintIds(out).includes('section_short'), JSON.stringify(lintIds(out)))
out = await find('polish_lint').execute({ text: TEX, format: 'tex' }, exec)
ok('detect.absPaths=false removes absolute path warnings only', !lintIds(out).includes('absolute_path') && lintIds(out).includes('section_title_case'), JSON.stringify(lintIds(out)))
const passiveBase = lintText(PASSIVE, { format: 'txt' })
ok('baseline flags passive density and redundant acronyms', passiveBase.findings.some(row => row.id === 'passive_density') && passiveBase.findings.some(row => row.id === 'redundant_acronym'), JSON.stringify(passiveBase.findings.map(row => row.id)))
out = await find('polish_lint').execute({ text: PASSIVE, format: 'txt' }, exec)
ok('detect.passiveDensity / redundantAcronyms switch off findings and style count', !lintIds(out).includes('passive_density') && !lintIds(out).includes('redundant_acronym') && out.stats?.styleIssues === 0, JSON.stringify({ ids: lintIds(out), style: out.stats?.styleIssues }))
ok('a switched-off measure is still reported as a raw measurement', out.stats?.passiveRatio === 1 && out.stats?.redundantAcronyms === 0, JSON.stringify({ ratio: out.stats?.passiveRatio, redundant: out.stats?.redundantAcronyms }))

const nomBase = await find('polish_english').execute({ text: NOMINAL, format: 'txt' }, exec)
ok('nominalisation is flagged before the switch', engKinds(nomBase).includes('nominalisation'), JSON.stringify(engKinds(nomBase)))
await setRc({ detect: { nominalisation: false } })
out = await find('polish_english').execute({ text: NOMINAL, format: 'txt' }, exec)
ok('detect.nominalisation=false removes the hotspot but keeps the measurement', !engKinds(out).includes('nominalisation') && out.stats?.nominalisationPer100 > 8, JSON.stringify({ kinds: engKinds(out), per100: out.stats?.nominalisationPer100 }))

/* ----------------------------------------------- replacement semantics (replace) */
await setRc({ words: { cliches: { replace: ['quixotic phrase'] } } })
out = await find('polish_humanize').execute({ action: 'assess', text: DELVE, format: 'txt' }, exec)
ok('replaced cliché list retires built-in dictionary hits', out.features?.cliches?.hits === 0 && (out.features?.cliches?.top ?? []).length === 0, JSON.stringify(out.features?.cliches))
out = await find('polish_humanize').execute({ action: 'deai', text: DELVE, format: 'txt' }, exec)
ok('replaced cliché list disables built-in dictionary swaps', out.text === DELVE && !(out.edits ?? []).some(row => row.kind === 'diction'), JSON.stringify({ text: out.text, edits: out.edits }))
out = await find('polish_humanize').execute({ action: 'assess', text: 'This is a quixotic phrase.', format: 'txt' }, exec)
ok('the replacement list itself is still detected', (out.features?.cliches?.top ?? []).some(row => row.label === 'quixotic phrase'), JSON.stringify(out.features?.cliches))

await setRc({ words: { buzzwords: { replace: ['frobnicate'] } } })
out = await find('polish_trace').execute({ text: 'We delve into the details. Our frobnicate helps.', format: 'txt' }, exec)
ok('replaced buzzword list drops built-in lexical hits and keeps the project term', (out.signals ?? []).some(row => row.label === 'frobnicate') && !(out.signals ?? []).some(row => ['模型偏好动词', '填充式强调', '营销形容词'].includes(row.label)), JSON.stringify(out.signals))
out = await find('polish_humanize').execute({ action: 'assess', text: 'We delve into the details. Our frobnicate helps.', format: 'txt' }, exec)
ok('humanize forwards buzzwords to its embedded trace', (out.trace?.signals ?? []).some(row => row.label === 'frobnicate') && !(out.trace?.signals ?? []).some(row => row.label === '模型偏好动词'), JSON.stringify(out.trace?.signals))

await setRc({ words: { acronyms: { allow: { replace: ['AI'] } } } })
out = await find('polish_english').execute({ text: ACR, format: 'txt' }, exec)
const replacedAcr = (out.hotspots ?? []).map(row => row.detail)
ok('replacing the acronym allow list retires built-in exemptions', replacedAcr.some(row => row.includes('QZX')) && !replacedAcr.some(row => row.includes('AI')), JSON.stringify(replacedAcr))

/* ---------------------------------------------------- report / preflight agreement */
const REPORT_TEXT = 'We frobnicate the data. They frobnicate the model. You frobnicate the results. We frobnicate again. ' + CHAT + ' ' + UNIFORM
await setRc({
  detect: { gptChat: false, sentenceRhythm: false },
  words: { buzzwords: { extend: ['frobnicate'] }, cliches: { extend: ['quixotic phrase'] } },
})
const traceTool = await find('polish_trace').execute({ text: REPORT_TEXT, format: 'txt' }, exec)
const gptToolOut = await find('polish_gpt').execute({ action: 'detect', text: REPORT_TEXT, format: 'txt' }, exec)
const englishTool = await find('polish_english').execute({ text: REPORT_TEXT, format: 'txt' }, exec)
const lintToolOut = await find('polish_lint').execute({ text: REPORT_TEXT, format: 'txt' }, exec)
ok('project buzzwords actually move the trace score on this fixture', traceTool.score !== traceScore(REPORT_TEXT, {}).score, JSON.stringify({ rc: traceTool.score, plain: traceScore(REPORT_TEXT, {}).score }))
ok('chat switch actually moves the GPT score on this fixture', gptToolOut.score < gptSignature(REPORT_TEXT).score, JSON.stringify({ rc: gptToolOut.score, plain: gptSignature(REPORT_TEXT).score }))
const report = await find('polish_report').execute({ text: REPORT_TEXT, format: 'txt', checks: ['lint', 'trace', 'gpt', 'english'], markdown: false }, exec)
const probe = id => (report.probes ?? []).find(row => row.id === id)
ok('report receipt names the config', report.configPath === rcPath && report.error === '', JSON.stringify({ path: report.configPath, error: report.error }))
ok('report lint probe agrees with polish_lint', probe('lint') && probe('lint').findings === lintToolOut.findings.length, JSON.stringify({ probe: probe('lint'), standalone: lintToolOut.findings.length }))
ok('report trace probe agrees with polish_trace (custom buzzwords forwarded)', probe('trace') && probe('trace').score === traceTool.score && probe('trace').findings === traceTool.hotspots.length, JSON.stringify({ probe: probe('trace'), standalone: { score: traceTool.score, hotspots: traceTool.hotspots.length } }))
ok('report gpt probe agrees with polish_gpt (chat switch forwarded)', probe('gpt') && probe('gpt').score === gptToolOut.score, JSON.stringify({ probe: probe('gpt'), standalone: gptToolOut.score }))
ok('report english probe agrees with polish_english (rhythm switch forwarded)', probe('english') && probe('english').score === englishTool.score && probe('english').findings === englishTool.hotspots.length, JSON.stringify({ probe: probe('english'), standalone: { score: englishTool.score, hotspots: englishTool.hotspots.length } }))

const preflight = await find('polish_preflight').execute({ text: REPORT_TEXT, format: 'txt', checks: ['lint', 'trace'], markdown: false }, exec)
const pfLint = (preflight.checks ?? []).find(row => row.id === 'lint')
const pfTrace = (preflight.checks ?? []).find(row => row.id === 'trace')
ok('preflight carries the config receipt', preflight.configPath === rcPath && preflight.error === '', JSON.stringify({ path: preflight.configPath, error: preflight.error }))
ok('preflight lint agrees with polish_lint on the project rules', pfLint && pfLint.stats?.fail === lintToolOut.stats?.findings?.fail && pfLint.stats?.warn === lintToolOut.stats?.findings?.warn && pfLint.stats?.info === lintToolOut.stats?.findings?.info, JSON.stringify({ preflight: pfLint?.stats, standalone: lintToolOut.stats?.findings }))
ok('preflight trace agrees with polish_trace on the project rules', pfTrace && pfTrace.stats?.score === traceTool.score, JSON.stringify({ preflight: pfTrace?.stats, standalone: traceTool.score }))

/* ------------------------------------------------------------------- summary */
if (failed > 0) {
  console.log(`${passed} passed, ${failed} failed`)
  process.exitCode = 1
} else {
  console.log(`${passed} passed`)
}
