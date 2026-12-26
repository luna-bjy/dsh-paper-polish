/**
 * In-place manuscript editing for text formats (LaTeX / Typst / Markdown / plain).
 *
 * The design goal is that commands, formulas, labels, and citations come back
 * byte-identical. Every prose unit is masked down to plain words before a model
 * sees it, and the returned text is only accepted if all placeholders are back in
 * place; anything else is rejected and left untouched. Originals are never
 * overwritten: results land in a sibling `.polished` file plus a review report.
 * @module
 */

import { stripFormulas } from './formula.js'

/** Per-format parsing rules. */
const FORMATS = {
  tex: {
    aliases: ['latex', 'tex'],
    heading: /^\s*\\(?:part|chapter|section|subsection|subsubsection|paragraph|title|author|date|thanks)\b/,
    protectedEnvironments: /^(verbatim|lstlisting|minted|table|tabular\w*|figure|equation|align\w*|gather\w*|multiline|displaymath|algorithm|algorithmic|listing|minted|tikzpicture|thebibliography|abstract)$/,
    inline: [
      [/\$\$[\s\S]{0,4000}?\$\$/g, 'math'],
      [/\\\[[\s\S]{0,4000}?\\\]/g, 'math'],
      [/\\\([\s\S]{0,2000}?\\\)/g, 'math'],
      [/\$(?:[^$\\\n]|\\.){1,600}\$/g, 'math'],
      [/\\begin\{[^{}]+\}(?:[\s\S]{0,4000}?\\end\{[^{}]+\})?/g, 'env'],
      [/\\[A-Za-z@]+\*?(?:\s*\[[^\]\n]{0,300}\})?(?:\s*\{(?:[^{}]|\{[^{}]*\})*\})?/g, 'command'],
      [/~|\^/g, 'script'],
    ],
    comment: /^[ \t]*%/,
  },
  typ: {
    aliases: ['typst'],
    heading: /^\s*(=\s|==\s|===\s)/,
    protectedEnvironments: /^(block|table|figure|equation|raw)$/,
    inline: [
      [/(?<![\\$])\$[^$\n]{1,600}\$/g, 'math'],
      [/#[A-Za-z_][A-Za-z0-9_]*(?:\s*\([^)]{0,600}\)|\s*<[^>\n]{1,120}>)/g, 'function'],
      [/@[A-Za-z0-9_:.-]+/g, 'cite'],
      [/<[A-Za-z][A-Za-z0-9:._-]*>/g, 'label'],
    ],
    comment: /^\s*\/\//,
  },
  md: {
    aliases: ['markdown', 'md'],
    heading: /^#{1,6}\s/,
    protectedEnvironments: /^$/,
    inline: [
      [/```[\s\S]{0,20000}?```/g, 'code'],
      [/`[^`\n]{1,300}`/g, 'code'],
      [/!\[[^\]\n]{0,300}\]\([^)\n]{1,600}\)/g, 'image'],
      [/\[([^\]\n]{0,300})\]\(([^)\n]{1,600})\)/g, 'link'],
      [/<[^>\n]{1,200}>/g, 'html'],
      [/\$\$[\s\S]{0,4000}?\$\$|\$[^$\n]{1,400}\$/g, 'math'],
      [/^[ \t]*>.*$/gm, 'quote'],
    ],
    comment: /^\s*<!--/,
  },
  txt: {
    aliases: ['text', 'txt'],
    // Plain text has no heading syntax, so this must never match — not even an empty
    // line. `/^(?![\s\S])/` reads as "nothing at all" but actually matches the empty
    // string, which turned every blank line into a heading and then dropped it, fusing
    // paragraphs in the rebuilt file. `(?!)` fails on the empty lookahead itself.
    heading: /(?!)/,
    protectedEnvironments: /^$/,
    inline: [],
    comment: /^\s*#(?![\u4e00-\u9fff])/,
  },
}

/**
 * Resolve a format id from a filename or explicit name.
 * @param {string} name - file path or format id.
 * @returns {string} one of tex/typ/md/txt.
 */
export function detectFormat(name) {
  const key = String(name ?? '').toLowerCase().trim()
  for (const [id, rules] of Object.entries(FORMATS)) {
    if (id === key || key.endsWith(`.${id}`) || rules.aliases.includes(key.replace(/^\./, ''))) return id
  }
  if (/\.(tex|ltx|bib)$/.test(key)) return 'tex'
  if (/\.typ$/.test(key)) return 'typ'
  if (/\.(md|markdown|mdx)$/.test(key)) return 'md'
  return 'txt'
}

/**
 * Split a manuscript into prose units that may be rewritten and protected units
 * that must not be touched.
 * @param {string} source - full file text.
 * @param {string} format - id from {@link detectFormat}.
 * @returns {Array<{ kind: string, text: string, index: number, heading?: string }>} ordered units.
 */
export function splitUnits(source, format) {
  const rules = FORMATS[format] ?? FORMATS.txt
  const display = displayRules(format)
  const units = []
  const lines = String(source ?? '').split('\n')
  let buffer = []
  let envOpen = null
  let fence = false
  let mathBlock = false

  const push = (kind, text, heading) => {
    if (text.trim().length === 0 && kind !== 'blank') return
    units.push(heading === undefined ? { kind, text, index: units.length + 1 } : { kind, text, index: units.length + 1, heading })
  }
  const flush = () => {
    if (buffer.length === 0) return
    push(classify(buffer.join('\n'), rules, format), buffer.join('\n'))
    buffer = []
  }

  for (const line of lines) {
    if (envOpen !== null) {
      buffer.push(line)
      if (line.includes(`\\end{${envOpen}}`)) {
        push('protected', buffer.join('\n'), envOpen)
        buffer = []
        envOpen = null
      }
      continue
    }
    if (fence) {
      buffer.push(line)
      if (/^\s*```/.test(line)) {
        push('protected', buffer.join('\n'))
        buffer = []
        fence = false
      }
      continue
    }
    if (mathBlock) {
      buffer.push(line)
      if (display.closed(line)) {
        push('protected', buffer.join('\n'))
        buffer = []
        mathBlock = false
      }
      continue
    }
    if (/^\s*```/.test(line) && format !== 'txt') {
      flush()
      buffer = [line]
      fence = true
      continue
    }
    if (format !== 'txt' && display.start(line)) {
      flush()
      if (display.selfContained(line)) {
        push('protected', line)
        continue
      }
      buffer = [line]
      mathBlock = true
      continue
    }
    if (/^\s*\|.*\|\s*$/.test(line) && format !== 'txt') {
      flush()
      push('protected', line)
      continue
    }
    if (rules.comment.test(line)) {
      flush()
      push('protected', line)
      continue
    }
    if (rules.heading.test(line)) {
      flush()
      push('heading', line, line.replace(/^[#=\s\\]+/, '').replace(/^\{?[\w]*\}?/, '').trim().slice(0, 80) || undefined)
      continue
    }
    const open = line.match(/\\begin\{([^{}]+)\}/)
    if (open !== null && rules.protectedEnvironments.test(open[1])) {
      flush()
      if (line.includes(`\\end{${open[1]}}`)) {
        push('protected', line, open[1])
        continue
      }
      buffer = [line]
      envOpen = open[1]
      continue
    }
    if (line.trim() === '') {
      flush()
      push('blank', line)
      continue
    }
    buffer.push(line)
  }
  flush()
  if (envOpen !== null || fence || mathBlock) push('protected', buffer.join('\n'))
  return units
}

/**
 * Display-math detection per format: where a block formula starts, whether one
 * line already closes it, and what marks the closing line.
 * @param {string} format - format id.
 * @returns {{ start: (line: string) => boolean, selfContained: (line: string) => boolean, closed: (line: string) => boolean }} the predicates.
 */
function displayRules(format) {
  if (format === 'typ') {
    return {
      start: (line) => /^\s*(?:\$|=[^\n=]*\$)/.test(line),
      selfContained: (line) => /^\s*(?:=[^\n=]*)?\$[^$]*\$\s*$/.test(line),
      closed: (line) => /\$\s*$/.test(line),
    }
  }
  return {
    start: (line) => /^\s*(?:\$\$|\\\[)/.test(line),
    selfContained: (line) => /(?:\$\$.+\$\$|\\\].*$)/.test(line),
    closed: (line) => line.includes('$$') || line.includes('\\]'),
  }
}

/** Decide whether a paragraph is prose, code, or structure. */
function classify(text, rules, format) {
  if (/^\s*```/.test(text)) return 'protected'
  if (/^\s*\|.*\|\s*$/.test(text)) return 'protected'
  // A paragraph that is nothing but mathematics is never editable prose.
  if (stripFormulas(text, format).replace(/\s+/g, '').length < 12) return 'protected'
  if (text.replace(/\\[A-Za-z@]+\*?|[{}&\\\s]/g, '').trim().length < 12) return 'protected'
  return 'prose'
}

/**
 * Replace fragile spans inside one prose unit with placeholders.
 * @param {string} text - prose unit.
 * @param {string} format - format id.
 * @returns {{ masked: string, tokens: Array<{ tag: string, raw: string, kind: string }> }} the mask.
 */
export function maskInline(text, format) {
  const rules = FORMATS[format] ?? FORMATS.txt
  const tokens = []
  let masked = String(text)
  for (const [pattern, kind] of rules.inline) {
    masked = masked.replace(pattern, (raw) => {
      const tag = `⟦${tokens.length}⟧`
      tokens.push({ tag, raw, kind })
      return tag
    })
  }
  return { masked, tokens }
}

/**
 * Put placeholders back and prove nothing drifted.
 * @param {string} masked - rewritten text carrying placeholder tags.
 * @param {Array<{ tag: string, raw: string }>} tokens - the original spans.
 * @returns {{ ok: boolean, text: string, missing: string[], added: string[] }} restore result.
 */
export function restore(masked, tokens) {
  let text = String(masked)
  const missing = []
  const present = new Set()
  for (const token of tokens) {
    if (text.includes(token.tag)) {
      text = text.split(token.tag).join(token.raw)
      present.add(token.tag)
    } else {
      missing.push(token.raw)
    }
  }
  const added = (String(masked).match(/⟦\d+⟧/g) ?? []).filter(tag => !tokens.some(token => token.tag === tag))
  return { ok: missing.length === 0 && added.length === 0, text, missing, added }
}

/**
 * Apply accepted rewrites to a manuscript.
 * @param {string} source - original file text.
 * @param {string} format - format id.
 * @param {Array<{ index: number, text: string }>} rewrites - per-unit replacement text (already restored).
 * @returns {{ text: string, log: Array<object>, rejected: Array<object> }} new text and audit log.
 */
export function applyUnits(source, format, rewrites) {
  const units = splitUnits(source, format)
  const byIndex = new Map(units.map(unit => [unit.index, unit]))
  const log = []
  const rejected = []
  for (const rewrite of rewrites ?? []) {
    const unit = byIndex.get(Number(rewrite.index))
    if (unit === undefined) {
      rejected.push({ index: rewrite.index, reason: 'unit not found' })
      continue
    }
    if (unit.kind !== 'prose') {
      rejected.push({ index: rewrite.index, reason: `unit is ${unit.kind}, not editable prose` })
      continue
    }
    if (typeof rewrite.text !== 'string' || rewrite.text.trim().length === 0) {
      rejected.push({ index: rewrite.index, reason: 'empty replacement' })
      continue
    }
    log.push({ index: unit.index, kind: unit.kind, before: unit.text, after: rewrite.text })
    unit.text = rewrite.text
  }
  return { text: units.map(unit => unit.text).join('\n'), log, rejected }
}

/**
 * Produce a review report in Markdown.
 * @param {Array<object>} log - applied units.
 * @param {Array<object>} rejected - refused edits.
 * @param {{ source: string, output: string, format: string, stats: object }} meta - file identity.
 * @returns {string} the report text.
 */
export function renderReport(log, rejected, meta) {
  const lines = [
    `# 润色改动报告`,
    '',
    `- 源文件：${meta.source}`,
    `- 输出文件：${meta.output}（原件未修改）`,
    `- 格式：${meta.format} · 段落 ${meta.stats.units} · 可改 ${meta.stats.prose} · 已改 ${log.length} · 拒绝 ${rejected.length}`,
    '',
    '## 已应用',
    '',
  ]
  for (const row of log) {
    lines.push(`### 段 ${row.index}`, '', '**原文**', '', '```', row.before, '```', '', '**改后**', '', '```', row.after, '```', '')
  }
  if (rejected.length > 0) {
    lines.push('## 已拒绝', '')
    for (const row of rejected) lines.push(`- 段 ${row.index}：${row.reason}`)
    lines.push('')
  }
  return lines.join('\n')
}

/**
 * Output path for a polished copy.
 * @param {string} path - original path.
 * @param {string} [suffix] - name marker.
 * @returns {string} sibling path with `.polished` inserted before the extension.
 */
export function polishedPath(path, suffix = 'polished') {
  const clean = String(path)
  const dot = clean.lastIndexOf('.')
  const slash = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'))
  if (dot <= slash) return `${clean}.${suffix}`
  return `${clean.slice(0, dot)}.${suffix}${clean.slice(dot)}`
}

/**
 * Collect the fragile spans of one text (commands, formulas, URLs, code).
 * @param {string} text - a prose unit.
 * @param {string} format - format id.
 * @returns {string[]} spans in first-appearance order.
 */
export function extractSpans(text, format) {
  const rules = FORMATS[format] ?? FORMATS.txt
  const out = []
  for (const [pattern] of rules.inline) {
    for (const match of String(text).matchAll(pattern)) out.push(match[0])
  }
  return out
}

/** Comparison key: a link may change its label but not its target. */
function spanKey(span) {
  const link = span.match(/\]\(([^)\n]*)\)/)
  if (link !== null) return `url:${link[1].trim()}`
  return span
}

/**
 * Prove that a rewrite kept every fragile span the source had, and invented none.
 * @param {string} before - source unit.
 * @param {string} after - rewritten unit.
 * @param {string} format - format id.
 * @returns {{ ok: boolean, lost: string[], gained: string[] }} the verdict.
 */
export function compareSpans(before, after, format) {
  const count = (list) => {
    const map = new Map()
    for (const span of list) {
      const key = spanKey(span)
      map.set(key, (map.get(key) ?? 0) + 1)
    }
    return map
  }
  const a = count(extractSpans(before, format))
  const b = count(extractSpans(after, format))
  const lost = []
  for (const [key, value] of a) {
    const remaining = value - (b.get(key) ?? 0)
    if (remaining > 0) lost.push(`${key} ×${remaining}`)
  }
  const gained = []
  for (const [key, value] of b) {
    const remaining = value - (a.get(key) ?? 0)
    if (remaining > 0) gained.push(`${key} ×${remaining}`)
  }
  return { ok: lost.length === 0 && gained.length === 0, lost: lost.slice(0, 8), gained: gained.slice(0, 8) }
}

/** Exported for tests and the tool description. */
export const FORMAT_IDS = Object.keys(FORMATS)
