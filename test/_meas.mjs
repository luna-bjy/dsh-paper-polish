import { gptSignature, gptPrescribe, deGpt } from '../lib/gpt.js'
import { assess, deai } from '../lib/humanize.js'
const en = [
  "In today's fast-paced world, it is important to note that artificial intelligence — a cutting-edge, robust, and scalable technology — has become a cornerstone of modern research.",
  'Moreover, by leveraging deep neural networks, researchers unlock the potential of personalised tutoring, thereby enhancing outcomes and fostering engagement.',
  'This is not just a tool, but a revolution in pedagogy. Not only does it improve efficiency, but it also empowers each and every learner to succeed.',
  'A comprehensive review of the literature reveals that the proposed framework plays a pivotal role in shaping the future of education. In the realm of intelligent systems, this is a testament to careful engineering.',
].join(' ')
const s = gptSignature(en)
console.log('gptScore', s.score, s.verdict, 'density', s.density, 'em', s.stats.emDashes, 'cv', s.stats.lengthCV, 'heavy', s.stats.heavy)
console.log('top', s.signals.slice(0, 8).map(x => x.id + ':' + x.count).join(', '))
const p = gptPrescribe(en)
console.log('prescribe classes', p.items.length, 'safeAuto', p.safeAutoCount)
const r = deGpt(en, { format: 'txt' })
console.log('deGpt', r.scoreBefore, '->', r.scoreAfter, 'edits', r.edits.length, 'skipped', r.skipped.length)
const a = assess(en, {})
console.log('humanize assess', a.score, a.verdict, 'structural', a.structural, 'gptField', a.gpt.score)
const d = deai(en, { format: 'txt', strength: 'standard' })
console.log('humanize deai', d.scoreBefore, '->', d.scoreAfter, 'edits', d.edits.length, 'gptKind', d.edits.filter(e => e.kind === 'gpt').length, 'verdict', d.verdictBefore, '->', d.verdictAfter)
console.log('NUMFACTS', /[\d.]+%|p<[0-9.]+/.test(en), 'has-num:', /\d/.test(en))
