/**
 * Bibliography ↔ manuscript context checks: zero-token, offline, read-only.
 *
 * Six deterministic inspections over (manuscript, .bib) pairs, all reusing
 * `parseBib` from bib.js as the single entry parser:
 *
 *  15. `matchCiteContext` — topic words of the sentence holding a `\cite` vs the
 *      entry's title/keywords; zero overlap on a substantive sentence suggests a
 *      wrong-key citation.
 *  16. `citeDensity` — per-section citations per 1k words; a paragraph stacking
 *      ≥ 6 keys, or intro/discussion sections citing nothing, is abnormal.
 *  17. `bibFreshness` — last-five-years share, earliest/latest/median year.
 *      Distribution only: never asserts "missing a classic" from a year alone.
 *  18. `claimCoverage` — strong-assertion words (the lint `STRONG` list) mapped
 *      to the nearest citation; uncovered claims become a gap list with a matrix.
 *  19. `crossCheckIds` — DOI syntax, arXiv id vs year, volume/number/pages
 *      plausibility, URL/DOI conflicts. Fully offline.
 *  20. `verifyMetadata` — Crossref / Semantic Scholar title-year-author
 *      verification; needs network, and degrades to `crossCheckIds` offline.
 *
 * Pure data in, JSON-lossless data out; nothing is ever edited.
 * @module
 */

import { parseBib } from './bib.js'
import { STRONG } from './lint.js'
import { counts, tokens, splitProseSentences } from './text.js'
import { lineIndex } from './lines.js'

/* --------------------------------------------------------------- constants */

/** Citation commands whose braced argument carries keys. */
const CITE_RE = /\\(?:no)?cite[a-zA-Z]*\*?\s*(?:\[[^\]]*\]\s*){0,2}\{([^{}]+)\}/g

/** Latin stopwords dropped from topic sets (function words never identify a topic). */
const STOPWORDS = new Set(('this that these those with from into onto over under between among within without ' +
  'which where when while because although though however therefore thus hence moreover furthermore ' +
  'also only more most less least very much many both each other another such some any all every ' +
  'have has had having been being are was were will would could should may might must shall can ' +
  'than then there here their them they your yours about above after again against along along ' +
  'before below beyond during following given however inside instead until upon whether whose ' +
  'paper study method methods work works result results approach approaches model models data ' +
  'based using use used uses show shows shown propose proposed present presented').split(/\s+/))

/** Section heading: LaTeX \section/\subsection or Markdown ATX. */
const HEADING_RE = /^[ \t]*(?:\\(?:sub)?section\*?[ \t]*\{([^{}]*)\}|#{1,3}[ \t]+(.+?))[ \t]*\}?[ \t]*$/gm

/** Sections where zero citations is unusual. */
const MUST_CITE = /intro|background|related|discussion|conclusion|引言|绪论|背景|相关工作|讨论|结论|展望/i

/** Physical-review style lettered page numbers are legitimate: L21, C1332… */
const PAGES_OK = /^\s*\w{0,4}\d{1,5}(?:\s*[-–-]{1,2}\s*\w{0,4}\d{1,5})?\s*$/u

/* ---------------------------------------------------------------- helpers */

/** Same-length blank for display/inline maths so offsets never move. */
function blankMath(source) {
  return source
    .replace(/\\begin\{(equation\*?|align\*?|gather\*?|multline\*?|eqnarray\*?|displaymath)\}[\s\S]*?\\end\{\1\}/g, m => m.replace(/[^\n]/g, ' '))
    .replace(/\$\$[\s\S]*?\$\$/g, m => m.replace(/[^\n]/g, ' '))
    .replace(/(?<!\\)\$(?:\\.|[^$\n])+(?<!\\)\$/g, m => m.replace(/[^\n]/g, ' '))
}

/** Topic words: lowercase Latin content words + CJK bigrams. */
function topicSet(text, into) {
  const words = new Set(into.words)
  const grams = new Set(into.grams)
  const plain = String(text ?? '').replace(/\\[a-zA-Z]+\*?(\[[^\]]*\])?(\{[^{}]*\})?/g, ' ').replace(/[{}~]/g, ' ')
  for (const raw of plain.toLowerCase().match(/[a-z][a-z'-]{3,}/g) ?? []) {
    const word = raw.replace(/^[-']+|[-']+$/g, '')
    if (word.length >= 4 && !STOPWORDS.has(word)) words.add(word)
  }
  const cjk = plain.match(/[\u4e00-\u9fff]{2,}/g) ?? []
  for (const run of cjk) {
    for (let i = 0; i + 2 <= run.length; i++) grams.add(run.slice(i, i + 2))
  }
  return { words, grams }
}

function topicSize(topics) {
  return topics.words.size + topics.grams.size
}

function topicOverlap(a, b) {
  let shared = 0
  for (const word of a.words) if (b.words.has(word)) shared += 1
  for (const gram of a.grams) if (b.grams.has(gram)) shared += 1
  return shared
}

/** Entry topics: title + keywords + Chinese title variants. */
function entryTopics(entry) {
  const pick = name => entry.fields.find(f => f.name === name)?.value ?? ''
  const topics = topicSet(`${pick('title')} ${pick('keyword')} ${pick('keywords')} ${pick('zhtitle')}`, { words: new Set(), grams: new Set() })
  return topics
}

/** Strip braces/LaTeX for display of a title. */
function displayTitle(entry) {
  return (entry.fields.find(f => f.name === 'title')?.value ?? '').replace(/[{}]/g, '').replace(/\s+/g, ' ').trim()
}

/** Sentence spans with offsets over maths-blanked text (line-scoped, decimals intact). */
function sentenceSpans(blank) {
  const spans = []
  let offset = 0
  for (const line of String(blank ?? '').split('\n')) {
    for (const sentence of splitProseSentences(line)) {
      spans.push({
        start: offset + sentence.start,
        end: offset + sentence.end,
        text: sentence.text,
        prose: counts(sentence.text).units >= 4,
      })
    }
    offset += line.length + 1
  }
  return spans
}

function spanOf(spans, at) {
  for (const span of spans) if (at >= span.start && at < span.end) return span
  return null
}

function clip(value, size = 88) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  return text.length > size ? `${text.slice(0, size)}…` : text
}

function severityRank(severity) {
  return severity === 'high' ? 3 : severity === 'medium' ? 2 : severity === 'low' ? 1 : 0
}

function summarize(findings, note) {
  const fails = findings.filter(f => f.severity === 'high').length
  const warns = findings.filter(f => f.severity === 'medium').length
  const verdict = fails > 0 ? 'fail' : warns > 0 ? 'warn' : 'pass'
  return {
    verdict,
    findings: findings.sort((a, b) => severityRank(b.severity) - severityRank(a.severity) || (a.line ?? 0) - (b.line ?? 0)),
    note,
  }
}

/** Split source into sections with offsets: heading title + body spans. */
function splitSections(source) {
  const sections = [{ heading: '( preamble )', start: 0, bodyStart: 0, norm: '' }]
  for (const match of source.matchAll(HEADING_RE)) {
    const title = (match[1] ?? match[2] ?? '').replace(/[{}]/g, '').trim()
    sections.push({ heading: title, start: match.index ?? 0, bodyStart: (match.index ?? 0) + match[0].length, norm: title.toLowerCase() })
  }
  for (let i = 0; i < sections.length; i++) sections[i].end = i + 1 < sections.length ? sections[i + 1].start : source.length
  return sections.filter(section => section.end > section.bodyStart || section.start === 0)
}

/* ---------------------------------------------------- 15. cite-context match */

/**
 * Compare each `\cite` sentence's topic words with the cited entry's title.
 * @param {string} tex - manuscript source.
 * @param {string} bibSource - raw .bib database.
 * @param {{ minSentenceTopics?: number, limit?: number }} [options]
 */
export function matchCiteContext(tex, bibSource, options = {}) {
  const source = String(tex ?? '')
  const minTopics = Math.max(3, Number(options.minSentenceTopics) || 5)
  const limit = Number(options.limit) || 40
  const indexed = lineIndex(source)
  const blank = blankMath(source)
  const spans = sentenceSpans(blank)
  const { entries } = parseBib(String(bibSource ?? ''))
  const topicsByKey = new Map()
  for (const entry of entries) {
    const topics = entryTopics(entry)
    if (topicSize(topics) >= 3) topicsByKey.set(entry.key, topics)
  }

  const findings = []
  const stats = { cites: 0, checked: 0, flagged: 0, entries: entries.length, multiKeySkipped: 0 }
  for (const match of blank.matchAll(CITE_RE)) {
    const keys = match[1].split(',').map(key => key.trim()).filter(Boolean)
    stats.cites += keys.length
    if (keys.length > 3) { stats.multiKeySkipped += 1; continue }
    const span = spanOf(spans, match.index ?? 0)
    if (span === null) continue
    const sentenceTopics = topicSet(span.text, { words: new Set(), grams: new Set() })
    if (topicSize(sentenceTopics) < minTopics) continue
    stats.checked += 1
    for (const key of keys) {
      const entryTopics = topicsByKey.get(key)
      if (entryTopics === undefined) continue // missing keys are bib.js's job
      const shared = topicOverlap(sentenceTopics, entryTopics)
      if (shared === 0) {
        stats.flagged += 1
        const line = indexed.at(match.index ?? 0)
        const entry = entries.find(e => e.key === key)
        findings.push({
          id: 'cite_context_mismatch',
          severity: 'low',
          line,
          key,
          message: `\\cite{${key}} 所在句的主题词与条目「${clip(displayTitle(entry), 60)}」零重合——可能挂错文献。`,
          fix: '核对键名与句子论述对象；确属同主题可忽略（概述句与标题措辞可以完全不交叠）。',
          excerpt: clip(span.text, 110),
        })
      }
    }
  }
  const { verdict, findings: sorted, note } = summarize(findings,
    stats.checked === 0
      ? '没有可核对的引用句（句子太短或库里没有带标题的条目）。'
      : `核对 ${stats.checked} 处引用语境，${stats.flagged} 处主题词零重合——低置信提示，供人工复核，不代表一定错引。`)
  return { ok: true, verdict, stats, findings: sorted.slice(0, limit), note }
}

/* ------------------------------------------------------ 16. citation density */

/**
 * Per-section citation density and pile-up detection.
 * @param {string} tex - manuscript source.
 * @param {{ pileUp?: number, minWords?: number, limit?: number }} [options]
 */
export function citeDensity(tex, options = {}) {
  const source = String(tex ?? '')
  const pileUp = Math.max(2, Number(options.pileUp) || 6)
  const minWords = Math.max(20, Number(options.minWords) || 120)
  const limit = Number(options.limit) || 40
  const indexed = lineIndex(source)
  const blank = blankMath(source)
  const sections = splitSections(source)

  // cite occurrences with their key count
  const cites = []
  for (const match of blank.matchAll(CITE_RE)) {
    const keys = match[1].split(',').map(key => key.trim()).filter(Boolean)
    if (keys.length > 0) cites.push({ at: match.index ?? 0, keys })
  }

  const findings = []
  const rows = []
  let totalWords = 0
  for (const section of sections) {
    const body = blank.slice(section.bodyStart, section.end)
    const unit = counts(body).units
    totalWords += unit
    const own = cites.filter(cite => cite.at >= section.bodyStart && cite.at < section.end)
    const keyCount = own.reduce((sum, cite) => sum + cite.keys.length, 0)
    rows.push({
      section: section.heading,
      line: indexed.at(section.start),
      words: unit,
      citeCommands: own.length,
      cites: keyCount,
      per1k: unit > 0 ? Math.round(keyCount / unit * 1000 * 10) / 10 : 0,
    })
    if (MUST_CITE.test(section.norm || section.heading) && keyCount === 0 && unit >= minWords) {
      findings.push({
        id: 'section_no_cite',
        severity: 'medium',
        line: indexed.at(section.start),
        section: section.heading,
        message: `「${clip(section.heading, 40)}」约 ${unit} 词却没有任何引用——${/discuss|讨论|结论|conclusion/i.test(section.heading) ? '讨论/结论段的断言应有文献或自身结果支撑' : '引言/相关工作通常需要交代前人工作'}。`,
        fix: '补充对照文献，或把无依据的泛化断言落到自身实验上。',
      })
    }
  }

  // paragraphs: blank-line separated spans in the blanked source
  const paragraphs = blank.split(/\n[ \t]*\n/)
  let at = 0
  for (const paragraph of paragraphs) {
    const start = at
    at += paragraph.length + (blank.slice(at + paragraph.length).match(/^\n[ \t]*\n/)?.[0].length ?? 0)
    const own = cites.filter(cite => cite.at >= start && cite.at < start + paragraph.length)
    const keyCount = own.reduce((sum, cite) => sum + cite.keys.length, 0)
    if (keyCount >= pileUp) {
      findings.push({
        id: 'cite_pileup',
        severity: 'medium',
        line: indexed.at(start),
        message: `一个自然段堆了 ${keyCount} 个引用键（≥ ${pileUp}）——读者无法分辨哪条支撑哪个论点。`,
        fix: '拆句分散引用，或只保留直接支撑本段论点的 2–3 条。',
        excerpt: clip(paragraph, 110),
      })
    }
  }

  const overall = rows.reduce((sum, row) => sum + row.cites, 0)
  const stats = {
    sections: rows.length,
    words: totalWords,
    citeCommands: cites.length,
    cites: overall,
    per1k: totalWords > 0 ? Math.round(overall / totalWords * 1000 * 10) / 10 : 0,
    flagged: findings.length,
    rows,
  }
  const { verdict, findings: sorted, note } = summarize(findings,
    `全文 ${totalWords} 词 / ${overall} 处引用（${stats.per1k}/千词）；分布明细见 stats.rows，异常 ${findings.length} 处。`)
  return { ok: true, verdict, stats, findings: sorted.slice(0, limit), note }
}

/* --------------------------------------------------------- 17. freshness */

/**
 * Recency distribution of the database. Reports the shape only — it never
 * judges whether "a classic is missing" from years alone.
 * @param {string} bibSource - raw .bib text.
 * @param {{ nowYear?: number, limit?: number }} [options]
 */
export function bibFreshness(bibSource, options = {}) {
  const nowYear = Number(options.nowYear) || new Date().getFullYear()
  const limit = Number(options.limit) || 30
  const { entries } = parseBib(String(bibSource ?? ''))
  const years = []
  const missingYear = []
  for (const entry of entries) {
    const raw = entry.fields.find(f => f.name === 'year')?.value?.trim() ?? ''
    if (/^\d{4}$/.test(raw)) years.push({ key: entry.key, year: Number(raw) })
    else missingYear.push(entry.key)
  }
  const sorted = [...years].sort((a, b) => a.year - b.year)
  const recent5 = years.filter(row => row.year >= nowYear - 4).length
  const median = sorted.length > 0 ? sorted[Math.floor(sorted.length / 2)].year : 0
  const buckets = {}
  for (const { year } of years) {
    const base = Math.floor(year / 5) * 5
    buckets[`${base}-${base + 4}`] = (buckets[`${base}-${base + 4}`] ?? 0) + 1
  }
  const findings = []
  // Distribution report only (info): oldest entries named, no judgement attached.
  for (const row of sorted.slice(0, 3)) {
    findings.push({
      id: 'freshness_oldest',
      severity: 'info',
      line: 0,
      key: row.key,
      message: `最早条目 ${row.key}（${row.year} 年）——仅供核对是否确需保留。`,
      fix: '不需要行动：年份本身不构成删留依据。',
    })
  }
  const stats = {
    entries: entries.length,
    withYear: years.length,
    missingYear: missingYear.length,
    recent5,
    recent5Ratio: years.length > 0 ? Math.round(recent5 / years.length * 100) / 100 : 0,
    earliest: sorted[0]?.year ?? 0,
    latest: sorted[sorted.length - 1]?.year ?? 0,
    median,
    nowYear,
    buckets,
  }
  const note = years.length === 0
    ? '没有解析到有效四位年份，无法统计分布。'
    : `近五年（${nowYear - 4}–${nowYear}）占 ${stats.recent5Ratio * 100}%；最早 ${stats.earliest}、最新 ${stats.latest}、中位 ${median}。只报告分布，不做"该引哪年"的断言。`
  return { ok: true, verdict: 'pass', stats, findings: findings.slice(0, limit), note }
}

/* ----------------------------------------------------- 18. claim coverage */

/**
 * Map strong-assertion words to the nearest citation and report a coverage
 * matrix plus the gap list.
 * @param {string} tex - manuscript source.
 * @param {{ window?: number, limit?: number }} [options] - `window` = how many
 *   following sentences may carry the citation; default 1.
 */
export function claimCoverage(tex, options = {}) {
  const source = String(tex ?? '')
  const window = Math.max(0, Number.isFinite(Number(options.window)) ? Number(options.window) : 1)
  const limit = Number(options.limit) || 60
  const indexed = lineIndex(source)
  const blank = blankMath(source)
  const spans = sentenceSpans(blank)

  const cites = []
  for (const match of blank.matchAll(CITE_RE)) {
    for (const raw of match[1].split(',')) {
      const key = raw.trim()
      if (key.length > 0) cites.push({ at: match.index ?? 0, key })
    }
  }

  const matrix = []
  const gaps = []
  let claims = 0
  for (let i = 0; i < spans.length; i++) {
    const span = spans[i]
    if (!span.prose) continue
    const found = new Set()
    for (const match of span.text.matchAll(new RegExp(STRONG.source, 'gi'))) found.add(match[0].toLowerCase())
    if (found.size === 0) continue
    claims += 1
    const near = cites.filter(cite => cite.at >= span.start && cite.at < (spans[i + window]?.end ?? span.end + 1))
    const row = {
      line: indexed.at(span.start),
      excerpt: clip(span.text, 120),
      claims: [...found],
      cites: near.map(cite => cite.key),
      covered: near.length > 0,
    }
    matrix.push(row)
    if (!row.covered) gaps.push(row)
  }
  const findings = gaps.map(row => ({
    id: 'claim_uncovered',
    severity: 'low',
    line: row.line,
    message: window === 0
      ? `强主张「${row.claims.join('/')}」所在句内没有 \\cite 支撑。`
      : `强主张「${row.claims.join('/')}」本句及后 ${window} 句内没有 \\cite 支撑。`,
    fix: '补文献，或把表述落回自身实验数据；作者自证的结论可忽略。',
    excerpt: row.excerpt,
  }))
  const stats = {
    sentences: spans.length,
    claims,
    covered: matrix.length - gaps.length,
    uncovered: gaps.length,
    coverageRatio: matrix.length > 0 ? Math.round((matrix.length - gaps.length) / matrix.length * 100) / 100 : 1,
  }
  const { verdict, note } = summarize(findings,
    matrix.length === 0
      ? '没有发现强断言句。'
      : `强主张 ${claims} 条，${stats.covered} 条邻近有引用，缺口 ${gaps.length} 条；矩阵见 matrix。`)
  return { ok: true, verdict, stats, matrix: matrix.slice(0, limit), gaps: gaps.slice(0, limit), findings, note }
}

/* ------------------------------------------------------ 19. id cross-check */

const DOI_OK = /^10\.\d{4,9}\.\d+\/\S+$|^10\.\d{4,9}\/\S+$/

function stripDoi(value) {
  return String(value ?? '').trim()
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
    .replace(/^doi\s*:\s*/i, '')
}

/**
 * Offline identifier consistency: DOI syntax, arXiv id vs year, volume/number/
 * pages plausibility, URL/DOI conflicts.
 * @param {string} bibSource - raw .bib text.
 * @param {{ nowYear?: number, limit?: number }} [options]
 */
export function crossCheckIds(bibSource, options = {}) {
  const nowYear = Number(options.nowYear) || new Date().getFullYear()
  const limit = Number(options.limit) || 60
  const { entries } = parseBib(String(bibSource ?? ''))
  const findings = []
  const add = (id, severity, line, key, message, fix, extra = {}) => findings.push({ id, severity, line, key, message, fix, ...extra })
  const field = (entry, name) => entry.fields.find(f => f.name === name)

  for (const entry of entries) {
    const yearRaw = field(entry, 'year')?.value?.trim() ?? ''
    const year = /^\d{4}$/.test(yearRaw) ? Number(yearRaw) : null

    // DOI syntax
    const doiField = field(entry, 'doi')
    if (doiField !== undefined) {
      const doi = stripDoi(doiField.value)
      if (doi !== '' && !DOI_OK.test(doi)) {
        add('doi_format', 'warn', doiField.line, entry.key, `DOI「${doi}」不像合法的裸 DOI（应为 10.xxxx/后缀，无空格）。`, '核对是否复制了整段 URL 或带了说明文字。', { doi })
      }
      if (doi !== '' && (/\s/.test(doi) || /[.,;]$/.test(doi))) {
        add('doi_format', 'warn', doiField.line, entry.key, `DOI 末尾带了标点或含空格：「${clip(doi, 50)}」。`, '去掉尾巴标点再入库。', { doi })
      }
    }

    // arXiv id vs year
    const eprint = field(entry, 'eprint')?.value?.trim() ?? ''
    if (eprint !== '') {
      const modern = /^(\d{2})(\d{2})\.\d{4,5}(?:v\d+)?$/i.exec(eprint)
      const legacy = /^[a-z-]+\/\d{7}$/i.exec(eprint)
      if (modern === null && legacy === null) {
        add('arxiv_format', 'warn', entry.line, entry.key, `arXiv 编号「${eprint}」既不是新式 YYMM.NNNNN 也不是旧式 archive/NNNNNNN。`, '核对编号抄写。', { eprint })
      } else if (modern !== null) {
        const month = Number(modern[2])
        if (month < 1 || month > 12) add('arxiv_month', 'warn', entry.line, entry.key, `arXiv 编号月份段「${modern[2]}」不在 01–12。`, '核对编号。', { eprint })
        if (year !== null) {
          const idYear = 2000 + Number(modern[1])
          if (Math.abs(idYear - year) > 1) {
            add('arxiv_year_mismatch', 'warn', entry.line, entry.key, `arXiv 编号是 ${idYear} 年，year 字段却是 ${year}——通常同行评审版可晚 1 年，差太多要核对。`, '确认 year 指预印本还是正式版，或拆成两条。', { eprint, year })
          }
        }
      }
    }

    // volume / number / pages plausibility
    const volume = field(entry, 'volume')?.value?.trim() ?? ''
    const number = field(entry, 'number')?.value?.trim() ?? ''
    const pages = field(entry, 'pages')?.value?.trim() ?? ''
    if (volume !== '' && !/^\d{1,4}$/.test(volume)) {
      add('volume_format', 'warn', entry.line, entry.key, `卷号「${volume}」不是 1–4 位整数。`, '卷号写纯数字，Vol. 前缀交给样式。', { volume })
    }
    if (number !== '' && !/^\d{1,4}$/.test(number) && !/^\d{1,4}[-–]\d{1,4}$/.test(number)) {
      add('number_format', 'info', entry.line, entry.key, `期号「${number}」含非数字内容。`, '核对是否把卷写进了期号。', { number })
    }
    if (entry.type === 'article' && number !== '' && volume === '') {
      add('article_no_volume', 'info', entry.line, entry.key, '有期号 number 但缺卷号 volume（期刊文章通常两者都要）。', '补 volume 或确认该刊不编卷。')
    }
    if (pages !== '' && !PAGES_OK.test(pages)) {
      add('pages_format', 'warn', entry.line, entry.key, `页码「${pages}」既不是单页也不是 n--m 范围。`, '写成 12--34 形式（字母编号如 L21 可保留）。', { pages })
    }
    // year plausibility
    if (year !== null) {
      if (year > nowYear + 1) add('year_future', 'warn', entry.line, entry.key, `year=${year} 在当前年份（${nowYear}）之后。`, '核对是否把访问年份写成了出版年。', { year })
      if (year < 1500) add('year_ancient', 'info', entry.line, entry.key, `year=${year} 早于 1500，若非历史文献请核对。`, '', { year })
    }

    // URL vs DOI
    const urlField = field(entry, 'url')
    if (urlField !== undefined && doiField !== undefined) {
      const url = String(urlField.value ?? '').trim()
      const doi = stripDoi(doiField.value)
      const urlDoi = /doi\.org\/(10\.\S+)/i.exec(url)?.[1] ?? ''
      if (urlDoi !== '') {
        if (urlDoi.replace(/\/$/, '') !== doi) {
          add('url_doi_conflict', 'high', urlField.line, entry.key, `url 指向 DOI ${urlDoi}，与 doi 字段 ${doi} 不一致——两者至少有一个抄错。`, '统一为同一个 DOI。', { url, doi })
        } else {
          add('url_doi_duplicate', 'info', urlField.line, entry.key, 'url 就是 doi.org 的 DOI 链接，与 doi 字段重复。', '删掉 url，doi 字段已足够。', { doi })
        }
      } else {
        add('url_and_doi', 'info', urlField.line, entry.key, 'url 与 doi 并存且不冲突；有 DOI 时 url 多余（出版商页/库页除外）。', '确认 url 是否仍需要。', { doi })
      }
    }
  }

  const { verdict, findings: sorted, note } = summarize(findings,
    `离线互校完成：${entries.length} 条；发现 ${findings.length} 处标识符疑点。`)
  return { ok: true, verdict, stats: { entries: entries.length, flagged: findings.length }, findings: sorted.slice(0, limit), note }
}

/* ------------------------------------------------------ 20. online verify */

const TITLE_OVERLAP_MIN = 0.5

function normTitle(text) {
  return new Set(tokens(String(text ?? '')).filter(token => token.length >= 2 && !STOPWORDS.has(token)))
}

function overlapRatio(a, b) {
  if (a.size === 0 || b.size === 0) return 0
  let shared = 0
  for (const token of a) if (b.has(token)) shared += 1
  return shared / Math.min(a.size, b.size)
}

/**
 * Verify entry metadata online (Crossref, optionally Semantic Scholar) and
 * degrade to `crossCheckIds` when the network is unavailable or unauthorized.
 * @param {string} bibSource - raw .bib text.
 * @param {{ verify?: boolean, provider?: 'crossref'|'s2', timeoutMs?: number,
 *           maxVerify?: number, fetchImpl?: Function, mailto?: string,
 *           cache?: Record<string, {title: string, year: number|null, authors: string[]}> }} [options]
 *        `cache` is an optional caller-owned object keyed by `provider:doi`. Successful
 *        remote lookups are memoised so repeated verifications skip the network.
 */
export async function verifyMetadata(bibSource, options = {}) {
  const provider = options.provider === 's2' ? 's2' : 'crossref'
  const timeoutMs = Number(options.timeoutMs) || 9000
  const maxVerify = Math.max(1, Number(options.maxVerify) || 10)
  const fetchImpl = options.fetchImpl ?? (typeof fetch === 'function' ? fetch : null)
  const cache = options.cache && typeof options.cache === 'object' ? options.cache : null
  let cacheHits = 0
  const { entries } = parseBib(String(bibSource ?? ''))
  const targets = entries.filter(entry => {
    const doi = stripDoi(entry.fields.find(f => f.name === 'doi')?.value)
    return doi !== '' && /^10\./.test(doi)
  }).slice(0, maxVerify)

  if (options.verify !== true || fetchImpl === null) {
    const offline = crossCheckIds(bibSource, options)
    return {
      ok: true,
      online: false,
      degraded: true,
      reason: options.verify !== true ? 'verify 未开启（默认离线）' : '当前环境没有可用的 fetch',
      verdict: offline.verdict,
      stats: { ...offline.stats, verified: 0, skippedNoDoi: entries.length - targets.length },
      findings: offline.findings,
      note: `未联网：已降级为第 19 项的离线格式互校。开启联网核验需要授权访问 Crossref / Semantic Scholar。`,
    }
  }

  const findings = []
  const checked = []
  let verified = 0
  let networkError = 0
  for (const entry of targets) {
    const doi = stripDoi(entry.fields.find(f => f.name === 'doi')?.value)
    const localTitle = displayTitle(entry)
    const localYear = Number(entry.fields.find(f => f.name === 'year')?.value?.trim()) || null
    const cacheKey = `${provider}:${doi}`
    const cached = cache !== null ? cache[cacheKey] : undefined
    let remote
    if (cached !== undefined) {
      remote = cached
      cacheHits += 1
    } else {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      try {
        const url = provider === 's2'
          ? `https://api.semanticscholar.org/graph/v1/paper/DOI:${encodeURIComponent(doi)}?fields=title,year,authors`
          : `https://api.crossref.org/works/${encodeURIComponent(doi)}${options.mailto ? `?mailto=${encodeURIComponent(options.mailto)}` : ''}`
        const response = await fetchImpl(url, { signal: controller.signal, headers: { accept: 'application/json' } })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const payload = await response.json()
        remote = provider === 's2'
          ? { title: payload.title ?? '', year: payload.year ?? null, authors: (payload.authors ?? []).map(a => a.name ?? '') }
          : {
            title: payload.message?.title?.[0] ?? '',
            year: payload.message?.issued?.['date-parts']?.[0]?.[0] ?? null,
            authors: (payload.message?.author ?? []).map(a => a.family ?? ''),
          }
        if (cache !== null) cache[cacheKey] = remote
      } catch (error) {
        networkError += 1
        if (networkError === 1) {
          findings.push({
            id: 'meta_unreachable',
            severity: 'info',
            line: entry.line,
            key: entry.key,
            message: `在线核验失败（${String(error?.message ?? error).slice(0, 80)}）——网络不可用或被拦截。`,
            fix: '改用第 19 项离线互校，或检查网络/代理后重试。',
          })
        }
        clearTimeout(timer)
        continue
      } finally {
        clearTimeout(timer)
      }
    }
    {
      verified += 1
      const ratio = overlapRatio(normTitle(localTitle), normTitle(remote.title))
      const row = { key: entry.key, doi, titleMatch: Math.round(ratio * 100) / 100, remoteYear: remote.year, localYear }
      checked.push(row)
      if (ratio < TITLE_OVERLAP_MIN) {
        findings.push({
          id: 'meta_title_mismatch',
          severity: 'medium',
          line: entry.line,
          key: entry.key,
          message: `DOI ${doi} 在 ${provider === 's2' ? 'Semantic Scholar' : 'Crossref'} 的标题与本地条目仅 ${Math.round(ratio * 100)}% 重合：远端「${clip(remote.title, 70)}」。`,
          fix: '可能挂错 DOI；核对后更正本地条目。',
          remoteTitle: remote.title,
        })
      }
      if (remote.year !== null && localYear !== null && Math.abs(remote.year - localYear) > 0) {
        findings.push({
          id: 'meta_year_mismatch',
          severity: 'medium',
          line: entry.line,
          key: entry.key,
          message: `DOI ${doi} 远端年份 ${remote.year}，本地 year=${localYear}。`,
          fix: '在线版年份常晚于预印本；确认指的是哪一版。',
        })
      }
    }
  }

  // Network was attempted but every request failed → full degrade.
  if (verified === 0 && networkError > 0 && targets.length > 0) {
    const offline = crossCheckIds(bibSource, options)
    return {
      ok: true,
      online: false,
      degraded: true,
      reason: '在线核验全部失败（无网/被拒），自动降级',
      verdict: offline.verdict,
      stats: { ...offline.stats, verified: 0, attempted: targets.length, skippedNoDoi: entries.length - targets.length },
      findings: offline.findings,
      note: '无网：已降级为第 19 项的离线格式互校。',
    }
  }

  const stats = {
    entries: entries.length,
    candidates: targets.length,
    verified,
    mismatches: findings.filter(f => f.id !== 'meta_unreachable').length,
    networkErrors: networkError,
    skippedNoDoi: entries.length - targets.length,
    provider,
    cacheHits,
  }
  const { verdict, note } = summarize(findings,
    verified === 0
      ? '没有可核验的 DOI 条目。'
      : `已核对 ${verified}/${targets.length} 条（${provider === 's2' ? 'Semantic Scholar' : 'Crossref'}${cacheHits > 0 ? `，缓存命中 ${cacheHits}` : ''}），疑点 ${stats.mismatches} 处。`)
  return { ok: true, online: true, degraded: false, verdict, stats, findings, checked, note }
}
