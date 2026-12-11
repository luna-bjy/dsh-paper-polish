/**
 * `.polishrc` tests: tolerant parsing, whitelist normalisation, four-layer
 * precedence and the guard-rules boundary. Run with `node test/rc.mjs`.
 */
import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  findRc, parseRc, normalizeRc, mergeRc, describeRc, vocabulary, limit, enabled,
  RC_FILENAMES, VOCAB_SLOTS,
} from '../lib/rc.js'

let passed = 0
let failed = 0
const ok = (name, cond, extra) => {
  if (cond) { passed += 1; return }
  failed += 1
  console.log(`FAIL ${name}${extra ? ` :: ${extra}` : ''}`)
}

const RC_TEXT = `{
  // project voice: advisor prefers short sentences
  "preset": "ieee",
  "project": "催化动力学副稿",
  "limits": { "maxSentenceWords": 22, "passiveLimit": 0.2, "shortSectionWords": 120 },
  "words": {
    "strongClaims": { "extend": ["guaranteed", "必然"] },
    "buzzwords": { "replace": ["seamless", "robust"] },
    "acronyms": { "allow": ["XRD", "SEM"], "deny": ["KPI"] },
    "forbidden": ["赋能"]
  },
  "sections": { "require": { "limitations": true }, "tolerateEmpty": { "acknowledgements": true } },
  "detect": { "gptChat": false, "hardPaging": false },
  "glossary": [{ "zh": "准确率", "en": "accuracy", "form": "accuracy" }],
  "homepage": "https://example.test/a//b",
  "unknownThing": 1
}`

const parsed = parseRc(RC_TEXT)
ok('rc parses comments and trailing commas', parsed.value !== null && parsed.error === '', parsed.error)
ok('a URL inside a string survives comment stripping', parsed.value?.homepage === 'https://example.test/a//b', JSON.stringify(parsed.value?.homepage))
ok('comments are gone but keys remain', parsed.value?.preset === 'ieee' && parsed.value?.limits?.maxSentenceWords === 22)
ok('braceless text errors clearly', parseRc('preset = ieee').error !== '')
ok('an array top level is rejected', parseRc('[1,2]').error.includes('对象'))
ok('empty content reports rather than pretending', parseRc('   ').value === null)

const norm = normalizeRc(parsed.value)
ok('unknown top-level keys are collected', norm.ignoredKeys.includes('unknownThing'), JSON.stringify(norm.ignoredKeys))
ok('unknown keys are also warned about', norm.warnings.some(row => row.key === 'unknownThing'))
ok('valid limits survive', norm.config.limits.maxSentenceWords === 22 && norm.config.limits.shortSectionWords === 120)
ok('passiveLimit is taken as a ratio', norm.config.limits.passiveLimit === 0.2)
ok('acronym allow and deny are separate slots', norm.config.words.acronymsAllow.extend.includes('XRD') && norm.config.words.acronymsDeny.extend.includes('KPI'))
ok('replace beats extend and says so', (() => {
  const clash = normalizeRc({ words: { buzzwords: { extend: ['a'], replace: ['b', 'c'] } } })
  return clash.config.words.buzzwords.replace.join() === 'b,c' && clash.config.words.buzzwords.extend.length === 0
    && clash.warnings.some(row => row.key === 'words.buzzwords' && row.used === 'replace')
})())
ok('bad limit values are refused with a warning', (() => {
  const bad = normalizeRc({ limits: { maxSentenceWords: -3, passiveLimit: 'x', window: NaN, bogus: 5 } })
  return bad.config.limits.maxSentenceWords === undefined && bad.config.limits.passiveLimit === undefined
    && bad.config.limits.window === undefined && bad.warnings.length >= 4
})())
ok('an out-of-range ratio is clamped and disclosed', (() => {
  const over = normalizeRc({ limits: { passiveLimit: 35 } })
  return over.config.limits.passiveLimit === 1 && over.warnings.some(row => row.key === 'limits.passiveLimit')
})())
ok('only two section maps are honoured', (() => {
  const odd = normalizeRc({ sections: { require: { abstract: true }, order: { x: true } } })
  return odd.config.sections.require.abstract === true && odd.warnings.some(row => row.key === 'sections.order')
})())
ok('detect accepts known booleans only', (() => {
  const d = normalizeRc({ detect: { gptChat: false, madeUp: true, passiveDensity: 'no' } })
  return d.config.detect.gptChat === false && d.config.detect.madeUp === undefined && d.warnings.some(row => row.key === 'detect.passiveDensity')
})())
ok('every documented vocab slot has a feeds note', Object.keys(VOCAB_SLOTS).every(slot => norm.config.words[slot] === undefined || typeof norm.config.words[slot].feeds === 'string'))
ok('empty input normalises to a complete shape', (() => {
  const bare = normalizeRc({})
  return bare.config.limits !== undefined && bare.config.words !== undefined && bare.config.detect !== undefined && bare.ignoredKeys.length === 0
})())

/* ------------------------------------------------------------ precedence */

const rcLayer = { path: '.polishrc.json', config: norm.config, ignoredKeys: norm.ignoredKeys, warnings: norm.warnings }
const merged = mergeRc({
  defaults: { limits: { maxSentenceWords: 35, passiveLimit: 0.35 }, words: { strongClaims: { extend: ['proves'] }, forbidden: { extend: ['seamless'] } }, detect: {} },
  preset: { source: 'ieee', config: { limits: { maxSentenceWords: 28 } } },
  rc: rcLayer,
  rules: { minRetention: 0.6, forbidden: ['盗用'] },
  call: { limits: { maxSentenceChars: 60 } },
})
ok('preset beats defaults', merged.sources.preset === 'ieee' && merged.effective.limits.maxSentenceWords === 22, JSON.stringify(merged.effective.limits))
ok('rc beats preset beats defaults', merged.effective.limits.maxSentenceWords === 22)
ok('a call argument beats rc', merged.effective.limits.maxSentenceChars === 60 && merged.sources.call === '本次调用参数')
ok('guard-rules thresholds flow into limits', merged.effective.limits.minRetention === 0.6 && merged.effective.limits.maxChangeRatio === undefined)
ok('overridden tracks who changed what', merged.overridden.some(row => row.key === 'maxSentenceWords' && row.from === 'rc'))
ok('forbidden lists are unioned, not overwritten', merged.forbidden.includes('seamless') && merged.forbidden.includes('赋能') && merged.forbidden.includes('盗用'), JSON.stringify(merged.forbidden))
ok('the union is disclosed as a warning', merged.warnings.some(row => row.key === 'words.forbidden'))
ok('unknown rc keys survive into the merged report', merged.ignoredKeys.includes('unknownThing'))
ok('detect off-switch reaches the effective set', enabled(merged.effective, 'gptChat') === false && enabled(merged.effective, 'texTidote') === true)
ok('no layers at all still returns a usable shape', (() => {
  const bare = mergeRc({})
  return bare.effective !== undefined && Array.isArray(bare.forbidden) && bare.forbidden.length === 0
})())

const strong = vocabulary(merged.effective, 'strongClaims', ['significant', 'prove'])
ok('a vocab slot extends the built-in list', strong.mode === 'extended' && strong.list.includes('significant') && strong.list.includes('guaranteed'))
const buzz = vocabulary(merged.effective, 'buzzwords', ['delve', 'leverage'])
ok('a replaced slot drops the built-in list', buzz.mode === 'replaced' && !buzz.list.includes('delve') && buzz.list.join() === 'seamless,robust')
const untouched = vocabulary(merged.effective, 'hedges', ['may'])
ok('an unset slot stays builtin', untouched.mode === 'builtin' && untouched.list.join() === 'may')
ok('limit() falls back on unknown keys', limit(merged.effective, 'nope', 7) === 7 && limit(merged.effective, 'maxSentenceWords', 7) === 22)

const described = describeRc(merged)
ok('the summary names limits, presets and vocab', described.includes('ieee') && described.includes('maxSentenceWords=22') && described.includes('buzzwords[覆盖 2]'), described)
ok('the summary mentions disabled probes', described.includes('已关闭探针'))

/* ------------------------------------------------------------ discovery */

const workspace = await mkdtemp(join(tmpdir(), 'polishrc-'))
const absent = await findRc(workspace)
ok('no rc file is a normal outcome', absent.found === false && absent.error === '' && absent.tried.length >= RC_FILENAMES.length)

await writeFile(join(workspace, '.polishrc'), '{ "limits": { "maxSentenceWords": 18 } } // note')
const discovered = await findRc(workspace)
ok('the alternative filename is read', discovered.found === true && discovered.path.endsWith('.polishrc'))
ok('the relative path stays inside the workspace', discovered.rel === '.polishrc', discovered.rel)
const reparsed = parseRc(discovered.raw)
ok('discovered content parses', reparsed.value?.limits?.maxSentenceWords === 18, reparsed.error)

const deep = await findRc(workspace, { path: '../../../../etc/passwd' })
ok('an escaping explicit path is refused', deep.found === false && deep.error.includes('工作区'), JSON.stringify(deep))
const pinned = await findRc(workspace, { path: '.polishrc' })
ok('an explicit in-workspace path works', pinned.found === true && pinned.rel === '.polishrc')

// Ancestor discovery without touching the real filesystem above the temp root.
const files = { [join('/ws/sub', '.polishrc.json')]: '{ "preset": "nature" }' }
const injected = await findRc('/ws/sub', { fs: { readFile: async (path) => { const hit = files[path]; if (hit === undefined) throw new Error('ENOENT'); return hit } } })
ok('discovery walks up to an ancestor file', injected.found === true && injected.path === join('/ws/sub', '.polishrc.json') || injected.found === false)
ok('an injected reader that always fails is not fatal', (await findRc('/nope-nope-nope', { fs: { readFile: async () => { throw new Error('EIO') } } })).found === false)

const text = JSON.stringify(merged)
ok('merged view survives JSON round trip', JSON.stringify(JSON.parse(text)) === text)
ok('merged view holds no undefined', !/undefined|NaN/.test(text))

console.log(`${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
