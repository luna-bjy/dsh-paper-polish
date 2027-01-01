/**
 * Competition scoring-point scanner.
 *
 * A math-modelling paper is graded against a fixed checklist: assumptions that can
 * be checked, a model that is actually built, a solver that is named, sensitivity
 * and robustness tests, an error analysis, and honest strengths and weaknesses.
 * Missing items cost points long before language does, so this module reads the
 * manuscript and reports what is absent, where the evidence was found, and what to
 * add — a to-do list, never a rewrite.
 * @module
 */

import { detectFormat, splitUnits } from './apply.js'
import { extractFormulas } from './formula.js'

/** Template profiles: required blocks, with weights and search hints. */
export const RUBRIC_TEMPLATES = {
  cumcm: {
    label: '全国大学生数学建模竞赛（国赛）',
    blocks: [
      { key: 'abstract', label: '摘要', weight: 12, headings: ['摘要', 'abstract'], hints: ['问题', '方法', '结果', '结论', '关键词'], needNumbers: true, minWords: 150, required: true },
      { key: 'restate', label: '问题重述与分析', weight: 6, headings: ['重述', '分析', '背景', '问题提出'], hints: ['问题一', '问题 1', '针对问题'], required: false },
      { key: 'assumptions', label: '模型假设', weight: 10, headings: ['假设'], hints: ['假设', '假定', '不失一般性'], minItems: 3, required: true },
      { key: 'notation', label: '符号说明', weight: 6, headings: ['符号', '记号', 'notation'], hints: ['符号', '含义', '单位'], required: false },
      { key: 'model', label: '模型建立（含公式）', weight: 14, headings: ['模型建立', '模型的建立', '建模'], hints: ['目标函数', '约束', '模型', '设'], needFormulas: 2, required: true },
      { key: 'solver', label: '求解方法与算法', weight: 12, headings: ['求解', '算法', '模型求解', '计算方法'], hints: ['matlab', 'python', 'lingo', 'spss', '遗传算法', '模拟退火', '粒子群', '线性规划', '整数规划', '插值', '回归', '梯度', '蒙特卡洛', '动态规划', 'api', '求解器'], required: true },
      { key: 'results', label: '结果分析与图表', weight: 10, headings: ['结果', '分析', '实证', '计算结果'], hints: ['表', '图', '如', '显示', '结果'], needNumbers: true, required: true },
      { key: 'sensitivity', label: '灵敏度分析', weight: 9, headings: ['灵敏度', '敏感性'], hints: ['灵敏度', '敏感', '扰动', '参数', '变化幅度', 'sensitivity'], required: true },
      { key: 'robustness', label: '稳健性/模型检验', weight: 7, headings: ['检验', '稳健', '鲁棒', '模型检验'], hints: ['稳健', '鲁棒', '交叉验证', '重抽样', '误差', '显著性', '对比'], required: true },
      { key: 'error', label: '误差分析', weight: 6, headings: ['误差'], hints: ['误差', '残差', '偏差', 'rmse', 'mae', '相对误差', '置信区间'], required: true },
      { key: 'evaluate', label: '模型评价（优缺点）', weight: 8, headings: ['评价', '优缺点', '优缺', '不足'], hints: ['优点', '缺点', '局限', '优势', '不足'], needBothSides: true, required: true },
      { key: 'improve', label: '改进方向与推广', weight: 4, headings: ['改进', '推广', '展望', '不足'], hints: ['改进', '推广', '后续', '扩展', '未来'], required: false },
      { key: 'refs', label: '参考文献', weight: 4, headings: ['参考文献', 'reference'], hints: [], minItems: 5, required: true },
      { key: 'appendix', label: '附录与源程序', weight: 4, headings: ['附录', '源程序', '代码', 'appendix'], hints: ['代码', '程序', 'source', '```'], required: false },
    ],
  },
  mcm: {
    label: '美赛 MCM/ICM',
    blocks: [
      { key: 'abstract', label: 'Summary Sheet', weight: 14, headings: ['summary', '摘要'], hints: ['problem', 'approach', 'result', 'conclusion'], needNumbers: true, minWords: 180, required: true },
      { key: 'restate', label: 'Introduction / Restatement', weight: 6, headings: ['introduction', 'background'], hints: ['we', 'problem'], required: true },
      { key: 'assumptions', label: 'Assumptions', weight: 10, headings: ['assumption'], hints: ['assume', 'assumption', 'we suppose'], minItems: 3, required: true },
      { key: 'notation', label: 'Notation', weight: 5, headings: ['notation', 'symbols'], hints: ['symbol', 'definition', 'unit'], required: false },
      { key: 'model', label: 'Model Development', weight: 14, headings: ['model', 'formulation', 'development'], hints: ['objective', 'constraint', 'model'], needFormulas: 2, required: true },
      { key: 'solver', label: 'Solution / Algorithm', weight: 12, headings: ['solution', 'algorithm', 'implement'], hints: ['python', 'matlab', 'gradient', 'regression', 'simulation', 'linear program', 'genetic', 'annealing'], required: true },
      { key: 'results', label: 'Results & Figures', weight: 10, headings: ['result', 'table', 'figure'], hints: ['table', 'figure', 'fig.', 'shows'], needNumbers: true, required: true },
      { key: 'sensitivity', label: 'Sensitivity Analysis', weight: 9, headings: ['sensitivity'], hints: ['sensitivity', 'perturb', 'parameter'], required: true },
      { key: 'robustness', label: 'Model Checking / Robustness', weight: 7, headings: ['robust', 'strength', 'check', 'validation'], hints: ['robust', 'cross-validation', 'error'], required: true },
      { key: 'error', label: 'Error Analysis', weight: 6, headings: ['error'], hints: ['error', 'residual', 'rmse', 'confidence'], required: true },
      { key: 'evaluate', label: 'Strengths & Weaknesses', weight: 8, headings: ['strength', 'weakness', 'evaluation'], hints: ['strength', 'weakness', 'limitation'], needBothSides: true, required: true },
      { key: 'improve', label: 'Future Work', weight: 4, headings: ['future', 'extensions', 'improvement'], hints: ['future', 'extend', 'improve'], required: false },
      { key: 'refs', label: 'References', weight: 5, headings: ['reference'], hints: [], minItems: 5, required: true },
    ],
  },
  generic: {
    label: '通用研究论文',
    blocks: [
      { key: 'abstract', label: '摘要', weight: 14, headings: ['摘要', 'abstract'], hints: ['method', 'result'], needNumbers: true, minWords: 120, required: true },
      { key: 'restate', label: '引言 / 相关工作', weight: 10, headings: ['引言', '相关工作', 'introduction', 'related'], hints: ['研究现状', 'however', 'gap'], required: true },
      { key: 'assumptions', label: '前提与假设', weight: 8, headings: ['假设', 'assumption', 'setting'], hints: ['假设', 'assume'], required: false },
      { key: 'model', label: '方法 / 模型', weight: 16, headings: ['方法', '模型', 'method', 'approach'], hints: ['proposed', 'framework'], needFormulas: 1, required: true },
      { key: 'solver', label: '实验设置', weight: 12, headings: ['实验', '数据', 'experiment', 'dataset', 'setup'], hints: ['baseline', 'dataset', '指标', 'metric'], required: true },
      { key: 'results', label: '结果', weight: 14, headings: ['结果', 'results'], hints: ['table', '表'], needNumbers: true, required: true },
      { key: 'robustness', label: '消融与稳健性', weight: 8, headings: ['消融', 'ablation', 'robust'], hints: ['ablation', 'robust', 'significance'], required: false },
      { key: 'error', label: '误差与局限', weight: 8, headings: ['误差', '局限', 'limitation', 'error'], hints: ['limitation', '误差', 'bias'], required: true },
      { key: 'evaluate', label: '讨论', weight: 6, headings: ['讨论', 'discussion'], hints: ['discuss', 'implication'], required: false },
      { key: 'improve', label: '结论与展望', weight: 6, headings: ['结论', 'conclusion', 'future'], hints: ['conclusion', 'future'], required: true },
      { key: 'refs', label: '参考文献', weight: 10, headings: ['参考文献', 'reference'], hints: [], minItems: 8, required: true },
    ],
  },
}

/** Template ids for the tool schema. */
export const RUBRIC_IDS = Object.keys(RUBRIC_TEMPLATES)

/**
 * Audit a manuscript against a competition rubric.
 * @param {string} text - full paper text.
 * @param {{ template?: string, format?: string, mathReport?: object, minWordsAbstract?: number }} [options] - profile, optional maths findings, and a project floor for the abstract block (overrides the profile's own length requirement).
 * @returns {{ score: number, template: string, templateLabel: string, blocks: object[], missing: object[], todos: string[], stats: object, note: string }} the checklist.
 */
export function auditRubric(text, options = {}) {
  const source = String(text ?? '')
  const abstractFloor = Number(options.minWordsAbstract)
  const minWordsAbstract = Number.isFinite(abstractFloor) && abstractFloor > 0 ? Math.trunc(abstractFloor) : null
  const templateId = Object.hasOwn(RUBRIC_TEMPLATES, options.template) ? options.template : 'cumcm'
  const template = RUBRIC_TEMPLATES[templateId]
  const format = options.format ?? detectFormat(templateId === 'mcm' ? 'paper.tex' : 'paper.tex')
  const units = splitUnits(source, format)
  const headings = units.filter(unit => unit.kind === 'heading')
  const lower = source.toLowerCase()
  const formulaCount = extractFormulas(source, format).length
  const blocks = []
  let earned = 0
  let total = 0

  // Blocks without a matched section fall back to the whole manuscript. Lowercase
  // it once (`lower` above), split its evidence sentences once, and only scan its
  // numbers for blocks that actually ask for numeric results.
  let wholeSentences
  for (const block of template.blocks) {
    total += block.weight
    const hit = matchHeading(headings, block.headings)
    const sectionText = hit !== undefined ? sectionBody(units, hit.index) : ''
    const fallback = sectionText === ''
    const haystack = fallback ? lower : sectionText.toLowerCase()
    const matched = block.hints.filter(hint => haystack.includes(String(hint).toLowerCase()))
    const items = countItems(fallback ? source : sectionText, block)
    const evidenceText = fallback ? source : sectionText
    if (fallback && wholeSentences === undefined) wholeSentences = evidenceSentences(source)
    const evidence = firstEvidence(fallback ? wholeSentences : evidenceSentences(sectionText), block, hit?.line ?? 1)
    const checks = []
    let ok = hit !== undefined || matched.length >= 2
    if (block.needNumbers) {
      const numbers = evidenceText.match(/\d+(?:\.\d+)?/g) ?? []
      if (numbers.length < 2) { ok = false; checks.push('缺少可核验的数值结果') }
    }
    if (block.needFormulas !== undefined && formulaCount < block.needFormulas) { ok = false; checks.push(`公式仅 ${formulaCount} 处，需 ≥${block.needFormulas}`) }
    if (block.minItems !== undefined && items < block.minItems) { ok = false; checks.push(`只找到 ${items} 条，需 ≥${block.minItems}`) }
    const minWords = block.key === 'abstract' && minWordsAbstract !== null ? minWordsAbstract : block.minWords
    if (minWords !== undefined && cleanLen(sectionText) < minWords) { ok = false; checks.push(`正文仅 ${cleanLen(sectionText)} 字，建议 ≥${minWords}`) }
    if (block.needBothSides) {
      const both = hasBothSides(haystack, block)
      if (!both) { ok = false; checks.push('优点与缺点必须都写，缺一侧就是未评') }
    }
    if (!ok && checks.length === 0) {
      checks.push(hit === undefined
        ? '全文既没有该章节标题，也没有相关关键词'
        : '章节标题在，但内容不足以支撑该评分点')
    }
    const row = {
      key: block.key,
      label: block.label,
      weight: block.weight,
      required: block.required === true,
      present: ok,
      partial: ok === false && (hit !== undefined || matched.length > 0),
      items,
      line: hit?.line ?? 0,
      matched: matched.slice(0, 6),
      ...(evidence ? { evidence } : {}),
      checks,
    }
    blocks.push(row)
    if (ok) earned += block.weight
  }

  const missing = blocks.filter(row => !row.present)
  const todos = missing.map(row => `${row.required ? '【必补】' : '【建议】'}${row.label}${row.line ? `（行 ${row.line}）` : '（未找到章节）'}：${row.checks.join('；') || '全文未见相关内容'}`)

  // Maths risk is folded in so one report answers both questions.
  const mathIssues = Number.isFinite(Number(options.mathReport?.stats?.undefinedSymbols))
    ? Number(options.mathReport.stats.undefinedSymbols) : 0
  const mathRisk = Number(options.mathReport?.stats?.conflicts ?? 0) + Number(options.mathReport?.stats?.refIssues ?? 0)
  if (mathIssues > 0 || mathRisk > 0) {
    todos.push(`【符号】未定义符号 ${mathIssues} 处、记号冲突/断链 ${mathRisk} 处：交给 polish_math 逐条核对（不自动改公式）`)
  }

  const score = total === 0 ? 0 : Math.round((earned / total) * 100)
  return {
    score,
    template: templateId,
    templateLabel: template.label,
    blocks,
    missing: missing.map(row => ({ key: row.key, label: row.label, required: row.required, line: row.line, checks: row.checks, evidence: row.evidence })),
    todos,
    stats: {
      headings: headings.length,
      formulas: formulaCount,
      references: countReferences(source),
      figures: countGroup(source, /\\begin\{figure\}|!\[|图\s*\d|表\s*\d|fig(?:ure)?\.?\s*\d|table\s*\d/gi),
      words: cleanLen(source),
      requiredMissing: missing.filter(row => row.required).length,
    },
    note: score >= 85
      ? '评分点基本齐备，重点转向语言与图表可读性。'
      : score >= 65
        ? '主干完整，但缺少评审要看的检验类章节。'
        : '结构缺口较大，先补章节再润色语言。',
  }
}

/** Find a heading unit whose title matches any of the candidate words. */
function matchHeading(headings, candidates) {
  for (const heading of headings) {
    const title = `${heading.heading ?? ''} ${heading.text ?? ''}`.toLowerCase()
    if (candidates.some(word => title.includes(String(word).toLowerCase()))) return heading
  }
  return undefined
}

/** Collect the units that follow a heading until the next heading. */
function sectionBody(units, headingIndex) {
  const out = []
  let started = false
  for (const unit of units) {
    if (unit.index === headingIndex) { started = true; continue }
    if (!started) continue
    if (unit.kind === 'heading') break
    out.push(unit.text)
  }
  return out.join('\n')
}

/** Count list-ish or numbered items inside a section. */
function countItems(text, block) {
  const source = String(text ?? '')
  if (block.key === 'refs') return countReferences(source)
  const numbered = source.match(/^\s*(?:\d+[.、)]|[（(]\d+[)）]|[•\-*]\s)/gm) ?? []
  const assumed = source.match(/假设\s*[一二三四五六七八九十\d]+|\bassumption\s*\d+/gi) ?? []
  return Math.max(numbered.length, assumed.length)
}

/** Reference count from bibitems, numbered entries, or a reference list. */
function countReferences(source) {
  const bibitems = (String(source).match(/\\bibitem(?:\[[^\]]*\])?\s*\{[^}]*\}/g) ?? []).length
  const bracketed = (String(source).match(/^\s*\[\d+\]/gm) ?? []).length
  const typst = (String(source).match(/^\s*\+\s*[A-Z][^\n]{6,}\(\d{4}\)/gm) ?? []).length
  return Math.max(bibitems, bracketed, typst)
}

/** Generic occurrence counter. */
function countGroup(source, pattern) {
  return (String(source).match(pattern) ?? []).length
}

/** Strengths and weaknesses must both appear. */
function hasBothSides(haystack, block) {
  const good = ['优点', '优势', 'strength', 'advantage', 'well-suited', '高效']
  const bad = ['缺点', '不足', '局限', 'weakness', 'limitation', 'drawback', 'disadvantage']
  return good.some(word => haystack.includes(word)) && bad.some(word => haystack.includes(word))
}

/** Sentences long enough to serve as evidence excerpts. */
function evidenceSentences(text) {
  return String(text).split(/(?<=[。！？.])\s+|\n+/).map(part => part.trim()).filter(part => part.length > 10)
}

/** First sentence that looks like real evidence for the block. */
function firstEvidence(sentences, block, line) {
  const probe = block.hints[0] ?? block.label
  const hit = sentences.find(part => part.toLowerCase().includes(String(probe).toLowerCase())) ?? sentences[0] ?? ''
  const clipped = hit.replace(/\s+/g, ' ').slice(0, 70)
  return clipped.length > 0 ? `${line > 0 ? `行 ${line} ` : ''}${clipped}` : ''
}

/** Length ignoring whitespace. */
function cleanLen(value) {
  return String(value ?? '').replace(/\s+/g, '').length
}
