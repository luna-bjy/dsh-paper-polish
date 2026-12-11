/**
 * Differentiated routing: decide what kind of paragraph a unit is, then hand it to
 * the model preset the user configured for that kind. Derivations want a strong
 * reasoning engine, an abstract wants a careful stylist, an error-analysis wants
 * one that keeps numbers exact — one global model choice cannot serve all of them.
 *
 * Classification is rule-based and deterministic: the same paragraph always lands
 * on the same route, so routing decisions are auditable instead of fuzzy.
 * @module
 */

import { extractFormulas } from './formula.js'

/** The paragraph classes the router distinguishes. */
export const UNIT_KINDS = ['description', 'derivation', 'abstract_conclusion', 'error_analysis']

/** Human labels for the panel and the tool output. */
export const UNIT_LABELS = {
  description: '普通描述',
  derivation: '推导证明',
  abstract_conclusion: '摘要/结论',
  error_analysis: '误差分析',
}

/** Marker phrases per class (weight, then the literals). */
const SIGNALS = {
  derivation: [
    3, [
      /由式\s*[（(]?\s*\d/, /代入\s*[（(]?\s*\d?/, /联立/, /化简/, /整理得/, /解得/, /两边取/, /取对数/,
      /可得/, /推得/, /导出/, /证毕/, /证明/, /引理/, /定理/, /命题/, /充要条件/, /单调(递增|递减)/, /收敛性/,
      /\bproof\b/i, /\bsubstitut\w+/i, /\brearrang\w+/i, /\byields\b/i, /\bimplies\b/i, /\bit follows\b/i,
      /\bwe derive\b/i, /\bderivation\b/i, /\bquadratic formula\b/i, /\binduction\b/i, /\blemma\b/i,
      /=\s*\\/, /\\Rightarrow/, /\\Leftrightarrow/, /\\sum_/, /\\int_/, /\\frac\{/,
    ],
  ],
  abstract_conclusion: [
    3, [
      /^摘要/, /^abstract\b/i, /综上所述/, /本文提出/, /本文所提/, /本文建立/, /本文针对/, /主要贡献/,
      /贡献如[下:：]/, /实验表明/, /仿真结果表明/, /结果验证/, /未来工作/, /后续研究/, /局限[性]?/,
      /综上所述/, /得出结论/, /结论\s*[（(]/,
      /\bIn this paper\b/, /\bwe propose\b/i, /\bwe present\b/i, /\bour main contributions?\b/i,
      /\bfuture work\b/i, /\bconclusion[s]?\b/i, /\bthis study\b/i, /\bthe proposed (?:model|method)\b/i,
    ],
  ],
  error_analysis: [
    3, [
      /误差/, /残差/, /偏差/, /相对误差/, /绝对误差/, /均方根/, /平均绝对误差/, /灵敏度/, /敏感性分析/,
      /稳健[性]?/, /鲁棒/, /置信区间/, /显著性/, /\s?p\s*[<>=]\s*0\.\d/, /检验统计量/, /拟合优度/,
      /决定系数/, /对比实验/, /消融/, /稳定性检验/, /收敛误差/, /异常值/, /缺失值处理/, /误差来源/,
      /\berror (?:analysis|bar|propagation)\b/i, /\bRMSE\b/, /\bMAE\b/, /\bMAPE\b/, /\bR\^?2\b/,
      /\bsensitivity\b/i, /\brobustness\b/i, /\bconfidence interval\b/i, /\bablation\b/i,
      /\bstatistical(?:ly)? significant\b/i, /\boutlier/i, /\bvalidation\b/i, /\buncertainty\b/i,
    ],
  ],
  description: [1, []],
}

/** Headings that settle a class on their own. */
const HEADING_HINTS = [
  [/摘\s*要|abstract\b/i, 'abstract_conclusion', 4],
  [/结\s*论|conclusion|总\s*结|summary|contributions/i, 'abstract_conclusion', 4],
  [/误差|灵敏度|敏感[性度]|稳健|鲁棒|稳定性|不确定度|error analysis|sensitivity|robustness|uncertainty|validation/i, 'error_analysis', 4],
  [/推导|求解过程|模型求解|算法流程|证明|derivation|proof|solution procedure/i, 'derivation', 3],
]

/**
 * Classify one paragraph.
 * @param {string} text - the unit text (may contain markup).
 * @param {{ heading?: string, format?: string, position?: number, total?: number }} [context] - heading trail and position hints.
 * @returns {{ kind: string, confidence: number, signals: string[], formulas: number }} the classification.
 */
export function classifyUnit(text, context = {}) {
  const source = String(text ?? '')
  const plain = source.replace(/\\[A-Za-z]+\*?|[{}$\\\[\]()]/g, ' ')
  const formulas = extractFormulas(source, context.format ?? 'tex').length
  const scores = {}
  const hits = {}
  for (const kind of UNIT_KINDS) {
    const [weight, patterns] = SIGNALS[kind]
    let score = 0
    const found = []
    for (const pattern of patterns) {
      if (pattern.test(plain)) {
        score += weight
        found.push(String(pattern).slice(1, 24))
      }
    }
    if (kind === 'derivation' && formulas >= 2) {
      score += 2
      found.push(`公式×${formulas}`)
    }
    if (kind === 'derivation' && formulas > 0 && /[=≈]/.test(plain) && /\d/.test(plain)) score += 1
    scores[kind] = score
    hits[kind] = found
  }
  for (const [pattern, kind, bonus] of HEADING_HINTS) {
    if (pattern.test(String(context.heading ?? ''))) scores[kind] += bonus
  }
  // Position hints: the first and last units are overwhelmingly abstract/conclusion
  // material in competition papers, so nudge rather than force.
  if (context.position === 1) scores.abstract_conclusion += 1
  if (context.total !== undefined && context.position === context.total) scores.abstract_conclusion += 1

  const ranked = UNIT_KINDS.slice().sort((a, b) => scores[b] - scores[a] || kindOrder(a) - kindOrder(b))
  const best = ranked[0]
  const sum = UNIT_KINDS.reduce((total, kind) => total + scores[kind], 0)
  const confidence = sum === 0 ? 0.35 : Math.min(0.98, scores[best] === 0 ? 0.3 : 0.35 + 0.6 * (scores[best] / sum))
  const kind = scores[best] <= 0 ? 'description' : best
  return { kind, confidence: Math.round(confidence * 100) / 100, signals: hits[kind].slice(0, 6), formulas }
}

/** Preference order when scores tie (specific classes win over generic ones). */
function kindOrder(kind) {
  return { error_analysis: 0, derivation: 1, abstract_conclusion: 2, description: 3 }[kind] ?? 9
}

/**
 * Resolve which routes a paragraph class should use.
 * @param {string} kind - classification from {@link classifyUnit}.
 * @param {object} cfg - resolved plugin config (cfg.routing, cfg.cloud).
 * @returns {{ routes: string[], source: string, note: string }} the routing decision.
 */
export function routesForUnit(kind, cfg) {
  const table = cfg.routing ?? {}
  const perKind = Array.isArray(table[kind]) ? table[kind].filter(Boolean) : []
  const fallback = Array.isArray(cfg.cloud?.models) ? cfg.cloud.models.filter(Boolean) : []
  if (perKind.length > 0) {
    return { routes: perKind, source: `routing.${kind}`, note: `${UNIT_LABELS[kind] ?? kind} → 预设路由 ${perKind.length} 条` }
  }
  if (fallback.length > 0) {
    return { routes: fallback, source: 'cloud.models', note: `${UNIT_LABELS[kind] ?? kind} 未配专属路由，沿用 cloud.models` }
  }
  return { routes: [], source: 'auto', note: `${UNIT_LABELS[kind] ?? kind} 自动择路（未配置路由表）` }
}

/**
 * The routing table as configured, for the dashboard and the tool description.
 * @param {object} cfg - resolved plugin config.
 * @returns {Array<{ kind: string, label: string, routes: string[], source: string }>} one row per class.
 */
export function routingTable(cfg) {
  return UNIT_KINDS.map(kind => {
    const decision = routesForUnit(kind, cfg)
    return { kind, label: UNIT_LABELS[kind] ?? kind, routes: decision.routes, source: decision.source }
  })
}
