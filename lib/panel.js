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
 * Build the panel document.
 * @param {{ title?: string, source?: string, meta?: object, blocks: Array<{ id: number, original: string, candidates: Array<{ route: string, text: string, verdict: string, score: number, retention: number, change: number, refined?: boolean, note?: string }> }> }} data - panel input.
 * @returns {string} a complete HTML document.
 */
export function renderPanel(data) {
  const title = data.title ?? '论文润色候选对照'
  const blocks = (data.blocks ?? []).map(block => ({
    id: block.id,
    original: String(block.original ?? ''),
    candidates: (block.candidates ?? []).slice(0, 6),
  }))
  const meta = Object.entries(data.meta ?? {})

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
</style>
</head>
<body>
<header>
<h1>${esc(title)}</h1>
<div class="sub">${data.source ? `来源 ${esc(data.source)} · ` : ''}${blocks.length} 段 · 逐块选择后把右下角指令发回对话即可</div>
${meta.length ? `<div class="sub">${meta.map(([key, value]) => `${esc(key)}: ${esc(value)}`).join(' · ')}</div>` : ''}
</header>
<main>
${blocks.map(block => `
<section class="block" data-id="${block.id}">
<h2>段 ${block.id}<span class="tag">${block.candidates.length} 个候选</span></h2>
<div class="cols">
<div class="orig">${esc(block.original)}</div>
<div class="cands">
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
function refresh(){
  var ids=Object.keys(picks).sort(function(a,b){return a-b});
  var status=document.getElementById('status');
  var box=document.getElementById('instruction');
  if(ids.length===0){status.textContent='尚未选择';box.value='';return}
  var lines=ids.map(function(id){
    var pick=picks[id];
    return pick.kind==='original'
      ? '段 '+id+'：保持原文不动'
      : '段 '+id+'：采用第 '+(pick.i+1)+' 个候选（'+pick.route+'）';
  });
  status.textContent='已选择 '+ids.length+' 段';
  box.value='请按以下决定合并最终稿，其余保持你已给出的最佳版本：\n'+lines.join('\n');
}
function clearMarks(block){
  var sec=document.querySelector('.block[data-id="'+block+'"]');
  if(!sec)return;
  Array.prototype.forEach.call(sec.querySelectorAll('.cand'),function(el){el.classList.remove('chosen')});
  Array.prototype.forEach.call(sec.querySelectorAll('button'),function(el){el.classList.remove('on')});
}
document.addEventListener('click',function(ev){
  var btn=ev.target.closest?ev.target.closest('button'):null;
  if(!btn)return;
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
          ...(row.refined ? { refined: true } : {}),
          ...(row.unresolved?.length ? { note: row.unresolved.join(' / ') } : {}),
        })),
    })),
  }
}
