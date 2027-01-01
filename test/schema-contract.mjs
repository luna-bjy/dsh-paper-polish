/**
 * Tool output-schema contract regression.
 *
 * Host tool execution validates every returned value against `tool.output.schema`
 * before handing it to the model. A library returning `null` (or a field omitted
 * from a strict `additionalProperties: false` schema) makes the whole tool call
 * fail at runtime even though `execute` succeeded. This suite drives all mounted
 * tools over representative inputs (including error/empty/fallback branches),
 * validates each result against its declared output schema, and runs `render`.
 */
import { apply } from '../index.js'

let passed = 0
let failed = 0
const ok = (name, cond, extra) => {
  if (cond) { passed += 1; return }
  failed += 1
  console.log(`FAIL ${name}${extra ? ` :: ${extra}` : ''}`)
}

/** Minimal JSON Schema validator covering the constructs used by this plugin's schemas. */
function validate(value, schema, path = 'value') {
  const errs = []
  if (!schema || typeof schema !== 'object') return errs
  if (Array.isArray(schema.oneOf)) {
    if (!schema.oneOf.some(branch => validate(value, branch, path).length === 0)) {
      errs.push(`${path} does not match any oneOf branch`)
    }
    return errs
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    errs.push(`${path}=${JSON.stringify(value)} not in enum ${JSON.stringify(schema.enum)}`)
    return errs
  }
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type]
    const matches = types.some((t) => {
      if (t === 'null') return value === null
      if (t === 'array') return Array.isArray(value)
      if (t === 'object') return value !== null && typeof value === 'object' && !Array.isArray(value)
      if (t === 'integer') return typeof value === 'number' && Number.isInteger(value)
      if (t === 'number') return typeof value === 'number' && Number.isFinite(value)
      return typeof value === t
    })
    if (!matches) {
      errs.push(`${path} expected ${types.join('|')}, got ${value === null ? 'null' : typeof value}`)
      return errs
    }
  }
  if (value === null || typeof value !== 'object') return errs
  if (Array.isArray(value)) {
    if (schema.items !== undefined) value.forEach((item, i) => errs.push(...validate(item, schema.items, `${path}[${i}]`)))
    return errs
  }
  const props = schema.properties ?? {}
  for (const req of schema.required ?? []) {
    if (!(req in value)) errs.push(`${path}.${req} missing (required)`)
  }
  for (const [key, v] of Object.entries(value)) {
    if (key in props) errs.push(...validate(v, props[key], `${path}.${key}`))
    else if (schema.additionalProperties === false) errs.push(`${path}.${key} is not allowed (additionalProperties: false)`)
    else if (schema.additionalProperties !== null && typeof schema.additionalProperties === 'object') {
      errs.push(...validate(v, schema.additionalProperties, `${path}.${key}`))
    }
  }
  return errs
}

const workspace = process.cwd()
const tools = []
const ctx = {
  effect: fn => fn(),
  tools: { register: (definition) => { tools.push(definition); return () => {} } },
  systemPrompt: { section: () => () => {} },
  skills: { register: () => () => {} },
  llm: { listProviders: () => [], listModels: async () => [], prepareCall: async () => { throw new Error('offline stub') } },
  workingDirectory: { async ensure() { return workspace } },
  get: (name) => (name === 'webServer' ? { register: () => () => {} } : undefined),
}
apply(ctx, {})

ok('all mounted tools declare an output schema', tools.length >= 34 && tools.every(t => t.output && typeof t.output.schema === 'object'), `tools=${tools.length}`)
ok('every mounted tool provides output.render()', tools.every(t => typeof t.output.render === 'function'))

const texSample = [
  '\\section{Introduction}', '',
  'Recent studies \\cite{smith2020} show that our model significantly improves accuracy by 12.5\\% on three datasets.',
  'However, this is not just a model, but a framework that plays a pivotal role.',
  '$x_i = y_i + 1$ where $x_i$ is the output. As shown in Eq.~\\eqref{eq:missing}, $z_i$ is defined below.',
  '\\begin{equation} y_i = \\alpha x_i \\end{equation}',
  '\\begin{figure}\\centering\\caption{Accuracy comparison on three datasets.}\\label{fig:acc}\\end{figure}',
  'The results are shown in Figure~\\ref{fig:missing}. 95\\% CI [1.2, 3.4], $p = 0.03$, $t(28) = 2.31$, mean $\\pm$ SD.',
  '', '\\section{Methods}', '',
  'We trained the model for five seeds and we evaluated it on three datasets with a fixed schedule.',
  'We report the mean over five runs and the standard deviation is small.',
].join('\n')
const enPlain = 'This is a plain English paragraph without an IMRaD heading. It simply states a few facts and results. The sample size was 42.'
const zhSample = '本文提出一种方法。实验结果表明该方法在三个数据集上提升了 12.5%。\n\n## 摘要\n\n我们验证了模型的有效性，准确率为 91.4%。\n\n## 结论\n\n方法有效。'
const bib = '@article{smith2020, title={A Study}, author={Smith, John}, year={2020}}\n'

const casesFor = (toolName) => {
  const common = [
    { text: texSample, format: 'tex', bib },
    { text: enPlain, format: 'txt' },
    { text: zhSample, format: 'md' },
    { text: '', format: 'txt' },
  ]
  const specific = {
    polish_english: [
      { action: 'assess', text: enPlain, format: 'txt' },
      { action: 'assess', text: zhSample, format: 'md' },
      { action: 'assess', text: texSample, format: 'tex', section: 'methods' },
      { action: 'assess', text: '', format: 'txt' },
      { action: 'plan', section: 'abstract' },
      { action: 'plan', section: 'unknown-section' },
      { action: 'sections' },
      { action: 'abstract', text: texSample, format: 'tex' },
      { action: 'abstract', text: '', format: 'txt' },
      { action: 'citation', text: texSample, format: 'tex', bib },
      { action: 'voice', text: texSample, format: 'tex' },
    ],
    polish_caption: [
      { action: 'lint', caption: '**Short title.** Accuracy reaches 91.4\\% on three datasets \\label{fig:a}.', format: 'tex' },
      { action: 'lint', text: texSample, format: 'tex' },
      { action: 'lint', text: '', format: 'tex' },
      { action: 'echo', text: texSample, format: 'tex' },
      { action: 'echo', text: enPlain, format: 'txt' },
      { action: 'draft', text: texSample, format: 'tex' },
    ],
    polish_gpt: ['detect', 'prescribe', 'repair'].map(action => ({ action, text: texSample, format: 'tex' })),
    polish_humanize: ['assess', 'prescribe', 'deai'].map(action => ({ action, text: texSample, format: 'tex' })),
    polish_glossary: [
      { action: 'show' }, { action: 'learn', text: texSample },
      { action: 'audit', text: texSample }, { action: 'audit-abbrev', text: texSample },
    ],
    polish_bib: [
      { action: 'check', bib }, { action: 'context', text: texSample, bib },
      { action: 'density', text: texSample }, { action: 'freshness', bib },
      { action: 'claims', text: texSample, bib }, { action: 'crosscheck', bib },
    ],
    polish_template: [{ template: 'cumcm', text: zhSample }, { template: 'journal', text: texSample }, { template: 'mcm', text: enPlain }],
    polish_rubric: [{ template: 'cumcm', text: zhSample }, { template: 'mcm', text: enPlain }, { template: 'generic', text: texSample }],
    polish_apply: [{ action: 'plan', text: texSample }],
    polish_diff: [{ before: enPlain, after: enPlain + ' More.' }],
    polish_check: [{ before: enPlain, after: enPlain }],
    polish_verify: [
      { action: 'modules' },
      { before: enPlain, after: enPlain + ' More detail is added here.', write: false },
      { before: enPlain, after: enPlain + ' In the realm of modern AI, this plays a pivotal role.', strict: true, write: false },
      { text: texSample, format: 'tex', write: false },
      { text: zhSample, format: 'md', write: false },
      { text: '', format: 'txt', write: false },
      { before: enPlain, after: enPlain, checks: ['scan', 'lint', 'bogus'], write: false },
      { before: 'We measured 95.2% on 500 samples.', after: 'We measured 88.1% on 300 samples.', format: 'txt', write: false, includeHtml: true },
      { before: 'Only original text given, no revised.' },
      { after: 'Revised text with a missing original.', beforeFile: 'does-not-exist.tex', write: false },
      { before: enPlain, after: enPlain, format: 'txt' },
    ],
    polish_caption_extra: [],
  }
  return specific[toolName] ?? common
}

let checkedCalls = 0
for (const tool of tools) {
  const argsList = casesFor(tool.name)
  let toolOk = true
  let detail = ''
  for (const args of argsList) {
    checkedCalls += 1
    try {
      const out = await tool.execute(args, { cwd: workspace, signal: new AbortController().signal })
      const errs = validate(out, tool.output.schema)
      if (errs.length > 0) {
        toolOk = false
        detail = `args=${JSON.stringify(args).slice(0, 70)} :: ${errs.slice(0, 2).join('; ')}`
        break
      }
      const rendered = tool.output.render(args, out)
      const renderedText = JSON.stringify(rendered)
      if (typeof renderedText !== 'string' || renderedText.length === 0) {
        toolOk = false
        detail = `render produced empty output for args=${JSON.stringify(args).slice(0, 70)}`
        break
      }
    } catch (error) {
      toolOk = false
      detail = `threw for args=${JSON.stringify(args).slice(0, 70)}: ${error?.message ?? String(error)}`
      break
    }
  }
  ok(`${tool.name}: ${argsList.length} representative result(s) pass output schema and render`, toolOk, detail)
}

/* ---- explicit assertions for the two contracts fixed in v1.51.1 ---- */
{
  const english = tools.find(t => t.name === 'polish_english')
  const plainOut = await english.execute({ action: 'assess', text: enPlain, format: 'txt' }, { cwd: workspace, signal: new AbortController().signal })
  ok('polish_english: undetected IMRaD section is returned as "" (schema string), not null', plainOut.section === '' && typeof plainOut.section === 'string', JSON.stringify(plainOut.section))
  const renderedPlain = JSON.stringify(english.output.render({ action: 'assess' }, plainOut))
  ok('polish_english: render labels an undetected section as 未识别章节', renderedPlain.includes('未识别章节'), renderedPlain.slice(0, 120))

  const caption = tools.find(t => t.name === 'polish_caption')
  const echoOut = await caption.execute({ action: 'echo', text: texSample, format: 'tex' }, { cwd: workspace, signal: new AbortController().signal })
  ok('polish_caption: action=echo result includes a string note accepted by schema', typeof echoOut.note === 'string' && echoOut.note.length > 0 && validate(echoOut, caption.output.schema).length === 0)
}

console.log(`${checkedCalls} tool calls checked`)
if (failed > 0) {
  console.log(`${passed} passed, ${failed} failed`)
  process.exitCode = 1
} else {
  console.log(`${passed} passed`)
}
