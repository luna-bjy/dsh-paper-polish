/**
 * P0 acceptance tests: paragraph guard, maths statics, differentiated routing,
 * formula isolation, and the change diff view. Run with `node test/p0.mjs`.
 */

import { guardUnit, hardReasons, DEFAULT_MIN_RETENTION } from '../lib/guard.js'
import { inspectMath, MATH_FINDING_KINDS } from '../lib/math.js'
import { classifyUnit, routesForUnit, routingTable, UNIT_KINDS } from '../lib/router.js'
import { extractFormulas, splitFormulaSegments, stripFormulas } from '../lib/formula.js'
import { wordDiff, renderUnified, renderInlineHtml, renderSideBySideHtml, diffSummary } from '../lib/diff.js'
import { splitUnits, applyUnits, detectFormat } from '../lib/apply.js'

let passed = 0
let failed = 0

function ok(name, condition, detail) {
  if (condition) {
    passed += 1
    console.log(`ok   ${name}`)
  } else {
    failed += 1
    console.log(`FAIL ${name}${detail === undefined ? '' : ` :: ${detail}`}`)
  }
}

function lossless(value, name) {
  const round = JSON.parse(JSON.stringify(value))
  ok(`${name} is JSON-lossless`, JSON.stringify(round) === JSON.stringify(value))
}

/** A LaTeX sample with display maths, inline maths, and an assumption block. */
const TEX = [
  '\\section{模型建立}',
  '设 $x_i$ 为第 $i$ 个样本的输入，$w_j$ 表示权重。由式(1)代入可得：',
  '',
  '\\begin{equation}\\label{eq:1}',
  'y = \\sum_{i=1}^{n} w_i x_i + b',
  '\\end{equation}',
  '',
  '其中 $b$ 为偏置，学习率 $\\eta$ 取 0.01，温度 298 K，而室温记录为 25 °C，长度分别用 1500 mm 与 2 m 报告。',
  '见式\\eqref{eq:missing}。',
  '',
  '\\section{模型假设}',
  '假设1：数据独立同分布，且噪声服从高斯分布。',
  '',
  '综上所述，本文提出的方法在误差分析中 RMSE 为 0.12，灵敏度检验表明结果稳健。',
].join('\n')

// ---------------------------------------------------------------- P0-4 isolation
const units = splitUnits(TEX, 'tex')
const equationUnit = units.find(unit => unit.text.includes('\\begin{equation}'))
ok('equation environment is a protected unit', equationUnit !== undefined && equationUnit.kind === 'protected',
  equationUnit === undefined ? 'no unit carries the environment' : `kind=${equationUnit.kind}`)

const proseUnits = units.filter(unit => unit.kind === 'prose')
ok('prose units never contain a display formula',
  proseUnits.every(unit => !/\\begin\{(equation|align|gather)/.test(unit.text)))

const rewritten = proseUnits.map(unit => ({ index: unit.index, text: unit.text.replace(/表示/g, '代表') }))
const applied = applyUnits(TEX, 'tex', rewritten)
const equationText = TEX.split('\n').slice(4, 6).join('\n')
ok('applyUnits leaves the equation bytes untouched', applied.text.includes('y = \\sum_{i=1}^{n} w_i x_i + b'))
ok('applyUnits leaves the assumption line untouched', applied.text.includes('假设1：数据独立同分布，且噪声服从高斯分布。'))
ok('applyUnits only rewrites prose units', applied.rejected.length === 0 && applied.log.length === rewritten.length)

const displayOnly = ['$$', 'E = mc^2', '$$'].join('\n')
ok('a paragraph that is only maths is protected', splitUnits(displayOnly, 'tex').every(unit => unit.kind !== 'prose'))
const singleLine = '\\begin{align} a &= b \\end{align}'
ok('single-line align is protected', splitUnits(singleLine, 'tex')[0].kind === 'protected',
  JSON.stringify(splitUnits(singleLine, 'tex').map(unit => unit.kind)))
const typstBlock = ['展示公式：', '', '$', '  f(x) = x^2 + 1', '$'].join('\n')
ok('typst block maths is protected', splitUnits(typstBlock, 'typ').every(unit => unit.kind !== 'prose' || !unit.text.includes('f(x)')))

const wholeDoc = ['\\begin{document}', '正文里有 $x_i$ 与 $y$。', '\\begin{equation}a=b\\end{equation}', '\\end{document}'].join('\n')
ok('a document environment never hides the formulas inside it',
  extractFormulas(wholeDoc, 'tex').length >= 3,
  JSON.stringify(extractFormulas(wholeDoc, 'tex').map(span => span.raw.slice(0, 14))))
ok('the document wrapper itself is not counted as maths', extractFormulas(wholeDoc, 'tex').every(span => !span.raw.includes('\\begin{document}')))
ok('prose inside a document environment stays editable', splitUnits(wholeDoc, 'tex').some(unit => unit.kind === 'prose'))

const spans = extractFormulas(TEX, 'tex')
ok('formula spans carry line numbers and offsets',
  spans.length > 0 && spans.every(span => span.line >= 1 && span.end > span.start && typeof span.raw === 'string'))
ok('stripFormulas keeps the length', stripFormulas(TEX, 'tex').length === TEX.length)
const segs = splitFormulaSegments(TEX, 'tex')
ok('segments alternate prose and formula',
  segs.filter(seg => seg.type === 'formula').length === spans.length
  && segs.filter(seg => seg.type === 'text').every(seg => !/\$[^$]*\$/.test(seg.raw)))

// ----------------------------------------------------------------- P0-1 guard
const clean = guardUnit(TEX, TEX, 'tex', {})
ok('identical text passes the guard', clean.verdict === 'pass' && !clean.flagged, `${clean.verdict} ${clean.flagged}`)

const formulaTampered = TEX.replace('w_i x_i', 'w_i x_i^2')
const tamperedResult = guardUnit(TEX, formulaTampered, 'tex', {})
ok('a changed formula fails the guard', tamperedResult.verdict === 'fail'
  && tamperedResult.reasons.some(row => row.kind === 'formula_drift'))

const assumptionTampered = TEX.replace('数据独立同分布', '数据近似独立')
const assumptionResult = guardUnit(TEX, assumptionTampered, 'tex', {})
ok('a changed model assumption fails the guard', assumptionResult.verdict === 'fail'
  && assumptionResult.reasons.some(row => row.kind === 'assumption_touched'))

const heavy = guardUnit(TEX, '本文用一套新方法重新组织了全部推导过程，与原文用词几乎没有共同之处，也换掉了所有记号与结论表述方式。', 'tex', { minRetention: DEFAULT_MIN_RETENTION })
ok('low retention flags and asks for a retry', heavy.flagged === true && heavy.retry === true, `flagged=${heavy.flagged}`)

const lenient = guardUnit('原来的句子讲的是模型在测试集上的表现，准确率与召回率都有提升。',
  '原句讲的是模型在测试集上的表现，准确率和召回率均提高。', 'tex', { minRetention: 0.95 })
ok('a configurable threshold marks a light edit as flagged', lenient.flagged === true && lenient.retention < 0.95,
  `retention=${lenient.retention}`)

const locked = guardUnit('我们使用 Transformer 编码器进行特征提取。', '我们采用了变换器编码器做特征抽取。', 'txt', { protectedPhrases: ['Transformer'] })
ok('a locked phrase loss fails the guard', locked.verdict === 'fail'
  && locked.reasons.some(row => row.kind === 'locked_phrase_lost'))

const noIsolation = guardUnit(TEX, formulaTampered, 'tex', { formulaIsolation: false })
ok('isolation can be turned off by config', !hardReasons(noIsolation.reasons).some(row => row.kind === 'formula_drift'))

const filler = guardUnit('随着深度学习的不断发展，通过实验使准确率有了显著的提升（达到 91.4%）。',
  '通过实验使准确率提升（达到 91.4%）。', 'md', { minRetention: 0.9 })
ok('cutting catalogued filler is exempted from the retention floor', filler.flagged === false
  && filler.reasons.some(row => row.kind === 'cliche_deletion'), `flagged=${filler.flagged} keep=${filler.keepRatio}`)
const realLoss = guardUnit('我们采集了 1200 组样本并记录温度、湿度与光照强度三项环境变量。',
  '数据处理完成后得到结果。', 'md', { minRetention: 0.9 })
ok('losing real content is still flagged', realLoss.flagged === true && realLoss.retry === true,
  `keep=${realLoss.keepRatio}`)

// ------------------------------------------------------------------ P0-2 math
const report = inspectMath(TEX, { format: 'tex' })
const kinds = report.findings.map(row => row.kind)
ok('maths report verdict is a risk level', ['clean', 'warn', 'risk'].includes(report.verdict), report.verdict)
ok('undefined symbol is reported with a line', kinds.includes('symbol_undefined')
  && report.findings.filter(row => row.kind === 'symbol_undefined').every(row => row.line >= 1))
ok('unit misuse across families is reported', kinds.includes('unit_inconsistent')
  || report.findings.some(row => row.kind === 'unit_unknown'), kinds.join(','))
ok('broken reference is reported', kinds.includes('ref_broken'))
ok('maths findings never carry replacement text',
  report.findings.every(row => row.revised === undefined && row.after === undefined))
ok('symbol census is sorted and bounded',
  report.symbols.every((row, index) => index === 0 || report.symbols[index - 1].count >= row.count))
lossless(report, 'maths report')
ok('empty input is clean', inspectMath('').verdict === 'clean' && inspectMath('').stats.formulas === 0)
ok('prose without maths is clean', inspectMath('这一段只有文字，没有公式。').verdict === 'clean')
ok('finding kinds are declared', Array.isArray(MATH_FINDING_KINDS) && MATH_FINDING_KINDS.includes('symbol_undefined'))

const conflictDoc = [
  '设 $T$ 表示温度，单位为 K。',
  '',
  '此处 $T$ 表示训练轮数，$T=100$。',
  '',
  '公式 $Q = T \\times \\eta$ 成立。',
].join('\n')
const conflict = inspectMath(conflictDoc, { format: 'tex' })
ok('one symbol with two meanings is flagged', conflict.findings.some(row => row.kind === 'symbol_overload'),
  conflict.findings.map(row => row.kind).join(','))

const unbalancedDoc = ['行内 $\\frac{1}{2}$ 正常。', '', '\\begin{equation}', 'a = \\frac{1}{2', '\\end{equation}'].join('\n')
ok('unbalanced braces inside a formula are flagged',
  inspectMath(unbalancedDoc, 'tex' && { format: 'tex' }).findings.some(row => row.kind === 'formula_bracket_unbalanced'))

// --------------------------------------------------------------- P0-3 routing
const classified = {
  derivation: classifyUnit('由式(3)代入并化简，可得 $y=2x$，两边取对数即证毕。', { heading: '模型的求解' }),
  abstract: classifyUnit('综上所述，本文提出了一种新框架，主要贡献包括三点。', { heading: '摘要' }),
  error: classifyUnit('为评估误差，计算 RMSE 与 MAE，并作灵敏度分析与稳健性检验。', { heading: '误差分析' }),
  plain: classifyUnit('图 2 给出了实验装置的外观照片，设备放置在恒温箱内。', { heading: '问题背景' }),
}
ok('derivation paragraphs are recognised', classified.derivation.kind === 'derivation', JSON.stringify(classified.derivation))
ok('abstract and conclusion paragraphs are recognised', classified.abstract.kind === 'abstract_conclusion', classified.abstract.kind)
ok('error-analysis paragraphs are recognised', classified.error.kind === 'error_analysis', classified.error.kind)
ok('ordinary description falls back to description', classified.plain.kind === 'description', classified.plain.kind)
ok('classification is stable across repeats',
  UNIT_KINDS.every(kind => classifyUnit(TEX.split('\n')[1], {}).kind === classifyUnit(TEX.split('\n')[1], {}).kind))
ok('confidence and signals are exposed',
  typeof classified.derivation.confidence === 'number' && Array.isArray(classified.derivation.signals))

const cfg = {
  cloud: { models: [] },
  routing: { derivation: ['strong/reasoner-v1'], error_analysis: ['num/guard-7b'], abstract_conclusion: [], description: [] },
}
ok('routing table resolves presets', routesForUnit('derivation', cfg).routes[0] === 'strong/reasoner-v1')
ok('unconfigured class falls back to auto', routesForUnit('abstract_conclusion', cfg).source === 'auto')
ok('routing table lists every class', routingTable(cfg).length === UNIT_KINDS.length
  && routingTable(cfg).every(row => typeof row.label === 'string'))
const globalCfg = { cloud: { models: ['any/model'] }, routing: {} }
ok('cloud.models wins when a class has no preset', routesForUnit('derivation', globalCfg).source === 'cloud.models')

// ------------------------------------------------------------------ P0-5 diff
const polished = TEX.replace('表示权重', '代表权重')
const diff = wordDiff(TEX, polished, { format: 'tex' })
ok('a one-word edit is detected', diff.stats.tokensAdded >= 1 && diff.stats.tokensRemoved >= 1, JSON.stringify(diff.stats))
ok('the changed formula is isolated and unchanged', diff.stats.formulaChanged === 0 && diff.stats.formulaUnchanged >= 1,
  JSON.stringify({ c: diff.stats.formulaChanged, u: diff.stats.formulaUnchanged }))
ok('formula text never leaks into a word op',
  diff.ops.filter(op => op.type === 'eq' || op.type === 'ins' || op.type === 'del')
    .every(op => !op.text.includes('\\sum_{i=1}')))
ok('similarity stays between 0 and 1', diff.stats.similarity > 0.9 && diff.stats.similarity <= 1, String(diff.stats.similarity))
ok('unchanged text is not marked changed', wordDiff(TEX, TEX, { format: 'tex' }).changed === false)

const changedFormula = TEX.replace('w_i x_i', 'w_i x_i^2')
const mathDiff = wordDiff(TEX, changedFormula, { format: 'tex' })
ok('a changed formula is counted, not word-diffed', mathDiff.stats.formulaChanged >= 1
  && mathDiff.ops.filter(op => op.type === 'ins' || op.type === 'del').every(op => !op.text.includes('x_i^2')))

const unified = renderUnified(TEX, polished, { format: 'tex' })
ok('unified view shows plus and minus lines', /(^|\n)[+-] /.test(unified) && unified.includes('公式·未改动'))
const html = renderInlineHtml('<b>$x_i$</b> 表示权重', '<b>$x_i$</b> 代表权重', { format: 'tex' })
ok('inline html escapes and highlights', html.includes('&lt;b&gt;') && html.includes('<ins>') && html.includes('<del>'))
const side = renderSideBySideHtml(TEX, polished, { format: 'tex' })
ok('side-by-side html keeps two columns and a formula register',
  side.includes('diff-cols') && side.includes('formula-register') && side.includes('未改动'))
const summary = diffSummary(TEX, polished, { format: 'tex' })
ok('summary is one line with stats', summary.text.includes('词') && typeof summary.stats.formulas === 'number')
lossless(diff, 'diff result')
ok('empty inputs do not throw', wordDiff('', '', {}).ops.length >= 0 && diffSummary('', 'x', {}).changed === true)
const big = '句子构造重复测试。'.repeat(3000)
const bigStart = Date.now()
const bigDiff = wordDiff(big, `${big}额外的话。`, { format: 'txt' })
ok('a large input stays fast and bounded', Date.now() - bigStart < 4000 && bigDiff.ops.length < 20,
  `ms=${Date.now() - bigStart} ops=${bigDiff.ops.length}`)

// ----------------------------------------------------------- format detection
ok('format ids resolve from names', detectFormat('paper.tex') === 'tex' && detectFormat('a.typ') === 'typ'
  && detectFormat('README.md') === 'md' && detectFormat('notes.txt') === 'txt')

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
