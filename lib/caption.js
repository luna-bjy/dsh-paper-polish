/**
 * Figure/table caption drafting prompt + deterministic caption linter.
 *
 * The rules encoded here come from the community prompt library
 * awesome-ai-research-writing (Prompt #10 Figure caption / #11 Table caption)
 * and from the mechanical self-check idea in scipilot-writing-skill:
 * a bold short title first, then 2–4 sentences covering what is shown, the
 * takeaway, and how to read the panel; present tense; hard word caps
 * (< 80 for a figure, < 60 for a table); (a)/(b) subfigure walkthroughs;
 * LaTeX-safe (\\cite/\\ref/\\label keys untouched, bare % _ & # escaped,
 * numbers and units byte-identical); self-explanatory without the body text.
 *
 * Pure functions only: no I/O, no model calls, JSON-lossless returns
 * (every Set is projected to an array before it leaves this module).
 * @module
 */

/** Hard word caps per caption kind. */
export const CAPTION_MAX_WORDS = Object.freeze({ figure: 80, table: 60 })

/** Past-tense verbs a caption must not use (present tense is required). */
const PAST_TENSE = [
  'showed', 'demonstrated', 'displayed', 'depicted', 'illustrated', 'revealed',
  'exhibited', 'observed', 'was', 'were', 'has shown', 'have shown', 'had been',
]

/** Hollow phrasing that says nothing a reader could not see. */
const FILLER = [
  'as can be seen', 'as can be observed', 'it is clear that', 'it is evident that',
  'one can observe', 'can be observed that', 'as we can see', 'needless to say', 'obviously,',
]

/** Roman numerals and single-token noise that look like acronyms but are not. */
const ACRONYM_STOP = new Set([
  'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII',
  'VS', 'ET', 'ID', 'OK', 'IIA', 'FIG', 'EQ', 'SEC', 'PP', 'TT',
])

/** Words that show a table caption did explain its columns and units. */
const TABLE_HINT_RE = /单位|列|含义|各行|每行|row|column|per column|unit|units|measured|reports|listed|expressed in/i

const SUBFIGURE_RE = /\(([a-z])\)/g
const BOLD_LATEX_RE = /\\textbf\s*\{[^{}]+\}/
const BOLD_MD_RE = /\*\*[^*\n]+\*\*/
const MD_HEADING_RE = /^\s{0,3}#{1,6}[ \t]/m
const MD_LIST_RE = /^\s{0,3}[-*+][ \t]+\S/m
const SELF_REF_RE = /\b(figure|fig\.?|table|panel)\b|图|表/i

/**
 * Collapse a caption to the words a reader actually counts: LaTeX commands go,
 * but the text inside `\\textbf{…}` stays, so a bold title is never free.
 * @param {string} text - raw caption.
 * @returns {string} plain prose.
 */
function plainText(text) {
  let s = String(text ?? '')
  s = s.replace(/\\(?:textbf|textit|emph|underline|textsc)\s*\{([^{}]*)\}/g, '$1')
  s = s.replace(/\\[a-zA-Z@]+\*?\s*(?:\{[^{}]*\})?/g, ' ')
  s = s.replace(/[$\\]/g, ' ')
  s = s.replace(/[{}[\]()]/g, ' ')
  return s
}

/** Whitespace words that carry at least one letter or digit. */
function wordList(text) {
  return plainText(text).split(/\s+/).filter(w => /[\p{L}\p{N}]/u.test(w))
}

/** Accept Set | array | comma string | undefined and return a lowercase lookup. */
function acronymLookup(raw) {
  const out = new Set()
  if (raw instanceof Set) {
    for (const item of raw) out.add(String(item).trim().toUpperCase())
  } else if (Array.isArray(raw)) {
    for (const item of raw) out.add(String(item).trim().toUpperCase())
  } else if (typeof raw === 'string') {
    for (const item of raw.split(/[,\s;|]+/)) out.add(item.trim().toUpperCase())
  }
  out.delete('')
  return out
}

/**
 * Acronyms the caption itself expands, e.g. `SD (standard deviation)` or
 * `standard deviation (SD)` — those are defined on the page and must not be flagged.
 * @param {string} text - raw caption.
 * @returns {Set<string>} uppercase acronyms introduced locally.
 */
function locallyDefined(text) {
  const out = new Set()
  const s = String(text ?? '')
  for (const m of s.matchAll(/([A-Z][A-Z0-9-]{1,})\s*[（(]\s*[a-z\u4e00-\u9fff][^）)]{2,}[）)]/g)) {
    out.add(m[1].toUpperCase())
  }
  for (const m of s.matchAll(/[（(]\s*([A-Z][A-Z0-9-]{1,})\s*[）)]/g)) {
    const inside = m[1].toUpperCase()
    const before = s.slice(Math.max(0, m.index - 60), m.index)
    if (/[a-z\u4e00-\u9fff]{3,}[\s-]+$/.test(before)) out.add(inside)
  }
  return out
}

/** Every run of capital letters/digits of ≥2 characters, minus known non-acronyms. */
function findAcronyms(text, defined) {
  const plain = plainText(text)
  const local = locallyDefined(text)
  const found = []
  for (const m of plain.matchAll(/\b[A-Z][A-Z0-9]{1,}(?:-[A-Z0-9]+)*\b/g)) {
    const token = m[0]
    if (!/[A-Z]/.test(token)) continue
    if (ACRONYM_STOP.has(token)) continue
    if (defined.has(token) || local.has(token)) continue
    if (!found.includes(token)) found.push(token)
  }
  return found
}

/** Past-tense hits, skipping the idiomatic "as shown in Fig. 2" reference. */
function findTenseIssues(text) {
  const s = String(text ?? '')
  const hits = []
  for (const verb of PAST_TENSE) {
    const re = new RegExp(`\\b${verb.replace(' ', '\\s+')}\\b`, 'gi')
    for (const m of s.matchAll(re)) {
      const before = s.slice(Math.max(0, m.index - 16), m.index).toLowerCase()
      if (verb === 'shown' && /\bas\s+$/.test(before)) continue
      if (verb === 'was' && /\b(it|this|there)\s+$/.test(before) && /\bmeant to\b/.test(s.slice(m.index))) continue
      if (!hits.includes(verb)) hits.push(verb)
      break
    }
  }
  return hits
}

/** Hollow phrases present in the caption, in lowercase citation form. */
function findFiller(text) {
  const lower = String(text ?? '').toLowerCase()
  return FILLER.filter(phrase => lower.includes(phrase))
}

function push(list, id, severity, message, fix) {
  list.push({ id, severity, message, fix })
}

/**
 * Build the cloud prompt pair for one caption.
 *
 * Works with partial input: anything missing becomes an explicit placeholder,
 * so the prompt is always runnable.
 * @param {{ kind?: string, subject?: string, method?: string, xLabel?: string, yLabel?: string, units?: string, keyNumbers?: string[], takeaways?: string[], subfigures?: string[], lang?: string, styleNote?: string, maxWords?: number }} input - caption facts; `maxWords` overrides the per-kind house cap.
 * @returns {{ system: string, user: string, kind: string, maxWords: number }} prompt pair plus the resolved contract.
 */
export function captionPrompt(input = {}) {
  const kind = input.kind === 'table' ? 'table' : 'figure'
  const override = Number(input.maxWords)
  const maxWords = Number.isFinite(override) && override > 0 ? Math.trunc(override) : CAPTION_MAX_WORDS[kind]
  const zh = input.lang === 'zh'
  const words = list => (Array.isArray(list) ? list.map(v => String(v)).filter(Boolean) : [])
  const subject = String(input.subject ?? '').trim() || (zh ? '[未提供：图表主题]' : '[subject not supplied — describe what the panel shows]')
  const method = String(input.method ?? '').trim() || (zh ? '[未提供：方法/数据集]' : '[method/dataset not supplied — keep the wording generic]')
  const xLabel = String(input.xLabel ?? '').trim() || '[x-axis label]'
  const yLabel = String(input.yLabel ?? '').trim() || '[y-axis label]'
  const units = String(input.units ?? '').trim() || '[units]'
  const keyNumbers = words(input.keyNumbers)
  const takeaways = words(input.takeaways)
  const subs = words(input.subfigures)

  const system = [
    `You are a figure and table caption writer with the standard of a top-conference reviewer (${kind === 'table' ? 'table' : 'figure'} captions).`,
    'You write ONE caption for the artifact described below. You never invent data, experiments, datasets, or claims that were not supplied.',
    zh
      ? 'Output language: Simplified Chinese prose, but keep the LaTeX markup (\\textbf{}, \\ref{}, \\cite{}) exactly as specified.'
      : 'Output language: English.',
    `Length cap: the finished caption must be under ${maxWords} words (${maxWords === CAPTION_MAX_WORDS[kind] ? 'house limit: figures < 80 words, tables < 60 words' : 'project limit from .polishrc maxWords'}). Count the words before you answer and cut if you are over.`,
    kind === 'table'
      ? 'Structure for a TABLE caption, in this order: (1) a bold short title that names what the table compares; (2) one sentence on what each ROW is and what each COLUMN reports, with the unit of every numeric column; (3) one sentence with the headline number or takeaway. Naming every column and its unit is mandatory.'
      : 'Structure for a FIGURE caption, in this order: (1) a bold short title in a few words that states the topic; (2) one sentence on what the figure shows; (3) one sentence on the key takeaway, carrying the actual number; (4) one sentence on how to read it — what each axis means, the units, what the legend or error bars encode.',
    'The bold short title MUST be LaTeX: \\textbf{Short Title} followed by a period, at the very start of the caption. Markdown bold (**text**) is forbidden — it does not compile in a LaTeX \\caption{} and it is an automatic reject.',
    'Use present tense throughout: "Figure 3 shows …", "Accuracy rises …", "Column 2 reports …". Never showed / demonstrated / displayed / was observed / has shown.',
    'Subfigures: if more than one panel is described, walk them in order with (a) … (b) … (c) … and say what each panel adds. Never reference (a) alone.',
    'LaTeX safety: keep every \\cite, \\ref and \\label key byte-identical; escape bare % _ & # as \\% \\_ \\& \\#; reproduce every number, unit and statistic exactly as given, with no reformatting, rounding, or added digits.',
    'Self-explanatory rule: a reader who has not read the body must understand the caption. Expand every acronym on first use inside parentheses, or do not use it. No empty phrasing such as "as can be seen", "it is clear that", "one can observe".',
    'Do not start with "This figure" or "In this table"; the bold title leads. No trailing explanation, no notes about your choices.',
    'Output rules: reply with ONE JSON object and nothing else, shaped as',
    '{"caption":"<the complete caption, LaTeX source>","label":"<suggested \\\\label key, e.g. fig:stage-match>","shortTitle":"<the bold phrase alone>","howToRead":"<one sentence on axes/units/legend>"}',
    'The "caption" value is the only thing pasted into \\caption{}; keep it inside one line of source with no literal newline.',
  ].join('\n')

  const user = [
    `Artifact kind: ${kind}.`,
    `Topic: ${subject}.`,
    `Method / dataset it comes from: ${method}.`,
    kind === 'table' ? `Column meanings and units: ${units}.` : `X axis: ${xLabel}. Y axis: ${yLabel}. Units: ${units}.`,
    keyNumbers.length > 0 ? `Numbers that must appear verbatim: ${keyNumbers.join('; ')}.` : 'Numbers supplied: none — say what is compared without inventing a value, and leave the takeaway qualitative.',
    takeaways.length > 0 ? `Takeaways to state: ${takeaways.join('; ')}.` : 'Takeaway supplied: none — derive it only from the topic above and stay qualitative.',
    subs.length > 0 ? `Panels, in order: ${subs.map((item, index) => `(${String.fromCharCode(97 + index)}) ${item}`).join('; ')}.` : 'Panels: single panel unless the topic states otherwise.',
    input.styleNote ? `Venue contract (obey in wording, never at the cost of facts): ${input.styleNote}` : '',
    '',
    zh ? '请写出图/表题注，并按要求只返回 JSON。' : 'Write the caption now and return only the JSON object.',
  ].filter(line => line !== '').join('\n')

  return { system, user, kind, maxWords }
}

/**
 * Deterministic caption lint: bold title form, word cap, tense, hollow phrasing,
 * Markdown leakage, undefined acronyms, table column coverage, subfigure coverage.
 * @param {string} caption - caption text to check.
 * @param {{ kind?: string, maxWords?: number, definedAcronyms?: Set<string>|string[]|string }} options - lint options.
 * @returns {{ ok: boolean, verdict: string, kind: string, stats: object, findings: object[] }} the report (JSON-lossless).
 */
export function lintCaption(caption, options = {}) {
  const kind = options.kind === 'table' ? 'table' : 'figure'
  const override = Number(options.maxWords)
  const maxWords = Number.isFinite(override) && override > 0 ? Math.trunc(override) : CAPTION_MAX_WORDS[kind]
  const text = String(caption ?? '')
  const defined = acronymLookup(options.definedAcronyms)
  const findings = []

  const words = wordList(text)
  const wordCount = words.length
  const latexBold = BOLD_LATEX_RE.test(text)
  const mdBold = BOLD_MD_RE.test(text)
  const hasBoldTitle = latexBold || mdBold
  const tenseIssues = findTenseIssues(text)
  const filler = findFiller(text)
  const undefinedAcronyms = findAcronyms(text, defined)
  const tooLong = wordCount > maxWords
  const subfigureRefs = [...new Set([...text.matchAll(SUBFIGURE_RE)].map(m => m[1]))].sort()

  if (wordCount === 0) {
    push(findings, 'empty', 'fail', 'caption 为空，没有任何可检查的文字。', '写出 \\textbf{Short Title.} 开头的 2–4 句题注。')
  }
  if (mdBold) {
    push(findings, 'markdown_bold', 'fail', '题注用了 Markdown 加粗 **…**，在 LaTeX \\caption{} 里不会渲染。', `改成 \\textbf{…}：${text.match(BOLD_MD_RE)?.[0] ?? '**…**'} → \\textbf{…}`)
  } else if (wordCount > 0 && !latexBold) {
    push(findings, 'missing_bold_title', 'warn', '首行没有 \\textbf{Short Title} 加粗短标题。', '以 \\textbf{若干词的主题短语.} 开头，再接说明句。')
  }
  if (MD_HEADING_RE.test(text)) {
    push(findings, 'markdown_heading', 'fail', '题注里出现 Markdown 标题 #。', '删掉 #，标题文字放进 \\textbf{}。')
  }
  if (MD_LIST_RE.test(text)) {
    push(findings, 'markdown_list', 'fail', '题注里出现 Markdown 列表项 -/*/+。', '把列表改写成连贯的句子，或用 \\begin{itemize} 放在正文而不是题注。')
  }
  if (tooLong) {
    push(findings, 'too_long', 'warn', `题注 ${wordCount} 词，超过 ${kind === 'table' ? '表' : '图'} 上限 ${maxWords} 词。`, '先删掉与坐标轴无关的背景句，保留加粗标题 + takeaway 数字 + 读法说明。')
  }
  if (tenseIssues.length > 0) {
    push(findings, 'past_tense', 'warn', `出现过去式 ${tenseIssues.join(' / ')}；图表题注要求现在时。`, `改为现在时：${tenseIssues[0]} → ${tenseIssues[0] === 'was' || tenseIssues[0] === 'were' ? 'is/are' : 'shows / reports'}。`)
  }
  if (filler.length > 0) {
    push(findings, 'empty_phrase', 'warn', `空话短语：${filler.join(' / ')}。`, '删掉空话，直接说读者应看哪条曲线/哪一列以及它意味着什么。')
  }
  if (undefinedAcronyms.length > 0) {
    push(findings, 'undefined_acronyms', 'info', `未在题注内定义的缩写：${undefinedAcronyms.slice(0, 8).join(', ')}${undefinedAcronyms.length > 8 ? ` …(+${undefinedAcronyms.length - 8})` : ''}。`, '首次出现时写成 "全称 (ABBR)"，或改用全称。')
  }
  if (kind === 'table' && wordCount > 0 && !TABLE_HINT_RE.test(text)) {
    push(findings, 'table_columns_missing', 'info', '表题注没有交代每一列的含义与单位。', '补一句 "Rows are …; columns report <A> (unit), <B> (unit) …"。')
  }
  if (subfigureRefs.length === 1) {
    push(findings, 'subfigure_single', 'info', `题注只引用了子图 (${subfigureRefs[0]})，要么漏了其它面板，要么本不需要编号。`, '按 (a) … (b) … 依次说明所有面板，或去掉单独的 (a)。')
  }
  if (wordCount > 0 && !SELF_REF_RE.test(text)) {
    push(findings, 'no_self_reference', 'info', '题注里没有出现 Figure/Table/图/表 等自指词，读者难以定位。', '在说明句中点名 "Figure 3 shows …" 或使用 \\ref{…}。')
  }

  const verdict = findings.some(f => f.severity === 'fail') ? 'fail'
    : findings.some(f => f.severity === 'warn') ? 'warn' : 'pass'

  return {
    ok: verdict === 'pass',
    verdict,
    kind,
    stats: {
      words: wordCount,
      maxWords,
      hasBoldTitle,
      latexBold,
      markdownBold: mdBold,
      tenseIssues,
      fillerPhrases: filler,
      undefinedAcronyms,
      subfigureRefs,
      tooLong,
    },
    findings,
  }
}

/**
 * Turn a `captionPrompt` pair plus optional source text into model messages.
 * @param {{ system: string, user: string }} promptPair - result of captionPrompt.
 * @param {string} [text] - manuscript excerpt the caption must be faithful to.
 * @returns {Array<{ role: string, content: string }>} chat messages.
 */
export function buildCaptionMessages(promptPair, text) {
  const system = String(promptPair?.system ?? '')
  let user = String(promptPair?.user ?? '')
  const extra = String(text ?? '').trim()
  if (extra.length > 0) {
    user += `\n\nSOURCE EXCERPT (the caption must stay faithful to it; reuse its numbers, units and \\cite keys verbatim):\n${extra.slice(0, 6000)}`
  }
  return [{ role: 'system', content: system }, { role: 'user', content: user }]
}

/** Words that carry a caption's topic but are not worth matching. */
const CAPTION_STOP = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'these', 'those', 'from', 'into', 'shows', 'show',
  'figure', 'table', 'results', 'result', 'each', 'which', 'across', 'using', 'used', 'under',
  'column', 'columns', 'row', 'rows', 'based', 'over', 'between', 'where', 'what', 'from',
])

/** Extract brace-matched text after a command at a given offset. */
function braceBody(source, at) {
  let j = at
  while (j < source.length && /\s/.test(source[j])) j += 1
  if (source[j] !== '{') return { body: '', end: at }
  let depth = 0
  const start = j
  for (; j < source.length; j += 1) {
    if (source[j] === '{') depth += 1
    else if (source[j] === '}') { depth -= 1; if (depth === 0) break }
  }
  return { body: source.slice(start + 1, j), end: j }
}

/**
 * Caption ↔ body integration check. Every `\\caption{}` is paired with a nearby
 * `\\label{}`; the body must `\\ref{}` that label, and the caption's topical
 * words must overlap the surrounding prose. Read-only, advisory, JSON-lossless.
 * @param {string} source - full LaTeX source.
 * @param {{ minOverlap?: number }} [options] - 0..1 term overlap threshold (default 0.12).
 * @returns {{ verdict:string, findings:Array<object>, captions:Array<object>, stats:object, note:string }}
 */
export function captionRefEcho(source, options = {}) {
  const text = String(source ?? '')
  const minOverlap = Number.isFinite(Number(options.minOverlap)) && Number(options.minOverlap) >= 0
    ? Number(options.minOverlap) : 0.12
  const findings = []
  const rows = []
  const push = (id, severity, line, detail, fix) => findings.push({ id, severity, line, detail, fix })

  // All \\ref-style keys used anywhere in the body.
  const refKeys = new Set()
  for (const match of text.matchAll(/\\(?:ref|eqref|autoref|cref|nameref|pageref)\{([^{}]+)\}/g)) {
    for (const key of String(match[1]).split(',')) refKeys.add(key.trim())
  }

  const captions = []
  for (let i = text.indexOf('\\caption'); i >= 0; i = text.indexOf('\\caption', i + 1)) {
    const cap = braceBody(text, i + '\\caption'.length)
    if (cap.body === '') continue
    // A \label belongs to this caption only when it sits inside the same float and
    // before the next caption / environment boundary — never the next figure's.
    const after = text.slice(cap.end, Math.min(text.length, cap.end + 500))
    const stop = after.search(/\\(?:end\{(?:figure|table|subfigure|longtable)\*?\}|caption\b|begin\{(?:figure|table|subfigure|longtable)\*?\})/)
    const scope = stop >= 0 ? after.slice(0, stop) : after
    let label = scope.match(/\\label\{([^{}]+)\}/)?.[1] ?? null
    if (label === null) {
      // Some templates put \label before \caption; look back inside the same float.
      const before = text.slice(Math.max(0, i - 600), i)
      const lastBegin = Math.max(
        before.lastIndexOf('\\begin{figure'), before.lastIndexOf('\\begin{table'),
        before.lastIndexOf('\\begin{subfigure'), before.lastIndexOf('\\begin{longtable'),
      )
      const head = lastBegin >= 0 ? before.slice(lastBegin) : ''
      if (head !== '' && !/\\end\{(?:figure|table|subfigure|longtable)\*?\}/.test(head)) {
        label = head.match(/\\label\{([^{}]+)\}/)?.[1] ?? null
      }
    }
    const line = text.slice(0, i).split('\n').length
    captions.push({ index: captions.length + 1, line, label, body: cap.body.slice(0, 240), text: cap.body, end: cap.end })
    i = cap.end
  }
  // Body prose = full text minus every caption body, for overlap comparison.
  const bodyText = captions.reduce((acc, cap) => acc.split(cap.text).join(' '), text)
  const bodyWords = new Set((plainText(bodyText).toLowerCase().match(/[a-z][a-z-]{3,}/g) ?? [])
    .filter(w => !CAPTION_STOP.has(w)))

  for (const cap of captions) {
    // 1. Referenced from the body?
    if (cap.label !== null) {
      if (!refKeys.has(cap.label)) {
        push('unreferenced_caption', 'medium', cap.line,
          `题注定义了 \\label{${cap.label}}，但正文没有 \\ref 点名`,
          `在正文加一句「Figure~\\ref{${cap.label}} shows …」或「Table~\\ref{${cap.label}} reports …」`)
      }
    } else {
      push('caption_no_label', 'low', cap.line,
        '题注没有 \\label，正文无法按编号引用',
        '在 \\caption 后紧跟 \\label{fig:…} 或 \\label{tab:…}')
    }
    // 2. Term overlap with the body.
    const capWords = [...new Set((plainText(cap.text).toLowerCase().match(/[a-z][a-z-]{3,}/g) ?? [])
      .filter(w => !CAPTION_STOP.has(w)))]
    if (capWords.length >= 3) {
      const shared = capWords.filter(w => bodyWords.has(w)).length
      const overlap = Math.round((shared / capWords.length) * 100) / 100
      cap.overlap = overlap
      if (overlap < minOverlap) {
        push('caption_term_drift', 'low', cap.line,
          `题注术语与正文重合度仅 ${Math.round(overlap * 100)}%（${capWords.slice(0, 5).join(', ')}）`,
          '题注复用正文里的关键术语与数字，避免另起一套说法')
      }
    }
    rows.push({ index: cap.index, line: cap.line, label: cap.label, overlap: cap.overlap ?? null, words: capWords.length })
  }

  const verdict = findings.some(f => f.severity === 'medium') ? 'warn' : findings.length > 0 ? 'warn' : 'pass'
  return {
    verdict,
    findings,
    captions: rows,
    stats: { captions: captions.length, referenced: captions.filter(c => c.label && refKeys.has(c.label)).length, labeled: captions.filter(c => c.label).length },
    note: findings.length === 0
      ? '题注与正文呼应：每个 caption 都被正文点名，术语与正文一致。'
      : `${findings.length} 条题注呼应建议，均为 advisory；ref 与术语来自全文扫描。`,
  }
}
