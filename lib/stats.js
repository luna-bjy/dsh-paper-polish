/**
 * Deterministic statistical-reporting checker: a zero-token, offline, read-only
 * pass over the numbers that reviewers actually reject manuscripts for — p-value
 * notation (leading zero, capitalisation, p = 0), confidence intervals, effect
 * sizes (label/value contradictions, mixed notation), sample-size formatting,
 * test-statistic formatting (t/F/r/χ² degrees of freedom and spacing), and
 * multiple-comparison disclosure. LaTeX inline italic symbols (\textit{p}) and
 * escaped percent signs (95\% CI) are recognised instead of being blanked.
 *
 * Grounded in APA 7, Nature and IEEE reporting conventions. The design follows
 * the same high-precision discipline as grammar.js: every rule needs concrete
 * textual evidence, so style advice stays `info` and only unambiguous errors
 * (p = 0, a "large effect" whose d is small) reach `warn`. Nothing is rewritten.
 *
 * `style` chooses the house convention for the leading zero:
 *   - 'numeric' (default): p < 0.05, 95% CI — a leading zero is expected.
 *   - 'apa':              p < .05        — values that cannot exceed 1 drop it.
 * Mixed forms in one manuscript are always flagged regardless of `style`.
 *
 * Pure functions, no I/O, JSON-lossless returns.
 * @module
 */

/* --------------------------------------------------------------- helpers */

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

/** Blank maths/code/URLs with spaces, keeping length and newlines intact. */
function blankProtected(source) {
  const patterns = [
    /```[\s\S]{0,20000}?```/g,
    /\\\[[\s\S]{0,8000}?\\\]/g,
    /\\\([\s\S]{0,2000}?\\\)/g,
    /\$\$[\s\S]{0,8000}?\$\$/g,
    /\$[^$\n]{1,600}\$/g,
    /`[^`\n]{1,400}`/g,
    /(?:https?|ftp):\/\/[^\s<>"'）】]+/g,
    /\\[A-Za-z]+\{[^}\n]{0,200}\}/g,
  ]
  let out = String(source ?? '')
  // A single-letter inline macro such as \textit{p} or \emph{r} is how LaTeX
  // writes an italic statistic symbol. Keep the letter at its exact offset so
  // p-value checks still see it; only the command wrapper is blanked.
  out = out.replace(/\\[A-Za-z]+\{([A-Za-z])\}/g, m => `${' '.repeat(m.length - 2)}${m[m.length - 2]} `)
  for (const re of patterns) out = out.replace(re, m => m.replace(/[^\n]/g, ' '))
  return out
}

// A leading letter/backslash guard keeps words such as "subgroup = .05" or
// "group=2" from being read as the statistic symbol p.
const P_TOKEN = /(?<![A-Za-z\\])([Pp])(\s*)([<>=≤≥])(\s*)(\.?\d+(?:\.\d+)?)/g
const NUM = /\.?\d+(?:\.\d+)?/

/** Cohen benchmarks; only used when a label and a value co-occur in one sentence. */
const EFFECT_BANDS = {
  d: { small: [0.2, 0.5], medium: [0.5, 0.8], large: [0.8, Infinity] },
  r: { small: [0.1, 0.3], medium: [0.3, 0.5], large: [0.5, Infinity] },
}

/* ----------------------------------------------------------------- rules */

/**
 * Check statistical reporting in one manuscript.
 * @param {string} source - raw text (LaTeX/Markdown tolerated; maths is blanked).
 * @param {{ style?: 'numeric'|'apa', limit?: number }} [options]
 * @returns {object} `{ ok, verdict, style, stats, findings, note }` — JSON-lossless.
 */
export function checkStats(source, options = {}) {
  const src = String(source ?? '')
  const limit = Number.isFinite(Number(options.limit)) && Number(options.limit) > 0
    ? Math.floor(Number(options.limit)) : 80
  const style = options.style === 'apa' ? 'apa' : 'numeric'
  const expectZero = style === 'numeric'

  const starts = lineStarts(src)
  const text = blankProtected(src)
  const findings = []
  const counts = {}

  const add = (id, severity, index, { excerpt, message, fix }) => {
    counts[id] = (counts[id] ?? 0) + 1
    findings.push({
      id,
      severity,
      line: index >= 0 ? lineOf(starts, index) : 0,
      excerpt: String(excerpt ?? '').replace(/\s+/g, ' ').trim().slice(0, 96),
      message,
      fix,
    })
  }
  const window = (index, size = 48) => src.slice(Math.max(0, index - 8), Math.min(src.length, index + size))

  const seen = { zeroWith: 0, zeroWithout: 0, upper: 0, lower: 0, ciTight: 0, ciLoose: 0 }
  const pTokens = []

  // ---- 1. p-values ------------------------------------------------------
  for (const m of text.matchAll(P_TOKEN)) {
    const [, letter, gap1, op, gap2, rawNum] = m
    const num = rawNum.replace(/^0+/, '') || '0'
    pTokens.push({ at: m.index, op, value: Number(rawNum) })
    if (!gap1 || !gap2) {
      add('p_spacing', 'info', m.index, {
        excerpt: m[0],
        message: `p 值与比较符之间建议留空格：「${m[0]}」。`,
        fix: `写成「${letter} ${op} ${rawNum}」。`,
      })
    }
    // Leading-zero bookkeeping (only for '=' claims; inequalities use the same
    // number form, so both are counted for consistency).
    if (rawNum.startsWith('.')) seen.zeroWithout += 1
    else seen.zeroWith += 1
    if (letter === 'P') seen.upper += 1
    else seen.lower += 1

    // p can never equal exactly zero — this is an error, not a style choice.
    if (op === '=' && /^0+(?:\.0+)?$/.test(rawNum)) {
      add('p_equals_zero', 'warn', m.index, {
        excerpt: m[0],
        message: `p 不可能精确等于 0：「${m[0]}」不成立。`,
        fix: `按期刊要求写「${letter} < ${expectZero ? '0.001' : '.001'}」。`,
      })
      continue
    }
    // Style deviation (info) — suppressed below when a mixed form is reported.
    const missingZero = rawNum.startsWith('.')
    if ((expectZero && missingZero) || (!expectZero && !missingZero && rawNum !== '0')) {
      add('p_zero_style', 'info', m.index, {
        excerpt: m[0],
        message: `${style === 'apa' ? 'APA 体例' : '当前体例'}下 p 值应${expectZero ? '保留' : '省略'}前导零：「${m[0]}」。`,
        fix: expectZero ? `写成「${letter} ${op} 0${num}」。` : `写成「${letter} ${op} .${num.replace(/^\./, '')}」。`,
      })
    }
    if (letter === 'P') {
      add('p_case', 'info', m.index, {
        excerpt: m[0],
        message: `统计符号 p 习惯用小写：「${m[0]}」。`,
        fix: `写成「p ${op} ${rawNum}」。`,
      })
    }
  }

  // Mixed forms are unambiguous: one manuscript must not switch conventions.
  if (seen.zeroWith > 0 && seen.zeroWithout > 0) {
    add('p_zero_mixed', 'warn', -1, {
      excerpt: `p < 0.05 / p < .05`,
      message: `同一稿件混用了带前导零与省略前导零的 p 值（${seen.zeroWith} 处带 / ${seen.zeroWithout} 处省）。`,
      fix: `全文统一为一种：数字体例用 0.05，APA 体例用 .05。`,
    })
  }
  if (seen.upper > 0 && seen.lower > 0) {
    add('p_case_mixed', 'warn', -1, {
      excerpt: 'P / p',
      message: `同一稿件混用了大写 P 与小写 p（${seen.upper} / ${seen.lower}）。`,
      fix: '全文统一大小写（统计学惯例为小写斜体 p）。',
    })
  }

  // ---- 2. confidence intervals -----------------------------------------
  // LaTeX writes the percent sign as \%, so "95\% CI" must be recognised too.
  const ciRe = /(\d{2,3})\s*(\\?%)\s*(CI)\b/gi
  for (const m of text.matchAll(ciRe)) {
    // Canonical form is "95% CI": no gap before %, one gap after it.
    const beforeCI = m[0].slice(m[1].length, m[0].toLowerCase().indexOf('ci'))
    const gapBeforePct = /^\s/.test(beforeCI)
    const gapAfterPct = beforeCI.endsWith(' ')
    if (gapBeforePct || !gapAfterPct) {
      seen.ciLoose += 1
      add('ci_spacing', 'info', m.index, {
        excerpt: m[0],
        message: `置信区间规范写法是「${m[1]}${m[2]} CI」（% 紧贴数字、与 CI 留一格）：「${m[0]}」。`,
        fix: `写成「${m[1]}${m[2]} CI」。`,
      })
    } else {
      seen.ciTight += 1
    }
    // APA brackets: a decimal following the CI label without '[' is a range
    // written in prose form; flag it as a notation choice.
    const tail = text.slice(m.index + m[0].length, m.index + m[0].length + 48)
    const bare = tail.match(/^\s*[:=]?\s*(\d+\.\d+)\s*[-–—]\s*(\d+\.\d+)/)
    if (bare && !tail.slice(0, bare.index).includes('[')) {
      add('ci_bracket', 'info', m.index, {
        excerpt: m[0] + tail.slice(0, bare.index + bare[0].length),
        message: `区间建议用方括号表示：「${m[0]} ${bare[0]}」。`,
        fix: `写成「${m[1]}${m[2]} CI [${bare[1]}, ${bare[2]}]」。`,
      })
    }
  }

  // A bracketed range written with a hyphen instead of a comma / en dash.
  for (const m of text.matchAll(/\[\s*(\d+\.\d+)\s*[-–—]\s*(\d+\.\d+)\s*\]/g)) {
    add('ci_dash', 'info', m.index, {
      excerpt: m[0],
      message: `方括号区间用逗号分隔更稳妥：「${m[0]}」。`,
      fix: `写成「[${m[1]}, ${m[2]}]」。`,
    })
  }

  // ---- 2b. test statistics ---------------------------------------------
  // t(28) = 2.31, F(2, 45) = 4.21, r(48) = .32, χ²(1) = 5.02. The degrees of
  // freedom and the spacing around the comparison follow the same convention
  // as p values; every finding here is style-only (info).
  const statRe = /(?<![A-Za-z\\])(χ\^?2|χ²|t|F|r)(\s*)\(\s*(\d+)(?:(\s*,\s*)(\d+))?\s*\)(\s*)([=<>≤≥])(\s*)(\.?\d+(?:\.\d+)?)/g
  let testStats = 0
  for (const m of text.matchAll(statRe)) {
    const [, symbol, preParen, df1, comma, df2, postParen, op, postOp, value] = m
    testStats += 1
    const df = df2 === undefined ? df1 : `${df1}, ${df2}`
    const canonical = symbol === 'χ2' || symbol === 'χ^2' ? `χ²(${df})` : `${symbol}(${df})`
    if (preParen.length > 0) {
      add('stat_spacing', 'info', m.index, {
        excerpt: m[0],
        message: `统计量与自由度括号之间不留空格：「${m[0]}」。`,
        fix: `写成「${canonical} ${op} ${value}」。`,
      })
    }
    if (comma !== undefined && comma !== ', ') {
      add('df_spacing', 'info', m.index, {
        excerpt: m[0],
        message: `自由度之间用逗号加一个空格：「${m[0]}」。`,
        fix: `写成「${canonical}」。`,
      })
    }
    if (postParen.length === 0 || postOp.length === 0) {
      add('stat_spacing', 'info', m.index, {
        excerpt: m[0],
        message: `统计量与比较符两侧建议留空格：「${m[0]}」。`,
        fix: `写成「${canonical} ${op} ${value}」。`,
      })
    }
    if (symbol === 'χ2' || symbol === 'χ^2') {
      add('chi_notation', 'info', m.index, {
        excerpt: m[0],
        message: `卡方统计量建议用上标 χ²：「${m[0]}」。`,
        fix: `写成「χ²(${df})」。`,
      })
    }
  }

  // ---- 3. effect sizes --------------------------------------------------
  const effRe = /\b(Cohen'?s?\s+d|\bd\b|\br\b|ηp²|η²|eta\s+squared)\s*=\s*(\.?\d+(?:\.\d+)?)/gi
  const effectValues = []
  for (const m of text.matchAll(effRe)) {
    const label = m[1].toLowerCase().replace(/\s+/g, '')
    const kind = /d$|cohen/.test(label) ? 'd' : (/^r$/.test(label) ? 'r' : null)
    const value = Number(m[2])
    effectValues.push({ at: m.index, kind, value, raw: m[0] })
    if (!/\s=\s/.test(m[0])) {
      add('effect_spacing', 'info', m.index, {
        excerpt: m[0],
        message: `效应量与等号之间建议留空格：「${m[0]}」。`,
        fix: `写成「${m[1]} = ${m[2]}」。`,
      })
    }
  }

  // Label/value contradiction — only inside one sentence, and only when the
  // label and a value of the same metric are both explicit. Split on real
  // sentence ends (a period followed by whitespace/capital or end, CJK stops,
  // newlines), never on a decimal point: "d = 0.95" must stay intact.
  const sentences = text.split(/(?:\.(?=\s|$|[A-Z])|(?<=[。！？；;!?])\s*|\n+)/)
  let offset = 0
  for (const sentence of sentences) {
    const at = text.indexOf(sentence, offset)
    const sentenceStart = at >= 0 ? at : offset
    const hasLabel = /\b(large|medium|small)\b/i.test(sentence) || /(大|中|小)效应/.test(sentence)
    if (hasLabel) {
      for (const kind of ['d', 'r']) {
        const metric = new RegExp(`\\b${kind}\\s*=\\s*(\\.?\\d+(?:\\.\\d+)?)`, 'i').exec(sentence)
        if (!metric) continue
        const value = Number(metric[1])
        const bands = EFFECT_BANDS[kind]
        let label = null
        if (/\blarge\b/i.test(sentence) || /大效应/.test(sentence)) label = 'large'
        else if (/\bmedium\b/i.test(sentence) || /中效应/.test(sentence)) label = 'medium'
        else if (/\bsmall\b/i.test(sentence) || /小效应/.test(sentence)) label = 'small'
        if (!label) continue
        const [lo, hi] = bands[label]
        if (value < lo || value >= hi) {
          add('effect_label_mismatch', 'warn', sentenceStart + metric.index, {
            excerpt: sentence.trim().slice(0, 96),
            message: `效应量标签与数值不符：句称「${label}」但 ${kind} = ${metric[1]}（${kind} 的${label === 'large' ? '大' : label === 'medium' ? '中' : '小'}效应约为 ${lo}–${hi === Infinity ? '∞' : hi}）。`,
            fix: `核对数值或把标签改为与 ${metric[1]} 相符的档位。`,
          })
        }
      }
    }
    offset = sentenceStart + sentence.length
  }

  // Mixed eta-squared notation in one manuscript.
  const etaForms = new Set()
  if (/ηp²|partial eta/i.test(text)) etaForms.add('ηp²')
  if (/η²(?!p)/.test(text)) etaForms.add('η²')
  if (/eta\s+squared/i.test(text)) etaForms.add('eta squared')
  if (etaForms.size > 1) {
    add('effect_eta_mixed', 'info', -1, {
      excerpt: [...etaForms].join(' / '),
      message: `η² 记法不一致：${[...etaForms].join('、')}。`,
      fix: '全文统一一种记法（偏 η² 写作 ηp²）。',
    })
  }

  // ---- 4. sample size ---------------------------------------------------
  const nCases = new Set()
  for (const m of text.matchAll(/\b([nN])\s*=\s*(\d+)/g)) {
    nCases.add(m[1])
    if (!/\s=\s/.test(m[0])) {
      add('n_spacing', 'info', m.index, {
        excerpt: m[0],
        message: `样本量符号建议写成「${m[1]} = ${m[2]}」。`,
        fix: `写成「${m[1]} = ${m[2]}」并保持一致。`,
      })
    }
  }
  if (nCases.has('n') && nCases.has('N')) {
    add('n_case_mixed', 'info', -1, {
      excerpt: 'n / N',
      message: '同一稿件混用了 n 与 N 表示样本量。',
      fix: 'n 表示子样本、N 表示总体；若含义相同请统一。',
    })
  }

  // ---- 5. mean ± SD spacing --------------------------------------------
  for (const m of text.matchAll(/\d\s*±\s*\d/g)) {
    if (!/\s±\s/.test(m[0])) {
      add('pm_spacing', 'info', m.index, {
        excerpt: m[0],
        message: `± 两侧建议留空格：「${m[0]}」。`,
        fix: '写成「mean ± SD」形式的空格间隔。',
      })
    }
  }

  // ---- 6. multiple comparisons -----------------------------------------
  if (/\bmultiple (?:comparison|test)/i.test(text) || /\b\d{1,3}\s+tests?\b/i.test(text)) {
    if (!/bonferroni|holm|fdr|benjamini|false discovery|调整后?\s*p|校正/i.test(text)) {
      add('multiple_no_correction', 'info', -1, {
        excerpt: 'multiple comparisons',
        message: '提到多重比较但未说明校正方法。',
        fix: '写明 Bonferroni / Holm / FDR 等校正，或说明为何无需校正。',
      })
    }
  }

  /* ------------------------------------------------------------ verdict */
  const warns = findings.filter(f => f.severity === 'warn')
  const infos = findings.filter(f => f.severity === 'info')
  const verdict = warns.length > 0 ? 'warn' : 'pass'
  const rank = { warn: 0, info: 1 }
  const sorted = findings.sort((a, b) => (rank[a.severity] - rank[b.severity]) || (a.line - b.line))
  const shown = sorted.slice(0, limit)
  const rules = Object.keys(counts).sort()

  const note = findings.length === 0
    ? '未命中任何规则：p 值、置信区间、效应量、样本量的写法未见明确问题。'
    : `命中 ${findings.length} 处（${warns.length} warn / ${infos.length} info），覆盖 ${rules.length} 类规则；分数为启发式，不代表统计结论正确。`

  return {
    ok: true,
    verdict,
    style,
    stats: {
      findings: { warn: warns.length, info: infos.length },
      rules,
      byRule: counts,
      pValues: pTokens.length,
      ciCount: seen.ciTight + seen.ciLoose,
      ciTight: seen.ciTight,
      ciLoose: seen.ciLoose,
      effectCount: effectValues.length,
      testStats,
      words: (text.match(/[A-Za-z][A-Za-z'-]*/g) ?? []).length,
    },
    findings: shown,
    ...(sorted.length > limit ? { omitted: sorted.length - limit } : {}),
    note,
  }
}

export const STATS_RULE_COUNT = 19
