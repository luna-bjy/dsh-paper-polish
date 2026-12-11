/**
 * BibTeX hygiene tests. Run with `node test/bib.mjs`.
 *
 * lib/bib.js is a zero-token checker: it must catch the faults that make
 * BibTeX/BibLaTeX misbehave (duplicate keys, missing required fields, duplicate
 * fields, unbalanced entries, bad years, single-hyphen pages, reversed ranges,
 * "et al" in author, odd dollars, duplicate titles/@string) and must stay quiet
 * on a well-formed database — including Chinese titles and braced acronyms.
 */

import { parseBib, checkBib } from '../lib/bib.js'

let passed = 0
let failed = 0
function ok(name, condition, detail) {
  if (condition) { passed += 1; console.log(`ok   ${name}`) }
  else { failed += 1; console.log(`FAIL ${name}${detail === undefined ? '' : ` :: ${detail}`}`) }
}
function lossless(value, name) {
  ok(`${name} round-trips`, JSON.stringify(JSON.parse(JSON.stringify(value))) === JSON.stringify(value))
}
const ids = r => new Set(r.findings.map(f => f.id))
const lineOfId = (r, id) => r.findings.find(f => f.id === id)?.line

const CLEAN = `
@string{ieee = "IEEE Transactions on Pattern Analysis"}
@preamble{"\\newcommand{\\noopsort}[1]{}"}
@article{zhang2024,
  author  = {Zhang, San and Li, Si},
  title   = {A Study of {BERT} for {Chinese} Summarisation},
  journal = ieee,
  year    = {2024},
  volume  = {12},
  pages   = {101--119},
  doi     = {10.1109/TPAMI.2024.0001},
}
@inproceedings{wang2023,
  author    = {Wang, Wu},
  title     = {Efficient Retrieval},
  booktitle = {Proc. {ACL}},
  year      = {2023},
  pages     = {1--9},
}
`

/* ------------------------------------------------------------------ parsing */
const parsed = parseBib(CLEAN)
ok('parses two entries', parsed.entries.length === 2, parsed.entries.length)
ok('keeps entry order', parsed.entries[0].key === 'zhang2024' && parsed.entries[1].key === 'wang2023')
ok('parses @string', parsed.strings.length === 1 && parsed.strings[0].name === 'ieee')
ok('skips @preamble', !parsed.entries.some(e => e.key.includes('noopsort')))
ok('entry line is the @ line', parsed.entries[0].line === 4, parsed.entries[0].line)
ok('nested braces survive', parsed.entries[0].fields.find(f => f.name === 'title').value.includes('{BERT}'))
ok('quoted value unwraps', parsed.entries[0].fields.find(f => f.name === 'journal').value === 'ieee')

/* ------------------------------------------------------------------- clean */
const clean = checkBib(CLEAN)
ok('clean bib passes', clean.verdict === 'pass', clean.verdict)
ok('clean bib has no fails', clean.stats.findings.fail === 0, JSON.stringify(clean.stats.findings))
ok('clean bib counts entries', clean.stats.entries === 2)
ok('clean bib has no todos', clean.todos.length === 0)
lossless(clean, 'clean')

/* --------------------------------------------------------------- hard fails */
const DUP = `
@article{same, author={A, B}, title={One}, journal={J}, year={2020}}
@article{same, author={C, D}, title={Two}, journal={J}, year={2021}}
`
const dup = checkBib(DUP)
ok('duplicate key fails', dup.verdict === 'fail')
ok('duplicate key id', ids(dup).has('duplicate_key'))
ok('duplicate key line points at second entry', lineOfId(dup, 'duplicate_key') === 3, lineOfId(dup, 'duplicate_key'))
ok('duplicate key produces todo', dup.todos.length >= 1)

const UNBALANCED = '@article{broken, title={Never closed}'
const broken = checkBib(UNBALANCED)
ok('unbalanced entry fails', broken.verdict === 'fail')
ok('unbalanced id', ids(broken).has('unbalanced_entry'))

/* ------------------------------------------------------------ field checks */
const MESSY = `
@article{messy,
  author  = {Smith, John and et al},
  title   = {A title that ends with a period.},
  journal = {J},
  year    = {20XX},
  pages   = {9-1},
  doi     = {https://doi.org/10.1/abc},
  note    = {costs $5},
  year    = {2020},
}
@misc{pre,
  author = {Doe, Jane},
  title  = {Preprint},
  year   = {2023},
  eprint = {2301.00001},
}
`
const messy = checkBib(MESSY)
const mids = ids(messy)
for (const want of ['author_et_al', 'title_trailing_period', 'year_not_integer', 'pages_single_hyphen', 'doi_form', 'dollar_parity', 'duplicate_field', 'arxiv_archiveprefix']) {
  ok(`messy detects ${want}`, mids.has(want), [...mids].join(','))
}
ok('reversed page range flagged', checkBib('@article{r, author={A}, title={T}, journal={J}, year={2020}, pages={19--2}}').findings.some(f => f.id === 'pages_reversed'))
ok('valid page range stays quiet', !checkBib('@article{r, author={A}, title={T}, journal={J}, year={2020}, pages={19--29}}').findings.some(f => f.id.startsWith('pages_')))
ok('escaped dollar does not trip parity', !checkBib('@article{r, author={A}, title={T}, journal={J}, year={2020}, note={costs \\$5}}').findings.some(f => f.id === 'dollar_parity'))
lossless(messy, 'messy')

/* ---------------------------------------------------------- required fields */
const missing = checkBib('@article{nojournal, author={A, B}, title={T}, year={2020}}')
ok('missing required field warns', missing.verdict === 'warn')
ok('missing journal named', missing.findings.some(f => f.id === 'missing_required' && f.message.includes('journal')))
ok('book accepts editor instead of author', checkBib('@book{b, editor={E, F}, title={T}, publisher={P}, year={2001}}').verdict === 'pass')

/* ------------------------------------------------------------- duplicates */
const dupTitle = checkBib(`
@article{a1, author={A}, title={Deep Learning for NLP}, journal={J}, year={2020}}
@article{a2, author={B}, title={deep learning for {NLP}}, journal={K}, year={2021}}
`)
ok('duplicate title warns', dupTitle.findings.some(f => f.id === 'duplicate_title'), JSON.stringify(dupTitle.findings.map(f => f.id)))
ok('small words ignored in title key', dupTitle.stats.duplicateKeys === 0)

const dupString = checkBib('@string{acl = "ACL"}\n@string{acl = "Association"}\n@article{a, author={A}, title={T}, journal={J}, year={2020}}')
ok('duplicate @string warns', dupString.findings.some(f => f.id === 'duplicate_string'))

/* ------------------------------------------------------------- cross-file */
const TEX = 'We follow \\cite{zhang2024} and \\citep[p.~3]{ghost2020}.'
const cross = checkBib(CLEAN, { tex: TEX })
ok('missing entry flagged', cross.findings.some(f => f.id === 'missing_entry' && f.key === 'ghost2020'))
ok('unused entry flagged', cross.findings.some(f => f.id === 'unused_entry' && f.key === 'wang2023'))
ok('cited entry not flagged unused', !cross.findings.some(f => f.id === 'unused_entry' && f.key === 'zhang2024'))
ok('cross-file adds no fail', cross.verdict !== 'fail')
ok('nocite star is ignored', !checkBib(CLEAN, { tex: '\\nocite{*}' }).findings.some(f => f.id === 'missing_entry'))

/* ---------------------------------------------------------------- edge cases */
const empty = checkBib('')
ok('empty source is pass', empty.verdict === 'pass' && empty.stats.entries === 0)
ok('empty source explains itself', empty.note.includes('没有解析到'))
ok('unknown type is info only', checkBib('@dataset{d, title={T}}').findings.some(f => f.id === 'unknown_entry_type'))
ok('unknown type does not warn', checkBib('@dataset{d, title={T}}').verdict === 'pass')
const cjk = checkBib('@article{cn, author={张三}, title={基于深度学习的中文摘要}, journal={计算机学报}, year={2024}}')
ok('Chinese title is not flagged', cjk.verdict === 'pass', JSON.stringify(cjk.findings))
ok('huge input tolerated', checkBib('@article{k, author={A}, title={T}, journal={J}, year={2020}}\n'.repeat(2000)).stats.entries === 2000)
ok('limit caps findings', checkBib(MESSY, { limit: 2 }).findings.length === 2)
ok('omitted reported when capped', checkBib(MESSY, { limit: 2 }).omitted > 0)
ok('paren-delimited entry parses', parseBib('@article(p, author={A}, title={T}, journal={J}, year={2020})').entries.length === 1)

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
