/**
 * Client half of dsh-paper-polish: a configuration panel on the bundle's own
 * Plugin Manager page (slot `plugins.row.config`, key `<package>#<row>`).
 *
 * Plain JavaScript + React.createElement (no JSX, no build step). React comes
 * from the browser module table. Data comes from this plugin's Host route, which
 * only reports status; nothing here writes manuscript content.
 */
window.__ModuleLoader__.load({
  id: 'dsh-paper-polish',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const ROW_KEY = 'dsh-paper-polish#paper-polish'
    const API = '/paper-polish/api'

    const card = {
      border: '1px solid var(--dsw-alias-border, rgba(128,128,128,.28))',
      borderRadius: 10,
      padding: '10px 12px',
      marginBottom: 10,
      background: 'var(--dsw-alias-surface, rgba(128,128,128,.05))',
    }
    const label = { fontSize: 12, opacity: .68, marginRight: 6 }
    const chip = {
      display: 'inline-block',
      fontSize: 12,
      padding: '1px 7px',
      margin: '2px 6px 2px 0',
      borderRadius: 999,
      border: '1px solid var(--dsw-alias-border, rgba(128,128,128,.28))',
    }
    const btn = {
      fontSize: 12,
      padding: '3px 10px',
      marginRight: 8,
      borderRadius: 6,
      border: '1px solid var(--dsw-alias-border, rgba(128,128,128,.32))',
      background: 'transparent',
      color: 'inherit',
      cursor: 'pointer',
    }
    const table = { width: '100%', borderCollapse: 'collapse', fontSize: 12 }
    const cell = { padding: '3px 6px', borderBottom: '1px solid var(--dsw-alias-border, rgba(128,128,128,.18))', textAlign: 'left' }

    const verdictColor = (value) => (value === 'pass' || value === 'ok'
      ? 'var(--dsw-alias-success, #1c7d55)'
      : value === 'warn' || value === 'partial'
        ? 'var(--dsw-alias-warning, #b26a00)'
        : value === 'fail' || value === 'error'
          ? 'var(--dsw-alias-danger, #b3261e)' : 'inherit')

    /** Editor for the workspace guard rules (locked phrases, banned words, floor). */
    function RulesCard({ data, onChange }) {
      const rules = data?.rules ?? { protectedPhrases: [], forbiddenKeywords: [] }
      const effective = data?.effective ?? {}
      const [phrase, setPhrase] = React.useState('')
      const [ban, setBan] = React.useState('')
      const [floor, setFloor] = React.useState(String(effective.minRetention ?? 0.55))
      const [busy, setBusy] = React.useState(false)
      const [msg, setMsg] = React.useState('')

      React.useEffect(() => { setFloor(String(effective.minRetention ?? 0.55)) }, [effective.minRetention])

      const submit = async (body) => {
        setBusy(true)
        setMsg('')
        try {
          const res = await fetch(`${API}/rules`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          })
          const json = await res.json()
          if (json.ok !== true) throw new Error(json.error ?? `rules ${res.status}`)
          setMsg('已写入工作区规则文件')
          await onChange()
        } catch (caught) {
          setMsg(String(caught?.message ?? caught))
        } finally {
          setBusy(false)
        }
      }

      const chipWithX = (value, kind) => h('span', { key: `${kind}:${value}`, style: chip },
        value,
        h('button', {
          type: 'button',
          style: { ...btn, margin: '0 0 0 6px', padding: '0 4px', border: 'none', background: 'transparent' },
          disabled: busy,
          title: `移除 ${value}`,
          onClick: () => submit({ drop: kind === 'phrase' ? { phrases: [value] } : { forbidden: [value] } }),
        }, '×'))

      const row = (value, setValue, placeholder, kind) => h('div', { style: { display: 'flex', gap: 6, marginTop: 6, flexWrap: 'wrap', alignItems: 'center' } },
        h('input', {
          style: { flex: '1 1 220px', fontSize: 12, padding: '4px 8px', borderRadius: 6, border: '1px solid var(--dsw-alias-border, rgba(128,128,128,.32))', background: 'transparent', color: 'inherit' },
          value, placeholder, disabled: busy,
          onChange: (ev) => setValue(ev.target.value),
          onKeyDown: (ev) => { if (ev.key === 'Enter' && value.trim().length > 1) { submit({ add: kind === 'phrase' ? { phrases: [value.trim()] } : { forbidden: [value.trim()] } }); setValue('') } },
        }),
        h('button', {
          type: 'button', style: btn, disabled: busy || value.trim().length < 2,
          onClick: () => { submit({ add: kind === 'phrase' ? { phrases: [value.trim()] } : { forbidden: [value.trim()] } }); setValue('') }
        }, '加入'))

      return h('div', { style: card },
        h('div', { style: { fontSize: 12, opacity: .7, marginBottom: 6 } },
          `自定义守卫规则 · ${data?.workspace ? `工作区 ${data.workspace}` : '本实例还没有工作区：先在对话里跑一次 polish_guard 或 polish_apply'}`),
        h('div', {},
          h('span', { style: label }, '锁定短语（必须逐字保留）'),
          (rules.protectedPhrases ?? []).length === 0 ? h('span', { style: label }, '（无）') : null,
          ...(rules.protectedPhrases ?? []).map(value => chipWithX(value, 'phrase'))),
        h('div', { style: { marginTop: 4 } },
          h('span', { style: label }, '禁用词（出现即拒绝）'),
          (rules.forbiddenKeywords ?? []).length === 0 ? h('span', { style: label }, '（无）') : null,
          ...(rules.forbiddenKeywords ?? []).map(value => chipWithX(value, 'ban'))),
        row(phrase, setPhrase, '模型名 / 数据集名 / 记号，回车即加入', 'phrase'),
        row(ban, setBan, '禁用的营销词或套话，回车即加入', 'ban'),
        h('div', { style: { display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap', alignItems: 'center' } },
          h('span', { style: label }, '保留率下限'),
          h('input', {
            type: 'number', min: '0.05', max: '1', step: '0.05', value: floor, disabled: busy, style: { width: 72, fontSize: 12, padding: '3px 6px', borderRadius: 6, border: '1px solid var(--dsw-alias-border, rgba(128,128,128,.32))', background: 'transparent', color: 'inherit' },
            onChange: (ev) => setFloor(ev.target.value),
          }),
          h('button', { type: 'button', style: btn, disabled: busy, onClick: () => submit({ set: { minRetention: Number(floor) } }) }, '保存阈值'),
          h('button', {
            type: 'button', style: btn, disabled: busy,
            onClick: () => submit({ set: { formulaIsolation: !(effective.formulaIsolation !== false) } }),
          }, effective.formulaIsolation === false ? '开启公式隔离' : '关闭公式隔离'),
          h('button', { type: 'button', style: btn, disabled: busy, onClick: () => submit({ reset: true }) }, '清空工作区规则')),
        h('div', { style: { fontSize: 12, opacity: .7, marginTop: 4 } },
          `实际生效：保留率 ≥ ${Math.round((effective.minRetention ?? 0) * 100)}% · 公式隔离 ${effective.formulaIsolation ? '开' : '关'} · 锁定 ${effective.protectedPhrases?.length ?? 0} 条 · 禁用 ${effective.forbiddenKeywords?.length ?? 0} 条`),
        msg ? h('div', { style: { fontSize: 12, marginTop: 4, color: msg.startsWith('已') ? verdictColor('pass') : verdictColor('fail') } }, msg) : null)
    }

    /** Audit board: the same measured object the Markdown report renders from. */
    function AuditBoard({ payload, onRefresh }) {
      const [busy, setBusy] = React.useState(false)
      const [note, setNote] = React.useState('')
      const data = payload?.report?.data ?? null
      const runningTask = (payload?.queue?.tasks ?? []).find(task => task.status === 'running')
      const [file, setFile] = React.useState('')

      React.useEffect(() => {
        const current = data?.source
        if (typeof current === 'string' && current.length > 0 && current !== '(未指定)') setFile(previous => (previous.length > 0 ? previous : current))
      }, [data?.source])

      const generate = async () => {
        setBusy(true)
        setNote('')
        try {
          const res = await fetch(`${API}/report`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ force: true, ...(file.trim().length > 0 ? { file: file.trim() } : {}) }),
          })
          const json = await res.json()
          if (json.ok !== true) throw new Error(json.error ?? `report ${res.status}`)
          setNote('已重新测量')
          await onRefresh()
        } catch (caught) {
          setNote(String(caught?.message ?? caught))
        } finally {
          setBusy(false)
        }
      }

      const track = { flex: '1 1 140px', height: 10, borderRadius: 6, overflow: 'hidden', background: 'var(--dsw-alias-surface-3, rgba(128,128,128,.18))', display: 'flex' }
      const fill = (pct, color) => h('div', { key: `${pct}:${color}`, style: { width: `${Math.max(0, Math.min(100, pct))}%`, background: color } })
      const row = (labelText, children, trailing) => h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', marginTop: 5, fontSize: 12 } },
        h('span', { style: { ...label, flex: '0 0 92px' } }, labelText),
        h('div', { style: { flex: '1 1 auto', display: 'flex', gap: 8, alignItems: 'center' } }, children),
        trailing ? h('span', { style: { flex: '0 0 auto', opacity: .75, fontVariantNumeric: 'tabular-nums' } }, trailing) : null)
      const kpi = (title, value, tone) => h('div', { key: title, style: { flex: '1 1 96px', padding: '6px 8px', borderRadius: 8, background: 'var(--dsw-alias-surface-3, rgba(128,128,128,.10))' } },
        h('div', { style: { fontSize: 11, opacity: .7 } }, title),
        h('div', { style: { fontSize: 17, fontWeight: 600, color: tone ?? 'inherit', fontVariantNumeric: 'tabular-nums' } }, value))

      return h('div', { style: card },
        h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', marginBottom: 6, flexWrap: 'wrap' } },
          h('span', { style: { fontSize: 12, opacity: .7 } }, '审计看板 · 与 polish_audit 报告同一份测量数据'),
          payload?.report?.live === true
            ? h('span', { style: { ...chip, color: verdictColor('warn') } }, '● 队列运行中 · 每 3 秒自动重测')
            : payload?.report?.fromCache === true
              ? h('span', { style: chip }, `回放 ${Math.round((payload.report.ageMs ?? 0) / 1000)} 秒前的测量`)
              : null,
          h('span', { style: { flex: '1 1 auto' } }),
          h('input', {
            style: { flex: '0 1 240px', fontSize: 12, padding: '3px 8px', borderRadius: 6, border: '1px solid var(--dsw-alias-border, rgba(128,128,128,.32))', background: 'transparent', color: 'inherit' },
            value: file, placeholder: '工作区内稿件路径，如 paper.tex', disabled: busy,
            title: '留空则使用最近一次工具读过的稿件',
            onChange: (ev) => setFile(ev.target.value),
            onKeyDown: (ev) => { if (ev.key === 'Enter') generate() },
          }),
          data ? h('span', { style: label }, `测量于 ${new Date(data.generatedAt).toLocaleTimeString()}`) : null,
          h('button', { type: 'button', style: btn, disabled: busy, onClick: () => generate() }, busy ? '测量中…' : (data ? '重新测量' : '生成看板'))),

        !payload?.workspace
          ? h('div', { style: { fontSize: 12, opacity: .7 } }, '还没有工作区：先在对话里跑一次 polish_pipeline、polish_apply 或 polish_audit。')
          : data === null
            ? h('div', { style: { fontSize: 12, opacity: .7 } }, '尚无看板数据。点「生成看板」会按当前工作区的计数器与最近稿件重新测量（不调用模型，不产生 token）。')
            : h('div', {},
              runningTask !== undefined
                ? h('div', { style: { marginBottom: 8, padding: '6px 8px', borderRadius: 8, background: 'var(--dsw-alias-surface-3, rgba(128,128,128,.10))' } },
                  h('div', { style: { display: 'flex', gap: 8, alignItems: 'baseline', fontSize: 12 } },
                    h('span', { style: { fontWeight: 600, color: verdictColor('warn') } }, '▶ 正在润色'),
                    h('span', { style: { opacity: .85, wordBreak: 'break-all' } }, runningTask.file),
                    h('span', { style: { flex: '1 1 auto' } }),
                    h('span', { style: { fontVariantNumeric: 'tabular-nums', opacity: .8 } },
                      runningTask.progress
                        ? `${runningTask.progress.processed}/${runningTask.progress.total} 段 · 改写 ${runningTask.progress.rewritten} · ⚑ ${runningTask.progress.flagged}`
                        : '分段中…')),
                  h('div', { style: { ...track, marginTop: 5 } },
                    fill(runningTask.progress && runningTask.progress.total > 0
                      ? (runningTask.progress.processed / runningTask.progress.total) * 100
                      : 3, verdictColor('warn'))))
                : null,
              h('div', { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } }, [
                kpi('模型调用', data.tokens.calls, data.tokens.calls === 0 ? verdictColor('warn') : undefined),
                kpi('tokens 合计', data.tokens.total),
                kpi('命中缓存', data.tokens.cached, data.tokens.cached > 0 ? verdictColor('pass') : undefined),
                kpi('改写段数', `${data.overview.rewritten}/${data.overview.units}`),
                kpi('待重写', data.overview.flagged, data.overview.flagged > 0 ? verdictColor('fail') : verdictColor('pass')),
                kpi('遗留待办', data.todos.length, data.todos.length > 0 ? verdictColor('warn') : verdictColor('pass')),
                ...(data.preflight?.verdict !== undefined && data.preflight.verdict !== '未检查'
                  ? [kpi('投稿准备度', `${data.preflight.score}/100`, verdictColor(data.preflight.verdict))]
                  : []),
              ]),

              h('div', { style: { marginTop: 10, fontSize: 12, fontWeight: 600 } }, '成本与缓存'),
              row('Token 构成',
                h('div', { style: track },
                  fill(data.tokens.total > 0 ? (data.tokens.in / data.tokens.total) * 100 : 0, 'var(--dsw-alias-info, #4c7dff)'),
                  fill(data.tokens.total > 0 ? (data.tokens.out / data.tokens.total) * 100 : 0, 'var(--dsw-alias-accent, #7a5cff)')),
                `${data.tokens.in} in / ${data.tokens.out} out`),
              row('缓存命中率',
                h('div', { style: track }, fill(data.cache.hitRate ?? 0, data.cache.hitRate === null ? 'transparent' : (data.cache.hitRate >= 30 ? verdictColor('pass') : verdictColor('warn')))),
                data.cache.hitRate === null ? '尚无查询' : `${data.cache.hitRate}%（${data.cache.hits}/${data.cache.lookups}）`),
              row('缓存占用', h('div', { style: track }, fill(data.cache.maxEntries > 0 ? (data.cache.entries / data.cache.maxEntries) * 100 : 0, 'var(--dsw-alias-info, #4c7dff)')),
                `${data.cache.entries}/${data.cache.maxEntries} 条 · ${(data.cache.bytes / 1024).toFixed(1)} KB · 逐出 ${data.cache.evicted}`),
              data.cache.top.length > 0
                ? h('div', { style: { fontSize: 11, opacity: .7, marginTop: 4 } }, `热点：${data.cache.top.map(row2 => `${row2.namespace}×${row2.hits}`).join(' · ')}`)
                : null,
              data.cache.lowHitRate
                ? h('div', { style: { fontSize: 11, marginTop: 4, color: verdictColor('warn') } }, '命中率偏低：polish_cache(action=prune) 清掉零命中条目，或让同一段落复用同一路由。')
                : null,

              h('div', { style: { marginTop: 10, fontSize: 12, fontWeight: 600 } }, '段落守卫'),
              row('判定分布', (() => {
                const total = data.guards.pass + data.guards.warn + data.guards.fail + data.guards.flagged || 1
                return h('div', { style: track },
                  fill((data.guards.pass / total) * 100, verdictColor('pass')),
                  fill((data.guards.warn / total) * 100, verdictColor('warn')),
                  fill((data.guards.fail / total) * 100, verdictColor('fail')))
              })(), `pass ${data.guards.pass} · warn ${data.guards.warn} · fail ${data.guards.fail} · ⚑ ${data.guards.flagged}`),
              data.guards.reasons.length > 0
                ? h('div', { style: { display: 'flex', gap: 5, flexWrap: 'wrap', marginTop: 6 } },
                  ...data.guards.reasons.slice(0, 8).map(item => h('span', { key: item.kind, style: { ...chip, color: verdictColor('fail') } }, `${item.kind} ×${item.count}`)))
                : h('div', { style: { fontSize: 11, opacity: .7, marginTop: 4 } }, '无阻断原因记录。'),
              h('div', { style: { display: 'flex', gap: 5, flexWrap: 'wrap', marginTop: 6 } },
                h('span', { style: chip }, `公式字节保留 ${data.guards.formulas}`),
                h('span', { style: chip }, `保留率下限 ${Math.round(data.rules.minRetention * 100)}%`),
                h('span', { style: chip }, `公式隔离 ${data.rules.formulaIsolation ? '开' : '关'}`),
                data.rules.protectedPhrases.slice(0, 4).map(item => h('span', { key: `p:${item}`, style: chip }, `锁定 ${item}`)),
                data.rules.forbiddenKeywords.slice(0, 4).map(item => h('span', { key: `f:${item}`, style: { ...chip, color: verdictColor('fail') } }, `禁用 ${item}`))),

              h('div', { style: { marginTop: 10, fontSize: 12, fontWeight: 600 } }, '路由分发'),
              data.routing.kinds.length === 0
                ? h('div', { style: { fontSize: 11, opacity: .7, marginTop: 3 } }, `本实例分派 ${data.routing.decisions} 次，暂无按段落类型的记录。`)
                : h('div', {}, ...data.routing.kinds.map(kind => row(kind.kind,
                  h('div', { style: track }, ...kind.routes.map((item, index) => fill(kind.routes.reduce((s, r) => s + r.count, 0) > 0 ? (item.count / kind.routes.reduce((s, r) => s + r.count, 0)) * 100 : 0, index === 0 ? 'var(--dsw-alias-info, #4c7dff)' : 'var(--dsw-alias-accent, #7a5cff)'))),
                  `${kind.decisions} 次 · ${kind.routes.map(item => `${item.route.split('/').pop()}×${item.count}`).join(' ')}`))),
              data.routing.presets.length > 0
                ? h('div', { style: { display: 'flex', gap: 5, flexWrap: 'wrap', marginTop: 6 } },
                  ...data.routing.presets.map(item => h('span', { key: item.kind, style: chip }, `${item.label}: ${item.routes.length > 0 ? item.routes.join('+') : 'auto'}`)))
                : null,
              data.routing.fallbacks.length > 0
                ? h('div', { style: { marginTop: 6, fontSize: 11 } },
                  h('span', { style: { color: verdictColor('warn') } }, `降级 ${data.routing.fallbacks.length} 次：`),
                  data.routing.fallbacks.slice(0, 4).map((item, index) => h('div', { key: index, style: { opacity: .85 } },
                    `${item.from} → ${item.to} · ${item.reason.slice(0, 70)}`)))
                : h('div', { style: { fontSize: 11, opacity: .7, marginTop: 4 } }, '无降级事件。'),

              h('div', { style: { marginTop: 10, fontSize: 12, fontWeight: 600 } }, '稿件风险'),
              row('数学风险',
                h('div', { style: track }, fill(data.scanners.math.formulas > 0 ? Math.min(100, (data.scanners.math.undefinedSymbols / Math.max(1, data.scanners.math.formulas)) * 100) : 0,
                  data.scanners.math.undefinedSymbols > 0 ? verdictColor('warn') : verdictColor('pass'))),
                `${data.scanners.math.verdict} · 公式 ${data.scanners.math.formulas} · 未定义 ${data.scanners.math.undefinedSymbols} · 断链 ${data.scanners.math.refIssues}`),
              row('引用完整性',
                h('div', { style: track }, fill(data.scanners.refs.high > 0 ? 100 : 0, data.scanners.refs.high > 0 ? verdictColor('fail') : verdictColor('pass'))),
                `${data.scanners.refs.verdict} · 高危 ${data.scanners.refs.high} · 文献 ${data.scanners.refs.cited}/${data.scanners.refs.bibitems}`),
              row('AI 痕迹',
                h('div', { style: track }, fill(data.scanners.trace.score, data.scanners.trace.score >= 60 ? verdictColor('fail') : data.scanners.trace.score >= 30 ? verdictColor('warn') : verdictColor('pass'))),
                `${data.scanners.trace.score}/100 · 高风险句 ${data.scanners.trace.risky}/${data.scanners.trace.sentences}`),
              row('人味分',
                h('div', { style: track },
                  fill(data.humanize?.score ?? 0,
                    (data.humanize?.residual ?? 0) > 0 ? verdictColor('warn')
                      : (data.humanize?.score ?? 0) >= 80 ? verdictColor('pass') : verdictColor('warn'))),
                `${data.humanize?.score ?? 0}/100（${data.humanize?.verdict ?? '未检查'}）· 套话 ${data.humanize?.cliches ?? 0} · 空转 ${data.humanize?.tells ?? 0} · 证据句 ${data.humanize?.evidence ?? 0}%`),
              row('评分点覆盖',
                h('div', { style: track }, fill(data.scanners.rubric.score, data.scanners.rubric.score >= 80 ? verdictColor('pass') : data.scanners.rubric.score >= 55 ? verdictColor('warn') : verdictColor('fail'))),
                `${data.scanners.rubric.score}/100 · 缺 ${data.scanners.rubric.requiredMissing} 项`),
              ...(data.preflight?.verdict !== undefined && data.preflight.verdict !== '未检查'
                ? [
                  row('投稿前体检',
                    h('div', { style: track }, fill(data.preflight.score, verdictColor(data.preflight.verdict))),
                    `${data.preflight.verdict.toUpperCase()} · ${data.preflight.score}/100 · 阻断 ${data.preflight.blocking.length} · 建议 ${data.preflight.advisory.length}`),
                  data.preflight.blocking.length > 0
                    ? h('div', { style: { fontSize: 11, marginTop: 4, color: verdictColor('fail') } },
                      `阻断项：${data.preflight.blocking.join('、')} · 见 polish_preflight 的 todo 逐条修`)
                    : null,
                ]
                : []),

              data.terms.events > 0 || data.terms.entries > 0
                ? h('div', { style: { marginTop: 10 } },
                  h('span', { style: { fontSize: 12, fontWeight: 600 } }, '术语'),
                  h('div', { style: { display: 'flex', gap: 5, flexWrap: 'wrap', marginTop: 4 } },
                    h('span', { style: chip }, `表内 ${data.terms.entries}`),
                    h('span', { style: { ...chip, color: verdictColor('pass') } }, `新增 ${data.terms.added.length}`),
                    h('span', { style: chip }, `更新 ${data.terms.updated.length}`),
                    h('span', { style: { ...chip, color: verdictColor('fail') } }, `删除 ${data.terms.removed.length}`),
                    data.terms.conflicts > 0 ? h('span', { style: { ...chip, color: verdictColor('fail') } }, `冲突 ${data.terms.conflicts}`) : null,
                    data.terms.violations > 0 ? h('span', { style: { ...chip, color: verdictColor('fail') } }, `违反首选写法 ${data.terms.violations}`) : null))
                : null,

              data.todos.length > 0
                ? h('div', { style: { marginTop: 10 } },
                  h('div', { style: { fontSize: 12, fontWeight: 600 } }, `待办（${data.todos.length}）`),
                  h('ul', { style: { margin: '4px 0 0', paddingLeft: 16, fontSize: 12 } },
                    ...data.todos.slice(0, 14).map((item, index) => h('li', { key: index, style: { marginBottom: 2, color: item.includes('【必补】') ? verdictColor('fail') : 'inherit' } }, item))))
                : h('div', { style: { marginTop: 8, fontSize: 12, color: verdictColor('pass') } }, '没有遗留待办。'),

              data.warnings.length > 0
                ? h('div', { style: { marginTop: 8, fontSize: 11 } },
                  ...data.warnings.map((item, index) => h('div', { key: index, style: { color: verdictColor('warn') } }, `⚠ ${item}`)))
                : null),

        note ? h('div', { style: { fontSize: 11, marginTop: 6, color: note.startsWith('已') ? verdictColor('pass') : verdictColor('fail') } }, note) : null)
    }

    function Dashboard() {
      const [data, setData] = React.useState(null)
      const [error, setError] = React.useState('')
      const [busy, setBusy] = React.useState(false)

      const load = React.useCallback(async (refresh) => {
        setBusy(true)
        try {
          if (refresh) {
            const post = await fetch(`${API}/refresh`, { method: 'POST' })
            if (!post.ok) throw new Error(`refresh ${post.status}`)
          }
          const response = await fetch(`${API}/dashboard`, { headers: { accept: 'application/json' } })
          const json = await response.json()
          if (json.ok !== true) throw new Error(json.error ?? 'dashboard failed')
          setData(json)
          setError('')
        } catch (caught) {
          setError(String(caught?.message ?? caught))
        } finally {
          setBusy(false)
        }
      }, [])

      React.useEffect(() => { load(false) }, [load])

      // Silent refresh: it must not touch `busy`, or the buttons would flicker and the
      // rule inputs would lock themselves while the user is typing.
      const poll = React.useCallback(async () => {
        try {
          const response = await fetch(`${API}/dashboard`, { headers: { accept: 'application/json' } })
          const json = await response.json()
          if (json.ok === true) setData(json)
        } catch {
          // keep the last good snapshot; a transient failure must not blank the panel
        }
      }, [])

      const queued = (data?.queue?.running ?? []).length > 0 || (data?.queue?.counts?.queued ?? 0) > 0
      const pollMs = queued ? 3_000 : 20_000
      React.useEffect(() => {
        const timer = setInterval(() => poll(), pollMs)
        return () => clearInterval(timer)
      }, [poll, pollMs])

      const cloud = data?.cloud ?? {}
      const models = cloud.models ?? []
      const spend = cloud.spend ?? {}
      const policy = cloud.policy ?? {}
      const cache = data?.cache ?? {}
      const jobs = data?.jobs ?? []

      const clearCache = React.useCallback(async () => {
        setBusy(true)
        try {
          const post = await fetch(`${API}/cache-clear`, { method: 'POST' })
          if (!post.ok) throw new Error(`clear ${post.status}`)
          await load(false)
        } catch (caught) {
          setError(String(caught?.message ?? caught))
        } finally {
          setBusy(false)
        }
      }, [load])

      return h('section', { style: { marginTop: 4 } },
        h('div', { style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 10 } },
          h('button', { type: 'button', style: btn, onClick: () => load(false), disabled: busy }, '刷新'),
          h('button', { type: 'button', style: btn, onClick: () => load(true), disabled: busy }, '重扫模型'),
          data ? h('span', { style: label }, `preset: ${data.presetLabel ?? data.preset}`) : null,
          data ? h('span', { style: label }, `句长 ≤ ${data.thresholds?.maxSentenceWords}/${data.thresholds?.maxSentenceChars} · 改动 ≤ ${Math.round((data.thresholds?.maxChangeRatio ?? 0) * 100)}%`) : null,
          error ? h('span', { style: { ...chip, color: verdictColor('fail') } }, error) : null),

        h('div', { style: card },
          h('div', {},
            h('span', { style: label }, 'providers'),
            (cloud.providers ?? []).length === 0 ? h('span', { style: label }, '（无）') : null,
            (cloud.providers ?? []).map(name => h('span', { key: name, style: chip }, name))),
          h('div', { style: { marginTop: 6 } },
            h('span', { style: label }, 'fan-out 选中'),
            (cloud.selected ?? []).length === 0
              ? h('span', { style: { ...chip, color: verdictColor('fail') } }, '无可用路由 → 用 polish_scan/polish_check 本地闭环')
              : (cloud.selected ?? []).map(route => h('span', { key: route, style: chip }, route))),
          h('div', { style: { marginTop: 6, fontSize: 12, opacity: .8 } },
            `variants ${policy.variants} · concurrency ${policy.concurrency} · chunk ${policy.chunkChars} · maxCalls ${policy.maxCalls} · refine ${policy.refineRounds}`),
          h('div', { style: { marginTop: 4, fontSize: 12, opacity: .8 } },
            `本插件累计：${spend.calls ?? 0} 次调用 · ${spend.inputTokens ?? 0} in / ${spend.outputTokens ?? 0} out tokens · 失败 ${spend.failed ?? 0} · ${Math.round((spend.ms ?? 0) / 100) / 10}s`)),

        h('div', { style: card },
          h('div', { style: { fontSize: 12, opacity: .7, marginBottom: 6 } }, `模型路由（${models.length}）`),
          h('table', { style: table },
            h('thead', {}, h('tr', {},
              h('th', { style: cell }, 'route'),
              h('th', { style: cell }, '名称'),
              h('th', { style: cell }, '可用'))),
            h('tbody', {}, models.slice(0, 24).map(row => h('tr', { key: row.route },
              h('td', { style: cell }, row.route),
              h('td', { style: cell }, row.name ?? ''),
              h('td', { style: { ...cell, color: row.usable ? verdictColor('pass') : verdictColor('fail') } }, row.usable ? '✓' : `✗ ${row.note ?? ''}`))))),
          models.length > 24 ? h('div', { style: { fontSize: 12, opacity: .65, marginTop: 4 } }, `其余 ${models.length - 24} 条未列出`) : null),

        h('div', { style: card },
          h('div', { style: { fontSize: 12, opacity: .7, marginBottom: 6 } }, '成本、缓存与守卫计数'),
          h('div', {},
            h('span', { style: label }, '缓存命中率'),
            h('span', { style: chip }, cache.lookups > 0 ? `${Math.round((cache.hitRate ?? 0) * 100)}%` : '无查询'),
            h('span', { style: label }, '条目'),
            h('span', { style: chip }, `${cache.entries ?? 0}/${cache.limits?.maxEntries ?? '—'} · ${((cache.bytes ?? 0) / 1024).toFixed(1)}KB`),
            h('span', { style: label }, '逐出/过期'),
            h('span', { style: chip }, `${cache.evicted ?? 0}/${cache.expired ?? 0}`),
            h('span', { style: label }, '缓存节省调用'),
            h('span', { style: chip }, `${spend.cached ?? 0} 次`)),
          h('div', { style: { marginTop: 6 } },
            h('span', { style: label }, '守卫判定'),
            h('span', { style: { ...chip, color: verdictColor('pass') } }, `pass ${data?.guards?.pass ?? 0}`),
            h('span', { style: { ...chip, color: verdictColor('warn') } }, `warn ${data?.guards?.warn ?? 0}`),
            h('span', { style: { ...chip, color: verdictColor('fail') } }, `fail ${data?.guards?.fail ?? 0}`),
            h('span', { style: chip }, `⚑ 待重写 ${data?.guards?.flagged ?? 0}`),
            h('span', { style: chip }, `公式保留 ${data?.guards?.formulas ?? 0}`),
            Object.entries(data?.guards?.byReason ?? {}).slice(0, 4).map(([reason, count]) => h('span', { key: reason, style: { ...chip, color: verdictColor('fail') } }, `${reason} ×${count}`))),
          h('div', { style: { marginTop: 6 } },
            h('span', { style: label }, '术语变更'),
            (data?.terms ?? []).length === 0
              ? h('span', { style: label }, '（本实例未改表）')
              : data.terms.slice(0, 4).map((row, index) => h('span', { key: index, style: chip },
                `${row.action}: +${row.added.length}/~${row.updated.length}/-${row.removed.length}`))),
          h('div', { style: { marginTop: 6, fontSize: 12, opacity: .8 } },
            (data?.cacheTop ?? []).length > 0
              ? `热点缓存：${data.cacheTop.slice(0, 3).map(row => `${row.namespace}×${row.hits}`).join(' · ')}`
              : '暂无热点条目。'),
          h('div', { style: { marginTop: 6 } },
            h('button', { type: 'button', style: btn, onClick: () => clearCache(), disabled: busy }, '清理结果缓存'))),

        h('div', { style: card },
          h('div', { style: { fontSize: 12, opacity: .7, marginBottom: 6 } }, '段落守卫（自动采纳的门槛）'),
          h('div', {},
            h('span', { style: label }, '内容保留下限'),
            h('span', { style: chip }, `${Math.round((data?.guard?.minRetention ?? 0) * 100)}%`),
            h('span', { style: label }, '公式隔离'),
            h('span', { style: { ...chip, color: verdictColor(data?.guard?.formulaIsolation ? 'pass' : 'warn') } }, data?.guard?.formulaIsolation ? '开启（公式不送模型、改动即拒）' : '关闭'),
            h('span', { style: label }, '低阈值重试'),
            h('span', { style: chip }, data?.guard?.retry ? '开启' : '关闭')),
          h('div', { style: { marginTop: 6 } },
            h('span', { style: label }, '锁定短语'),
            (data?.guard?.protectedPhrases ?? []).length === 0
              ? h('span', { style: label }, '（无，可在 patch 的 guard.protectedPhrases 里加）')
              : (data.guard.protectedPhrases).map(phrase => h('span', { key: phrase, style: chip }, phrase)))),

        h('div', { style: card },
          h('div', { style: { fontSize: 12, opacity: .7, marginBottom: 6 } }, '差异化路由（按段落类型分发）'),
          h('table', { style: table },
            h('thead', {}, h('tr', {},
              h('th', { style: cell }, '段落类型'),
              h('th', { style: cell }, '预设路由'),
              h('th', { style: cell }, '来源'),
              h('th', { style: cell }, '近期次数'))),
            h('tbody', {}, (data?.routing?.table ?? []).map(row => h('tr', { key: row.kind },
              h('td', { style: cell }, row.label ?? row.kind),
              h('td', { style: cell }, (row.routes ?? []).length === 0 ? '（自动择路）' : row.routes.join(' + ')),
              h('td', { style: cell }, row.source),
              h('td', { style: cell }, String((data?.routing?.log?.table ?? []).find(hit => hit.kind === row.kind)?.decisions ?? 0)))))),
          (data?.routing?.log?.recent ?? []).length > 0
            ? h('div', { style: { marginTop: 6, fontSize: 12, opacity: .8 } },
              '最近分发：',
              data.routing.log.recent.slice(0, 6).map((row, index) => h('span', { key: index, style: chip },
                `${row.label ?? row.kind}→${(row.routes ?? []).join('+') || 'auto'}`)))
            : h('div', { style: { marginTop: 6, fontSize: 12, opacity: .65 } }, '本实例还没有段落分发记录。'),
          (data?.fallbacks ?? []).length > 0
            ? h('div', { style: { marginTop: 6, fontSize: 12 } },
              h('span', { style: label }, '降级日志'),
              h('ul', { style: { margin: 0, paddingLeft: 18 } },
                data.fallbacks.slice(0, 6).map((row, index) => h('li', { key: index, style: { marginBottom: 2 } },
                  h('span', { style: { color: verdictColor('warn') } }, row.from || '(none)'), ' → ', row.to || '(none)',
                  ` · ${row.reason} · ${new Date(row.at).toLocaleTimeString()}`))))
            : h('div', { style: { marginTop: 6, fontSize: 12, opacity: .65 } }, '没有路由降级记录。')),

        h('div', { style: card },
          h('div', { style: { fontSize: 12, opacity: .7, marginBottom: 6 } },
            `最近任务 · rewrite ${data?.totals?.rewrite ?? 0} / review ${data?.totals?.review ?? 0} / pipeline ${data?.totals?.pipeline ?? 0} / glossary ${data?.totals?.glossary ?? 0} / apply ${data?.totals?.apply ?? 0} / math ${data?.totals?.math ?? 0} / diff ${data?.totals?.diff ?? 0} / refs ${data?.totals?.refs ?? 0} / rubric ${data?.totals?.rubric ?? 0} / trace ${data?.totals?.trace ?? 0} / translate ${data?.totals?.translate ?? 0} / audit ${data?.totals?.audit ?? 0} · 分发 ${data?.totals?.routed ?? 0} · 降级 ${data?.totals?.fallback ?? 0} · ⚑待重写 ${data?.totals?.flagged ?? 0}`),
          jobs.length === 0
            ? h('div', { style: { fontSize: 12, opacity: .65 } }, '本实例还没有云端调用记录（重启后计数清零）。')
            : h('ul', { style: { margin: 0, paddingLeft: 18, fontSize: 12 } },
              jobs.map((job, index) => h('li', { key: index, style: { marginBottom: 3 } },
                h('span', { style: { color: verdictColor(job.status ?? (job.action ?? '')) } }, job.kind),
                ` ${job.action ? `[${job.action}] ` : ''}`,
                job.file ?? job.routes ?? job.reviewers ?? job.entries ?? '',
                job.status ? ` · ${job.status}` : '',
                job.guard ? ` · guard ${job.guard}` : '',
                job.score ? ` · ${job.score}` : '',
                job.rewritten !== undefined ? ` · 改写 ${job.rewritten}` : '',
                job.panel ? ` · 决策页 ${job.panel}` : '',
                ` · ${new Date(job.at).toLocaleTimeString()}`)))),

        h(RulesCard, { data, onChange: () => load(false) }),

        h('div', { style: card },
          h('div', { style: { fontSize: 12, opacity: .7, marginBottom: 6 } },
            `批量队列 · 共 ${data?.queue?.progress?.total ?? 0} · 完成 ${data?.queue?.progress?.finished ?? 0} · 待处理 ${data?.queue?.progress?.pending ?? 0}`),
          (data?.queue?.tasks ?? []).length === 0
            ? h('div', { style: { fontSize: 12, opacity: .65 } }, '队列为空：在对话里用 polish_queue(action=enqueue, files=[…]) 排队多篇稿件。')
            : h('ul', { style: { margin: 0, paddingLeft: 18, fontSize: 12 } },
              data.queue.tasks.map((task, index) => h('li', { key: task.id ?? index, style: { marginBottom: 3, fontWeight: task.status === 'running' ? 600 : 400 } },
                h('span', { style: { color: verdictColor(task.status === 'done' ? 'pass' : task.status === 'failed' ? 'fail' : 'warn') } }, task.status),
                ` ${task.file}`,
                task.progress?.total !== undefined && task.status === 'running' ? ` · 进行到 ${task.progress.processed}/${task.progress.total} 段` : '',
                task.result?.rewritten !== undefined ? ` · 改写 ${task.result.rewritten}/${task.result.processed}` : '',
                task.result?.calls !== undefined ? ` · ${task.result.calls} 次调用` : '',
                task.error ? ` · ${String(task.error).slice(0, 60)}` : ''))),
          h('div', { style: { fontSize: 12, opacity: .6, marginTop: 4 } }, '取消与入队都在对话里做：polish_queue(action=cancel, id=…)')),

        h(AuditBoard, { payload: data, onRefresh: () => load(false) }),

        h('div', { style: { fontSize: 12, opacity: .65, marginTop: 8 } },
          '术语表、快照回退与逐段审核看板在对话里进行：polish_glossary / polish_versions（action=list 看快照、restore 回退、states 看每段是待审核/已采纳/已驳回/待重写）；稿件内容不经面板上传，云端只走旁路调用，不写入会话记录。'))
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('plugins.row.config', () => ctx.slots.register({ key: ROW_KEY }, Dashboard))
      },
    }
  },
})
