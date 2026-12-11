/**
 * Academic replacement dictionary and per-section sentence skeletons. The
 * dictionary is the same data the scanner uses, exposed as a lookup so the model
 * never has to recall substitutions under pressure.
 * @module
 */

import { maskProtected, splitSentences, excerpt } from './text.js'
import {
  EN_CLICHE, EN_COLLOQUIAL, EN_WEAK, EN_HEDGES, EN_VAGUE,
  ZH_CLICHE, ZH_COLLOQUIAL, ZH_WEAK, EN_CONNECTIVES, ZH_CONNECTIVES,
} from './rules.js'

/** Flattened dictionary with family, language, and display label. */
export const ENTRIES = [
  ...decorate(EN_CLICHE, 'cliche', 'en'),
  ...decorate(EN_COLLOQUIAL, 'colloquial', 'en'),
  ...decorate(EN_WEAK, 'nominalization', 'en'),
  ...decorate(EN_HEDGES, 'hedge', 'en'),
  ...decorate(EN_VAGUE, 'vague', 'en'),
  ...decorate(ZH_CLICHE, 'cliche', 'zh'),
  ...decorate(ZH_COLLOQUIAL, 'colloquial', 'zh'),
  ...decorate(ZH_WEAK, 'nominalization', 'zh'),
]

/** Section skeletons: the phrasing patterns reviewers expect. */
export const TEMPLATES = {
  abstract: {
    en: ['We study <problem> under <assumptions>.', 'We propose <method>, which <mechanism>.', 'On <dataset>, <method> improves <metric> by <value> over <baseline>.'],
    zh: ['针对<问题>，提出<方法>。', '<方法>通过<机制>实现<目标>。', '在<数据集>上，<指标>较<基线>提升<数值>。'],
  },
  introduction: {
    en: ['<field> requires <capability>, yet <limitation> remains unresolved.', 'Existing approaches <what they do>, but they <weakness> because <reason>.', 'This paper makes three contributions: (1) …; (2) …; (3) …'],
    zh: ['<领域>需要<能力>，但<不足>尚未解决。', '现有方法<做法>，但因<原因>导致<缺陷>。', '本文主要贡献包括：(1)…；(2)…；(3)…'],
  },
  methods: {
    en: ['Inputs are <data>, and outputs are <quantity>.', 'Let <symbol> denote <meaning>; then <relation>.', 'Training uses <optimizer>, <schedule>, and <hyper-parameters> listed in Table <n>.'],
    zh: ['输入为<数据>，输出为<量>。', '记<符号>表示<含义>，则<关系式>。', '训练采用<优化器>与<调度>，超参数见表<n>。'],
  },
  results: {
    en: ['<method> reaches <value> on <split>, a <delta> change against <baseline>.', 'The gain holds across <k> seeds (mean±sd in Table <n>).', 'Ablation shows <component> contributes <delta>.'],
    zh: ['<方法>在<划分>上达到<数值>，较<基线><增减> <幅度>。', '该结果在<k>个随机种子下一致（均值±标准差见表<n>）。', '消融实验表明<部件>带来<幅度>增益。'],
  },
  discussion: {
    en: ['These results indicate <interpretation>, though <caveat>.', 'A plausible explanation is <mechanism>; an alternative is <rival>.', 'Limitations: <scope>, <data coverage>, and <assumption>.'],
    zh: ['结果表明<解释>，但受<条件>限制。', '一个可能的解释是<机制>；另一种解释是<竞争假设>。', '本工作局限：<范围>、<数据覆盖>与<假设>。'],
  },
  conclusion: {
    en: ['We presented <method> for <task>, achieving <result>.', 'Future work will extend <axis> and test <scope>.'],
    zh: ['本文提出<方法>用于<任务>，实验得到<结果>。', '后续工作将扩展<方向>并检验<范围>。'],
  },
  rebuttal: {
    en: ['We thank the reviewer for <point>.', 'Regarding <concern>: <clarification>. We added <evidence> in revision §<section>.', 'We agree that <limitation>; we now state it in §<section> rather than claim <overclaim>.'],
    zh: ['感谢审稿人指出<意见>。', '关于<问题>：<说明>。修改稿已在 §<章节> 补充<证据>。', '我们同意<局限>，已在 §<章节> 明确表述，不再作<过强主张>。'],
  },
}

/**
 * Answer a dictionary request.
 * @param {{ query?: string, text?: string, domain?: string, lang?: string, limit?: number }} input - tool arguments.
 * @returns {{ matches: object[], hits: object[], categories: object, templates: object[], note: string }} lookup or scan result.
 */
export function vocabulary(input = {}) {
  const limit = Number.isFinite(input.limit) && input.limit > 0 ? Math.floor(input.limit) : 12
  const lang = normaliseLang(input.lang)
  const out = { matches: [], hits: [], categories: {}, templates: [], note: '' }

  if (typeof input.text === 'string' && input.text.trim().length > 0) {
    const { text } = maskProtected(input.text)
    const sentences = splitSentences(text)
    for (const entry of ENTRIES) {
      if (lang !== 'all' && entry.lang !== lang) continue
      entry.re.lastIndex = 0
      const found = []
      for (const sentence of sentences) {
        sentence.text.replace(entry.re, (hit) => { found.push({ sentence: sentence.index, hit: hit.trim() }); return hit })
        entry.re.lastIndex = 0
      }
      if (found.length === 0) continue
      out.categories[entry.family] = (out.categories[entry.family] ?? 0) + found.length
      if (out.hits.length < limit) {
        out.hits.push({
          from: entry.label,
          family: entry.family,
          lang: entry.lang,
          count: found.length,
          where: found.slice(0, 6).map(item => `句${item.sentence}:${excerpt(item.hit, 28)}`).join(' '),
          to: entry.to,
          ...(entry.note ? { note: entry.note } : {}),
        })
      }
    }
    out.hits.sort((a, b) => b.count - a.count)
    out.note = out.hits.length === 0
      ? '该文本未命中内置词库；重点检查衔接、时态与量化表述。'
      : `命中 ${out.hits.length} 类（截至上限 ${limit}），按出现次数排序。`
  }

  const query = typeof input.query === 'string' ? input.query.trim().toLowerCase() : ''
  if (query.length > 0) {
    for (const entry of ENTRIES) {
      if (lang !== 'all' && entry.lang !== lang) continue
      if (!entry.keys.some(key => key.includes(query) || (query.length > 3 && key.length > 3 && query.includes(key)))
        && !entry.note.toLowerCase().includes(query)
        && !entry.to.some(item => item.toLowerCase().includes(query))) continue
      out.matches.push({ from: entry.label, to: entry.to, family: entry.family, lang: entry.lang, ...(entry.note ? { note: entry.note } : {}) })
      if (out.matches.length >= limit) break
    }
    out.note = out.matches.length === 0
      ? `词库中没有「${input.query}」；给出原文片段可用 text 模式定位。`
      : `返回 ${out.matches.length} 条候选。`
  }

  const domain = typeof input.domain === 'string' ? input.domain.trim().toLowerCase() : ''
  if (domain.length > 0 && TEMPLATES[domain] !== undefined) {
    const primary = lang === 'en' ? 'en' : 'zh'
    const secondary = primary === 'zh' ? 'en' : 'zh'
    const first = TEMPLATES[domain][primary]
    out.templates = [...first.map(text => ({ text, lang: primary })), ...TEMPLATES[domain][secondary].map(text => ({ text, lang: secondary }))]
      .slice(0, 9)
      .map((entry, index) => ({ id: index + 1, lang: entry.lang, text: entry.text }))
  } else if (domain.length > 0) {
    out.note = `${out.note} 未知章节「${input.domain}」，可选：${Object.keys(TEMPLATES).join('/')}。`.trim()
  }

  if (out.matches.length === 0 && out.hits.length === 0 && out.templates.length === 0) {
    out.note = `至少提供 query、text、domain 之一。当前词库 ${ENTRIES.length} 条，章节 ${Object.keys(TEMPLATES).join('/')}。`
  }
  return out
}

/** Attach compiled regex, family, language, and a human-readable label. */
function decorate(list, family, lang) {
  const out = []
  for (const entry of list) {
    try {
      const label = prettify(entry.pattern)
      out.push({ ...entry, family, lang, re: new RegExp(entry.pattern, 'giu'), label, keys: lookupKeys(label) })
    } catch {
      // A malformed row must not take the whole dictionary down.
    }
  }
  return out
}

/** Split an alternation on its top-level pipes only. */
function topLevelParts(pattern) {
  const parts = []
  let depth = 0
  let buffer = ''
  for (const char of pattern) {
    if (char === '(' || char === '[') depth++
    if (char === ')' || char === ']') depth--
    if (char === '|' && depth === 0) {
      parts.push(buffer)
      buffer = ''
      continue
    }
    buffer += char
  }
  parts.push(buffer)
  return parts.filter(part => part.trim().length > 0)
}

/** Clean one alternation branch into display text. */
function cleanBranch(branch) {
  return branch
    .replace(/\(\?[^:][^)]*\)/g, '')
    .replace(/\\b/g, '')
    .replace(/\(\?:/g, '(')
    .replace(/\[([^\]]*)\]/g, (_match, inner) => {
      if (inner.startsWith('^') || inner.length > 6) return '…'
      return [...new Set(inner.split(''))].join('/')
    })
    .replace(/\{[^}]*\}/g, '')
    .replace(/\\([.*+?^${}()|[\]\\/])/g, '$1')
    .replace(/\\s/g, ' ')
    .replace(/[?*+]/g, '')
    .replace(/(?<![A-Za-z])\.(?![A-Za-z])/g, '…')
    .replace(/\|/g, '/')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Turn a regex source into a displayable phrase. */
function prettify(pattern) {
  return topLevelParts(pattern).map(cleanBranch).join(' | ')
}

/**
 * Expand a display label into the literal strings an author would type:
 * `leverag(e | es | ed | ing)` yields `leverage`, `leveraging`, …
 * @param {string} label - display label produced by {@link prettify}.
 * @returns {string[]} lowercased lookup keys of at least two characters.
 */
function lookupKeys(label) {
  const out = new Set()
  for (const branch of label.split(' | ')) {
    let list = [branch]
    for (const group of [...branch.matchAll(/\(([^()]*)\)/g)]) {
      const options = group[1].split('/').map(option => option.trim()).filter(Boolean)
      const next = []
      for (const item of list) {
        for (const option of options) next.push(item.replace(group[0], option))
        next.push(item.replace(group[0], ''))
      }
      list = next.slice(0, 64)
    }
    for (const item of list) {
      const key = item.replace(/[()…]/g, '').replace(/\s+/g, ' ').trim().toLowerCase()
      if (key.length >= 2 && !key.includes('|')) out.add(key)
    }
  }
  return [...out]
}

/** Clamp the language selector. */
function normaliseLang(value) {
  return value === 'en' || value === 'zh' ? value : 'all'
}

/** Exported for the tool description. */
export const DOMAINS = Object.keys(TEMPLATES)
