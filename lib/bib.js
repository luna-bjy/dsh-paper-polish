/**
 * Deterministic BibTeX hygiene: a zero-token, offline checker for .bib files.
 *
 * Rule set is grounded in biblint's `check` / `dups` commands
 * (Kingsford-Group/biblint, Go): duplicate keys, missing required fields per
 * entry type, duplicate fields, unbalanced entries, non-integer years, single
 * hyphen page ranges, reversed page ranges, "et al" inside an author list,
 * odd unescaped dollar signs, duplicate @string definitions, and duplicate
 * entries by normalised title. Two cross-file checks are added because the
 * manuscript is usually right next to the database: cite keys that have no
 * entry, and entries nobody cites.
 *
 * Deliberately NOT copied from biblint: the "non-ASCII characters" rule. Chinese
 * titles and accented names are legitimate here, and flagging them would train
 * users to ignore the report.
 *
 * Pure functions, no I/O, JSON-lossless returns (no Set/Map leaves the module).
 * @module
 */

/* --------------------------------------------------------------- constants */

/** Required fields per entry type; an inner array means "any one of these". */
const REQUIRED = {
  article: [['author'], ['title'], ['journal'], ['year']],
  book: [['author', 'editor'], ['title'], ['publisher'], ['year']],
  booklet: [['title']],
  inbook: [['author', 'editor'], ['title'], ['chapter', 'pages'], ['publisher'], ['year']],
  incollection: [['author'], ['title'], ['booktitle'], ['publisher'], ['year']],
  inproceedings: [['author'], ['title'], ['booktitle'], ['year']],
  conference: [['author'], ['title'], ['booktitle'], ['year']],
  manual: [['title']],
  mastersthesis: [['author'], ['title'], ['school'], ['year']],
  misc: [],
  phdthesis: [['author'], ['title'], ['school'], ['year']],
  proceedings: [['title'], ['year']],
  techreport: [['author'], ['title'], ['institution'], ['year']],
  unpublished: [['author'], ['title'], ['note']],
}

/** Month macros BibTeX predefines; they must not be treated as undefined. */
const MONTHS = new Set(['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'])

/** Words dropped when two titles are compared for duplication (biblint dups). */
const SMALL_WORDS = new Set(['the', 'a', 'an', 'but', 'for', 'and', 'or', 'nor', 'to', 'from', 'on', 'in', 'of', 'at', 'by', 'with'])

/** Citation commands whose braced argument carries keys. */
const CITE_RE = /\\(?:no)?cite[a-zA-Z]*\*?\s*(?:\[[^\]]*\]\s*){0,2}\{([^{}]+)\}/g

/* ------------------------------------------------------------------ helpers */

function lineStarts(source) {
  const starts = [0]
  for (let i = 0; i < source.length; i++) if (source[i] === '\n') starts.push(i + 1)
  return starts
}
function lineOf(starts, offset) {
  let low = 0
  let high = starts.length - 1
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (starts[mid] <= offset) low = mid
    else high = mid - 1
  }
  return low + 1
}

/** Index of the delimiter closing the one that starts before `from`. */
function matchEntry(source, from, open, close) {
  let depth = 1
  let brace = 0
  for (let i = from; i < source.length; i++) {
    const c = source[i]
    if (c === '\\') { i += 1; continue }
    if (open === '(') {
      if (c === '{') brace += 1
      else if (c === '}') brace = Math.max(0, brace - 1)
      else if (brace === 0 && c === '(') depth += 1
      else if (brace === 0 && c === ')') { depth -= 1; if (depth === 0) return i }
    } else if (c === '{') depth += 1
    else if (c === '}') { depth -= 1; if (depth === 0) return i }
  }
  return -1
}

/** Split an entry body on top-level commas, keeping each part's offset. */
function splitTop(body) {
  const parts = []
  let depth = 0
  let quote = false
  let start = 0
  for (let i = 0; i < body.length; i++) {
    const c = body[i]
    if (c === '\\') { i += 1; continue }
    if (c === '"' && depth === 0) quote = !quote
    if (quote) continue
    if (c === '{') depth += 1
    else if (c === '}') depth = Math.max(0, depth - 1)
    else if (c === ',' && depth === 0) { parts.push({ text: body.slice(start, i), start }); start = i + 1 }
  }
  parts.push({ text: body.slice(start), start })
  return parts
}

/** Strip one layer of value delimiters: {…}, "…", or bare token. */
function unwrap(raw) {
  const text = String(raw ?? '').trim()
  if (text.length >= 2 && text[0] === '{' && text[text.length - 1] === '}' && matchEntry(text, 1, '{', '}') === text.length - 1) {
    return text.slice(1, -1)
  }
  if (text.length >= 2 && text[0] === '"' && text[text.length - 1] === '"') return text.slice(1, -1)
  return text
}

/** Normalise a title for duplicate detection: case, punctuation, small words. */
function titleKey(value) {
  const plain = String(value ?? '').replace(/[{}]/g, ' ').toLowerCase()
  const words = plain.replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ').split(/\s+/).filter(Boolean)
  return words.filter(w => !SMALL_WORDS.has(w)).join(' ')
}

/** Count unescaped dollar signs. */
function dollarCount(value) {
  let n = 0
  const s = String(value ?? '')
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\') { i += 1; continue }
    if (s[i] === '$') n += 1
  }
  return n
}

/* ------------------------------------------------------------------- parser */

/**
 * Parse a .bib source into entries and @string definitions.
 * Never throws: a malformed tail becomes a `problems` row.
 * @param {string} source - raw .bib text.
 * @returns {{ entries: object[], strings: object[], problems: object[] }}
 */
export function parseBib(source) {
  const s = String(source ?? '')
  const starts = lineStarts(s)
  const entries = []
  const strings = []
  const problems = []
  let i = 0

  while (i < s.length) {
    const at = s.indexOf('@', i)
    if (at < 0) break
    i = at + 1
    const head = /^([A-Za-z]+)\s*([{(])/.exec(s.slice(i, i + 64))
    if (head === null) continue
    const type = head[1].toLowerCase()
    const open = head[2]
    const close = open === '{' ? '}' : ')'
    const bodyStart = i + head[0].length
    const end = matchEntry(s, bodyStart, open, close)
    if (end < 0) {
      problems.push({ id: 'unbalanced_entry', severity: 'fail', line: lineOf(starts, at), message: `@${type} 条目没有闭合的 ${close}，BibTeX 会整段报错。`, fix: '补齐缺失的括号' })
      break
    }
    const body = s.slice(bodyStart, end)
    const parts = splitTop(body)
    const head0 = parts[0]?.text?.trim() ?? ''

    if (type === 'comment' || type === 'preamble') { i = end + 1; continue }
    if (type === 'string') {
      const def = /^([A-Za-z][\w-]*)\s*=\s*([\s\S]+)$/.exec(head0)
      if (def !== null) {
        strings.push({ name: def[1].toLowerCase(), value: unwrap(def[2]), line: lineOf(starts, bodyStart + (parts[0]?.start ?? 0)) })
      }
      i = end + 1
      continue
    }

    const key = head0
    const fields = []
    for (const part of parts.slice(1)) {
      const m = /^\s*([A-Za-z][\w-]*)\s*=\s*([\s\S]*)$/.exec(part.text)
      if (m === null) continue
      fields.push({
        name: m[1].toLowerCase(),
        raw: m[2],
        value: unwrap(m[2]),
        line: lineOf(starts, bodyStart + part.start + (part.text.length - part.text.trimStart().length)),
      })
    }
    entries.push({ type, key, line: lineOf(starts, at), fields })
    i = end + 1
  }
  return { entries, strings, problems }
}

/* ------------------------------------------------------------------ checker */

/**
 * Check one .bib database, optionally against the manuscript that cites it.
 * @param {string} source - raw .bib text.
 * @param {{ tex?: string, limit?: number }} [options] - `tex` enables unused/missing-key checks.
 * @returns {object} `{ ok, verdict, stats, findings, todos, note }` — JSON-lossless.
 */
export function checkBib(source, options = {}) {
  const src = String(source ?? '')
  const limit = Number.isFinite(Number(options.limit)) && Number(options.limit) > 0 ? Math.floor(Number(options.limit)) : 80
  const starts = lineStarts(src)
  const { entries, strings, problems } = parseBib(src)
  const findings = []

  const add = (id, severity, line, message, fix, extra = {}) => {
    findings.push({ id, severity, line, message, fix, ...extra })
  }

  for (const p of problems) add(p.id, p.severity, p.line, p.message, p.fix)

  // duplicate keys
  const byKey = new Map()
  for (const entry of entries) {
    if (byKey.has(entry.key)) {
      add('duplicate_key', 'fail', entry.line, `条目键 "${entry.key}" 重复定义（首次在第 ${byKey.get(entry.key).line} 行）。`, '合并或重命名其中一个键，并同步正文里的 \\cite。', { key: entry.key })
    } else byKey.set(entry.key, entry)
  }

  // duplicate @string names
  const seenString = new Map()
  for (const def of strings) {
    if (seenString.has(def.name)) {
      add('duplicate_string', 'warn', def.line, `@string 宏 "${def.name}" 重复定义。`, '删掉后一个定义，或改用不同宏名。', { field: def.name })
    } else seenString.set(def.name, def)
  }

  // per-entry checks
  const titles = new Map()
  let missingRequired = 0
  let duplicateFields = 0
  for (const entry of entries) {
    const known = REQUIRED[entry.type]
    if (known === undefined) {
      add('unknown_entry_type', 'info', entry.line, `未知条目类型 @${entry.type}（BibTeX 会按 @misc 处理）。`, '确认拼写，或改用标准类型。', { key: entry.key })
    } else {
      const have = new Set(entry.fields.map(f => f.name))
      const missing = known.filter(group => !group.some(name => have.has(name)))
      if (missing.length > 0) {
        missingRequired += 1
        add('missing_required', 'warn', entry.line,
          `@${entry.type} "${entry.key}" 缺必填字段：${missing.map(g => g.join(' / ')).join('、')}。`,
          '补齐字段，或换用更合适的条目类型。', { key: entry.key })
      }
    }

    const seenField = new Map()
    for (const field of entry.fields) {
      if (seenField.has(field.name)) {
        duplicateFields += 1
        add('duplicate_field', 'warn', field.line, `"${entry.key}" 里字段 ${field.name} 重复（BibTeX 只取第一个）。`, '删掉后一个，把信息合并进第一个。', { key: entry.key, field: field.name })
      } else seenField.set(field.name, field)

      const value = field.value
      if (field.name === 'year' && value.trim() !== '' && !/^\d{4}$/.test(value.trim())) {
        add('year_not_integer', 'warn', field.line, `"${entry.key}" 的 year="${value.trim()}" 不是四位整数。`, '改为 2024 这样的四位年份。', { key: entry.key, field: 'year' })
      }
      if (field.name === 'pages' && value.trim() !== '') {
        const range = /^(\d+)\s*(-{1,2}|–)\s*(\d+)$/.exec(value.trim())
        if (range !== null) {
          if (range[2] === '-') add('pages_single_hyphen', 'info', field.line, `"${entry.key}" 页码范围用了单个 -（${value.trim()}）。`, '改成双连字符：1--9。', { key: entry.key, field: 'pages' })
          else if (Number(range[3]) < Number(range[1])) add('pages_reversed', 'warn', field.line, `"${entry.key}" 页码范围倒置（${value.trim()}）。`, '把起止页对调。', { key: entry.key, field: 'pages' })
        }
      }
      if (field.name === 'author' && /\bet\s+al\b/i.test(value)) {
        add('author_et_al', 'warn', field.line, `"${entry.key}" 的 author 里写了 "et al"。`, '改用 "and others"，BibTeX 才能正确解析。', { key: entry.key, field: 'author' })
      }
      if (field.name === 'doi' && /^(?:https?:\/\/)?(?:dx\.)?doi\.org\/|^doi:/i.test(value.trim())) {
        add('doi_form', 'info', field.line, `"${entry.key}" 的 doi 带了 URL/前缀。`, '只保留裸 DOI：10.xxxx/xxxx。', { key: entry.key, field: 'doi' })
      }
      if (field.name === 'eprint' && !entry.fields.some(f => f.name === 'archiveprefix' || f.name === 'eprinttype')) {
        add('arxiv_archiveprefix', 'info', field.line, `"${entry.key}" 有 eprint 但缺 archivePrefix。`, '加 archivePrefix={arXiv}，部分样式才能识别。', { key: entry.key, field: 'eprint' })
      }
      if (field.name === 'title' && /\.\s*$/.test(value)) {
        add('title_trailing_period', 'info', field.line, `"${entry.key}" 的 title 以句点结尾。`, '删掉标题末尾的句点（样式会自己加）。', { key: entry.key, field: 'title' })
      }
      if (dollarCount(value) % 2 === 1) {
        add('dollar_parity', 'warn', field.line, `"${entry.key}" 的 ${field.name} 里有奇数个未转义 $，数学模式不闭合。`, '补上配对的 $，或把美元符号写成 \\$。', { key: entry.key, field: field.name })
      }
    }

    const titleField = entry.fields.find(f => f.name === 'title')
    if (titleField !== undefined) {
      const norm = titleKey(titleField.value)
      if (norm.length > 0) {
        if (titles.has(norm)) {
          add('duplicate_title', 'warn', entry.line, `"${entry.key}" 与 "${titles.get(norm)}" 标题相同（忽略大小写与标点）。`, '多半是同一篇文献的重复条目，保留信息更全的一条。', { key: entry.key })
        } else titles.set(norm, entry.key)
      }
    }
  }

  // cross-file: cite keys vs entries
  let missingCites = 0
  let unused = 0
  const tex = String(options.tex ?? '')
  if (tex.trim().length > 0) {
    const cited = new Set()
    for (const m of tex.matchAll(CITE_RE)) {
      for (const raw of m[1].split(',')) {
        const key = raw.trim()
        if (key === '' || key === '*') continue
        cited.add(key)
      }
    }
    for (const key of cited) {
      if (!byKey.has(key)) {
        missingCites += 1
        add('missing_entry', 'warn', 0, `正文引用了 \\cite{${key}}，但 .bib 里没有这个键。`, '补上条目，或修正正文里的键名。', { key })
      }
    }
    for (const entry of entries) {
      if (!cited.has(entry.key)) {
        unused += 1
        add('unused_entry', 'info', entry.line, `"${entry.key}" 没有被正文引用。`, '删掉，或确认是否漏引。', { key: entry.key })
      }
    }
  }

  /* ------------------------------------------------------------ verdict */

  const fails = findings.filter(f => f.severity === 'fail')
  const warns = findings.filter(f => f.severity === 'warn')
  const infos = findings.filter(f => f.severity === 'info')
  const verdict = fails.length > 0 ? 'fail' : warns.length > 0 ? 'warn' : 'pass'

  const rank = { fail: 0, warn: 1, info: 2 }
  const sorted = findings.sort((a, b) => (rank[a.severity] - rank[b.severity]) || (a.line - b.line))
  const shown = sorted.slice(0, limit)
  const todos = fails.map(f => `${f.line > 0 ? `行 ${f.line}：` : ''}${f.message}${f.fix ? ` → ${f.fix}` : ''}`)

  const types = {}
  for (const entry of entries) types[entry.type] = (types[entry.type] ?? 0) + 1

  const note = entries.length === 0
    ? '没有解析到任何条目：确认文件是 BibTeX（@article{…}），而不是 BibLaTeX 的 .bib 片段或纯文本。'
    : verdict === 'pass'
      ? `解析 ${entries.length} 条文献，未发现硬伤；${warns.length === 0 ? '必填字段与格式都齐。' : ''}`
      : verdict === 'fail'
        ? `判定 FAIL：${fails.length} 处会让 BibTeX 直接报错，先修这些再编译。`
        : `判定 WARN：${warns.length} 处建议修（必填字段/年份/页码/作者写法），不影响编译但会影响参考文献表。`

  return {
    ok: true,
    verdict,
    stats: {
      entries: entries.length,
      fields: entries.reduce((n, e) => n + e.fields.length, 0),
      strings: strings.length,
      types,
      duplicateKeys: fails.filter(f => f.id === 'duplicate_key').length,
      missingRequired,
      duplicateFields,
      missingCites,
      unused,
      findings: { fail: fails.length, warn: warns.length, info: infos.length },
    },
    findings: shown,
    ...(sorted.length > limit ? { omitted: sorted.length - limit } : {}),
    todos,
    note,
  }
}
