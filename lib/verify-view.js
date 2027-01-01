/**
 * Self-contained visual renderers for `polish_verify` reports.
 *
 * `renderVerifyHtml` emits a single offline HTML file (inline CSS, inline SVG,
 * a small inline script only for filtering issues and copying the Markdown
 * summary; zero external network requests) and `renderVerifyMarkdown` emits a
 * shareable Markdown report. Every piece of user-supplied text is HTML-escaped
 * (or placed into `<script type="application/json">` with `<` escaped as `\u003c`).
 * Deterministic: the renderers never read the clock or random sources.
 * @module
 */

import { renderInlineHtml } from './diff.js'

/** Escape text for HTML element bodies and double-quoted attributes. */
function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

/** Escape a pipe for Markdown table cells. */
function mdCell(value) {
  return String(value ?? '').replace(/\r?\n/g, ' ').replaceAll('|', '\\|').trim()
}

const VERDICT_BADGE = {
  pass: { label: 'PASS · 通过', cls: 'pass', color: '#1f8a5b' },
  warn: { label: 'WARN · 有告警', cls: 'warn', color: '#c77800' },
  fail: { label: 'FAIL · 未通过', cls: 'fail', color: '#c93b3b' },
}

const STATUS_LABEL = {
  improved: ['改善', 'tag-pass'],
  unchanged: ['持平', 'tag-muted'],
  regressed: ['倒退', 'tag-fail'],
  na: ['单稿', 'tag-muted'],
}

const ORIGIN_LABEL = {
  introduced: ['润色新引入', 'badge-intro'],
  preexisting: ['原稿已有', 'badge-pre'],
  single: ['单稿检出', 'badge-pre'],
}

const SEV_LABEL = { high: '高', medium: '中', low: '低' }
const CHANGE_LABEL = { same: '基本未变', light: '轻度润色', rewritten: '大幅改写', added: '新增段落', removed: '删除段落' }

/** Short label for radar vertices. */
function shortLabel(label) {
  return String(label).replace('交付写作门 ', '').replace('指纹', '').slice(0, 6)
}

/**
 * Render a radar chart comparing normalized module scores (higher = better).
 * Uses `scoreBefore` only in compare mode (`scoreBefore >= 0`).
 */
function radarSvg(report) {
  const list = Array.isArray(report?.modules) ? report.modules : []
  const rows = list.filter(row => row.scoreAfter !== null && row.scoreAfter !== undefined)
  if (rows.length < 3) return ''
  const size = 360
  const cx = size / 2
  const cy = size / 2 + 4
  const radius = 112
  const angleAt = (i) => (-Math.PI / 2) + (2 * Math.PI * i) / rows.length
  const point = (i, ratio) => {
    const angle = angleAt(i)
    return `${(cx + radius * ratio * Math.cos(angle)).toFixed(1)},${(cy + radius * ratio * Math.sin(angle)).toFixed(1)}`
  }
  const grid = [0.25, 0.5, 0.75, 1].map(r =>
    `<polygon points="${rows.map((_, i) => point(i, r)).join(' ')}" fill="none" stroke="#e3e7ee" stroke-width="1"/>`,
  ).join('')
  const axes = rows.map((row, i) => {
    const angle = angleAt(i)
    const lx = (cx + (radius + 24) * Math.cos(angle)).toFixed(1)
    const ly = (cy + (radius + 24) * Math.sin(angle) + 4).toFixed(1)
    return `<line x1="${cx}" y1="${cy}" x2="${point(i, 1).split(',')[0]}" y2="${point(i, 1).split(',')[1]}" stroke="#e3e7ee" stroke-width="1"/><text x="${lx}" y="${ly}" text-anchor="middle" font-size="11" fill="#4b5563">${escapeHtml(shortLabel(row.label))}</text>`
  }).join('')
  const compare = report?.mode === 'compare' && rows.some(row => row.scoreBefore >= 0)
  const afterPoly = rows.map((row, i) => point(i, Math.max(0, Math.min(100, row.scoreAfter)) / 100)).join(' ')
  const beforePoly = compare ? rows.map((row, i) => point(i, Math.max(0, Math.min(100, row.scoreBefore)) / 100)).join(' ') : ''
  const color = (VERDICT_BADGE[report?.verdict] ?? VERDICT_BADGE.warn).color
  return `<svg viewBox="0 0 ${size} ${size}" class="radar" role="img" aria-label="各检测维度得分雷达图">
    ${grid}${axes}
    ${compare ? `<polygon points="${beforePoly}" fill="rgba(100,116,139,0.12)" stroke="#64748b" stroke-width="1.5" stroke-dasharray="4 3"/>` : ''}
    <polygon points="${afterPoly}" fill="${color}22" stroke="${color}" stroke-width="2"/>
    ${rows.map((row, i) => {
      const coords = point(i, Math.max(0, Math.min(100, row.scoreAfter)) / 100).split(',')
      return `<circle cx="${coords[0]}" cy="${coords[1]}" r="3" fill="${color}"/>`
    }).join('')}
  </svg>
  <div class="legend">
    ${compare ? '<span><i class="swatch dashed"></i>原稿</span>' : ''}
    <span><i class="swatch solid" style="background:${color}"></i>润色稿</span>
    <span class="muted">（各维度统一换算为 0-100 且越高越好；外圈 100）</span>
  </div>`
}

/** SVG donut gauge for a 0-100 score. */
function gaugeSvg(value, label) {
  const v = Math.max(0, Math.min(100, Number(value) || 0))
  const r = 48
  const circumference = 2 * Math.PI * r
  const offset = circumference * (1 - v / 100)
  const color = v >= 75 ? '#1f8a5b' : v >= 50 ? '#c77800' : '#c93b3b'
  return `<svg width="128" height="128" viewBox="0 0 120 120" role="img" aria-label="${escapeHtml(label)}">
    <circle cx="60" cy="60" r="${r}" fill="none" stroke="#e9edf3" stroke-width="11"/>
    <circle cx="60" cy="60" r="${r}" fill="none" stroke="${color}" stroke-width="11" stroke-linecap="round" stroke-dasharray="${circumference.toFixed(1)}" stroke-dashoffset="${offset.toFixed(1)}" transform="rotate(-90 60 60)"/>
    <text x="60" y="58" text-anchor="middle" font-size="24" font-weight="700" fill="#111827">${v}</text>
    <text x="60" y="78" text-anchor="middle" font-size="11" fill="#6b7280">${escapeHtml(label)}</text>
  </svg>`
}

/** Human-friendly labels for a module's extra metrics. */
const METRIC_LABELS = {
  score: '原始分', sentences: '句数', words: '词数', cjkChars: '汉字数', avgUnits: '平均句单位', maxUnits: '最长句单位',
  passiveShare: '被动占比', fkGrade: 'FK 年级', readingEase: '阅读流畅度', syntaxMaxNesting: '最深从句层数',
  pass: 'PASS(1/0)', fail: 'FAIL 条数', warn: 'warn 条数', info: 'info 条数', total: '问题总数', rules: '命中规则数',
  pValues: 'p 值数', ciCount: 'CI 数', density: '密度', rows: '行数', flagged: '命中句数', signals: '信号种数',
  maxRisk: '最高风险', residual: '残留套话', gptScore: 'GPT 分', burstinessCV: '句长 CV', openerDiversity: '句首多样度',
  evidenceRatio: '证据句占比', clicheHits: '套话命中',
  section: '识别章节', paragraphs: '段落数', advisories: '写作建议条数', omitted: '未列出条数',
  risk: '跨段风险分', cv: '段落节奏 CV', patterns: '跨段模式数', distinct: '模式种类',
}

function metricsTable(row, compare) {
  const keys = [...new Set([...Object.keys(row.metricsAfter), ...Object.keys(row.metricsBefore)])].filter(key => key !== 'pass' || true)
  if (keys.length === 0) return ''
  const items = keys.map((key) => {
    const a = row.metricsAfter[key]
    const b = row.metricsBefore[key]
    const fmt = (v) => v === null || v === undefined || v === -1 ? '—' : (key === 'passiveShare' || key === 'evidenceRatio' ? `${Math.round(Number(v) * 100)}%` : String(v))
    const label = METRIC_LABELS[key] ?? key
    if (!compare) return `<div class="metric-line"><span>${escapeHtml(label)}</span><b>${escapeHtml(fmt(a))}</b></div>`
    return `<div class="metric-line"><span>${escapeHtml(label)}</span><b>${escapeHtml(fmt(b))} → ${escapeHtml(fmt(a))}</b></div>`
  }).join('')
  return `<div class="metric-grid">${items}</div>`
}

/**
 * Render a complete offline HTML report for `report` from `verifyRevision`.
 * @param {object} report - verifyRevision output (or JSON-parsed copy).
 * @param {{ before?: string, after?: string, label?: string, source?: string, limitIssues?: number }} [options] - optional full texts for inline diff.
 * @returns {string} standalone HTML document.
 */
export function renderVerifyHtml(report, options = {}) {
  const r = report && typeof report === 'object' ? report : {}
  const verdictInfo = VERDICT_BADGE[r.verdict] ?? VERDICT_BADGE.warn
  const compare = r.mode === 'compare'
  const m = r.metrics ?? {}
  const modules = Array.isArray(r.modules) ? r.modules : []
  const blockers = Array.isArray(r.blockers) ? r.blockers : []
  const warnings = Array.isArray(r.warnings) ? r.warnings : []
  const issuesAll = Array.isArray(r.allIssues) ? r.allIssues : (Array.isArray(r.issues) ? r.issues : [])
  const paragraphs = Array.isArray(r.paragraphs) ? r.paragraphs : []
  const formulas = r.formulas ?? { before: 0, after: 0, unchanged: 0, lost: [], added: [] }
  const notes = Array.isArray(r.notes) ? r.notes : []

  const statCards = [
    compare ? { label: '综合质量分（越高越好）', value: `${m.scoreBefore} → ${m.scoreAfter}`, sub: `Δ ${m.scoreDelta >= 0 ? '+' : ''}${m.scoreDelta}` } : null,
    compare ? { label: '内容保留率 / 改动比', value: `${Math.round((m.retention ?? 0) * 100)}% / ${Math.round((m.changeRatio ?? 0) * 100)}%`, sub: `长度比 ${m.lengthRatio}` } : null,
    { label: '写作门 lint FAIL', value: compare ? `${m.lintFailBefore} → ${m.lintFailAfter}` : `${m.lintFailAfter} 条`, sub: `warn ${compare ? `${m.lintWarnBefore} → ${m.lintWarnAfter}` : m.lintWarnAfter}` },
    compare ? { label: '润色新引入问题', value: `${m.introducedHigh + m.introducedMedium + m.introducedLow} 条`, sub: `高 ${m.introducedHigh} · 中 ${m.introducedMedium} · 低 ${m.introducedLow}` } : { label: '检出质量问题', value: `${issuesAll.length} 条`, sub: `高 ${m.introducedHigh} · 中 ${m.introducedMedium} · 低 ${m.introducedLow}` },
    { label: '公式核对', value: compare ? `${formulas.unchanged}/${formulas.before} 不变` : `润色稿 ${formulas.after} 处`, sub: compare ? `丢失 ${formulas.lost.length} · 新增 ${formulas.added.length}` : '未提供原稿' },
    { label: '词数（拉丁）/ 句数', value: compare ? `${m.wordsBefore} → ${m.wordsAfter}` : `${m.wordsAfter}`, sub: `句数 ${compare ? `${m.sentencesBefore} → ${m.sentencesAfter}` : m.sentencesAfter} · 均长 ${m.avgUnitsBefore} → ${m.avgUnitsAfter}` },
  ].filter(Boolean).map(card => `<div class="card stat"><div class="stat-label">${escapeHtml(card.label)}</div><div class="stat-value">${escapeHtml(card.value)}</div><div class="stat-sub">${escapeHtml(card.sub)}</div></div>`).join('')

  const modRows = modules.map((row) => {
    const [stLabel, stCls] = STATUS_LABEL[row.status] ?? STATUS_LABEL.na
    const barWidth = Math.max(0, Math.min(100, Number(row.scoreAfter) || 0))
    return `<tr data-module="${escapeHtml(row.id)}">
      <td><b>${escapeHtml(row.label)}</b><div class="muted small">${escapeHtml(row.hint)}</div></td>
      ${compare ? `<td class="num">${row.scoreBefore}</td>` : ''}
      <td class="num"><b>${row.scoreAfter}</b></td>
      ${compare ? `<td class="num ${row.delta >= 0 ? 'pos' : 'neg'}">${row.delta >= 0 ? '+' : ''}${row.delta}</td>` : ''}
      <td><span class="tag ${stCls}">${stLabel}</span></td>
      <td><span class="tag ${row.verdictAfter === 'pass' || row.verdictAfter === 'clean' || row.verdictAfter === 'human' ? 'tag-pass' : 'tag-warn'}">${escapeHtml(row.verdictAfter || '—')}</span></td>
      <td class="bar-cell"><div class="bar-track"><div class="bar-fill" style="width:${barWidth}%"></div></div></td>
    </tr>`
  }).join('')

  const moduleCards = modules.map(row => `<details class="mod-card" data-module="${escapeHtml(row.id)}">
    <summary><span class="mod-title">${escapeHtml(row.label)}</span><span class="mod-score">${compare ? `${row.scoreBefore} → ` : ''}<b>${row.scoreAfter}</b> / 100</span></summary>
    ${metricsTable(row, compare)}
  </details>`).join('')

  const findingsList = (rows, kind) => rows.length === 0
    ? '<p class="muted">（无）</p>'
    : rows.map(row => `<div class="finding ${kind}"><div class="finding-head"><span class="tag tag-src">${escapeHtml(row.source ?? 'info')}</span><b>${escapeHtml(row.code ?? row.kind)}</b></div><div>${escapeHtml(row.detail)}</div>${row.fix ? `<div class="fix">建议：${escapeHtml(row.fix)}</div>` : ''}</div>`).join('')

  const infoAdvisories = (Array.isArray(r.advisories) ? r.advisories : []).filter(row => row.informational === 1)
  const infoAdvisoryBlock = infoAdvisories.length > 0
    ? `<details class="mod-card" style="margin-top:10px"><summary><span class="mod-title">参考提示（不单独改变判定，共 ${infoAdvisories.length} 条）</span></summary><div style="margin-top:8px">${findingsList(infoAdvisories.map(row => ({ ...row, source: '参考' })), 'warn')}</div></details>`
    : ''

  const issueCards = issuesAll.map((issue) => {
    const [originLabel, originCls] = ORIGIN_LABEL[issue.origin] ?? ORIGIN_LABEL.single
    const search = `${issue.module} ${issue.id} ${issue.message} ${issue.excerpt}`.toLowerCase()
    return `<div class="issue sev-${escapeHtml(issue.severity)}" data-origin="${escapeHtml(issue.origin)}" data-severity="${escapeHtml(issue.severity)}" data-module="${escapeHtml(issue.module)}" data-search="${escapeHtml(search)}">
      <div class="issue-top">
        <span class="badge sev-badge sev-${escapeHtml(issue.severity)}">${escapeHtml(SEV_LABEL[issue.severity] ?? issue.severity)}</span>
        <span class="badge ${originCls}">${originLabel}</span>
        <span class="issue-module">${escapeHtml(issue.module)} · ${escapeHtml(issue.id)}</span>
        ${issue.line ? `<span class="muted">行 ${issue.line}</span>` : ''}
      </div>
      <div class="issue-msg">${escapeHtml(issue.message)}</div>
      ${issue.excerpt ? `<blockquote class="excerpt">${escapeHtml(issue.excerpt)}</blockquote>` : ''}
      ${issue.fix ? `<div class="fix">建议：${escapeHtml(issue.fix)}</div>` : ''}
    </div>`
  }).join('')

  const paraRows = paragraphs.map(row => `<tr>
    <td class="num">${row.index}</td>
    <td><span class="tag ${row.change === 'rewritten' || row.change === 'removed' ? 'tag-warn' : 'tag-muted'}">${escapeHtml(CHANGE_LABEL[row.change] ?? row.change)}</span></td>
    <td class="num">${row.similarity}</td>
    <td class="num">+${row.added} / -${row.removed}</td>
    <td class="para-cell">${escapeHtml(row.beforePreview)}</td>
    <td class="para-cell">${escapeHtml(row.afterPreview)}</td>
  </tr>`).join('')

  let diffSection = ''
  const hasFullText = typeof options.before === 'string' && typeof options.after === 'string' && options.before.length > 0
  if (compare && hasFullText) {
    const inline = renderInlineHtml(options.before, options.after, { format: r.format ?? 'txt' })
    diffSection = `
      <section class="panel" id="diff">
        <h2>全文内联差异高亮</h2>
        <p class="muted small">红底删除线 = 删去；绿底 = 新增；公式块单独隔离标注，不被算作普通文字增删。</p>
        <div class="diff-inline">${inline}</div>
      </section>`
  }

  // Inline JSON for "copy Markdown" — escape `<` so user text cannot close the script tag.
  const md = renderVerifyMarkdown(report, { limitIssues: issuesAll.length })
  const mdJson = JSON.stringify(md).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')

  const modulesOptionHtml = ['<option value="all">全部检测模块</option>', ...modules.map(row => `<option value="${escapeHtml(row.id)}">${escapeHtml(row.label)}</option>`)].join('')

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>润色二次验证报告 · ${escapeHtml(verdictInfo.label)}</title>
<style>
:root { color-scheme: light; --bg:#f5f7fb; --panel:#ffffff; --ink:#111827; --muted:#6b7280; --line:#e5e7eb; --brand:#2563eb; }
* { box-sizing: border-box; }
body { margin:0; padding:24px; background:var(--bg); color:var(--ink); font:14px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif; }
.wrap { max-width:1180px; margin:0 auto; }
h1 { font-size:22px; margin:0 0 6px; }
h2 { font-size:17px; margin:0 0 12px; }
.muted { color:var(--muted); }
.small { font-size:12px; }
.top { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:16px; background:var(--panel); border-radius:14px; padding:20px 24px; box-shadow:0 1px 3px rgba(0,0,0,.06); margin-bottom:16px; border-top:5px solid ${verdictInfo.color}; }
.verdict-pill { display:inline-block; padding:5px 14px; border-radius:999px; font-weight:700; color:#fff; background:${verdictInfo.color}; font-size:14px; }
.top-hero { display:flex; align-items:center; gap:20px; }
.cards { display:grid; grid-template-columns:repeat(auto-fit,minmax(175px,1fr)); gap:12px; margin-bottom:16px; }
.card { background:var(--panel); border-radius:12px; padding:14px 16px; box-shadow:0 1px 3px rgba(0,0,0,.05); }
.stat-label { color:var(--muted); font-size:12px; }
.stat-value { font-size:20px; font-weight:700; margin:4px 0 2px; }
.stat-sub { font-size:12px; color:var(--muted); }
.panel { background:var(--panel); border-radius:14px; padding:20px 24px; box-shadow:0 1px 3px rgba(0,0,0,.05); margin-bottom:16px; }
.grid-2 { display:grid; grid-template-columns:minmax(280px,1fr) 1.5fr; gap:16px; align-items:start; }
@media (max-width:860px) { .grid-2 { grid-template-columns:1fr; } }
.radar { width:100%; max-width:360px; display:block; margin:0 auto; }
.legend { display:flex; justify-content:center; gap:14px; font-size:12px; color:var(--muted); flex-wrap:wrap; }
.swatch { display:inline-block; width:12px; height:12px; border-radius:2px; margin-right:4px; vertical-align:-1px; }
.swatch.dashed { background:rgba(100,116,139,.25); border:1px dashed #64748b; }
table { width:100%; border-collapse:collapse; font-size:13px; }
th, td { padding:9px 10px; border-bottom:1px solid var(--line); text-align:left; vertical-align:top; }
th { color:var(--muted); font-weight:600; background:#fafbfc; }
.num { text-align:right; font-variant-numeric:tabular-nums; }
.pos { color:#1f8a5b; } .neg { color:#c93b3b; }
.tag { display:inline-block; padding:1px 8px; border-radius:999px; font-size:12px; white-space:nowrap; }
.tag-pass { background:#e7f6ef; color:#1f8a5b; } .tag-warn { background:#fdf3e2; color:#b46900; }
.tag-fail { background:#fdeaea; color:#c93b3b; } .tag-muted { background:#eef1f6; color:#5b6474; } .tag-src { background:#eef4ff; color:#2563eb; }
.bar-track { width:110px; height:9px; border-radius:6px; background:#eef1f6; overflow:hidden; }
.bar-fill { height:100%; background:#3b82f6; border-radius:6px; }
.bar-cell { width:130px; }
.mod-card { border:1px solid var(--line); border-radius:10px; padding:10px 14px; margin-bottom:8px; }
.mod-card summary { cursor:pointer; display:flex; justify-content:space-between; font-weight:600; }
.mod-title { font-weight:600; } .mod-score { font-weight:400; }
.metric-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(220px,1fr)); gap:4px 18px; margin-top:10px; }
.metric-line { display:flex; justify-content:space-between; font-size:12px; border-bottom:1px dashed #eef1f6; padding:3px 0; }
.finding { border-left:4px solid #c93b3b; background:#fff8f8; padding:10px 14px; border-radius:6px; margin-bottom:8px; }
.finding.warn { border-left-color:#d98a00; background:#fffcf5; }
.finding-head { display:flex; gap:8px; align-items:center; margin-bottom:4px; }
.fix { color:#1f4d3a; font-size:12px; margin-top:4px; }
.filters { display:flex; flex-wrap:wrap; gap:10px; align-items:center; margin-bottom:14px; }
.filters button { border:1px solid var(--line); background:#fff; border-radius:999px; padding:5px 12px; cursor:pointer; font-size:12px; }
.filters button.active { background:var(--brand); color:#fff; border-color:var(--brand); }
.filters select, .filters input { border:1px solid var(--line); border-radius:8px; padding:5px 10px; font-size:12px; background:#fff; }
.issue { background:#fff; border:1px solid var(--line); border-left-width:4px; border-radius:10px; padding:12px 14px; margin-bottom:10px; }
.issue.sev-high { border-left-color:#c93b3b; } .issue.sev-medium { border-left-color:#d98a00; } .issue.sev-low { border-left-color:#3b82f6; }
.issue-top { display:flex; flex-wrap:wrap; gap:8px; align-items:center; font-size:12px; margin-bottom:6px; }
.issue-module { font-weight:600; color:#374151; }
.sev-badge.sev-high { background:#fdeaea; color:#c93b3b; } .sev-badge.sev-medium { background:#fdf3e2; color:#b46900; } .sev-badge.sev-low { background:#eaf2ff; color:#2563eb; }
.badge-intro { background:#fdeaea; color:#c93b3b; } .badge-pre { background:#eef1f6; color:#5b6474; }
.issue-msg { font-weight:600; }
.excerpt { margin:8px 0 4px; padding:8px 12px; border-left:3px solid #d1d5db; background:#f8fafc; color:#374151; font-size:12px; white-space:pre-wrap; word-break:break-word; }
.para-cell { font-size:12px; color:#374151; }
.diff-inline { background:#fbfcfe; border:1px solid var(--line); border-radius:10px; padding:14px 16px; font-size:14px; line-height:1.85; white-space:pre-wrap; word-break:break-word; max-height:640px; overflow:auto; }
del { background:#ffe4e4; color:#b42318; text-decoration:line-through; border-radius:3px; padding:0 2px; }
ins { background:#dcfce7; color:#166534; text-decoration:none; border-radius:3px; padding:0 2px; }
.formula-kept, span.formula.kept { background:#eef2ff; color:#3730a3; border-radius:4px; padding:0 4px; font-family:ui-monospace,Consolas,monospace; font-size:12px; }
pre.formula { background:#f8fafc; border:1px solid var(--line); border-radius:6px; padding:6px 8px; font-size:12px; overflow:auto; margin:4px 0; }
details.fulltext pre { white-space:pre-wrap; word-break:break-word; background:#f8fafc; border:1px solid var(--line); border-radius:8px; padding:10px; max-height:420px; overflow:auto; font-size:12px; }
.btn { display:inline-block; border:1px solid var(--line); background:#fff; border-radius:8px; padding:7px 14px; cursor:pointer; font-size:13px; text-decoration:none; color:var(--ink); }
.btn:hover { border-color:var(--brand); color:var(--brand); }
.footer { text-align:center; color:var(--muted); font-size:12px; padding:12px 0 28px; }
@media print { body { background:#fff; padding:0; } .panel, .card, .top { box-shadow:none; border:1px solid #ddd; break-inside:avoid; } .filters, .btn { display:none; } }
</style>
</head>
<body>
<div class="wrap">
  <div class="top">
    <div>
      <h1>润色二次验证报告</h1>
      <div class="muted">${escapeHtml(options.source ?? '润色结果二次验收')} · ${compare ? '原稿 vs 润色稿（保真 + 质量对比）' : '单稿深度检测（无原稿）'} · 格式 ${escapeHtml(r.format ?? 'txt')} · 检测维度 ${modules.length} 个${r.strict ? ' · strict 模式' : ''}</div>
      <div style="margin-top:8px"><span class="verdict-pill">${verdictInfo.label}</span> <b>${escapeHtml(r.summary ?? '')}</b></div>
    </div>
    <div class="top-hero">
      ${gaugeSvg(r.scoreAfter, '润色稿综合分')}
      <div>
        <div><button type="button" class="btn" id="copy-md">复制 Markdown 报告</button></div>
        <div class="muted small" id="copy-tip" style="margin-top:6px">纯离线 HTML · 无外部依赖</div>
      </div>
    </div>
  </div>

  <div class="cards">${statCards}</div>

  ${(blockers.length || warnings.length || infoAdvisories.length) ? `<section class="panel">
    <h2>裁决理由（阻断 ${blockers.length} · 告警 ${warnings.length}）</h2>
    <h4 style="margin:6px 0">阻断项（任一命中即 FAIL）</h4>
    ${findingsList(blockers, 'block')}
    <h4 style="margin:12px 0 6px">告警项（默认 WARN，strict 模式下特定项升级 FAIL）</h4>
    ${findingsList(warnings, 'warn')}
    ${infoAdvisoryBlock}
  </section>` : ''}

  <section class="panel">
    <h2>检测模块得分与对比</h2>
    <div class="grid-2">
      <div class="card" style="box-shadow:none;border:1px solid var(--line)">${radarSvg(r)}</div>
      <div style="overflow-x:auto">
        <table>
          <thead><tr><th>检测模块</th>${compare ? '<th class="num">原稿分</th>' : ''}<th class="num">润色分</th>${compare ? '<th class="num">变化</th>' : ''}<th>趋势</th><th>判定</th><th>得分条</th></tr></thead>
          <tbody>${modRows}</tbody>
        </table>
        <p class="muted small">注：各模块分数统一换算为「0–100，越高越好」（lint 的 PASS/WARN/FAIL、trace/gpt 风险分与 scan 表达分都按各自内部量纲归一）。点击展开下方卡片看模块内部指标。</p>
      </div>
    </div>
    <div style="margin-top:12px">${moduleCards}</div>
  </section>

  <section class="panel" id="issues">
    <h2>问题清单（共 ${issuesAll.length} 条展示${issuesAll.length !== r.issuesTotal ? `，报告全部计数 ${r.issuesTotal}` : ''}）</h2>
    <div class="filters">
      <button type="button" data-filter="all" class="active">全部</button>
      <button type="button" data-filter="introduced">仅润色新引入</button>
      <button type="button" data-filter="high">仅高严重度</button>
      <button type="button" data-filter="medium">中严重度</button>
      <button type="button" data-filter="low">低严重度</button>
      <select id="module-filter" aria-label="按检测模块筛选">${modulesOptionHtml}</select>
      <input id="search-input" type="search" placeholder="搜索关键词 / 原句片段" aria-label="搜索问题">
      <span class="muted small" id="issue-count"></span>
    </div>
    <div id="issue-list">${issuesAll.length ? issueCards : '<p class="muted">未检测到问题。</p>'}</div>
  </section>

  ${paragraphs.length ? `<section class="panel">
    <h2>段落级变化概览</h2>
    <div style="overflow-x:auto"><table>
      <thead><tr><th class="num">段落</th><th>变化类型</th><th class="num">相似度</th><th class="num">增/删词块</th><th>原稿预览</th><th>润色稿预览</th></tr></thead>
      <tbody>${paraRows}</tbody>
    </table></div>
  </section>` : ''}

  ${diffSection}

  ${compare ? `<section class="panel">
    <h2>公式隔离核对（公式不参与文字改写）</h2>
    <div class="cards" style="grid-template-columns:repeat(auto-fit,minmax(240px,1fr))">
      <div class="card" style="box-shadow:none;border:1px solid var(--line)"><b>保持不变</b>（${formulas.unchanged} 处）<div class="muted small">公式集合中数量与文本均一致的公式。</div></div>
      <div class="card" style="box-shadow:none;border:1px solid var(--line)"><b style="color:#c93b3b">在润色稿中丢失</b>（${formulas.lost.length} 处）${formulas.lost.map(item => `<pre class="formula">${escapeHtml(item)}</pre>`).join('') || '<div class="muted small">无</div>'}</div>
      <div class="card" style="box-shadow:none;border:1px solid var(--line)"><b style="color:#b46900">润色稿新增</b>（${formulas.added.length} 处）${formulas.added.map(item => `<pre class="formula">${escapeHtml(item)}</pre>`).join('') || '<div class="muted small">无</div>'}</div>
    </div>
  </section>` : ''}

  ${compare && hasFullText ? `<section class="panel">
    <details class="fulltext"><summary><b>查看原文 / 润色稿全文并排对照</b>（点击展开）</summary>
      <div class="grid-2" style="margin-top:10px"><pre>${escapeHtml(options.before)}</pre><pre>${escapeHtml(options.after)}</pre></div>
    </details>
  </section>` : ''}

  <section class="panel">
    <h2>判定规则说明</h2>
    <ul class="muted small">${notes.map(note => `<li>${escapeHtml(note)}</li>`).join('')}
      <li>阻断项来源：原文事实核对（数值增删/丢失、引文、主张强度）与段落守卫（公式漂移、假设句被改、保护短语丢失、禁用词、内容保留率低于下限）。</li>
      <li>「润色新引入」判定：同模块同规则、同一原文片段的问题若在原稿检测结果中已存在，则计为「原稿已有」；其余计为「润色新引入」。</li>
    </ul>
  </section>

  <div class="footer">dsh-paper-polish · polish_verify · 本地确定性二次验证报告</div>
</div>
<script type="application/json" id="verify-md-data">${mdJson}</script>
<script>
(function () {
  var originFilter = 'all';
  var sevFilter = 'all';
  var modFilter = 'all';
  var query = '';
  var cards = Array.prototype.slice.call(document.querySelectorAll('#issue-list .issue'));
  var countEl = document.getElementById('issue-count');
  function applyFilter() {
    var visible = 0;
    cards.forEach(function (el) {
      var ok = true;
      if (originFilter !== 'all' && el.getAttribute('data-origin') !== originFilter) ok = false;
      if (sevFilter !== 'all' && el.getAttribute('data-severity') !== sevFilter) ok = false;
      if (modFilter !== 'all' && el.getAttribute('data-module') !== modFilter) ok = false;
      if (query !== '' && el.getAttribute('data-search').indexOf(query) === -1) ok = false;
      el.style.display = ok ? '' : 'none';
      if (ok) visible += 1;
    });
    if (countEl) countEl.textContent = '显示 ' + visible + ' / ' + cards.length + ' 条';
  }
  var buttons = Array.prototype.slice.call(document.querySelectorAll('.filters button[data-filter]'));
  buttons.forEach(function (btn) {
    btn.addEventListener('click', function () {
      buttons.forEach(function (b) { b.className = ''; });
      btn.className = 'active';
      var f = btn.getAttribute('data-filter');
      originFilter = 'all'; sevFilter = 'all';
      if (f === 'introduced') originFilter = 'introduced';
      else if (f === 'high' || f === 'medium' || f === 'low') sevFilter = f;
      applyFilter();
    });
  });
  var modSel = document.getElementById('module-filter');
  if (modSel) modSel.addEventListener('change', function () { modFilter = modSel.value; applyFilter(); });
  var searchInput = document.getElementById('search-input');
  if (searchInput) searchInput.addEventListener('input', function () { query = searchInput.value.toLowerCase(); applyFilter(); });
  var copyBtn = document.getElementById('copy-md');
  if (copyBtn) copyBtn.addEventListener('click', function () {
    var dataEl = document.getElementById('verify-md-data');
    var text = '';
    try { text = JSON.parse(dataEl ? dataEl.textContent : '""'); } catch (e) { text = ''; }
    var tip = document.getElementById('copy-tip');
    function done() { if (tip) tip.textContent = '已复制 Markdown 报告到剪贴板'; }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, function () { window.prompt('复制以下内容：', text); });
    } else {
      window.prompt('复制以下内容：', text);
    }
  });
})();
</script>
</body>
</html>`
}

/**
 * Render a Markdown version of the same report (for sharing / archiving).
 * @param {object} report - verifyRevision output.
 * @param {{ limitIssues?: number }} [options] - max issues to include.
 * @returns {string} Markdown text.
 */
export function renderVerifyMarkdown(report, options = {}) {
  const r = report && typeof report === 'object' ? report : {}
  const compare = r.mode === 'compare'
  const m = r.metrics ?? {}
  const lines = []
  lines.push(`# 润色二次验证报告（${String(r.verdict ?? 'warn').toUpperCase()}）`, '')
  lines.push(`> ${mdCell(r.summary ?? '')}`, '')
  lines.push(`- 模式：${compare ? '原稿 vs 润色稿（保真 + 质量对比）' : '单稿深度检测'} · 格式 ${mdCell(r.format ?? 'txt')}${r.strict ? ' · strict' : ''}`)
  if (compare) {
    lines.push(`- 综合质量分：${m.scoreBefore} → ${m.scoreAfter}（${m.scoreDelta >= 0 ? '+' : ''}${m.scoreDelta}）`)
    lines.push(`- 内容保留率 ${Math.round((m.retention ?? 0) * 100)}% · 改动比 ${Math.round((m.changeRatio ?? 0) * 100)}% · 公式不变 ${m.formulaUnchanged} / 丢失 ${m.formulaLost} / 新增 ${m.formulaAdded}`)
    lines.push(`- 润色新引入问题：${m.introducedHigh + m.introducedMedium + m.introducedLow}（高 ${m.introducedHigh} / 中 ${m.introducedMedium} / 低 ${m.introducedLow}）`)
  } else {
    lines.push(`- 单稿综合质量分：${m.scoreAfter}/100`)
  }
  lines.push('')
  const blockers = Array.isArray(r.blockers) ? r.blockers : []
  const warnings = Array.isArray(r.warnings) ? r.warnings : []
  if (blockers.length) {
    lines.push('## 阻断项', '')
    for (const row of blockers) lines.push(`- **[${mdCell(row.source)}] ${mdCell(row.code)}**：${mdCell(row.detail)}${row.fix ? `（建议：${mdCell(row.fix)}）` : ''}`)
    lines.push('')
  }
  if (warnings.length) {
    lines.push('## 告警项', '')
    for (const row of warnings) lines.push(`- **[${mdCell(row.source)}] ${mdCell(row.code)}**：${mdCell(row.detail)}${row.fix ? `（建议：${mdCell(row.fix)}）` : ''}`)
    lines.push('')
  }
  const modules = Array.isArray(r.modules) ? r.modules : []
  if (modules.length) {
    lines.push('## 检测模块对比（分数统一为 0-100，越高越好）', '')
    lines.push(compare ? '| 模块 | 原稿分 | 润色分 | 变化 | 趋势 | 判定 |' : '| 模块 | 得分 | 判定 |')
    lines.push(compare ? '|---|---:|---:|---:|---|---|' : '|---|---:|---|')
    for (const row of modules) {
      const statusLabel = (STATUS_LABEL[row.status] ?? ['—'])[0]
      lines.push(compare
        ? `| ${mdCell(row.label)} | ${row.scoreBefore} | ${row.scoreAfter} | ${row.delta >= 0 ? '+' : ''}${row.delta} | ${statusLabel} | ${mdCell(row.verdictAfter)} |`
        : `| ${mdCell(row.label)} | ${row.scoreAfter} | ${mdCell(row.verdictAfter)} |`)
    }
    lines.push('')
  }
  const issues = Array.isArray(r.allIssues) ? r.allIssues : (Array.isArray(r.issues) ? r.issues : [])
  const limit = Number.isFinite(Number(options.limitIssues)) && Number(options.limitIssues) >= 0 ? Number(options.limitIssues) : 60
  if (issues.length) {
    lines.push(`## 问题清单（前 ${Math.min(issues.length, limit)} 条 / 共 ${r.issuesTotal ?? issues.length} 条）`, '')
    lines.push('| 严重度 | 来源 | 模块 | 规则 | 行 | 说明 | 建议 | 原文片段 |')
    lines.push('|---|---|---|---|---:|---|---|---|')
    for (const row of issues.slice(0, limit)) {
      const originLabel = (ORIGIN_LABEL[row.origin] ?? ['—'])[0]
      lines.push(`| ${SEV_LABEL[row.severity] ?? row.severity} | ${originLabel} | ${mdCell(row.module)} | ${mdCell(row.id)} | ${row.line || ''} | ${mdCell(row.message)} | ${mdCell(row.fix)} | ${mdCell(row.excerpt)} |`)
    }
    lines.push('')
  }
  const paragraphs = Array.isArray(r.paragraphs) ? r.paragraphs : []
  if (paragraphs.length) {
    lines.push('## 段落变化概览', '')
    lines.push('| 段落 | 变化类型 | 相似度 | 原稿预览 | 润色稿预览 |')
    lines.push('|---:|---|---:|---|---|')
    for (const row of paragraphs) lines.push(`| ${row.index} | ${CHANGE_LABEL[row.change] ?? row.change} | ${row.similarity} | ${mdCell(row.beforePreview)} | ${mdCell(row.afterPreview)} |`)
    lines.push('')
  }
  const notes = Array.isArray(r.notes) ? r.notes : []
  if (notes.length) {
    lines.push('## 说明', '')
    for (const note of notes) lines.push(`- ${mdCell(note)}`)
    lines.push('')
  }
  return lines.join('\n')
}
