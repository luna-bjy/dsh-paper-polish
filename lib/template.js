/**
 * Structural template check.
 *
 * Competitions and journals expect a specific chapter skeleton in a specific order,
 * with continuous numbering. A paper that puts 结论 before 灵敏度分析, or jumps from
 * section 3 to section 5, loses points before a single sentence is read. This module
 * loads a template (国赛 / 美赛 / electronic journal, or a caller-supplied outline),
 * extracts the real heading tree, and reports what is missing, out of order,
 * duplicated, unnumbered, or empty. It never reorders or renames anything.
 * @module
 */

import { detectFormat, splitUnits } from './apply.js'

/** Built-in templates. */
export const TEMPLATES = {
  cumcm: {
    label: '全国大学生数学建模竞赛论文',
    sequence: [
      { key: 'abstract', title: '摘要', patterns: ['^摘\\s*要$'], required: true, first: true },
      { key: 'keywords', title: '关键词', patterns: ['关\\s*键?\\s*词', '关键字'], required: false },
      { key: 'problem', title: '问题重述', patterns: ['问题重述', '重述', '问题背景'], required: true },
      { key: 'analysis', title: '问题分析', patterns: ['问题分析', '题意分析'], required: true },
      { key: 'assumptions', title: '模型假设', patterns: ['模型假设', '^假\\s*设'], required: true },
      { key: 'notation', title: '符号说明', patterns: ['符号说明', '符号约定', '记号'], required: false },
      { key: 'model', title: '模型建立与求解', patterns: ['模型建立', '模型的建立', '建模'], required: true },
      { key: 'solve', title: '求解（各问分节）', patterns: ['模型求解', '求解', '算法实现'], required: false },
      { key: 'results', title: '结果分析', patterns: ['结果分析', '结果', '分析'], required: true },
      { key: 'sensitivity', title: '灵敏度分析', patterns: ['灵敏度', '敏感性'], required: true },
      { key: 'evaluate', title: '模型评价与推广', patterns: ['模型评价', '优缺点', '模型检验', '评价', '推广'], required: true },
      { key: 'conclusion', title: '结论', patterns: ['^结\\s*论', '总\\s*结'], required: false },
      { key: 'refs', title: '参考文献', patterns: ['参考文献'], required: true },
      { key: 'appendix', title: '附录', patterns: ['附\\s*录', '源程序'], required: true },
    ],
  },
  mcm: {
    label: '美赛 MCM/ICM',
    sequence: [
      { key: 'summary', title: 'Summary Sheet', patterns: ['summary'], required: true, first: true },
      { key: 'intro', title: 'Introduction', patterns: ['introduction', 'background'], required: true },
      { key: 'restatement', title: 'Restatement', patterns: ['restatement', 'restate'], required: false },
      { key: 'assumptions', title: 'Assumptions', patterns: ['assumption'], required: true },
      { key: 'notation', title: 'Notation', patterns: ['notation', 'symbols'], required: false },
      { key: 'approach', title: 'Approach / Model', patterns: ['approach', 'model development', 'formulation'], required: true },
      { key: 'solution', title: 'Solution', patterns: ['solution', 'algorithm'], required: false },
      { key: 'results', title: 'Results', patterns: ['result'], required: true },
      { key: 'sensitivity', title: 'Sensitivity', patterns: ['sensitivity'], required: true },
      { key: 'strengths', title: 'Strengths & Weaknesses', patterns: ['strength', 'weakness'], required: true },
      { key: 'conclusion', title: 'Conclusion', patterns: ['conclusion'], required: true },
      { key: 'refs', title: 'References', patterns: ['reference'], required: true },
      { key: 'appendix', title: 'Appendix', patterns: ['appendix'], required: false },
    ],
  },
  journal: {
    label: '期刊研究论文（IMRaD）',
    sequence: [
      { key: 'abstract', title: 'Abstract', patterns: ['^摘\\s*要$', 'abstract'], required: true, first: true },
      { key: 'keywords', title: 'Keywords', patterns: ['关键词', 'keyword'], required: true },
      { key: 'intro', title: 'Introduction', patterns: ['引言', 'introduction', '绪论'], required: true },
      { key: 'related', title: 'Related Work', patterns: ['相关工作', 'related work', '研究现状'], required: false },
      { key: 'methods', title: 'Methods', patterns: ['方法', 'method', 'materials'], required: true },
      { key: 'results', title: 'Results', patterns: ['结果', 'result'], required: true },
      { key: 'discussion', title: 'Discussion', patterns: ['讨论', 'discussion'], required: true },
      { key: 'limitations', title: 'Limitations', patterns: ['局限', 'limitation'], required: false },
      { key: 'conclusion', title: 'Conclusion', patterns: ['结论', 'conclusion'], required: true },
      // Most journals expect an Acknowledgements section but allow it to be absent
      // or empty. It is an optional slot so `.polishrc` can require it (or tolerate
      // it being empty) without inventing a private template for every venue.
      { key: 'acknowledgements', title: 'Acknowledgements', patterns: ['致\\s*谢', 'acknowledg'], required: false },
      { key: 'refs', title: 'References', patterns: ['参考文献', 'reference'], required: true },
    ],
  },
}

/** Template ids for the tool schema. */
export const TEMPLATE_IDS = Object.keys(TEMPLATES)

/** CJK and arabic numbering prefixes. */
const NUMBER_PREFIX = /^\s*(?:第\s*)?([0-9]+(?:[.．][0-9]+){0,3}|[一二三四五六七八九十]+)(?:\s*[章节部分\.、．)）]|\s+|$)/

/**
 * Validate a manuscript against a structural template.
 * @param {string} text - full source.
 * @param {{ template?: string, format?: string, sequence?: object[], minSectionWords?: number, require?: Record<string, boolean>, tolerateEmpty?: Record<string, boolean> | string[] }} [options] - profile, a custom expected outline, or the section-length floor below which a section counts as empty (default 20). `require` promotes/demotes a template slot (or appends a new literal-named required slot); `tolerateEmpty` exempts a slot from `empty_section`.
 * @returns {{ verdict: string, template: string, templateLabel: string, stats: object, outline: object[], issues: object[], missing: object[], note: string }} the report.
 */
export function checkTemplate(text, options = {}) {
  const source = String(text ?? '')
  const format = options.format ?? detectFormat('paper.tex')
  const id = Object.hasOwn(TEMPLATES, options.template) ? options.template : 'cumcm'
  const template = TEMPLATES[id]
  const floor = Number(options.minSectionWords)
  const minSectionWords = Number.isFinite(floor) && floor > 0 ? Math.floor(floor) : 20
  // Work on a copy: `require`/`tolerateEmpty` must never mutate the shared template.
  const expected = Array.isArray(options.sequence) && options.sequence.length > 0
    ? options.sequence.map(row => ({ key: String(row.key ?? row.title ?? 'custom'), title: String(row.title ?? row.key ?? '自定义'), patterns: Array.isArray(row.patterns) ? row.patterns : [String(row.title ?? row.key ?? '')], required: row.required !== false, first: row.first === true }))
    : template.sequence.map(row => ({ ...row, patterns: [...row.patterns] }))

  // `require`: { slotKey: true|false }. Existing slots are promoted or demoted;
  // an unknown name with `true` becomes a new required slot matched literally.
  // Project-added slots are "flexible": they take part in presence and emptiness
  // checks but never in order comparisons, because `.polishrc` cannot know where
  // a venue places a section it added on its own.
  const flexible = new Set()
  for (const [name, flag] of flagEntries(options.require)) {
    const hit = expected.find(entry => entry.key.toLowerCase() === name.toLowerCase())
    if (hit !== undefined) { hit.required = flag; continue }
    if (!flag) continue
    expected.push({ key: name, title: name, patterns: [escapeRegExp(name)], required: true, first: false })
    flexible.add(name)
  }
  // `tolerateEmpty`: { slotKey: true } or an array of slot keys; matching ignores
  // case and also accepts the slot's display title.
  const tolerated = new Set(flagEntries(options.tolerateEmpty).filter(([, flag]) => flag).map(([name]) => name.toLowerCase()))

  if (source.trim().length === 0) {
    return { verdict: 'empty', template: id, templateLabel: template.label, stats: { headings: 0, expected: expected.length }, outline: [], issues: [], missing: [], note: '没有内容可检查。' }
  }

  const units = splitUnits(source, format)
  const headings = units.filter(unit => unit.kind === 'heading')
  const matched = new Map()
  const outline = []
  const issues = []

  headings.forEach((heading, index) => {
    const title = cleanTitle(heading.text)
    const number = NUMBER_PREFIX.test(title) ? title.match(NUMBER_PREFIX)[1] : null
    const level = headingLevel(heading.text, format)
    const key = pickSlot(title, expected, matched)
    const words = sectionWords(units, heading.index)
    // `words` must travel with the matched slot: the empty_section check below
    // reads hit.words, and without it the check compared undefined < 20 (false)
    // and never fired. The outline row and the matched row share the count.
    if (key !== undefined) matched.set(key.key, { index, heading, title, line: lineOf(units, heading.index), words })
    outline.push({
      order: index + 1,
      line: lineOf(units, heading.index),
      level,
      title,
      ...(number === null ? {} : { number }),
      templateKey: key === undefined ? null : key.key,
      templateTitle: key === undefined ? null : key.title,
      status: key === undefined ? 'off-template' : matched.get(key.key)?.index === index ? 'matched' : 'duplicate',
      words,
    })
  })

  // Presence and order.
  const seenOrder = [...matched.entries()].map(([key, row]) => ({ key, ...row })).sort((a, b) => a.index - b.index)
  for (let i = 1; i < seenOrder.length; i++) {
    if (flexible.has(seenOrder[i - 1].key) || flexible.has(seenOrder[i].key)) continue
    const prev = expected.findIndex(entry => entry.key === seenOrder[i - 1].key)
    const curr = expected.findIndex(entry => entry.key === seenOrder[i].key)
    if (prev < 0 || curr < 0 || curr >= prev) continue
    issues.push({
      kind: 'section_out_of_order', severity: 'medium', line: seenOrder[i].line, title: seenOrder[i].title,
      detail: `「${seenOrder[i].title}」排在「${seenOrder[i - 1].title}」之后，但模板要求它更靠前（模板第 ${curr + 1} 位，后者第 ${prev + 1} 位）`,
      fix: '调整章节顺序以匹配模板，或在 custom sequence 里声明本项目的实际顺序',
    })
  }
  expected.forEach((entry, position) => {
    const hit = matched.get(entry.key)
    if (hit === undefined) {
      if (entry.required) {
        issues.push({
          kind: 'section_missing', severity: 'high', line: 0, where: '全文', title: entry.title,
          detail: `模板要求「${entry.title}」章节，但未找到对应标题`,
          fix: `补一个「${entry.title}」小节（模板位置第 ${position + 1}）`,
        })
      }
      return
    }
    if (entry.first && hit.index > 3) {
      issues.push({ kind: 'section_position', severity: 'medium', line: hit.line, title: entry.title, detail: `「${entry.title}」应在文稿开头`, fix: '把它移到题目之后、正文之前' })
    }
    const toleratedEmpty = tolerated.has(String(entry.key).toLowerCase())
      || tolerated.has(String(entry.title).toLowerCase())
      || tolerated.has(String(hit.title ?? '').toLowerCase())
    if (hit.words < minSectionWords && !toleratedEmpty) {
      issues.push({ kind: 'empty_section', severity: hit.words === 0 ? 'high' : 'low', line: hit.line, title: entry.title, detail: `「${entry.title}」正文只有 ${hit.words} 字（阈值 ${minSectionWords}）`, fix: '补齐该节内容或删掉空标题' })
    }
  })

  // Duplicates, numbering continuity, and level skips.
  const byTitle = new Map()
  outline.forEach(row => {
    const key = row.title.toLowerCase()
    const list = byTitle.get(key) ?? []
    list.push(row)
    byTitle.set(key, list)
  })
  for (const list of byTitle.values()) {
    if (list.length > 1) {
      issues.push({ kind: 'section_duplicate', severity: 'medium', line: list[1].line, title: list[0].title, detail: `标题「${list[0].title}」出现 ${list.length} 次（行 ${list.map(row => row.line).join('、')}）`, fix: '合并重复章节或改标题' })
    }
  }
  const numbers = outline.filter(row => row.number !== undefined && !row.number.includes('.') && !/[一二三四五六七八九十]/.test(row.number))
    .map(row => ({ line: row.line, title: row.title, value: Number(row.number) }))
    .filter(row => Number.isFinite(row.value))
  for (let i = 1; i < numbers.length; i++) {
    if (numbers[i].value === numbers[i - 1].value) {
      issues.push({ kind: 'number_duplicate', severity: 'medium', line: numbers[i].line, title: numbers[i].title, detail: `第 ${numbers[i].value} 节出现两次`, fix: '重排章节编号' })
    } else if (numbers[i].value > numbers[i - 1].value + 1) {
      const gap = range(numbers[i - 1].value + 1, numbers[i].value - 1)
      issues.push({ kind: 'heading_gap', severity: 'high', line: numbers[i].line, title: numbers[i].title, detail: `章节编号从 ${numbers[i - 1].value} 跳到 ${numbers[i].value}，缺 ${gap.join('、')}`, fix: '补上缺的章节，或重排编号使引用不断裂' })
    }
  }
  for (let i = 1; i < outline.length; i++) {
    if (outline[i].level - outline[i - 1].level >= 2) {
      issues.push({ kind: 'level_skip', severity: 'low', line: outline[i].line, title: outline[i].title, detail: `标题层级从 ${outline[i - 1].level} 跳到 ${outline[i].level}`, fix: '中间补一级标题，或降级当前标题' })
    }
  }
  if (outline.length > 0 && numbers.length === 0 && expected.length > 4) {
    issues.push({ kind: 'unnumbered', severity: 'low', line: outline[0].line, title: '', detail: '全文标题没有编号（模板按编号顺序校验）', fix: '给章节加编号（1 引言 / 2 …），或使用 custom sequence 关闭该项' })
  }

  const high = issues.filter(row => row.severity === 'high').length
  const missing = expected.filter(entry => entry.required && !matched.has(entry.key)).map(entry => ({ key: entry.key, title: entry.title, position: expected.indexOf(entry) + 1 }))
  const verdict = high > 0 ? 'risk' : issues.length > 0 ? 'warn' : 'pass'
  return {
    verdict,
    template: id,
    templateLabel: Array.isArray(options.sequence) ? '自定义结构' : template.label,
    stats: {
      headings: outline.length,
      expected: expected.length,
      matched: matched.size,
      requiredMissing: missing.length,
      offTemplate: outline.filter(row => row.templateKey === null).length,
      high,
    },
    outline,
    issues: issues.sort((a, b) => rank(b.severity) - rank(a.severity) || a.line - b.line),
    missing,
    note: verdict === 'pass'
      ? '章节结构与模板一致。'
      : verdict === 'warn'
        ? '结构基本可用，但有顺序或完整性问题需要确认。'
        : '结构与模板差距较大，先补章节再润色。',
  }
}

/**
 * Pick the template slot a heading belongs to. The most specific pattern wins, and
 * a slot is only ever filled once, so a generic keyword cannot swallow the outline.
 * @param {string} title - cleaned heading text.
 * @param {object[]} expected - slot list.
 * @param {Map<string, object>} used - already filled slots.
 * @returns {object|null} the chosen slot, or null when the heading is off-template.
 */
function pickSlot(title, expected, used) {
  let best = null
  let bestScore = 0
  for (const entry of expected) {
    if (used.has(entry.key)) continue
    for (const pattern of entry.patterns) {
      let re
      try {
        re = new RegExp(pattern, 'i')
      } catch {
        continue
      }
      if (!re.test(title)) continue
      const literal = String(pattern).replace(/\\[sSwWdDb.^$*+?()[\]|{}]/g, '').replace(/\s+/g, '')
      const score = literal.length + (re.test(title.replace(/\s+/g, '')) ? 1 : 0)
      if (score > bestScore) {
        best = entry
        bestScore = score
      }
    }
  }
  return best === null ? undefined : best
}

/** Strip markup and numbering noise from a heading line. */
function cleanTitle(text) {
  return String(text).replace(/^\s*(?:[#=]+\s*|\\(?:section|subsection|subsubsection|chapter|part|title)\*?(?:\[[^\]]*\])?\s*\{?)/, '')
    .replace(/[{}]/g, '').replace(/\s+/g, ' ').trim().slice(0, 70)
}

/** Heading depth for the source format. */
function headingLevel(text, format) {
  const line = String(text)
  if (format === 'typ') return (line.match(/^\s*(=+)\s/) ?? ['', '=']) [1].length
  if (format === 'md') return (line.match(/^\s*(#+)\s/) ?? ['', '#'])[1].length
  const cmd = line.match(/\\(part|chapter|section|subsection|subsubsection|paragraph)/)
  if (cmd === null) return 1
  return { part: 0, chapter: 1, section: 1, subsection: 2, subsubsection: 3, paragraph: 4 }[cmd[1]] ?? 1
}

/** Approximate line number of a unit index. */
function lineOf(units, index) {
  let line = 1
  for (const unit of units) {
    if (unit.index === index) return line
    line += String(unit.text).split('\n').length
  }
  return line
}

/** Word count of the body that follows a heading. */
function sectionWords(units, headingIndex) {
  let total = 0
  let started = false
  for (const unit of units) {
    if (unit.index === headingIndex) { started = true; continue }
    if (!started) continue
    if (unit.kind === 'heading') break
    total += String(unit.text).replace(/\s+/g, '').length
  }
  return total
}

function range(from, to) {
  const out = []
  for (let value = from; value <= to; value++) out.push(value)
  return out
}

function rank(severity) {
  return severity === 'high' ? 2 : severity === 'medium' ? 1 : 0
}

/** Normalise a `{ name: boolean }` / `string[]` option into `[name, flag]` pairs. */
function flagEntries(value) {
  const out = []
  if (Array.isArray(value)) {
    for (const item of value) if (typeof item === 'string' && item.trim().length > 0) out.push([item.trim(), true])
    return out
  }
  if (value === null || typeof value !== 'object') return out
  for (const [name, flag] of Object.entries(value)) {
    if (typeof flag === 'boolean' && name.trim().length > 0) out.push([name.trim(), flag])
  }
  return out
}

/** Escape a literal name so a project-supplied slot cannot act as a regex. */
function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
