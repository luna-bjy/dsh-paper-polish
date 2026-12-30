# Changelog

本项目遵循语义化版本；`polish_*` 工具的返回体在 `output schema` 里声明，破坏性改动会在此明确标注。

## 1.43.2 — 2026-12-30

### 修复

- **冒烟测试 `test/p3.mjs` 的 activeIds 竞态（CI nightly 在 Node 22 上抓到）**：`runNext()` 结束一个任务时，先把终态写进 `queue.json`，随后在 `finally` 里清内存里的 `active` 表。外部读者可以在这两者之间读到“磁盘上全是 done 而 `activeIds()` 仍非空”的瞬间——用紧密轮询的探针在 Node 22.24.0 上 12 轮抓到 1 次，Node 24 上 12 轮 0 次（这就是同一个提交在 CI 的 Node 22 job 挂而 24 job 过的原因）。测试的退出条件由「磁盘终态」改为「磁盘终态且 `activeIds()` 清空」，不再对落盘瞬间做同步断言；串行不变量（`peakInflight === 1`）与两个任务最终 `done` 的断言不变。顺带在本地下载 Node 22.24.0 跑了全量 32/32 套件通过。

### 新增

- **预算用尽可见**：`cloud.maxCalls` 是进程级累计预算；用满后 `cloudRewrite()` 返回 `over-budget`，过去 pipeline 只把它记成一条普通 `skipped` 记录，队列任务看起来是「done · 0 改写」，看不出原因。现在：
  - `runPipeline()` 的每条跳过记录带机器可读的 `reason`（如 `over-budget`），`stats` 新增 `skipped` 与 `overBudget` 两个计数；
  - 队列任务的 `result` 透传这两个计数；`polish_pipeline` 渲染头与 `polish_queue list` 行会显示「跳过 N（预算用尽 M）」；
  - 任务语义不变（仍为 `done`，原文保留），只是把「为什么没改」摆到台面上。
- **CI 手动种子入口**：`.github/workflows/test.yml` 增加 `workflow_dispatch` 输入 `seed` / `runs` 与 `property-manual` job，可在 Actions 页面直接复跑任意报告过的种子（与 nightly 同为 Node 22、默认 600 runs）；push/PR/schedule 触发的运行不会执行这个 job。

### 测试与文档

- `test/p3.mjs` 新增 2 条断言（68 → **70**）：预算用尽的队列任务在 `result` 里带 `skipped=1`、`overBudget=1`、`rewritten=0`。
- 全量测试 32 套件 / **1577 条断言全绿**（1575 → 1577，固定 seed 1683702560）；Node 24.16.0 与 Node 22.24.0 两个版本本地均为 32/32。
- README 预算注释与测试清单、安装说明、package.json 同步到 1.43.2。

## 1.43.1 — 2026-12-26

### 修复

- **`.txt` 稿件的段落分隔会被吞掉**（`lib/apply.js`）：`FORMATS.txt.heading` 写成 `/^(?![\s\S])/`，本意是「纯文本没有标题语法」，但这个正则**恰好匹配空字符串**，于是每个空行都被判成 heading，再被 `push()` 的空白过滤丢弃。后果是真实的写回损坏，不只是测试断言不满足：`applyUnits()` 用 `units.map(text).join('\n')` 重建文件，空行没了 —— `polish_apply` / `polish_pipeline` 处理 `.txt` 时 `Para one.\n\nPara two.\n` 会变成 `Para one.\nPara two.`，段落粘连且末尾换行丢失，`splitUnits('\n')` 还会返回空数组。哨兵改为 `/(?!)/`（空 lookahead 必然失败，真的永不匹配）。`md / tex / typ` 的 heading 正则不匹配空行，未受影响。

### 测试与文档

- `test/property.mjs` 的 `splitUnits` 属性新增硬不变量：**空编辑的 `applyUnits` 必须逐字节还原原文件**（这正是被破坏的那条），并补上 shrink 谓词，未来同类缺陷会直接报出最小文本。
- 新增 `test/files.mjs` 显式回归（不靠种子）：`txt` 空行保留为 `blank` 单元、`''` 与 `'\n'` 至少一个单元、连续多空行与尾随换行不丢，以及 tex/md/typ/txt 四格式的无编辑 round trip。files 专项 13 → **14 条断言**。
- 验证：`seed 20261216 / 1 / 42 / 2147483646` 四个 CI 固定种子 + 默认种子全部 **10/10 properties held**（400 runs）；4 轮 `--random` 600 runs 亦全绿。
- 全量测试 32 套件 / **1575 条断言全绿**（1574 → 1575，固定 seed 1683702560）。

## 1.43.0 — 2026-12-26

### 修复

- **同一工作区连续入队会重复消费同一条任务**（`lib/queue.js`）：`runNext()` 原先没有按工作区的串行闩，两次 `enqueue` 紧挨着落地时各自启动一个消费循环，两个循环都挑中第一行 `queued` 任务，同一次云端流水线被跑两遍、token 花费翻倍。现加 `activeCwds` 闩：`loadQueue()` 之前快速检查、读盘之后复查（读盘是 `await`，会让出执行权），拿到任务后先占闩再写 `running` 初态；写初态抛错时同步释放闩与 controller，`finally` 释放，保证一个工作区同一时刻只有一个消费循环，任务跑完后再由 `runNext()` 接着取下一条。
- **`polish_queue retry` 底层失败且没有 `hint` 时返回体带 `hint: undefined`**：改为条件展开，失败路径只返回 output schema 声明的字段。

### 测试与文档

- `test/p3.mjs` 新增并发回归：两次背靠背 `enqueue`（慢速假 LLM），断言同时在途的云端请求峰值 = 1、两个任务最终都 `done`、结束后 `activeIds()` 为空（67 → 68 断言）。
- `test/smoke.mjs` 新增一条回归：队列 `retry` 的底层 `enqueue` 失败且无 `hint` 时，返回体仍符合 output schema（27 → 28 断言）。
- 全量测试 32 套件 / **1574 条断言全绿**（1572 → 1574，固定 seed 1683702560）。
- README 队列章节与测试清单、安装说明与 package.json 同步到 1.43.0。

## 1.42.0 — 2026-12-16

### 修复

- **审计看板把 `.docx` 当 UTF-8 文本直读**：`collectRoundAudit()` 原先在面板 `POST /paper-polish/api/report` 路径上 `readFile(abs, 'utf8')`，与工具层的只读抽取不一致；最近读过 Word 稿的会话会在看板上扫到乱码。现在工具层与面板共用 `readLocatedSource()`，`.docx` / `.docm` 一律走 `lib/docx.js` 抽取，格式默认 `md` 且显式 `format` 仍优先。
- **`polish_diff htmlFile` 可把 HTML 写进 `.docx` 文件名**：工具层现在拒绝 `.docx` / `.docm` 对照页路径并给出 docx-bridge 提示；底层 `lib/store.js writeText()` 同时拒绝任何 Word 后缀的文本写入，避免后续新工具重新引入同类伪 Word 文件。
- **底层库仍可被绕过**：`lib/pipeline.js runPipeline()` 与 `lib/versions.js snapshotFile()` / `restoreSnapshot()` 也补上与工具层一致的 docx 拒绝。后台 runner、直接库调用或旧队列任务都无法再把抽取出的正文写成伪 Word 或文本快照。

### 测试与文档

- `test/docx.mjs` 36 → **41 条断言**：新增看板 Word 测量、diff HTML 写回拒绝、底层 pipeline/versions 写保护；`test/files.mjs` 12 → **13 条断言**：新增 `writeText()` 拒绝 Word 后缀且不落文件。
- 全量测试 32 套件 / **1572 条断言全绿**（1566 → 1572，固定 seed 1683702560）。
- README Word 章节、安装说明与 package.json 同步到 1.42.0。

## 1.41.0 — 2026-12-16

### 修复

- **`polish_queue retry` 绕过 docx 写保护**：v1.40 只在工具的 `enqueue` 分支拒绝 `.docx`，但 `retry` 直接调用 `lib/queue.js enqueue()`，旧队列里的 docx 任务仍会进入后台流水线。现把拒绝下沉到 `enqueue()` 本体，`enqueue` / `retry` 共用；工具返回底层 `hint`，不再用泛化提示覆盖 docx-bridge 替代路径。

### 测试与文档

- `test/docx.mjs` 35 → **36 条断言**：直接对 `lib/queue.js enqueue()` 验证 docx 拒绝，钉住 `retry` 也走同一道门。
- 全量测试 32 套件 / **1566 条断言全绿**（1565 → 1566，固定 seed 1683702560）。
- 安装说明与 package.json 同步到 1.41.0。

## 1.40.0 — 2026-12-16

### 修复

- **防止把纯文本写成假 Word 文件**：`polish_translate` / `polish_gpt` / `polish_humanize` 只要输入是 `.docx` / `.docm` 且 `write=true`，就直接返回明确错误，不再产出 `*.en.docx` / `*.degpt.docx` / `*.humanized.docx` 这样的二进制后缀纯文本文件；read-only 的 detect / assess / repair(dry) 仍可读 Word 正文。提示统一指向 `docx-bridge` 的 Markdown 镜像流程。
- **`polish_versions` 快照与恢复**：`save` 保存的是抽取出的正文文本，原先可把它写回 `.docx` 文件名；`restore` 更可能在 `overwrite=true` 时覆盖 Word 二进制。现 `save` / `restore` 对 `.docx` / `.docm` 一律拒绝并说明原因，`states` / `set` / `list` 等只读或元数据操作不受影响。
- **`polish_queue` 后台流水线**：`enqueue` 原先接受 `.docx`，后台会把抽取文本喂给 pipeline 并写出假 Word；现在在入队时拒绝并给出 `docx-bridge export → 排镜像 → apply-pipeline` 的替代路径。

### 测试与文档

- `test/docx.mjs` 28 → **35 条断言**：新增 translate/gpt/humanize 的 write 拒绝与 read-only 放行、versions save/restore 拒绝、queue enqueue 拒绝。
- 全量测试 32 套件 / **1565 条断言全绿**（1564 → 1565，固定 seed 1683702560）。
- README 的 Word 章节补「写回边界」段，安装说明与 package.json 同步到 1.40.0。

## 1.39.0 — 2026-12-16

### 修复

- **`polish_diff` 的 `polished` 参数语义写反**（`index.js`）：文档说它是润色文件路径，实现却把它当原件读取，再去找 `*.polished.polished.*`，所以 `before` 内联 + `polished` 路径必然报文件不存在。现改为 `polished` 只作为 after 来源，支持 `before` 内联 + `polished`、`file` + 显式 `polished`、`file` + 默认兄弟文件三种组合；只有 `polished` 而没有原件时明确报错，不再产生奇怪的双后缀路径。文件后缀仍可用 `.docx` / `.txt` 等任意受支持类型，默认兄弟规则保持不变。

### 测试与文档

- `test/format.mjs` 5 → 7、`test/docx.mjs` 26 → 28：新增 before 内联 + polished 文本、file + 显式 polished 文本、before 内联 + polished `.docx`、file + 显式 polished `.docx` 四组回归。
- 全量测试 32 套件 / **1558 条断言全绿**（1554 → 1558，固定 seed 1683702560）。
- README 工具表与 Word 章节写清 `polished` 的三种用法，安装说明、package.json 同步到 1.39.0。

## 1.38.0 — 2026-12-16

### 新增

- **Word 回填稿只读 Diff**：`polish_diff(file='paper.docx')` 现在走与体检工具相同的正文抽取链路，自动对比 `paper.docx` 与 `paper.polished.docx`（`docx-bridge` 的默认产物名），输出 unified / 行内高亮 / 双栏 HTML 与公式清单；两个二进制文件都不改写。
- **`polish_check` 文件对照**：新增 `beforeFile` / `afterFile` 参数，可对照两份文本或 `.docx` / `.docm` 正文（也可一侧文件、一侧内联文本），继续用原有守恒判定抓数字丢失/新增、专名丢失与 claim 强度变化；`strict` 模式下 `format` 由抽取结果或显式参数决定，默认 `md` / `tex` 不再被扩展名误猜。

### 修复

- `polish_diff` 过去对 `.docx` 直接按文本读取二进制，结果是无意义的乱码；现在明确抽取正文，缺 `*.polished.docx` 时给出带完整文件名的错误提示。

### 测试与文档

- `test/docx.mjs` 22 → **26 条断言**：构造真实 `.docx` 与 `.polished.docx`，验证 diff 输出 `format=md`、两侧数值都出现在渲染里、check 抓到 91.4%→95.0% 的 `number_lost`，以及缺副本时的提示。
- 全量测试 32 套件 / **1554 条断言全绿**（1550 → 1554，固定 seed 1683702560）。
- README 工具表与 Word 章节、安装说明、package.json 同步到 1.38.0。

## 1.37.0 — 2026-12-16

### 修复

- **显式 `format` 被文件扩展名覆盖**：`polish_apply` / `polish_diff` / `polish_translate` 与 `lib/pipeline.js` 在读到 `file` 后无条件用 `detectFormat(file)` 重算格式，调用方传的 `format` 形同虚设；`polish_rewrite` 的跨段落测量也只看文件名。现统一为「显式 `format` 优先，未传才按扩展名推断」，`.docx` 抽取后仍保持 `md` 默认。
  - 实际后果：`notes.txt` 里写 `$$x^2$$` 并传 `format: 'tex'` 时，translate/pipeline 过去按 txt 把它当可译正文，会白跑云端改写；现在按 tex 识别为 protected 段并返回 no-op。
  - `polish_diff` 过去无论传什么 `format` 都按扩展名走；现在显式覆盖生效，公式保护与跨度比对按调用方声明的格式执行。

### 测试与文档

- 新增 `test/format.mjs`（5 条断言）：挂载插件验证 apply/diff 返回显式 `format`、未传时仍推断 txt、translate 与 pipeline 在 tex 下把公式段判为 protected；全量测试 31 → **32 文件 / 1550 条断言全绿**（1545 → 1550，固定 seed 1683702560）。
- 安装说明标题/示例目录/当前测试数同步到 1.37.0。

## 1.36.0 — 2026-12-16

### 新增

- **`.docx` / `.docm` 只读体检**（`lib/docx.js`）：凡是经由 `loadSource` 读稿件的诊断工具（`polish_scan` / `polish_lint` / `polish_grammar` / `polish_stats` / `polish_english` / `polish_report` / `polish_preflight` 等）现在可以直接吃 Word 文件，默认按 `md` 处理，不必先手动另存为文本。
  - 用 Node 内置 `zlib` 从 ZIP 中央目录读取 `word/document.xml`，支持 deflate / stored，ZIP64、加密文档、legacy `.doc` 或损坏文件给出明确错误；设置 64 MiB 解压上限，防止异常条目吃掉内存。
  - WordprocessingML → 文本：标题（outline level / style）映射为 `#` 行，段落一行一条，列表加 `- `，制表符/软换行保留，表格单元格文字按段落摊平；保留修订插入，跳过修订删除与域代码；XML 实体与数字字符引用解码，连续空段折叠。
  - 只读边界：`polish_apply` / `polish_pipeline` 遇到 `.docx` 明确拒绝改写并给出替代路径（工作区 `docx-bridge.py` 或另存为文本），避免写出看似成功但正文丢失的 Word 副本。
  - 明确不抽取的范围：页眉页脚、批注、脚注尾注、图片与 OMML 公式对象；legacy `.doc` 二进制格式不在支持范围。

### 测试与文档

- 新增 `test/docx.mjs`（22 条断言）：内存构造真实 ZIP（deflate + stored）与 Word XML，覆盖标题/实体/修订/域/列表/表格/中文实体、坏 ZIP、缺 `document.xml`，并挂载插件验证只读工具能读、`polish_apply` / `polish_pipeline` 拒绝改写。
- 全量测试 30 → **31 文件 / 1545 条断言全绿**（1523 → 1545，固定 seed 1683702560）。
- README / 安装说明 / `package.json` 描述同步到 1.36.0；README 新增「Word 文档只读体检」一节，写清支持工具、抽取规则与能力边界。

## 1.35.0 — 2026-12-16

修掉图表核对、交叉引用、缩写展开与章节乱序提示的缺陷；测试 30 文件 / **1523 条断言全绿**（1500 → 1523）。

### 修复

- **`polish_figmatch` 不认 `Fig. 2` / `Tab. 2`，且数字编号常误报 `dangling`**（`lib/figmatch.js`）：
  - `Fig. 2` 这类最常见的图表缩写完全不在引用模式里，`Fig.` 的句点还会被当句末把句子切成两半（「As shown in Fig.」+「2, accuracy …」），整句数字核对被跳过。现引用模式补上 `Fig.`/`Tab.`，句子切分改用小数与缩写安全的 `splitProseSentences`。
  - 正文写 `Table 2` 而图表标签是 `\label{tab:results}`（LaTeX 常态）时按标签查不到，直接误报 medium 级 `dangling`。现在裸数字引用按文档顺序解析到第 N 个同类图表（`Table 2` = 第二张表），`\ref{...}` 仍按标签精确匹配；超出实际数量才报 dangling。
  - `Fig. 2` / `Tab. 2` 的定位数字曾被当成测量值（`isStructural` 只认不带点的 `fig`/`tab`），会让「正文声称 2，表格里是 35」这种假冲突冒出来；已允许缩写后的句点。
- **`polish_refs` 在 LaTeX 稿件上把邮箱当 Typst 引用**（`lib/refs.js`）：Typst 的 `@label` 检查没有按格式门控，`\texttt{alice@university.edu}` 会报 high 级 `label_broken`（「Typst 引用 @university 没有对应 <label>」），足以让 preflight 误判风险。现仅 `format === 'typ'` 时运行，并排除邮箱形态的 `@`。
- **缩写全称判定过松**（`lib/glossary.js` `auditAbbreviations`）：只要缩写前后 60 字符内出现任意括号（如 `SVM (see Table 1)`）就认为已展开，`missing_expansion` 漏报。现要求括号内容真的拼出全称（首字母组成缩写或包含全称文本，支持连字符写法），`SVM (Support Vector Machine)` 仍放行。
- **`polish_template` 乱序提示写反**（`lib/template.js`）：实际排在后面的章节被说成「出现在…之前」，改为「排在…之后，但模板要求它更靠前（模板第 N 位，后者第 M 位）」。

### 测试与语料

- corpus 84 → **90 条 / 27 家族 / 14 探针**：新登记 `figmatch` 与 `refs` 两个探针适配器，新增 `figure-number`、`cross-reference` 家族与缩写回归样本各 2 条；`test/corpus.mjs` 203 → 215、`test/figmatch.mjs` 51 → 57、`test/p2.mjs` 54 → 57、`test/abbrev.mjs` 16 → 18。
- README / 安装说明 / `index.js` 工具描述同步到 1.35.0。

## 1.34.0 — 2026-12-16

修掉冠词/句子切分/题注标签作用域三组真实缺陷；测试 30 文件 / **1500 条断言全绿**（1458 → 1500）。

### 修复

- **`polish_grammar` 冠词规则四处失真**（`lib/grammar.js`）：
  - 句首 `A` / `An` 从未检查：冠词正则大小写敏感，`A apple`、`An university` 全部漏检。现改为大小写不敏感，并用 `NOT_AFTER_ARTICLE` 排除数学变量用法（`where a and b are positive` 不再误报「应为 an and」）。
  - 音表分类错误：`one`、`once`、`ubiquitous`、`unanimous`、`European`、`eulogy`、`euphemism`、`U-turn` 被放进元音音表（部分还大小写不匹配），`a ubiquitous`、`a European`、`a one-sided` 会被错误建议成 `an …`。现全部归入辅音/yodh 音表并统一小写；连字符复合词按中心词判定（`a hour-long` → `an hour-long`，`a one-sided` 不再误报）；复数缩写按字母读（`an APIs`、`an LEDs` 正确，`an GPUs` 被抓）。
  - `its very nature`、`its only weakness` 这类合法物主代词被 `its_it_is` 判成 `it is`；已从模式里去掉 `very` / `only`。
  - `windows` 作普通名词（sliding windows / time windows）也被要求大写；现在只在 `Microsoft windows` / `windows 10/11/…` 等操作系统语境命中。
  - `unit_space` 跨行匹配到 LaTeX 注释符：行尾数字 + 下一行 `% comment` 被误报「百分号前多了空格」；现只匹配同行空白。
- **共享句子切分 `splitSentences` 把常见词尾当缩写**（`lib/text.js`）：缩写判断用 `endsWith` 没有词边界，`seeds.` 命中 `eds.`、`trained.` 命中 `ed.`、`systems.` 命中 `ms.`、`first.` 命中 `st.`、`research.` 命中 `ch.`、`forest.` 命中 `est.`……两个句子被粘成一句，lint / gpt / humanize / discourse 的句级统计随之失真。现要求缩写前必须是空白或开头，并补上 `u.s./u.k./u.n./e.u.` 与 `U.S.` 这类重复字母缩写。
- **小数被当句号切开**（`polish_english` / `polish_english action=citation` / `polish_bib action=context|claims`）：`91.4%` 被切成 `91.` + `4%` —— `assess` 六句变十二句并凭空多出以 `accuracy` 开头的 `opening_repeat`，`inspectAbstract` 的 move 计数偏移，`claimCoverage` 在 `window=0` 下把 `12.5% \cite{…}` 报成未覆盖，`matchCiteContext` 直接跳过整句。新增 `splitProseSentences()`（保留小数、`Fig. 2`/`et al. [3]`/`e.g.` 等缩写与软换行），english / citation / bibcontext 三处改用；`claimCoverage` 的 `window=0` 提示改为「所在句内没有 \cite 支撑」。
- **`polish_caption action=echo` 抢用下一张图的标签**（`lib/caption.js`）：`\label` 向后扫 500 字符不设边界，没有 `\label` 的前一张图会把下一张图的标签算到自己头上，`caption_no_label` 漏报、`stats.labeled/referenced` 虚高。现在只认同一 float 内、下一个 `\caption`/`\begin`/`\end` 之前的标签；`\label` 写在 `\caption` 之前的模板也能识别。
- **摘要 move 占比求和漂移**：`moveShares` 两位小数四舍五入在 8 句摘要上合计 1.02；改为三位小数。

### 测试与语料

- `test/grammar.mjs` 58 → 71、`test/english.mjs` 58 → 62、`test/citation.mjs` 22 → 23、`test/bibcontext.mjs` 44 → 48、`test/caption.mjs` 73 → 77、`test/selftest.mjs` 15 → 17；corpus 77 → 84 条（新增 `article-choice` 家族与 its/windows/percent/caption/english 回归样本），`test/corpus.mjs` 189 → 203。
- README / 安装说明测试数与版本号同步到 1.34.0。

## 1.33.0 — 2026-12-16

修掉 `polish_stats` 与引用句检查的四处误报/漏报，并新增检验统计量写法检查；测试 30 文件 / **1458 条断言全绿**（1418 → 1458）。

### 修复

- **`polish_stats` 把单词里的 p 当成统计符号**：p 值正则没有左词边界，`The subgroup = .05 differed, p = 0.03.` 里的 `subgroup` 会被读成 `p = .05`，再与真正的 `p = 0.03` 凑成「混用前导零」的假 warn（把 pass 直接翻成 warn）；`group=2` 也会误报 `p_spacing`。现在要求 p 前不能是字母或反斜杠，词内 p 不再计数也不触发规则。
- **`stats.ciCount` 恒为 0**：`ciTight` / `ciLoose` 从未累加，面板与 preflight 的「区间 N」永远显示 0。现在按规范/非规范写法分别计数，输出 `ciCount`、`ciTight`、`ciLoose`。
- **LaTeX 稿件统计检查静默失效**：`\textit{p}`、`\emph{p}` 这类单字母斜体命令被整段屏蔽，`\textit{p} = 0.000` 这种最典型的 LaTeX 写法完全漏检；`95\% CI` 因转义反斜杠也不被置信区间正则识别（`ci_spacing` / `ci_bracket` 与计数全部失效）。现在单字母命令保留字母原偏移（其余命令仍屏蔽），CI 正则接受 `\%` 并在修法里保留转义写法。
- **`polish_english action=citation` 把年份与定位符当测量值**：`The survey [3] reported the trend in 2020.`、`reported in Table 2 that ...` 里的 2020 / Table 2 被 `review_with_number` 判成「综述带具体数值」。现在先剔除年份（19xx/20xx）与 Table/Fig./Section/Eq. 等定位符再判定，真正的测量值（91.4%）照常命中。

### 新增

- **检验统计量写法检查**（`polish_stats`，3 条新规则，均为 info）：`t(28) = 2.31`、`F(2, 45) = 4.21`、`r(48) = .32`、`χ²(1) = 5.02` —— 自由度逗号后缺空格（`df_spacing`）、统计量与括号/比较符两侧空格不对（`stat_spacing`）、`χ2`/`χ^2` 记法（`chi_notation`）；`stats.testStats` 计数，工具 render 与 preflight 摘要同步显示。`STATS_RULE_COUNT` 14 → 19。
- **corpus 回归样本 +8（共 77 条）**：stats 词边界误报、LaTeX 斜体 p 漏检、LaTeX `\%` CI 放行与命中、检验统计量命中与规范放行；citation 年份与 Table 定位符放行。`test/stats.mjs` 52 → 73、`test/citation.mjs` 19 → 22、`test/corpus.mjs` 173 → 189。
- **guidance 同步**：常驻循环与 skill 的投稿前清单补上 `polish_stats`，preflight 清单补上 stats 检查项（此前仍写 8 项）。
- **文档漂移修正**：README「开发验证」数字与缺失测试条目（stats / bibcontext / abbrev / citation / voice）同步；「已知边界」里「不核对文献真实性、不在本工具范围」与 v1.28 的 `polish_bib action=verify` 在线 DOI 核验矛盾，已改写；安装说明标题版本、示例目录名与测试数同步到 1.33.0，并去掉残留的本机路径。

## 1.32.0 — 2026-12-16

元数据在线核验加缓存、修正前几版遗留的文档数字漂移；测试 30 文件 / **1418 条断言全绿**。

### 改进

- **`polish_bib action=verify` 缓存**：`verifyMetadata` 接受调用方持有的 `cache` 对象（键 `provider:doi`，值远端标题/年份/作者），成功查到的 DOI 在插件实例内复用，重复核验不再联网；stats 新增 `cacheHits`，note 标注缓存命中。`polish_bib` 新增 `refresh=true` 强制清空缓存重查。测试用假 fetch 计数验证第二次调用零网络、缓存隔离、命中计数。
- **文档数字同步**：`polish_report` 探针 13→14、`polish_preflight` 检查 8→9、`polish_audit` 复用 7→8 项（均为 v1.30 加 `polish_stats` 后遗留的过时描述），README / package.json description / 安装说明同步。

### 说明

- 工作区独立工具 `docx-bridge.py` 收紧分段：首段短、无句末标点、无数字的无样式文本判为「文档题名」并锁定，不再当可回填正文；自检 9/9。

## 1.31.0 — 2026-12-16

修掉 corpus 里最后一条 knownIssue 误报；测试 30 文件 / **1414 条断言全绿**。

### 修复

- **`adjective_pile` 的技术术语误报**：`state-of-the-art baseline`（后接被修饰名词、带对比数值）是有引用对象的技术术语，不是营销形容词堆叠。给该 tell 加 `exempt` 上下文正则 + 逐匹配过滤（不在豁免区间的命中才计数）。裸用 `state-of-the-art performance` 与真正的形容词堆叠仍照常命中；同一句里术语+裸用只算后者一次。
- **corpus 哨兵转正**：`state-word-gpt-adjective-pile` 从 KNOWN_ISSUES 摘除、删掉 `knownIssue` 豁免字段，转为永久的 false-positive 回归断言。`test/gpt.mjs` 新增 3 条断言钉住术语豁免/裸用计数/混合句计数。
- 至此 `KNOWN_ISSUES` 清空：所有历史 admitted defect 均已修复。

### 说明

- `.docx` 二进制回填作为**工作区独立工具** `docx-bridge.py` 提供（plan/apply/selftest），不并入插件——插件保持纯 Node / 零依赖。桥接只回填 prose 段、写 `.polished.docx` 副本、原件哈希只读校验、每段回填后重算数字与专名指纹，变动即回滚。

## 1.30.0 — 2026-12-16

新增统计报告体检工具；工具数 33 → **34**，测试 29 → **30 个文件 / 1411 条断言全绿**（30/30 套件）。

### 新增

- **`polish_stats`**（`lib/stats.js`）：零 token、只读的统计报告体检。规则覆盖 p 值（前导零、P/p 大小写、`p = 0` 错误、比较符空格、同一稿件混用 `0.05`/`.05` 或 `P`/`p`）、置信区间（`95% CI` 的 % 空格、方括号建议、区间连字符）、效应量（`d`/`r` 等号空格、标签与数值矛盾如 large 配 d=0.2、η² 记法混用，中英文皆可）、样本量（`n`/`N` 空格与大小写）、`mean ± SD` 空格、多重比较是否说明校正。`style=numeric`（默认）/`apa` 决定前导零体例；体例建议记 info、确定错误记 warn。公式/代码/URL/`\cite` 先屏蔽再扫，返回体 JSON 无损、原文不改。
- **接入闭环**：`polish_stats` 作为非阻断检查进入 `polish_preflight`（投稿前体检）与 `polish_report`（一键总体检），与既有一份测量同源，不新增独立启发式。
- **corpus 防线扩展**：新增 `stats-reporting` 家族 5 条样本（公式屏蔽、干净报告放行、p=0 命中、中文/英文效应量矛盾命中），探针白名单与回放适配器同步扩充。

### 工程

- **测试入口**：新增 `test/run-all.mjs` 与 `npm test`（自动发现套件、隔离进程、汇总断言、失败定位）；`npm run test:random` 走时钟种子。
- **属性测试确定性**：`test/property.mjs` 默认种子固定为 `1683702560`（可用 `PPROP_SEED` 覆盖、`--random` 显式随机），同一提交两次运行逐字一致——堵住此前「默认取时钟、覆盖每次不同」导致缺陷隐身的口子。
- **CI**：`.github/workflows/test.yml` 在 push/PR 上以固定种子跑 Node 22/24 全量套件；每天凌晨用随机种子 + 4 个 pinned 种子矩阵加跑属性测试。
- `test/corpus.mjs` 的 `addedIn` 校验从硬编码 `v1.28` 放宽为语义化版本格式，避免每版加样本都要改测试。

## 1.29.1 — 2026-12-11

修掉 `locatePatch` 把负偏移当作「距末尾」来解析的越界缺陷。测试 **29 个文件 / 1348 条断言全绿**（1346 → 1348）。

### 修复

- **负 `offset` 会被伪造成精确命中**：`haystack.slice(at, at + needle.length)` 在 `at` 为负时按 JS 语义从字符串**末尾**倒数，于是 `slice(-len, -len + n)` 取到的正是开头 n 个字符——记录锚点因此"匹配成功"，函数返回 `{ offset: -len, relocated: false }`。调用方拿这个负偏移去 splice，改的就是完全错误的位置。`applyPatches` 自己先把坐标 clamp 进 `[0, length]` 所以未受影响，但 `locatePatch` 是导出的公开入口，任何直接复用它的代码都会踩中。现在非有限值、负数一律返回 `null`（判为无法定位，交调用方跳过），非整数值向下取整，字符串数字照常接受；合法坐标的行为逐字节不变。
- 属性测试 `PPROP_SEED=1683702560` 曾以 `offset -70 out of bounds for length 70` 报出此问题，默认随机种子下约每 10 次复现一次；现已稳定通过，并在 `test/gpt.mjs` 钉了显式回归用例（负偏移、远超长度的负偏移、`NaN`、`undefined`、字符串数字、空锚点六种形态）。
- **属性测试失败时打印的是 `[object Object]`**：`String()` 作用在 `{text, offset}` 上把反例完全抹掉，等于失败无法诊断。改为按原结构序列化并截断长字符串。

### 已知非确定项

`test/property.mjs` 默认种子取自时钟，同一份代码多次运行的覆盖不同——这正是上面那条缺陷能长期隐身的原因。复现或排查时用 `PPROP_SEED=<n>` 固定，`PPROP_RUNS=<n>` 加大采样。


图表数字按量纲配对，并修掉「只核对第一对」造成的静默漏检。测试 **29 个文件 / 1347 条断言全绿**（1335 → 1347）。

### 改进

- **`polish_figmatch` 按量纲分桶配对**（`lib/figmatch.js`）：以前正文一句里有两处数字、图表里也有两处，一律判 `unmatched` 交人工——于是「准确率涨 40%，吞吐提高 0.4 倍」这类最常见的写法完全核对不了。现在先按量纲分桶（`percent` / `pp` / `multiple` / `measure` / `count`），**同量纲且两侧各只有一个值**才配对；一个 40% 永远只与百分比相比，不会被拿去和 `120 epochs` 比。原本直接放弃的多数字句子，现在绝大多数可以各自核对。

### 修复

- **一句里两对都不一致时只报第一对**：分桶配对引入后，冲突分支仍取 `pairs[0]`，其余配对被静默丢弃，`stats.compared` 也随之少算。现在逐对独立判定（每对各自产出 `unit` 或 `drift`），`compared += pairs.length`。
- **`unmatched` 的措辞与实际不符**：1 对 1 但量纲不同的句子也会进入该分支，却被写成「正文与图表各有多个数字」。现在按真实形状分别措辞——多对多报「多个数字且无一眼能对应」，一对一报「量纲不同」并给出两侧原值。
- **可核对范围放宽，编造冲突的门槛没有放宽**：数值相同的判定仍走全局比对（同值不同量纲照样出 `ambiguity`，即 0.4 倍 ≠ 40% ≠ 40 个百分点），只有**冲突**才要求同量纲唯一配对。

## 1.28.0 — 2026-12-11

一键总体检、批量采纳、项目配置、个人画像与误报防线。工具数 29 → **33**，测试 22 → **29 个文件 / 1335 条断言全绿**。

### 新增

- **`polish_report`**（`lib/report.js`）：把 13 个零 token 探针 + 跨段落 + 图表数字核对的所有发现**按单条问题**归约，severity 排序（high→medium→low→info），再聚成**修复批次**，每批给条数、行号、代价分级（instant/manual/rewrite/evidence）与建议调用的现成工具。阻断政策与 `polish_preflight` 一致，探针抛错只降级不致命，`precomputed` 避免重复扫描，`write=true` 出 Markdown。
- **`polish_discourse`**（`lib/discourse.js`）：跨段落模板识别——同构收尾、拔高尾巴、转折词刷屏、同构起头、节奏/段长过于均匀、相邻段近义重写。全部采用「占比 + 最小段数」双条件，样本不足自动降级并声明；公式与 `\cite` 先屏蔽再算结构骨架。
- **`polish_figmatch`**（`lib/figmatch.js`）：正文声称数字与题注/表体数值核对，产出 absent / drift / ambiguity / unit / direction / dangling / unmatched。配对保守：无法唯一对应时报 unmatched，绝不编造冲突；`\%` 转义、`\cite` 键、年份、`$公式$` 均正确处理。
- **`polish_voice`**（`lib/voice-store.js`）：作者声音画像按项目持久化。采样作者稿件合成加权 baseline，并把**逐条采纳/否决决定**回流成偏好（同 id 幂等、零改动丢弃）；习惯短句带依据与置信度，样本不足时只报 low 而不硬编；损坏文件先备份再重建。`polish_rewrite` 会把画像与段落模具一起注入改写契约。
- **`polish_apply action=batch`**（`lib/groups.js`）：结构化改动的**规则化批量采纳**。按 kind/tell/risk/size/section 分组（可交叉），用 include/exclude/尺寸窗口/prefer 生成决策，`dryRun` 预览「采纳 X / 跳过 Y」与逐行对照，确认后落地；每条应用后重算全文数字与引文指纹，动到事实即回滚并报 `conservation`。
- **`.polishrc.json`**（`lib/rc.js`）：项目级检测器配置。四层优先级（默认 < preset < `.polishrc` < 工作区守卫规则 < 单次调用），每个生效值可回答来源；JSONC 宽容解析（注释、尾逗号，字符串内 `//` 不误删）；未知键与非法阈值只 warning 不致命；`forbidden` 与守卫规则合并去重而非互相覆盖。
- **误报回归语料库**（`corpus/` + `lib/corpus.js` + `test/corpus.mjs`）：64 条真实样本 / 11 个探针 / 23 个家族，逐条真回放。带 `knownIssue` 的条目断言的是「当前仍然错」，规则修好后哨兵立即变红逼你摘掉豁免。
- **属性测试**（`test/property.mjs`）：10 条不变量 × 数百随机输入（含 LaTeX 危险字符、全角标点、emoji）+ 自动缩小与可复现 seed。
- 面板增强（`lib/panel.js`）：引用支撑矩阵（缺口高亮、键盘可达、无数据给引导）、按类别整组采纳/跳过 + 逐条否决保留、dry-run 预览条、作者声音画像卡；diff 中数字/引文加底纹，数值变化标 `factwarn`。

### 修复

- **`polish_apply action=patch` 真机必然失败**：`rejected` 被返回成数字而 schema 声明为数组（DSH 判 `returned invalid output`）。patch 通道改为省略该字段，计数走 `patchSkipped`。
- **`polish_versions` 的 restore / set / states 真机必然失败**：返回体含未声明的 `file`、`snapshotId`（`additionalProperties:false`）。已补声明。
- **`\cite{a_b}` / `\ref{tab:x_2}` 键内的下划线被 lint 判为裸 `_`（FAIL）**：现在键名内部等长掩码后再扫裸字符，偏移不变。
- **`a unified` 被误判并建议改成 `an unified`**：u 开头的词改按音系形状判定（`uni-/use-/uti-` 类为 /juː/ → a；`un-` 前缀等 → an），无法确定时**不报**，不再给错误建议。
- **`polish_bib action=context` 等七个 action 从未进入运行实例**：link 安装的插件改源码后需换模块代际（remove+install），本次已重新加载并实测。

### 工程

- `test/smoke.mjs` 在工具注册处包了一层**返回值 vs output schema** 校验器（类型、未声明字段、`undefined`/非有限数），把「测试全绿、真机报错」这一类缺陷变成测试期失败。
- `lib/patch.js` 新增 `locatePatch`：offset 漂移时在 ±64 字符窗口内**唯一**匹配才重定位，零匹配/多匹配一律跳过并报 `original-mismatch` / `original-ambiguous`，绝不猜位置。

## 1.27.0 及更早

- **1.27.0**：英文教练增加 Methods/Results 时态一致性（图表陈述的现在时豁免）与相邻段落衔接，两条规则同步进英文改写契约。
- **1.26.0**：章节感知的英文改写提示词，段落级评估随结果返回。
- **1.25.0**：新增 `polish_english` 英文学术写作教练（段落统一性 / 句长节奏 / 名词化 / 缩写 / IMRaD move）。
- **1.24.0 / 1.23.0**：行索引抽为共享模块并用于公式分段、引用与数学扫描；26 万字符稿的数学检查从 81 秒降到 74ms，38 万字符稿 preflight 从 4.5 秒降到 0.36 秒。
- **1.22.0**：审计待办去重、WARN 仍然提醒、评分与章节模板标识独立解析。
- **1.21.0 / 1.20.0**：preflight 复用已测扫描；同一份归约接入 `polish_pipeline` 成稿、`polish_audit` 报告与面板审计看板。
- **1.19.0**：新增 `polish_preflight` 投稿前一键体检（lint/refs/math/template/rubric/trace/grammar/bib 归约成单一结论与 0–100 准备度）。
- **1.18.0**：新增 `polish_grammar` 规则型英文用法体检。
- **1.17.0 / 1.16.0**：`polish_lint` 增加单子节、短章节、被动密度、不可比形容词、冗余缩写；引入 TeXtidote 结构规则、公式环境掩码与中文引用修复。
- **1.15.0**：新增 `polish_bib` 文献库体检（biblint 规则）。
- **1.14.0 及更早**：确定性诊断与守恒校验、`polish_lint` 交付门、`polish_caption` 题注、GPT 三族句式指纹与 `repair`、人味七维与 `deai`、术语表与分支、批量队列、快照与逐段审核看板、云端多模型编排与差异化路由、审计看板单一数据源。
