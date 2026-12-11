/**
 * Workspace-level guard rules: the phrases that must survive every rewrite, the
 * words that must never appear in the output, and per-project overrides of the
 * retention floor and formula isolation.
 *
 * The patch layer (`cordis.patch.yml`) is global to the profile; this file is
 * scoped to one workspace and lives next to the glossary, so a project can lock
 * its own model names and banned phrasing without touching user configuration.
 * The two are merged as a union, with the workspace file winning on scalars.
 * @module
 */

import { join } from 'node:path'
import { readJson, writeText } from './store.js'

/** Where the rule file lives inside a workspace. */
export const RULES_RELATIVE = '.dsh-paper-polish/guard-rules.json'

/** Empty rule shape. */
export function emptyRules() {
  return { version: 1, protectedPhrases: [], forbiddenKeywords: [], minRetention: null, formulaIsolation: null, retry: null }
}

/**
 * Read the workspace guard rules.
 * @param {string} cwd - workspace root.
 * @returns {Promise<{ rules: object, path: string, exists: boolean, error?: string }>} the document.
 */
export async function loadRules(cwd) {
  const path = join(cwd, RULES_RELATIVE)
  const { value, exists, error } = await readJson(path, emptyRules())
  return { rules: normalise(value), path, exists, ...(error === undefined ? {} : { error }) }
}

/**
 * Persist the rules atomically.
 * @param {string} cwd - workspace root.
 * @param {object} rules - the document to store.
 * @returns {Promise<{ ok: boolean, path: string, error?: string }>} the outcome.
 */
export async function saveRules(cwd, rules) {
  const path = join(cwd, RULES_RELATIVE)
  const out = await writeText(path, `${JSON.stringify(normalise(rules), null, 2)}\n`)
  return { ...out, path }
}

/** Coerce unknown input into the rule contract. */
function normalise(parsed) {
  const base = emptyRules()
  const phrases = Array.isArray(parsed?.protectedPhrases) ? parsed.protectedPhrases : []
  const banned = Array.isArray(parsed?.forbiddenKeywords) ? parsed.forbiddenKeywords : []
  const min = Number(parsed?.minRetention)
  return {
    version: 1,
    protectedPhrases: [...new Set(phrases.map(String).map(value => value.trim()).filter(valid))].slice(0, 200),
    forbiddenKeywords: [...new Set(banned.map(String).map(value => value.trim()).filter(valid))].slice(0, 200),
    minRetention: Number.isFinite(min) && min > 0 && min <= 1 ? min : base.minRetention,
    formulaIsolation: typeof parsed?.formulaIsolation === 'boolean' ? parsed.formulaIsolation : base.formulaIsolation,
    retry: typeof parsed?.retry === 'boolean' ? parsed.retry : base.retry,
  }
}

/** A usable lock phrase: 2-80 characters, printable. */
function valid(value) {
  return typeof value === 'string' && value.trim().length >= 2 && value.trim().length <= 80
}

/**
 * Merge the workspace file over resolved plugin config.
 * @param {object} config - resolved plugin config (config.guard).
 * @param {object} rules - document from {@link loadRules}.
 * @returns {{ minRetention: number, formulaIsolation: boolean, retry: boolean, protectedPhrases: string[], forbiddenKeywords: string[], fromFile: boolean }} effective guard settings.
 */
export function mergeRules(config, rules) {
  const base = config?.guard ?? {}
  const doc = normalise(rules ?? {})
  return {
    minRetention: Number.isFinite(doc.minRetention) ? doc.minRetention : (Number.isFinite(Number(base.minRetention)) ? Number(base.minRetention) : 0.55),
    formulaIsolation: doc.formulaIsolation === null ? base.formulaIsolation !== false : doc.formulaIsolation,
    retry: doc.retry === null ? base.retry !== false : doc.retry,
    protectedPhrases: [...new Set([...(base.protectedPhrases ?? []), ...doc.protectedPhrases].map(String).filter(valid))],
    forbiddenKeywords: [...new Set(doc.forbiddenKeywords)],
    fromFile: doc.protectedPhrases.length > 0 || doc.forbiddenKeywords.length > 0
      || doc.minRetention !== null || doc.formulaIsolation !== null,
  }
}

/**
 * Add protected phrases or banned words.
 * @param {object} rules - current rules.
 * @param {{ phrases?: string[], forbidden?: string[] }} incoming - lists to add.
 * @returns {{ rules: object, added: object }} merge report.
 */
export function addRules(rules, incoming = {}) {
  const doc = normalise(rules)
  const added = { phrases: [], forbidden: [] }
  for (const value of incoming.phrases ?? []) {
    const text = String(value ?? '').trim()
    if (!valid(text) || doc.protectedPhrases.includes(text)) continue
    doc.protectedPhrases.push(text)
    added.phrases.push(text)
  }
  for (const value of incoming.forbidden ?? []) {
    const text = String(value ?? '').trim()
    if (!valid(text) || doc.forbiddenKeywords.includes(text)) continue
    doc.forbiddenKeywords.push(text)
    added.forbidden.push(text)
  }
  return { rules: doc, added }
}

/**
 * Remove entries from either list.
 * @param {object} rules - current rules.
 * @param {{ phrases?: string[], forbidden?: string[] }} outgoing - values to drop.
 * @returns {{ rules: object, removed: object }} removal report.
 */
export function dropRules(rules, outgoing = {}) {
  const doc = normalise(rules)
  const removed = { phrases: [], forbidden: [] }
  const strip = (list, values, bucket) => {
    const wanted = new Set((values ?? []).map(value => String(value).trim().toLowerCase()))
    for (let i = list.length - 1; i >= 0; i--) {
      if (!wanted.has(list[i].toLowerCase())) continue
      bucket.push(list.splice(i, 1)[0])
    }
  }
  strip(doc.protectedPhrases, outgoing.phrases, removed.phrases)
  strip(doc.forbiddenKeywords, outgoing.forbidden, removed.forbidden)
  return { rules: doc, removed }
}

/**
 * Set the scalar overrides.
 * @param {object} rules - current rules.
 * @param {{ minRetention?: number, formulaIsolation?: boolean, retry?: boolean, clear?: boolean }} values - new values; clear=true resets everything.
 * @returns {object} updated rules.
 */
export function setThresholds(rules, values = {}) {
  const doc = values.clear === true ? emptyRules() : normalise(rules)
  if (values.clear === true) return doc
  const min = Number(values.minRetention)
  if (Number.isFinite(min) && min > 0 && min <= 1) doc.minRetention = min
  if (typeof values.formulaIsolation === 'boolean') doc.formulaIsolation = values.formulaIsolation
  if (typeof values.retry === 'boolean') doc.retry = values.retry
  return doc
}
