/**
 * Human-voice assessment and a zero-token de-AI pass.
 *
 * `trace.js` answers "where does this look machine-made". This module answers the next
 * question — "what exactly should the author do, and what can be fixed without touching
 * a single fact". Three layers:
 *
 *   assess(text)    six measurable human-voice dimensions plus a 0-100 human score
 *   prescribe(text) an ordered, actionable fix list (position + move + suggestion)
 *   deai(text)      a deterministic rewrite pass performing only provably safe
 *                   mechanical edits: stripped throat-clearing, dictionary swaps,
 *                   nominalisation compression. No model, no tokens.
 *
 * Every `deai` edit is re-checked against the running text: the multiset of numbers, the
 * set of citation keys, every locked phrase and every formula span must survive
 * byte-for-byte, or that single edit is rolled back and reported as skipped. Rhythm and
 * structure advice — splitting long sentences, breaking parallel triples, reordering
 * openings — needs judgement, so it is prescribed, never applied silently.
 * @module
 */

import { maskProtected, unmask, splitSentences, counts, extractNumbers, extractCitations } from './text.js'
import { traceScore } from './trace.js'
import { extractFormulas } from './formula.js'
import { ENTRIES } from './vocab.js'
import { gptSignature, GPT_TELL_SUMMARY, planSafeEdits } from './gpt.js'
import { diffPatches, attachEdits } from './patch.js'

/**
 * Sentence-initial framing a human deletes first and a model keeps regenerating.
 * The pattern also eats the trailing punctuation so the residue stays grammatical.
 */
const LEADERS = [
  { re: /^[，,；;]?\s*(?:综上所述|总而言之|总的来看|由此可知|由此可见)[，,、：:\s]*/u, why: '段末套话开头：删掉后句子本身就是结论' },
  { re: /^[，,；;]?\s*(?:值得注意的是|需要指出的是|需要说明的是|不难发现|显而易见|众所周知|可以看出|可以发现)[，,、：:\s]*/u, why: '引导语空洞：直接陈述内容即可' },
  { re: /^[，,；;]?\s*(?:随着[^，,。；;]{0,24}(?:的)?(?:不断|日益|快速|广泛)(?:发展|普及|增长|深入|应用)[，,；;]\s*)/u, why: '中式时代背景开场：换成具体时间或事实' },
  { re: /^(?:It is (?:worth noting|important to note|noteworthy|important to mention) that\s+)/iu, why: 'throat-clearing: state the fact directly' },
  { re: /^(?:It should be (?:noted|mentioned|observed) that\s+)/iu, why: 'same framing clause' },
  { re: /^(?:In (?:conclusion|summary|addition),?\s+)/iu, why: 'paragraph scaffolding' },
  { re: /^(?:Needless to say,?\s+|It goes without saying that\s+)/iu, why: 'assertion without support' },
]

/** Pure filler: dropping it cannot change the claim. */
const FILLERS = [
  { re: /\bin order to\b/giu, use: 'to', why: '冗余连词' },
  { re: /\bdue to the fact that\b/giu, use: 'because', why: '从句压成一个连词' },
  { re: /\bfor the purpose of\b/giu, use: 'to', why: '名词化目的语' },
  { re: /\bsuccessfully\s+/giu, use: '', why: '动词本身已含结果' },
  { re: /(?:成功地|有效地|顺利地)(?=[\u4e00-\u9fff])/gu, use: '', why: '副词空转，动作已说明结果' },
  { re: /\b(?:carried out|conducted|performed|made)\s+an\s+([a-z]+)(?:ization|tion|ment|sion)\s+of\b/giu, use: '$1ed', why: 'carried out an analysis of → analysed' },
  { re: /(?:进行|开展)\s*(?:了)?\s*([一-龥]{2,6})(?:分析|研究|优化|检验|评估|讨论|验证|测试|建模)/gu, use: '$1$2', why: '「进行了X分析」压成「X分析」的直接动词' },
  { re: /\b(?:very|quite|rather|extremely|highly|particularly)\s+([a-z]+)/giu, use: '$1', why: '强度词通胀：删掉后句子更硬' },
]

/** Honest hedging versus hedge soup — both ends are machine tells. */
const HEDGE = /(?:可能|或许|大概|似乎|初步|倾向于|预计|在[^，。；]{2,20}(?:条件|范围|假设|情形|设置)下|受制于|受限于|限于|\bmay\b|\bmight\b|\bcould\b|\bperhaps\b|\bprobably\b|\bsuggests?\b|\bindicates?\b|\bappears?\b|\bunder these\b|\blimited to\b)/iu
const STRONG = /(?:显著|大幅|明显|完全|彻底|必然|证明|证实|确保|最优|唯一|dramatic|significan|substantial|guarantee|proves?\|ensures?|definitely|inevitable|optimal)/iu

/**
 * Chinese evaluation boilerplate that reads as generated text. These carry no claim a
 * reviewer could check, but replacing them needs judgement — so they are detected and
 * prescribed, never auto-rewritten by `deai`.
 */
const EMPTY_TELLS = [
  { re: /具有(?:良好|广阔|巨大|重要|较高|一定)?的?(?:应用|推广|实用|现实|理论|学术)?(?:前景|价值|意义|潜力)/gu, why: '空转评价：说清对谁有什么用，或删掉' },
  { re: /为(?:后续|未来|今后|进一步)[^。；，]{0,18}(?:奠定|提供|参考|基础|思路|依据)/gu, why: '展望套话：写不出具体下一步就删' },
  { re: /(?:实验|试验|结果|数据|分析)(?:充分)?表(?:明|明)?[^。；]{0,24}(?:有效性|可行性|正确性|合理性|优越性)/gu, why: '自评句式：要有数值和对照才立得住' },
  { re: /(?:取|达)得了?(?:良好|显著|理想|不错|令人满意)的?(?:效果|结果|成绩|性能)/gu, why: '无数据的效果声明' },
  { re: /(?:有效|成功)(?:地)?(?:解决|缓解|应对|改善|克服)[^。；]{0,18}(?:问题|难题|不足|缺陷)/gu, why: '「有效解决」需给出解决到什么程度' },
  { re: /(?:可|能够)(?:以)?(?:广泛|良好|顺利|方便)(?:地)?(?:应用|推广|使用|部署|迁移)/gu, why: '适用范围应由实验条件支撑' },
  { re: /(?:满足|符合|适应)(?:了)?[^。；，]{0,16}(?:需求|要求|标准|需要)/gu, why: '需求侧空转：写明哪项指标达到多少' },
  { re: /(?:提供|给予)(?:了)?(?:有力|坚实|重要|理论)?(?:支撑|支持|保障|参考)/gu, why: '抽象支撑：换成具体机制或具体数据' },
  { re: /(?:显著|大幅|明显|大大)(?:地)?(?:提高|提升|降低|改善|优化)(?:了)?(?:其|该|系统|模型|整体)?(?:的)?(?:性能|效率|精度|准确率|稳定性|水平)/gu, why: '程度声明缺数值：给出前后差值' },
  // English evaluation boilerplate — the same self-congratulation a reviewer can never check.
  { re: /\b(?:the\s+)?(?:results?|findings?|data|experiments?|analysis)\s+(?:clearly\s+|strongly\s+)?(?:demonstrate|show|confirm|validate|verify|substantiate|attest)\s+the\s+(?:effectiveness|efficacy|superiority|validity|feasibility|robustness|versatility|capability|potential)\b/giu, why: '自评句式：要说“对什么、提升多少”，附数值与对照' },
  { re: /\b(?:this|the)\s+(?:study|work|paper|approach|method|framework|model|system|proposed\s+method)\s+(?:offers|provides|presents|delivers|delve|demonstrates|showcases)\s+(?:a\s+|an\s+)?(?:novel|significant|valuable|comprehensive|robust|powerful)\b/giu, why: '自封新颖/全面：写明新在哪、比谁好' },
  { re: /\b(?:holds|offer(?:s|ing)?)\s+(?:great|significant|considerable|enormous|immense|promise|tremendous)\s+promise/giu, why: '展望套话：写不出可验证的下一步就删' },
  { re: /\bprovides?\s+(?:valuable|important|crucial|key|significant|theoretical|practical)\s+(?:insights?|guidance|understanding|contribution)s?\b/giu, why: '“提供有价值见解”是空转：说清见解是什么' },
  { re: /\b(?:has|had|have|will)\s+(?:important|significant|far[-\s]reaching|profound|wide[-\s]ranging|notable)\s+implications?\s+for\b/giu, why: '“具有重要意义”：点名对谁、改变什么决策' },
  { re: /\b(?:marks?|represents?|constitutes?|signifies?)\s+(?:a|an)\s+(?:significant|major|important|notable|substantial|milestone|key)\s+(?:milestone|step|advance|advancement|breakthrough|leap|achievement)\b/giu, why: '里程碑式拔高：需要外部对照才立得住' },
  { re: /\b(?:opens?|pav(?:e|es|ing))\s+(?:up\s+)?(?:new|the|exciting|promising)\s+(?:avenues?|directions|possibilities|opportunities|ways|pathway)s?\b/giu, why: '“开辟新方向”：说清具体是什么方向' },
  { re: /\b(?:can|could|may|has\s+the\s+potential\s+to)\s+(?:be\s+)?(?:widely|broadly|effectively)\s+(?:applied|used|adopted|deployed|extended)\s+(?:to|in|for)\b/giu, why: '适用范围应由实验条件支撑，不能空喊“广泛应用”' },
  { re: /\b(?:achieves?|attains?|delivers?|reaches?)\s+(?:state[-\s]of[-\s]the[-\s]art|superior|competitive|excellent|outstanding|remarkable)\s+(?:performance|results?|accuracy)\b/giu, why: '“达到最优性能”：给出基线数值与差距' },
]

/** Count the boilerplate evaluations and keep a few examples for the fix list. */
function tellHits(masked) {
  let count = 0
  const examples = []
  for (const tell of EMPTY_TELLS) {
    const matches = masked.match(tell.re)
    if (matches === null) continue
    count += matches.length
    for (const value of matches.slice(0, 2)) examples.push({ text: clip(value, 40), why: tell.why })
  }
  return { count, examples: examples.slice(0, 8) }
}

/**
 * Measure the six human-voice dimensions of a passage.
 * @param {string} text - manuscript prose; LaTeX/Typst markup is tolerated.
 * @param {{ threshold?: number, cliches?: string[]|{extend?: string[], replace?: string[]}, buzzwords?: string[]|{extend?: string[], replace?: string[]}, detect?: { gptMarketing?: boolean, gptAcademic?: boolean, gptChat?: boolean }, precomputed?: { trace?: object, gpt?: object } }} [options] - per-sentence risk threshold plus project vocabulary / family switches. `precomputed` lets a one-pass caller hand in trace / gpt results it already measured on the same text with the same options (the report does this so one manuscript is not scanned three times); keys that are absent are measured here as usual.
 * @returns {object} `{ score, verdict, aiFlavour, features, rhythm, stance, rows, trace }`.
 */
export function assess(text, options = {}) {
  const source = String(text ?? '')
  const masked = maskProtected(source)
  const units = splitSentences(masked.text).filter(entry => entry.kind === 'sentence')
  const pre = options.precomputed && typeof options.precomputed === 'object' ? options.precomputed : {}
  const trace = pre.trace ?? traceScore(source, { threshold: positive(options.threshold, 6), ...(options.buzzwords === undefined ? {} : { buzzwords: options.buzzwords }) })

  if (units.length === 0) {
    return {
      score: 0, verdict: 'empty', aiFlavour: trace.score, evidence: 0, residual: 0,
      structural: false, gpt: { score: 0, verdict: 'clean', density: 0, stats: { sentences: 0, hits: 0, emDashes: 0, lengthCV: 0 }, top: [] },
      features: {
        burstiness: { cv: 0, mean: 0, sd: 0, verdict: 'empty', longest: [], shortest: [] },
        openers: { diversity: 0, distinct: 0, sentences: 0, repeated: [], verdict: 'empty' },
        evidence: { ratio: 0, withEvidence: 0, sentences: 0, verdict: 'empty' },
        cliches: { hits: 0, per100: 0, top: [], verdict: 'clean' },
        tells: { count: 0, examples: [], verdict: 'none' },
        stance: { unhedged: 0, overHedged: 0, verdict: 'calibrated' },
        structure: { paragraphs: 0, sd: 0, sameShape: false, verdict: 'too-few' },
        gpt: { score: 0, verdict: 'clean', density: 0, top: [] },
      },
      rhythm: { cv: 0, verdict: 'empty' },
      stance: { unhedged: [], overHedged: [] },
      rows: [], trace: slim(trace),
      note: '没有可评估的句子。',
    }
  }

  const starts = lineStarts(source)
  const rows = units.map((entry, index) => {
    const stat = counts(entry.text)
    const length = Math.max(1, stat.words + stat.cjk / 2)
    return {
      index: index + 1,
      line: lineOfStarts(starts, entry.start),
      start: entry.start,
      end: entry.end,
      text: entry.text,
      length: round(length),
      numbers: extractNumbers(entry.text).length,
      citations: citeCount(entry.text),
      firstWord: opener(entry.text),
      hedged: HEDGE.test(entry.text),
      strong: STRONG.test(entry.text),
      evidence: extractNumbers(entry.text).length + citeCount(entry.text) > 0,
    }
  })

  // 1. Burstiness: human prose alternates long and short sentences.
  const lengths = rows.map(row => row.length)
  const mean = lengths.reduce((a, b) => a + b, 0) / lengths.length
  const sd = Math.sqrt(lengths.reduce((total, value) => total + (value - mean) ** 2, 0) / lengths.length)
  const cv = mean === 0 ? 0 : sd / mean
  const longest = [...rows].sort((a, b) => b.length - a.length).slice(0, 3)
  const shortest = [...rows].sort((a, b) => a.length - b.length).slice(0, 3)
  const burstVerdict = cv >= 0.55 ? 'human' : cv >= 0.38 ? 'flat' : 'mechanical'

  // 2. Opening variety: three sentences with the same first word read as a template.
  const openerCounts = new Map()
  for (const row of rows) if (row.firstWord.length > 1) openerCounts.set(row.firstWord, (openerCounts.get(row.firstWord) ?? 0) + 1)
  const repeatedOpeners = [...openerCounts].filter(([, n]) => n >= 3)
    .map(([word, n]) => ({ word, count: n })).sort((a, b) => b.count - a.count)
  const openerDiversity = openerCounts.size / rows.length

  // 3. Evidence density: humans anchor claims in numbers and references.
  const withEvidence = rows.filter(row => row.evidence).length
  const evidenceRatio = withEvidence / rows.length

  // 4. Cliché load, measured against the shared dictionary rather than a second list,
  //    plus the Chinese evaluation boilerplate the dictionary does not carry.
  const dictionary = dictionaryHits(masked.text, options.cliches)
  const per100 = (dictionary.hits / rows.length) * 100
  const tells = tellHits(masked.text)
  // English GPT *construction* — em-dashes, tricolons, ", thereby enabling", "not
  // just X but Y" — measured orthogonally to vocabulary.
  const gpt = pre.gpt ?? gptSignature(source, { limit: 40, ...(options.detect === undefined ? {} : { detect: options.detect }) })

  // 5. Stance calibration.
  const unhedged = rows.filter(row => row.strong && !row.hedged && !row.evidence)
  const overHedged = rows.filter(row => hedgeCount(row.text) >= 3)

  // 6. Paragraph symmetry.
  const symmetry = paragraphSymmetry(source)

  const riskyRatio = trace.stats.sentences === 0 ? 0 : trace.stats.risky / trace.stats.sentences
  const leaderCount = rows.filter(row => LEADERS.some(entry => entry.re.test(row.text))).length
  const gptPenalty = Math.min(16, Math.round(gpt.score * 0.18))
  // Dictionary hits are charged per occurrence, not per thousand words: a single
  // "综上所述" is a tell no matter how long the document is, and a length-normalised
  // penalty lets a long methods section hide its clichés.
  const score = clamp(Math.round(
    100
    - riskyRatio * 40
    - Math.min(25, dictionary.hits * 5)
    - Math.min(16, tells.count * 3)
    - Math.min(16, leaderCount * 5)
    - gptPenalty
    - (burstVerdict === 'mechanical' ? 13 : burstVerdict === 'flat' ? 6 : 0)
    - Math.min(10, repeatedOpeners.length * 2)
    - Math.min(10, unhedged.length * 2)
    - Math.min(8, overHedged.length * 2)
    - (symmetry.sameShape ? 6 : 0)
    + Math.min(8, Math.round(evidenceRatio * 16)),
  ))
  // Construction tells are residual too: a passage built out of tricolons and
  // ", thereby underscoring…" tails does not read like a person even when every
  // cliché word has been swept, so a clean residue still caps at "mixed" while the
  // GPT-structure score stays high.
  const residual = tells.count + leaderCount
  const structural = gpt.score >= 40 || (gpt.families?.academic?.cluster ?? false)
  const verdict = residual === 0 && !structural
    ? (score >= 80 ? 'human' : score >= 55 ? 'mixed' : 'machine')
    : (score >= 55 ? 'mixed' : 'machine')

  return {
    score,
    verdict,
    residual,
    structural,
    gpt: { score: gpt.score, verdict: gpt.verdict, density: gpt.density, stats: gpt.stats, top: gpt.signals.slice(0, 6).map(row => ({ label: row.label, count: row.count, weight: row.weight, id: row.id })) },
    aiFlavour: trace.score,
    evidence: Math.round(evidenceRatio * 100),
    features: {
      burstiness: {
        cv: round(cv), mean: round(mean), sd: round(sd), target: [0.5, 0.9], verdict: burstVerdict,
        longest: longest.map(row => ({ index: row.index, line: row.line, length: row.length, excerpt: clip(row.text) })),
        shortest: shortest.map(row => ({ index: row.index, line: row.line, length: row.length, excerpt: clip(row.text) })),
      },
      openers: {
        diversity: round(openerDiversity), distinct: openerCounts.size, sentences: rows.length,
        repeated: repeatedOpeners.slice(0, 8),
        verdict: openerDiversity >= 0.7 ? 'varied' : openerDiversity >= 0.5 ? 'repetitive' : 'monotonous',
      },
      evidence: {
        ratio: round(evidenceRatio), withEvidence, sentences: rows.length,
        verdict: evidenceRatio >= 0.4 ? 'grounded' : evidenceRatio >= 0.2 ? 'thin' : 'unanchored',
      },
      cliches: {
        hits: dictionary.hits, per100: round(per100), top: dictionary.top,
        verdict: per100 <= 4 ? 'clean' : per100 <= 12 ? 'loaded' : 'heavy',
      },
      tells: {
        count: tells.count, examples: tells.examples,
        verdict: tells.count === 0 ? 'none' : tells.count <= 2 ? 'few' : 'many',
      },
      stance: {
        unhedged: unhedged.length, overHedged: overHedged.length,
        verdict: unhedged.length === 0 && overHedged.length === 0 ? 'calibrated'
          : unhedged.length > 2 ? 'overconfident' : overHedged.length > 2 ? 'overhedged' : 'minor',
      },
      structure: {
        paragraphs: symmetry.paragraphs, sd: round(symmetry.sd), sameShape: symmetry.sameShape,
        verdict: symmetry.paragraphs < 3 ? 'too-few' : symmetry.sameShape ? 'uniform' : 'varied',
      },
      gpt: {
        score: gpt.score, density: gpt.density, verdict: gpt.verdict,
        hits: gpt.stats.hits, constructs: gpt.stats.distinctConstructs, emDashes: gpt.stats.emDashes,
        top: gpt.signals.slice(0, 6).map(row => ({ label: row.label, count: row.count, id: row.id })),
        verdict2: gpt.stats.lengthCV < 0.34 && gpt.stats.sentences >= 5 ? 'uniform-rhythm' : 'ok',
      },
    },
    rhythm: { cv: round(cv), verdict: burstVerdict },
    stance: {
      unhedged: unhedged.slice(0, 8).map(row => ({ line: row.line, index: row.index, excerpt: clip(row.text) })),
      overHedged: overHedged.slice(0, 6).map(row => ({ line: row.line, index: row.index, excerpt: clip(row.text) })),
    },
    rows,
    trace: slim(trace),
    note: score >= 80
      ? '句式起伏、证据密度和用词都接近人写。'
      : structural && gpt.score >= 50
        ? '词汇虽干净，但句子构造仍是 GPT 模板（破折号插入语、三项排比、分词拔高尾句）：按 gpt 处方逐句拆结构，别只换词。'
        : score >= 55
          ? '问题集中在少数几句：按处方逐句改即可。'
          : '整体读起来像生成文本：先跑本地 deai 零成本去掉词表痕迹，再按处方调整节奏与证据。',
  }
}

/**
 * Turn an assessment into an ordered fix list a human — or a model — can execute.
 * @param {string} text - manuscript prose.
 * @param {{ limit?: number, threshold?: number }} [options] - cap and tuning.
 * @returns {object} `{ ok, score, verdict, items, omitted, counts, summary }`.
 */
export function prescribe(text, options = {}) {
  const report = assess(text, options)
  const limit = positive(options.limit, 24)
  const items = []
  const push = (kind, severity, where, issue, move, suggestion, excerpt) => items.push({
    kind, severity, where, issue, move, suggestion, ...(excerpt === undefined ? {} : { excerpt }),
  })

  for (const signal of (report.trace.signals ?? []).slice(0, 8)) {
    push('cliche', 'high', '全篇', `机器腔词组「${signal.label}」出现 ${signal.count} 次`,
      '换成实义表达或直接删', '多数这类词组删掉后句子仍然成立')
  }

  // Sentence-construction tells: this is the layer a GPT paper fails hardest on and
  // a word-swap never reaches, so it goes near the top of the list.
  const gptMove = new Map(GPT_TELL_SUMMARY.map(t => [t.id, t]))
  for (const signal of (report.gpt?.top ?? [])) {
    const tell = gptMove.get(signal.id) ?? { move: '改写句式', why: 'GPT 模板句式' }
    push('gpt', signal.weight >= 3 ? 'high' : 'medium', '全篇',
      `GPT 句式「${signal.label}」出现 ${signal.count} 次`, tell.move, tell.why)
  }

  for (const tell of report.features.tells.examples) {
    push('tell', 'high', '全篇', `空转评价「${tell.text}」`, '换成可核对的说法', tell.why)
  }

  const leaders = (report.rows ?? []).filter(row => LEADERS.some(entry => entry.re.test(row.text)))
  for (const row of leaders.slice(0, 8)) {
    const why = LEADERS.find(entry => entry.re.test(row.text)).why
    push('leader', 'high', `行 ${row.line}`, `句子以框架套话开头（${clip(row.text, 40)}）`, '删引导语', why, clip(row.text, 70))
  }

  if (report.features.burstiness.verdict !== 'human') {
    for (const row of report.features.burstiness.longest) {
      if (row.length < 26) continue
      push('rhythm', 'medium', `行 ${row.line}`,
        `该句 ${row.length} 单位，明显长于全篇均值 ${report.features.burstiness.mean}`,
        '拆成 2—3 个短句', '在「，/ , / and / 但 / 因此」处断开，每句只承担一个动作', row.excerpt)
    }
    for (const row of report.features.burstiness.shortest) {
      if (row.length > 8) continue
      push('rhythm', 'low', `行 ${row.line}`, `该句仅 ${row.length} 单位，与邻句等长时节奏显得机械`,
        '与相邻句合并，或补一个具体细节', '长度自然拉开，句首也顺便换掉', row.excerpt)
    }
  }

  for (const item of report.features.openers.repeated.slice(0, 4)) {
    push('opener', 'medium', '全篇', `${item.count} 个句子以「${item.word}」开头`,
      '改写第 2 句起的开头', '换主语（数据/实验/表 n）、换句式（让步或条件），或把下一句并进来')
  }

  for (const row of report.stance.unhedged.slice(0, 6)) {
    push('stance', 'high', `行 ${row.line}`, `强断言既无数据也无限定：${row.excerpt}`,
      '补条件或降调', '写清适用范围（在…数据上／…假设下），或改用 indicate／suggest，或直接给出数值')
  }
  for (const row of report.stance.overHedged.slice(0, 4)) {
    push('stance', 'low', `行 ${row.line}`, `一句里堆了 3 个以上限定词：${row.excerpt}`,
      '只保留一个限定', '真人不会每句都免责三层；留下最关键的那个条件')
  }

  if (report.features.evidence.verdict !== 'grounded') {
    const thin = report.features.evidence.sentences - report.features.evidence.withEvidence
    push('evidence', 'high', '全篇', `${thin} / ${report.features.evidence.sentences} 句不带任何数字或引文`,
      '给关键句绑定证据', '把「显著提升」写成「较基线高 x.x 个百分点（表 n）」；这是最容易被认出的机器特征')
  }

  if (report.features.structure.sameShape) {
    push('structure', 'medium', '全篇',
      `${report.features.structure.paragraphs} 个段落句数几乎相同（标准差 ${report.features.structure.sd}）`,
      '打散段落形状', '让某段只留两句结论，另一段补实现细节或失败案例')
  }

  for (const spot of report.trace.hotspots ?? []) {
    if (!(spot.flags ?? []).includes('三项排比')) continue
    push('parallel', 'low', `行 ${spot.line}`, `齐整的三项并列：${clip(spot.text, 40)}`,
      '打破对称', '并列项写成不等长，或拆成两句分别说明差异')
  }

  const rank = { high: 0, medium: 1, low: 2 }
  items.sort((a, b) => rank[a.severity] - rank[b.severity])
  const counts = {}
  for (const item of items) counts[item.kind] = (counts[item.kind] ?? 0) + 1
  const high = items.filter(item => item.severity === 'high').length
  const auto = items.filter(item => item.kind === 'leader' || item.kind === 'cliche' || item.kind === 'filler').length

  return {
    ok: true,
    score: report.score,
    verdict: report.verdict,
    aiFlavour: report.aiFlavour,
    items: items.slice(0, limit),
    omitted: Math.max(0, items.length - limit),
    counts,
    summary: items.length === 0
      ? '没有需要动手的地方：这份稿子读起来像人写的。'
      : `${items.length} 条处方（高优先 ${high} 条）。本地 deai 可零成本自动处理 ${auto} 条（引导套话、词表替换与 GPT 标点）；GPT 句式 ${counts.gpt ?? 0} 类、空转评价 ${counts.tell ?? 0} 条、节奏 ${counts.rhythm ?? 0} 条、证据 ${counts.evidence ?? 0} 条需要人来改。${(report.gpt?.score ?? 0) >= 40 ? `句子构造 GPT 分 ${report.gpt.score}/100，这是换词消不掉的，务必按 gpt 处方逐句拆结构。` : ''}`,
  }
}

/**
 * The zero-token deterministic pass. Performs only edits that cannot change a fact and
 * rolls back any single edit that disturbs numbers, citations, locked phrases or formulas.
 * @param {string} text - manuscript source.
 * @param {{ format?: string, protectedPhrases?: string[], strength?: string, limit?: number, threshold?: number, cliches?: string[]|{extend?: string[], replace?: string[]}, buzzwords?: string[]|{extend?: string[], replace?: string[]}, detect?: object }} [options] - policy; `threshold` is the per-sentence trace risk that counts as a hotspot (project config may supply it). `cliches` / `buzzwords` / `detect` shape the before/after assessment, and a replaced cliché list also retires the built-in dictionary swaps.
 * @returns {object} `{ ok, text, changed, edits, skipped, scoreBefore, scoreAfter, delta, remaining, note }`.
 */
export function deai(text, options = {}) {
  const source = String(text ?? '')
  const format = options.format ?? 'tex'
  const strength = ['light', 'standard', 'strong'].includes(options.strength) ? options.strength : 'standard'
  const limit = positive(options.limit, 400)
  const locked = (options.protectedPhrases ?? []).filter(Boolean)
  // Only a phrase the original actually contains can be "lost". Demanding that a locked
  // term appear would reject every edit the moment the author never used that term.
  const lockedPresent = locked.filter(phrase => source.includes(phrase))
  const base = {
    formulas: fingerprintFormulas(source, format),
    commands: fingerprintCommands(source),
    numbers: multiset(extractNumbers(source)),
    cites: multiset(citeKeys(source)),
    format,
    locked: lockedPresent,
  }
  const hotspotThreshold = positive(options.threshold, 6)
  const policy = {
    threshold: hotspotThreshold,
    ...(options.cliches === undefined ? {} : { cliches: options.cliches }),
    ...(options.buzzwords === undefined ? {} : { buzzwords: options.buzzwords }),
    ...(options.detect === undefined ? {} : { detect: options.detect }),
  }
  const before = assess(source, policy)

  const edits = []
  const skipped = []
  let current = source

  const apply = (candidate, kind, line, why, from, to) => {
    if (edits.length >= limit) {
      skipped.push({ kind, line, why, reason: '达到改动上限', from: clip(from), to: clip(to) })
      return false
    }
    const problem = unsafe(candidate, base)
    if (problem !== undefined) {
      skipped.push({ kind, line, why, reason: problem, from: clip(from), to: clip(to) })
      return false
    }
    edits.push({ kind, line, why, from: clip(from, 64), to: clip(to, 64) })
    current = candidate
    return true
  }

  // Pass A — strip sentence-initial framing. Offsets come from the *masked* text, whose
  // length differs from the original, so they can never be used to slice the original
  // directly: each change is located by content inside a fresh masked snapshot and the
  // result is unmasked back. (Slicing the raw text with masked offsets silently ate a
  // \section command after the first formula — caught by a real-document test.)
  const snapshot = maskProtected(current)
  const units = splitSentences(snapshot.text).filter(entry => entry.kind === 'sentence')
  const wanted = []
  for (const entry of units) {
    const leader = LEADERS.find(candidate => candidate.re.test(entry.text))
    if (leader === undefined) continue
    const stripped = entry.text.replace(leader.re, '').trim()
    if (stripLatex(stripped).length < 8) continue
    wanted.push({ masked: entry.text, after: capitalise(stripped), why: leader.why })
  }
  for (const change of wanted.slice(0, limit)) {
    const maskedNow = maskProtected(current)
    const at = maskedNow.text.indexOf(change.masked)
    if (at < 0) {
      skipped.push({ kind: 'leader', line: 0, why: change.why, reason: '改写后该句已不存在', from: clip(change.masked), to: clip(change.after) })
      continue
    }
    const rebuilt = maskedNow.text.slice(0, at) + change.after + maskedNow.text.slice(at + change.masked.length)
    const candidate = unmask(rebuilt, maskedNow.spans)
    apply(candidate, 'leader', lineOf(current, at), change.why, change.masked, change.after)
  }

  if (strength !== 'light') {
    // Pass B — filler compression, then dictionary swaps. Re-masking per hit keeps
    // offsets honest after every accepted change.
    const rules = strength === 'standard' ? FILLERS.slice(0, 6) : FILLERS
    for (const rule of rules) {
      for (let guard = 0; guard < 60; guard++) {
        const maskedNow = maskProtected(current)
        const match = maskedNow.text.match(rule.re)
        if (match === null || match.index === undefined) break
        const rebuilt = maskedNow.text.slice(0, match.index)
          + maskedNow.text.slice(match.index, match.index + match[0].length).replace(rule.re, rule.use)
          + maskedNow.text.slice(match.index + match[0].length)
        const candidate = unmask(rebuilt, maskedNow.spans)
        if (candidate === current) break
        if (!apply(candidate, 'filler', lineOf(current, match.index), rule.why, match[0], rule.use)) break
      }
    }

    const patterns = clicheReplaced(options.cliches) ? [] : ENTRIES.filter(entry => (entry.family === 'cliche' || entry.family === 'nominalization')
      && Array.isArray(entry.to) && entry.to.length > 0)
    const chosen = strength === 'strong' ? patterns : patterns.slice(0, 90)
    for (const entry of chosen) {
      // A substitution target must be a bare word. Dictionary entries also carry
      // instructions such as "（写明为哪个后续工作提供什么）" or "without extra steps",
      // and pasting those into the manuscript would be worse than the cliché itself.
      const target = entry.to.find(value => typeof value === 'string'
        && /^[A-Za-z]{2,}$|^[一-鿿]{2,4}$/.test(value.trim())
        && !/^\s*[（(]?\s*delete/i.test(value))
      if (target === undefined) continue
      for (let guard = 0; guard < 30; guard++) {
        const maskedNow = maskProtected(current)
        let re
        try {
          re = new RegExp(entry.pattern, entry.re.flags.replace('g', ''))
        } catch {
          break
        }
        const match = re.exec(maskedNow.text)
        if (match === null || match[0].length === 0) break
        // Inflection guard: never paste a base verb over an -ing/-ed form ("by
        // leveraging" → "by use") — that trades a cliché for ungrammatical prose.
        // Such swaps are left to prescribe/cloud where the sentence can be recast.
        if (/(?:ing|ed)$/.test(match[0].trim()) && /^[A-Za-z]+$/.test(String(target).trim())
          && !/(?:ing|ed)$/.test(String(target).trim())) break
        const replacement = matchCase(match[0], String(target))
        const rebuilt = maskedNow.text.slice(0, match.index) + replacement + maskedNow.text.slice(match.index + match[0].length)
        const candidate = unmask(rebuilt, maskedNow.spans)
        if (candidate === current) break
        if (!apply(candidate, 'diction', lineOf(current, match.index), entry.note || '换成中性实义词', match[0], String(target))) break
      }
    }
  }

  if (strength !== 'light') {
    // Pass C — GPT *structure*, the layer word-swaps can't reach. Inline rules are
    // pure punctuation or tautology pairs; framers strip leading "It is important to
    // note that…". Every edit is re-located on a fresh masked snapshot (never by a
    // stale offset) and refused by unsafe() if it would move a number, formula or cite.
    const plan = planSafeEdits(current)

    for (const rule of plan.inline) {
      const re = new RegExp(rule.re.source, rule.re.flags)
      const single = new RegExp(rule.re.source, rule.re.flags.replace(/g/g, ''))
      for (let guard = 0; guard < 200; guard++) {
        const maskedNow = maskProtected(current)
        re.lastIndex = 0
        const m = re.exec(maskedNow.text)
        if (m === null || m[0].length === 0) break
        const seg = maskedNow.text.slice(m.index, m.index + m[0].length)
        const rebuilt = maskedNow.text.slice(0, m.index) + seg.replace(single, rule.use) + maskedNow.text.slice(m.index + m[0].length)
        const candidate = unmask(rebuilt, maskedNow.spans)
        if (candidate === current) break
        const to = typeof rule.use === 'function' ? rule.use(m[0]) : rule.use
        if (!apply(candidate, 'gpt', lineOf(current, m.index), rule.why, m[0], to)) break
      }
    }

    // Framers are located by content against a *fresh* snapshot each round, and the
    // loop runs to a fixpoint: stripping "In today's world, " can expose "it is
    // important to note that " as the new sentence start, which a single pass would miss.
    for (let round = 0; round < 16; round++) {
      const next = planSafeEdits(current).framers[0]
      if (next === undefined) break
      const maskedNow = maskProtected(current)
      const at = maskedNow.text.indexOf(next.masked)
      if (at < 0) break
      const rebuilt = maskedNow.text.slice(0, at) + next.after + maskedNow.text.slice(at + next.masked.length)
      const candidate = unmask(rebuilt, maskedNow.spans)
      // apply() already records the skip (and its reason) when unsafe() rejects; on any
      // rejection stop this loop so a repeated rejection can't spin.
      if (!apply(candidate, 'gpt', lineOf(current, at), next.why, next.masked, next.after)) break
    }
  }

  const after = assess(current, policy)
  const patches = attachEdits(diffPatches(source, current, { idPrefix: 'deai' }).patches, edits)
  return {
    ok: true,
    text: current,
    changed: current !== source,
    strength,
    edits,
    patches,
    skipped,
    scoreBefore: before.score,
    scoreAfter: after.score,
    delta: after.score - before.score,
    verdictBefore: before.verdict,
    verdictAfter: after.verdict,
    residualAfter: after.residual,
    aiFlavourBefore: before.aiFlavour,
    aiFlavourAfter: after.aiFlavour,
    gptScoreBefore: before.gpt?.score ?? 0,
    gptScoreAfter: after.gpt?.score ?? 0,
    burstinessBefore: before.features.burstiness.cv,
    burstinessAfter: after.features.burstiness.cv,
    remaining: prescribe(current, { limit: 6 }),
    note: edits.length === 0
      ? '没有可安全自动处理的项：剩下的都是节奏、结构与证据问题，需要人或云端改写。'
      : `本地消掉 ${edits.length} 处机器痕迹（跳过 ${skipped.length} 处可能伤及事实的），人味分 ${before.score} → ${after.score}，AI 味 ${before.aiFlavour} → ${after.aiFlavour}，判定 ${before.verdict} → ${after.verdict}。${after.residual > 0 ? `仍有 ${after.residual} 处空转评价需要改写，自动删词不能替代。` : ''}`,
  }
}

/* ------------------------------------------------------------------- internals */

/** Order-insensitive inventory of LaTeX commands; prose edits must never change it. */
function fingerprintCommands(source) {
  return (String(source).match(/\\[a-zA-Z]+\*?/g) ?? []).sort().join(',')
}

/** Refuse a candidate whose facts, formulas or locked phrases moved. */
function unsafe(candidate, base) {
  if (fingerprintFormulas(candidate, base.format) !== base.formulas) return '公式字节发生变化'
  if (fingerprintCommands(candidate) !== base.commands) return 'LaTeX 命令结构发生变化'
  if (multiset(extractNumbers(candidate)) !== base.numbers) return '数字集合发生变化'
  if (multiset(extractNumbers(candidate)) !== base.numbers) return '数字集合发生变化'
  if (multiset(citeKeys(candidate)) !== base.cites) return '引文键发生变化'
  for (const phrase of base.locked) {
    if (!candidate.includes(phrase)) return `锁定短语丢失：${phrase}`
  }
  return undefined
}

/** `extractCitations` returns two lists; flatten to comparable marker strings. */
function citeKeys(text) {
  const found = extractCitations(text)
  return [...(found.brackets ?? []), ...(found.authorYear ?? [])]
}

/** How many citation markers a span carries. */
function citeCount(text) {
  return citeKeys(text).length
}

/** Order-sensitive formula signature; a re-ordered span must be rejected. */
function fingerprintFormulas(source, format) {
  try {
    return extractFormulas(source, format).map(span => `${span.kind}:${String(span.raw ?? '').trim()}`).join('|')
  } catch {
    return ''
  }
}

/** Sorted-joined multiset fingerprint. */
function multiset(values) {
  return [...values].sort().join(',')
}

/** True when the project supplied a replacement cliché list rather than an extension. */
function clicheReplaced(option) {
  return !Array.isArray(option) && Array.isArray(option?.replace) && option.replace.length > 0
}

/**
 * Resolve the cliché vocabulary for one run: built-in dictionary entries, plus
 * any project additions, or only the project list when it asked to replace.
 * Words are matched literally — a project vocabulary is not a regex dialect.
 */
function clicheEntries(option) {
  const replaced = clicheReplaced(option)
  const entries = replaced
    ? []
    : ENTRIES.filter(entry => entry.family === 'cliche' || entry.family === 'nominalization')
      .map(entry => ({ re: entry.re, label: entry.label ?? entry.family }))
  const words = Array.isArray(option) ? option
    : replaced ? option.replace
      : Array.isArray(option?.extend) ? option.extend : []
  for (const raw of words) {
    const word = String(raw ?? '').trim()
    if (word === '') continue
    const core = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const left = /^[A-Za-z0-9]/.test(word) ? '\\b' : ''
    const right = /[A-Za-z0-9]$/.test(word) ? '\\b' : ''
    entries.push({ re: new RegExp(`${left}${core}${right}`, 'giu'), label: word })
  }
  return entries
}

/** Count dictionary-family hits, returning the top offenders. */
function dictionaryHits(masked, option) {
  let hits = 0
  const byLabel = new Map()
  for (const entry of clicheEntries(option)) {
    const matches = masked.match(entry.re)
    if (matches === null || matches.length === 0) continue
    hits += matches.length
    byLabel.set(entry.label, (byLabel.get(entry.label) ?? 0) + matches.length)
  }
  const top = [...byLabel].sort((a, b) => b[1] - a[1]).slice(0, 8)
    .map(([label, count]) => ({ label, count }))
  return { hits, top }
}

/** How uniform are the paragraphs in sentence count? */
function paragraphSymmetry(source) {
  // A block may legally start with \section or a comment; judge it by how much natural
  // language it actually contains rather than by its first character.
  const blocks = String(source).split(/\n\s*\n/)
    .map(block => block.replace(/^\s*%.*$/gm, '').trim())
    .filter(block => block.length > 60 && /[A-Za-z一-鿿]{12}/.test(block))
  const sizes = blocks.map(block => splitSentences(maskProtected(block).text).filter(entry => entry.kind === 'sentence').length)
    .filter(size => size > 0)
  if (sizes.length < 3) return { paragraphs: sizes.length, sd: 0, sameShape: false }
  const mean = sizes.reduce((a, b) => a + b, 0) / sizes.length
  const sd = Math.sqrt(sizes.reduce((total, value) => total + (value - mean) ** 2, 0) / sizes.length)
  return { paragraphs: sizes.length, sd, sameShape: sd < 0.8 }
}

/** Three or more hedges in one sentence is its own tell. */
function hedgeCount(sentence) {
  const found = String(sentence).match(new RegExp(HEDGE.source, 'giu'))
  return found === null ? 0 : found.length
}

/** First meaningful word of a sentence, lower-cased, for opener comparison. */
function opener(sentence) {
  const clean = String(sentence).replace(/^[\s"'“”‘’（(【\[]+/, '')
  const cjk = clean.match(/^[\u4e00-\u9fff]{1,4}/)
  if (cjk !== null) return cjk[0]
  const latin = clean.match(/^[A-Za-z][A-Za-z-]{0,15}/)
  return latin === null ? '' : latin[0].toLowerCase()
}

function lineStarts(source) {
  const starts = [0]
  for (let i = 0; i < source.length; i++) if (source[i] === '\n') starts.push(i + 1)
  return starts
}

function lineOfStarts(starts, offset) {
  let low = 0
  let high = starts.length - 1
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (starts[mid] <= offset) low = mid
    else high = mid - 1
  }
  return low + 1
}

function lineOf(source, offset) {
  return lineOfStarts(lineStarts(source), Math.max(0, Math.min(offset, source.length)))
}

/** Keep the trace facts the panel needs without duplicating the whole report. */
function slim(trace) {
  return {
    score: trace.score,
    verdict: trace.verdict,
    signals: (trace.signals ?? []).slice(0, 10),
    hotspots: (trace.hotspots ?? []).slice(0, 10).map(row => ({
      line: row.line, risk: row.risk, flags: row.flags, text: clip(row.text, 90),
    })),
    stats: {
      sentences: trace.stats?.sentences ?? 0,
      risky: trace.stats?.risky ?? 0,
      lengthCV: trace.stats?.lengthCV ?? 0,
    },
  }
}

/** Preserve the original capitalisation when swapping a word. */
function matchCase(original, replacement) {
  if (/^[A-Z]{2,}$/.test(original)) return replacement.toUpperCase()
  if (/^[A-Z]/.test(original)) return replacement.charAt(0).toUpperCase() + replacement.slice(1)
  return replacement
}

/** Re-capitalise a sentence after its framing clause was deleted. */
function capitalise(sentence) {
  const trimmed = String(sentence).replace(/^[，,、：:\s]+/, '')
  const cjk = trimmed.match(/^[\u4e00-\u9fff]/u)
  if (cjk !== null) return trimmed
  return trimmed.replace(/^[a-z]/, letter => letter.toUpperCase())
}

/** Rough length of the human-readable part of a fragment. */
function stripLatex(value) {
  return String(value).replace(/\\[a-zA-Z]+\*?/g, '').replace(/[${}\\]/g, '').replace(/\s+/g, '').trim()
}

function clip(value, size = 60) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  return text.length > size ? `${text.slice(0, size)}…` : text
}

function round(value) {
  return Math.round(Number(value) * 100) / 100
}

function clamp(value) {
  return Math.max(0, Math.min(100, value))
}

function positive(value, fallback) {
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? Math.floor(num) : fallback
}
