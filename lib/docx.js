/**
 * Read-only Word (.docx) text extraction with zero dependencies.
 *
 * A .docx is a ZIP archive. This module reads its central directory, inflates
 * `word/document.xml` with Node's built-in zlib, and turns the WordprocessingML
 * body into Markdown-ish plain text: one line per paragraph, headings mapped
 * from the paragraph outline level / style to `#` prefixes, tabs and soft line
 * breaks preserved, tables flattened paragraph by paragraph, tracked deletions
 * and field codes skipped. Nothing is ever written back to the file.
 *
 * The goal is practical: a thesis written in Word can be fed straight to
 * polish_lint / polish_report / polish_preflight / polish_english without a
 * manual "save as .txt" step. Rewriting a .docx in place stays out of scope
 * (the workspace's docx-bridge tool owns that).
 * @module
 */

import { inflateRawSync } from 'node:zlib'

const EOCD_SIG = 0x06054b50
const CD_SIG = 0x02014b50
const LFH_SIG = 0x04034b50
const MAX_UNCOMPRESSED = 64 * 1024 * 1024

/** Find the End-Of-Central-Directory record by scanning backwards. */
function findEocd(buf) {
  if (buf.length < 22) return -1
  const min = Math.max(0, buf.length - 22 - 65535)
  for (let i = buf.length - 22; i >= min; i -= 1) {
    if (buf.readUInt32LE(i) === EOCD_SIG) return i
  }
  return -1
}

/**
 * Locate one entry in the ZIP central directory.
 * @param {Buffer} buf - whole archive.
 * @param {string} name - entry path, e.g. `word/document.xml`.
 * @returns {{ name: string, method: number, compressedSize: number, size: number, localOffset: number }|null} entry metadata.
 */
export function findZipEntry(buf, name) {
  const eocd = findEocd(buf)
  if (eocd < 0) return null
  const count = buf.readUInt16LE(eocd + 10)
  const cdOffset = buf.readUInt32LE(eocd + 16)
  if (cdOffset === 0xFFFFFFFF) throw new Error('暂不支持 ZIP64 格式的 .docx')
  let p = cdOffset
  for (let i = 0; i < count; i += 1) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== CD_SIG) return null
    const method = buf.readUInt16LE(p + 10)
    const compressedSize = buf.readUInt32LE(p + 20)
    const size = buf.readUInt32LE(p + 24)
    const nameLen = buf.readUInt16LE(p + 28)
    const extraLen = buf.readUInt16LE(p + 30)
    const commentLen = buf.readUInt16LE(p + 32)
    const localOffset = buf.readUInt32LE(p + 42)
    const entryName = buf.toString('utf8', p + 46, p + 46 + nameLen)
    if (entryName === name) return { name: entryName, method, compressedSize, size, localOffset }
    p += 46 + nameLen + extraLen + commentLen
  }
  return null
}

/** Read and inflate one entry's bytes. */
function readZipEntry(buf, entry) {
  if (entry.compressedSize === 0xFFFFFFFF || entry.localOffset === 0xFFFFFFFF) throw new Error('暂不支持 ZIP64 格式的 .docx')
  const local = entry.localOffset
  if (local + 30 > buf.length || buf.readUInt32LE(local) !== LFH_SIG) throw new Error('ZIP 本地文件头损坏')
  const nameLen = buf.readUInt16LE(local + 26)
  const extraLen = buf.readUInt16LE(local + 28)
  const start = local + 30 + nameLen + extraLen
  const end = start + entry.compressedSize
  if (end > buf.length) throw new Error('ZIP 条目越界')
  const slice = buf.subarray(start, end)
  if (entry.method === 0) return Buffer.from(slice)
  if (entry.method === 8) {
    try {
      return inflateRawSync(slice, { maxOutputLength: MAX_UNCOMPRESSED })
    } catch (error) {
      throw new Error(`解压 word/document.xml 失败：${String(error?.message ?? error)}`)
    }
  }
  throw new Error(`不支持的 ZIP 压缩方式 ${entry.method}`)
}

/** Decode the five XML entities Word writes plus numeric character references. */
function decodeXml(text) {
  return String(text ?? '')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => safeCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => safeCodePoint(Number(dec)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

function safeCodePoint(code) {
  try {
    return String.fromCodePoint(code)
  } catch {
    return ''
  }
}

/** Heading level from paragraph properties: outline level first, then style id. */
function headingLevel(inner) {
  const pPr = inner.match(/<w:pPr\b[^>]*>([\s\S]*?)<\/w:pPr>/)
  if (!pPr) return 0
  const outline = pPr[1].match(/<w:outlineLvl\b[^>]*w:val="(\d+)"/)
  if (outline) {
    const level = Number(outline[1]) + 1
    if (level >= 1 && level <= 6) return level
  }
  const style = pPr[1].match(/<w:pStyle\b[^>]*w:val="([^"]*)"/)
  if (style) {
    const val = style[1].trim()
    const named = /^(?:Heading|heading|标题)\s*([1-6])$/.exec(val) || /^([1-6])$/.exec(val)
    if (named) return Number(named[1])
    if (/^(?:Title|title)$/.test(val)) return 1
  }
  return 0
}

/** Visible text of one paragraph: deleted runs and field codes skipped, tabs/breaks kept. */
function paragraphText(inner) {
  const content = inner
    .replace(/<w:del\b[^>]*>[\s\S]*?<\/w:del>/g, '')
    .replace(/<w:moveFrom\b[^>]*>[\s\S]*?<\/w:moveFrom>/g, '')
    .replace(/<w:instrText\b[^>]*>[\s\S]*?<\/w:instrText>/g, '')
    .replace(/<w:tab\b[^>]*\/>/g, '<w:t>\t</w:t>')
    .replace(/<w:(?:br|cr)\b[^>]*\/>/g, '<w:t>\n</w:t>')
    .replace(/<w:noBreakHyphen\b[^>]*\/>/g, '<w:t>-</w:t>')
    .replace(/<w:softHyphen\b[^>]*\/>/g, '')
  let text = ''
  for (const match of content.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)) text += decodeXml(match[1])
  return text.replace(/\r/g, '')
}

/**
 * Convert WordprocessingML (`word/document.xml`) into Markdown-ish plain text.
 * @param {string} xml - raw document.xml text.
 * @returns {string} extracted text; headings become `#` lines, paragraphs one per line.
 */
export function documentXmlToText(xml) {
  let body = String(xml ?? '')
  const bodyMatch = body.match(/<w:body\b[^>]*>([\s\S]*)<\/w:body>/)
  if (bodyMatch) body = bodyMatch[1]
  body = body.replace(/<w:p\b[^>]*\/>/g, '<w:p></w:p>')
  const lines = []
  for (const chunk of body.split(/<\/w:p>/)) {
    const opens = [...chunk.matchAll(/<w:p(?:\s[^>]*)?>/g)]
    if (opens.length === 0) continue
    const last = opens[opens.length - 1]
    const inner = chunk.slice(last.index + last[0].length)
    const raw = paragraphText(inner)
    const text = raw.replace(/[ \t]+$/g, '').trim()
    if (text.length === 0) {
      lines.push('')
      continue
    }
    const level = headingLevel(inner)
    if (level > 0) {
      lines.push(`${'#'.repeat(level)} ${text.replace(/\s*\n\s*/g, ' ')}`)
      continue
    }
    const list = /<w:numPr\b/.test(inner) ? '- ' : ''
    lines.push(`${list}${text}`)
  }
  // Collapse runs of blank paragraphs into a single blank line and trim edges.
  const out = []
  for (const line of lines) {
    if (line === '' && (out.length === 0 || out[out.length - 1] === '')) continue
    out.push(line)
  }
  while (out.length > 0 && out[out.length - 1] === '') out.pop()
  return out.join('\n')
}

/**
 * Extract plain text from a .docx buffer.
 * @param {Buffer|Uint8Array} buffer - raw .docx bytes.
 * @returns {{ ok: boolean, text: string, paragraphs: number, headings: number, tables: number, error: string }} extraction result.
 */
export function extractDocxText(buffer) {
  const empty = { ok: false, text: '', paragraphs: 0, headings: 0, tables: 0, error: '' }
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer ?? [])
  if (buf.length < 22 || buf.readUInt32LE(0) !== LFH_SIG) {
    return { ...empty, error: '不是可读取的 .docx（缺少 ZIP 头；加密文档或 legacy .doc 不受支持）' }
  }
  try {
    const entry = findZipEntry(buf, 'word/document.xml')
    if (entry === null) return { ...empty, error: '不是有效的 .docx（缺 word/document.xml）' }
    const xml = readZipEntry(buf, entry).toString('utf8')
    const text = documentXmlToText(xml)
    const lines = text.split('\n')
    const paragraphs = lines.filter(line => line.trim().length > 0).length
    const headings = lines.filter(line => /^#{1,6} /.test(line)).length
    const tables = (xml.match(/<w:tbl\b/g) ?? []).length
    return { ok: true, text, paragraphs, headings, tables, error: '' }
  } catch (error) {
    return { ...empty, error: String(error?.message ?? error) }
  }
}

/** True when the file name looks like a Word document. */
export function isDocxName(name) {
  return /\.(?:docx|docm)$/i.test(String(name ?? '').trim())
}
