/**
 * `.polishrc.json` limits & vocabularies for the remaining probes (v1.46):
 * lint.shortSectionWords, template.minSectionWords, rubric.minWordsAbstract,
 * caption.maxWords / minOverlap, the bib limits (minSentenceTopics, pileUp,
 * minWords, window) and the scan AI-diction word lists (words.cliches /
 * words.buzzwords). Library layer first, then the mounted tools, then
 * same-source checks against polish_report / polish_preflight / polish_audit.
 */
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../index.js'
import { lintText } from '../lib/lint.js'
import { captionPrompt } from '../lib/caption.js'
import { checkTemplate } from '../lib/template.js'
import { auditRubric } from '../lib/rubric.js'
import { scan } from '../lib/scan.js'

let passed = 0
let failed = 0
const ok = (name, cond, extra) => {
  if (cond) { passed += 1; return }
  failed += 1
  console.log(`FAIL ${name}${extra ? ` :: ${extra}` : ''}`)
}

/* ------------------------------------------------------------------ fixtures */

// Two sections, 32 Latin words each: over the new 20-word floor, under the default 100.
const NEUTRAL = 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau upsilon phi chi psi omega alpha beta gamma delta epsilon zeta eta theta.'
const LINT_TEX = `\\section{Introduction}\n${NEUTRAL}\n\n\\section{Methods}\n${NEUTRAL}\n`

// Three sections: Abstract 9 chars, Introduction > 60, Methods 3 (sectionWords counts non-space chars).
const TEMPLATE_MD = '# Abstract\n\nToo brief.\n\n# Introduction\n\nThis introduction is long enough to pass every threshold comfortably.\n\n# Methods\n\nHi.\n'
const TEMPLATE_SEQ = [
  { key: 'abstract', title: 'Abstract', patterns: ['^Abstract$'], required: true },
  { key: 'intro', title: 'Introduction', patterns: ['^Introduction$'], required: true },
  { key: 'methods', title: 'Methods', patterns: ['^Methods$'], required: true },
]

const ABSTRACT_TEXT = 'We evaluate 12 models on 3 datasets and report accuracy gains of 4.2 points in every setting tested here.'
const ABSTRACT_LEN = ABSTRACT_TEXT.replace(/\s+/g, '').length // 89 < generic's built-in 120-word floor
const RUBRIC_MD = `# Abstract\n\n${ABSTRACT_TEXT}\n\n# Introduction\n\nPrior work studies the problem from several angles.\n\n# Methods\n\nWe describe the proposed procedure in detail and give its main equations and assumptions for the experiments.\n\n# Results\n\nTable 1 reports accuracy of 91.4 on the benchmark and Table 2 lists latency for the same setting.\n\n# Limitations\n\nOur study covers two datasets and one hardware platform only.\n\n# Conclusion\n\nWe summarize the findings and outline two concrete directions for later work.\n`

const CAPTION_TEXT = '\\textbf{Accuracy by method.} Figure 1 shows accuracy across all tested methods on the benchmark.'
const ECHO_PARTIAL = String.raw`
\section{Results}
Figure~\ref{fig:acc} shows accuracy across methods. The detector is evaluated on COCO with a fixed schedule.
\begin{figure}
\centering
\caption{\textbf{Accuracy across methods.} The detector reaches 91.4 percent on COCO with a shared backbone and a fixed training schedule.}
\label{fig:acc}
\end{figure}
`

const SCAN_DELVE = 'We delve into the evaluation results across several datasets.'
const SCAN_CUSTOM = 'Our zyzzyva pipeline is fast on every benchmark.'
const SCAN_QUUX = 'We quuxify the pipeline before measuring latency.'
const SCAN_ZH_BUILTIN = '综上所述，我们得出结果。'
const SCAN_ZH_CUSTOM = '本研究实现了技术共振的目标。'

const BIB = String.raw`
@article{yolo24, title={YOLOv8-based real-time object detection for autonomous driving}, author={Li, W. and Zhao, Q.}, journal={IEEE Transactions on Intelligent Transportation Systems}, year={2024}}
@article{survey20, title={A survey of deep learning for object detection}, author={Wang, H.}, journal={IEEE TPAMI}, year={2020}}
@article{rain87, title={Precipitation trends in mountain watersheds}, author={Kim, S.}, journal={Water Resources Research}, year={1987}}
`
// 4 topic words (quantum, gravity, waves, oscillate): below the default 5, at the configured 4.
const CTX_TEX = 'Quantum gravity waves oscillate \\cite{rain87}.'
const DENSITY_TEX = [
  '\\section{Introduction}',
  'Recent detectors improve accuracy on several benchmarks \\cite{yolo24,survey20,rain87}. We describe the experimental protocol and the evaluation measures used throughout this paragraph so that the section is long enough to cross the configured floor of forty words without much effort at all.',
  '',
  '\\section{Discussion}',
  'Everything was observed to converge nicely in the experiments described before and the overall behaviour seems consistent across seeds, datasets, and the ablation studies we ran earlier this year, which gives us confidence in the reported numbers for every treatment condition considered here.',
].join('\n')
const CLAIMS_TEX = 'Our method significantly outperforms the baseline. \\cite{yolo24}\nThis dramatically improves accuracy on every dataset we tried.'

/* ------------------------------------------------------------- library layer */

{
  const base = lintText(LINT_TEX)
  ok('lib lint: default flags both short sections', base.findings.some(f => f.id === 'section_short') && base.stats.shortSections === 2, JSON.stringify(base.stats))
  const relaxed = lintText(LINT_TEX, { shortSectionWords: 20 })
  ok('lib lint: shortSectionWords=20 clears the 32-word sections', !relaxed.findings.some(f => f.id === 'section_short') && relaxed.stats.shortSections === 0, JSON.stringify(relaxed.stats))
  const strict = lintText(LINT_TEX, { shortSectionWords: 40 })
  const short = strict.findings.find(f => f.id === 'section_short')
  ok('lib lint: shortSectionWords=40 flags them and names the threshold', short !== undefined && short.message.includes('40 词'), JSON.stringify(short))
}

{
  const over = captionPrompt({ kind: 'figure', maxWords: 100 })
  ok('lib captionPrompt: maxWords override reaches the prompt', over.maxWords === 100 && over.system.includes('under 100 words') && over.system.includes('project limit from .polishrc'), over.system.split('\n').find(l => l.startsWith('Length cap')))
  const house = captionPrompt({ kind: 'table' })
  ok('lib captionPrompt: defaults keep the house contract', house.maxWords === 60 && house.system.includes('under 60 words') && house.system.includes('house limit'), house.system.split('\n').find(l => l.startsWith('Length cap')))
  const bogus = captionPrompt({ kind: 'figure', maxWords: -3 })
  ok('lib captionPrompt: invalid override falls back to the house cap', bogus.maxWords === 80, String(bogus.maxWords))
}

{
  const opts = { template: 'custom', format: 'md', sequence: TEMPLATE_SEQ }
  const emptyTitles = out => out.issues.filter(i => i.kind === 'empty_section').map(i => i.title).sort()
  const base = checkTemplate(TEMPLATE_MD, opts)
  ok('lib template: default floor flags Abstract and Methods', JSON.stringify(emptyTitles(base)) === JSON.stringify(['Abstract', 'Methods']), JSON.stringify(emptyTitles(base)))
  const relaxed = checkTemplate(TEMPLATE_MD, { ...opts, minSectionWords: 5 })
  ok('lib template: minSectionWords=5 keeps only the 3-char Methods empty', JSON.stringify(emptyTitles(relaxed)) === JSON.stringify(['Methods']), JSON.stringify(emptyTitles(relaxed)))
  const abstractIssue = base.issues.find(i => i.kind === 'empty_section' && i.title === 'Abstract')
  const relaxedIssue = relaxed.issues.find(i => i.kind === 'empty_section' && i.title === 'Methods')
  ok('lib template: default detail names the 20-char floor', abstractIssue !== undefined && abstractIssue.detail.includes('阈值 20'), abstractIssue?.detail)
  ok('lib template: detail names the configured floor', relaxedIssue !== undefined && relaxedIssue.detail.includes('阈值 5'), relaxedIssue?.detail)
}

{
  const blockOf = (out, key) => out.blocks.find(b => b.key === key)
  const base = auditRubric(RUBRIC_MD, { template: 'generic', format: 'md' })
  const absBase = blockOf(base, 'abstract')
  ok('lib rubric: abstract under the 120-char default fails', absBase.present === false && absBase.checks.some(c => c.includes('≥120')), JSON.stringify(absBase.checks))
  const low = auditRubric(RUBRIC_MD, { template: 'generic', format: 'md', minWordsAbstract: ABSTRACT_LEN - 5 })
  const absLow = blockOf(low, 'abstract')
  ok('lib rubric: minWordsAbstract below the measured length passes', absLow.present === true, JSON.stringify(absLow.checks))
  ok('lib rubric: score rises when the abstract clears the project floor', low.score > base.score, `${base.score} -> ${low.score}`)
  const high = auditRubric(RUBRIC_MD, { template: 'generic', format: 'md', minWordsAbstract: ABSTRACT_LEN + 5 })
  const absHigh = blockOf(high, 'abstract')
  ok('lib rubric: minWordsAbstract above the measured length fails and names it', absHigh.present === false && absHigh.checks.some(c => c.includes(`≥${ABSTRACT_LEN + 5}`)), JSON.stringify(absHigh.checks))
  ok('lib rubric: other blocks are untouched by the abstract floor', JSON.stringify(blockOf(base, 'refs')) === JSON.stringify(blockOf(low, 'refs')), 'refs block changed')
}

{
  const hasClicheEn = out => out.issues.some(i => i.rule === 'cliche_en')
  const hasClicheZh = out => out.issues.some(i => i.rule === 'cliche_zh')
  ok('lib scan: built-in delve is cliche_en by default', hasClicheEn(scan(SCAN_DELVE)))
  ok('lib scan: unknown project word is ignored by default', !hasClicheEn(scan(SCAN_CUSTOM)))
  const extended = scan(SCAN_CUSTOM, { cliches: { extend: ['zyzzyva'] } })
  const hit = extended.issues.find(i => i.rule === 'cliche_en')
  ok('lib scan: cliches.extend adds a literal project term', hit !== undefined && hit.note.includes('项目词表'), JSON.stringify(hit))
  ok('lib scan: buzzwords.extend adds to the same dictionary', hasClicheEn(scan(SCAN_QUUX, { buzzwords: { extend: ['quuxify'] } })))
  ok('lib scan: project terms are not regexes (dot stays literal)', hasClicheEn(scan('We apply zeta.plus here.', { cliches: { extend: ['zeta.plus'] } })) && !hasClicheEn(scan('We apply zetaXplus here.', { cliches: { extend: ['zeta.plus'] } })))
  ok('lib scan: ASCII project terms get word boundaries', hasClicheEn(scan('AI changes the whole workflow today.', { cliches: { extend: ['AI'] } })) && !hasClicheEn(scan('The rain falls softly again.', { cliches: { extend: ['AI'] } })))
  const zh = scan(SCAN_ZH_CUSTOM, { cliches: { extend: ['技术共振'] } })
  ok('lib scan: CJK project term joins cliche_zh', hasClicheZh(zh) && zh.issues.find(i => i.rule === 'cliche_zh').note.includes('项目词表'), JSON.stringify(zh.issues))
  const replaced = { cliches: { replace: ['zyzzyva'] } }
  ok('lib scan: cliches.replace removes the built-in English table', !hasClicheEn(scan(SCAN_DELVE, replaced)) && !hasClicheZh(scan(SCAN_ZH_BUILTIN, replaced)))
  ok('lib scan: cliches.replace installs the project list instead', hasClicheEn(scan(SCAN_CUSTOM, replaced)))
  const buzzReplaced = { buzzwords: { replace: ['quuxify'] } }
  ok('lib scan: buzzwords.replace also swaps the built-in table', !hasClicheEn(scan(SCAN_DELVE, buzzReplaced)) && hasClicheEn(scan(SCAN_QUUX, buzzReplaced)))
  const both = { cliches: { replace: ['zyzzyva'] }, buzzwords: { replace: ['quuxify'] } }
  ok('lib scan: when both replace, cliches wins', hasClicheEn(scan(SCAN_CUSTOM, both)) && !hasClicheEn(scan(SCAN_QUUX, both)))
  ok('lib scan: extend still applies alongside another slot\'s replace', hasClicheEn(scan(SCAN_QUUX, { cliches: { replace: ['zyzzyva'] }, buzzwords: { extend: ['quuxify'] } })))
  const lossless = scan(SCAN_CUSTOM, { cliches: { extend: ['zyzzyva'] } })
  ok('lib scan: custom-dictionary result stays JSON-lossless', JSON.stringify(lossless) === JSON.stringify(JSON.parse(JSON.stringify(lossless))))
}

/* ----------------------------------------------------------- mounted tools */

const workspace = await mkdtemp(join(tmpdir(), 'paper-polish-rc-tools-'))
const tools = []
const ctx = {
  effect: (fn) => fn(),
  tools: { register: (definition) => { tools.push(definition); return () => {} } },
  systemPrompt: { section: () => () => {} },
  skills: { register: () => () => {} },
  llm: { listProviders: () => [], listModels: async () => [], prepareCall: async () => { throw new Error('stub') } },
  workingDirectory: { async ensure() { return workspace } },
  get: () => undefined,
}
apply(ctx, {})
const find = name => tools.find(tool => tool.name === name)
const exec = { agent: {} }
const rcPath = join(workspace, '.polishrc.json')

/* ---------------------------------------------------------- no-config baseline */

let out = await find('polish_lint').execute({ text: LINT_TEX, format: 'tex' }, exec)
ok('tool lint: no rc = no receipt and the default section_short fires', out.configPath === undefined && (out.findings ?? []).some(f => f.id === 'section_short'), JSON.stringify({ path: out.configPath, ids: out.findings?.map(f => f.id) }))

out = await find('polish_bib').execute({ action: 'context', text: BIB, tex: CTX_TEX }, exec)
ok('tool bib: without rc a 4-topic sentence stays below the default threshold', out.configPath === undefined && out.stats.checked === 0 && (out.findings ?? []).length === 0, JSON.stringify(out.stats))

/* -------------------------------------------------------------------- with rc */

const RC_FULL = {
  limits: {
    shortSectionWords: 20,
    minSectionWords: 5,
    minWordsAbstract: ABSTRACT_LEN - 5,
    maxWords: 8,
    minOverlap: 0.8,
    minSentenceTopics: 4,
    pileUp: 3,
    minWords: 40,
    window: 0,
  },
  words: {
    cliches: { extend: ['zyzzyva', '技术共振'] },
    buzzwords: { extend: ['quuxify'] },
  },
  unknownThing: 1,
}
await writeFile(rcPath, JSON.stringify(RC_FULL))

/* lint */
const lintOut = await find('polish_lint').execute({ text: LINT_TEX, format: 'tex' }, exec)
ok('tool lint: rc shortSectionWords=20 clears section_short', !(lintOut.findings ?? []).some(f => f.id === 'section_short') && lintOut.stats.shortSections === 0, JSON.stringify(lintOut.stats))
ok('tool lint: receipt names the config and surfaces unknown keys', lintOut.configPath === rcPath && lintOut.ignoredKeys?.includes('unknownThing') && Array.isArray(lintOut.configWarnings), JSON.stringify({ path: lintOut.configPath, ignored: lintOut.ignoredKeys }))
const lintArg = await find('polish_lint').execute({ text: LINT_TEX, format: 'tex', shortSectionWords: 40 }, exec)
const lintArgHit = (lintArg.findings ?? []).find(f => f.id === 'section_short')
ok('tool lint: explicit shortSectionWords beats rc and names the threshold', lintArgHit !== undefined && lintArgHit.message.includes('40 词'), JSON.stringify(lintArgHit))

/* template */
const tplOut = await find('polish_template').execute({ text: TEMPLATE_MD, format: 'md', sections: TEMPLATE_SEQ }, exec)
ok('tool template: rc minSectionWords=5 leaves only Methods empty', JSON.stringify(tplOut.issues.filter(i => i.kind === 'empty_section').map(i => i.title)) === JSON.stringify(['Methods']) && tplOut.configPath === rcPath, JSON.stringify(tplOut.issues))
const tplArg = await find('polish_template').execute({ text: TEMPLATE_MD, format: 'md', sections: TEMPLATE_SEQ, minSectionWords: 20 }, exec)
ok('tool template: explicit minSectionWords beats rc', tplArg.issues.filter(i => i.kind === 'empty_section').length === 2, JSON.stringify(tplArg.issues))

/* rubric */
const rubOut = await find('polish_rubric').execute({ text: RUBRIC_MD, template: 'generic', format: 'md', withMath: false }, exec)
const rubAbstract = rubOut.blocks.find(b => b.key === 'abstract')
ok('tool rubric: rc minWordsAbstract passes the abstract', rubAbstract.present === true && rubOut.configPath === rcPath, JSON.stringify(rubAbstract.checks))
const rubArg = await find('polish_rubric').execute({ text: RUBRIC_MD, template: 'generic', format: 'md', withMath: false, minWordsAbstract: ABSTRACT_LEN + 5 }, exec)
const rubArgAbstract = rubArg.blocks.find(b => b.key === 'abstract')
ok('tool rubric: explicit minWordsAbstract beats rc', rubArgAbstract.present === false && rubArgAbstract.checks.some(c => c.includes(`≥${ABSTRACT_LEN + 5}`)), JSON.stringify(rubArgAbstract.checks))

/* caption */
const capOut = await find('polish_caption').execute({ action: 'lint', kind: 'figure', caption: CAPTION_TEXT }, exec)
ok('tool caption: rc maxWords=8 caps the lint and flags too_long', capOut.stats.maxWords === 8 && (capOut.findings ?? []).some(f => f.id === 'too_long') && capOut.configPath === rcPath, JSON.stringify({ stats: capOut.stats, ids: capOut.findings?.map(f => f.id) }))
const capArg = await find('polish_caption').execute({ action: 'lint', kind: 'figure', caption: CAPTION_TEXT, maxWords: 80 }, exec)
ok('tool caption: explicit maxWords beats rc', capArg.stats.maxWords === 80 && !(capArg.findings ?? []).some(f => f.id === 'too_long'), JSON.stringify(capArg.stats))
const capDraft = await find('polish_caption').execute({ action: 'draft', kind: 'figure', subject: 'Accuracy by method', xLabel: 'method', yLabel: 'accuracy', text: 'Accuracy rises across methods on the benchmark.' }, exec)
ok('tool caption: the draft prompt carries the rc cap and the receipt', capDraft.prompt?.system?.includes('under 8 words') && capDraft.configPath === rcPath, JSON.stringify({ status: capDraft.status, cap: capDraft.prompt?.system?.split('\n').find(l => l.startsWith('Length cap')) }))

/* caption echo */
const echoOut = await find('polish_caption').execute({ action: 'echo', text: ECHO_PARTIAL }, exec)
ok('tool caption echo: rc minOverlap=0.8 flags the partial overlap', (echoOut.findings ?? []).some(f => f.id === 'caption_term_drift') && echoOut.configPath === rcPath, JSON.stringify(echoOut.findings))
const echoArg = await find('polish_caption').execute({ action: 'echo', text: ECHO_PARTIAL, minOverlap: 0.2 }, exec)
ok('tool caption echo: explicit minOverlap beats rc', !(echoArg.findings ?? []).some(f => f.id === 'caption_term_drift'), JSON.stringify(echoArg.findings))

/* bib */
const bibCtx = await find('polish_bib').execute({ action: 'context', text: BIB, tex: CTX_TEX }, exec)
ok('tool bib context: rc minSentenceTopics=4 starts checking the 4-topic sentence', bibCtx.stats.checked === 1 && (bibCtx.findings ?? []).some(f => f.id === 'cite_context_mismatch') && bibCtx.configPath === rcPath, JSON.stringify(bibCtx.stats))
const bibCtxArg = await find('polish_bib').execute({ action: 'context', text: BIB, tex: CTX_TEX, minSentenceTopics: 5 }, exec)
ok('tool bib context: explicit minSentenceTopics beats rc', bibCtxArg.stats.checked === 0 && (bibCtxArg.findings ?? []).length === 0, JSON.stringify(bibCtxArg.stats))

const bibDen = await find('polish_bib').execute({ action: 'density', text: BIB, tex: DENSITY_TEX }, exec)
const denIds = (bibDen.findings ?? []).map(f => f.id)
ok('tool bib density: rc pileUp=3 flags the 3-key paragraph', denIds.includes('cite_pileup'), JSON.stringify(denIds))
ok('tool bib density: rc minWords=40 flags the citation-free Discussion', denIds.includes('section_no_cite'), JSON.stringify(denIds))
ok('tool bib density: receipt is present', bibDen.configPath === rcPath, String(bibDen.configPath))
const bibDenArg = await find('polish_bib').execute({ action: 'density', text: BIB, tex: DENSITY_TEX, pileUp: 10 }, exec)
ok('tool bib density: explicit pileUp beats rc', !(bibDenArg.findings ?? []).some(f => f.id === 'cite_pileup'), JSON.stringify((bibDenArg.findings ?? []).map(f => f.id)))

const bibClaims = await find('polish_bib').execute({ action: 'claims', text: BIB, tex: CLAIMS_TEX }, exec)
ok('tool bib claims: rc window=0 counts only same-sentence citations', bibClaims.stats.uncovered === 2 && bibClaims.stats.covered === 0 && bibClaims.configPath === rcPath, JSON.stringify(bibClaims.stats))
const bibClaimsArg = await find('polish_bib').execute({ action: 'claims', text: BIB, tex: CLAIMS_TEX, window: 1 }, exec)
ok('tool bib claims: explicit window beats rc', bibClaimsArg.stats.uncovered === 1 && bibClaimsArg.stats.covered === 1, JSON.stringify(bibClaimsArg.stats))

/* scan */
const scanOut = await find('polish_scan').execute({ text: SCAN_CUSTOM }, exec)
ok('tool scan: rc words.cliches.extend flags the project term', (scanOut.issues ?? []).some(i => i.rule === 'cliche_en' && i.note.includes('项目词表')) && scanOut.configPath === rcPath, JSON.stringify(scanOut.issues))
const scanBuiltin = await find('polish_scan').execute({ text: SCAN_DELVE }, exec)
ok('tool scan: built-in word still fires beside the extend list', (scanBuiltin.issues ?? []).some(i => i.rule === 'cliche_en' && i.note.includes('delve')), JSON.stringify(scanBuiltin.issues))
const scanQuux = await find('polish_scan').execute({ text: SCAN_QUUX }, exec)
ok('tool scan: rc words.buzzwords.extend reaches the scanner', (scanQuux.issues ?? []).some(i => i.rule === 'cliche_en' && i.note.includes('quuxify')), JSON.stringify(scanQuux.issues))
const scanZh = await find('polish_scan').execute({ text: SCAN_ZH_CUSTOM }, exec)
ok('tool scan: CJK project term reaches cliche_zh', (scanZh.issues ?? []).some(i => i.rule === 'cliche_zh' && i.note.includes('项目词表')), JSON.stringify(scanZh.issues))

/* ------------------------------------------- replace semantics through the tool */
await writeFile(rcPath, JSON.stringify({ words: { cliches: { replace: ['zyzzyva'] } } }))
const scanReplaced = await find('polish_scan').execute({ text: SCAN_DELVE }, exec)
ok('tool scan: cliches.replace suppresses the built-in word', !(scanReplaced.issues ?? []).some(i => i.rule === 'cliche_en') && scanReplaced.configPath === rcPath, JSON.stringify(scanReplaced.issues))
const scanReplacedHit = await find('polish_scan').execute({ text: SCAN_CUSTOM }, exec)
ok('tool scan: cliches.replace flags the project word', (scanReplacedHit.issues ?? []).some(i => i.rule === 'cliche_en'), JSON.stringify(scanReplacedHit.issues))

/* ----------------------------------------- same-source report / preflight / audit */
await writeFile(rcPath, JSON.stringify(RC_FULL))

const reportLint = await find('polish_report').execute({ text: LINT_TEX, format: 'tex', checks: ['lint'], markdown: false }, exec)
const lintProbe = (reportLint.probes ?? []).find(p => p.id === 'lint')
ok('report lint probe agrees with polish_lint under rc', lintProbe !== undefined && lintProbe.findings === lintOut.findings.length && reportLint.configPath === rcPath, JSON.stringify({ probe: lintProbe, standalone: lintOut.findings.length }))

const tplCumcm = await find('polish_template').execute({ text: TEMPLATE_MD, format: 'md', template: 'cumcm' }, exec)
const reportTpl = await find('polish_report').execute({ text: TEMPLATE_MD, format: 'md', template: 'cumcm', checks: ['template'], markdown: false }, exec)
const tplProbe = (reportTpl.probes ?? []).find(p => p.id === 'template')
ok('report template probe agrees with polish_template under rc', tplProbe !== undefined && tplProbe.findings === tplCumcm.issues.length, JSON.stringify({ probe: tplProbe, standalone: tplCumcm.issues.length }))

const reportRubric = await find('polish_report').execute({ text: RUBRIC_MD, format: 'md', template: 'generic', checks: ['rubric'], markdown: false }, exec)
const rubricProbe = (reportRubric.probes ?? []).find(p => p.id === 'rubric')
ok('report rubric probe agrees with polish_rubric under rc', rubricProbe !== undefined && rubricProbe.findings === rubOut.missing.length, JSON.stringify({ probe: rubricProbe, standalone: rubOut.missing.length }))

const reportCaption = await find('polish_report').execute({ text: ECHO_PARTIAL, checks: ['caption'], markdown: false }, exec)
const captionProbe = (reportCaption.probes ?? []).find(p => p.id === 'caption')
ok('report caption probe uses the rc minOverlap like polish_caption echo', captionProbe !== undefined && captionProbe.findings === echoOut.findings.length && echoOut.findings.some(f => f.id === 'caption_term_drift'), JSON.stringify({ probe: captionProbe, standalone: echoOut.findings.length }))

const scanOut2 = await find('polish_scan').execute({ text: SCAN_CUSTOM }, exec)
const reportScan = await find('polish_report').execute({ text: SCAN_CUSTOM, checks: ['scan'], markdown: false }, exec)
const scanProbe = (reportScan.probes ?? []).find(p => p.id === 'scan')
ok('report scan probe uses the rc word lists like polish_scan', scanProbe !== undefined && scanProbe.findings === scanOut2.issues.length && scanProbe.findings >= 1, JSON.stringify({ probe: scanProbe, standalone: scanOut2.issues.length }))

const lintRubricMd = await find('polish_lint').execute({ text: RUBRIC_MD, format: 'md' }, exec)
const rubCumcm = await find('polish_rubric').execute({ text: RUBRIC_MD, template: 'cumcm', format: 'md', withMath: false }, exec)
ok('cumcm rubric abstract passes through rc minWordsAbstract', rubCumcm.blocks.find(b => b.key === 'abstract').present === true, JSON.stringify(rubCumcm.blocks.find(b => b.key === 'abstract').checks))

const preflight = await find('polish_preflight').execute({ text: RUBRIC_MD, format: 'md', template: 'cumcm', checks: ['lint', 'template', 'rubric'], markdown: false }, exec)
const pfCheck = id => (preflight.checks ?? []).find(c => c.id === id)
ok('preflight carries the rc receipt', preflight.configPath === rcPath, String(preflight.configPath))
ok('preflight lint gate agrees with polish_lint under rc', JSON.stringify(pfCheck('lint')?.stats) === JSON.stringify(lintRubricMd.stats.findings), JSON.stringify({ pf: pfCheck('lint')?.stats, lint: lintRubricMd.stats.findings }))
ok('preflight template gate agrees with polish_template under rc', pfCheck('template')?.stats?.issues === tplCumcm.issues.length && pfCheck('template')?.stats?.missing === tplCumcm.missing.length, JSON.stringify({ pf: pfCheck('template')?.stats, standalone: tplCumcm.stats }))
ok('preflight rubric gate agrees with polish_rubric under rc', pfCheck('rubric')?.stats?.score === rubCumcm.score, JSON.stringify({ pf: pfCheck('rubric')?.stats, standalone: rubCumcm.score }))

const audit = await find('polish_audit').execute({ text: RUBRIC_MD, format: 'md', template: 'cumcm', includeScans: true, markdown: false }, exec)
ok('audit reads the rc limits too (rubric score matches standalone)', audit.ok === true && audit.stats?.rubricScore === rubCumcm.score, JSON.stringify({ audit: audit.stats?.rubricScore, standalone: rubCumcm.score, error: audit.error }))
ok('audit lint verdict matches the rc-driven polish_lint', audit.stats?.lintVerdict === lintRubricMd.verdict, JSON.stringify({ audit: audit.stats?.lintVerdict, standalone: lintRubricMd.verdict }))

/* ------------------------------------------- clamp + invalid limit warnings */
await writeFile(rcPath, JSON.stringify({ limits: { minOverlap: 4 } }))
const echoClamped = await find('polish_caption').execute({ action: 'echo', text: ECHO_PARTIAL }, exec)
ok('limits.minOverlap > 1 is clamped to 1 with a warning', echoClamped.configPath === rcPath && Array.isArray(echoClamped.configWarnings) && echoClamped.configWarnings.some(w => w.key === 'limits.minOverlap' && w.used === '1'), JSON.stringify(echoClamped.configWarnings))

/* ------------------------------------------------------------------- summary */
if (failed > 0) {
  console.log(`${passed} passed, ${failed} failed`)
  process.exitCode = 1
} else {
  console.log(`${passed} passed`)
}
