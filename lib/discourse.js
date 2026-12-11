/**
 * Cross-paragraph template detection.
 *
 * Every other AI-tell probe in this plugin looks at a sentence or a single
 * paragraph, and that is exactly where a modern model no longer shows itself. A
 * GPT-written methods section reads fine sentence by sentence: what gives it away is
 * that eight paragraphs each end with the same participle tail, each begin with
 * "However", and each are the same length. No per-sentence rule can see a distribution.
 *
 * This module looks only at relationships BETWEEN paragraphs. Five signals, each
 * deliberately rate-based (share of paragraphs, never a raw count) with a minimum
 * paragraph count, because a two-paragraph excerpt that happens to repeat a bridge
 * word is not evidence of a template and must not be scored as one.
 *
 * It never rewrites. It reports positions and the pattern to break.
 * @module
 */

import { maskProtected, splitSentences, tokenBag, bagOverlap, bagSize, counts } from './text.js'

/** Below this many paragraphs no distribution claim is made. */
const MIN_PARAGRAPHS = 4
/** Below this many paragraphs even the structural checks stay silent. */
const MIN_HARD_PARAGRAPHS = 6
/** Two skeletons this alike count as the same shape. */
const SKELETON_SIMILAR = 0.72
/** A closing shape shared by this share of paragraphs is a template. */
const CLOSER_SHARE = 0.45
const OPENER_SHARE = 0.45
/** Share of paragraphs that must open with the same bridge before it is spam. */
const TRANSITION_SHARE = 0.5
/** Sentence-count CV below this is metronomic. */
const RHYTHM_CV = 0.22
/** Two paragraphs this overlapping in content are a paraphrase loop. Measured as
 * Jaccard: ordinary neighbouring paragraphs sit near 0.10, so 0.35 already means
 * most of the wording was reused. */
const LOOP_OVERLAP = 0.35
/** … and only when enough tokens are actually shared, so a short paragraph cannot trigger it. */
const LOOP_MIN_SHARED = 8

/** Function words and punctuation survive; content words are dropped. */
const SKELETON_STOP = new Set(('a an the of in on at to for with by and or but as is are was were be been being this that these those it we they there which from into we\'re not no more most such can may might will would could should has have had do does did 的 了 和 与 或 是 在 对 从 我们 本文 该 其 之 以 而 并').split(/\s+/))
const CJK = /[\u3400-\u9fff]/

/**
 * Reduce a sentence to the shape of how it is built: punctuation positions plus the
 * function-word spine, so "…, underscoring its importance" and "…, highlighting its
 * role" collapse onto the same skeleton.
 * @param {string} sentence - raw sentence text.
 * @returns {string} a compact structural signature.
 */
export function skeletonOf(sentence) {
  const words = String(sentence ?? '').toLowerCase().match(/[A-Za-z'’]+|[\u3400-\u9fff]|[.,;:!?()“”"'’…—–]|%/g) ?? []
  const spine = []
  for (const token of words) {
    if (/[.,;:!?()…—–"'%]/.test(token)) { spine.push('P'); continue }
    if (/^\d+$/.test(token)) { spine.push('#'); continue }
    if (SKELETON_STOP.has(token)) spine.push(token)
    else if (token.length <= 3 && !CJK.test(token)) spine.push(token)
  }
  // Participle or relative-clause tails are the strongest template marker, keep them.
  const tail = /((?:ing|ed)\b[^.!?]{0,40})[.!?]?$/i.exec(String(sentence ?? ''))
  if (tail) spine.push('TAIL')
  const collapsed = spine.join(' ').replace(/(P )(P )+/g, 'P ')
  return collapsed.length > 220 ? collapsed.slice(0, 220) : collapsed
}

/** Token overlap of two skeletons, order-insensitive. */
function shapeSim(a, b) {
  const left = a.split(' ').filter(Boolean)
  const right = b.split(' ').filter(Boolean)
  if (left.length === 0 || right.length === 0) return 0
  const setA = new Set(left)
  const hits = right.filter(token => setA.has(token)).length
  return hits / Math.max(1, Math.min(left.length, right.length))
}

const BRIDGE_WORDS = /^(?:however|moreover|furthermore|additionally|nevertheless|nonetheless|thus|therefore|consequently|notably|importantly|overall|specifically|finally|in addition|by contrast|in contrast|taken together|然而|此外|因此|所以|综上|首先|其次|最后|值得注意的是|需要指出)/i
const TAIL_HEDGES = /(underscor\w+|highlight\w+|demonstrat\w+|suggest\w+|indicat\w+|confirm\w+|pointing to|paving the way|leaving room|setting the stage|which remains to be seen|有待(?:进一步)?(验证|考察)|仍有(?:待|空间)|为.{0,8}提供(?:了)?(?:参考|依据|思路))[^.!?]*[.!?]?$/iu

/** Split a manuscript into paragraphs the way the writer sees them. */
export function paragraphsOf(source, format = 'tex') {
  const { text } = maskProtected(String(source ?? ''))
  const lines = text.split('\n')
  const blocks = []
  let current = []
  let startLine = 1
  const flush = (endLine) => {
    const body = current.join('\n').trim()
    if (body.length > 0) {
      const visible = body.replace(/\s+/g, ' ').trim()
      if (visible.length >= 24) blocks.push({ text: visible, line: startLine, endLine })
    }
    current = []
  }
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    const heading = format === 'tex' ? /^\s*\\(sub)*section\*?\{/ : /^#{1,4}\s/
    if (line.trim() === '') { flush(index); startLine = index + 2; continue }
    if (heading.test(line) && current.length > 0) { flush(index); startLine = index + 1; continue }
    if (current.length === 0) startLine = index + 1
    current.push(line)
  }
  flush(lines.length)
  return blocks
}

/**
 * Scan for cross-paragraph templating.
 * @param {string} source - manuscript source.
 * @param {{ format?: string, minParagraphs?: number, limits?: object }} [options] - `limits` lets a project `.polishrc` tighten thresholds.
 * @returns {{ ok: boolean, verdict: string, score: number, stats: object, rows: object[], todos: string[], limitations: string[], coverage: object }} result.
 */
export function scanDiscourse(source, options = {}) {
  const format = options.format ?? 'tex'
  const limits = options.limits ?? {}
  const minBlocks = Number(limits.minParagraphs) > 0 ? Number(limits.minParagraphs) : MIN_PARAGRAPHS
  const { text: masked } = maskProtected(String(source ?? ''))
  const blocks = paragraphsOf(masked, format)
  const limitations = []
  const rows = []
  const skipped = String(source ?? '').trim().length === 0 ? 1 : 0

  if (blocks.length < minBlocks) {
    limitations.push(`段落数 ${blocks.length} 少于 ${minBlocks}，跨段分布类判断不成立，只报告可见模式`)
  }

  const shaped = blocks.map((block, index) => {
    const units = splitSentences(block.text).filter(entry => entry.kind === 'sentence')
    const lengths = units.map(entry => counts(entry.text).words + counts(entry.text).cjk / 2)
    const first = units[0]?.text ?? ''
    const last = units[units.length - 1]?.text ?? ''
    return {
      index: index + 1,
      line: block.line,
      sentences: units.length,
      chars: block.text.length,
      mean: lengths.length ? lengths.reduce((a, b) => a + b, 0) / lengths.length : 0,
      opener: skeletonOf(first),
      closer: skeletonOf(last),
      bridge: BRIDGE_WORDS.test(first.trim()) ? (first.trim().match(BRIDGE_WORDS)?.[0] ?? '').toLowerCase() : '',
      hedgedTail: TAIL_HEDGES.test(last) ? (last.match(TAIL_HEDGES)?.[0] ?? '').slice(0, 40) : '',
      bag: tokenBag(block.text),
    }
  })

  const stats = {
    paragraphs: blocks.length,
    sentences: shaped.reduce((sum, row) => sum + row.sentences, 0),
    withBridge: shaped.filter(row => row.bridge !== '').length,
    withHedgedTail: shaped.filter(row => row.hedgedTail !== '').length,
    cv: 0,
    longest: Math.max(0, ...shaped.map(row => row.chars)),
    shortest: shaped.length > 0 ? Math.min(...shaped.map(row => row.chars)) : 0,
  }
  const charMeans = shaped.map(row => row.mean).filter(value => value > 0)
  if (charMeans.length > 1) {
    const mean = charMeans.reduce((a, b) => a + b, 0) / charMeans.length
    const sd = Math.sqrt(charMeans.reduce((sum, value) => sum + (value - mean) ** 2, 0) / charMeans.length)
    stats.cv = Math.round((mean === 0 ? 0 : sd / mean) * 1000) / 1000
  }

  const share = (count) => blocks.length === 0 ? 0 : count / blocks.length
  const push = (rule, severity, paragraphs, evidence, message, fix, confidence) => {
    rows.push({
      rule, severity, paragraphs,
      lines: paragraphs.map(index => shaped[index - 1]?.line ?? 0).filter(Boolean).slice(0, 12),
      evidence: String(evidence ?? '').replace(/\s+/g, ' ').slice(0, 120),
      message, fix, confidence,
    })
  }

  /* 1 — a shared closing shape across paragraphs. */
  if (blocks.length >= MIN_HARD_PARAGRAPHS) {
    const clusters = clusterBy(shaped.map(row => row.closer))
    for (const [shape, members] of clusters) {
      const ratio = share(members.length)
      if (members.length >= Math.max(3, Math.ceil(blocks.length * 0.3)) && ratio >= (limits.closerShare ?? CLOSER_SHARE)) {
        const tailText = shaped[members[0] - 1]
        push('closer-monotony', members.length >= 5 ? 'high' : 'medium', members,
          tailText ? blocks[members[0] - 1].text.slice(-70) : shape,
          `${members.length}/${blocks.length} 段（${Math.round(ratio * 100)}%）用同一种收尾句式结束`,
          '把其中几段的结尾改成具体结果或数据，别都落在“验证了有效性”式的评价句上', 'observed')
      }
    }
    // A participle / hedge tail repeated at all is a strong marker even below a majority.
    const hedged = shaped.filter(row => row.hedgedTail !== '')
    if (hedged.length >= 3 && share(hedged.length) >= 0.3) {
      push('tail-hedge-repetition', 'medium', hedged.map(row => row.index), hedged[0].hedgedTail,
        `${hedged.length} 段以同一类拔高尾巴收束（如 “${hedged[0].hedgedTail}”）`,
        '保留一处即可，其余改为陈述该段自己的结论', 'observed')
    }
  }

  /* 2 — the same bridge word opening most paragraphs. */
  if (blocks.length >= minBlocks) {
    const byBridge = new Map()
    for (const row of shaped) {
      if (row.bridge === '') continue
      byBridge.set(row.bridge, [...(byBridge.get(row.bridge) ?? []), row.index])
    }
    for (const [word, members] of byBridge) {
      const ratio = share(members.length)
      if (members.length >= 3 && ratio >= (limits.transitionShare ?? TRANSITION_SHARE)) {
        push('transition-spam', ratio >= 0.7 ? 'high' : 'medium', members, word,
          `${members.length}/${blocks.length} 段（${Math.round(ratio * 100)}%）都以「${word}」起头`,
          '衔接靠内容推进而不是同一个转折词：多数段落直接以主语或结果开句', 'observed')
      }
    }
    const consecutive = longestRun(shaped.map(row => row.bridge !== ''))
    if (consecutive.run >= 4) {
      push('bridge-streak', 'medium', shaped.slice(consecutive.from, consecutive.to).map(row => row.index), shaped[consecutive.from]?.bridge ?? '',
        `连续 ${consecutive.run} 段都以衔接词开头`, '至少让其中两段直接开述事实', 'observed')
    }
  }

  /* 3 — paragraphs built the same way, over and over. */
  if (blocks.length >= MIN_HARD_PARAGRAPHS) {
    const openings = clusterBy(shaped.map(row => row.opener))
    for (const [shape, members] of openings) {
      const ratio = share(members.length)
      if (members.length >= Math.max(3, Math.ceil(blocks.length * 0.35)) && ratio >= (limits.openerShare ?? OPENER_SHARE)) {
        push('opening-monotony', 'medium', members, blocks[members[0] - 1].text.slice(0, 60),
          `${members.length}/${blocks.length} 段以同一句式起头`, '换掉其中两段的开头主语与信息顺序', 'observed')
        void shape
      }
    }
  }

  /* 4 — metronomic rhythm: every paragraph the same size. */
  if (blocks.length >= MIN_HARD_PARAGRAPHS) {
    const cv = limits.rhythmCv ?? RHYTHM_CV
    if (stats.cv > 0 && stats.cv < cv) {
      push('uniform-paragraphs', 'medium', shaped.map(row => row.index), `CV=${stats.cv}`,
        `各段句长节奏过于均匀（段内均长变异系数 ${stats.cv}，阈值 ${cv}）`,
        '人写东西有长段有短段：把某段压缩成两句，或把一段拆开补细节', 'derived')
    }
    const lengthCv = cvOf(shaped.map(row => row.chars))
    if (lengthCv > 0 && lengthCv < cv) {
      push('uniform-length', 'low', shaped.map(row => row.index), `CV=${lengthCv}`,
        `段落字数几乎一样（${shaped.map(row => row.chars).join('/')}）`, '不必刻意，但整版同宽读起来像模板', 'derived')
    }
  }

  /* 5 — the same thing said twice in different words. */
  if (blocks.length >= minBlocks) {
    const pairs = []
    for (let i = 0; i < shaped.length; i += 1) {
      for (let j = i + 1; j < Math.min(shaped.length, i + 4); j += 1) {
        // Jaccard, never overlap/min-size: a nine-word paragraph shares nearly all of
        // its tokens with any long neighbour, and dividing by the smaller bag turns
        // that into a false "you repeated yourself" — the exact false-positive class
        // this plugin has been burned by before.
        const shared = bagOverlap(shaped[i].bag, shaped[j].bag)
        const union = bagSize(shaped[i].bag) + bagSize(shaped[j].bag) - shared
        const overlap = union === 0 ? 0 : shared / union
        if (overlap >= (limits.loopOverlap ?? LOOP_OVERLAP) && shared >= (limits.loopShared ?? LOOP_MIN_SHARED)) {
          pairs.push({ from: i + 1, to: j + 1, overlap, shared })
        }
      }
    }
    for (const pair of pairs.slice(0, 6)) {
      push('loop-paraphrase', 'low', [pair.from, pair.to], blocks[pair.from - 1].text.slice(0, 60),
        `第 ${pair.from} 段与第 ${pair.to} 段用词重合 ${Math.round(pair.overlap * 100)}%，疑似同一意思换了说法重写`,
        '表述冗余，建议合并两段或让后一段真正推进一层（仅提示，不构成任何抄袭判断）', 'derived')
    }
    if (pairs.length > 6) limitations.push(`另有 ${pairs.length - 6} 对疑似重复段落未列出`)
  }

  /* ------------------------------------------------------------- scoring */

  const weights = { high: 26, medium: 13, low: 6 }
  let score = rows.reduce((sum, row) => sum + (weights[row.severity] ?? 4), 0)
  const distinct = new Set(rows.map(row => row.rule)).size
  if (distinct >= 3) score += 10 // several different moulds at once is the real signature
  if (blocks.length < minBlocks && rows.some(row => row.severity !== 'low')) {
    rows.forEach(row => { if (row.severity !== 'low') row.severity = 'low' })
    score = Math.min(score, 20)
    limitations.push('段落样本不足，所有判定已降级为 low')
  }
  score = Math.max(0, Math.min(100, score))
  const verdict = rows.length === 0 ? 'clean'
    : rows.some(row => row.severity === 'high') || score >= 46 ? 'templated' : 'mixed'

  return {
    ok: true,
    verdict,
    score,
    stats,
    rows,
    todos: rows.map(row => `[${row.rule}] ${row.message} → ${row.fix}`),
    limitations,
    coverage: { examined: blocks.length, skipped, reasons: skipped > 0 ? ['空输入'] : [] },
    note: rows.length === 0
      ? `跨段检查未发现模板化模式（${blocks.length} 段）。`
      : `${rows.length} 处跨段模式（${distinct} 类），得分 ${score}/100。`,
  }
}

/** Group near-identical skeletons, returning only clusters of size ≥2. */
function clusterBy(list) {
  const clusters = new Map()
  const anchors = []
  for (const [index, shape] of list.entries()) {
    if (shape.trim().length < 3) continue
    const hit = anchors.find(anchor => shapeSim(anchor.shape, shape) >= SKELETON_SIMILAR)
    if (hit) hit.members.push(index + 1)
    else anchors.push({ shape, members: [index + 1] })
  }
  for (const anchor of anchors) if (anchor.members.length >= 2) clusters.set(anchor.shape, anchor.members)
  return clusters
}

/** Longest stretch of consecutive trues. */
function longestRun(flags) {
  let best = { run: 0, from: 0, to: 0 }
  let start = -1
  for (const [index, flag] of flags.entries()) {
    if (flag && start < 0) start = index
    if ((!flag || index === flags.length - 1) && start >= 0) {
      const end = flag ? index + 1 : index
      if (end - start > best.run) best = { run: end - start, from: start, to: end }
      start = -1
    }
  }
  return best
}

function cvOf(values) {
  const list = values.filter(value => value > 0)
  if (list.length < 2) return 0
  const mean = list.reduce((a, b) => a + b, 0) / list.length
  if (mean === 0) return 0
  const sd = Math.sqrt(list.reduce((sum, value) => sum + (value - mean) ** 2, 0) / list.length)
  return Math.round((sd / mean) * 1000) / 1000
}

/**
 * One-line Chinese summary for a tool result.
 * @param {object} result - output of {@link scanDiscourse}.
 * @param {string} [label] - manuscript label.
 * @returns {string} report text.
 */
export function renderDiscourse(result, label = '(inline)') {
  const BADGE = { clean: '未见跨段模板', mixed: '部分模板化', templated: '明显模板化' }
  const lines = [
    `${BADGE[result.verdict] ?? result.verdict} · 跨段结构 ${result.score}/100 · ${result.stats.paragraphs} 段 · (inline ${label})`,
    ...result.rows.slice(0, 12).map(row => `· ${row.rule}（${row.severity}）：${row.message}`),
    result.rows.length > 12 ? `… 另有 ${result.rows.length - 12} 处` : '',
    ...(result.limitations ?? []).map(note => `※ ${note}`),
    result.note,
  ]
  return lines.filter(Boolean).join('\n')
}

/**
 * Contract text injected into the cloud rewrite lane.
 * @param {object} result - output of {@link scanDiscourse}.
 * @returns {string} instructions, or an empty string when nothing was found.
 */
export function discourseBlock(result) {
  const rows = result?.rows ?? []
  if (rows.length === 0) return ''
  return [
    '跨段结构约束（本次检测到的模板化模式，改写时必须打破，不得沿用）：',
    ...rows.slice(0, 8).map(row => `- ${row.message}：${row.fix}`),
    '- 不要为了打散模式而引入新的口头禅；变化应来自内容本身。',
  ].join('\n')
}
