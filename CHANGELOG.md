# Changelog

本项目遵循语义化版本；`polish_*` 工具的返回体在 `output schema` 里声明，破坏性改动会在此明确标注。

## 1.53.0 — 2027-01-01

### 新功能 — 二次验证九模块 + `.polishrc verify` 项目策略 + 流水线自动验收

- **`lib/verify.js`：质量层 7 → 9 个模块。** `VERIFY_MODULES` / `DEFAULT_VERIFY_CHECKS` 新增：
  - `english`（英文学术写作教练）：复用 `assessEnglish`，原样采用其 0–100 分与 `pass/warn` verdict；`hotspots`（`opening_repeat`/`length_uniform`/`nominalisation`/`acronym_unexpanded`/`paragraph_drift`/`move_missing`/`tense_mixed`/`paragraph_cohesion`）归一为 `module:'english'`、`id:kind`、`severity: medium|low` 的问题项；`metrics` 带识别章节、句/段/词数、建议数与未列出数。`acronyms` 允许/强制展开表与 `detect.sentenceRhythm`/`nominalisation` 开关经 `options` 透传。
  - `discourse`（跨段模板）：复用 `scanDiscourse`，风险分反向归一为质量分 `100 - score`；`rows` 的 `closer-monotony`/`tail-hedge-repetition`/`transition-spam`/`bridge-streak`/`opening-monotony`/`uniform-paragraphs`/`uniform-length`/`loop-paraphrase` 映射为 `id: discourse_<rule>` 的问题项，带首段行号、消息与修法；`metrics` 含风险分、段/句数、段落 CV、模式数与种类数。`discourseLimits` 透传 `.polishrc` 阈值。
  - 两个新模块默认参与 `normaliseChecks`、前后模块表、综合均分、`introduced/preexisting` 溯源与雷达图（`verify-view.js` 按模块数动态绘制，新增指标中文标签）。`polish_verify` 的 description 与 `checks` 参数说明同步为 9 个模块。
- **`.polishrc` 新增顶层 `verify` 段**：`{ checks: string[], strict: boolean, maxScoreDrop: number }`。`lib/rc.js normalizeRc` 做白名单/类型校验：`checks` 字符串小写去重、非字符串或空白项忽略并 warning、空列表按默认全部；`strict` 必须布尔；`maxScoreDrop` 必须非负有限数；未知子键/非对象段逐项 warning 且不致命。`mergeRc` 合并进 `effective.verify`、记录 `sources.verify` 与 `overridden`，`describeRc` 显示生效策略。
- **`index.js` 的新助手**：`verifyPolicyFrom(eff)`、`discourseLimitsFrom(eff)`（`polish_report`/`polish_discourse`/`polish_verify` 三处共用，消除重复）、`verifyInputsFrom(eff, config)`（`.polishrc` 阈值/词表/detect/acronyms/discourse 限值 → `verifyRevision` 选项，`polish_verify` 与流水线验收同源）。`polish_verify` 的 `checks`/`strict`/`maxScoreDrop` 优先级改为「显式参数 > `.polishrc verify` > 内置默认」；返回体新增 `maxScoreDrop` 字段（schema 同步）便于核对。
- **`polish_pipeline(write=true)` 自动二次验收**：在写 `.polished.*` 并跑完 `lint`/`preflight` 后，把原文件与成稿按 `.polishrc`/`guard-rules` 同一套配置跑 `verifyRevision`（默认 9 模块，受 `verify.checks/strict/maxScoreDrop` 控制），返回值新增 `verify` 对象（`verdict/summary/scoreBefore/scoreAfter/scoreDelta/checks/introduced/improvedModules/regressedModules/blockers/warnings/reportRel`），离线 HTML 报告写入 `.dsh-paper-polish/verify/verify-<内容哈希>.html` 并追加到 `artifacts`；`render` 显示「二次验证（polish_verify）」行。该报告为参考摘要，不阻断流水线写稿，也不改变原有三个产物的名称与内容（`runPipeline` 库层与 `files.mjs` 断言不变）。
- **文档/文案**：`package.json`（1.53.0 + description）、`README.md`（工具表、verify 章节、v1.53.0 小节、开发验证计数）、`安装说明.md`、`locale/zh.json` 与 `locale/en.json` 的 `meta.description` 从 7 模块更新为 9 模块（含新模块 id）。

### 测试与文档

- 新增 `test/verify2.mjs`（**36 条断言**）：9 模块注册；`english` 命中 `acronym_unexpanded` 且 `acronyms.allow` 豁免；`discourse` 命中模板并验证 `100 - 风险分` 归一、计数/种类指标与 `preexisting`/`regressedModules` 归因；`verifyRevision` 新模块子集与 acronyms 透传；`.polishrc verify` 合法值、非法值逐键 warning、合并来源与 call 层覆盖；挂载 `polish_verify` 的项目默认/显式覆盖/schema/modules 动作；挂载 `polish_pipeline(write=true)`（隔离假 llm）自动生成 `verify` 摘要、遵守 rc、写出并登记 HTML 报告、render 显示验证行、原有三产物不变。
- `test/verify.mjs` 的默认模块数与 `action:'modules'` 断言从 7 更新为 9（仍 85 条断言）。
- 全量 **41 套件 / 2014 条断言全绿**（原 40 套件 / 1978 条）。

## 1.52.0 — 2027-01-01

### 新功能（分支 `feat/verify-viz`）— 检测模块 + 润色结果二次验证 + 可视化报告

新增工具 **`polish_verify`**（第 35 个工具）与三个库模块；纯本地确定性运行（零 token），不改写用户稿件，只把自己的报告写进 `.dsh-paper-polish/verify/`。

- **`lib/verify.js`** — 二次验证引擎：
  - `runDetectors(text, options)`：对一段文本跑 7 个可勾选的质量检测模块并统一归一成「0–100，越高越好」的分数与 `issues[]`：`scan`（表达与可读性）、`lint`（交付写作门）、`grammar`（语法搭配）、`stats`（统计体例）、`trace`（AI 痕迹）、`gpt`（GPT 句式指纹）、`humanize`（人味六维；当 trace/gpt 同轮已测时以 `precomputed` 复用、不重复扫描）。
  - `verifyRevision(before, after, options)`：有原稿时同时跑**保真层**（`guardUnit` → 事实 violations + 公式字节隔离 + 假设句保护 + 锁定短语 + 禁用词 + 保留率/改动比）与**质量层前后对比**；给出综合分 `scoreBefore → scoreAfter`（模块均分）、`improvedModules` / `regressedModules`、`is required` 的模块对比表；问题按 `module|id|原文片段前 36 字` 在原稿结果中查重，标 `origin: introduced（润色新引入）| preexisting（原稿已有）| single（单稿）`，`introduced` 分 high/medium/low 计数。
  - **裁决规则**：`fail` 只给硬失败（事实 violations + `formula_drift` / `assumption_touched` / `locked_phrase_lost` / `forbidden_used` / 守卫 `low_retention`）；`warn` 给实质风险软提示（`entity_added` / `claim_weakened` / `length_grew` / `term_drift` / `lang_shift`）与质量层回归（新增 lint FAIL、新引入 high 问题、综合分下滑超 `maxScoreDrop`（默认 8）或小幅下滑 >2）；`strict: true` 时把新增 lint FAIL / 新引入高严重度问题 / 显著质量下滑升级为 `fail`。**仅参考提示**（`length_shrank` 删套话缩短、`sentence_count`、`style_regressed` / `style_added` / `longer_sentence`）保留在 `advisories` 并标 `informational: 1`，**不拉低 verdict**——去套话越成功越是 PASS（实测良性去套话 78.4 → 93.9 判 pass；灌水加 AI 腔默认 warn、strict fail）。
  - 其他：`metrics` 汇总关键前后值；`formulas` 多重集对比（不变/丢失/新增）；`paragraphs` 段落对齐概览（相似度、增删词块、前后预览）；`compareFormulaSpans`、`normaliseChecks`、`DEFAULT_VERIFY_CHECKS`、`VERIFY_MODULES` 导出；`allIssues` 以**非枚举属性**挂载（HTML 渲染拿全量、JSON 返回不含它、不占模型上下文）；全流程无时钟/随机数，同输入逐字节可复现。
- **`lib/verify-view.js`** — 可视化渲染：
  - `renderVerifyHtml(report, { before, after })`：单文件离线 HTML（内联 CSS + 内联 SVG + 少量原生 JS，零外链）：PASS/WARN/FAIL 徽章与综合分环形仪表盘、6 张核心指标卡、**7 模块 SVG 雷达图**（原稿灰虚线 vs 润色稿彩色多边形）+ 模块对比表 + 可展开细项指标、阻断/告警/参考提示、**可筛选问题清单**（全部/仅新引入/高/中/低 + 模块下拉 + 关键词搜索）、段落变化概览、**全文内联词级高亮 diff**（复用 `renderInlineHtml`，公式块单独隔离）、公式核对列表、并排全文折叠、判定规则说明、一键复制 Markdown。所有用户文本 HTML 转义，内嵌 JSON 把 `<` 转义为 `\u003c` 防止 `</script>` 突破，重复渲染字节一致。
  - `renderVerifyMarkdown(report)`：同结构的 Markdown 报告（表格管道 `|` 转义）。
- **`index.js` — `polish_verify` 工具**（`apply()` 中经 `ctx.effect` 注册）：参数 `before` / `beforeFile` 与 `after` / `afterFile` / `text` / `file` / `format` / `checks` / `strict` / `maxScoreDrop` / `minRetention` / `protectedPhrases` / `forbidden` / `write`（默认 true）/ `outDir` / `markdown` / `includeHtml`（默认 false）/ `limit` / `diffLimit` / `autoOriginal` / `action: verify|modules`。默认把 HTML 写到 `.dsh-paper-polish/verify/verify-<内容哈希10位>.html`（同内容幂等、不堆文件），返回精简 JSON + `reportPath`/`reportRel`；`file` 是 `*.polished.*` 且未给原稿时自动匹配同名原稿（找不到则回退单稿并在 notes 说明）；`outDir` 经 `insideWorkspace` 防越界；`write:false` 只算不写；`includeHtml:true` 才回传 HTML 全文。同源读取 `.polishrc.json`（阈值/词表/`detect.*`/`words.forbidden`）与 `guard-rules.json`（`protectedPhrases`/`forbiddenKeywords`/`minRetention`），并返回 `configReceipt`。
- **修复存量 bug（由新测试撞出）**：`lib/rc.js` 的 `mergeRc()` 只读 `layers.rules.forbidden`，而 `loadRules()` 返回的是 `forbiddenKeywords` ——导致 **`guard-rules.json` 的禁用词从未进入合并结果与 `words.forbidden` 告警**（`rc.mjs` 此前只测了 `minRetention`）。现同时接受 `forbiddenKeywords` 与 `forbidden`，`.polishrc` 的 `words.forbidden` 与 `guard-rules.json` 的禁用词真正合并去重（并触发原有 `words.forbidden` 合并告警）；`test/verify.mjs` 加了 `mergeRc` 字段契约断言与工具级 `.polishrc`/`guard-rules.json` 贯通断言。

### 测试与文档

- 新增 `test/verify.mjs`（**85 条断言**）：模块选择；良性去套话 PASS / 数值增删 FAIL / 公式漂移 FAIL / 锁定短语与禁用词 FAIL；仅质量倒退非 strict WARN、strict FAIL；preexisting vs introduced 溯源；`maxScoreDrop`、`limit`/`omitted`、未知 checks；单稿模式与空输入；确定性；HTML 自包含无外链、SVG 雷达图、内联 diff、`</script>` 与 `<img onerror>` 注入被转义；Markdown 管道转义；挂载工具 modules 动作、写盘幂等与 md 伴生、`includeHtml`、`*.polished.*` 自动匹配原稿、`autoOriginal=false`、缺原稿/缺润色稿报错、`outDir` 越界拒绝、`.polishrc words.forbidden` 与 `guard-rules.json forbiddenKeywords` 贯通；每个分支过 `output.schema` 与 `output.render`。
- `test/schema-contract.mjs` 增加 `polish_verify` 专项 11 组分支用例：**35 个工具、145 次真实 `execute` + `render`、40 条断言**（原 34 工具 / 134 次 / 39 条）。
- `test/robustness.mjs` 的工具数断言改为动态（中文数字/英文单词按实际工具数计算），继续守住 locale 与已挂工具名册同步（现为 35 工具）。
- `test/smoke.mjs` 清单与数量断言更新为 35 工具。
- `locale/zh.json`、`locale/en.json` 补 `polish_verify` 说明并更新为「三十五个工具 / thirty-five tools」。
- 全量 **40 套件 / 1978 条断言全绿**（39 套件 1892 断言 → 40 套件 1978 断言）。
- README 新增「润色二次验证与可视化报告（v1.52.0）」章节（用法、两层检测、判定规则、报告内容）；工具表、开发验证数字同步；`package.json`、`安装说明.md` 同步到 1.52.0。

## 1.51.2 — 2027-01-01

### 清理与加固 — 旁支开发前的代码卫生体检

对全部源码跑了一遍静态卫生审计（模块依赖图、未使用 import、从未被外部引用的 export、模块级可变状态、原型链查表、写盘点、`console.*`、TODO），逐项清理并加固：

- **删除纯死定义（全仓零引用）**：`lib/apply.js FORMAT_IDS`、`lib/cache.js limitsNow()`、`lib/grammar.js GRAMMAR_RULE_COUNT`、`lib/lint.js FULLWIDTH` 与 `LINT_FULLWIDTH`、`lib/rules.js EN_CONNECTIVES` / `ZH_CONNECTIVES` / `OPENER_LENGTH`、`lib/text.js flesch()`、`lib/trace.js TRACE_SYLLABLES`（连带去掉 trace.js 不再使用的 `syllables` import）、`lib/versions.js getUnitStates()`。
- **收回多余 `export`**（只在定义文件内部使用、外部从未 import 的符号，避免被旁支误当公共 API）：`corpus.js` 四个常量、`formula.js FORMULA_ENVS`、`glossary.js GLOSSARY_RELATIVE / preferredForm`、`gpt.js GPT_SAFE_TELLS / GPT_CHANGE_TELLS / tellFor / EMDASH_RULE / GPT_ACADEMIC / GPT_CHAT`、`groups.js GROUP_DIMENSIONS`、`guard.js SOFT_REASONS`、`math.js meaningCore`、`presets.js PRESETS / resolvePreset`、`queue.js QUEUE_RELATIVE`、`rc.js DETECT_KEYS / stripComments`、`trace.js traceLexical`、`versions.js SNAPSHOTS_DIR / saveVersions / readSnapshot / countStates`。
- **删除未使用 import**：`lib/revise.js` 的 `check`、`test/gpt.mjs` 的 `GPT_CHAT`/`GPT_ACADEMIC`、`test/preflight.mjs` 的 `checkGrammar`。
- **删除停用的调试脚本**：`test/_meas.mjs`（一次性 gpt/humanize 数值测量稿），并从 `test/run-all.mjs` 的 `EXCLUDE` 去掉该条目。
- **原型链键防误命**：外部字符串做白名单/查表时原来用 `obj[key] !== undefined`（`toString`、`constructor`、`__proto__` 会命中原型链）统一改为 `Object.hasOwn(obj, key)`——`presets.js`、`revise.js`（mode）、`rubric.js`（template）、`template.js`（template）、`vocab.js`（domain）、`state.js`（guard verdict / job kind）、`corpus.js`（严重度表 / 观察键）。实测修复前 `withPreset(cfg,'toString')` 返回 `{id:'toString'}` 且所有阈值丢失、`auditRubric(text,{template:'constructor'})` 直接异常；修复后都回退到默认（general / cumcm）。
- **术语表分支名加固**：`glossary.js` 的 `branches` 改为 `Object.create(null)`，所有分支读写改 `Object.hasOwn`，`__proto__` / `constructor` 现在是合法的普通分支名，不再命中 `Object.prototype`，也不会污染原型。
- **并发写盘加固**：`lib/store.js writeText` 临时名加随机后缀（原 `.tmp-<pid>` 同进程并发写会共享同一临时文件）、失败时清理残余临时文件；并新增按解析后目标路径的进程内 FIFO 写锁——同进程并发写同一文件时 Windows 的 rename 覆盖偶发 `EPERM`，robustness 测试连跑时实际抓到过一次写入失败，加锁后 10 轮全过且最后一个调用方胜出。
- **locale 文案更新**：`locale/zh.json` / `locale/en.json` 的 `meta.description` 还是 22 工具时代的旧文案；更新为当前 34 个工具（补 `polish_lint` / `caption` / `bib` / `grammar` / `stats` / `preflight` / `report` / `discourse` / `figmatch` / `voice` / `english` / `gpt` 六维等）、加入 `.polishrc.json` 说明，并把「二十二个工具 / twenty-two tools」改为「三十四个 / thirty-four」。

### 测试与文档

- 新增 `test/robustness.mjs`（**33 条断言**）：preset/rubric/template/vocab 的原型键回退与正常值；glossary 的 `__proto__`/`constructor` 分支全链路（create/overwrite/duplicate/delete/materialise/branchRows/sync/write/push）及原型未污染；state 忽略未知 verdict/kind；8 路并发写同一路径全部成功、最终内容为最后一个写入者且无 `.tmp-*` 残留；拒绝把纯文本写入 `.docx`；两份 locale 均声明当前工具数并点名全部已挂载工具。
- 全量 **39 套件 / 1892 条断言全绿**（38 套件 1859 断言 → 39 套件 1892 断言）。
- README 新增「旁支开发指南」一节（新增工具/检测器/`.polishrc` 槽位的接入清单、契约测试门、卫生约定），测试数字同步到 39/1892；`package.json`、`安装说明.md` 同步到 1.51.2。
- 审计中确认但未改动的设计项：`lib/state.js` 与 `lib/cache.js` 是进程内模块级单例（`state.workspace` 只是面板展示用的最近工作区线索，不参与计算）；`lib/cache.js` 的 key 由 provider/model/参数/system/user 全文哈希组成，术语表或守卫文本变化会自然产生新 key；`index.js` 的面板 `reportCache` 按 `cwd` 命中、45 秒 TTL 属有意的派生缓存。

## 1.51.1 — 2027-01-01

### 修复 — 两处工具输出 schema 与真实返回值不一致（线上真机调用暴露）

给宿主注册的每个工具都会用 `output.schema` 校验 `execute` 的返回值；校验不过时**整个工具调用直接报错**，尽管库函数已正常算完。对 1.51.0 做线上验证时，`polish_english(action="assess")` 在普通段落（未识别到 IMRaD 章节）上触发了 `tool "polish_english" returned invalid output: "value.section" must be a string`。随后用自建校验器对全部 34 个工具跑了 **1,332 组**（多语言文本 × 格式 × action，含空输入/回退分支）真实 `execute` 结果校验，定位到全部两处不一致：

- **`polish_english`**：`assessEnglish` 在识别不出章节时返回 `section: null`（空文本分支也是 `null`），而工具 schema 写的是 `section: { type: 'string' }`。
  - 修复：库层 `assessEnglish` 保持原契约不变，只在 `polish_english` 工具出口归一化为 `section: out.section ?? ''`（未识别即空串）。
  - 同步修正 `render`：`v.section || '未识别章节'`（原 `v.section ?? '未识别章节'` 遇到 `''` 会渲染成空白）。
- **`polish_caption`**：`action='echo'` 返回 `captionRefEcho` 的完整结果（含字符串 `note`，`render` 也用到 `value.note`），但 schema 设了 `additionalProperties: false` 且漏声明 `note`。
  - 修复：在 `polish_caption.output.schema.properties` 补上 `note: { type: 'string' }`。

### 测试

- 新增 `test/schema-contract.mjs`（**39 条断言**）：挂载全部工具，断言 34+ 工具均声明 `output.schema` 与 `output.render`；对全部 34 个工具用代表性输入（TeX 正文 / 无标题英文段落 / 中文 Markdown / 空文本 / 各工具的 action 分支）跑 **134 次真实 `execute` + `render`**，用内置 JSON Schema 子集校验器逐份比对 `output.schema`（含 `additionalProperties: false`、`required`、`enum`、`oneOf`、嵌套 items）并要求 `render` 不抛错且非空；另 3 条显式断言钉住 `polish_english` 未识别章节返回 `''` 且渲染含「未识别章节」、`polish_caption` echo 带字符串 `note`。测试不写工作区文件、不调云端模型（llm 全部 stub）。
- 全量 **38 套件 / 1859 条断言全绿**（37 套件 1820 断言 → 38 套件 1859 断言）。

## 1.51.0 — 2027-01-01

### 优化 — 第四轮：数学符号、英文教练、评分点探针

v1.50 之后再采样（2,482 个样本），热点落在 `collectSymbols`（6.2%）、`assessEnglish` 的句子内容扫描、`auditRubric` 每个评分块重复处理整篇 fallback 文本。三处改动均保持输出逐字节不变；对 242,751 字符 TeX 草稿用改前副本交替五轮取中位数：

- **`lib/math.js` `collectSymbols`**：检查每个符号匹配时都调用 `lines.at(...)` 做二分查找并交给 `add()`，但 `add()` 只在首次登记时用这一行；同一字母在长稿重复上万次，绝大多数查找被丢弃。改为仅首次出现（`map.get(key) === undefined`）时解析行号并走 `add()`，重复出现按 `add()` 的同一规则累加 `count`、去重 `subscripts`。`inspectMath` 90.3 → 88.8 ms（中位数，−1.7%，此行查表在 prose fallback 上收益最明显）。
- **`lib/english.js` `assessEnglish`**：
  - 新增每调用一次的 `contentCache` / `contentOf()`：`content(s)` 每个句子做一次正则+Set 构造，而段落统一性（§5）与段落衔接（§8）会对同一句子各扫一次；现在同一句子只算一次。
  - `opening()` 不再 `split().slice(0,2).map()` 分配中间数组，直接取前两个词的字母过滤结果，拼接与 `trim()` 结果等价。
  - 时态检测 `[...probe.matchAll(PRESENT_VERBS)].length` 改为 `(probe.match(PRESENT_VERBS) ?? []).length`（只要个数，不需要 match 对象）。
  - `assessEnglish` 39.7 → 30.4 ms（−23%）。
- **`lib/rubric.js` `auditRubric`**：没有匹配到章节标题的评分块会把**整篇稿件**当 fallback 重新处理一遍——之前每个这样的块都重新 `toLowerCase()`、重新 `match(/\d+(?:\.\d+)?/g)`、重新 `firstEvidence()` 切句+小写；改为复用循环外已有的 `lower`、按需缓存 fallback 的 `evidenceSentences(source)`，并且只对 `needNumbers` 的块做数字匹配。`auditRubric` 37.8 → 25.6 ms（−32%）。
- **全量 report**：同一草稿 415.6 → 402.0 ms（中位数，−3.3%；最小值 415.0 → 395.7 ms，−4.7%）。`lint` / `trace` / `gpt` / `scan` 本轮未改，五轮读数差异在机器噪声范围内。

### 测试与文档

- `test/perf-parity.mjs` 从 34 条扩到 **41** 条：`inspectMath` / `assessEnglish` / `auditRubric` 重复运行逐字节一致；`inspectMath` 重复符号保留首次出现行号与完整计数、后出现符号报自己的行；`assessEnglish` 的 stats 句/段计数；`auditRubric` 评分块非空且结果 JSON 无损。
- 差分验证（临时脚本，已清理）：语料库全部样本 + 构造的长稿，对 `inspectMath` / `assessEnglish` / `auditRubric`（含 mcm / cumcm / generic 三档）共 **365** 份输出与改前逐字节一致；大稿七项输出指纹（含 rubric blocks/todos）一致。
- 全量 **37 套件 / 1820 条断言全绿**（1813 → 1820，固定 seed 1683702560）。
- README 测试清单与验证数字、package.json、安装说明同步到 1.51.0。

## 1.50.0 — 2026-12-31

### 优化 — 第三轮：文本切分 / 可读性电池 / scan 热点

v1.49 之后再次 CPU 采样（1,642 个样本，较 v1.48 的 1,899 少约 14%），剩余热点集中在 `collectSymbols`、`pushParagraph`/`isBoundary`、`readability`/`syllables`/`syntaxComplexity`、`scan` 的逐句家族数组、`splitProseSentences` 的逐字符循环。本版继续做行为不变的优化；对 242,751 字符 TeX 草稿用改前副本交替三轮取中位数：

- **分句只访问候选字符**（`lib/text.js`）：
  - `pushParagraph` 原来对每个字符调用 `isBoundary`；只有 `。！？；…!?.` 可能成为边界，改为模块级全局正则 `BOUNDARY_CANDIDATE` 找候选位置，再对这些位置做完整判定（含 ASCII 句点的小数/缩写/编号排除）。
  - `splitProseSentences` 同样从逐字符 while 改为 `PROSE_CANDIDATE`（`。！？；!?\n.…`）驱动；空白行判定由 `source.slice(i)` + `/^\n[ \t]*\n/` 改为 sticky 正则 `BLANK_LINE_AFTER_NL`（不再每遇换行切一份余文）。ASCII 标点串分类后把 `lastIndex` 移到串尾。
  - 结果：`splitSentences` ×6 17.4 → 11.9 ms（−32%）；`splitProseSentences` ×6 28.5 → 14.9 ms（−48%）。
- **可读性电池**（`lib/text.js`）：
  - `syllables()`：纯 a–z 词跳过 `replace(/[^a-z]/g,'')`；元音组计数由 `match(/[aeiouy]{1,2}/g)` 数组改为一次码元循环（k 个连续元音 → ⌈k/2⌉ 组，与原正则逐词一致）。
  - `readability()` / `flesch()`：`for (const m of body.matchAll(WORD))` 改为 `body.match(WORD)` 后直接遍历字符串（不需要下标）；字数统计 `w.replace(/[^A-Za-z]/g,'').length` 改为 charCode 计字母。
  - `syntaxComplexity()`：`[...body.matchAll(SUBORDINATORS)]` → `body.match(SUBORDINATORS)` 只取个数；determiner 用 `exec` 循环，不再先建 `starts` 数组。
- **scan**（`lib/scan.js`）：三种语言情形（latinHeavy / cjkHeavy / 混合）的 family 列表从每句新建 5–8 个元组改为循环外各建一次；输出顺序与内容不变。`scan` 242k 字符 236.2 → 197.1 ms（−17%）；`runReport` 全探针 712 → 667.4 ms（−6%）。
- **trace / math 微调**：`traceScore` 的「评价无数据」检查把便宜的关键词正则放到 `extractNumbers` 前面（短路）；`repeatedGrams` 去掉不可能成立的守卫并用字符串拼接代替 `slice+join`；`cleanFormulaBody` 在无 `\` 的行内公式上直接返回，省两次全局替换。这几项收益在测量噪声内（±5%），保留是因为代码更直接。
- **顺带记录**（未改，行为依赖已确认）：`inspectMath` 在没有任何公式 span 时会退回对整个源文本跑符号正则——英语散文会被报出 `a`/`s`/`e` 之类「未定义符号」。语料库 `math-symbol-overload-caught` 依赖无 `$` 文本上的符号检测，所以不是死代码，留待单独设计「无定界公式」的入口。

### 测试与文档

- `test/perf-parity.mjs` 从 26 条扩到 **34** 条：新增 `splitProseSentences` 的小数/缩写/软换行/空行分节/CJK 终止符/连续标点串与偏移回切，`syllables` 的启发式计数冻结断言。
- 差分验证（临时脚本，已清理）：语料库全部样本 + 样例 + 4,000 条随机字符串共 12,522 份输出（`splitSentences` / `splitProseSentences` / `counts`；外加语料上的 `traceScore` 与 `inspectMath`）与改前逐字节一致；另 397 份 `readability` / `syntaxComplexity` / `flesch` / `scan` 输出一致。
- 全量 **37 套件 / 1813 条断言全绿**（1805 → 1813，固定 seed 1683702560）。
- README 测试清单与验证数字、package.json、安装说明同步到 1.50.0。

## 1.49.0 — 2026-12-31

### 优化 — 第二轮热点清理（匹配器预编译、定位缓存、脚本计数）

v1.48 之后重新采样（6 次全量 `polish_report`，1,899 个样本），热点转移到 `lint.anchorOffset`、`traceScore` 的词法循环、`gptSignature` 的逐句豁免正则，以及 `splitSentences` 的收尾合并。本版继续做行为不变的优化。

- **`lib/trace.js`**：`traceScore` 的逐句词法循环每句 × 每个词法模式都 `new RegExp(pattern, 'i')`；改为每次调用预编译一次（`lexicalMatchers`），句子循环只做 `.test()`。同一 242,751 字符草稿：`traceScore` 119.4 → 106.4 ms（−11%）。
- **`lib/gpt.js`**：
  - 带上下文豁免的 tell 每句都 `new RegExp(tell.exempt.source…)`；改为每次调用预编译一次 `exemptPatterns`（按 tell id 存 Map）。
  - `detectLang()` 从两次全局 `match(...g)`（为每个字符分配数组项）改为 charCode 计数（CJK U+3400–U+9FFF、拉丁 A–Z/a–z，阈值不变）。
  - `lineStarts()` 改为 `indexOf('\n')` 循环。`gptSignature` 同一草稿 141.8 → 122.1 ms（−14%）。
- **`lib/lint.js`**：
  - `anchorOffset()` 新增可选第三参 `cache`；`lintText` 每次调用建一个 memo，17 处定位都走它——同一条摘录常被多条规则（hedge / passive / wording…）重复锚定，每次未命中都要全稿 `indexOf`。`lintText` 同一草稿 237.8 → 142.9 ms（−40%）。
  - `detectLang()` 同 gpt 改为 charCode 计数。
- **`lib/text.js`**：`mergeTiny()` 去掉末尾的二次 `.map(item => ({...item, index}))`（在入队时直接给 1-based `index`）；tiny 判定从 `text.replace(/\s/g,'').length < 3`（每句一次正则+分配）改为 `nonWhitespaceLength(text, 3) < 3`（charCode 循环，空白码位集合与 ECMAScript `\s` 一致）。`splitSentences` 6 次全文 22.6 → 18.3 ms（−19%）。
- **全量体检**：同一草稿 `runReport` 全探针 882.9 → 778.2 ms（−12%）；三轮交替测量取中位数。
- **死代码清理**：删除 `index.js` 中 8 个未使用的 import（`classifyUnit` / `routesForUnit` / `TASK_STATES` / `saveVersions` / `getUnitStates` / `parseBib` / `detectSection` / `pickVocabulary`）与 `lib/vocab.js` 的 `EN_CONNECTIVES` / `ZH_CONNECTIVES`（全仓扫描无其他未使用 import）。

### 测试与文档

- `test/perf-parity.mjs` 从 20 条扩到 **26** 条：新增 lint/trace/gpt 同源重复运行逐字节一致（memo/预编译不携带跨调用状态）、中英混排的 gpt 与 lint 语言判定仍为 mixed、trace 的重复 n-gram/开头风险跨次稳定。
- 对照验证：本轮改动的「前后副本」对同一 242,751 字符草稿输出指纹（lint findings 列表+stats、trace 分数/stats/signals、gpt 分数/stats/families、splitSentences 单元偏移）完全一致。
- 全量 **37 套件 / 1805 条断言全绿**（1799 → 1805，固定 seed 1683702560）。
- README 测试清单与验证数字、package.json、安装说明同步到 1.49.0。

## 1.48.0 — 2026-12-31

### 优化 — 热点路径去重复计算（行为不变的性能与代码整洁）

v1.47 功能收口之后，对一次全量体检（268,783 字符 TeX 草稿、`polish_report` 全探针）做 CPU 采样，热点集中在文本层与术语匹配的重复工作：`lineIndex` 逐字符建索引、`counts()` 每个句子把字符串展开成码点数组、`splitSentences` 逐字符 `+=` 拼串、`mentions()` 每次 `new RegExp`、`assess()` 内部重跑 trace/gpt。本版逐个处理，全部以「同样输入同样输出」为前提。

- **术语匹配器缓存**（`lib/glossary.js`）：`mentions()` 的拉丁词整词正则只取决于形式字符串，改为模块级有界缓存（4096 条，满则清空）；`mentions` 导出供测试。对照实测（200 条术语 × 529 段）：`glossaryBlock` ×529 从 426 ms 降到 191 ms（−55%）；`auditText` ×100 从 74 ms 降到 36 ms（−51%）。`polish_glossary audit / conflicts`、pipeline 逐段注入与面板术语违反计数共用这条路径。
- **体检探针复用测量**（`lib/humanize.js` + `lib/report.js` + `index.js`）：`assess()` 新增可选 `options.precomputed.{trace,gpt}`；`runReport` 把本轮已经跑过的 trace / gpt 结果交给 humanize 探针——仅当阈值、buzzwords、detect 开关这些影响结果的条件一致，且该探针在本次 `checks` 里时才复用，否则照旧各自重算。`collectRoundAudit`（`polish_audit` 与面板看板）也把自己刚测的 trace 交给 `assess`。同一份 268,783 字符草稿：`polish_report` 全探针从 605.6 ms 降到 438.7 ms（−28%）；单独调用 `polish_humanize` / `polish_trace` / `polish_gpt` 的行为与输出不变。
- **行索引不再逐字符扫描**（`lib/lines.js`）：换行位置用原生 `indexOf('\n')` 循环收集；并按不可变源串做有界缓存（最多 4 个、只缓存 ≤1,000,000 字符的文本），同一份稿件被多个探针连续索引时只建一次。20 次索引 257k 字符从 14.6 ms 降到近 0（命中缓存）。
- **文本层**（`lib/text.js`）：
  - `counts()` 的 CJK 计数从 `[...str].filter(ch => regex.test(ch)).length` 改为 UTF-16 码元范围循环（CJK 表意字都在 BMP），不再为每个句子分配码点数组；20,000 次调用 85.1 → 20.8 ms（−76%）。
  - `splitSentences()` 的分句循环从逐字符 `buffer += body[i]` 改为在边界处 `slice`；6 次全文切分 39.7 → 27.5 ms（−31%）。输出偏移经 3,103 条差分输入验证与原实现逐字节一致。
- **代码整洁**（`index.js` / `lib/rc.js`）：14 个工具 output schema 里重复的 `configPath / configWarnings / ignoredKeys` 三字段抽成 `RC_RECEIPT_PROPS` 一个共享常量（schema 内容不变）；`normalizeRc` 里回环的 slotKey 三元式与 `void note` 一并清理（`acronyms.allow/deny` 的嵌套读取保持原语义）。

### 测试与文档

- 新增 `test/perf-parity.mjs`：**20** 条断言（`assess` 带/不带 precomputed 的完整输出逐字段一致、只给一项时一致、空对象/null 回落；report 的 humanize 探针与独立 assess 同分同判；trace/humanize 阈值不一致时不复用；只跑 `checks:['humanize']` 时不会拿别处的 trace 抄近路；lineIndex 缓存重复调用一致、不同字符串不串、空输入；counts / splitSentences 的计数、文本、偏移与 tiny-fragment 折叠不变）。
- 差分验证（一次性脚本，未入库）：对语料库全部样本 + 样例 + 3,000 条随机字符串比较优化前后的 `splitSentences` / `counts` / `lineIndex`，3,103 条输入零差异。
- 全量 **37 套件 / 1799 条断言全绿**（1779 → 1799，固定 seed 1683702560）。
- README 测试清单与验证数字、package.json、安装说明同步到 1.48.0。

## 1.47.0 — 2026-12-31

### 新增 — `.polishrc` 的 `sections`、`glossary`、`language` 从「被接受」变成「真生效」

v1.45/1.46 把 `limits`、`words`、`detect` 全部接通后，`.polishrc` 还剩三个字段只被解析、没有任何消费者：`sections`、`glossary`、`language`。这一版把它们接通。

- **`sections.require` / `sections.tolerateEmpty` → `polish_template`**（`lib/template.js`）：
  - `require: { slotKey: true|false }`：命中模板槽位时把该槽位提升为必填或降级为可选（例如 journal 的 `limitations` 默认可选，`true` 后缺失报 high `section_missing`；cumcm 的 `appendix` 默认必填，`false` 后可缺）；未知名称且为 `true` 时追加一个新的必填槽位，按字面匹配标题（正则元字符已转义，`A+B` 不会匹配 `AAB`）。项目追加的槽位参与存在性与空节检查，但不参与顺序比较（`.polishrc` 无从知道期刊把自定义章节放在哪里），避免误报 `section_out_of_order`。
  - `tolerateEmpty: { slotKey: true }`（或字符串数组）：该槽位即使低于 `minSectionWords` 也不报 `empty_section`；按槽位 key 或显示标题匹配、大小写不敏感。
  - **journal 模板新增可选槽位 `acknowledgements`**（匹配「致谢 / acknowledg」）：README 里 `tolerateEmpty: { acknowledgements: true }` 这个示例此前没有任何槽位可匹配，现在真正有意义。其余槽位数量与默认必填性不变（journal 的 `stats.expected` 10 → 11）。
  - 调用参数：`polish_template` 新增 `requireSections`（对象，按键合并覆盖 rc）与 `tolerateEmpty`（字符串数组，整体覆盖 rc 的容忍表）；`minSectionWords` 的优先级不变。
  - `templateOptionsFrom(eff)` 同步带上 `require` / `tolerateEmpty`，因此 `polish_report` 的 template 探针、`polish_preflight` 的 template 门、`polish_audit` 与面板看板、`polish_pipeline(write=true)` 的交付门全部和 `polish_template` 一样读项目章节要求。
- **`glossary` → 项目术语只读覆盖层**（`lib/glossary.js` 新增 `withProjectEntries`）：`.polishrc` 的 `glossary` 数组（条目形状与 `polish_glossary action=add` 相同：`zh/en/form/variants/note`）叠加到已存术语表与分支视图之上。
  - 已存条目优先：同 id / 同 zh / 同 en（忽略大小写）/ 同 form 的项目条目不会覆盖表里的写法，写作者仍可用 `polish_glossary(action=add)` 改写；`polish_glossary(action=remove)` 删不掉只存在于 `.polishrc` 的术语（报告 missing，不修改配置）。
  - `add` / `remove` / `branch-*` 只读写已存表，项目条目永不落盘进 `.dsh-paper-polish/glossary.json`；`show / extract / conflicts / audit / audit-abbrev` 读的是叠加后的有效表。
  - 生效面：`polish_glossary` 的只读动作、`polish_rewrite` 的术语硬约束、`polish_translate` 的注入与译后审计、`polish_pipeline`（`projectGlossary` 透传，项目术语之间的冲突会在花 token 之前返回 `blocked-conflict`）、`polish_queue` 入队时把当刻的项目术语快照进任务 `opts`（重试沿用同一快照）、`polish_audit` 与面板看板的术语计数/冲突/违反数。
  - `polish_glossary` 现在也返回 `configPath` / `configWarnings` / `ignoredKeys` 回执（含错误分支；output schema 已声明）。
- **`language: "zh" | "en"` → 默认输出语言**：`polish_rewrite`、`polish_pipeline`、`polish_queue enqueue` 在调用方省略 `target` 时取项目语言；`polish_caption(action=draft)` 省略 `lang` 时取项目语言。显式调用参数一律优先（`target: 'auto'` / `lang: 'en'` 仍按调用方说了算）。`polish_rewrite` 的返回体现在在无可用路由时也带上生效的 `target`（output schema 早已声明该字段）。
- **`.polishrc` 解析更稳**（`lib/rc.js`）：`sections` 不是对象、`require` / `tolerateEmpty` 不是对象、值为非布尔时给出 `configWarnings` 并忽略该项，而不是静默变成 `false` 或在字符串上按字符遍历。

### 测试与文档

- 新增 `test/rc-sections-glossary.mjs`：**53** 条断言。库层覆盖 require 的四种形态（promote / demote / 未知名称追加 / 字面转义）、tolerateEmpty 的对象与数组形式、共享模板不被改写、withProjectEntries 的追加/去重/不变性/冲突/auditText；工具层用真实 `.polishrc.json` 驱动 `polish_template`（rc 生效 + 调用参数覆盖）、`polish_glossary`（show / audit / conflicts / add / remove / 不落盘）、`polish_rewrite`（术语注入计数 + `target` 默认）、`polish_pipeline`（项目术语冲突直接 blocked-conflict）、`polish_report` / `polish_preflight` / `polish_audit` 同源、`polish_caption` 默认语言与显式覆盖、非法 section 开关 warning。
- 全量 **36 套件 / 1779 条断言全绿**（1726 → 1779，固定 seed 1683702560）。
- README 的 `.polishrc` 章节、测试清单与验证数字、package.json、安装说明同步到 1.47.0。

## 1.46.0 — 2026-12-31

### 新增 — `.polishrc.json` 的 `limits` 与 `words` 收口到剩余全部探针

v1.45 的 CHANGELOG 留了一条尾巴：caption / rubric / template / bib 的阈值与 `polish_scan` 对 `words.*` 的消费尚未接入。这一版把它们全部接上，并让 report / preflight / audit / pipeline 交付门与单工具同源。

- **`polish_lint` 的 `limits.shortSectionWords`**（`lib/lint.js`）：TeXtidote `sh:seclen` 的「章节正文过短」阈值不再写死 100；`lintText` 接受 `shortSectionWords`（默认 100，非法值回退），findings 文案直接写出生效阈值。单次调用参数 `shortSectionWords` > `.polishrc` > 100；`lintOptionsFrom` 统一解析，`polish_report` 的 lint 探针、`polish_preflight` 的写作门、`polish_pipeline` 的成稿交付门同步生效。该规则只在 `format=tex` 下运行（TeXtidote 结构组，仍受 `detect.texTidote` / `detect.shortSections` 控制）。
- **`polish_template` 的 `limits.minSectionWords`**（`lib/template.js`）：`empty_section` 阈值（默认 20，按 `sectionWords` 的非空白字符数）可配置；单次参数 `minSectionWords` 优先；issue 的 detail 写出生效阈值。**同时修复一处真实缺陷**：`matched` 槽位从未带上 `words` 字段，`hit.words < 20` 实际是 `undefined < 20`（恒 false），`empty_section` 规则自上线起从未触发。现在 `words` 随匹配槽位一起保存，空节/短节会如实报 `high`（0 字）/`low`。这会让原本「全绿」的短章节稿件多出低危 `empty_section`，属于把死规则修活，不是阈值收紧。
- **`polish_rubric` 的 `limits.minWordsAbstract`**（`lib/rubric.js`）：覆盖所选 profile 的摘要字数下限（cumcm 150 / mcm 180 / generic 120）；单次参数 `minWordsAbstract` 优先。只作用于 `abstract` 块，其余评分块（假设条数、参考文献条数、公式数等）保持 profile 内置值；`checks` 文案写出生效下限，分数随摘要是否达标变化。
- **`polish_caption` 的 `limits.maxWords` 与 `limits.minOverlap`**（`lib/caption.js` + 工具层）：
  - `maxWords` 成为 `action=lint` 与 `action=draft` 的默认上限（图/表统一用项目值，取代 80/60 的 house cap）；单次参数 `maxWords` 优先。`captionPrompt()` 接受 `maxWords`，提示词里的 `Length cap` 与自检 `stats.maxWords` 用同一个数，不再出现「提示词说 100、lint 按 80 判」。
  - `minOverlap` 成为 `action=echo` 的默认题注↔正文术语重合阈值（默认 0.12）；`limits.minOverlap > 1` 按 1 处理并给出 warning（与 `passiveLimit` 同规）；`>1` 之外的非法值（非数字/负数）仍按「必须是有限正数」忽略并 warning。
- **`polish_bib` 的四个阈值**：`action=context` 读 `limits.minSentenceTopics`（默认 5，下限 3）；`action=density` 读 `limits.pileUp`（默认 6，下限 2）与 `limits.minWords`（默认 120，下限 20）；`action=claims` 读 `limits.window`（默认 1 句）。单次调用参数逐项优先，未配置时传 `undefined` 给库层，库层默认行为不变。`limits.window` 现在允许 `0`（含义是「引用必须与主张同句」，工具参数一直支持），是 `LIMIT_KEYS` 里唯一接受 0 的阈值；`NaN`/负数/其他键的 0 仍按非法忽略。
- **`polish_scan` 消费 `words.cliches` 与 `words.buzzwords`**（`lib/scan.js`）：两个槽位共同喂 `cliche_en` / `cliche_zh` 两个族。
  - `extend`（或直接传数组）：按**字面词**追加，ASCII 首尾自动加 `\b`（`AI` 不会命中 `rain`），正则元字符转义（`zeta.plus` 不匹配 `zetaXplus`）；含 CJK 的词进中文表，其余进英文表；命中的 issue `note` 标注「项目词表（.polishrc）」。
  - `replace`（非空数组）：用项目词表**替换**内置 `EN_CLICHE` / `ZH_CLICHE`（`delve`、`seamlessly`、`综上所述` 等不再命中）；`extend` 与 `replace` 同槽时按 replace 为准。两槽位都给 `replace` 时 `cliches.replace` 优先，另一槽位的 `replace` 不生效；非替换槽位的 `extend` 仍会追加。
  - 边界：只接管 `cliche_en` / `cliche_zh`。`nominalization_*`、`colloquial_*`、`hedge_*`、`vague_*` 与格式/变体/数字规则保持内置；`words.strongClaims` / `hedges` 在 scan 中没有对应规则族，不参与。
- **同源测量**：
  - `lib/report.js runReport` 新增 `templateOpts` / `captionOpts` / `rubricOpts` 三个 per-probe 覆盖入口；`polish_report` 把 rc 的 `minSectionWords`、`minOverlap`、`minWordsAbstract` 与 `scanWordsFrom(eff)` 透传，`template` / `caption` / `rubric` / `scan` / `lint` 探针与单工具在同一稿件上给出同样的发现数。
  - `lib/preflight.js runPreflight` 新增 `templateOpts` / `rubricOpts`；`polish_preflight` 的 template / rubric 门与单工具同源（lint 门沿用 v1.45 的 `lintOptionsFrom`，现在也带 `shortSectionWords`）。
  - `collectRoundAudit`（`polish_audit` 与面板审计看板）的 template / rubric 扫描同样读 rc；`polish_pipeline(write=true)` 的成稿交付门（lint + preflight）也读 rc。
  - **回执**：`polish_caption`、`polish_template`、`polish_rubric`、`polish_bib` 现在与其它检测工具一样，找到 `.polishrc` 时返回 `configPath` / `configWarnings` / `ignoredKeys`（含错误分支；output schema 已声明）；无配置时不返回这些字段。
- **工具参数**：`polish_lint` 新增 `shortSectionWords`；`polish_template` 新增 `minSectionWords`；`polish_rubric` 新增 `minWordsAbstract`；`polish_bib` 的 `minSentenceTopics` / `pileUp` / `minWords` / `window` 参数说明补上 rc 来源；`polish_caption` 的 `maxWords` / `minOverlap` 说明同步。

### 未改动 / 边界

- 未配置 `.polishrc` 时，除 `empty_section` 死规则被修活（短节现在会报出）外，所有检测器默认行为与输出不变。
- `polish_caption` 的 `maxWords` 是图/表统一上限，不按 kind 分别配置；`polish_report` 的 caption 探针只跑 echo，因此只消费 `minOverlap`，不消费 `maxWords`。
- `polish_scan` 的项目词表不改变中英句子的分流逻辑（`latinHeavy` 只看英文表、`cjkHeavy` 只看中文表），因此英文项目词出现在纯中文长句里时与内置英文词表一样不检；需要跨语言命中请把该词也写进中文写法或使用中文词条。
- `words.buzzwords` 在 scan 里与 `cliches` 共用同一张表；trace 的 `LEXICAL` 与 scan 的 `EN_CLICHE` 仍是两张不同的内置表，这是既有设计，本次未合并。

### 测试与文档

- 新增 `test/rc-tools.mjs`：**69 条断言**。库层覆盖 `shortSectionWords`、`captionPrompt` 的 maxWords、`checkTemplate` 的 minSectionWords（含 `empty_section` 真正触发）、`auditRubric` 的 minWordsAbstract、`scan` 的 extend/replace/字面匹配/词边界/CJK 分流/双 replace 优先级/JSON 无损；工具层用真实 `.polishrc.json` 驱动 `polish_lint` / `polish_template` / `polish_rubric` / `polish_caption`（lint + draft prompt + echo）/ `polish_bib`（context / density / claims）/ `polish_scan`，逐项验证「rc 生效 → 单次参数覆盖 → 回执」；最后核对 `polish_report` 的 lint/template/rubric/caption/scan 探针、`polish_preflight` 的 lint/template/rubric 门、`polish_audit` 的 rubric 分数与 lint verdict 与单工具一致，以及 `minOverlap > 1` 的 clamp + warning。
- 全量 **35 套件 / 1726 条断言全绿**（固定 seed 1683702560）。
- README 的 `.polishrc` 章节、测试清单与验证数字、package.json、安装说明同步到 1.46.0。

## 1.45.0 — 2026-12-30

### 新增 — `.polishrc.json` 的词汇槽位与规则开关真正接通

- **项目词表（`words.*`）不再只是被规范化后搁置**：
  - `words.buzzwords` 接入 `polish_trace` 与 `polish_humanize` 的内嵌 trace：`extend` 追加项目词（字面匹配、权重 2、ASCII 词边界），`replace` 用项目词表替换内置模型腔词法表（`lib/trace.js` 新增 `traceLexical()`）。
  - `words.cliches` 接入 `polish_humanize` 的套话词典：`extend` 追加检测并计入人味扣分与 `features.cliches.top`；`replace` 替换内置 cliche/nominalization 词典，同时让 `deai` 停用内置词典的替换式改写（`FILLERS` 与 GPT 结构修复不变），避免"配置说不要内置词典、deai 却仍在按内置词典改词"。
  - `words.hedges` 接入 `polish_lint`：强断词左右 ±24 字符窗口内出现项目限定词即视为已限定，不计入 `hedge_no_data`；未配置时行为不变。
  - `words.acronyms.allow / deny` 接入 `polish_english`：`allow` 追加到内置豁免表（`replace` 只用项目白名单），`deny` 强制首次展开并优先于白名单与内置豁免。
- **`detect.*` 开关真正关闭规则族**：
  - `gptMarketing` / `gptAcademic` / `gptChat`：`gptSignature()` 过滤对应 tell 家族并归零其命中数、分数、`smoking` 与 `academic.cluster`；`polish_gpt`（detect/prescribe）、`polish_lint` 的 GPT 句式门、`polish_humanize` 的内嵌 GPT 分、`polish_report` 的 gpt 探针全部透传。中文 `zh` 族与段落级模板探针独立于这三个开关。
  - `texTidote` 关闭 `polish_lint` 的整组 TeXtidote 结构检查；`absPaths` / `hardPaging` / `shortSections` / `loneSubsection` 可单独关闭对应结构规则；`fullwidth` / `uncomparables` / `redundantAcronyms` / `passiveDensity` 各自关闭对应 lint 规则，并且被关闭的规则不计入 `stats.styleIssues`（`passiveRatio` 等原始测量值仍如实报告）。
  - `sentenceRhythm` / `nominalisation` 关闭 `polish_english` 的 `length_uniform` 与 `nominalisation` hotspot，但保留 `nominalisationPer100` 等测量值。
- **工具层与测量面同步**：新增 `rcWordList` / `rcDetect` / `rcDetectorOptions` 统一从 `merged.effective` 生成各库选项；`polish_report` 新增 `gpt` / `english` 探针覆盖参数；`runPreflight` 接受 `lint` / `trace` 选项；`polish_gpt` 与 `polish_english` 接入项目配置并返回 `configPath` / `configWarnings` / `ignoredKeys` 回执；`polish_preflight` 返回同样回执；`collectRoundAudit`（`polish_audit` 与面板审计看板）也读取 `.polishrc`，与单工具、report 使用同一套规则与词表。
- `lib/rc.js` 的 `VOCAB_SLOTS` 描述更新为实际语义（hedges / cliches / buzzwords / acronyms）。

### 未改动 / 边界

- 未配置 `.polishrc` 时所有检测器的默认行为保持不变（既有 33 套件 1600 断言全部通过）。
- `.polishrc` 未指定 `words.hedges` 时 `hedge_no_data` 仍只看数字，不启用内置限定词豁免；指定后才按项目词表豁免。
- `gpt` 三个开关只作用于英文句级 tell 家族；中文 `zh` 族、段落级模板探针不受它们控制。
- caption / rubric / template / bib 等工具自身的阈值与 `polish_scan` 对 `words.*` 的消费仍未接入，留待后续。

### 测试与文档

- 新增 `test/rc-vocab-detect.mjs`：57 条断言，库层 + 真实挂载工具层双覆盖，含 report / preflight 与单工具的一致性断言。
- 全量 **34 套件 / 1657 条断言全绿**（固定 seed 1683702560）。
- README 的 `.polishrc` 接入清单、测试清单与验证数字，package.json 与安装说明同步到 1.45.0。

## 1.44.0 — 2026-12-30

### 优化与修复

- **`.polishrc.json` 的阈值真正贯通到更多本地探针**（`index.js`）：
  - `polish_scan` 读取项目配置的 `preset`、`limits.maxSentenceWords` / `maxSentenceChars`；优先级为 内置默认 < preset < `.polishrc` < 单次调用参数，传入 `preset` / `maxSentenceWords` / `maxSentenceChars` 等显式参数仍立即覆盖项目配置。
  - `polish_trace` 与 `polish_humanize` 读取 `limits.threshold`（默认 6）。`humanize` 的 `assess` / `prescribe` / `deai` / `rewrite` 全部使用同一阈值，`deai` 的前后评估不再偷偷退回 6。
  - `polish_lint` 新增 `limits.gptLimit` 接入；`hedgingLimit` / `passiveLimit` / `words.strongClaims` 改由共享的 `lintOptionsFrom()` 解析，不再散落在调用点。
  - 找到项目配置时，`polish_scan` / `polish_trace` / `polish_humanize` / `polish_lint` / `polish_report` / `polish_discourse` 统一返回 `configPath` / `configWarnings` / `ignoredKeys` 回执，回答「这个阈值从哪里来」。
- **`polish_report` 与单工具同源测量**（`index.js` + `lib/report.js`）：`runReport()` 新增 `lint` / `trace` / `humanize` / `scan` 四个 per-probe 覆盖入口；总汇报工具把同一份 rc 解析结果透传给这四个探针，`scan` 沿用 preset/host 的句长默认。避免 `polish_report(src)` 与 `polish_lint(src)` / `polish_scan(src)` / `polish_trace(src)` 在同一稿件上采用两套阈值。
- **修复 `polish_report` 的 scan 探针恒为 0 条发现**（`lib/report.js`）：`polish_scan` 的问题对象把解释放在 `note` 字段（`message` 为空），`findingFrom()` 此前只读 `message/detail/label/text/title`，于是每条 scan 问题都被空消息过滤丢弃——表现为「综合诊断分数 62 但 findings=0」。现在 `note` 参与消息回退，报告能列出 `long_sentence` 等真实问题。
- **`humanize deai` 的内部评估接受阈值**（`lib/humanize.js`）：`deai()` 透传 `options.threshold` 给前后两次 `assess()`，与工具层 `assess/prescribe` 行为一致。
- 无 `.polishrc` 的工作区行为不变，不返回空的配置回执字段（`configPath` 等省略，保持 JSON 无损与 `additionalProperties:false` schema 通过）。

### 测试与文档

- 新增 `test/rc-wiring.mjs`：挂载真实插件，对 `.polishrc` 的句长阈值（英文/中文）、trace/humanize 阈值、lint 的 hedgingLimit、单次调用覆盖、receipt 回执、report 与单工具的 lint/trace 发现数一致性逐条断言，共 **23 条**。
- 全量测试 **33 套件 / 1600 条断言全绿**（1577 → 1600，固定 seed 1683702560）。
- README 的 `.polishrc` 深度接入清单、测试清单与验证数字同步到 1.44.0；package.json 与安装说明同步。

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
