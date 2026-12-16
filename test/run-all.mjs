/**
 * Full-suite runner for dsh-paper-polish.
 *
 * Single entry point: `npm test`. Discovers every test/*.mjs (except the two
 * demo/measurement helpers), runs each in an isolated child process with a
 * deterministic property seed, tallies assertions, and fails if any suite
 * fails or produces no parseable result.
 *
 * Why a child per suite: several tests mutate process.exitCode / install
 * process-level state; isolation keeps one suite from masking another.
 */
import { readdir } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const TEST_DIR = dirname(fileURLToPath(import.meta.url))
const EXCLUDE = new Set(['run-all.mjs', 'demo.mjs', '_meas.mjs'])
const DEFAULT_SEED = '1683702560'

const randomMode = process.argv.includes('--random') || process.env.PPROP_RANDOM === '1'
const seed = process.env.PPROP_SEED || (randomMode ? String(Date.now() % 2147483647) : DEFAULT_SEED)
const runs = process.env.PPROP_RUNS || '120'

const list = (await readdir(TEST_DIR))
  .filter(f => f.endsWith('.mjs') && !EXCLUDE.has(f))
  .sort()

function runSuite(file) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [join(TEST_DIR, file)], {
      cwd: dirname(TEST_DIR),
      env: { ...process.env, PPROP_SEED: seed, PPROP_RUNS: runs },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    child.stdout.on('data', c => { out += c })
    child.stderr.on('data', c => { out += c })
    child.on('error', err => resolve({ code: -1, out: out + String(err) }))
    child.on('close', code => resolve({ code, out }))
  })
}

/** Parse the last "N passed, M failed" / "N passed" summary line. */
function tally(out) {
  const lines = out.split('\n').map(l => l.trim()).filter(Boolean)
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const m = lines[i].match(/^(?:(\d+)\/(\d+)|(\d+))\s+passed(?:,\s*(\d+)\s+failed)?(?:[.\s·].*)?$/)
    if (m) return { passed: Number(m[3] ?? m[1]), failed: Number(m[4] ?? 0) }
  }
  return null
}

const results = []
for (const file of list) {
  const { code, out } = await runSuite(file)
  const t = tally(out)
  const summary = t ? `${t.passed} passed${t.failed ? `, ${t.failed} failed` : ''}` : 'NO SUMMARY'
  const ok = code === 0 && t !== null && t.failed === 0
  results.push({ file, ok, summary, out })
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${file.padEnd(22)} ${summary}`)
  if (!ok) {
    const tail = out.trim().split('\n').slice(-6).map(l => `      ${l}`).join('\n')
    console.log(`      exit=${code}${tail ? `\n${tail}` : ''}`)
  }
}

const passed = results.filter(r => r.ok).length
const assertions = results.reduce((n, r) => {
  const m = r.summary.match(/^(\d+)\s+passed/)
  return n + (m ? Number(m[1]) : 0)
}, 0)
console.log(`\n${passed}/${results.length} suites passed · ${assertions} assertions · seed ${seed}${randomMode ? ' (random)' : ' (fixed)'}`)
process.exitCode = passed === results.length ? 0 : 1
