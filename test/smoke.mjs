/**
 * Contract smoke test: mounts the plugin against a stub Cordis context, then
 * validates the tool schemas against the enforced JSON-Schema subset, executes
 * every tool, and renders the results. Run with `node test/smoke.mjs`.
 */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, resolveConfig } from '../index.js'

const ALLOWED = new Set(['type', 'oneOf', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const', 'description', 'title', 'default', 'examples'])
const TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'])

/** Mirror of dsh-tools assertSupportedJsonSchema for the subset we use. */
function assertSchema(node, path = 'schema') {
  assert.equal(typeof node, 'object', `${path} must be an object`)
  assert.notEqual(node, null, `${path} must not be null`)
  for (const key of Object.keys(node)) {
    assert.ok(ALLOWED.has(key), `${path}.${key} is outside the enforced subset`)
  }
  if (node.type !== undefined) assert.ok(TYPES.has(node.type), `${path}.type invalid: ${node.type}`)
  if (node.type === 'object') {
    if (node.properties !== undefined) {
      for (const [key, child] of Object.entries(node.properties)) assertSchema(child, `${path}.properties.${key}`)
    }
    if (node.required !== undefined) {
      assert.ok(Array.isArray(node.required) && node.required.every(key => typeof key === 'string'), `${path}.required`)
      for (const key of node.required) assert.ok(node.properties && key in node.properties, `${path}.required names undeclared ${key}`)
    }
    if (node.additionalProperties !== undefined) assert.equal(typeof node.additionalProperties, 'boolean', `${path}.additionalProperties`)
  }
  if (node.type === 'array' && node.items !== undefined) assertSchema(node.items, `${path}.items`)
}

/** Actual JSON type of a value, using the schema vocabulary. */
function jsonType(value) {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number'
  return typeof value
}

/** JSON-Schema typing: every integer is also a number, nothing else widens. */
function typeAccepts(declared, actual) {
  const got = jsonType(actual)
  if (declared === 'number') return got === 'number' || got === 'integer'
  return declared === got
}

/**
 * Host-side output contract: dsh-tools rejects any tool result whose value
 * violates the declared property types or carries undeclared keys
 * (`returned invalid output`), so the same check runs here against every tool
 * the tests execute. A declared field may also not come back as undefined or
 * NaN — neither survives the lossless-JSON requirement.
 */
function assertValueMatchesSchema(toolName, schema, value) {
  if (!schema || schema.type !== 'object' || !schema.properties) return
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    assert.fail(`${toolName}: value must be an object, got ${jsonType(value)}`)
  }
  for (const [key, node] of Object.entries(schema.properties)) {
    if (!(key in value)) continue
    const actual = value[key]
    if (actual === undefined) assert.fail(`${toolName}.${key}: declared but returned undefined`)
    if (typeof actual === 'number' && !Number.isFinite(actual)) {
      assert.fail(`${toolName}.${key}: ${actual} is not lossless JSON`)
    }
    if (node.type && !typeAccepts(node.type, actual)) {
      assert.fail(`${toolName}.${key}: schema says ${node.type}, value is ${jsonType(actual)}`)
    }
  }
  if (schema.additionalProperties === false) {
    const undeclared = Object.keys(value).filter(key => !(key in schema.properties))
    if (undeclared.length > 0) {
      assert.fail(`${toolName}: undeclared output field(s) ${undeclared.join(', ')}`)
    }
  }
}

const tools = []
const sections = []
const skills = []
const disposers = []

const workspace = await mkdtemp(join(tmpdir(), 'paper-polish-'))
await writeFile(join(workspace, 'draft.tex'), '\\section{Method}\nWe leverage $x^2$ to evaluate.\n\nAccuracy is 91.4% [3].\n', 'utf8')

const routes = []
const ctx = {
  effect: (fn) => { disposers.push(fn()) },
  tools: {
    register: (definition) => {
      const raw = definition.execute
      tools.push({
        ...definition,
        execute: async (args, exec) => {
          const value = await raw(args, exec)
          assertValueMatchesSchema(definition.name, definition.output?.schema, value)
          return value
        },
      })
      return () => {}
    },
  },
  systemPrompt: { section: (section) => { sections.push(section); return () => {} } },
  skills: { register: (skill) => { skills.push(skill); return () => {} } },
  llm: {
    listProviders: () => [{ id: 'stub', name: 'Stub' }],
    listModels: async () => [{ provider: 'stub', id: 'm1', name: 'M1' }],
    prepareCall: async () => { throw new Error('stub has no transport') },
  },
  workingDirectory: { async ensure() { return workspace } },
}

ctx.get = (name) => (name === 'webServer'
  ? { register: (route) => { routes.push(route); return () => {} } }
  : undefined)

apply(ctx, { maxSentenceWords: 30, guidance: true, skill: true })

const results = []
async function record(name, fn) {
  try {
    await fn()
    results.push(`ok   ${name}`)
  } catch (error) {
    results.push(`FAIL ${name}: ${error.message}`)
  }
}

const scanTool = tools.find(tool => tool.name === 'polish_scan')
const checkTool = tools.find(tool => tool.name === 'polish_check')
const vocabTool = tools.find(tool => tool.name === 'polish_vocab')

const chinese = '随着人工智能技术的不断发展，深度学习在医学影像领域得到了广泛应用。为了提高诊断的准确性，'
  + '研究人员提出了一种基于注意力机制的多尺度特征融合的方法，通过实验使模型的准确率有了显著的提升（达到 91.4%）。'
const polished = '深度学习已广泛用于医学影像分析。为提高诊断准确性，研究人员提出一种基于注意力机制的多尺度特征融合方法；'
  + '实验显示模型准确率达 91.4%。'

await record('humanize measures, prescribes and de-AIs without a model', async () => {
  const humanizeTool = tools.find(tool => tool.name === 'polish_humanize')
  const source = '# 引言\n\n随着深度学习的不断发展，目标检测得到了广泛应用。综上所述，本文方法有效，具有良好的应用前景，为后续研究奠定了坚实的基础。实验结果表明该模型是可行的。\n\n我们采集了 1200 张图像，准确率达到 91.4%，较基线提升 3.2 个百分点[3]。\n'

  const report = await humanizeTool.execute({ action: 'assess', text: source }, {})
  assert.equal(report.error, '', JSON.stringify(report).slice(0, 200))
  assert.ok(report.score > 0 && report.score < 100, String(report.score))
  assert.ok(report.residual > 0, 'boilerplate must be counted as residual')
  assert.notEqual(report.verdict, 'human', 'a passage still carrying boilerplate cannot be called human')
  assert.ok(Object.keys(report.features).length >= 6, JSON.stringify(Object.keys(report.features)))
  assert.match(humanizeTool.output.render({}, report)[0].text, /人味/)

  const plan = await humanizeTool.execute({ action: 'prescribe', text: source, limit: 8 }, {})
  assert.ok(plan.items.length >= 3, JSON.stringify(plan.items.map(item => item.kind)))
  assert.ok(plan.items.every(item => item.move && item.issue), 'every prescription needs an actionable move')
  assert.match(plan.summary, /deai/, plan.summary)
  assert.match(humanizeTool.output.render({}, plan)[0].text, /处方/)

  const local = await humanizeTool.execute({ action: 'deai', text: source }, {})
  assert.ok(local.changed && local.edits.length >= 1, JSON.stringify(local).slice(0, 240))
  assert.ok(local.scoreAfter > local.scoreBefore, `${local.scoreBefore}→${local.scoreAfter}`)
  assert.ok(local.text.includes('91.4%') && local.text.includes('1200') && local.text.includes('[3]'),
    'numbers and citation markers must survive byte-for-byte')
  assert.ok(!local.text.includes('随着深度学习的不断发展') && !local.text.includes('综上所述'),
    'sentence-initial framing must be stripped')
  assert.ok(!/写明|建议|delete/.test(local.text), 'a dictionary note must never be pasted into the prose')
  assert.match(humanizeTool.output.render({}, local)[0].text, /本地改写/)

  // No llm exists in this harness, so rewrite must degrade to the local text, not error.
  const clouded = await humanizeTool.execute({ action: 'rewrite', text: source }, {})
  assert.ok(clouded.text.includes('91.4%'), 'a cloud failure must fall back to the local version')
  assert.ok(clouded.edits.length >= 1 && clouded.cloudError.length > 0, JSON.stringify(clouded.cloudError))

  // Regression: masked offsets must never be used to slice the raw text. A framing
  // cliché sitting after a formula used to eat the \section that followed it.
  const structural = '随着深度学习的不断发展，目标检测方法被广泛研究与应用。\n\n\\begin{equation}\n\\min Z=\\sum_{i=1}^{n} 0.12 w_i x_i\n\\end{equation}\n\n\\section{结论}\n综上所述，本文方法在三项指标上均有提升，值得进一步验证。\n'
  const afterFormula = await humanizeTool.execute({ action: 'deai', text: structural, format: 'tex' }, {})
  assert.ok(afterFormula.edits.length >= 2, `both framing clauses should go: ${JSON.stringify(afterFormula.edits)}`)
  assert.ok(afterFormula.text.includes('\\section{结论}'), 'a command after a formula must survive the offset shift')
  assert.ok(afterFormula.text.includes('\\begin{equation}'), 'the equation environment must stay intact')
  assert.ok(afterFormula.text.includes('\\min Z=\\sum_{i=1}^{n} 0.12 w_i x_i'), 'formula bytes must be untouched')
  assert.ok(!/结论本文|应用。目[标标]/.test(afterFormula.text), `no spliced fragment may appear: ${afterFormula.text}`)
  assert.ok(afterFormula.skipped.every(item => item.reason !== undefined), 'every rollback must state why')

  assert.deepEqual(JSON.parse(JSON.stringify(local)), local, 'the deai result must be lossless JSON')
})

await record('polish_gpt detects, prescribes and repairs GPT structure losslessly', async () => {
  const gptTool = tools.find(tool => tool.name === 'polish_gpt')
  const en = "In today's fast-paced world, it is important to note that this study demonstrates how AI — a cutting-edge, robust, and scalable technology — improves learning, thereby underscoring its value. Not only does it help, but it also empowers each and every learner."
  const detect = await gptTool.execute({ action: 'detect', text: en }, {})
  assert.equal(detect.error, '', JSON.stringify(detect).slice(0, 200))
  assert.ok(detect.score > 40 && detect.rows.length >= 2, JSON.stringify(detect.stats))
  assert.ok(detect.signals.some(s => s.id === 'emdash'), 'em-dash parenthetical must register')
  assert.ok(detect.families && typeof detect.families.marketing.hits === 'number' && typeof detect.families.academic.hits === 'number', 'families breakdown present')
  assert.match(gptTool.output.render({}, detect)[0].text, /GPT 句式/)

  const plan = await gptTool.execute({ action: 'prescribe', text: en }, {})
  assert.ok(plan.items.length >= 3 && plan.items.every(i => i.move && i.label), JSON.stringify(plan.items.map(i => i.label)))
  assert.ok(plan.safeAutoCount >= 1, 'the tautology and dash should be auto-safe')

  const rep = await gptTool.execute({ action: 'repair', text: en }, {})
  assert.ok(rep.changed && rep.scoreAfter < rep.scoreBefore, `${rep.scoreBefore}→${rep.scoreAfter}`)
  assert.ok(!rep.text.includes(' — ') && !/each and every/i.test(rep.text), 'safe structural edits applied')
  assert.ok(/study demonstrates/i.test(rep.text), 'content a repair must not silently delete stays')
  assert.deepEqual(JSON.parse(JSON.stringify(rep)), rep, 'the gpt repair result must be lossless JSON')
})


await record('mounts thirty-five tools, one section, one skill', () => {
  assert.deepEqual(tools.map(tool => tool.name).sort(), [
    'polish_apply', 'polish_audit', 'polish_bib', 'polish_cache', 'polish_caption', 'polish_check', 'polish_diff',
    'polish_discourse', 'polish_english', 'polish_figmatch', 'polish_glossary', 'polish_gpt', 'polish_grammar',
    'polish_guard', 'polish_humanize', 'polish_lint', 'polish_math', 'polish_models', 'polish_pipeline',
    'polish_preflight', 'polish_queue', 'polish_refs', 'polish_report', 'polish_review', 'polish_rewrite',
    'polish_rubric', 'polish_scan', 'polish_stats', 'polish_template', 'polish_trace', 'polish_translate',
    'polish_verify', 'polish_versions', 'polish_vocab', 'polish_voice',
  ])
  assert.equal(tools.length, 35)
  assert.equal(new Set(tools.map(tool => tool.name)).size, 35, 'tool names must be unique')
  assert.equal(new Set(tools.map(tool => tool.effect?.id).filter(Boolean)).size, 0, 'no tool may declare an effect id')
  assert.equal(sections.length, 1)
  assert.equal(sections[0].name, 'paper-polish:loop')
  assert.equal(typeof sections[0].order, 'number')
  assert.equal(sections[0].interpolate, false, 'literal braces would break interpolation')
  assert.equal(skills.length, 1)
  assert.equal(skills[0].name, 'paper-polish')
  assert.match(skills[0].name, /^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'skill name must be kebab-case')
  assert.ok(skills[0].content.length > 800, 'skill body too thin')
  assert.equal(disposers.filter(Boolean).length, disposers.length, 'every registration returns a disposer')
})

await record('bib flags duplicate keys and renders the verdict', async () => {
  const tool = tools.find(t => t.name === 'polish_bib')
  const out = await tool.execute({
    text: '@article{a, author={A}, title={T}, journal={J}, year={2020}}\n@article{a, author={B}, title={U}, journal={K}, year={2021}}',
  }, {})
  assert.equal(out.verdict, 'fail')
  assert.ok(out.findings.some(f => f.id === 'duplicate_key'), JSON.stringify(out.findings))
  assert.equal(out.error, '')
  const rendered = tool.output.render({}, out)
  assert.equal(rendered[0].type, 'text')
  assert.match(rendered[0].text, /FAIL/, rendered[0].text.slice(0, 120))
})

await record('grammar flags an article error and renders the verdict', async () => {
  const tool = tools.find(t => t.name === 'polish_grammar')
  const out = await tool.execute({ text: 'This is a apple. We used a MRI.' }, {})
  assert.equal(out.verdict, 'warn')
  assert.ok(out.findings.some(f => f.id === 'article_choice'), JSON.stringify(out.findings))
  assert.equal(out.error, '')
  const rendered = tool.output.render({}, out)
  assert.match(rendered[0].text, /WARN/, rendered[0].text.slice(0, 120))
})

await record('stats flags a p-value error and renders the verdict', async () => {
  const tool = tools.find(t => t.name === 'polish_stats')
  const out = await tool.execute({ text: 'The result was significant (p<.05). The effect was large (d = 0.2). P = 0.000.' }, {})
  assert.equal(out.verdict, 'warn')
  assert.ok(out.findings.some(f => f.id === 'p_equals_zero'), JSON.stringify(out.findings))
  assert.ok(out.findings.some(f => f.id === 'effect_label_mismatch'), JSON.stringify(out.findings))
  assert.equal(out.error, '')
  const rendered = tool.output.render({}, out)
  assert.match(rendered[0].text, /WARN/, rendered[0].text.slice(0, 120))
})

await record('preflight reduces a lint failure to one verdict', async () => {
  const tool = tools.find(t => t.name === 'polish_preflight')
  const out = await tool.execute({ text: 'Accuracy improved by 5% overall.', format: 'tex', checks: ['lint'] }, {})
  assert.equal(out.verdict, 'fail')
  assert.ok(out.blockers.includes('lint'), JSON.stringify(out.blockers))
  assert.ok(out.todo.length >= 1, JSON.stringify(out.todo))
  assert.equal(out.error, '')
  const rendered = tool.output.render({}, out)
  assert.match(rendered[0].text, /FAIL/, rendered[0].text.slice(0, 120))
})

await record('english coach assesses prose and returns section moves', async () => {
  const tool = tools.find(t => t.name === 'polish_english')
  const out = await tool.execute({ text: '\\section{Methods}\nWe use three datasets. We use the same split. We use five seeds. We use accuracy. We use latency. We use all baselines.', format: 'tex' }, {})
  assert.equal(out.error, '', JSON.stringify(out).slice(0, 200))
  assert.equal(out.section, 'methods')
  assert.ok(out.hotspots.some(row => row.kind === 'opening_repeat'), JSON.stringify(out.hotspots))
  assert.match(tool.output.render({}, out)[0].text, /英文写作体检/)
  const plan = await tool.execute({ action: 'plan', section: 'abstract' }, {})
  assert.equal(plan.moves.length, 5, JSON.stringify(plan.moves))
  assert.ok(plan.moves.some(row => row.id === 'gap'), JSON.stringify(plan.moves))
  assert.match(tool.output.render({}, plan)[0].text, /写作清单/)
})

await record('every tool honours the output contract', () => {
  for (const tool of tools) {
    assert.ok(typeof tool.description === 'string' && tool.description.length > 60, `${tool.name} description`)
    assert.equal(typeof tool.execute, 'function', `${tool.name} execute`)
    assert.ok(tool.output, `${tool.name} output missing`)
    assert.equal(typeof tool.output.render, 'function', `${tool.name} output.render missing`)
    assertSchema(tool.output.schema, `${tool.name}.output`)
    for (const [key, node] of Object.entries(tool.parameters)) {
      const extra = Object.keys(node).filter(name => !ALLOWED.has(name))
      assert.deepEqual(extra, [], `${tool.name}.${key} uses unsupported keywords ${extra}`)
      assert.ok(typeof node.description === 'string' && node.description.length > 8, `${tool.name}.${key} needs a description`)
    }
  }
})

await record('scan flags the Chinese draft and the rewrite improves it', async () => {
  const before = await scanTool.execute({ text: chinese }, {})
  const after = await scanTool.execute({ text: polished }, {})
  assert.ok(before.counters.cliche_zh >= 2, JSON.stringify(before.counters))
  assert.ok(before.counters.agentless >= 1, 'agentless clause missed')
  assert.ok(after.score >= before.score, `score ${before.score} → ${after.score}`)
  const rendered = scanTool.output.render({}, before)
  assert.equal(rendered[0].type, 'text')
  assert.match(rendered[0].text, /score=|评分/, rendered[0].text.slice(0, 120))
})

await record('check accepts the good rewrite and rejects a lossy one', async () => {
  const good = await checkTool.execute({ before: chinese, after: polished }, {})
  assert.ok(['pass', 'warn'].includes(good.verdict), JSON.stringify(good.violations))
  const lossy = await checkTool.execute({ before: chinese, after: polished.replace('91.4%', '很高') }, {})
  assert.equal(lossy.verdict, 'fail')
  assert.ok(lossy.violations.some(v => v.kind === 'number_lost'), JSON.stringify(lossy.violations))
  const rendered = checkTool.output.render({}, lossy)
  assert.match(rendered[0].text, /FAIL/, rendered[0].text)
})

await record('check catches invented numbers and lost terms', async () => {
  const invented = await checkTool.execute({ before: 'The method is efficient.', after: 'The method runs 2x faster than ResNet-50.' }, {})
  assert.ok(invented.violations.length >= 1, JSON.stringify(invented))
  const entity = await checkTool.execute({ before: 'YOLOv8 detects defects.', after: 'The detector detects defects.' }, {})
  assert.ok(entity.violations.some(v => v.kind === 'entity_lost'), JSON.stringify(entity.violations))
})

await record('vocab answers in both modes', async () => {
  const scanned = await vocabTool.execute({ text: chinese }, {})
  assert.ok(scanned.hits.length >= 1, JSON.stringify(scanned.categories))
  const lookup = await vocabTool.execute({ query: '综上所述' }, {})
  assert.ok(lookup.matches.length >= 1 || lookup.note.length > 0)
  const rendered = vocabTool.output.render({}, scanned)
  assert.ok(rendered[0].text.length > 20, rendered[0].text)
})

await record('config overrides reach the schema text', () => {
  assert.match(scanTool.parameters.maxSentenceWords.description, /30/, scanTool.parameters.maxSentenceWords.description)
})

await record('empty and missing inputs fail safe', async () => {
  assert.equal((await scanTool.execute({ text: '' }, {})).stats.sentences, 0)
  const result = await checkTool.execute({ before: '', after: '' }, {})
  assert.ok(['pass', 'warn', 'fail'].includes(result.verdict))
  assert.ok((await vocabTool.execute({}, {})).note.length > 0)
})

await record('cloud tools degrade cleanly when the route fails', async () => {
  const cloudTool = tools.find(tool => tool.name === 'polish_rewrite')
  const out = await cloudTool.execute({ text: 'We leverage this method; accuracy 91.4% [3].' }, {})
  assert.ok(['failed', 'unavailable'].includes(out.status), JSON.stringify(out).slice(0, 220))
  assert.ok(cloudTool.output.render({}, out)[0].text.length > 10)
  const statusTool = tools.find(tool => tool.name === 'polish_models')
  const report = await statusTool.execute({}, {})
  assert.ok(report.models.length >= 1 && Array.isArray(report.selected))
})

await record('glossary tool persists through the host fs contract', async () => {
  const tool = tools.find(tool => tool.name === 'polish_glossary')
  const exec = { agent: {} }
  const added = await tool.execute({ action: 'add', entries: [{ zh: '准确率', en: 'accuracy', form: 'accuracy', variants: ['准确度'] }] }, exec)
  assert.equal(added.saved, true, JSON.stringify(added))
  assert.equal(added.entries.length, 1)
  const shown = await tool.execute({ action: 'show' }, exec)
  assert.equal(shown.exists, true)
  assert.ok(shown.path.includes('.dsh-paper-polish/glossary.json') || shown.path.includes('.dsh-paper-polish\\glossary.json'), shown.path)
  const audited = await tool.execute({ action: 'audit', text: '本方法准确度为 91.4%。' }, exec)
  assert.ok(audited.violations.some(row => row.used === '准确度'), JSON.stringify(audited))
  const learned = await tool.execute({ action: 'learn', text: '注意力机制（Attention Mechanism）被用于融合。' }, exec)
  assert.ok(learned.candidates.some(row => row.zh === '注意力机制'), JSON.stringify(learned.candidates))
  const noAgent = await tool.execute({ action: 'show' }, {})
  assert.ok(noAgent.error.includes('agent'), JSON.stringify(noAgent))
})

await record('report, discourse, figmatch and voice execute and render', async () => {
  const exec = { agent: {} }
  const uniform = [
    'However, the array was calibrated against a reference unit, which underscores the reliability of the setup.',
    'However, the reaction was repeated in three flasks, which underscores the reliability of the setup.',
    'However, the residuals were examined across the band, which underscores the reliability of the setup.',
    'However, the training split was shuffled each epoch, which underscores the reliability of the setup.',
    'However, the campaign ran for eleven consecutive days, which underscores the reliability of the setup.',
    'However, the grid was refined until the error settled, which underscores the reliability of the setup.',
  ].join('\n\n')

  const reportTool = tools.find(tool => tool.name === 'polish_report')
  const rep = await reportTool.execute({
    text: `\\section{Results}\nFigure 3 shows that the method always converges and delivers a marked improvement.\n\n${uniform}\n`,
    format: 'tex',
  }, exec)
  assert.equal(rep.ok, true, JSON.stringify(rep).slice(0, 200))
  assert.ok(rep.probes.length >= 12, `${rep.probes.length} probes`)
  assert.ok(rep.findings.length > 0, 'a dirty manuscript must produce findings')
  assert.equal(rep.fixOrder.reduce((sum, row) => sum + row.count, 0), rep.findings.length, 'batches cover every finding')
  assert.ok(rep.fixOrder.every(row => typeof row.tool === 'string' && row.tool.startsWith('polish_')), 'each batch names a tool')
  assert.ok(rep.probes.some(row => row.id === 'discourse'), 'the cross-paragraph probe is folded in')
  assert.match(reportTool.output.render({}, rep)[0].text, /总体检/)
  assert.ok(rep.markdown.includes('建议修复顺序'))
  const leak = node => {
    if (node === undefined || (typeof node === 'number' && !Number.isFinite(node))) return true
    if (Array.isArray(node)) return node.some(leak)
    if (node && typeof node === 'object') return Object.values(node).some(leak)
    return false
  }
  assert.ok(!leak(rep), 'no undefined or non-finite value in the report')

  const discourseTool = tools.find(tool => tool.name === 'polish_discourse')
  const disc = await discourseTool.execute({ text: uniform, format: 'txt' }, exec)
  assert.ok(['mixed', 'templated'].includes(disc.verdict), disc.verdict)
  assert.ok(disc.rows.some(row => row.rule === 'closer-monotony'), JSON.stringify(disc.rows.map(row => row.rule)))
  assert.ok(disc.todos.length === disc.rows.length)
  assert.match(discourseTool.output.render({}, disc)[0].text, /跨段/)
  const quiet = await discourseTool.execute({ text: 'One short paragraph on its own.', format: 'txt' }, exec)
  assert.ok(quiet.verdict === 'clean' && quiet.limitations.length >= 1, JSON.stringify(quiet))

  const figTool = tools.find(tool => tool.name === 'polish_figmatch')
  const fig = await figTool.execute({
    text: '\\section{R}\nThe error falls by 40\\% in Figure \\ref{fig:x}.\n\\begin{figure}\\caption{Error reduced by 35\\%.}\\label{fig:x}\\end{figure}\n',
    format: 'tex',
  }, exec)
  assert.equal(fig.ok, true)
  assert.ok(fig.rows.some(row => row.rule === 'drift'), JSON.stringify(fig.rows.map(row => row.rule)))
  assert.equal(fig.verdict, 'risk')
  assert.ok(fig.todos.every(line => line.startsWith('[图表数字]')))
  assert.match(figTool.output.render({}, fig)[0].text, /冲突/)
  const nofig = await figTool.execute({ text: 'Prose with 42 widgets and no floats.', format: 'txt' }, exec)
  assert.equal(nofig.verdict, 'clean')

  const voiceTool = tools.find(tool => tool.name === 'polish_voice')
  const show0 = await voiceTool.execute({ action: 'show' }, exec)
  assert.equal(show0.ok, true)
  assert.equal(show0.exists, false, 'a fresh workspace has no profile')
  const sample = Array.from({ length: 30 }, (_, i) => `We measured run ${i + 1} at ${20 + i} degrees under the same protocol.`).join(' ')
  const refreshed = await voiceTool.execute({ action: 'refresh', sampleText: sample }, exec)
  assert.equal(refreshed.ok, true, refreshed.error)
  assert.ok(refreshed.sentences >= 30 && refreshed.added === 1, JSON.stringify({ s: refreshed.sentences, a: refreshed.added }))
  const recorded = await voiceTool.execute({ action: 'record', patchId: 'x1', kind: 'diction', adopted: true, original: 'leverage the', replacement: 'use the' }, exec)
  assert.equal(recorded.recorded, true)
  const twice = await voiceTool.execute({ action: 'record', patchId: 'x1', kind: 'diction', adopted: true, original: 'leverage the', replacement: 'use the' }, exec)
  assert.equal(twice.recorded, false, 'a repeated decision is idempotent')
  const derived = await voiceTool.execute({ action: 'derive' }, exec)
  assert.ok(derived.habits.length >= 1 && derived.prompt.includes('作者声音画像'), JSON.stringify(derived.habits))
  assert.match(voiceTool.output.render({}, derived)[0].text, /声音画像/)
  const badRecord = await voiceTool.execute({ action: 'record' }, exec)
  assert.equal(badRecord.ok, false)
  const badRefresh = await voiceTool.execute({ action: 'refresh' }, exec)
  assert.equal(badRefresh.ok, false, 'refresh without text must not pretend')
  const reset = await voiceTool.execute({ action: 'reset' }, exec)
  assert.equal(reset.ok, true)
  assert.equal((await voiceTool.execute({ action: 'show' }, exec)).habits.length, 0)
})

await record('apply tool plans and edits a LaTeX file without touching commands', async () => {
  const tool = tools.find(tool => tool.name === 'polish_apply')
  const exec = { agent: {} }
  const plan = await tool.execute({ action: 'plan', file: 'draft.tex' }, exec)
  assert.equal(plan.format, 'tex')
  assert.ok(plan.units.some(unit => unit.kind === 'heading'))
  const prose = plan.units.filter(unit => unit.kind === 'prose')
  assert.equal(prose.length, 2, JSON.stringify(plan.units))
  const good = await tool.execute({
    action: 'edit',
    file: 'draft.tex',
    write: true,
    units: [
      { index: prose[0].index, text: 'We use $x^2$ to evaluate the framework.' },
      { index: prose[1].index, text: 'Accuracy reaches 91.4% [3].' },
    ],
  }, exec)
  assert.equal(good.applied, 2, JSON.stringify(good.rejected))
  const polished = await readFile(join(workspace, 'draft.polished.tex'), 'utf8')
  assert.ok(polished.includes('$x^2$'), polished)
  assert.ok(polished.includes('[3]'), polished)
  const broken = await tool.execute({
    action: 'edit',
    file: 'draft.tex',
    units: [{ index: prose[0].index, text: 'We use x squared to evaluate the framework.' }],
  }, exec)
  assert.equal(broken.applied, 0)
  assert.match(broken.rejected[0].reason, /守恒/)
  const lost = await tool.execute({ action: 'edit', file: 'draft.tex', units: [{ index: prose[1].index, text: 'Accuracy rises a lot.' }] }, exec)
  assert.match(lost.rejected[0].reason, /事实守卫/, JSON.stringify(lost.rejected))

  // Structured-patch lane: a drifted offset is relocated when the span matches in
  // exactly one place, an ambiguous or absent span is skipped, and the result keeps
  // the declared output contract (`rejected` is an array in the edit lane, absent here).
  const patched = await tool.execute({
    action: 'patch',
    file: 'draft.tex',
    patches: [
      { id: 'p1', offset: 20, original: 'We leverage', replacement: 'We use' },
      { id: 'p2', offset: 40, original: 'no such span', replacement: 'zzz' },
      { id: 'p3', offset: 0, original: 'e', replacement: 'x' },
    ],
    reject: ['p9'],
  }, exec)
  assert.equal(patched.applied, 1, JSON.stringify(patched))
  assert.equal(patched.format, 'tex')
  assert.ok(!('rejected' in patched), 'patch lane must not reuse the edit-lane array field as a number')
  assert.equal(patched.patchApplied[0].offset, 17, JSON.stringify(patched.patchApplied))
  assert.equal(patched.patchApplied[0].relocated, true, 'a few characters of drift are relocated')
  assert.equal(patched.patchSkipped.length, 2, JSON.stringify(patched.patchSkipped))
  assert.deepEqual(patched.patchSkipped.map(row => row.reason).sort(), ['original-ambiguous', 'original-mismatch'])
  assert.ok(patched.value.includes('We use'), patched.value)
  assert.equal(patched.error, '', 'a conservative patch passes the guard')
  assert.match(tool.output.render({}, patched)[0].text, /patch\(tex\): 采纳 1/)
  assert.match(tool.output.render({}, patched)[0].text, /重定位/)


  // Rollback runs against the already-rewritten text, so it is fed inline.
  const rolled = await tool.execute({
    action: 'patch',
    format: 'tex',
    rollback: true,
    text: '\\section{Method}\nWe use $x^2$ to evaluate.\n',
    patches: [{ id: 'p1', offset: 17, original: 'We leverage', replacement: 'We use' }],
  }, exec)
  assert.equal(rolled.applied, 1, JSON.stringify(rolled))
  assert.ok(rolled.value.includes('We leverage'), rolled.value)

  // Batch lane: group, select by rule, preview, and never let a fact through.
  const batch = await tool.execute({
    action: 'batch',
    format: 'tex',
    text: 'We leverage the module. It is worth noting that the gain is 91.4% [3]. We leverage it again.',
    patches: [
      { id: 'b1', kind: 'diction', offset: 3, original: 'We leverage the module', replacement: 'We use the module' },
      { id: 'b2', kind: 'diction', offset: 74, original: 'We leverage it again', replacement: 'We use it again' },
      { id: 'b3', kind: 'throat', offset: 26, original: 'It is worth noting that ', replacement: '' },
      { id: 'b4', kind: 'number', offset: 58, original: '91.4%', replacement: '92.0%' },
    ],
    groupBy: ['kind'],
    excludeKinds: ['number'],
  }, exec)
  assert.equal(batch.adoptCount, 3, JSON.stringify(batch.patchSkipped))
  assert.equal(batch.groups.totals.patches, 4)
  assert.ok(batch.groups.groups.some(row => row.key === 'diction' && row.count === 2), JSON.stringify(batch.groups.groups))
  assert.ok(!batch.value.includes('92.0%'), 'a number edit never lands')
  assert.ok(batch.value.includes('We use the module') && !batch.value.includes('It is worth noting'))
  assert.equal(batch.dryRun, true, 'batch defaults to a preview')
  assert.ok(batch.decision.includes('采纳'), batch.decision)
  assert.equal(batch.conservation.ok, true, JSON.stringify(batch.conservation))
  assert.equal(batch.polishedPath, '(未写入)')
  assert.match(tool.output.render({}, batch)[0].text, /batch\(tex\): 采纳 3/)

  const conservativeBatch = await tool.execute({
    action: 'batch',
    format: 'tex',
    text: 'Accuracy reaches 91.4% on the split.',
    patches: [{ id: 'c1', kind: 'diction', offset: 0, original: 'Accuracy reaches 91.4%', replacement: 'Accuracy of 91.4%' }],
    prefer: 'conservative',
  }, exec)
  assert.equal(conservativeBatch.adoptCount, 0, 'a row next to a number is refused in conservative mode')
  assert.ok(conservativeBatch.patchSkipped.some(row => row.id === 'c1'))
  const emptyBatch = await tool.execute({ action: 'batch', text: 'nothing to do' }, exec)
  assert.equal(emptyBatch.adoptCount, 0)
  assert.match(emptyBatch.error, /需要 patches/, emptyBatch.error)
})

await record('math and diff tools execute and render', async () => {
  const mathTool = tools.find(tool => tool.name === 'polish_math')
  const diffTool = tools.find(tool => tool.name === 'polish_diff')
  const m = await mathTool.execute({ file: 'draft.tex' }, { agent: {} })
  assert.ok(['clean', 'warn', 'risk'].includes(m.verdict), JSON.stringify(m).slice(0, 200))
  assert.ok(Array.isArray(m.findings) && Array.isArray(m.symbols) && Array.isArray(m.kinds), JSON.stringify(Object.keys(m)))
  assert.equal(m.format, 'tex')
  assert.ok(mathTool.output.render({}, m)[0].text.length > 20)
  const inlineErr = await mathTool.execute({ text: '   ' }, {})
  assert.ok(inlineErr.error !== undefined || inlineErr.verdict === 'clean', JSON.stringify(inlineErr).slice(0, 160))
  const d = await diffTool.execute({ before: 'We leverage $x^2$ to evaluate.', after: 'We use $x^2$ to evaluate the framework.' }, {})
  assert.ok(d.stats.formulaUnchanged >= 1, JSON.stringify(d.stats))
  assert.ok(d.ops.every(op => ['formula', 'formula_del', 'formula_ins'].includes(op.type) || !op.text.includes('x^2')), 'formula leaked into words')
  assert.match(diffTool.output.render({}, d)[0].text, /公式/, diffTool.output.render({}, d)[0].text)
  const pair = await diffTool.execute({ file: 'draft.tex', view: 'summary' }, { agent: {} })
  assert.ok(['ok', 'error'].includes(pair.status), JSON.stringify(pair).slice(0, 160))
  if (pair.status === 'ok') assert.equal(typeof pair.changed, 'boolean')
})

await record('strict check enforces the paragraph guard', async () => {
  const tampered = await checkTool.execute({
    before: '设 $x_i$ 为输入，得 $$y=x_i^2$$ 成立。',
    after: '设 $x_i$ 为输入，于是有 $$y=x_i^3$$ 成立。',
    strict: true,
    format: 'tex',
  }, {})
  assert.equal(tampered.verdict, 'fail', JSON.stringify(tampered.reasons))
  assert.ok(tampered.reasons.some(row => row.kind === 'formula_drift'), JSON.stringify(tampered.reasons))
  const assumption = await checkTool.execute({
    before: '模型假设：数据独立同分布。',
    after: '模型假设：数据大致独立。',
    strict: true,
    format: 'txt',
  }, {})
  assert.ok(assumption.reasons.some(row => row.kind === 'assumption_touched'), JSON.stringify(assumption.reasons))
  const lossy = await checkTool.execute({ before: 'Accuracy is 91.4% [3].', after: 'Accuracy rises a lot.', minRetention: 0.9 }, {})
  assert.equal(lossy.verdict, 'fail')
  const filler = await checkTool.execute({
    before: '随着深度学习的不断发展，通过实验使准确率有了显著的提升（达到 91.4%）。',
    after: '通过实验使准确率提升（达到 91.4%）。',
    strict: true,
    format: 'md',
    minRetention: 0.9,
  }, {})
  assert.equal(filler.flagged, false, JSON.stringify(filler.reasons))
  assert.ok(filler.reasons.some(row => row.kind === 'cliche_deletion'), 'filler-only cut should be exempted')
})

await record('guard and routing config round-trip', () => {
  const cfg = resolveConfig({
    guard: { minRetention: 0.4, formulaIsolation: false, protectedPhrases: ['Transformer'] },
    routing: { derivation: ['p/m'], bogus: ['x/y'] },
    cloud: { variants: 3 },
  })
  assert.equal(cfg.guard.minRetention, 0.4)
  assert.equal(cfg.guard.formulaIsolation, false)
  assert.deepEqual(cfg.guard.protectedPhrases, ['Transformer'])
  assert.deepEqual(cfg.routing.derivation, ['p/m'])
  assert.equal(cfg.routing.bogus, undefined, 'unknown classes are dropped')
  assert.equal(cfg.cloud.variants, 3)
  assert.equal(Object.keys(cfg.routing).sort().join(','), 'abstract_conclusion,derivation,description,error_analysis')
  const bad = resolveConfig({ guard: { minRetention: 7, retry: 'yes' } })
  assert.equal(bad.guard.minRetention, 0.55, 'out-of-range thresholds fall back')
  assert.equal(bad.guard.retry, true)
})

await record('versions snapshot, board, and restore round-trip', async () => {
  const tool = tools.find(tool => tool.name === 'polish_versions')
  const exec = { agent: {} }
  const saved = await tool.execute({ action: 'save', file: 'draft.tex' }, exec)
  assert.ok(saved.snapshot?.id, JSON.stringify(saved).slice(0, 200))
  const listed = await tool.execute({ action: 'list' }, exec)
  assert.ok(listed.snapshots.some(row => row.id === saved.snapshot.id), JSON.stringify(listed.snapshots).slice(0, 220))
  const set = await tool.execute({
    action: 'set',
    file: 'draft.tex',
    units: [{ index: 2, status: 'adopted' }, { index: 4, status: 'rewrite', note: '改动过大' }, { index: 9, status: 'nope' }],
  }, exec)
  assert.equal(set.applied.length, 2, JSON.stringify(set))
  assert.equal(set.invalid.length, 1, JSON.stringify(set.invalid))
  const board = await tool.execute({ action: 'states', file: 'draft.tex' }, exec)
  assert.equal(board.counts.adopted, 1, JSON.stringify(board.counts))
  assert.equal(board.counts.rewrite, 1)
  const filtered = await tool.execute({ action: 'states', file: 'draft.tex', status: 'rewrite' }, exec)
  assert.equal(filtered.rows.length, 1, JSON.stringify(filtered.rows))
  const restored = await tool.execute({ action: 'restore', file: 'draft.tex', snapshotId: saved.snapshot.id }, exec)
  assert.ok(String(restored.restoredPath).includes('restored'), JSON.stringify(restored).slice(0, 200))
  const text = await readFile(join(workspace, restored.restoredPath), 'utf8')
  assert.ok(text.includes('Accuracy is 91.4%'), text.slice(0, 80))
  const overwritten = await tool.execute({ action: 'restore', file: 'draft.tex', snapshotId: saved.snapshot.id, overwrite: true }, exec)
  assert.equal(overwritten.restoredPath, 'draft.tex', JSON.stringify(overwritten))
  const guardShot = await tool.execute({ action: 'list', file: 'draft.tex' }, exec)
  assert.ok(guardShot.snapshots.some(row => row.source.startsWith('pre-restore')), JSON.stringify(guardShot.snapshots.map(row => row.source)))
  const bad = await tool.execute({ action: 'restore', file: 'draft.tex', snapshotId: 'nope' }, exec)
  assert.ok(bad.error, JSON.stringify(bad))
})

await record('p2 tools execute and render', async () => {
  const exec = { agent: {} }
  const rubric = tools.find(tool => tool.name === 'polish_rubric')
  const r = await rubric.execute({ file: 'draft.tex', template: 'cumcm' }, exec)
  assert.ok(Number.isInteger(r.score) && r.blocks.length >= 10 && Array.isArray(r.todos), JSON.stringify(r).slice(0, 200))
  assert.ok(r.todos.length >= 3, 'a two-paragraph draft must list gaps')
  assert.ok(rubric.output.render({}, r)[0].text.length > 20)

  const refsTool = tools.find(tool => tool.name === 'polish_refs')
  const rf = await refsTool.execute({ file: 'draft.tex' }, exec)
  assert.ok(['clean', 'warn', 'risk'].includes(rf.verdict) && Array.isArray(rf.kinds), JSON.stringify(rf).slice(0, 200))
  assert.match(refsTool.output.render({}, rf)[0].text, /标签/)

  const traceTool = tools.find(tool => tool.name === 'polish_trace')
  const tr = await traceTool.execute({ text: '随着深度学习的不断发展，该方法具有重要意义。综上所述，效果显著。' }, {})
  assert.ok(tr.score > 0 && tr.hotspots.length >= 1 && tr.sentences.length >= 1, JSON.stringify(tr.stats))
  assert.match(traceTool.output.render({}, tr)[0].text, /AI 痕迹/)

  const cacheTool = tools.find(tool => tool.name === 'polish_cache')
  const cs = await cacheTool.execute({ action: 'stats' }, {})
  assert.ok(Number.isInteger(cs.stats.lookups))
  const cl = await cacheTool.execute({ action: 'clear' }, {})
  assert.ok(Number.isInteger(cl.cleared))
  const cf = await cacheTool.execute({ action: 'configure', maxEntries: 50 }, {})
  assert.equal(cf.limits.maxEntries, 50)
  const pr = await cacheTool.execute({ action: 'prune' }, {})
  assert.ok(Number.isInteger(pr.cleared))

  const auditTool = tools.find(tool => tool.name === 'polish_audit')
  const au = await auditTool.execute({ file: 'draft.tex' }, exec)
  assert.equal(au.ok, true, JSON.stringify(au).slice(0, 220))
  const titles = au.sections.map(row => row.title)
  assert.ok(['Token 消耗', '缓存命中率', '路由分发', '术语变更', '数学风险', '交叉引用', 'AI 痕迹', '评分点自查'].every(name => titles.includes(name)), titles.join(','))
  assert.ok(au.markdown.includes('# 润色审计报告'))
  assert.equal(typeof au.stats.calls, 'number')
  assert.ok(auditTool.output.render({}, au)[0].text.length > 20)

  const translate = tools.find(tool => tool.name === 'polish_translate')
  const tt = await translate.execute({ file: 'draft.tex', target: 'en' }, exec)
  assert.ok(['noop', 'error', 'partial', 'ok'].includes(tt.status), JSON.stringify(tt).slice(0, 200))
  assert.equal(tt.target, 'en')
  assert.ok(Array.isArray(tt.records))
  assert.ok(translate.output.render({}, tt)[0].text.length > 10)
})

await record('scan reads a file and reduces markup before counting', async () => {
  const tool = tools.find(tool => tool.name === 'polish_scan')
  const viaFile = await tool.execute({ file: 'draft.tex' }, { agent: {} })
  assert.ok(viaFile.stats.sentences >= 1, JSON.stringify(viaFile.stats))
  assert.equal(viaFile.format, 'tex')
  assert.equal(viaFile.stripped, true)
  assert.ok(viaFile.source === 'draft.tex')
  assert.ok(!viaFile.issues.some(row => String(row.excerpt ?? '').includes('\\begin'), 'markup should not forge sentences'))
  const raw = await tool.execute({ file: 'draft.tex', stripLatex: false }, { agent: {} })
  assert.equal(raw.stripped, false)
  const broken = await tool.execute({ file: 'nope.tex' }, { agent: {} })
  assert.match(broken.note, /读取|失败|工作区/, JSON.stringify(broken).slice(0, 160))
})

await record('p3 tools execute and render', async () => {
  const exec = { agent: {} }
  const guard = tools.find(tool => tool.name === 'polish_guard')
  const shown = await guard.execute({ action: 'show' }, exec)
  assert.ok(Array.isArray(shown.rules.protectedPhrases) && shown.effective.minRetention > 0, JSON.stringify(shown).slice(0, 200))
  const added = await guard.execute({ action: 'add', phrases: ['YOLOv8'], forbidden: ['赋能'] }, exec)
  assert.ok(added.saved === true && added.rules.protectedPhrases.includes('YOLOv8'), JSON.stringify(added).slice(0, 200))
  assert.ok(guard.output.render({}, added)[0].text.includes('锁定短语'))
  const banned = await guard.execute({ action: 'show' }, exec)
  assert.ok(banned.effective.forbiddenKeywords.includes('赋能'), JSON.stringify(banned.effective))
  await guard.execute({ action: 'drop', phrases: ['YOLOv8'], forbidden: ['赋能'] }, exec)
  const dropped = await guard.execute({ action: 'show' }, exec)
  assert.equal(dropped.rules.protectedPhrases.length, 0, JSON.stringify(dropped.rules))
  await guard.execute({ action: 'reset' }, exec)

  const tpl = tools.find(tool => tool.name === 'polish_template')
  const t1 = await tpl.execute({ file: 'draft.tex' }, exec)
  assert.ok(['pass', 'warn', 'risk', 'empty'].includes(t1.verdict) && t1.stats.expected >= 10, JSON.stringify(t1.stats))
  assert.ok(Array.isArray(t1.issues) && Array.isArray(t1.outline) && Array.isArray(t1.missing))
  assert.ok(tpl.output.render({}, t1)[0].text.includes('标题'))
  const custom = await tpl.execute({ text: '# 摘要\n\n一段话。\n# 方法\n\n另一段。', template: 'journal', sections: [{ key: 'a', title: '摘要', patterns: ['摘要'] }, { key: 'b', title: '方法', patterns: ['方法'] }] }, {})
  assert.equal(custom.stats.expected, 2, JSON.stringify(custom.stats))

  const queue = tools.find(tool => tool.name === 'polish_queue')
  const list = await queue.execute({ action: 'list' }, exec)
  assert.ok(Number.isInteger(list.progress.total) && Array.isArray(list.tasks))
  assert.match(queue.output.render({}, list)[0].text, /QUEUE/)
  const badEnqueue = await queue.execute({ action: 'enqueue' }, exec)
  assert.equal(badEnqueue.status, 'error')
  const badCancel = await queue.execute({ action: 'cancel', id: 'nope' }, exec)
  assert.equal(badCancel.status, 'error')
  // A retry whose underlying enqueue fails without a hint still has to satisfy
  // the output schema (no `hint: undefined`, no undeclared fields).
  await writeFile(join(workspace, '.dsh-paper-polish', 'queue.json'), JSON.stringify({
    version: 1, tasks: [{ id: 'tempty', file: '', status: 'failed', at: 1 }],
  }), 'utf8')
  const retryNoHint = await queue.execute({ action: 'retry', id: 'tempty' }, exec)
  assert.equal(retryNoHint.status, 'error')
  assert.ok(!('hint' in retryNoHint) || typeof retryNoHint.hint === 'string', JSON.stringify(retryNoHint))

  const glossary = tools.find(tool => tool.name === 'polish_glossary')
  const created = await glossary.execute({ action: 'branch-create', name: 'EN' }, exec)
  assert.equal(created.branch, 'en', JSON.stringify(created).slice(0, 200))
  await glossary.execute({ action: 'add', branch: 'en', entries: [{ zh: '精确率', en: 'precision', form: 'precision' }] }, exec)
  const branchView = await glossary.execute({ action: 'show', branch: 'en' }, exec)
  assert.ok(branchView.entries.some(entry => entry.en === 'precision') && branchView.branch === 'en', JSON.stringify(branchView.entries.map(row => row.en)))
  const baseView = await glossary.execute({ action: 'show' }, exec)
  assert.ok(!baseView.entries.some(entry => entry.en === 'precision'), 'a branch addition must not pollute the base table')
  const synced = await glossary.execute({ action: 'branch-sync', branch: 'en' }, exec)
  assert.ok(Array.isArray(synced.added) && Array.isArray(synced.kept))
  const pushed = await glossary.execute({ action: 'branch-push', branch: 'en', keys: ['precision'] }, exec)
  assert.ok(pushed.pushed.includes('precision'), JSON.stringify(pushed).slice(0, 220))
  const census = await glossary.execute({ action: 'branch-list' }, exec)
  assert.equal(census.branches.length, 1, JSON.stringify(census.branches))
  assert.ok(glossary.output.render({}, census)[0].text.includes('分支'))
  await glossary.execute({ action: 'branch-delete', name: 'en' }, exec)
  await glossary.execute({ action: 'remove', targets: ['precision'] }, exec)
})

await record('dashboard api answers the plugin panel', async () => {
  assert.equal(routes.length, 1, 'webServer route registered once')
  assert.deepEqual({ kind: routes[0].kind, path: routes[0].path }, { kind: 'prefix', path: '/paper-polish/api' })
  const call = async (method, url) => {
    const res = {
      statusCode: 0,
      headers: {},
      body: '',
      setHeader(key, value) { this.headers[key] = value },
      end(payload) { this.body = payload },
    }
    await routes[0].handler({ method, url }, res)
    return res
  }
  const dash = await call('GET', '/paper-polish/api/dashboard')
  assert.equal(dash.statusCode, 200)
  assert.match(dash.headers['content-type'], /application\/json/)
  const payload = JSON.parse(dash.body)
  assert.equal(payload.ok, true)
  assert.ok(payload.cloud.providers.includes('stub'), dash.body.slice(0, 200))
  assert.ok(Array.isArray(payload.jobs) && payload.jobs.length >= 1)
  assert.ok(payload.totals.rewrite >= 1, JSON.stringify(payload.totals))
  assert.equal(payload.thresholds.maxSentenceWords, 30)
  assert.ok(payload.thresholds.minRetention > 0 && payload.thresholds.minRetention <= 1, JSON.stringify(payload.thresholds))
  assert.equal(typeof payload.guard.formulaIsolation, 'boolean')
  assert.equal(typeof payload.guard.retry, 'boolean')
  assert.ok(Array.isArray(payload.guard.protectedPhrases))
  assert.equal(payload.routing.table.length, 4, JSON.stringify(payload.routing.table))
  assert.ok(payload.routing.table.every(row => typeof row.label === 'string' && Array.isArray(row.routes)))
  assert.ok(Array.isArray(payload.routing.log.recent) && Array.isArray(payload.routing.log.table))
  assert.ok(Array.isArray(payload.fallbacks))
  assert.ok(Number.isInteger(payload.cache.lookups) && payload.cache.limits.maxEntries >= 1, dash.body.slice(0, 200))
  assert.ok(Array.isArray(payload.cacheTop) && Array.isArray(payload.terms))
  assert.equal(typeof payload.guards.pass, 'number')
  const cleared = await call('POST', '/paper-polish/api/cache-clear')
  assert.equal(JSON.parse(cleared.body).ok, true)
  const refreshed = await call('POST', '/paper-polish/api/refresh')
  assert.equal(JSON.parse(refreshed.body).ok, true)
  const { Readable } = await import('node:stream')
  const post = async (url, payload) => {
    const req = Readable.from([payload])
    req.method = 'POST'
    req.url = url
    const res = { statusCode: 0, headers: {}, body: '', setHeader(key, value) { this.headers[key] = value }, end(body) { this.body = body } }
    await routes[0].handler(req, res)
    return res
  }
  const response = payload => post('/paper-polish/api/rules', payload)
  const ruleWrite = await response(JSON.stringify({ add: { phrases: ['ResNet-50'] }, set: { minRetention: 0.7 } }))
  assert.equal(ruleWrite.statusCode, 200, ruleWrite.body)
  assert.ok(JSON.parse(ruleWrite.body).rules.protectedPhrases.includes('ResNet-50'), ruleWrite.body)
  assert.equal(JSON.parse(ruleWrite.body).effective.minRetention, 0.7)
  const badWrite = await response('not json')
  assert.equal(badWrite.statusCode, 400, badWrite.body)
  const withRules = await call('GET', '/paper-polish/api/dashboard')
  const rulesPayload = JSON.parse(withRules.body)
  assert.ok(rulesPayload.rules.protectedPhrases.includes('ResNet-50'), withRules.body.slice(0, 200))
  assert.ok(typeof rulesPayload.workspace === 'string' && rulesPayload.workspace.length > 0)
  assert.ok(rulesPayload.queue && Array.isArray(rulesPayload.queue.tasks))
  const board = await post('/paper-polish/api/report', JSON.stringify({ force: true }))
  assert.equal(board.statusCode, 200, board.body.slice(0, 200))
  const measured = JSON.parse(board.body)
  assert.equal(measured.ok, true, board.body.slice(0, 200))
  assert.ok(Array.isArray(measured.data.todos) && Number.isInteger(measured.data.tokens.calls), board.body.slice(0, 220))
  assert.ok(Array.isArray(measured.data.guards.reasons) && Array.isArray(measured.data.rules.protectedPhrases))
  assert.ok(measured.data.scanners.math.formulas >= 0 && Number.isFinite(Date.parse(measured.data.generatedAt)))
  assert.ok(['未检查', 'pass', 'warn', 'fail'].includes(measured.data.scanners.preflight.verdict), JSON.stringify(measured.data.scanners.preflight))
  assert.ok(Number.isFinite(measured.data.stats.preflightScore) && Array.isArray(measured.data.scanners.preflight.blocking), JSON.stringify(measured.data.stats))
  assert.ok(measured.data.stats.preflightReused >= 5, `panel must reuse already-measured gates: ${JSON.stringify(measured.data.stats)}`)
  const withBoard = JSON.parse((await call('GET', '/paper-polish/api/dashboard')).body)
  assert.ok(withBoard.report && Number.isInteger(withBoard.report.data.tokens.calls), JSON.stringify(withBoard.report).slice(0, 160))
  assert.ok(withBoard.report.data.scanners.preflight !== undefined, JSON.stringify(withBoard.report.data.scanners).slice(0, 160))
  assert.ok(Number.isFinite(withBoard.report.ageMs) && typeof withBoard.report.generatedAt === 'string')
  assert.equal(typeof withBoard.report.live, 'boolean')
  assert.ok(Number.isFinite(withBoard.report.nextRefreshMs))
  assert.ok(Array.isArray(withBoard.queue.running))
  const replayed = JSON.parse((await call('GET', '/paper-polish/api/dashboard')).body)
  assert.equal(replayed.report.fromCache, true, JSON.stringify(replayed.report).slice(0, 120))
  assert.equal(replayed.report.generatedAt, withBoard.report.generatedAt, 'an idle poll must replay the same measurement')
  const badBoard = await post('/paper-polish/api/report', 'not json')
  assert.equal(badBoard.statusCode, 400, badBoard.body)
  await response(JSON.stringify({ reset: true }))
  const missing = await call('GET', '/paper-polish/api/nope')
  assert.equal(missing.statusCode, 404)
})

await record('fractional thresholds survive config resolution', () => {
  assert.equal(resolveConfig({ maxChangeRatio: 0.4 }).maxChangeRatio, 0.4)
  assert.equal(resolveConfig({ issueLimit: 12.7 }).issueLimit, 12)
  assert.equal(resolveConfig({}).maxChangeRatio, 0.65)
})

let failures = 0
for (const line of results) {
  console.log(line)
  if (line.startsWith('FAIL')) failures += 1
}
console.log(failures === 0 ? `\n${results.length} passed` : `\n${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
