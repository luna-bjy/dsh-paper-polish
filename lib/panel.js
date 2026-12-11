/**
 * Self-contained decision panel: renders rewrite candidates as a block-by-block
 * adopt/keep comparison page the user can open locally, so multi-candidate output
 * becomes a decision instead of a wall of text. No external assets, no tracking.
 * @module
 */

/** Escape for HTML text nodes. */
function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

/** Escape for an attribute value. */
function attr(value) {
  return esc(value).replace(/\n/g, ' ')
}

/**
 * A fact token: a number, a percentage, a unit-qualified measure, or a citation
 * marker. These are the things a rewrite may never move silently, so the panel
 * highlights them in every before/after pair instead of trusting the reader to
 * scan prose for a changed digit.
 */
const FACT_RE = /(\\cite[a-zA-Z]*\{[^}]*\}|\\ref\{[^}]*\}|\\label\{[^}]*\}|\[\d+(?:[,\-–]\s*\d+)*\]|\d+(?:[.,]\d+)?\s*(?:%|pp|个百分点|倍|万|亿|kpc|MPa|kPa|mol|mmol|kg|mg|mL|ml|mm|cm|km|nm|μm|us|ms|°C|K|s(?![a-zA-Z])|m(?![a-zA-Z])|g(?![a-zA-Z]))|\d+(?:[.,]\d+)?)/g

/** Escape text, then wrap every fact token so a changed number is impossible to miss. */
function factHtml(value) {
  return esc(value).replace(FACT_RE, '<mark class="fact">$1</mark>')
}

/**
 * Render the citation-support matrix: one row per strong claim, one column per
 * citation key. An uncovered claim is the whole point of the view — a claim that
 * reads confidently but has nothing behind it is what a reviewer marks down.
 * @param {{ claims?: Array<{ id: number, text: string, line?: number, keys?: string[], covered?: boolean, section?: string }>, keys?: string[] }} coverage
 * @returns {string} an HTML section, or the guidance block when there is no data.
 */
function renderClaimMatrix(coverage) {
  const claims = (coverage?.claims ?? []).slice(0, 60)
  const keys = (coverage?.keys ?? [...new Set(claims.flatMap(row => row.keys ?? []))]).slice(0, 24)
  if (claims.length === 0) {
    return `<section class="card"><h2>引用支撑矩阵</h2><p class="hint">没有可展示的矩阵：正文里还没找到带强断词的引用句。跑 <code>polish_bib action=claims</code>（传 tex 与 bib）后把结果传进来。</p></section>`
  }
  const gaps = claims.filter(row => (row.keys ?? []).length === 0).length
  return `<section class="card"><h2>引用支撑矩阵<span class="tag">${claims.length} 条主张 · ${keys.length} 个键 · 缺口 ${gaps}</span></h2>
<div class="matrixwrap" tabindex="0" role="region" aria-label="强主张与引用键的覆盖矩阵，缺口行高亮">
<table class="matrix"><thead><tr><th scope="col">主张</th>${keys.map(key => `<th scope="col" title="${attr(key)}">${esc(key.length > 14 ? `${key.slice(0, 13)}…` : key)}</th>`).join('')}<th scope="col">判定</th></tr></thead>
<tbody>
${claims.map((row, i) => {
  const hit = new Set(row.keys ?? [])
  const covered = hit.size > 0
  return `<tr class="${covered ? '' : 'gap'}"><th scope="row" title="${attr(row.text)}"><span class="qid">#${attr(row.id ?? i + 1)}</span>${row.line ? `<span class="tag">L${attr(row.line)}</span>` : ''}${esc(String(row.text ?? '').slice(0, 90))}</th>${keys.map(key => `<td class="${hit.has(key) ? 'yes' : 'no'}" aria-label="${attr(`${covered ? '有' : '无'}支撑`)}">${hit.has(key) ? '●' : '·'}</td>`).join('')}<td>${covered ? '<span class="v-pass">有支撑</span>' : '<span class="v-bad">无引用</span>'}</td></tr>`
}).join('')}
</tbody></table></div>
${coverage?.omitted ? `<p class="hint">另有 ${attr(coverage.omitted)} 条主张未列出（面板只渲染前 60 条，完整数据看工具返回）。</p>` : ''}
</section>`
}

/**
 * Author-voice card: the profile this rewrite was measured against, so a higher
 * score that sounds like somebody else is visible rather than silently adopted.
 * @param {{ samples?: number, confidence?: string, habits?: Array<{ text: string, basis?: string, confidence?: string }>, missing?: boolean }} voice
 * @returns {string} an HTML section.
 */
function renderVoiceCard(voice) {
  if (!voice || voice.missing || (voice.samples ?? 0) === 0) {
    return `<section class="card"><h2>作者声音画像</h2><p class="hint">尚未建立画像。跑 <code>polish_voice action=refresh</code> 采样你的稿件，之后每次改写都会测「离本人多远」；采纳/否决的改动会自动回流成偏好。</p></section>`
  }
  const habits = (voice.habits ?? []).slice(0, 12)
  return `<section class="card"><h2>作者声音画像<span class="tag">样本 ${attr(voice.samples ?? 0)} · 置信 ${attr(voice.confidence ?? 'low')}</span></h2>
${habits.length === 0 ? '<p class="hint">样本还太少，暂不产出稳定习惯。</p>' : `<ul class="habits">${habits.map(row => `<li>${esc(row.text)}${row.basis ? `<span class="hint"> · 依据 ${esc(row.basis)}</span>` : ''}${row.confidence === 'low' ? '<span class="tag">低置信</span>' : ''}</li>`).join('')}</ul>`}
${voice.distance !== undefined ? `<p class="hint">本次改写距作者声音 <strong>${attr(voice.distance)}</strong>${voice.kept ? '（判定为保持本人风格）' : ''}。</p>` : ''}
</section>`
}

/**
 * Grouped changelog: rows that share a kind are collapsed behind one control, so
 * twenty edits are two clicks instead of twenty. Individual veto checkboxes stay
 * exactly as before — a group action is a convenience, never a lock-in.
 */
function renderChangesGrouped(changes, block, candidate) {
  const order = []
  const buckets = new Map()
  for (const [i, row] of changes.entries()) {
    const key = String(row.group ?? row.kind ?? row.id ?? 'other')
    if (!buckets.has(key)) { buckets.set(key, []); order.push(key) }
    buckets.get(key).push([i, row])
  }
  return order.map((key) => {
    const rows = buckets.get(key)
    const label = String(rows[0][1].label ?? key)
    const risky = rows.some(([, row]) => row.fact === true)
    return `<details class="group" open data-group="${attr(key)}"><summary>${esc(label)} <span class="tag">${rows.length} 条</span>${risky ? '<span class="tag factwarn">含数字/引用</span>' : ''}</summary>
<div class="gtools"><button type="button" data-act="group-veto" data-block="${block}" data-cand="${candidate}" data-group="${attr(key)}">整组否决</button><button type="button" data-act="group-keep" data-block="${block}" data-cand="${candidate}" data-group="${attr(key)}">整组保留</button></div>
${rows.map(([i, row]) => {
  const seq = row.seq ?? i + 1
  const groupKey = `${block}:${candidate}:${key}`
  return `<div class="change" data-key="${attr(`${block}:${candidate}:${seq}`)}" data-gkey="${attr(groupKey)}">
<label><input type="checkbox" class="veto" data-block="${block}" data-cand="${candidate}" data-seq="${attr(seq)}" data-id="${attr(row.id)}" data-label="${attr(row.label)}" data-from="${attr(row.from)}">否决</label>
<span class="tag">#${attr(seq)} ${attr(row.id)}</span>
<div class="pair"><span class="from">${factHtml(row.from)}</span><span class="to">${factHtml(row.to)}</span></div>
<div class="why">${esc(row.why)}</div>
</div>`
}).join('')}
</details>`
}).join('')
}

/** Render the per-sentence changelog with one veto checkbox per row. */
function renderChanges(changes, block, candidate) {
  if (!Array.isArray(changes) || changes.length === 0) return ''
  if (changes.some(row => row && (row.group ?? row.kind) !== undefined)) return renderChangesGrouped(changes, block, candidate)

  return `<details class="changes" open><summary>逐句改动 ${changes.length} 条 · 勾选即否决</summary>
${changes.map((row, i) => {
  const seq = row.seq ?? i + 1
  const key = `${block}:${candidate}:${seq}`
  return `<div class="change" data-key="${attr(key)}">
<label><input type="checkbox" class="veto" data-block="${block}" data-cand="${candidate}" data-seq="${attr(seq)}" data-id="${attr(row.id)}" data-label="${attr(row.label)}" data-from="${attr(row.from)}">否决</label>
<span class="tag">#${attr(seq)} ${attr(row.id)} · ${attr(row.label)}</span>
<div class="pair"><span class="from">${esc(row.from)}</span><span class="to">${esc(row.to)}</span></div>
<div class="why">${esc(row.why)}</div>
</div>`
}).join('')}
</details>`
}

/**
 * Build the panel document.
 * @param {{ title?: string, source?: string, meta?: object, blocks: Array<{ id: number, original: string, candidates: Array<{ route: string, text: string, verdict: string, score: number, retention: number, change: number, refined?: boolean, note?: string }> }> }} data - panel input.
 * @returns {string} a complete HTML document.
 */
export function renderPanel(data) {
  const title = data.title ?? '论文润色候选对照'
  // Grouped rows are cheap to scan and expensive to lose, so they get a much
  // larger window than the flat changelog; the tool result always stays complete.
  const hasGroups = (data.blocks ?? []).some(block => (block.changes ?? []).some(row => row && (row.group ?? row.kind) !== undefined)
    || (block.candidates ?? []).some(cand => (cand?.changes ?? []).some(row => row && (row.group ?? row.kind) !== undefined)))
  const cap = hasGroups ? 80 : 12
  const blocks = (data.blocks ?? []).map(block => ({
    id: block.id,
    original: String(block.original ?? ''),
    changes: Array.isArray(block.changes) ? block.changes.slice(0, cap) : [],
    candidates: (block.candidates ?? []).slice(0, 6).map(candidate => ({
      ...candidate,
      changes: Array.isArray(candidate.changes) ? candidate.changes.slice(0, cap) : [],
    })),
  }))
  const meta = Object.entries(data.meta ?? {})
  const dryRun = data.dryRun ?? null
  const matrix = data.coverage ? renderClaimMatrix(data.coverage) : ''
  const voiceCard = data.voice ? renderVoiceCard(data.voice) : ''

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
:root{--bg:#f7f8fa;--fg:#1a1d24;--muted:#5b6473;--card:#fff;--line:#dfe3ea;--ok:#1c7d55;--warn:#b26a00;--bad:#b3261e;--pick:#2c5ccb}
@media (prefers-color-scheme:dark){:root{--bg:#14161a;--fg:#e8eaee;--muted:#9aa4b2;--card:#1c1f25;--line:#2b303a;--ok:#4ec99a;--warn:#e0a94a;--bad:#e57373;--pick:#7aa2ff}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.65 "Segoe UI",system-ui,-apple-system,"Microsoft YaHei",sans-serif}
header{padding:22px 24px 14px;border-bottom:1px solid var(--line);background:var(--card)}
h1{margin:0 0 6px;font-size:20px}
.sub{color:var(--muted);font-size:13px}
main{max-width:1180px;margin:0 auto;padding:18px 20px 60px}
.block{background:var(--card);border:1px solid var(--line);border-radius:10px;margin:0 0 18px;overflow:hidden}
.block>h2{margin:0;padding:11px 16px;font-size:15px;border-bottom:1px solid var(--line);display:flex;gap:10px;align-items:baseline;flex-wrap:wrap}
.tag{font-size:11px;padding:2px 7px;border-radius:999px;border:1px solid var(--line);color:var(--muted)}
.cols{display:grid;grid-template-columns:1fr;gap:0}
@media(min-width:900px){.cols{grid-template-columns:minmax(240px,1fr) 2fr}}
.orig{padding:14px 16px;background:color-mix(in srgb,var(--bg) 70%,transparent);border-right:1px solid var(--line);white-space:pre-wrap;font-size:14px;color:var(--muted)}
.cands{padding:10px 14px}
.cand{border:1px solid var(--line);border-radius:8px;padding:10px 12px;margin:0 0 10px}
.cand.chosen{border-color:var(--pick);box-shadow:0 0 0 1px var(--pick) inset}
.cand header{background:none;border:0;padding:0 0 6px;display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:12px;color:var(--muted)}
.cand .txt{white-space:pre-wrap;font-size:14px}
.v-pass{color:var(--ok);font-weight:600}.v-warn{color:var(--warn);font-weight:600}.v-fail{color:var(--bad);font-weight:600}
button{font:inherit;font-size:12px;padding:4px 10px;border-radius:6px;border:1px solid var(--line);background:var(--bg);color:var(--fg);cursor:pointer}
button:hover{border-color:var(--pick);color:var(--pick)}
button:focus-visible{outline:2px solid var(--pick);outline-offset:1px}
button.on{background:var(--pick);color:#fff;border-color:var(--pick)}
.origbtn.on{background:var(--muted);color:#fff}
footer{position:sticky;bottom:0;background:var(--card);border-top:1px solid var(--line);padding:12px 16px;display:flex;gap:10px;align-items:center;flex-wrap:wrap}
textarea{flex:1;min-height:64px;font:13px/1.5 ui-monospace,Consolas,monospace;background:var(--bg);color:var(--fg);border:1px solid var(--line);border-radius:8px;padding:8px}
.hint{color:var(--muted);font-size:12px}
.changes{margin-top:8px;border-top:1px dashed var(--line);padding-top:6px}
.changes summary{cursor:pointer;font-size:12px;color:var(--muted)}
.change{padding:6px 8px;margin:6px 0;border:1px solid var(--line);border-radius:6px;font-size:12px;background:color-mix(in srgb,var(--bg) 40%,transparent)}
.change.vetoed{opacity:.55;text-decoration:line-through}
.change label{cursor:pointer;color:var(--bad)}
.change .pair{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:4px}
.change .from,.change .to{white-space:pre-wrap;word-break:break-word}
.change .from{color:var(--muted)}
.change .why{color:var(--muted);margin-top:3px}
mark.fact{background:color-mix(in srgb,var(--pick) 18%,transparent);color:inherit;padding:0 2px;border-radius:3px;font-weight:600}
.group{margin:8px 0;border:1px solid var(--line);border-radius:8px;padding:0 10px 6px;background:color-mix(in srgb,var(--bg) 45%,transparent)}
.group>summary{cursor:pointer;font-size:12px;color:var(--muted);padding:7px 0;display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.gtools{display:flex;gap:6px;margin:0 0 8px}
.factwarn{border-color:var(--warn);color:var(--warn)}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:12px 16px;margin:0 0 18px}
.card>h2{margin:0 0 10px;font-size:15px;display:flex;gap:10px;align-items:baseline;flex-wrap:wrap}
.matrixwrap{overflow:auto;max-height:420px;border:1px solid var(--line);border-radius:8px}
.matrix{border-collapse:collapse;width:100%;font-size:12px}
.matrix th,.matrix td{border-bottom:1px solid var(--line);padding:5px 8px;text-align:center}
.matrix thead th{position:sticky;top:0;background:var(--card);z-index:1;white-space:nowrap}
.matrix tbody th{text-align:left;font-weight:400;max-width:360px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.matrix td.yes{color:var(--ok);font-weight:700}
.matrix td.no{color:var(--muted)}
.matrix tr.gap{background:color-mix(in srgb,var(--bad) 9%,transparent)}
.qid{color:var(--muted);margin-right:6px}
.habits{margin:0;padding-left:20px;font-size:13px}
.habits li{margin:3px 0}
.dry{display:flex;gap:14px;flex-wrap:wrap;align-items:baseline;font-size:13px;margin:0 0 4px}
.dry b{font-size:16px}
.dry .adopt{color:var(--ok)}.dry .skip{color:var(--warn)}
</style>
</head>
<body>
<header>
<h1>${esc(title)}</h1>
<div class="sub">${data.source ? `来源 ${esc(data.source)} · ` : ''}${blocks.length} 段 · 逐块选择后把右下角指令发回对话即可</div>
${meta.length ? `<div class="sub">${meta.map(([key, value]) => `${esc(key)}: ${esc(value)}`).join(' · ')}</div>` : ''}
</header>
<main>
${dryRun ? `<section class="card"><h2>批量采纳预览<span class="tag">dry-run · 未写入</span></h2><div class="dry"><span class="adopt">将采纳 <b>${attr(dryRun.adopted ?? 0)}</b> 条</span><span class="skip">跳过 <b>${attr(dryRun.skipped ?? 0)}</b> 条</span>${(dryRun.groups ?? []).length ? `<span>分组 ${(dryRun.groups ?? []).map(group => `${esc(group.label)}×${attr(group.count)}`).join(' · ')}</span>` : ''}</div>${dryRun.note ? `<p class="hint">${esc(dryRun.note)}</p>` : ''}</section>` : ''}
${matrix}
${voiceCard}
${blocks.map(block => `
<section class="block" data-id="${block.id}">
<h2>段 ${block.id}<span class="tag">${block.candidates.length} 个候选</span></h2>
<div class="cols">
<div class="orig">${esc(block.original)}</div>
<div class="cands">
${renderChanges(block.changes, block.id, -1)}
<button type="button" class="origbtn" data-act="original" data-block="${block.id}">保留原文</button>
${block.candidates.map((cand, i) => `
<article class="cand" data-cand="${i}">
<header>
<span>${esc(cand.route)}</span>
<span class="v-${attr(cand.verdict)}">${esc(cand.verdict)}</span>
<span>score ${Number(cand.score) || 0}</span>
<span>retention ${Math.round((Number(cand.retention) || 0) * 100)}%</span>
<span>change ${Math.round((Number(cand.change) || 0) * 100)}%</span>
${cand.refined ? '<span>已修一轮</span>' : ''}
${cand.note ? `<span>${attr(cand.note)}</span>` : ''}
<button type="button" data-act="pick" data-block="${block.id}" data-cand="${i}">采纳</button>
</header>
<div class="txt">${esc(cand.text)}</div>
${renderChanges(cand.changes, block.id, i)}
</article>`).join('')}
</div>
</div>
</section>`).join('')}
<footer>
<div class="hint" id="status">尚未选择</div>
<textarea id="instruction" readonly placeholder="选择后这里会生成可直接发回对话的指令"></textarea>
<button type="button" id="copy">复制指令</button>
</footer>
<script>
(function(){
"use strict";
var picks={};
var vetoes={};
function refresh(){
  var ids=Object.keys(picks).sort(function(a,b){return a-b});
  var vetoKeys=Object.keys(vetoes).sort();
  var status=document.getElementById('status');
  var box=document.getElementById('instruction');
  if(ids.length===0&&vetoKeys.length===0){status.textContent='尚未选择';box.value='';return}
  var lines=ids.map(function(id){
    var pick=picks[id];
    return pick.kind==='original'
      ? '段 '+id+'：保持原文不动'
      : '段 '+id+'：采用第 '+(pick.i+1)+' 个候选（'+pick.route+'）';
  });
  var vetoLines=vetoKeys.map(function(key){
    var v=vetoes[key];
    var where=v.cand<0 ? '段 '+v.block : '段 '+v.block+' 候选 '+(v.cand+1);
    return '否决'+where+'的改动 #'+v.seq+'（'+v.id+'）：'+v.from+' → 保持改前文字';
  });
  status.textContent='已选择 '+ids.length+' 段'+(vetoKeys.length?' · 否决 '+vetoKeys.length+' 条改动':'');
  box.value='请按以下决定合并最终稿，其余保持你已给出的最佳版本：\\n'+lines.concat(vetoLines).join('\\n');
}
document.addEventListener('change',function(ev){
  var el=ev.target;
  if(!el.classList||!el.classList.contains('veto'))return;
  var key=el.dataset.block+':'+el.dataset.cand+':'+el.dataset.seq;
  if(el.checked)vetoes[key]={block:Number(el.dataset.block),cand:Number(el.dataset.cand),seq:el.dataset.seq,id:el.dataset.id,from:el.dataset.from};
  else delete vetoes[key];
  var row=el.closest('.change');
  if(row)row.classList.toggle('vetoed',el.checked);
  refresh();
});
function clearMarks(block){
  var sec=document.querySelector('.block[data-id="'+block+'"]');
  if(!sec)return;
  Array.prototype.forEach.call(sec.querySelectorAll('.cand'),function(el){el.classList.remove('chosen')});
  Array.prototype.forEach.call(sec.querySelectorAll('button'),function(el){el.classList.remove('on')});
}
document.addEventListener('click',function(ev){
  var btn=ev.target.closest?ev.target.closest('button'):null;
  if(!btn)return;
  var act=btn.dataset.act;
  if(act==='group-veto'||act==='group-keep'){
    var want=act==='group-veto';
    var selector='.change[data-gkey="'+btn.dataset.block+':'+btn.dataset.cand+':'+btn.dataset.group+'"] input.veto';
    Array.prototype.forEach.call(document.querySelectorAll(selector),function(cb){
      if(cb.checked===want)return;
      cb.checked=want;
      var key=cb.dataset.block+':'+cb.dataset.cand+':'+cb.dataset.seq;
      if(want){
        vetoes[key]={block:Number(cb.dataset.block),cand:Number(cb.dataset.cand),seq:cb.dataset.seq,id:cb.dataset.id,from:cb.dataset.from};
      }else{
        delete vetoes[key];
      }
      var row=cb.closest('.change');
      if(row)row.classList.toggle('vetoed',want);
    });
    refresh();
    return;
  }
  var block=Number(btn.dataset.block);
  clearMarks(block);
  if(btn.dataset.act==='original'){
    picks[block]={kind:'original'};
    btn.classList.add('on');
  }else{
    var i=Number(btn.dataset.cand);
    var sec=document.querySelector('.block[data-id="'+block+'"]');
    var card=sec?sec.querySelector('.cand[data-cand="'+i+'"]'):null;
    if(card)card.classList.add('chosen');
    btn.classList.add('on');
    var routeEl=card?card.querySelector('header span'):null;
    picks[block]={kind:'pick',i:i,route:routeEl?routeEl.textContent:''};
  }
  refresh();
});
document.getElementById('copy').addEventListener('click',async function(){
  var box=document.getElementById('instruction');
  try{await navigator.clipboard.writeText(box.value);document.getElementById('status').textContent='已复制到剪贴板'}
  catch(e){box.select();document.getElementById('status').textContent='复制失败，请手动选中'}
});
refresh();
}());
</script>
</body>
</html>`
}

/**
 * Build panel data from a `polish_rewrite` result and its chunk list.
 * @param {string[]} chunks - the source blocks in order.
 * @param {object} result - a cloudRewrite result.
 * @param {object} candidateText - map of `${route}#${block}` to revised text.
 * @returns {object} panel input.
 */
export function panelFromRewrite(chunks, result, candidateText) {
  return {
    meta: {
      routes: (result.routes ?? []).join(', '),
      guard: result.guard?.verdict ?? '-',
      status: result.status,
      facts: result.facts ?? '',
    },
    blocks: chunks.map((chunk, index) => ({
      id: index + 1,
      original: chunk,
      candidates: (result.candidates ?? [])
        .filter(row => row.block === index + 1 && candidateText[`${row.route}#${row.block}`] !== undefined)
        .map(row => ({
          route: row.route,
          text: candidateText[`${row.route}#${row.block}`],
          verdict: row.verdict,
          score: row.score,
          retention: row.retention,
          change: row.change,
          changes: row.changes ?? [],
          ...(row.refined ? { refined: true } : {}),
          ...(row.unresolved?.length ? { note: row.unresolved.join(' / ') } : {}),
        })),
    })),
  }
}

/**
 * Does this edit touch a fact (number, percentage, unit, citation key)? Used only
 * to raise a visual warning in the panel — the text guard is what decides.
 * @param {string} from - original span.
 * @param {string} to - replacement span.
 * @returns {boolean} true when the two sides disagree on any fact token.
 */
function factDelta(from, to) {
  const grab = value => String(value ?? '').match(FACT_RE) ?? []
  const a = grab(from)
  const b = grab(to)
  return a.join('|') !== b.join('|')
}

/**
 * Build panel data for a structured-patch set: rows carry a `group` so the panel
 * can adopt or drop a whole class of edits at once, plus a dry-run summary and the
 * coverage/voice context the reviewer needs to decide.
 * @param {string} text - original manuscript text.
 * @param {{ patches?: object[], applied?: object[], skipped?: object[] }} result - patch rows (either freshly planned or already applied, the panel only displays).
 * @param {{ title?: string, coverage?: object, voice?: object, dryRun?: object, meta?: object }} [extras] - optional context blocks.
 * @returns {object} panel input.
 */
export function panelFromPatches(text, result, extras = {}) {
  // Two row shapes arrive here: structured patches ({original, replacement, kind}) and
  // a changelog row from deGpt/deai ({from, to, label}). Accept both so the grouped
  // panel is one component instead of two.
  const rows = (result?.patches ?? result?.applied ?? result?.changes ?? []).map((row, i) => {
    const original = String(row.original ?? row.from ?? '')
    const replacement = String(row.replacement ?? row.to ?? '')
    return {
      seq: row.seq ?? i + 1,
      id: String(row.id ?? `p${i + 1}`),
      label: String(row.kind ?? row.label ?? row.tell ?? 'edit'),
      group: String(row.group ?? row.kind ?? row.tell ?? row.label ?? 'edit'),
      from: original,
      to: replacement,
      why: String(row.why ?? row.reason ?? ''),
      ...(factDelta(original, replacement) ? { fact: true } : {}),
    }
  })
  const skipped = (result?.skipped ?? []).map((row, i) => ({
    seq: rows.length + i + 1,
    id: String(row.id ?? `s${i + 1}`),
    label: String(row.reason ?? 'skipped'),
    group: 'skipped',
    from: '',
    to: '',
    why: String(row.reason ?? ''),
    why: String(row.reason ?? ''),
  }))
  return {
    title: extras.title ?? '结构化改动批量采纳',
    meta: extras.meta ?? {},
    ...(extras.coverage ? { coverage: extras.coverage } : {}),
    ...(extras.voice ? { voice: extras.voice } : {}),
    ...(extras.dryRun ? { dryRun: extras.dryRun } : {}),
    blocks: [{
      id: 1,
      original: String(text ?? ''),
      candidates: [],
      changes: rows.concat(skipped),
    }],
  }
}

/**
 * Build panel data for a deterministic deGpt repair: one block whose changelog
 * rows can be vetoed individually.
 * @param {string} text - original manuscript span.
 * @param {object} result - a `deGpt` result carrying `changes[]`.
 * @returns {object} panel input.
 */
export function panelFromDeGpt(text, result) {
  return {
    title: 'deGpt 逐句改动否决',
    meta: {
      句式分: `${result.scoreBefore ?? '-'} → ${result.scoreAfter ?? '-'}`,
      改动: (result.changes ?? []).length,
      跳过: (result.skipped ?? []).length,
    },
    blocks: [{
      id: 1,
      original: String(text ?? ''),
      candidates: [],
      changes: result.changes ?? [],
    }],
  }
}
