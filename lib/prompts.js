/**
 * Prompt contracts for the cloud lane. Every prompt states the facts the local
 * extractor found, so the model is told exactly what must survive, and the
 * result is then verified by `polish_check` rather than trusted.
 * @module
 */

import { GPT_TELL_SUMMARY } from './gpt.js'
import { detectSection, sectionPlan } from './english.js'

/** Compact list of GPT sentence-construction tells, rendered into the system prompt. */
const GPT_CONTRACT = GPT_TELL_SUMMARY
  .filter(t => t.lang !== 'zh')
  .map(t => t.label)
  .join('、')

/**
 * English-manuscript style contract, distilled from the community prompt libraries
 * awesome-ai-research-writing (MSRA / ByteDance Seed / Shanghai AI Lab / PKU / USTC / SJTU
 * researchers) and scipilot-writing-skill. Injected whenever the rewrite output is English.
 */
const EN_STYLE_CONTRACT = [
  'English-manuscript style rules (apply whenever the output is English):',
  '- Sound like a native CS/STEM author who also reviews for NeurIPS/ICML/ICLR: plain, concrete, confident; common words over obscure vocabulary (use→not utilise, show→not demonstrate unless it is proven).',
  '- Tense: use past for completed experimental work and specific findings ("we trained", "accuracy improved"); keep present for what is still true now, including model descriptions and table/figure statements ("Table 1 shows"); never alternate tenses within one stretch of Methods or Results.',
  '- No em-dash (—) asides: recast as a relative clause, an appositive, parentheses, or a new sentence.',
  '- No bullet / numbered lists where connected prose reads better; keep a list only when it genuinely enumerates parallel items.',
  '- Cut stock transitions (Moreover, Furthermore, Additionally, It is worth noting that, In summary) and empty sentence-initial framing.',
  '- No stacked intensifiers (significant, crucial, novel, robust, comprehensive, seamless) unless a number or comparison backs them.',
  '- Hedge to match the evidence; never upgrade a claim, and never boost "demonstrates/establishes" beyond what the shown data supports.',
  '- Vary sentence length and openings, one claim per sentence, key result early in the sentence.',
  '- One idea per paragraph: open with a topic sentence that names the claim, then make every later sentence pay for it; split a paragraph whose later sentences stop sharing the opening keywords.',
  '- Bridge paragraphs: the next opening should pick up the previous paragraph\'s key term or signal the turn with an honest "However" / "Thus" / "In contrast"; do not drop in an unrelated claim.',
  '- Complete the moves the section owes the reader (context → gap → aim → method → finding → implication); do not leave a Results section with numbers but no stated finding, or a Discussion with no limitation.',
  '- Expand an acronym at first use ("Full Name (ABC)"), then use only the acronym.',
  '- Prefer a verb over a noun made from it ("make an evaluation" → "evaluate"); a stack of -tion/-ment nouns usually hides the action.',
  '- LaTeX-safe: escape bare % _ & #; keep every formula, \\cite/\\ref/\\label key byte-identical; emit LaTeX source, not Markdown headings or **bold**.',
].join('\n')

/** Heuristic: is this text mostly Latin script (so the English contract applies)? */
function mostlyLatin(text) {
  const s = String(text ?? '')
  const latin = (s.match(/[A-Za-z]/g) ?? []).length
  const cjk = (s.match(/[\u3400-\u9fff]/g) ?? []).length
  return latin >= Math.max(20, cjk * 1.6)
}

/** Rewrite modes, each with its own instruction block. */
export const MODES = {
  conservative: {
    label: '保守校订',
    instruction: 'Make the smallest changes that fix grammar, word choice, awkward phrasing, and empty filler. Keep sentence order, paragraph structure, and the author\'s own rhythm. Do not add transitions the author did not use.',
  },
  academic: {
    label: '学术正式',
    instruction: 'Raise the register to formal journal prose a native-English reviewer would accept: plain precise wording over obscure vocabulary, verbs over nominalisations, one claim per sentence, key result front-loaded. Split over-long sentences, delete formulaic transitions (Moreover / Furthermore / It is worth noting that) and hollow intensifiers (significant / crucial / novel / robust) unless a number backs them, and turn bullet dumps into coherent prose. Keep paragraph order.',
  },
  concise: {
    label: '精简压缩',
    instruction: 'Cut redundancy the way a copy-editor compresses: turn clauses into phrases and phrases into words ("in order to"→"to", "due to the fact that"→"because"), delete filler and repeated statements, tighten hedges that carry no information, and reorder so the key result leads the sentence. Aim to reduce length by 10–20% without dropping any fact, qualifier, or citation.',
  },
  native: {
    label: '母语化重写',
    instruction: 'Rewrite so it reads like an experienced native author who also reviews for NeurIPS/ICML/ICLR. Use the present tense for methods, models and results; prefer common concrete words (use, not utilise; show, not demonstrate, unless proven); recast any em-dash aside as a clause/appositive/new sentence; vary openings and length. You may reorder clauses inside a sentence, but keep the argument order and every qualifier at its original strength.',
  },
  degpt: {
    label: '去 GPT 句式',
    instruction: 'De-AI the SENTENCE CONSTRUCTION, not just the words. Break the model\'s rhythm: replace em-dash parentheticals with commas or parentheses, split "not just X but Y" and "not only … but also" into plain assertions, cut "…, thereby underscoring …" participle tails, avoid A-B-and-C tricolons where two items will do, delete rhetorical self-questions ("But why? The answer is…"), and stop opening consecutive sentences with the same connective. ALSO break the academic-GPT register: the trailing antithesis "…, not Y" (rewrite as a plain positive or parenthetical), the pivot "is not X; it is Y" (state Y directly), the reflexive "rather than / instead of" asides (drop the contrast when it adds nothing), and "and never X" declarations (use a normal limit sentence). Vary sentence length so it is not uniform. Do not change any fact, number, qualifier strength, citation, or named entity while doing so.',
  },
  translate: {
    label: '跨语投稿',
    instruction: 'Translate into idiomatic research prose in the target language for journal submission — write the sentence the way a native author would phrase it, never word-for-word. For English output: present tense for methods/results, no em-dashes, concrete common vocabulary, no \item bullet dumps. Keep numbers, units, formulas, citation markers, and named entities byte-identical. In "unresolved", flag any source sentence whose logic or quantifier is too weak to translate faithfully rather than silently smoothing it over.',
  },
  rebuttal: {
    label: '审稿回复',
    instruction: 'Rewrite as a response to reviewers: courteous, specific, non-defensive. Each point states what was changed and where. Never concede a result that the text does not already support.',
  },
}

/** Review rubric dimensions for the cross-model panel. */
export const RUBRIC = [
  { id: 'clarity', name: '清晰度与句级可读性' },
  { id: 'logic', name: '论证链与衔接' },
  { id: 'evidence', name: '主张与证据是否匹配' },
  { id: 'terminology', name: '术语准确与一致' },
  { id: 'quantification', name: '量化与统计表述规范' },
  { id: 'register', name: '语域与 AI 味' },
  { id: 'reproducibility', name: '方法可复现描述' },
  { id: 'figures', name: '图表引用与自明性' },
]

/**
 * Build the rewrite request pair.
 * @param {{ text: string, mode: string, target: string, facts: object, keepTerms: string[], extra: string }} input - request inputs.
 * @returns {{ system: string, user: string }} prompt pair.
 */
export function rewritePrompt(input) {
  const mode = MODES[input.mode] ?? MODES.academic
  const target = input.target === 'en' ? 'English' : input.target === 'zh' ? 'Simplified Chinese' : 'the same language as the source'
  const facts = renderFacts(input.facts)
  const keep = (input.keepTerms ?? []).filter(Boolean).slice(0, 40)
  const englishOutput = input.target === 'en' || (input.target !== 'zh' && mostlyLatin(input.text))
  const section = englishOutput ? (input.section ?? detectSection(input.text)) : null
  const movePlan = section === null ? null : sectionPlan(section)
  const system = [
    'You are a scholarly copy-editor working on one excerpt of a research manuscript.',
    'You edit language only. You are not an author: you never add data, experiments, citations, mechanisms, caveats, or claims.',
    'Match strength must be preserved exactly: keep "may/suggest/在一定程度上" unless the source already states more, and never upgrade it.',
    'The excerpt may be inside a larger paper; do not add introductions, summaries, headings, or commentary about your edits.',
    'Output rules: reply with ONE JSON object and nothing else, shaped as',
    '{"revised":"<full rewritten excerpt>","changes":[{"where":"<short locator>","from":"<source phrase>","to":"<new phrase>","why":"<one clause>"}],"preserved":["<facts you kept verbatim>"],"unresolved":["<anything you could not fix without changing content>"]}',
    'Put the rewritten text only in "revised". Keep Markdown, LaTeX commands, formulas, and citation markers structurally intact.',
    mode.instruction,
    englishOutput ? EN_STYLE_CONTRACT : '',
    movePlan !== null && movePlan.moves.length > 0
      ? `Section move checklist (${section}) — verify coverage of the material already present; never invent a missing move, list unsupported gaps in "unresolved" instead:\n${movePlan.moves.map(row => `- ${row.label} (${row.id}): ${row.stems[0]}`).join('\n')}`
      : '',
    (input.mode === 'degpt' || input.mode === 'native' || input.mode === 'academic')
      ? `These are GPT sentence-construction tells to actively avoid (${GPT_CONTRACT}): do not reproduce them; rewrite the construction, keep the content.`
      : '',
    input.styleNote ? `Venue contract (obey in wording, never at the cost of facts): ${input.styleNote}` : '',
  ].filter(line => line !== '').join('\n')

  const user = [
    `Language of the output: ${target}.`,
    `Editing mode: ${mode.label} (${input.mode}).`,
    keep.length > 0 ? `Terminology that must appear unchanged: ${keep.join(', ')}.` : '',
    facts,
    input.extra ? `Author-specific instruction (obey unless it would change facts): ${input.extra}` : '',
    '',
    'SOURCE:',
    input.text,
  ].filter(line => line !== '').join('\n')

  return { system, user }
}

/**
 * Build the reviewer request pair.
 * @param {{ text: string, focus: string, facts: object }} input - request inputs.
 * @returns {{ system: string, user: string }} prompt pair.
 */
export function reviewPrompt(input) {
  const system = [
    'You are reviewing one excerpt of a research manuscript for language and scholarly presentation only.',
    'Do not rewrite it and do not propose new results. Judge what is on the page.',
    'Report only defects you can point at, with the exact locator phrase. Prefer few high-value findings over a long list.',
    'Output rules: reply with ONE JSON object and nothing else, shaped as',
    '{"scores":{"clarity":0-5,"logic":0-5,"evidence":0-5,"terminology":0-5,"quantification":0-5,"register":0-5,"reproducibility":0-5,"figures":0-5},"findings":[{"dimension":"<rubric id>","severity":"high|medium|low","where":"<locator phrase from the text>","problem":"<what is wrong>","fix":"<the concrete edit to make>"}],"verdict":"<one sentence>"}',
    `Score rubric: ${RUBRIC.map(item => `${item.id}=${item.name}`).join('; ')}.`,
    '5 means no language defect found in that dimension; 1 means it blocks reading or misleads about evidence.',
    input.styleNote ? `Venue contract to judge against: ${input.styleNote}` : '',
  ].filter(line => line !== '').join('\n')
  const user = [
    input.focus ? `Review focus: ${input.focus}.` : 'Review focus: overall submission readiness of the language.',
    renderFacts(input.facts),
    '',
    'EXCERPT:',
    input.text,
  ].filter(line => line !== '').join('\n')
  return { system, user }
}

/** Render the locally extracted fact sheet that must survive. */
function renderFacts(facts) {
  if (facts === undefined || facts === null) return ''
  const lines = ['FACTS THAT MUST APPEAR VERBATIM IN YOUR OUTPUT (a checker will fail you otherwise):']
  if (facts.numbers?.length) lines.push(`- numbers/units: ${facts.numbers.slice(0, 40).join(', ')}`)
  if (facts.citations?.length) lines.push(`- citation markers: ${facts.citations.slice(0, 24).join(', ')}`)
  if (facts.entities?.length) lines.push(`- named entities/abbreviations: ${facts.entities.slice(0, 30).join(', ')}`)
  if (facts.forms?.length) lines.push(`- formulas kept as-is: ${facts.forms.slice(0, 12).join(' | ')}`)
  if (facts.claims?.length) lines.push(`- claim-strength words to keep: ${facts.claims.slice(0, 20).join(', ')}`)
  if (facts.terms?.length) lines.push(`- recurring terms (do not synonymise): ${facts.terms.slice(0, 25).join(', ')}`)
  return lines.length > 1 ? lines.join('\n') : ''
}

/** Compose the refine round that feeds a failed guard back to the model. */
export function refinePrompt(original, attempted, report, facts, styleNote) {
  return {
    system: [
      'You are fixing your own previous edit of a manuscript excerpt. A deterministic checker rejected it.',
      'Apply the smallest additional change that clears every listed violation. Never delete content to satisfy a length hint.',
      'Output rules: one JSON object only, shaped as {"revised":"...","changes":[{"where":"","from":"","to":"","why":""}],"preserved":[],"unresolved":[]}.',
      mostlyLatin(original) ? EN_STYLE_CONTRACT : '',
      styleNote ? `Venue contract: ${styleNote}` : '',
    ].filter(line => line !== '').join('\n'),
    user: [
      'CHECKER REPORT (must be cleared):',
      ...report.violations.map(v => `- ${v.kind}: ${v.detail}`),
      ...report.advisories.slice(0, 4).map(a => `- (soft) ${a.kind}: ${a.detail}`),
      '',
      renderFacts(facts),
      '',
      'ORIGINAL SOURCE:',
      original,
      '',
      'YOUR REJECTED ATTEMPT:',
      attempted,
    ].join('\n'),
  }
}
