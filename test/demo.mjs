/** Prints what each tool actually renders. Run: node test/demo.mjs */
import { apply } from '../index.js'

const tools = new Map()
const GOOD = '深度学习已广泛用于医学影像分析。为提高诊断准确性，本文提出一种基于注意力机制的多尺度特征融合方法 YOLOv8-MS；实验显示模型 mAP 为 91.4%，较 Faster R-CNN 提高 5.6 个百分点 [12]。'
const LOSSY = '深度学习让缺陷检测更方便，我们提出的方法效果显著优于现有方法。'

// Scripted stand-in for the Host `llm` service: same call shape, no network.
const stubLlm = {
  listProviders: () => [{ id: 'demo', name: 'Demo provider' }],
  listModels: async () => [
    { provider: 'demo', id: 'strong-1', name: 'Strong 1' },
    { provider: 'demo', id: 'lazy-1', name: 'Lazy 1' },
  ],
  prepareCall: async (config) => ({
    config: { ...config },
    stream: async function * (options) {
      const source = options.messages[0].content[0].text
      const refine = /YOUR REJECTED ATTEMPT/.test(source)
      const reviewing = /^EXCERPT:|Review focus/.test(source)
      const reply = reviewing
        ? JSON.stringify({
            scores: { clarity: 3, logic: 2, evidence: 1, terminology: 4, quantification: 2, register: 2, reproducibility: 3, figures: 4 },
            findings: [
              { dimension: 'evidence', severity: 'high', where: '显著的提升', problem: '强度词无统计支撑', fix: '给出数值与检验，或改“提高”' },
              { dimension: 'register', severity: 'medium', where: '随着深度学习技术的不断发展', problem: '中式开场套话', fix: '删除或改为具体时间' },
            ],
            verdict: '语言可读，但结论强度超出所给证据。',
          })
        : options.model === 'lazy-1' && !refine
          ? JSON.stringify({ revised: LOSSY, changes: [], preserved: [], unresolved: [] })
          : JSON.stringify({
              revised: GOOD,
              changes: [{ where: '第1句', from: '得到广泛应用', to: '已广泛用于', why: '去套话' }],
              preserved: ['91.4%', '5.6', '[12]', 'YOLOv8-MS'],
              unresolved: [],
            })
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: reply }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: reply } }
      yield { type: 'usage', usage: { inputTokens: 420, outputTokens: 180 } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }),
}

apply({
  effect: fn => fn(),
  tools: { register: tool => { tools.set(tool.name, tool); return () => {} } },
  systemPrompt: { section: () => () => {} },
  skills: { register: () => () => {} },
  llm: stubLlm,
}, {})

const draft = '随着深度学习技术的不断发展，卷积神经网络在工业缺陷检测领域得到了广泛应用。'
  + '为了提高检测的准确性，提出了一种基于注意力机制的多尺度特征融合方法 YOLOv8-MS。'
  + '通过大量实验使模型的检测精度有了显著的提升，mAP 达到 91.4%，比 Faster R-CNN 高 5.6 个百分点 [12]。'
  + '该方法为后续研究奠定了坚实的基础。'

const bad = '深度学习让缺陷检测变得更好用。我们提出 YOLOV8-MS 融合方法，实验表明精度大幅提升，'
  + 'mAP 达到 91% 以上，比 Faster R-CNN 快很多 [13]。'

const good = '卷积神经网络已广泛用于工业缺陷检测。为提高检测准确性，本文提出基于注意力机制的'
  + '多尺度特征融合方法 YOLOv8-MS。实验显示模型 mAP 为 91.4%，较 Faster R-CNN 提高 5.6 个百分点 [12]。'

const show = async (title, tool, args) => {
  const value = await tool.execute(args, {})
  console.log(`\n===== ${title} =====`)
  console.log(tool.output.render(args, value)[0].text)
}

await show('polish_scan(原稿)', tools.get('polish_scan'), { text: draft, issueLimit: 8 })
await show('polish_check(原稿 → 坏润色)', tools.get('polish_check'), { before: draft, after: bad })
await show('polish_check(原稿 → 合规润色)', tools.get('polish_check'), { before: draft, after: good })
await show('polish_scan(合规润色后)', tools.get('polish_scan'), { text: good, issueLimit: 5 })
await show('polish_vocab(原稿命中)', tools.get('polish_vocab'), { text: draft, lang: 'zh', limit: 6 })
await show('polish_vocab(domain=rebuttal)', tools.get('polish_vocab'), { domain: 'rebuttal', lang: 'zh' })
await show('polish_models（云端能力自检）', tools.get('polish_models'), {})
await show('polish_rewrite（多路由并行 + 守卫选优，preset=nature）', tools.get('polish_rewrite'), { text: draft, mode: 'academic', preset: 'nature' })
await show('polish_review（交叉评审）', tools.get('polish_review'), { text: draft, focus: 'reviewer 2 objections' })
