/**
 * Bibliography-context battery: cite-context match, density, freshness,
 * claim coverage, identifier cross-check, online verification (with an
 * injected fetch so the suite never touches the network).
 */
import { matchCiteContext, citeDensity, bibFreshness, claimCoverage, crossCheckIds, verifyMetadata } from '../lib/bibcontext.js'

let passed = 0
let failed = 0
function ok(cond, label, extra = '') {
  if (cond) passed += 1
  else { failed += 1; console.log(`FAIL: ${label}${extra ? ` | ${extra}` : ''}`) }
}
const ids = out => out.findings.map(f => f.id)

const BIB = String.raw`
@article{yolo24, title={YOLOv8-based real-time object detection for autonomous driving}, author={Li, W. and Zhao, Q.}, journal={IEEE Transactions on Intelligent Transportation Systems}, year={2024}, volume={25}, number={3}, pages={101--115}, doi={10.1109/TITS.2024.1234567}}
@article{survey20, title={A survey of deep learning for object detection}, author={Wang, H.}, journal={IEEE TPAMI}, year={2020}, volume={42}, number={6}, pages={1355--1372}, doi={10.1109/TPAMI.2020.9876543}}
@article{rain87, title={Precipitation trends in mountain watersheds}, author={Kim, S.}, journal={Water Resources Research}, year={1987}, volume={23}, pages={45--52}}
@article{arx23, title={Scalable vision transformers for segmentation}, journal={arXiv preprint}, year={2023}, eprint={2304.14289}, doi={10.48550/arXiv.2304.14289}}
@article{broken99, title={Placeholder entry for cross-check probes}, journal={Journal of Nowhere}, year={2031}, eprint={2313.00001}, number={2}, pages={L21--L25}, url={https://doi.org/10.9999/wrong.1}, doi={10.1109/TITS.2024.1234567}}
`

/* ---------------------------------------------- 15. cite-context match */

{
  const TEX = [
    'GPU memory limits the training batch size in our deployment \\cite{rain87}.',
    'We leverage YOLOv8-based detection for driving scenes \\cite{yolo24}. Traffic scenes demand speed.',
    'Precipitation in watersheds shapes the rainfall analysis \\cite{rain87}.',
  ].join('\n')
  const out = matchCiteContext(TEX, BIB, { minSentenceTopics: 4 })
  ok(out.ok === true && out.stats.checked === 3, 'context checks every substantive cite sentence', JSON.stringify(out.stats))
  ok(ids(out).includes('cite_context_mismatch'), 'topic-mismatch is flagged', JSON.stringify(out.findings))
  ok(out.findings.every(f => f.key === 'rain87'), 'only the GPU↔rainfall pair is flagged', JSON.stringify(out.findings.map(f => f.key)))
  ok(out.verdict === 'pass', 'mismatch severity stays low (advisory)', out.verdict)
  const short = matchCiteContext('\\cite{rain87} here.', BIB)
  ok(short.stats.checked === 0 && short.note.length > 0, 'short sentences are skipped, not judged')
  const decimal = matchCiteContext('We leverage YOLOv8-based detection for driving scenes at 91.4% mAP \\cite{yolo24}.', BIB, { minSentenceTopics: 4 })
  ok(decimal.stats.checked === 1, 'a decimal number does not cut the cite sentence in half', JSON.stringify(decimal.stats))
}

/* ---------------------------------------------- 16. citation density */

{
  const TEX = [
    '\\section{Introduction}',
    'Object detection improved significantly over the decade \\cite{survey20}. Real-time detectors matter for driving \\cite{yolo24}.',
    '',
    '\\section{Discussion}',
    'Everything was observed to converge nicely in the experiments described before, and the overall behaviour seems consistent across seeds, datasets, and the ablation studies we ran earlier this year.',
    '',
    '\\section{Conclusion}',
    'The results are good.',
  ].join('\n')
  const pile = TEX + '\n\n' + 'A pile paragraph \\cite{yolo24,survey20,rain87,arx23,broken99,yolo24}.'
  const out = citeDensity(pile, { pileUp: 6, minWords: 20 })
  ok(out.ok === true && (out.stats.rows?.length ?? 0) >= 3, 'density reports per-section rows', JSON.stringify(out.stats.rows?.map(r => r.section)))
  ok(ids(out).includes('cite_pileup'), 'paragraph stacking >= 6 keys is flagged', JSON.stringify(ids(out)))
  ok(ids(out).includes('section_no_cite'), 'discussion with zero cites is flagged', JSON.stringify(ids(out)))
  ok(out.stats.per1k > 0, 'overall per-1k density computed', String(out.stats.per1k))
  ok(out.findings.every(f => f.severity === 'medium'), 'density findings stay advisory', JSON.stringify(out.findings.map(f => f.severity)))
  const clean = citeDensity(TEX)
  ok(!ids(clean).includes('section_no_cite'), 'intro with cites is not flagged', JSON.stringify(ids(clean)))
}

/* ---------------------------------------------- 17. freshness */

{
  const out = bibFreshness(BIB, { nowYear: 2026 })
  ok(out.ok === true && out.stats.withYear === 5, 'freshness parses every year field', JSON.stringify(out.stats))
  ok(out.stats.recent5 === 3 && out.stats.recent5Ratio === 0.6, 'last-5-years share counted (2023, 2024, 2031)', `${out.stats.recent5}/${out.stats.recent5Ratio}`)
  ok(out.stats.earliest === 1987 && out.stats.median === 2023, 'earliest and median correct', `${out.stats.earliest}/${out.stats.median}`)
  ok(out.findings.every(f => f.severity === 'info'), 'freshness never judges, only reports', JSON.stringify(out.findings.map(f => f.severity)))
  ok(out.note.includes('不做'), 'note disclaims year-based assertions', out.note)
  const empty = bibFreshness('@misc{x, title={No year here}}')
  ok(empty.stats.withYear === 0 && empty.note.length > 0, 'missing years reported, not guessed', JSON.stringify(empty.stats))
}

/* ---------------------------------------------- 18. claim coverage */

{
  const covered = claimCoverage('Our method significantly outperforms the baseline. \\cite{yolo24}\nThis dramatically improves accuracy on every dataset we tried.')
  ok(covered.stats.covered === 1 && covered.stats.uncovered === 1, 'default window covers a cite on the next line', JSON.stringify(covered.stats))
  ok(covered.matrix.length === 2 && covered.matrix.every(r => Array.isArray(r.claims) && Array.isArray(r.cites)), 'matrix rows carry claims+cites', JSON.stringify(covered.matrix.map(r => [r.claims, r.cites])))
  ok(covered.gaps.length === 1 && covered.gaps[0].claims.includes('dramatically'), 'gap list names the uncovered claim', JSON.stringify(covered.gaps.map(g => g.claims)))
  const same = claimCoverage('It significantly outperforms prior work \\cite{yolo24} by a wide margin here.')
  ok(same.stats.covered === 1, 'same-sentence cite covers the claim')
  const none = claimCoverage('We show accuracy rises.')
  ok(none.stats.claims === 0 && none.matrix.length === 0, 'clean prose yields an empty matrix')
  const decimalCover = claimCoverage('Accuracy improves significantly by 12.5% \\cite{yolo24}.', { window: 0 })
  ok(decimalCover.stats.sentences === 1 && decimalCover.stats.uncovered === 0, 'window=0 keeps a decimal sentence and its cite together', JSON.stringify(decimalCover.stats))
  ok(decimalCover.findings.length === 0, 'window=0 reports no false uncovered claim', JSON.stringify(decimalCover.findings))
  const windowZero = claimCoverage('Accuracy improves significantly by 12% without any reference.', { window: 0 })
  ok(windowZero.findings[0]?.message.includes('所在句内'), 'window=0 message names the current sentence', JSON.stringify(windowZero.findings[0]?.message))
  ok(covered.findings.every(f => f.severity === 'low'), 'uncovered claims stay advisory', JSON.stringify(covered.findings.map(f => f.severity)))
}

/* ---------------------------------------------- 19. cross-check ids */

{
  const out = crossCheckIds(BIB, { nowYear: 2026 })
  ok(out.verdict === 'fail', 'URL/DOI conflict escalates to fail', out.verdict)
  ok(ids(out).includes('url_doi_conflict'), 'conflicting doi.org url vs doi field is caught', JSON.stringify(ids(out)))
  ok(ids(out).includes('arxiv_month'), 'arXiv month segment 13 is caught', JSON.stringify(ids(out)))
  ok(ids(out).includes('arxiv_year_mismatch'), 'arXiv 2313 vs year 2031 mismatch caught', JSON.stringify(ids(out)))
  ok(ids(out).includes('year_future'), 'year 2031 in the future is caught', JSON.stringify(ids(out)))
  ok(ids(out).includes('article_no_volume'), 'article with number but no volume is reported', JSON.stringify(ids(out)))
  ok(!ids(out).includes('pages_format'), 'lettered pages L21--L25 stay legitimate', JSON.stringify(ids(out)))
  const good = crossCheckIds(String.raw`@article{ok, title={Fine}, journal={J}, year={2024}, volume={1}, pages={1--2}, doi={10.1109/TITS.2024.9}, eprint={2401.01234}}`, { nowYear: 2026 })
  ok(good.verdict === 'pass', 'well-formed entry passes', JSON.stringify(good.findings))
}

/* ---------------------------------------------- 20. online verify */

{
  const bib1 = String.raw`@article{a, title={Real-time object detection with deep convolutional neural networks}, author={Smith, J. and Doe, A.}, year={2022}, doi={10.1000/fake.1}}`
  // degrade: no network at all
  const off = await verifyMetadata(bib1, { verify: true, fetchImpl: async () => { throw new Error('network unreachable') } })
  ok(off.online === false && off.degraded === true, 'all-fetch-fail degrades to offline', JSON.stringify({ online: off.online, degraded: off.degraded }))
  ok(off.stats.verified === 0 && Array.isArray(off.findings), 'degraded report carries offline findings', JSON.stringify(off.stats))
  ok(off.verdict !== undefined, 'degraded report carries a verdict', String(off.verdict))
  // degrade: verify not requested
  const off2 = await verifyMetadata(bib1, {})
  ok(off2.degraded === true && off2.reason.includes('离线'), 'verify not requested → offline by default', off2.reason)
  // match: metadata agrees
  const good = await verifyMetadata(bib1, { verify: true, fetchImpl: async () => ({ ok: true, json: async () => ({ message: { title: ['Real-time object detection with deep convolutional neural networks'], issued: { 'date-parts': [[2022]] }, author: [{ family: 'Smith' }, { family: 'Doe' }] } }) }) })
  ok(good.online === true && good.stats.verified === 1 && good.stats.mismatches === 0, 'matching metadata passes', JSON.stringify(good.stats))
  // mismatch: wrong title + wrong year
  const bad = await verifyMetadata(bib1, { verify: true, fetchImpl: async () => ({ ok: true, json: async () => ({ message: { title: ['Totally different paper about protein folding'], issued: { 'date-parts': [[2019]] }, author: [{ family: 'Nguyen' }] } }) }) })
  ok(ids(bad).includes('meta_title_mismatch'), 'title mismatch is caught', JSON.stringify(ids(bad)))
  ok(ids(bad).includes('meta_year_mismatch'), 'year mismatch is caught', JSON.stringify(ids(bad)))
  ok(bad.stats.provider === 'crossref', 'provider recorded in stats', bad.stats.provider)
  // entries without doi are skipped, not guessed
  const noDoi = await verifyMetadata(String.raw`@misc{b, title={No doi at all}}`, { verify: true, fetchImpl: async () => ({ ok: true, json: async () => ({ message: {} }) }) })
  ok(noDoi.stats.candidates === 0 && noDoi.stats.skippedNoDoi === 1, 'entries without DOI are skipped', JSON.stringify(noDoi.stats))
  // cache: repeated verification of the same DOI reuses metadata, no second fetch
  const cache = {}
  let fetches = 0
  const countedFetch = async () => { fetches += 1; return { ok: true, json: async () => ({ message: { title: ['Real-time object detection with deep convolutional neural networks'], issued: { 'date-parts': [[2022]] }, author: [{ family: 'Smith' }, { family: 'Doe' }] } }) } }
  const c1 = await verifyMetadata(bib1, { verify: true, fetchImpl: countedFetch, cache })
  const fetchesAfter1 = fetches
  const c2 = await verifyMetadata(bib1, { verify: true, fetchImpl: countedFetch, cache })
  ok(fetchesAfter1 === 1 && fetches === 1, 'second verify makes no network call', `fetches=${fetches}`)
  ok(c1.stats.cacheHits === 0 && c2.stats.cacheHits === 1, 'cacheHits counted on reuse', JSON.stringify({ a: c1.stats.cacheHits, b: c2.stats.cacheHits }))
  ok(c2.note.includes('缓存命中'), 'note mentions cache reuse', c2.note)
  // a fresh cache object must not reuse entries (isolation)
  const fetches2 = { n: 0 }
  const c3 = await verifyMetadata(bib1, { verify: true, fetchImpl: async () => { fetches2.n += 1; return { ok: true, json: async () => ({ message: {} }) } }, cache: {} })
  ok(fetches2.n === 1 && c3.stats.cacheHits === 0, 'separate cache does not leak', JSON.stringify(fetches2))
}

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)
