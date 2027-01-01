# 论文润色闭环 · dsh-paper-polish

让 DSH 上的模型在润色论文时走**可校验闭环**，并在需要时把改写外包给**多个云端模型择优**。核心判断：模型的语言能力通常够用，失分点在“改飞了没人知道”——数字被抹掉、引用错位、专名被同义替换、套话越改越多，然后宣称“已润色”。本插件把这件事变成确定性判定，并把“改写质量”交给多模型竞争 + 本地门禁。

## 工具

### 本地层（不调模型、不联网、不写盘）

| 工具 | 作用 | 关键输出 |
|---|---|---|
| `polish_scan` | 诊断稿子 | 超长句、AI 味套话（中英词库 140+ 条）、无数据支撑的程度词、名词化、口语、标点/单位/千分位/小数位漂移、术语多写法、“通过…使…”缺主语、句长单调、句首重复、被动密度；0–100 启发式分 |
| `polish_check` | 改稿守恒校验 | `pass / warn / fail`；数值、引用标记、专名、主张强度的多重集差分；保留率、改动比例、长度比、分数变化、逐句对齐表；`strict:true` 走段落守卫（公式/假设/阈值）；可用 `beforeFile` / `afterFile` 直接对照两份稿子，`.docx` 走只读正文抽取 |
| `polish_verify` | **二次验证 + 可视化报告（v1.53.0：9 模块）** | 原稿 vs 润色稿：保真层（数值/引文/专名/主张强度 + 公式字节隔离/假设句/锁定短语/禁用词/保留率）与质量层 9 个可勾选检测模块（scan、lint、grammar、stats、english、discourse、trace、gpt、humanize）双跑对比，每条问题标明「润色新引入 introduced」还是「原稿已有 preexisting」；`verdict`：硬失败必 `fail`，新增 lint FAIL / 新引入高严重度 / 综合质量下滑默认 `warn`（`strict:true` 升 `fail`）；默认写出离线自包含 HTML 报告 `.dsh-paper-polish/verify/verify-<hash>.html`（雷达图 + 仪表盘 + 模块对比表 + 可筛选问题清单 + 全文词级高亮 diff + 公式隔离核对 + 一键复制 Markdown），返回精简 JSON + 路径；`*.polished.*` 自动匹配原稿；无原稿自动转单稿深度检测；`.polishrc` 的 `verify.{checks,strict,maxScoreDrop}` 作为项目默认（单次参数优先）；`polish_pipeline(write=true)` 自动附带 verify 摘要与 HTML 报告产物 |
| `polish_vocab` | 学术替换词库 | 口语→书面、名词化→动词、套话→平实表述、连接词组，7 个章节的句式骨架 |
| `polish_math` | 数学静态检查（只告警） | 变量未定义、同一符号两义、大小写混用、单位族混用（mm vs m、K vs °C）、下标与求和起点不一致、花括号/环境不闭合、`\label`–`\eqref` 断链与重号；全部带行号，绝不自动改公式 |
| `polish_diff` | 改动 Diff 视图 | 词级增删高亮（`<del>/<ins>`）、unified 文本、左右两栏 HTML、独立公式清单；**公式不参与文字 diff**，可写出自包含对照页（`htmlFile` 拒绝 `.docx`/`.docm`，不产伪 Word）；`file` 传 `.docx` 时自动与 `*.polished.docx` 对照，也可用 `polished` 显式指定另一份稿子 |
| `polish_humanize` | 让稿子读起来像人写 | 六维人味指标＋0–100 人味分（节奏 CV／句首多样性／证据锚定／词表套话／立场限定／段落同形）＋ GPT 句式第 7 维；逐行「怎么改」处方；`action=deai` 零 token 本地改写，每处改动后重验数字集合·引文键·公式字节·锁定短语，任一变化即回滚该处；GPT 句式分 ≥40 时 `rewrite` 自动切 `degpt` 模式 |
| `polish_gpt` | 专治英文 GPT「不像人」的**句子构造**（非单词） | `detect`：0–100 GPT 句式分 + 逐句命中 + 密度，识别双破折号插入语、`not just X, but Y`、`not only … but also`、`A, B, and C` 三项排比、`…, thereby underscoring/enabling …` 分词拔高尾句、`But why? The answer is …` 自问自答、`plays a pivotal role`、`a testament to`、`in the realm of`、`By leveraging X, we …`、无灵主语+拔高动词、句长过于均匀；`prescribe`：每类命中给「改法」处方（结构类绝不自动删）；`repair`：零 token 确定性 pass，只做绝不改事实的结构修复（` — `→逗号、同义反复 `each and every`→`each`、整块删句首空转引子），逐处重验数字/公式/引文/锁定短语，动到即回滚 |
| `polish_lint` | 交付前机械写作门（零 token） | `verdict = pass / warn / fail` + `findings[]` + `todos[]`：LaTeX 裸 `% _ & #`（先屏蔽 `$...$` 与 equation/align 等公式环境，公式内不误报）、全角标点混入拉丁句、双空格/标点前空格/括号内空格/em-dash 写法、叠句点与缺句末标点、引用标记 `[ 12 ]`/`models[12]`/`et al`、LaTeX 结构（标题首字母大小写与句末标点、题注句点、`\cite` 前后间距、`Figure 3`/`表 1` 硬编码编号应改 `\ref`、`\includegraphics` 绝对路径、`\newpage` 硬分页、堆叠标题与层级跳级、单子节、章节正文不足 100 词、英文被动语态占比（`passiveLimit` 可调，默认 35%）、不可比形容词（very unique）、冗余缩写（PIN number））、无数字支撑的强断词、复用 `gptSignature` 的句式门、可读性年级；判定守「信号≠证据、看共现」；`polish_pipeline(write=true)` 自动过门，`polish_audit` 出「交付前写作门」段 |
| `polish_grammar` | 英文语法与用法体检（零 token） | 规则型检查：冠词 a/an（含 `an MRI` / `an 8-core` 的发音规则）、重复词、its/it's 与 their/there、then/than、affect/effect、lead/led、comprised of、discuss about、emphasize on、although…but、because…so、标点空格（跳过 e.g./Fig./`\cite` 键名）、小写 i、专名大小写（GitHub/LaTeX/Python）、英式美式混用、冗词短语、单位写法（`10 %`、`5 mins`）；公式/代码/URL 与 `\cite{a,b}` 内部自动屏蔽；只到 warn/info，不做需要词表的 agreement 猜测 |
| `polish_english` | 英文学术写作教练（零 token） | `assess`：段落/章节层建议——段内连续同词开头、句长过于均匀、名词化密度、缩写首次未展开、段落主题漂移、Methods/Results 时态一致性（Table/Figure 的现在时陈述豁免）、相邻段落衔接，并按检测到的 IMRaD 章节核对必备 move；`plan`：返回该章节的 move 清单与英文起句模板；`sections`：列可用章节。0–100 分与待改全为 advisory，不阻断、不改原文 |

| `polish_report` | **一键总体检（v1.28）** | 一次跑完 14 个零 token 探针（lint / refs / math / template / caption / bib / grammar / stats / rubric / trace / gpt / humanize / english / scan）再加跨段落与图表数字核对，把**每一条问题**归约成统一行 `{probe, rule, severity, line, message, fix, cost}`，按 high→medium→low→info 排序；同因问题聚成**修复批次**，每批给出条数、行号、代价分级（`instant` 可机械修 / `manual` 需判断 / `rewrite` 需改写 / `evidence` 需补事实）与「该调用哪个现成工具」。阻断判定与 `polish_preflight` 完全一致，两者永不互相打脸；探针抛错只降级为一条说明，不会让整份报告失败；`write=true` 落 `.dsh-paper-polish/report-<时间>.md` |
| `polish_discourse` | 跨段落 AI 痕迹（v1.28） | 单段探针看不见的分布模式：`closer-monotony`（连续多段同一收尾句式）、`tail-hedge-repetition`（`…, underscoring its potential` 类拔高尾巴）、`transition-spam`（每段都以同一转折词开头）、`bridge-streak`、`opening-monotony`、`uniform-paragraphs` / `uniform-length`（节奏/段长方差过小）、`loop-paraphrase`（相邻段近义重写，Jaccard 配对，只说冗余不做抄袭判断）。一律「占比 + 最小段数」双条件，样本不足自动降级 low 并写进 `limitations`；公式/`\cite`/代码先屏蔽再算结构骨架 |
| `polish_figmatch` | 正文数字 ↔ 图表数字（v1.28） | 抽出每个 figure/table 的题注与表体数值，比对引用它的正文句子：`absent`（正文有数、图表无数）、`drift`（40% vs 35%）、`ambiguity`（0.4 倍 / 40% / 40 个百分点同值异义）、`unit`（单位不同族）、`direction`（正文称降而表内首末值升）、`dangling`（引用了源里不存在的图表）、`unmatched`（无法唯一配对）。配对先按**量纲分桶**（百分比只与百分比、倍数只与倍数、带单位量只与带单位量），一句里两个量也能各自核对，且每一对同量纲配对都单独判定；不确定对应关系就报 unmatched 而不是编造冲突；`\cite` 键、年份、章节号、`$公式$` 与 LaTeX 转义 `\%` 全部正确处理；每个图表最多 3 条 |

### 云端层（经 Host `llm` 服务旁路调用，产生 token 花费）

| 工具 | 作用 | 机制 |
|---|---|---|
| `polish_rewrite` | 多路由并行改写并**按实测选优** | 分块 → 每块发给 N 个模型（不同 temperature）→ 每个候选立即 `polish_check` → fail 的带着 checker 报告自动修一轮 → 按「scan 分 − 违规 − 长度异常 + 保留率」排序 → 拼装后再做一次全文守卫；仍 fail 就退回原文并说明原因 |
| `polish_review` | 交叉评审 / 模拟审稿 | 多模型按固定 rubric（清晰度、论证、证据匹配、术语、量化、语域、可复现、图表）独立打分，本地按（维度+定位）归并出 consensus，单家提出的进 dissent，并附本地扫描分对照 |
| `polish_models` | 云端能力自检 | 已注册 provider、模型清单与可用性、实际选中的路由、并行/预算策略、累计调用与 token 花费 |
| `polish_caption` | 图/表题注起草与校验 | `draft` 走云端：`\textbf{短标题}` 起头、what / takeaway / how-to-read、present tense、图 <80 / 表 <60 词、子图 (a)(b)、`\cite/\ref/\label` 与数字单位不动、禁 Markdown 加粗，llm 不可用时降级为提示词 + 自检；`lint` 纯本地确定性校验（Markdown 加粗/列表→fail，过去式/空话/超词数/缺加粗→warn，未定义缩写/表列无单位/孤 (a)/无自指→info），可扫全文 `\caption{}` 块 |

云端只使用 Host 暴露的 `llm` service（`listProviders` / `listModels` / `prepareCall` / `stream`，与 DSH 自带翻译通道同一形态），**不写会话事件、不进对话历史、不改当前会话模型**；模型路由不支持某项控制（reasoning / temperature / maxTokens）时自动降级重试。

### 项目层（术语、文件、整篇）

| 工具 | 作用 | 关键点 |
|---|---|---|
| `polish_glossary` | 项目级术语表 | 存 `<workspace>/.dsh-paper-polish/glossary.json`；`learn` 从“中文（English）”括注与高频词抽候选、`extract` 批量扫全文（带频次与首现行，供人工确认入库）、`conflicts` 查一词多译/重名冲突、`add` 落表、`audit` 找违反项；rewrite/pipeline 自动注入为硬约束 |
| `polish_apply` | 按段改文件 | `plan` 列出 prose/heading/protected 单元；`edit` 提交 `[{index,text}]`，**命令·公式·环境·链接目标不守恒即拒绝**，再叠一层段落守卫（保留率阈值、公式逐字、假设锁定、保护短语），返回逐段 `marks` 增删统计与 `formulas` 计数；只写 `.polished` 副本与报告，**原件永不覆盖**（`write=true` 才落盘） |
| `polish_pipeline` | 整篇流水线 | 分单元 → 判类型分发路由 → 术语表 + preset 注入 → 逐单元云端改写各自过守卫 → 跨节术语统一 → 产出 `.polished` + `.polish-report.md` + `.polish-panel.html`；术语有冲突时返回 `blocked-conflict` 且不花 token；写完自动存快照并更新段落看板；成稿自动过 lint 门并给出 `preflight` 投稿体检结论；`remaining` 支持续跑 |
| `polish_versions` | 快照与逐段审核看板 | `list` 浏览历史快照（时间戳 + 改动报告）、`save` 手动快照、`restore` 回退（默认写恢复副本，`overwrite=true` 先自动快照当前内容再覆盖原件）、`states` 读看板（可按状态筛选）、`set` 批量标注 待审核/已采纳/已驳回/待重写。索引存 `.dsh-paper-polish/versions.json`，正文块存 `.dsh-paper-polish/snapshots/<sha>.txt`（按内容去重，每文件留 40 份） |
| `polish_stats` | 统计报告体检（零 token，v1.30，v1.33 增强） | p 值（前导零、P/p 大小写、`p = 0` 错误、比较符空格，抓同一稿件混用 `0.05`/`.05` 或 `P`/`p`；带左词边界，`subgroup = .05`、`group=2` 不误读）、置信区间（`95% CI` 的 % 空格、建议方括号、区间连字符，支持 LaTeX `95\% CI`）、效应量（`d`/`r` 等号空格、标签与数值矛盾如 large 配 d=0.2、η² 记法混用，中英文皆可）、样本量（`n`/`N` 空格与大小写混用）、`mean ± SD` 空格、检验统计量写法（`t(28) = 2.31`、`F(2, 45)`、`r(48)`、`χ²(1)` 的自由度逗号与等号空格、`χ2`/`χ^2` 记法）、多重比较是否说明校正。`style=numeric`（默认，0.05）或 `apa`（.05）；体例建议记 info、确定错误记 warn；公式/代码/URL/`\cite` 屏蔽，但 LaTeX 斜体 `\textit{p}` 与转义百分号照常识别。只读，不改原文；已接入 preflight 与 report |
| `polish_bib` | 文献库（.bib）体检 | 规则取自 biblint 的 `check` / `dups`：重复键、按条目类型缺必填字段、同条目字段重复、条目括号未闭合、`year` 非四位整数、页码单连字符或倒置、`author` 里写 et al、`$` 奇偶不配对、`@string` 重名、标题重复（忽略大小写/标点/虚词）；传 `tex` / `texFile` 交叉检查“`\cite` 了但库里没有”与“库里有却没人引”。只读，不改 .bib |
| `polish_preflight` | 投稿前一键体检 | 一次调用跑 lint / refs / math / template / rubric / trace / grammar / stats（可选 bib），统一成 `pass / warn / fail` 与 0–100 准备度；阻断只看 lint FAIL、refs 高危、bib FAIL，math/template 的风险仅 `strict=true` 才阻断；输出 `blockers` / `advisories` / 按优先级排序的 `todo`，`write=true` 落 `.dsh-paper-polish/preflight-<时间>.md` |

| `polish_apply` **(v1.28 新通道)** | 逐条 / 批量采纳结构化改动 | `action=patch`：吃 `polish_gpt repair` / `polish_humanize deai` 产出的 `patches[{id,offset,original,replacement}]`，`adopt=[ids]` 只采纳这些、`reject=[ids]` 只回滚这些、`rollback=true` 整套反向。`action=batch`：**按规则成组采纳**——`groupBy=kind/tell/risk/size/section`（可数组交叉）+ `includeKinds/excludeKinds/includeTells/excludeTells/includeRisk/ids/excludeIds/maxChangeChars/minChangeChars/prefer` 选择，`dryRun=true`（默认）先给「采纳 X / 跳过 Y」的分组预览与逐行 before→after，确认后才 `write`。每行按 original 逐字重定位（±64 字符内唯一匹配才动，零匹配/多匹配跳过并报 `original-mismatch` / `original-ambiguous`），每条应用后重算全文数字与引文指纹，动到事实即回滚并报 `conservation` |
| `polish_bib` **(v1.28 扩到 7 个 action)** | 文献库体检与引用关系 | `check`（biblint 规则，同旧版）、`context`（每个 `\cite` 所在句的主题词与条目标题/关键词比对，零重合提示「可能挂错文献」）、`density`（每千词引用数、单段堆砌、引言/讨论零引用）、`freshness`（近五年占比与最早/最新/中位年份，只报分布不判该引什么）、`claims`（强主张 ↔ 邻近 cite 的覆盖矩阵与缺口）、`crosscheck`（DOI/arXiv 编号与年份、卷期页组合、URL 与 DOI 冲突的离线互校）、`verify`（接 Crossref / Semantic Scholar 在线核对标题作者年份，需 `verify:true`，无网或全失败自动降级为 crosscheck 并声明） |
| `polish_voice` | 作者声音画像（v1.28，按项目持久化） | `refresh` 采样作者自己的稿件合成 baseline（句长分布 / 连接词分类 / 缩写习惯，跨文件按句数加权合并）；`record` 上报一次逐条采纳或否决（同一 `patchId` 幂等，只记一次的空改动被丢弃）；`derive` 从 baseline + 决策账本推出习惯短句，样本不足时只给 `low` 置信而不硬编偏好；`show` / `reset` 读写与清空。画像落 `.dsh-paper-polish/voice.json`，文件损坏时先备份 `.corrupt-<时间戳>` 再重建，绝不静默覆盖；`polish_rewrite` 会把画像与 `polish_discourse` 检出的段落模具一起注入改写契约，越用越贴本人 |

## Word 文档只读体检（v1.36）

Word 论文可以直接当稿件传进来，不必先手动「另存为 txt」：

```
polish_scan({ file: 'thesis.docx' })
polish_lint({ file: 'thesis.docx' })
polish_grammar({ file: 'thesis.docx' })
polish_report({ file: 'thesis.docx' })
polish_preflight({ file: 'thesis.docx' })
```

凡是经由 `loadSource` 读稿件的诊断工具都支持 `.docx` / `.docm`（默认按 `md` 处理），包括 `polish_scan` / `polish_lint` / `polish_grammar` / `polish_stats` / `polish_english` / `polish_report` / `polish_preflight` 等。抽取由 `lib/docx.js` 完成：读 ZIP 目录、用 Node 内置 `zlib` 解压 `word/document.xml`，把标题映射为 `#` 行，段落一行一条，列表与制表符/软换行保留，表格单元格文字按段落摊平；保留修订插入，跳过修订删除与域代码，XML 实体与数字字符引用正常解码。整个链路只读，零 npm 依赖。

**边界要说清楚**：插件只对 Word 做只读体检，`polish_apply` / `polish_pipeline` 遇到 `.docx` 会直接拒绝改写并给出提示，不会写出一个看似成功但正文丢失的 Word 文件。要回填 `.docx` 请用工作区独立的 `docx-bridge.py`，或先把文档另存为文本再走润色闭环。抽取范围是 `word/document.xml` 的正文：页眉页脚、批注、脚注尾注、图片与 OMML 公式对象不进入文本流；`legacy .doc`（二进制格式）不在支持范围。文件损坏、缺 `word/document.xml`、ZIP64、加密文档、legacy `.doc`、正文为空都会返回明确错误，不会假装体检通过。

格式判定统一遵循「**显式 `format` 优先于扩展名**」：给 `.txt` 传 `format: 'tex'` 就按 LaTeX 分段与保护公式，未传时才按 `.tex/.typ/.md/.txt` 推断；`.docx` 抽取后默认 `md`。`polish_apply` / `polish_diff` / `polish_translate` / `polish_pipeline` 与云端 rewrite 的段落测量都走这一规则，不会在读到文件后又把调用方声明的格式覆盖掉。

回填后的 Word 稿也能闭环核对：`polish_diff({ file: 'paper.docx' })` 直接比较 `paper.docx` 与 `paper.polished.docx`（`docx-bridge` 的默认输出名），`polish_check({ beforeFile: 'paper.docx', afterFile: 'paper.polished.docx' })` 用同一份正文做数字、引用标记与专名守恒判定。`polish_diff` 也接受 `before` 内联 + `polished` 路径，或 `file` + 显式 `polished` 路径，文件名不必带 `.polished.`；两者都只抽取正文、不改写二进制文件。

写回边界同样补齐：`polish_translate` / `polish_gpt` / `polish_humanize` 在 `write=true` 时拒绝 `.docx` / `.docm`，避免写出 `*.en.docx` / `*.degpt.docx` / `*.humanized.docx` 这种纯文本假 Word；`polish_versions save/restore` 与 `polish_queue enqueue` 也会拒绝，提示先走 `docx-bridge` 的 Markdown 镜像。`read-only` 的 detect / assess / lint / report 仍可直接读 Word。

v1.42 起这道边界下沉到库层，不再只靠工具入口：`lib/store.js writeText()` 拒绝任何 `.docx` / `.docm` 文本写入；`lib/pipeline.js runPipeline()` 与 `lib/versions.js snapshotFile()` / `restoreSnapshot()` 也直接拒绝 Word 后缀，后台 runner、旧队列重试或未来新工具都不会再把抽取正文写成伪 Word。`polish_diff htmlFile` 同样拒绝 Word 后缀。审计看板 `POST /paper-polish/api/report` 与 `polish_audit` 共用同一个 `readLocatedSource()`，所以最近读过 Word 稿时看板也按抽取出的 Markdown 正文测量，不会把二进制解码成乱码。

## 快照与逐段审核（P1）

润色是反复的过程，所以要能回答两个问题：**“上一版是什么样”** 和 **“哪些段我已经确认过了”**。

- 每次 `polish_apply(write=true)` 或 `polish_pipeline(write=true)` 落地副本时，都会生成一条快照：`id / 时间 / 字节数 / 来源(apply·pipeline·manual·pre-restore) / 改动报告（应用段数、拒绝数、公式数、⚑ 待重写数、守卫结论、段落类型分布）`。
- 回退默认产出 `文件.restored-<id>.<ext>` 副本，不动原件；显式 `overwrite=true` 时先把当前内容存成 `pre-restore:<id>` 快照再覆盖，所以回退本身也可回退。
- 段落看板把每一段标记为 `pending / adopted / rejected / rewrite`，`polish_apply` 与 `polish_pipeline` 会按守卫结论自动写入（拒绝段记 rejected，低保留段记 rewrite），也可用 `action=set` 手工批量改。长文跨会话继续时先 `action=states` 看待办，而不是重读全文。

## 检查与报告（P2）

| 工具 | 作用 | 输出 |
|---|---|---|
| `polish_rubric` | 数模评分点扫描（cumcm 国赛 / mcm 美赛 / generic） | 14 个评分块逐项 present/partial/缺失 + 命中行与证据句 + **缺项待办清单**：模型假设条数、灵敏度、稳健性、误差分析、优缺点两侧、参考文献条数、公式与图表密度、摘要是否含具体指标 |
| `polish_refs` | 交叉引用完整性 | 图/表/编号公式断号与虚引、`\ref` 指向不存在的标签、重复标签、无题注图表、`\cite` 键不在文献表、文献列了没被引、编号 `[n]` 断号、Markdown 图片路径不存在（对照工作区文件清单） |
| `polish_trace` | AI 痕迹评估（不改稿） | 0–100 风险分 + 逐句风险 + 高亮位置：连接词开头、句长过于均匀、模型偏好词（delve/leverage/seamless、具有重要意义、随着…不断发展）、三项排比、重复句首与重复短语、评价无数据 |
| `polish_translate` | 中英翻译分支 | 复用同一术语表逐段翻译，公式/数值/引用键/标签逐字守恒（不守恒即拒），产出 `paper.en.tex` **新文件**，中文原件不动；附译文术语一致性审计 |
| `polish_audit` | 汇总审计报告 | 一轮跑完输出：token 消耗与每次均值、缓存命中率与热点条目、术语新增/更新/删除与冲突、数学风险、引用完整性、AI 痕迹、路由分发表与降级事件、守卫 pass/warn/fail/⚑ 与阻断原因 top、preflight 结论/准备度/阻断与建议、待办清单；与面板审计看板同一份测量；`write=true` 落成 `.dsh-paper-polish/audit-<时间>.md` |
| `polish_cache` | 缓存精细化管理 | `stats/list/clear/prune/configure`：命中率、条目与字节、按命名空间分布、逐出与过期计数；重复 prompt 直接命中缓存且不计费 |

模型调用的结果缓存是新增的成本闸门：`callModel` 以 `(provider, model, temperature, maxTokens, system, user)` 指纹缓存，同一请求重发不再花 token（审计报告的“命中缓存 N 次未计费”就是这里来的）；`polish_models` 的 provider 目录也走同一缓存，`重扫模型` 按钮清的是它。

## 分支、队列与规则配置（P3）

| 能力 | 做法 |
|---|---|
| 术语分支继承 | `glossary.json` 升级为 `{ entries, branches }`。`branch-create` 从主表分出 `draft/en/final` 等分支；分支里的新增、覆写、剔除都只记在分支作用域（`materialise()` 算出生效表），**主表永不被分支污染**；主表更新后分支标 `stale`，`branch-sync` 只拉主表变化、保留分支自有覆写；要把分支成果并入主表必须显式 `branch-push`（可按 id/form 选择）。`polish_rewrite / polish_pipeline / polish_translate` 都接受 `branch` 参数，注入对应分支的术语约束 |
| 批量任务队列 | `lib/queue.js` + `polish_queue`：`enqueue` 排入多篇稿件，后台逐篇跑流水线（默认串行，token 可预测），状态 `queued/running/done/failed/cancelled/interrupted` 落 `.dsh-paper-polish/queue.json`；`list` 看进度与每篇的改写数、产物数、调用数，`cancel` 在下一段边界中止，崩溃遗留的 running 会被标为 `interrupted` 而不是假装还在跑，`clear/retry` 管理队列。v1.43 起同一工作区带串行闩 `activeCwds`：连续两次 `enqueue` 不会各起一个消费循环重复跑同一条 `queued` 任务（写初态失败会同步释放闩与 controller） |
| 模板结构校验 | `lib/template.js` + `polish_template`：内置国赛 / 美赛 / IMRaD 三套章节骨架，也接受自定义 `sections`。报 `section_missing / section_out_of_order / section_position / section_duplicate / number_duplicate / heading_gap / level_skip / empty_section / unnumbered`，每条带行号与修法；槽位匹配按“最具体者优先、一槽一名”，不会被万能关键词吞掉整份大纲 |
| 自定义守卫规则 | `lib/guard-rules.js` + `polish_guard`：工作区级 `.dsh-paper-polish/guard-rules.json` 存 **锁定短语**（必须逐字保留）、**禁用词**（出现即拒）与保留率/公式隔离覆盖；与 profile patch 合并（列表取并集、标量以工作区为准）。守卫判定从四道变五道，新增 `forbidden_used`。Plugin 详情页有可视化配置页：chips 逐个删除、输入框回车加入、阈值数字框、公式隔离开关、一键清空 |
| 缓存精细化管理 | `polish_cache` 的 `stats/list/clear/prune/configure` + 面板「成本、缓存与守卫计数」卡与清理按钮；命中率、逐出、过期、按命名空间分布全部可查，零复用条目可批量清掉 |

## 去 AI 味（`polish_humanize`）

`polish_trace` 回答"哪里像机器写的"，`polish_humanize` 回答"具体该怎么办，以及哪些能在不动事实的前提下立刻改掉"。它把"像人"拆成六个可测信号，全部来自本地统计，不依赖任何检测器：

| 维度 | 真人特征 | 机器特征 | 度量 |
|---|---|---|---|
| 节奏 burstiness | 长短句交错 | 句长趋同 | 句长变异系数 CV，目标 0.5–0.9 |
| 句首多样性 | 主语轮换 | 连续多句同一开头 | distinct openers / 句数 |
| 证据锚定 | 论断挂数值与文献 | 形容词代替数据 | 含数字或引文的句子占比 |
| 词表套话 | — | delve／leverage／综上所述／随着…不断发展 | 与 `rules.js` 共用词库的命中数 |
| 立场校准 | 该限定处限定、该断处断 | 无据强断言，或一句堆三层免责 | 强断言无限定无数／hedge ≥3 |
| 段落同形 | 段落有长有短 | 每段句数几乎一致 | 段句数标准差 < 0.8 |

三个动作按成本递增：

- **assess** 只出数字与判定；
- **prescribe** 出按优先级排序的处方，每条带位置、问题、动作、建议写法；
- **deai** 是零 token 的确定性改写，只做三类绝对安全的机械操作——剥句首框架套话、压缩名词化（`carried out an analysis of` → `analysed`）、按词表替换模型偏好词。
- **rewrite** 先 deai 打底，再把残留处方交给云端做节奏与空转评价的改写，结果过段落守卫；云端失败或守卫不过就回落本地版本。

两条不可让步的护栏：

1. **每处改动都要可证明安全。** `deai` 逐条应用，应用后立刻重算数字多重集、引文键集合、公式字节指纹与锁定短语；任一变化 → **只回滚这一条**并记入 `skipped`（附原因）。词典里"（写明为哪个后续工作提供什么）"这类说明文字被显式排除在替换词之外，否则会把编辑批注粘进正文——这条真发生过，测试 `a dictionary note must never be pasted into the prose` 就是它的墓志铭。
2. **删词不等于变人。** 只要还残留引导套话或空转评价，判定最高只能是 `mixed`，即使分数很高：`residual > 0 → verdict ≠ human`。分数能靠删词涨上去，"像人"不能。

审计与看板同源：`polish_audit` 与面板的审计看板都多出「人味与机器腔」一节（人味分、残留、节奏 CV、证据句占比、无据强断言、空转评价举例），并在残留 > 0 时写入待办与告警。全程零模型调用。

## 审计看板（P2-15 的可视化面）

面板新增「审计看板」卡：KPI（调用数 / tokens / 命中缓存 / 改写段 / ⚑ / 待办）、成本与缓存条形（in·out 构成、命中率、容量占用、热点）、守卫堆叠条（pass·warn·fail）与阻断原因计数、按段落类型的路由分派条与降级事件、四项稿件风险（数学未定义比、引用高危、AI 痕迹 0–100、评分点覆盖率）、术语变更 chips、待办 checklist（【必补】着色）。

关键不变量由 `lib/audit.js` 的 `collectAudit(data) → renderAudit(data) → Markdown` 保证：**面板和 `polish_audit` 报告渲染同一份测量对象**，改一个数字两处同时变（`test/p4.mjs` 有专门断言）。看板的「重新测量」走 `POST /paper-polish/api/report`——只跑本地确定性扫描器与计数器，**不调用任何模型**；dashboard 轮询只回放最近一次测量（45 秒缓存），不会拖慢页面。

### 队列驱动的实时刷新

看板不再静止。三段链路串起来：

1. **流水线逐段上报** — `runPipeline` 每写完一段调用 `deps.onProgress({ processed, total, rewritten, flagged })`；回调从不被 await，抛错也只吞不中断润色。
2. **队列节流落盘** — `runNext` 把它写进 `task.progress`，常规 1 秒最多一次，最后一段（`processed >= total`）**绕过节流强制落盘**，因此done 的行一定带最终进度。写盘走串行 promise 链，且结束前先 `await chain`：进度写入是用自己那份快照整份重写 `queue.json` 的，不排队就会把刚写好的完成状态倒回去。读取侧 `normalise()` 白名单同样放行 `progress`，并把四个计数钳成非负整数、丢掉 `total=0` 的无意义记录（队列文件用户可改，不能当可信输入）。
3. **面板轮询与 TTL 联动** — 有 running/queued 时 dashboard 用 3 秒 TTL 重测、前端 3 秒轮询；空闲时回到 45 秒缓存 + 20 秒轮询。队列**状态一变**（queued→running→done）立即 force 重测，不等 TTL。前端轮询走独立的静默 `poll()`，不碰 `busy`，否则按钮会闪、规则输入框会在用户打字时被锁住。

面板因此显示「● 队列运行中 · 每 3 秒自动重测」徽标、当前稿件的 `3/9 段 · 改写 2 · ⚑ 1` 进度条，空闲时改显示「回放 N 秒前的测量」。

看板要扫哪篇稿件，优先取最近一次工具读过的文件；**没有就读过文件的新进程，则回落到队列里正在运行（或最近）任务的文件**——队列反过来给看板喂稿件，纯队列会话也不会看到一片空白条。

真机回读（v1.8.1，全新进程、全程未打开任何文件、只调 `polish_queue`）：看板自动锁定 `pp-verify/thin.tex`，公式 7 / 未定义符号 3 / 待办 9 / 痕迹 2，与手工指定 `file` 时逐字一致；运行中采样为 `1/7 → 2/7 → 3/7 → 4/7 → 5/7`，`calls 1→12`、`guards 0/0→6/2` 同步跳动，`live=True`、`nextRefreshMs=3000`；结束后末段进度落盘为 `7/7`，`live=False`、TTL 自动退回 45000ms。

## 段落守卫与差异化路由（P0）

改写结果不是“看起来好”就采纳，而是过五道判定（`lib/guard.js`）：

| 判定 | 触发 | 后果 |
|---|---|---|
| `formula_drift` | 任何 `$…$` / `$$…$$` / `\[…\]` / `equation·align·gather` 环境 / Typst `$ … $` 的字节发生变化 | 该段直接拒绝，不写入 |
| `assumption_touched` | “模型假设”章节、“假设1：”“不失一般性”“we assume”一类句子的字面被改动 | 该段拒绝 |
| `locked_phrase_lost` | `guard.protectedPhrases` 或工作区规则里配置的短语消失 | 该段拒绝 |
| `forbidden_used` | 输出出现工作区规则里的禁用词（`polish_guard` 配置） | 该段拒绝 |
| `low_retention` | 原文内容保留比例低于 `guard.minRetention`（默认 55%） | 标记 ⚑ 待重写并自动重试一轮，不自动采纳 |

只删套话的精简会被**自动豁免**（`cliche_deletion`）：删除内容 60% 以上命中套话词库时视为正常去 AI 味，不算丢内容。

公式隔离是双保险的：`splitUnits` 把整段公式标成 protected（不进可改清单），`maskInline` 把段内公式替换为占位符（模型只看文字），回填时 `restore` 校验占位符齐备，再由守卫逐字比对公式本体。

差异化路由（`lib/router.js`）按规则把段落分成 `description / derivation / abstract_conclusion / error_analysis` 四类（公式密度、推导连接词、摘要结论词、误差灵敏度词、章节标题、位置），再按 patch 里 `routing.<kind>` 的预设模型分发；未配置则沿用 `cloud.models` 或自动择路。分发决策写入进程内日志，Plugin 详情页面板与 `polish_models` 都能看到；预设路由当前不可用时自动降级并记录降级日志。

支持格式：`.tex/.ltx`、`.typ`、`.md`、`.txt`（含无空行的紧凑排版；表格行、`$$` 块、代码围栏、注释行、`\section` 标题自动识别为不可改单元）。段落之间的空行是 `blank` 单元，`applyUnits` 靠 `units.map(text).join('\n')` 重建文件——所以任何一个格式下，没有单元被改写时输出必须与原文件逐字节相同（`test/property.mjs` 钉住这条；v1.43.1 就是它抓到 `txt` 的空行被标题哨兵吞掉）。

### 状态面板

插件自带 Client 半：在 **Plugins → dsh-paper-polish** 详情页渲染配置面板，显示 preset 与阈值、provider/模型可用表、fan-out 选中的路由、并行与预算策略、本实例累计调用与 token 花费、最近任务流水（rewrite/review/pipeline/glossary/apply/math/diff），以及两张新卡：

- **段落守卫**：内容保留下限、公式隔离开关、低阈值重试开关、锁定短语清单。
- **差异化路由**：四类段落的预设路由与来源、本实例最近分发记录（哪类段落走了哪条路由、各多少次）、降级日志（从哪条路由切到哪条、原因、时间）。

按钮可刷新或重扫模型。数据来自本插件注册的只读路由 `/paper-polish/api/dashboard`（同源、仅状态、不含稿件内容）。

## 期刊 preset

`preset` 同时调整阈值并向每个云端提示注入该刊风格规范：

| preset | 句长阈值（英/中） | 改动上限 | 规范要点 |
|---|---|---|---|
| `general` | 35 / 62 | 65% | 通用学术，主动语态优先 |
| `nature` | 28 / 55 | 60% | We show… 短句、缩写先定义、无检验不写 significant |
| `ieee` | 32 / 58 | 60% | 美式拼写、Fig. 1 / Table I、主张留限定 |
| `elsevier` | 34 / 60 | 65% | 摘要不用列表、结果过去时、讨论分离推测 |
| `cncore` | 34 / 58 | 65% | 全角标点、术语给英文对照、禁“随着…不断发展”类套话 |
| `thesis` | 38 / 66 | 70% | 章节编号与符号表一致、动词化“进行+名词” |

工具调用可临时用 `preset` 参数覆盖，patch 里显式写过的阈值优先于 preset。

## 常驻提示与技能

- `paper-polish:loop`（约 180 词，常驻）：强制「先 scan → 每批 ≤3 句 → 必须 check → fail 回滚」，并说明何时该改用云端 `polish_rewrite` / `polish_review`，以及用后必须转述路由与花费。
- 技能 `paper-polish`：铁律、闭环、改动优先级、分章节要点、中英细则、**云端编排章节**（选模、成本、失败降级、候选解释、交付要求）、自检清单。按需加载。

## 用法

- 「润色这段摘要，别动数据」→ scan + 手工改 + check
- 「这节给我三个更好的版本，选最稳的」→ `polish_rewrite`（加 `panel:true` 出决策页）
- 「按 Nature 风格改写方法段」→ `polish_rewrite(mode=academic, preset=nature)`
- 「整篇 paper.tex 走一遍，别动公式和图表」→ `polish_pipeline(file=paper.tex, write=true)`
- 「把改好的写回文件」→ `polish_apply(action=plan)` 拿段号 → `action=edit, write=true`
- 「全文术语统一成 accuracy，不要准确度」→ `polish_glossary(action=add)` + `polish_glossary(action=audit)`
- 「投稿前体检，说说还差什么」→ `polish_review`
- 「符号、单位、公式引用有没有问题」→ `polish_math(file=paper.tex)`，只出清单不改公式
- 「这次到底动了哪些字，公式有没有被改」→ `polish_diff(file=paper.tex)` 或 `polish_diff(before=…, after=…, htmlFile=review.html)`
- 「推导段走推理强的模型，摘要走文笔好的」→ patch 里写 `routing.derivation` / `routing.abstract_conclusion`，再正常调 `polish_rewrite` / `polish_pipeline`
- 「这段改得太狠了」→ `polish_check(before, after, strict=true)` 看 ⚑ 标记与阻断项，或看面板的待重写计数
- 「云端能用哪些模型？这次花了多少 token？」→ `polish_models`，或看 Plugins 详情页面板
- 「离国赛评分点还差什么」→ `polish_rubric(file=paper.tex, template=cumcm)`，直接给缺项待办
- 「图表和文献引用有没有断号虚引」→ `polish_refs(file=paper.tex)`
- 「看看哪里像 AI 写的，标出来」→ `polish_trace(file=paper.tex)`，只给风险和位置，不自动改
- 「出一版英文投稿稿，术语跟中文一致」→ `polish_translate(file=paper.tex, target=en, write=true)` → `paper.en.tex`
- 「这轮结束给我一份总结报告」→ `polish_audit(file=paper.tex, write=true)`（token/缓存/术语/数学/路由五维 + 待办）
- 「缓存里都有什么，清掉不值的」→ `polish_cache(action=list)` / `polish_cache(action=prune)`
- 「把 YOLOv8 锁死别改，『赋能』『无缝』这类词不许出现」→ `polish_guard(action=add, phrases=["YOLOv8"], forbidden=["赋能"])`，之后所有判定自动生效（也能在 Plugins 页可视化编辑）
- 「章节顺序和编号跟国赛模板对得上吗」→ `polish_template(file=paper.tex, template=cumcm)`
- 「英文稿单独维护一套叫法，别污染主表」→ `polish_glossary(action=branch-create, name=en)` → `action=add, branch=en` → 主表变了再 `action=branch-sync`，确认后才 `action=branch-push`
- 「这 20 篇一起润，我随时看进度」→ `polish_queue(action=enqueue, files=[…])`，之后 `action=list` / `action=cancel`

## 配置

编辑 profile 的 `cordis.patch.yml` 中 `paper-polish` 行（用户层覆盖，升级不丢）：

```yaml
- insert:
    - id: paper-polish
      name: 'dsh-paper-polish'
      config:
        preset: general
        maxSentenceWords: 35
        maxSentenceChars: 62
        maxChangeRatio: 0.65
        issueLimit: 40
        tableRows: 24
        pipelineMaxUnits: 40           # 每次 polish_pipeline 处理的正文段数
        panelFile: '.dsh-paper-polish/panel.html'
        guidance: true
        skill: true
        guard:
          minRetention: 0.55       # 段落内容保留下限，低于则标记待重写并重试
          formulaIsolation: true   # 公式块不送模型，改动即拒
          retry: true              # 被拒段落自动重试一轮
          protectedPhrases: []     # 自定义锁定短语（专业词、机构名、模型代号）
        routing:                   # 差异化路由：段落类型 → 预设模型
          description: []          # 普通描述
          derivation: []           # 推导证明
          abstract_conclusion: []  # 摘要/结论
          error_analysis: []       # 误差分析
        cloud:
          models: []               # 显式 "provider/model"，留空则自动选
          variants: 2              # 每块并行路由数 1–4
          concurrency: 3
          timeoutMs: 90000
          maxCalls: 12             # 进程内累计调用上限（成本护栏）；用满后改写按 over-budget 跳过，统计里计入 skipped/overBudget
          maxInputChars: 16000
          chunkChars: 2600
          maxTokens: 2000
          temperature: [0.25, 0.6]
```

改完重启 DSH 生效；只改插件目录源码时需 `remove_bundle` → `install_bundle` 才会加载新的模块代际。

## 真机验收（v1.7.1）

装进 DSH 运行代际后，用一篇真实 LaTeX 稿件跑全链路，暴露并修掉了七个单元测试没盖住的问题：

| 现象 | 根因 | 修法 |
|---|---|---|
| `polish_math` 报「公式 0」，符号表里出现 `c d o u` | 公式正则的 `\begin{X}…\end{X}` 分支匹配到 `\begin{document}`，整份文件被一次命中吞掉，其内部所有公式再也不会被扫到 | 环境分支改为**显式数学环境白名单**（由 `FORMULA_ENVS` 生成），非数学环境不再参与匹配；补回归用例锁死 |
| `polish_scan(file=…)` 返回 0 句、满分 | 工具只读 `text` 参数，`file` 被静默忽略 | 走统一 `loadSource`，并对 tex/typ 先剥离标记再统计（可用 `stripLatex:false` 关闭），输出里回显 `source/format/stripped` |
| 未定义符号永远抓不到 `y` | `SELF_DEFINED` 把 x/y/z/m/n 全豁免，且把公式内的赋值式 `y = \sum…` 当成「定义句」 | 自明集收窄到 `e/i/j`；`collectDefinitions` 跳过块级公式内部的命中 |
| 候选什么都没改却报 adopted，`retention=1 change=0` | 评分只奖励「守恒通过」，原样回填的候选天然满分 | 无实质改动（changeRatio < 0.02）扣 70 分并标 `unchanged`；块级 `adopted` 必须真的有改动，全员回声时明确上报「本轮未改写」并给处置建议 |
| 纯公式段落把公式发给模型，导致整次调用失败 | 分块只看长度，没判断「这块还有没有散文」 | 剥离公式后有效字符 < 12 的块直接原样保留（`verbatim` 计数），不占用调用预算 |
| 云端全失败时只有一句「所有云端候选都失败了」 | 失败原因留在 `failures` 里没进错误文本，而 Host 只展示错误文本 | 错误文本内联每路由原因与调用次数，并附处置提示 |
| `polish_audit` 直接抛 `lineOfIndex is not defined` | 给 `equation_gap` 补行号时引用了 `refs.js` 里不存在的函数，且把行号又二次转换 | 改用该文件内的字符索引由 `push` 统一转行；新增断言覆盖这条路径 |

一次真实云端跑的证据（`deepseek-official` 返回空补全）：

```
✗ deepseek-official/deepseek-v4-pro block 1: cloud call failed (empty) — empty completion
block 1: adopted sdhj-vision/glm-5.4          ← 自动降级，流水线未断
公式隔离：公式 1 块 / 2 处已按字节保留，未送入模型改写
guard: pass retention=0.67 · numbers 4 · entities 3
```
输出里 `\begin{equation}y = \sum_{i=1}^{n} w_i x_i + b\end{equation}`、`RMSE`、`0.12`、`88.2%`、`91.4%` 全部逐字保留，「综上所述 / 具有良好应用前景 / 奠定坚实基础」被删掉；`polish_diff` 显示 `+4/-4 词 · 相似度 0.869 · 公式 3 处不变`，公式区域以 `[公式·未改动 …]` 形式参与对齐但不参与增删判定。

## 项目配置 `.polishrc.json`（v1.28）

词表与阈值是「期刊/导师口味」，不是插件源码的一部分。工作区（或往上最多三级祖先目录）放一个 `.polishrc.json`，检测器就按本项目走；支持行注释与尾逗号：

```jsonc
{
  "preset": "ieee",                       // 选一个内置 venue preset
  "project": "催化动力学副稿",
  "limits": {                            // 全部必须是有限正数（limits.window 例外：0 = 只看同一句），否则忽略并给出 warning
    "maxSentenceWords": 22,              // polish_scan / polish_humanize 的长句阈值
    "passiveLimit": 0.2,                 // polish_lint 的英文被动占比上限
    "shortSectionWords": 120,            // polish_lint 的「章节正文过短」阈值（默认 100，仅 tex 格式）
    "minSectionWords": 20,               // polish_template 的 empty_section 阈值（默认 20）
    "minWordsAbstract": 150,             // polish_rubric 的摘要字数下限（覆盖 profile 自带值）
    "maxWords": 80,                      // polish_caption 的图/表统一词数上限（取代 80/60 house cap）
    "minOverlap": 0.12,                  // polish_caption action=echo 的题注↔正文术语重合阈值
    "minSentenceTopics": 5,              // polish_bib action=context 的最少主题词数（下限 3）
    "pileUp": 6,                         // polish_bib action=density 的单段引用键上限（下限 2）
    "minWords": 120,                     // polish_bib action=density 的零引用章节最少词数（下限 20）
    "window": 1,                         // polish_bib action=claims 的引用窗口（0 = 引用须与主张同句）
    "rhythmCv": 0.25,                    // polish_discourse 的节奏均匀度阈值
    "closerShare": 0.4,                  // polish_discourse 的收尾同构占比
    "hedgingLimit": 1                    // polish_lint 允许几条无证据 hedge
  },
  "words": {
    "strongClaims": { "extend": ["guaranteed", "必然"] },   // 计入「无数据强断词」
    "buzzwords": { "replace": ["seamless", "robust"] },     // 覆盖内置模型腔词表
    "cliches": { "extend": ["a testament to"] },           // 追加套话词（replace 则替换内置词典）
    "hedges": { "extend": ["plausibly"] },                 // 项目限定词：强断词附近出现即视为已限定
    "acronyms": { "allow": ["XRD", "SEM"], "deny": ["KPI"] },
    "forbidden": ["赋能"]
  },
  "sections": { "require": { "limitations": true }, "tolerateEmpty": { "acknowledgements": true } },
  "detect": { "gptChat": false, "hardPaging": false },      // 关掉某类探针
  "unknownThing": 1                                        // 未知键：忽略，但在报告里点名
}
```

- **优先级**：内置默认 < venue preset < `.polishrc` < 工作区 `guard-rules.json` < 单次调用参数。返回体会带 `configPath` / `configWarnings` / `ignoredKeys`，所以「这个阈值是谁定的」永远可回答。
- **与守卫规则的分工**：`.polishrc` 管「检测器认为什么算问题」，`polish_guard` 管「改写绝对不许碰什么」（受保护短语、禁用词、保留率下限、公式隔离）。两边的 `forbidden` 会**合并去重**而不是互相覆盖，并在 warnings 里说明。
- `extend` 与 `replace` 同时给出时按 `replace` 为准并报告冲突；非法阈值只忽略该键并 warning，不会让整份配置失效。
- 目前深度接入的探针（v1.46）：
  - `polish_scan`：`preset`、`limits.maxSentenceWords` / `maxSentenceChars`、`words.cliches` / `words.buzzwords`（见下）；单次调用参数优先。
  - `polish_trace` 与 `polish_humanize`：`limits.threshold`（每句风险阈值，默认 6）；`humanize` 的 `assess` / `prescribe` / `deai` / `rewrite` 内部评估全部使用同一阈值。
  - `polish_lint`：`limits.passiveLimit` / `hedgingLimit` / `gptLimit` / `shortSectionWords` 与 `words.strongClaims`（extend/replace）。`shortSectionWords` 默认 100，仅 `format=tex` 的结构检查生效，且仍受 `detect.texTidote` / `detect.shortSections` 开关控制。
  - `polish_template`：`limits.minSectionWords`（`empty_section` 阈值，默认 20；单次参数 `minSectionWords` 优先）。**v1.46 顺带修活这条规则**：此前匹配槽位未保存 `words`，`hit.words < 20` 恒为 false，短节从不报出；现在 0 字报 high、非空但低于阈值报 low，detail 写出生效阈值。
  - `polish_rubric`：`limits.minWordsAbstract` 覆写所选 profile 的摘要字数下限（cumcm 150 / mcm 180 / generic 120），只动 `abstract` 块；单次参数 `minWordsAbstract` 优先，`checks` 文案写出生效下限。
  - `polish_caption`：`limits.maxWords`（图/表统一上限，取代 80/60，`lint` 与 `draft` 提示词的 `Length cap` 用同一个数）与 `limits.minOverlap`（`action=echo` 术语重合阈值，>1 按 1 并 warning）；单次参数 `maxWords` / `minOverlap` 优先。
  - `polish_bib`：`limits.minSentenceTopics`（context，默认 5、下限 3）、`limits.pileUp`（density，默认 6、下限 2）、`limits.minWords`（density，默认 120、下限 20）、`limits.window`（claims，默认 1；**0 合法**，表示只看同一句）；各 action 的单次参数逐项优先。
  - `polish_discourse`：全部跨段阈值（closerShare / transitionShare / openerShare / rhythmCv / loopOverlap / minParagraphs）。
  - `polish_report`：单次总体检与上述单工具共用同一份解析结果（lint / trace / humanize / gpt / english / scan / discourse 透传；template / caption / rubric 探针经 `templateOpts` / `captionOpts` / `rubricOpts` 拿到 minSectionWords / minOverlap / minWordsAbstract），同一稿件上的分数与发现数一致；`scan` 沿用 preset / host 的句长默认。
  - `polish_preflight` 的 lint / template / rubric 门、`polish_audit` 与面板审计看板（template / rubric / lint）、`polish_pipeline(write=true)` 的成稿交付门（lint + preflight）都读同一份 rc。
  - 找到 `.polishrc.json` 时，以上工具（含 `polish_gpt`、`polish_english`、`polish_caption`、`polish_template`、`polish_rubric`、`polish_bib`、`polish_preflight`）都返回 `configPath` / `configWarnings` / `ignoredKeys` 回执（含错误分支）；没有配置文件时不返回这些字段。
- **词汇槽位（v1.45 起；全部按字面词匹配，不把项目词表当正则）**：
  - `words.buzzwords` → `polish_trace` 与 `polish_humanize` 的内嵌 trace：`extend` 追加项目词（权重 2，ASCII 词边界，`AI` 不会命中 `rain`），`replace` 用项目词表**替换**内置模型腔词法表。**v1.46 起同时喂 `polish_scan` 的 `cliche_en` / `cliche_zh`**（与 `words.cliches` 共用同一张表，见下）。
  - `words.cliches` → `polish_humanize` 的套话词典：`extend` 追加检测（计入 `features.cliches.hits/top` 与人味扣分；没有替换目标的词不会被 `deai` 自动删），`replace` 替换内置 cliche/nominalization 词典——此时内置词不再扣分，`deai` 也停用内置词典替换式改写（`FILLERS` 与 GPT 结构修复不受影响）。
    **v1.46 起同时喂 `polish_scan`**：`extend`（或数组）把项目词按字面追加到 `cliche_en` / `cliche_zh`（ASCII 首尾加 `\b`，元字符转义，含 CJK 的词进中文表，其余进英文表；命中的 issue `note` 写「项目词表（.polishrc）」）；`replace` 用项目词表**替换**内置 `EN_CLICHE` / `ZH_CLICHE`；两个槽位都给 `replace` 时 `cliches.replace` 优先，另一槽位的 `extend` 仍追加。scan 只接管这两个族，`nominalization_*` / `colloquial_*` / `hedge_*` / `vague_*` 与格式/变体/数字规则保持内置。
  - `words.hedges` → `polish_lint`：项目配置了限定词表后，强断词左右 ±24 字符窗口内出现任一限定词（整词匹配）即视为已限定，不计入 `hedge_no_data`；未配置时行为与旧版完全一致。
  - `words.acronyms.allow / deny` → `polish_english`：`allow` 的 `extend` 追加到内置豁免表、`replace` 只用项目白名单；`deny` 强制首次展开（优先于白名单与内置豁免，已就地给出全称的仍不报）。
- **`detect.*` 开关（v1.45，真正关闭规则族，而非只出现在回执里）**：
  - `gptMarketing` / `gptAcademic` / `gptChat`：在 `gptSignature` 层过滤对应族——命中数、分数、`smoking`、`academic.cluster` 都归零；`polish_gpt` 的 detect/prescribe、`polish_lint` 的 GPT 句式门、`polish_humanize` 的内嵌 GPT 分、`polish_report` 的 gpt 探针全部生效。中文 `zh` 族与段落级模板探针独立，不受这三键控制。
  - `texTidote`：关闭 `polish_lint` 的整组 TeXtidote 结构检查（标题大小写/句末标点、题注句点、`\cite` 间距、硬编码图表号、堆叠标题、层级跳级、单子节、短章节、绝对路径、硬分页）；`absPaths` / `hardPaging` / `shortSections` / `loneSubsection` 可在结构组开启时单独关闭对应规则。
  - `fullwidth` / `uncomparables` / `redundantAcronyms` / `passiveDensity`：分别关闭 `fullwidth_in_latin`、`uncomparable`、`redundant_acronym`、`passive_density`；被关闭的规则不发 finding，也不计入 `stats.styleIssues`（原始测量值如 `passiveRatio` 仍如实报告）。
  - `sentenceRhythm` / `nominalisation`：分别关闭 `polish_english` 的 `length_uniform` 与 `nominalisation` 建议；关闭后测量值（如 `nominalisationPer100`）仍保留，只是不再产出 hotspot。
- **接入面收口（v1.46）**：`LIMIT_KEYS` 里的每个阈值现在都有消费者。已知边界：`maxWords` 是图/表统一上限，不按 kind 分开；`polish_report` 的 caption 探针只跑 echo，因此只消费 `minOverlap`；`polish_scan` 的项目词表沿用中英分流（`latinHeavy` 只看英文表、`cjkHeavy` 只看中文表），英文项目词写在纯中文长句里时与内置英文词表一样不检。
- **结构、术语、语言三个字段（v1.47 起真正生效）**：
  - `sections.require` / `sections.tolerateEmpty` → `polish_template`（并经 `templateOptionsFrom` 贯通 `polish_report` 的 template 探针、`polish_preflight` 的 template 门、`polish_audit` / 面板看板、`polish_pipeline(write=true)` 的交付门）。`require: { slotKey: true|false }` 把模板已有槽位提升为必填或降级为可选；未知名称且为 `true` 时追加一个按字面匹配（元字符已转义）的新必填槽位，项目追加的槽位不参与顺序比较以免误报。`tolerateEmpty` 接受 `{ slotKey: true }` 或字符串数组，命中的槽位即使低于 `minSectionWords` 也不报 `empty_section`（按 key 或标题、大小写不敏感）。journal 模板新增可选槽位 `acknowledgements`（匹配「致谢 / acknowledg」）。调用级参数 `requireSections`（对象，按键合并覆盖 rc）与 `tolerateEmpty`（字符串数组，整体覆盖 rc）。
  - `glossary` → 项目术语只读覆盖层：条目形状与 `polish_glossary action=add` 相同（`zh/en/form/variants/note`），叠加在已存术语表与分支视图之上；同 id/zh/en/form 时**已存表优先**（仍可用 `polish_glossary(action=add)` 改写）。`polish_glossary` 的只读动作（show/extract/conflicts/audit/audit-abbrev）读叠加后的表；add/remove/branch-* 只读写已存表，项目条目永不写进 `.dsh-paper-polish/glossary.json`。同一覆盖层也进入 `polish_rewrite` 的术语硬约束、`polish_translate` 的注入与译后审计、`polish_pipeline`（`projectGlossary` 透传；项目术语之间的冲突在花 token 前返回 `blocked-conflict`）、`polish_queue` 入队快照（重试沿用）以及 `polish_audit` / 面板看板的术语计数与违反数。`polish_glossary` 新增 `configPath` / `configWarnings` / `ignoredKeys` 回执。
  - `language: "zh" | "en"` → 默认输出语言：`polish_rewrite` / `polish_pipeline` / `polish_queue enqueue` 省略 `target` 时、`polish_caption(action=draft)` 省略 `lang` 时取它；显式参数（含 `target: 'auto'`）一律优先。`polish_rewrite` 在无可用路由时也回填生效的 `target`。
  - 解析更稳：`sections` / `require` / `tolerateEmpty` 形状不对或值非布尔时给出 `configWarnings` 并忽略该项。

## 误报回归语料库与属性测试（v1.28）

规则引擎最大的风险是「修 A 误伤 B」，而这类回归在人工验收里几乎看不见。所以钉了两层防线：

- **[corpus/](corpus/)**：90 条真实样本，每条一个 JSON（`kind` = `false-positive` / `false-negative`，`probe`、`rule`、`input`、`expected`、`why`、`family`）。覆盖 14 个探针、27 个家族：`state-of-the-art` 被当营销形容词、引文键 `[12]` 与年份被当成被引数值、pH/K/mol 被当未展开缩写、`\cite{a_b}` 里的下划线被报裸 `_`、`Figure 3 shows` 的现在时被判时态错、GitHub/LaTeX 大小写、`91.4%` 紧贴与 `10 %` 空格的风格混用、长文里每百句率被稀释导致学术腔漏报、`subgroup = .05` 被读成 p 值、`\textit{p} = 0.000` 被屏蔽漏检、综述句里的年份与 `Table 2` 被当测量值、`a ubiquitous` 被错改成 `an ubiquitous`、`its very nature` 被当成 `it is`、`91.4%` 的小数点被当句号切句、题注把下一张图的 `\label` 抢过来、`Table 2` 配非数字标签被误报 dangling、LaTeX 邮箱被当成 Typst `@ref` 报 high……漏报样本同样必备（否则阈值可以随便调松）。
- **[test/corpus.mjs](test/corpus.mjs)** 逐条**真回放**：调用对应 lib 探针，断言「这条现在不误报了 / 这条确实还抓得到」。仍有缺陷的样本标 `knownIssue` 并进白名单，白名单里的条目断言的是「**当前仍然错**」——一旦有人把规则修好，这些哨兵会立刻变红，提示把豁免摘掉，防线不会挂着过期免死金牌。
- **[test/property.mjs](test/property.mjs)**：随机化 + 自动缩小的属性测试（10 条不变量 × 数百随机样本，输入字母表刻意包含 `\ { } $ % _ & # ~ ^`、全角标点与 emoji）。钉住的性质包括 `diff→apply` 必须逐字重建目标、`invert→apply` 必须逐字还原原文、任意 offset 越界不吞字、掩码-还原是恒等变换、行索引与朴素 split 一致、扫描器返回体必须 JSON 无损且 verdict 取值稳定、`splitUnits` 不丢不造文本、空编辑的 `applyUnits` 必须逐字节还原原文件、派生文件名不新增目录层级。换 seed 可复现，失败打印最小反例。

## 已知边界

- 评分与命中是**启发式**：用于同一稿件改写前后比较，不代表学术质量；逻辑、创新点、实验设计仍需领域判断。
- `polish_check` 只保证“改稿没偏离原文”，不保证“原文本身正确”；不检索文献、不校验引文真伪。
- `polish_bib` 的默认检查只做**机械**检查（键、字段、页码、年份、括号、交叉引用），不核对文献真实性；需要核对 DOI 是否指向该文、标题/年份/作者是否与原刊一致时用 `action=verify`（经 Crossref 在线比对，实例内缓存，失败降级为离线 `crosscheck`），`action=crosscheck` 可离线检查 DOI/arXiv 编号形式与年份一致性。
- 云端质量取决于所选路由：路由缺失、配额耗尽或无凭据时返回 `unavailable / failed / over-budget`，此时应回退本地闭环，而不是反复重试。`maxCalls` 是插件进程内的累计预算；用满后 `polish_pipeline` 与 `polish_queue` 的统计会显示「跳过 N（预算用尽 M）」，任务仍记 `done`（原文保留），调整预算或重启进程后继续。
- 保守阈值会误报：领域确需被动语态或“我们”时，`advisories` 可忽略，`violations` 才必须处理。
- 公式、代码、URL 被屏蔽后分析，公式内部符号错误不在范围（但公式本体在 before/after 中单独守恒比对）。
- `polish_apply` / `polish_pipeline` 面向文本类稿件（tex/typ/md/txt）。`.docx` 不做二进制改写：需要时走 WPS 链路（本机已有 `wps-word` 技能）逐段替换，或让本插件产出逐段清单交人工合并。
- 状态面板需要页面加载 Client 半；关闭或卸载插件后面板随之移除。

### 审计看板（v1.8.0）

`POST /paper-polish/api/report {"force":true,"file":"pp-verify/thin.tex"}` 返回与 `polish_audit` 完全同源的测量对象；`GET /paper-polish/api/dashboard` 的 `report` 回放同一次测量（`generatedAt` 逐字相同，45 秒内不重复扫描）。真实稿件回读：公式 7、未定义符号 3（`Z`/`n`/`C` 带原文与行号）、引用高危 0、AI 痕迹 2/100、评分点 50/100、待办 9 条；生效规则读回合并值 `minRetention=0.55`（而非工作区文件的空覆盖值）、公式隔离开、锁定 `RMSE,YOLOv8`、禁用 `赋能,无缝衔接`。新进程尚未跑过任何工具时，端点返回「本实例还没有工作区」而不是空白板，面板的稿件输入框留空则回落到最近一次工具读过的文件。

### 去 AI 味（v1.9.0）

对 `pp-verify/thin.tex` 的真实回读（零 token 路径）：人味 **72/100 mixed**（节奏 CV 0.77＝人，句首 3 处撞车，证据句 34%，词表痕迹 3，空转评价 2），9 条处方逐行给到位置与改法；`action=deai` 改 2 处、跳过 0 处 → **93/100**，AI 味 2 → 0。

`action=rewrite` 的云端腿（`deepseek-official/deepseek-v4-pro → sdhj/glm-5.4`，守卫 `warn` 保留率 96%）把首句拆成人写的短长交错：

```
目标检测已广泛用于工业质检。然而缺陷检测精度仍显不足。为此，本文提出一种改进模型。
```

外部逐字节复核（PowerShell，不信工具自报）：数字多重集、`equation` 块字节、`\label` 集合、`[3]` 引文与「式(1)/式(3)」、`\begin/\end` 配对全部一致；原件 `thin.tex` 未被写入，产物落在 `thin.humanized.tex`。**结论段那句「具有良好的应用前景……奠定了坚实的基础」模型没敢动，所以判定停在 mixed** —— 它需要作者填真实前景，不是换个说法。

过程中抓到一个会毁稿的偏移 bug 并已修复：Pass A 曾拿 `maskProtected` 之后的偏移去切未掩码的原文，掩码改变了长度，第一个公式之后的所有偏移集体漂移，把 `\section{结论}` 啃成了 `\section{结论本文方法…础。`。现改为**每条改动都在最新的掩码快照里按内容定位、再 unmask 回落**，并加了一道纵深防御：改写前后的 LaTeX 命令集合必须一致。回归断言 `a command after a formula must survive the offset shift` 钉住这个场景。

同批修掉的还有两个真实缺陷：锁定短语检查原本要求「原文里根本没有的词也必须存在」，导致任何改写都被误判回滚（`skipped=5` 全红）；词典替换词未过滤说明性文字，会把「（写明为哪个后续工作提供什么）」直接粘进正文。

### GPT 句式深度去味 + 英文处理（v1.10.0）

新增正交于「词汇」的**句子构造层** `lib/gpt.js` 与工具 `polish_gpt`。GPT 论文被识破靠的是句式而非单词，所以这一层专打构造：`in today's fast-paced world` 引子、`it is important to note that`、双破折号插入语、`not just X, but Y`、`not only … but also`、`A, B, and C` 三项排比、`…, thereby underscoring/enabling …` 分词拔高尾句、`But why? The answer is …` 自问自答、`plays a pivotal role`、`a testament to`、`in the realm of`、`By leveraging X, we …`、`This study demonstrates` 无灵主语、营销形容词串、句长过于均匀——共 20 类（含 `不仅…而且`、`无论…都`、`从…到…` 三类中文 GPT 句法）。

对一段典型 GPT 英文的真实回读（零 token）：`polish_gpt(detect)` 句式分 **77/high**、密度 4.25/句、em-dash 2、命中 12 类（adjective_pile×4、neg_contrast×2、emdash×2、unlock/testament/realm/tricolon/by_gerund…）。`polish_gpt(prescribe)` 给 12 类处方、其中 **4 处零 token 可自动改**。`polish_gpt(repair)` 改 5 处、跳过 0 处、分 77→**72**——分数只小降是**故意的**：repair 只吃免费的结构修复（破折号→逗号、`each and every`→`each`、句首引子删到不动点），而真正的三项排比、否定对比、分词尾句需要作者或 `polish_rewrite(mode=degpt)` 改写，绝不为刷分而误删主张。

`polish_humanize` 同步并入第 7 维 GPT：同一段 assess 人味 **41/machine**、`structural=true`；deai 41→44 仍判 machine。这钉住了核心原则——**人味分能靠删词涨上去，「像人」不能**：只要句子还是 GPT 模板搭的，判定就卡在 mixed/machine，逼用户去动结构而不是换同义词。`rewrite` 在 GPT 句式分 ≥40 时自动切 `degpt` 云端模式（system 注入句式规避清单）。

英文处理一并加强：`humanize.EMPTY_TELLS` 补 10 条英文空转评价（`results demonstrate the effectiveness of`、`holds great promise for`、`provides valuable insights into`、`marks a milestone`、`achieves state-of-the-art performance`…），此前该表几乎全是中文；`deai` 新增词形守卫，绝不把 `leveraging→use` 粘成「by use deep」（-ing/-ed 命中而替换词是原形即跳过，交处方）。

外部逐字节复核（PowerShell，不信工具自报）：`repair` 与 `deai` 前后数字多重集、`equation` 块字节、`\label` 集合、`[n]` 引文、`\begin/\end` 配对全部一致；返回体 JSON 无损；`polish_gpt` 三动作 `execute+render` 全跑通并纳入 smoke 的工具清单。

### 学术 GPT 腔（v1.11.0，用一篇真实 model-written MCM 论文校准）

拿用户的一篇全 GPT 论文当标尺，发现旧 detector 严重漏检：它对纯营销腔 detector 打 **0/100**。原因——一篇**写得好的 GPT 学术稿**不会说 delve/leverage/unlock the potential，它精确、克制、句长参差（CV 0.88 反而像人），它的指纹在另一套**学术构造**里。于是 `lib/gpt.js` 加了 `family:'academic'` 一族（共 8 类）：

| tell | 真实样例 | 全篇频率（每 100 句） |
|---|---|---|
| 尾部「…, not Y」 | “290 individuals, **not 290 events**”、“prior dependent, **not identified bounds**” | 1.24 |
| `rather than / instead of` | “estimated **rather than** assumed”、“sensitivity **rather than** prediction” | 2.48 |
| 分号连写子句 | “identified**;** absolute vote counts … cannot” | 2.94 |
| `is not X; it is Y` 对举 | “**is not** measurement of individual support**; it is** the prior asserting near-equality” | 低频但极诊断 |
| `and never X / never present` | “we report the conditional distribution **and never** a vote count” | 0.23 |
| 链式比较 A above B above C | “percentage **above** half-power **above** rank” | — |
| First/Second/Third 清单腔、`by construction` 自证 | “**by construction**… 100%” | — |

评分重做：**营销按每句密度**（短文快速饱和），**学术按每百句率**（长文不稀释）+ **共现签名**（尾部 not + rather-than + 一条对举/and-never 同时出现 = 机器节拍，`families.academic.cluster`）+ **开篇/摘要单独分**（GPT 语气最集中在首页，整篇平均会被方法/结果段稀释）。返回体新增 `families:{marketing,academic}` 与 `openingScore`，`polish_gpt detect` 渲染分别报两族命中与摘要分。

真实论文回读：整篇 **35/elevated**（100 命中 / 12 构造 / 学术簇触发）、摘要页 **46/elevated**；**等义的人类改写仍 6/clean** —— 阈值只盯机器节拍，不误伤正常学术对冲。学术 tell **一律只 prescribe、不自动删**（删了丢主张），改交给 `polish_rewrite(mode=degpt)`，其云端指令已并入这套学术构造清单。回归测试 `test/gpt.mjs` 用真实论文原句固化为断言（51 条），smoke 端到端 families 字段。

### 接入开源权威资料（v1.12.0）

去 GitHub 取现成的高质量资料系统补强，不闭门造车：

- **第三族 `chat`（聊天残留 / 元话语）**：移植 [Wikipedia「Signs of AI writing」(WikiProject AI Cleanup)](https://en.wikipedia.org/wiki/Wikipedia:Signs_of_AI_writing) 与 [blader/humanizer（14.5k★，arXiv:2606.04177 覆盖 30 个 LLM 的语言学研究背书）](https://github.com/blader/humanizer) 的模式库，落地为 12 条高精度 tell：聊天残留（`I hope this helps`/`Let's dive in`）、固定套话外壳（`it is important to note`/`when it comes to`/`in today's world`）、铺垫式开场、跟假想敌争辩（`I'm not saying`/`some might say`）、装深刻空话、`X 是 Y 的镜子`警句、含糊关联（`associated with`/`linked to`）、借来的权威（`experts argue`）、**知识边界免责声明**（`as of my last training`/`it appears that`）、写文档本身而非主题（`the table below compares`）、戏剧化短句收尾、回避 is/has（`serves as`/`boasts`）。命中聊天残留或免责声明 → `families.chat.smoking=true`。
- **跨族共现 synergy**：Wikipedia 的核心判据是「look for clusters，单个标记不算数」。`detect` 按 marketing/academic/chat 三族分别计分，≥2 族活跃时叠加，返回 `families` + `clusterAny` + `openingScore`。
- **可读性电池**：照 [textstat/quanteda](https://github.com/textstat/textstat) 标准公式，`polish_scan` 输出 Flesch 阅读流畅度、Flesch–Kincaid 年级、Gunning Fog、SMOG、ARI，`grade≥18` 触发 medium 告警——密集长句是独立于 AI 味的可读性硬伤。

真机验收：纯聊天腔 LLM 稿 `detect` = **75/high + smoking**；用户那篇严肃 GPT 论文 = 35/elevated（学术 82 / 营销 18 / 开篇 48 / 写文档交代 ×2）；人类改写对照 = 6/clean，三族均不误报。`test/gpt.mjs` 62 断言（含 chat 族 + 可读性），全量 353 断言绿。

> 出处：Wikipedia WikiProject AI Cleanup「Signs of AI writing」；blader/humanizer、softaworks/agent-toolkit/humanizer、humzakt/ai-writing-markers；El Attar et al., arXiv:2606.04177；textstat / quanteda 可读性公式。

### 用社区实战 prompt 打磨英文润色（v1.13.0）

`polish_rewrite` 的云端提示过去只有通用校订指令。这次把 [awesome-ai-research-writing](https://github.com/reason-machines/trending-skills)（MSRA / 字节 Seed / 上海 AI Lab / 北大 / 中科大 / 上交研究者的 battle-tested prompt 库）与 [scipilot-writing-skill](https://github.com/Haojae/scipilot-writing-skill) 的 IRON RULES 蒸馏成一份英文风格契约 `EN_STYLE_CONTRACT`，输出为英文时自动注入 `rewritePrompt` 的 system（中文输出不注入，靠 `mostlyLatin` 判定；refine 修复轮也带）：

- 角色：母语英语、并为 NeurIPS/ICML/ICLR 审稿的领域作者
- 常见词优先（use 不用 utilise；未被证明不用 demonstrate）
- 方法与结果用现在时；过去时只留给已完成的实验
- 禁 em-dash（改从句/同位语/括号/另起句）、禁 `\item` 列表堆砌（还原成连贯散文）
- 杀套话（Moreover / Furthermore / It is worth noting that / In summary）与空心程度词（significant / crucial / novel / robust 需数值支撑）
- hedging/boosting 必须锚定证据，不许 overclaim（scipilot IRON RULE 6）
- 关键信息前置、一句一主张、句长错落
- LaTeX-safe：转义 % _ & #，`\cite/\ref/\label` 键与公式字节不动，输出 LaTeX 不输出 Markdown

同时 `academic / native / concise / translate` 四个 mode 指令按上述细化；skill §4 增补「社区实战 prompt 提炼」清单（含 scipilot 的 Part1 改后 / Part2 回译 / Part3 changelog 三段式，对应本插件 `polish_diff` + `polish_translate` + `.polish-report`）。回归：`test/selftest.mjs` 断言英文输出注入 `English-manuscript style rules`、中文不注入、拉丁文本自动判定；全量 353 断言绿。

### 两个新工具：交付前写作门 + 图表题注（v1.14.0，并行子智能体实现）

按 scipilot 的 `writing_lint.py`「机械自检闭环」与 awesome-ai-research-writing 的 Prompt #10/#11「图/表题注」，用两个并行子智能体各建一个自包含模块（只新建文件、不碰 index.js，由 lead 单点接线，规避并发覆盖）：

- **`polish_lint`**（[lib/lint.js](lib/lint.js)）：纯本地零 token 的确定性写作门，输出 `verdict = pass·warn·fail` + `findings[]` + `todos[]`。检查 9 类：LaTeX 裸 `% _ & #`（先 `maskProtected` 屏蔽 `$...$`，公式内不误报）、全角标点混入拉丁句、双空格/标点前空格/括号内空格/em-dash 写法、叠句点/缺句末标点、引用标记 `[ 12 ]`/`models[12]`/`et al`、无数字支撑的强断词（significant/improve/outperform…）、复用 `gptSignature` 的句式门、可读性年级。判定守"信号≠证据、看共现"——GPT 分或 hedge 单独最多 warn，≥2 软信号叠加或有机械硬伤才 fail，绝不误伤人类稿。
- **`polish_caption`**（[lib/caption.js](lib/caption.js)）：`draft` 走云端生成 LaTeX 题注（`\textbf{短标题}` 起头、what/takeaway/how-to-read、present tense、图 <80 / 表 <60 词、子图 (a)(b)、`\cite/\ref/\label` 与数字单位不动、禁 Markdown 加粗），`lint` 是确定性校验（Markdown 加粗/列表→fail，过去式/空话/超词数/缺加粗→warn，未定义缩写/表列无单位/孤 (a)/无自指→info）。`lint` 还会扫文件里全部 `\caption{}` 块。llm 不可用时 draft 降级只回提示词 + 自检。

接线后：`test/lint.mjs` 51 断言、`test/caption.mjs` 60 断言，smoke 工具清单升到 **25 工具**，全量 **464 断言绿**。

`polish_lint` 已**接入两处自动化闭环**，不再只是手动工具：① `polish_pipeline(write=true)` 跑完自动对成稿过一道 lint 门（返回 `lint` 字段 + render 末行显示 verdict/FAIL/WARN/待修）；② `polish_audit` 报告新增「交付前写作门」段（verdict + 五类计数 + fail todos 并入 warnings/待办，header 行与 stats 暴露 `lintVerdict`/`lintFail`）。`test/lint.mjs` 含 6 条 lint→audit 集成断言（共 51 绿）。


### 文献库卫生：`polish_bib`（v1.15.0，规则取自 biblint）

对比现有工具链后选定的缺口：TeXtidote 管 LaTeX 结构、write-good / proselint 管英文散文、biblint 管 `.bib`，而本插件此前只有 `polish_refs` 做正文标签与引用的交叉检查，没有检查文献库本身。`polish_bib` 按 biblint 的 `check` / `dups` 落地 11 类确定性检查：

- **fail**：重复键、条目括号未闭合——这两类会让 BibTeX 直接报错，编译都过不去
- **warn**：按条目类型缺必填字段（14 种类型；`book` 允许 `editor` 代替 `author`，`inproceedings` 要 `booktitle`）、同条目字段重复、`year` 非四位整数、页码倒置、`author` 里写 `et al`（应写 `and others`）、字段内 `$` 奇偶不配对、`@string` 重名、标题重复（忽略大小写/标点/虚词）
- **info**：页码用单连字符（`1-9` 应为 `1--9`）、`doi` 带 URL/`doi:` 前缀、`eprint` 缺 `archivePrefix`、标题以句点结尾、未知条目类型
- **交叉检查**（传 `tex` / `texFile`）：正文 `\cite` 了但库里没有（warn）、库里有却没人引（info）

刻意不抄 biblint 的「非 ASCII 字符」规则：中文标题与重音姓名是合法的，报了只会训练用户忽略整份报告。判定沿用同一套 `fail > warn > pass`，`todos` 只列 fail。`test/bib.mjs` 50 断言：解析（嵌套花括号、引号值、`@preamble`/`@string`、括号分隔条目）、每类 finding 的 id 与行号、中文标题不误报、2000 条目大输入、limit 截断、JSON 无损。


### LaTeX 结构规则接进 lint（v1.16.0，取自 TeXtidote）

上一轮调研里 TeXtidote 的 `sh:*` 规则是最值得抄的一块：它专查“能编译但排版不对”的毛病。这轮按规则号逐条映射进 `polish_lint`：

| TeXtidote | 本插件 id | 查什么 | 级别 |
|---|---|---|---|
| `sh:001/002/003` | `section_title_case` / `section_title_punct` | 标题首字母小写、全大写、以 `. , ; :` 结尾 | warn / info |
| `sh:capperiod` | `caption_period` | `\caption{}` 不以句末标点结尾 | info |
| `sh:c:001/002` | `cite_space_before` / `cite_space_after` | `work\cite{x}` 缺前置空格；`\cite{x} .` 多后置空格 | info / warn |
| `sh:hcfig/hctab/hcsec` | `hardcoded_ref` | `Figure 3`、`Table 2`、`Section 4`，以及中文「如图 1」「由式(1)」 | warn（聚合成一条） |
| `sh:relpath` | `absolute_path` | `\includegraphics{C:/…}` 绝对路径 | warn |
| `sh:nonp` | `hard_pagebreak` | `\newpage` / `\clearpage` / `\pagebreak` | info（聚合） |
| `sh:stacked` / `sh:secskip` | `stacked_heading` / `level_skip` | 两标题之间无正文；`\section` 直接跳 `\subsubsection` | warn |

校准用的真实稿是 `pp-verify/thin.tex`（中文、含 equation 环境与「如图 1」「由式(1)」）：新规则只报出 2 处硬编码编号，其余零噪声；一篇结构规范的英文样例（`~\cite`、`Figure~\ref`、题注带句点）判 `pass`、结构项为 0。

校准过程还修掉两个**既有误报**：① `\begin{equation} w_i x_i \end{equation}` 里的下标 `_` 被当成正文未转义（现在公式环境按等长空格屏蔽，偏移不变）；② 中文 GB/T 写法的「提升 3.2 个百分点[3]」被当成引用粘连（`CITE_GLUE` 不再匹配 CJK）。另外「目标函数如下：」这类冒号收尾的引导句不再被判缺句末标点。结构类问题最高只到 warn，不会单独把稿子判成 FAIL。


### 结构与风格的深水区（v1.17.0，补齐 TeXtidote / write-good / proselint 余项）

v1.16.0 接完浅层结构规则后，这轮把剩下的“容易误报、所以先没做”的四条补齐，全部按**聚合 + info** 落地，不影响 verdict：

| 来源 | 本插件 id | 查什么 | 判定方式 |
|---|---|---|---|
| TeXtidote `sh:nsubdiv` | `lone_subsection` | 一个章节只有一个下级小节 | 全文聚合一条 info |
| TeXtidote `sh:seclen` | `section_short` | 两个标题之间不足 100 词（中文按 2 字≈1 词折算；参考文献/致谢/附录跳过） | 聚合一条 info，报数量与首个短节 |
| write-good `passive` | `passive_density` | 含被动句的比例（be + 过去分词，含不规则表） | 占比 ≥ `passiveLimit`（默认 0.35）且 ≥8 句才报，info |
| proselint `uncomparables` | `uncomparable` | very unique / more optimal 这类程度词 + 极限形容词 | 聚合 info |
| proselint `ras_syndrome` | `redundant_acronym` | PIN number / ATM machine / PDF format 等缩写与全称重复 | 聚合 info |

三条设计约束：① 被动只在英文/混排稿上算，中文稿不触发；② `section_short` 对中文按字数折算，避免把 200 字的小节误判成“空节”；③ 阈值可通过 `polish_lint(passiveLimit=0.5)` 调，默认值来自校准——`pp-verify/thin.tex`（34 行样例）会报 6 个短节，属预期；正常 300 字以上的中文章节不触发。

校准后 `thin.tex` 的全部输出：1 条 `hardcoded_ref`（warn）+ 1 条 `section_short`（info），没有其他噪声；规范英文样例结构与风格项均为 0。


### 规则型语法层：`polish_grammar`（v1.18.0）

LanguageTool 那种“2000+ 条语法规则”本质是词表 + 词性标注，搬进插件要么带几十 MB 词典，要么误报失控。这轮做的是**不需要词表也能确定性判定**的那一层，28 类规则：

- **冠词**：a/an 按发音判——`an MRI`、`an LED`、`an 8-core`（字母名/数字读音），`a university`、`a user`（/juː/），`an hour`、`an honest`（静音 h）；`historic/historical` 两种写法都放行
- **重复词**：`the the`、`of of`；`had had`、`that that` 明确放行
- **经典易混**：its/it's、their/there/they're、then/than、affect/effect（只查名词方向）、lead/led、comprised of、consist of 被动、discuss about、emphasize on、can be able to、despite of、the reason is because、a lot 拼写、loose/lose、a criteria、less + 可数复数、amount of + 可数复数、逗号 + et al.
- **中式句式**：although…but、because…so 同句并用；`According to X, it shows…` 冗余框架（info）
- **标点空格**：逗号/句号/分号后缺空格、标点前多空格；自动跳过 `e.g.`/`i.e.`/`Fig.`/首字母缩写/数字小数点/LaTeX 花括号内部
- **大小写**：小写 `i`；GitHub/LaTeX/Python/MATLAB 等专名（info）
- **一致性**：英式/美式混用（colour/color、modelling/modeling…）
- **冗词与单位**：`in order to`、`due to the fact that` 等 12 条；`10 %`、`5 mins`

明确**不做**：拼写检查、主谓一致、时态——这些需要词典或 parser，硬猜只会制造用户学会忽略的噪声。规则全部 warn/info，不产生 FAIL，也不改原文。

校准：干净学术段落零命中；中文稿基本不触发（规则以英文词形为锚）；`\cite{a,b}`、`$a apple$`、行内代码都不会误报。`test/grammar.mjs` 58 断言，覆盖每类规则的命中与放行两侧。


### 投稿前体检：`polish_preflight`（v1.19.0）

到 v1.18 插件有 27 个工具，但用户真正想问的只有一句“能不能投”。此前得分别调 lint、refs、math、template、rubric、trace、grammar、bib，再自己把八套结论词（pass/warn/fail、clean/warn/risk、分数、empty）对齐——这一步现在由 `polish_preflight` 负责：

- **一次调用跑完 9 项确定性检查**（lint / refs / math / template / rubric / trace / grammar / stats / bib），`checks` 可只跑子集；传 `bib` 才跑文献库
- **统一结论**：`pass / warn / fail` + 0–100 准备度（阻断 −12、建议 −2，纯算术、可解释）
- **阻断策略是刻意收窄的**：只有 lint FAIL（机械硬伤会排出坏 PDF）、refs 高危（断链/重标签是错内容）、bib FAIL（重复键/未闭合直接编译失败）算阻断；math 的未定义符号、template 的章节顺序默认只算建议——这两类经常是有意为之，默认阻断会变成“狼来了”；`strict=true` 可把它们升级为阻断
- **输出可执行**：`blockers` / `advisories` / 按优先级排序的 `todo`，每条带行号与修法；`write=true` 落一份 Markdown 报告

不新增任何启发式：rubric、trace、grammar 的分数原样透传，preflight 只做归约。`test/preflight.mjs` 36 断言，覆盖通过/三类阻断/建议项/strict 升级/非阻断 FAIL 标注/子集/缺 bib/空稿/JSON 无损与 Markdown 渲染。全量 14 套件 **638 断言全绿**。


### 预检进入交付闭环（v1.20.0）

v1.19 的 `polish_preflight` 还只是一个独立工具；这版把它接进已有的自动化路径，不再需要用户手动汇总：

- `polish_pipeline(write=true)` 写完 `.polished` 后，除原有的 lint 交付门外，返回体新增 `preflight` 字段（verdict / score / blockers / advisories / todo），render 末行直接显示——一次流水线就给出「能不能投」的结论
- `polish_audit` 与面板审计看板共用同一份测量：新增「投稿前体检」段（结论、准备度、逐项状态、阻断/建议、待修），`stats` 暴露 `preflightVerdict` / `preflightScore` / `preflightBlocking`；面板新增「投稿准备度」KPI 与「投稿前体检」行
- 刻意避免重复告警：传了 preflight 时，审计报告不再为同一次 lint FAIL 另发一条「交付前写作门 FAIL」警告；preflight 的 todo 并入报告待办
- `guidance` 告知模型这些结论已在流水线成稿与审计报告里，不必再手算一遍

`test/lint.mjs` 84 断言（新增 6 条审计接入）、`test/p4.mjs` 52 断言（新增 4 条看板同源），smoke 的面板端点断言覆盖 preflight 字段；全量 14 套件 **648 断言全绿**。真实稿回读确认 pipeline 成稿带 `preflight` 且 render 显示该行。


### 预检不再重复扫描（v1.21.0）

v1.20 把 preflight 接进面板后发现一个浪费：面板每 3 秒重测时，lint / refs / math / template / rubric / trace / grammar 会被审计与 preflight 各算一遍。`runPreflight` 现在接受 `precomputed`——调用方把**已经测过的**扫描结果直接交进来，只补没测的那几项：

- `polish_audit` / 面板的一次测量复用 8 项（lint、refs、math、template、rubric、trace、grammar、stats），只有新增的检查各算一次；`stats.preflightReused` 记录复用数，smoke 断言面板确实 ≥5
- `polish_pipeline(write=true)` 复用刚跑过的 lint 结果，不再为交付门重跑一次
- 独立调用 `polish_preflight` 行为不变；复用是可选参数，不会改变归约规则与阻断策略
- 面板复用的是工作区感知版的 refs（带 `files` 交叉检查），所以看板结论可能比独立 preflight 更完整，这是刻意保留的差异

`test/preflight.mjs` 40 断言（新增 4 条复用契约）、`test/p4.mjs` 53 断言、`test/smoke.mjs` 的面板端点断言复用计数；全量 14 套件 **653 断言全绿**。


### 代码审查修复（v1.22.0）

对归约与接线层做了一轮针对性审查，修掉三处真实问题：

- **审计报告待办重复**：preflight 已经带 `[写作门（lint）]` 前缀的待办，审计又原样追加一遍 lint 的 `todos`；现在会剔除已被 preflight 覆盖的 lint 项，并对合并后的列表按顺序去重。同一条硬伤不再在待办里出现两次
- **WARN 静默**：有 preflight 时，为避免与 lint 告警重复，曾把 lint WARN 一并吞掉；现在 preflight 为 `warn` 时仍会给出一条「投稿前体检 WARN」提醒（含建议项与准备度），FAIL 的阻断逻辑不变
- **模板标识串味**：`config.preset` 是写作风格预设（`general` / `academic`…），不是评分/章节模板 id（`cumcm` / `mcm` / `generic` / `journal`）。之前面板把前者漏进确定性扫描器；现在按 `RUBRIC_IDS` / `TEMPLATE_IDS` 分别解析，互不污染

`test/lint.mjs` 87 断言（新增 3 条：去重、WARN 提醒、lint 项不重复）；全量 14 套件 **656 断言全绿**。另扫过一遍：`index.js` / `client.js` / `lib/*.js` 无遗留 `console.log` / `debugger` / `TODO` / 空 `catch {}`。


### 数学扫描从 81 秒降到毫秒级（v1.23.0）

性能基准暴露了一个真问题：26 万字符的合成稿上，`inspectMath` 跑了 **81.2 秒**，而 lint 194ms、refs 8ms、trace 76ms、grammar 27ms。原因是每个符号/引用/标签都调用 `lineOfIndex()` 从头逐字符数换行，复杂度是 O(字符数 × 命中数)，大稿直接把面板 3 秒轮询和 preflight 拖死。

修法是一次性建行索引（起始偏移数组 + 二分查找），并把「取某一行原文」也改成从预切好的行数组读取；定义句里的 `inBlock` 从线性扫描改成二分。行号语义保持不变：指向换行符时归前一行，指向下一行首字符时归后一行。

- 同稿复测：`inspectMath` **74ms**，`runPreflight` 全跑 **450ms**（原来仅 math 就 81 秒）
- 新增 `test/math.mjs` 7 断言：断链/未定义符号的行号、无显式行索引时 `collectDefinitions` 仍可用、JSON 无损、15.7 万字符稿 2 秒预算内完成且 findings 有上限
- 全量 15 套件 **663 断言全绿**


### 共享行索引，扫掉其余同类瓶颈（v1.24.0）

v1.23 只修了 `math.js` 的行号计算；更大稿基准显示同一模式还藏在 `formula.js`（每个公式分段都数一次换行）和 `refs.js`（每条引用都数一次换行）。把行索引抽成 `lib/lines.js` 一次建好、二分查询，三处共用：

| 38.2 万字符密稿（1600 段、1600 个公式、1600 处断链） | 修前 | 修后 |
|---|---|---|
| `checkRefs` | 848ms | 6ms |
| `inspectMath` | 2613ms | 60ms |
| `auditRubric`（含公式分段） | 892ms | 53ms |
| `runPreflight` 全跑 | 4555ms | 360ms |

行号语义不变（换行符归前一行，下一行首字符归后一行）。`test/math.mjs` 扩到 11 断言，新增公式分段与 refs 的时间预算和精确行号；全量 15 套件 **667 断言全绿**。


### 英文写作教练（v1.25.0）

此前英文能力集中在**句子与词法**：`polish_grammar` 管冠词/易混词/中式搭配，`polish_gpt` 管句式构造，`prompts.js` 管改写时的风格契约。段落和章节层面一直没人管——论文可能每句都合规，却“没有写够该写的”。这版补上第 29 个工具 `polish_english`：

- `assess`：段内连续以同一词开头、连续句长过于均匀（CV < 0.35）、名词化密度 > 8/100 词、缩写首次出现未给全称、后续句子与段首主题词脱节；按标题自动识别 abstract/introduction/methods/results/discussion/conclusion，核对每节必备 move（背景、缺口、目标、方法、发现、局限等）。给 0–100 分、逐条行号与可直接照做的修法，**全部 advisory，不阻断交付**
- `plan`：直接返回目标章节的 move 清单和英文起句模板（如 `However, existing approaches do not ...`、`Our main contribution is ...`），写初稿或用 `polish_rewrite` 之前先看一眼
- `sections`：列出可用章节

同时把这套段落/章节契约注入英文改写提示词：一段一个主张、后续句子必须兑现段首、章节 move 要齐、缩写首次展开、名词化改回动词。既有扫描器不重复这些检查，`polish_english` 只覆盖它们没管的层。

`test/english.mjs` 20 断言、`test/smoke.mjs` 新增工具实跑与渲染、`test/selftest.mjs` 钉住提示词契约；全量 16 套件 **688 断言全绿**。


### 章节 move 参与改写（v1.26.0）

v1.25 的教练还只是“写完再体检”。这版让它进入写作回路：

- `rewritePrompt` 在英文输出时自动识别章节（或读 `section` 参数），把该章节的 move 清单与英文起句模板一起送进模型；明确要求**只核对已有材料**，缺的内容不许编，放进 `unresolved`
- `polish_rewrite` 新增可选 `section` 参数；改写返回体多出 `english` 字段（与 `polish_english assess` 同一份测量），render 末段直接显示段落级结论与待改
- 实现放在 `cloudRewrite` 层，所以任何走云端改写的路径都自带这份反馈，不是工具壳上的特例

`test/selftest.mjs` 钉住中英文提示词分流与章节清单注入，`test/cloud.mjs` 新增一条端到端断言：模型确实收到 `Section move checklist (results)`，且返回体带 `english` 评估。全量 16 套件 **689 断言全绿**。


### 时态与段落衔接（v1.27.0）

审稿人最容易挑、而句子级扫描器看不见的两类问题补上了，仍然全部 advisory：

- **时态一致性**：Methods 里已完成的步骤应统一过去时；Results 里具体发现用过去时，但 `Table 1 shows ...`、`These results indicate ...` 这类指向当下文本的现在时属于惯例，不报警。只有两侧都有足够证据、且来回摆动时才提示，修法直接写明约定；`stats.tense` 给出现在/过去计数
- **段落衔接**：相邻两段都有实质内容、下段首句既没有 `However` / `Thus` / `In contrast` 等承接词、也没有复述上段主题词时，报一条 `paragraph_cohesion`，定位在下段首行；已有过渡词或用 `This` / `These` 回指的段落放行

同时纠正了改写契约里“方法与结果都用现在时”的过度简化，`EN_STYLE_CONTRACT` 现在按“完成的动作用过去时、仍然成立的事实用现在时”表达，并新增段落之间的衔接规则；`polish_english` 的描述与渲染也显示时态计数，本地教练和云端改写遵循同一套约定。

`test/english.mjs` 扩到 33 断言（含误报防护：一致过去时、图表现在时、已过渡段落均放行），`test/selftest.mjs` 钉住新契约。全量 16 套件 **702 断言全绿**。


## 润色二次验证与可视化报告（v1.52.0 起，v1.53.0 九模块 + 项目策略 + 流水线自动验收）

`polish_check` 回答「事实动没动」，`polish_verify` 回答下一个问题：**「改完之后真的变好了吗？润色有没有引入新的问题？」** 它纯本地确定性运行（零 token），不改写用户稿件；唯一写盘动作是把报告写进插件自己的 `.dsh-paper-polish/verify/`。

### 两层检测

- **保真层**（有原稿时自动运行）：复用 `check` 的事实核对（数值丢失/新增、引文改变、专名丢失、主张强度上升/下降、改写超限、保留率不足）与 `guardUnit` 守卫（公式字节隔离、假设句保护、锁定短语、禁用词、保留率下限）。硬失败即 **FAIL**。
- **质量层 9 个可勾选检测模块**（`checks` 参数，默认全跑）：`scan` 表达与可读性、`lint` 交付写作门、`grammar` 语法与搭配、`stats` 统计报告体例、`english` 英文学术写作教练（段落统一/节奏/名词化/缩写/IMRaD move/时态/衔接，全部 advisory，原样分）、`discourse` 跨段模板（连续段同收尾/同起头/均匀节奏/相邻近义重读，按 `100 - 风险分` 归一，分数越高越干净）、`trace` AI 痕迹、`gpt` GPT 句式指纹、`humanize` 人味六维。全部换算成「0–100，越高越好」的模块分并给出「原稿分 → 润色分 → Δ → improved / unchanged / regressed」；新增两模块后雷达图与综合均分自动按 9 维计算。
- **问题溯源**：改后文本里的每条问题按 `module | id | 原文片段前 36 字` 在原稿结果中查重——原稿已有 → `preexisting`；其余 → **`introduced`（润色新引入）**。这正是「二次验收」最值钱的一栏。

### 判定规则（透明可预期）

- `fail`（阻断）：`check` 事实 violations（数值增删/丢失、引文改变、专名丢失、断言强度上升、改写超上限、保留率不足）、守卫硬失败（`formula_drift` / `assumption_touched` / `locked_phrase_lost` / `forbidden_used` / 守卫判定的 `low_retention`）。
- `warn`（默认不阻断）：实质风险软提示（`entity_added` 新增专名、`claim_weakened` 结论被削弱、`term_drift` 术语漂移、`lang_shift` 语言比例变化、`length_grew` 明显灌水）+ 质量层回归（新增 lint FAIL、新引入 high 级问题、综合质量分下滑超过 `maxScoreDrop`（默认 8 分）、或小幅下滑 >2 分）。
- `strict: true`：把「新增 lint FAIL」「新引入高严重度问题」「综合质量分显著下滑」也升级为 `fail`。
- 仅参考（`advisories` 字段展示，`informational: 1`，**不改变判定**）：`length_shrank`（删套话导致的缩短——内容保留率已把关）、`sentence_count`、`style_regressed` / `style_added` / `longer_sentence`（已由 7 个质量模块更精细地衡量，避免重复告警）。**去套话越成功越是 PASS**，不会被误判。

### 可视化报告（离线、自包含、可交互）

默认写 `.dsh-paper-polish/verify/verify-<内容哈希>.html`（同内容幂等覆盖，不堆文件；`write:false` 关闭；`markdown:true` 另写同名 `.md`；`includeHtml:true` 在返回值附全文；`outDir` 可改子目录，越界由 `insideWorkspace` 拒绝）。HTML 全部内联 CSS + 内联 SVG + 少量原生 JS，零外部网络请求，所有用户文本严格转义（内嵌 JSON 的 `<` 转义为 `\u003c`）：

- 顶部：PASS/WARN/FAIL 徽章、综合分仪表盘（SVG 环形）、6 张核心指标卡（分数对比、保留率/改动比、lint FAIL、新引入问题、公式核对、词数/句数）。
- **模块雷达图（SVG）**：原稿灰色虚线多边形 vs 润色稿彩色多边形；下方模块对比表（得分条、Δ、趋势、判定）与可展开的每模块细项指标。
- **雷达图按实际启用的模块动态绘制**（v1.53.0 起满配 9 轴，`checks` 子集时只画选中的模块）。
- **可筛选问题清单**：全部 / 仅新引入 / 高 / 中 / 低 + 模块下拉 + 关键词搜索；每条含严重度、来源徽章、模块·规则、行号、原句片段与修复建议。
- **段落变化概览** + **全文内联词级高亮**（`<del>` 红删除线 / `<ins>` 绿底；公式块单独隔离标色）+ 可展开的原文/润色稿并排全文。
- **公式隔离核对**：保持不变 / 丢失 / 新增逐条列出。
- 参考提示折叠区与「复制 Markdown 报告」按钮（离线剪贴板）。

### 用法

```js
polish_verify({ before: originalText, after: polishedText })               // 对比 + 报告
polish_verify({ file: 'paper.polished.tex' })                              // 自动匹配 paper.tex 原稿
polish_verify({ beforeFile: 'paper.tex', file: 'paper.polished.tex', strict: true, markdown: true })
polish_verify({ text: '一段待检测的润色稿' })                               // 无原稿 → 单稿深度检测报告
polish_verify({ before, after, checks: ['scan', 'lint', 'gpt', 'humanize'], includeHtml: true, write: false })
polish_verify({ action: 'modules' })                                       // 列出 9 个可用检测模块
```

自动读取项目配置：`.polishrc.json` 的阈值（`maxSentenceWords` / `maxSentenceChars` / `minRetention` / `maxChangeRatio`）、词表（`cliches` / `buzzwords` / `hedges` / `words.forbidden`）、`detect.*` 开关，以及 `guard-rules.json` 的 `protectedPhrases` / `forbiddenKeywords` / `minRetention`（`guard-rules` 的 `forbiddenKeywords` 经 `mergeRc` 与 `.polishrc` 的 `words.forbidden` 合并去重——本版顺带修复了 `rc.js` 只读 `forbidden` 而漏读 `forbiddenKeywords` 的合并缺陷）。

### v1.53.0 — 项目验证策略、双新维度、流水线自动验收

- **`.polishrc` 的 `verify` 段**：`"verify": { "checks": ["scan","lint","grammar","stats","english","discourse","trace","gpt","humanize"], "strict": false, "maxScoreDrop": 8 }` 作为项目的默认验证策略。`polish_verify` 的本次参数优先于项目值（`checks`/`strict`/`maxScoreDrop` 都按“显式参数 > .polishrc > 内置默认”）；`checks` 小写去重，非字符串/空白条目忽略并告警，未知模块名会在报告 `notes` 中列出；非法 `strict`/`maxScoreDrop` 只忽略该键并给 `configWarnings`。合并进 `effective.verify` 并记录 `sources.verify`，`describeRc` 也会显示。
- **两个新质量模块**：`english` 复用 `assessEnglish`（0–100 写作教练分，hotspots 归入 medium/low 问题，含 `acronym_unexpanded` 等；`words.acronyms` 白名单/必展开表与 `detect.sentenceRhythm`/`nominalisation` 开关经 `.polishrc` 同源），`discourse` 复用 `scanDiscourse`（风险分反向归一为质量分，`closer-monotony`/`transition-spam`/`opening-monotony`/`uniform-*`/`loop-paraphrase` 等规则映射为 `discourse_*` 问题，`.polishrc` 的 `closerShare`/`transitionShare`/`openerShare`/`rhythmCv`/`loopOverlap`/`minParagraphs` 同源生效）。两模块同样参与 `introduced` / `preexisting` 溯源；在无英文内容或段落样本不足时各行按原库的安全降级（不制造高风险断言）。
- **`polish_pipeline(write=true)` 自动二次验收**：在已产出 `.polished.*`、跑完 `lint` 与 `preflight` 之后，工具层用同一份 `.polishrc`/`guard-rules` 配置把原文件与成稿交给 `verifyRevision`，返回 `verify` 摘要（`verdict`/`summary`/`scoreBefore→scoreAfter`/`scoreDelta`/`checks`/`introduced`/`improvedModules`/`regressedModules`/`blockers`/`warnings`/`reportRel`），并把离线 HTML 报告写到 `.dsh-paper-polish/verify/verify-<hash>.html` 同时追加进 `artifacts`；`render` 末段直接显示 PASS/WARN/FAIL、质量分变化与新引入问题数。该摘要是**参考报告**，不会阻断流水线写稿，也不会取代 `polish_verify` 按需重跑。
- **回执与透明**：`polish_verify` 返回值新增 `maxScoreDrop`（生效值）与既有 `strict`/`checks`，可直接核对项目策略是否生效；`verify2.mjs` 覆盖 9 模块、rc 解析/合并/覆盖优先级、工具默认与显式参数、流水线写稿自动验收与 HTML 产物。

## 旁支开发指南（v1.51.2）

主干已做完一轮代码卫生体检（死导出/未用 import 清零、白名单查表改 `Object.hasOwn`、术语表分支表改 null 原型、写盘加同路径串行锁、locale 同步）。从这里开分支加功能时按下面清单走，能少踩旧坑。

### 模块边界

| 位置 | 职责 | 约定 |
|---|---|---|
| `index.js` | 工具定义（`name` / `description` / `parameters` / `output.schema` / `output.render` / `execute`）、`resolveConfig`、`apply(ctx, config)` | 只做参数解析、调用 `lib/*`、组装返回体；所有注册走 `ctx.effect(...)` 保证卸载；不写业务启发式 |
| `lib/*.js` | 纯分析内核（多数无 I/O） | 只用 `node:` 内置模块与同仓 ESM（零第三方依赖）；写盘/读盘只经 `lib/store.js`（原子写、拒写 `.docx`、同路径串行）；对外导出只保留真正被其他模块或测试 import 的符号 |
| `client.js` | 插件详情页客户端脚本（面板） | 由 `webServer` 路由提供；不改用户文件 |
| `locale/zh.json` / `locale/en.json` | 市场/详情页文案 | 加工具后必须更新 `meta.description`（`test/robustness.mjs` 会检查每个挂载工具名都出现，且写明当前工具数） |
| `corpus/*.json` | 误报/漏报回归语料 | `test/corpus.mjs` 逐条回放；修误报优先往这里加一条 `false-positive` 语料 |
| `test/*.mjs` | 隔离进程测试套件（`run-all.mjs` 自动发现，`demo.mjs` 为例外） | 固定 seed `1683702560` 下可复现；不要依赖上一条测试的进程状态 |

### 新增一个工具（`polish_xxx`）

1. `lib/xxx.js` 写分析函数并只导出外部要用的 API。
2. `index.js` 的 `xxxTool(cfg, ctx)`：`output.schema` 一律 `additionalProperties: false` 并**把每个分支实际返回的字段都声明进去**（成功分支、空输入分支、错误分支都要覆盖；`null` 要么归一成 `''`/省略，要么显式声明可空）；`output.render(args, value)` 不能抛错且对坏输入有兜底。
3. 在 `apply()` 末尾按现有模式加一行：`ctx.effect(() => ctx.tools.register(withSanitize(xxxTool(cfg, ctx))), 'paper-polish: polish_xxx tool')`。
4. 更新 `locale/zh.json` 与 `locale/en.json`（工具名清单 + 工具数）。
5. 在 `test/schema-contract.mjs` 的 `casesFor` 里给新工具补代表性输入（它在所有工具上自动跑 `execute` → schema 校验 → `render` 非空；默认只有 4 条通用文本，分支多的工具应把 action 都列上）。
6. 加/扩 `test/<name>.mjs`；需要真实挂载工具时参考 `test/robustness.mjs` 的假 `ctx`（`effect` 直接执行、`tools.register` 收集定义、`llm` 全部 stub，不联网、不写工作区）。
7. 同步 `package.json` 的 `version`/`description`、本文件、`CHANGELOG.md`、`安装说明.md`。
8. 本机换代码代际：`plugin_manager` `remove_bundle` → `install_bundle`（link 安装 `set_bundle false→true` 不一定重新 import 模块）。

### 新增一个检测器（接进现有闭环）

- 接入点：库函数 → `lib/report.js` 的探针表（`PROBES`/`checks` 列表与 `runReport`）→ `lib/preflight.js` 的 `PREFLIGHT_CHECKS` 与阻断策略（新检测器默认只警告，不随意加入阻断门）→ `lib/audit.js` 的汇总与看板 → `index.js` 对应工具的 `schema`、`render` 与 `report`/`preflight` 的 `output.schema`。
- 阈值/开关从 `.polishrc` 读：`lib/rc.js` 的 schema、`rcDetectorOptions`、`templateOptionsFrom` 等归并函数；库层单一数据源，`report`/`preflight`/`audit`/单工具必须同源同值（`test/rc-tools.mjs`、`test/rc-vocab-detect.mjs` 有同源断言）。
- 配置项同理：`resolveConfig` → `cordis.patch.yml` 示例 → `rcDetectorOptions`；别在 `index.js` 里另存一份常量。

### 硬约定（旧坑汇总）

- **字典查表**：外部字符串做白名单/键查表时不要写 `obj[key] !== undefined`（`constructor`、`toString`、`__proto__` 会命中原型链）；用 `Object.hasOwn(obj, key)` 或 `Map`。可变字典表需要接受任意键时用 `Object.create(null)`。
- **正则**：模块级带 `g` 的正则不能直接 `.test()`（`lastIndex` 状态会跨调用污染）——要么每次新建、要么先重置 `lastIndex = 0`、要么用非 `g` 正则。
- **状态**：`lib/state.js`（活动日志）与 `lib/cache.js`（结果缓存，key 为 provider/model/参数/system/user 的哈希）是进程内模块级单例；`index.js` 的 `reportCache` 按 `cwd` 键控、45s TTL。新增缓存必须有界、按调用/键隔离，不要把工作区内容写进全局状态。
- **写盘**：一律 `lib/store.js` 的 `writeText`（`.tmp-<pid>-<rand>` + rename，同路径进程内 FIFO 串行，失败清理临时文件）；路径先用 `insideWorkspace(cwd, target)` 限制在工作区内；不要写 `.docx`/`.docm` 纯文本。
- **测试**：全量 `npm test`（受限环境逐套件 `node test/<x>.mjs`）；至少保证 `schema-contract`、`robustness`、`perf-parity`、`corpus`、`property` 全绿；新增测试文件会被自动发现计入套件总数，记得同步文档中的数字。
- **语言/编码**：仓库 Markdown、注释、提交信息用简体中文；代码标识符与日志原样；Windows PowerShell 写文件用 `-Encoding utf8NoBOM`。

## 开发验证

一条命令跑全套：`npm test` → **41/41 套件、2014 条断言全绿**（自动发现 `test/*.mjs`，逐个隔离进程运行、汇总断言；任一失败则退出码非零并定位到具体套件）。属性测试默认固定种子 `1683702560`，同一提交两次运行结果逐字一致；`npm run test:random` 用时钟种子做探索性 fuzz。CI（`.github/workflows/test.yml`）在 push/PR 上以固定种子跑 Node 22/24，每天凌晨用随机种子 + 四个 pinned 种子矩阵加跑属性测试。

- `node test/selftest.mjs` → 17 passed（分句/屏蔽/扫描/守卫/词库/preset/fact sheet/并发工具；缩写词边界与小数安全切分；英文改写提示词注入段落/章节契约与时态/衔接规则，中文不注入，章节 move 按标题或 `section` 参数解析）
- `node test/smoke.mjs` → 28 passed（挂载 **35 工具**、schema 落在 DSH 强制 JSON Schema 子集、**每个工具的返回值都按 output schema 逐字段校验类型**（数组字段给成数字、未声明字段、`undefined`/`NaN` 一律判失败——真机 `returned invalid output` 的坑不再靠运气）、每工具 execute+render 实跑、术语表持久化与分支作用域读写、LaTeX 段改写拒绝命令丢失、strict 守卫五道判定、快照与逐段看板回退往返、规则文件与审计看板两个 REST 写入（含坏体 400）、dashboard 的 report/rules/queue 字段与缓存清理端点（测量含 preflight 字段且复用 ≥5 项已测扫描）、**空闲轮询必须回放同一次测量**（`fromCache` + 相同 `generatedAt` + 数值 `nextRefreshMs`）；`polish_humanize` 四动作真实执行：残留套话时禁止判 human、deai 后数字与引文逐字保留、句首框架被剥、**词典批注绝不粘进正文**、无 llm 时 rewrite 回落本地、返回体 JSON 无损；`polish_gpt` 三动作真实执行：detect 命中 em-dash 与句式分、repair 拆结构后数字/引文逐字保留且 JSON 无损）
- `node test/gpt.mjs` → 110 passed（GPT 句式层验收：构造分对典型 GPT 段判 high、对朴素人文段判 low 且分离 ≥25；em-dash/neg-contrast/not-only/tricolon/participle-tail/testament/realm/plays-role/abstract-subject/rhetorical-selfanswer/adjective-pile 逐条命中；人文段不误报；`repair` 只做安全结构修复（破折号→逗号、`each and every`→`each`、句首引子到不动点）、数字/引文/公式/命令集合守恒、`to` 为函数替换也正确、空输入与中英混合容错、GPT_TELL_SUMMARY 与表逐条对齐）
- `node test/cloud.mjs` → 23 passed（脚本化假 `llm`：并行择优、fail 触发 refine、分块守卫、预算拒绝、无路由降级、单路由异常隔离、纯文本容错、评审 consensus/dissent、花费统计；另含纯公式段不发模型、原样回填的候选必须输给真正改写的候选、全员回声时按未改写上报、彻底失败必须逐路由报因；英文改写带章节 move 提示词与段落级 `english` 评估）
- `node test/files.mjs` → 14 passed（glossary 读写与审计、apply 分段与守恒、pipeline 端到端产物、panel HTML 结构；`writeText()` 拒绝任何 `.docx` / `.docm` 文本写入且不落文件；apply 空编辑在 tex/md/typ/txt 下逐字节还原，含 `txt` 空行、连续多空行与尾随换行）
- `node test/p0.mjs` → 59 passed（P0+P1 验收：公式块隔离（含整文档环境不得吞掉内部公式）、段落守卫阈值/重试/假设锁定/套话豁免、数学静态检查只告警、差异化路由分类与预设表、diff 的公式隔离与三种渲染）
- `node test/p2.mjs` → 57 passed（P2 验收：评分点缺项待办、交叉引用断链与虚引、编号引用的行号定位、AI 痕迹分与高亮位置、缓存命中率与预算逐出、审计报告五大维度齐备且无损；LaTeX 邮箱不被当 Typst 引用、Typst 格式下真断引仍报 high）
- `node test/p3.mjs` → 70 passed（P3 验收：规则合并语义与禁用词判定、模板缺章/乱序/编号跳号/空节、分支继承-覆写-剔除-同步-回推全链路、后台队列入队/完成/取消/中断修复/清理，**同一工作区两次背靠背 `enqueue` 保持串行（同时在途云端请求峰值 = 1、两个任务都完成、结束后无残留活动任务）**，以及每篇任务都必须落盘逐段进度且末段计数等于总段数；预算耗尽的任务在 `result` 里带 `skipped`/`overBudget` 计数，不再与普通未改段混为一谈）
- `node test/p4.mjs` → 53 passed（审计看板契约：空输入全组归零且 cache 率为 null、未扫描时显式告警而非静默空条、派生算术（合计/单次均值/每段均值）正确、规则短语与阻断原因进入报告文本、**改一处测量必然改变渲染**、落盘重载后渲染一致；人味组同属单一数据源——未测量时写「未检查」而不是假装干净，残留套话必须进告警与举例；preflight 的 verdict/score/阻断/待修与复用计数进入看板并与报告同源；路由预设表两种生产者形状（裸路由串 / `{route,count}`）都必须归一化为可读文本，**渲染结果永不允许出现 `[object Object`**）
- `node test/lint.mjs` → 99 passed（交付门契约：9 类机械硬伤逐条命中且公式内不误报、中文全角标点不误伤、verdict 只在硬伤或 ≥2 软信号叠加时升级、todos 与 stats 自洽、lint→pipeline 与 lint→audit 六条集成断言、返回体 JSON 无损；新增 27 条结构与风格断言：标题大小写/句末标点、题注句点、`\cite` 前后间距、硬编码图表号（中英聚合）、绝对路径、硬分页、堆叠标题与层级跳级、单子节、短章节、被动占比与阈值可调、不可比形容词、冗余缩写，且规范英文稿结构/风格项必须为 0、md 格式不触发 tex 结构检查；preflight 汇总进入 audit 段/stats/todos，且不重复报同一次 lint FAIL；preflight WARN 仍提醒、lint 待办不重复、合并待办唯一）
- `node test/caption.mjs` → 77 passed（题注契约：prompt 八条规则齐备（`\textbf` 短标题 / present tense / 图 80·表 60 词上限 / 禁 Markdown 加粗 / 子图走查 / JSON-only），lint 只凭确定性证据判 fail > warn > pass、未定义缩写与表列单位、全文 `\caption{}` 扫描、JSON 无损；echo 标签只认同一 float 内、不抢下一张图的 label、支持 `\label` 在 `\caption` 前）
- `node test/bib.mjs` → 50 passed（文献库契约：重复键/未闭合判 fail 且带行号，缺必填字段按条目类型报（book 允许 editor），字段重复、年份、页码单连字符与倒置、author 里的 et al、`$` 奇偶、`@string` 重名、标题重复逐条命中；`tex` 交叉检查缺条目与未引用、`\nocite{*}` 不误报；中文标题不触发非 ASCII 噪声；解析覆盖嵌套花括号/引号值/括号分隔条目；2000 条目与 limit 截断、JSON 无损）
- `node test/grammar.mjs` → 71 passed（语法层契约：a/an 按发音判（an MRI / an 8-core / a university / an hour），句首 A/An 同样检查、/juː/ 与 /w/ 音词与连字符复合词（a ubiquitous、a European、a hour-long）判对、变量 a and b 不误报、重复词与 had had 放行、17 类易混词逐条命中、although…but 与 because…so 同句才报、标点空格跳过 e.g./Fig./数字/LaTeX 键名、小写 i 与专名大小写、英式美式混用、冗词与单位；数学/代码/`\cite{a,b}` 不误报、空输入与 limit 截断、行号与 JSON 无损）
- `node test/english.mjs` → 62 passed（英文写作教练：干净稿放行、同词开头/句长均匀/名词化/缩写/段落漂移逐条命中、IMRaD 章节识别与 move 缺失、plan/sections、limit 截断与 JSON 无损；Methods 时态混用与 Results 无动机摆动命中，一致过去时与 Table/Figure 现在时不误报；相邻段落无承接命中、已有过渡词放行；小数不再拆句（6 句仍是 6 句、无幽灵 opening_repeat、摘要 move 不错位）；全部 advisory）
- `node test/math.mjs` → 23 passed（数学/行索引回归：断链与未定义符号的行号准确、无显式行索引时 `collectDefinitions` 仍可用、JSON 无损、20 万字符稿 2 秒预算内完成且 findings 有上限；公式分段与 refs 的时间预算和精确行号——钉住 81 秒→46ms、refs 848ms→4ms 的共享行索引修复）
- `node test/preflight.mjs` → 40 passed（归约契约：干净稿 100 分 pass；lint FAIL / refs 高危 / bib FAIL 三类阻断分别生效并进入 todo；grammar 只 warn；template 风险默认不阻断、strict 升级为阻断；非阻断 FAIL 与阻断 FAIL 在 Markdown 中分别标注；checks 子集与未知 id；无 bib 时跳过；空稿不抛错；Markdown 含结论/表格/待修；复用已测结果时以传入结果为准、未覆盖项仍实跑、复用数可计；JSON 无损）
- `node test/report.mjs` → 36 passed（总体检归约：脏稿被多个探针同时命中且严格按 severity 排序、修复批次条数之和等于 findings 总数、批次必须给出可执行工具与排序理由、机械修排在判断修之前而补事实永远最后、探针抛错降级为一条 low 说明而其余探针照常出结果、`precomputed` 复用计数、`checks` 子集与未知 id、`extras` 可注入新探针、仅启发式问题永不阻断（与 preflight 同一政策）、Markdown 分四档且无 `[object Object]`、值级无 `undefined`/非有限数）
- `node test/groups.mjs` → 51 passed（批量采纳：按 kind/risk/size/section/tell 分组计数守恒、交叉维度分组、未知维度退化、`include/exclude/maxChangeChars/minChangeChars/includeRisk/ids/prefer` 每条规则各断一次、含数字或引文键的行判 `blocked` 且保守模式连 `needs-eye` 一起拒、值不变的数字改动只算 needs-eye、dry-run 不改原文、两条抢同一区间只落一条且落败方被报告、偏移漂移经重定位仍能命中、专有名词被小写化列为 needs-eye、JSON 往返无损）
- `node test/discourse.mjs` → 29 passed（跨段落：8 段同收尾 + 全段 `However` 起头必须命中 closer/transition/tail-hedge 且非 clean、真人手写的 8 段长短错落文本必须零命中（防误报主证据）、2 段输入不得产出 high 且必须声明样本不足、公式密集段不被骨架污染、相邻近义段命中 loop 而普通相邻段不误报、阈值可被 `.polishrc` 收紧、JSON 无损）
- `node test/figmatch.mjs` → 57 passed（图表数字：91.4% 与 0.914 视为一致、40% vs 35% 判 drift 且 risk、0.4 倍 vs 40% 判 ambiguity 而不算冲突、单位不同族判 unit、正文称降而表内升判 direction、正文有数而图表无数判 absent、引用不存在的表判 dangling、多对多只报 unmatched 且不计冲突、**量纲分桶后可在多个数中间各自配对**（40% 配 35%、0.4 倍 配 0.6 倍，绝不拿 40% 去配 120 epochs）、**同一句里两对同量纲配对都报 drift 且 `compared=2`（旧实现只核第一对）**、1 对 1 但量纲不同时 unmatched 的消息如实说「量纲不同」而不是谎称「各有多个数字」、`\cite{smith2020}` 与 2020 不被当成被引数值、`$x^2+5x=10$` 内数字不参与配对、91.4 与 91.40 不算冲突、`\%` 转义百分号正确识别、60 行大表每图表截断 3 条、Markdown 表可采集、空输入与无图表稿不炸；`Fig. 2`/`Tab. 2` 缩写可识别并按文档顺序解析到第 N 张图/表、`Table 2` 配非数字标签不再误报 dangling、定位数字不被当测量值、超范围的编号仍报 dangling）
- `node test/voice-store.mjs` → 37 passed（画像持久化：首次运行报「无文件但结构可用」、多份样本按句数加权合并且二次采样是增量加权、`replace` 才丢弃历史、短文被跳过、`recordDecision` 对同一 `patchId` 幂等且丢弃零改动、缺 id 报错、反复否决的类别生成「不要再做这类改动」、反复采纳的类别生成「可批量处理」、样本不足时置信必须为 low 且不得硬编偏好、损坏 JSON 先备份 `.corrupt-*` 再重建且不静默覆盖、reset 后可继续写、数值叶全为有限数）
- `node test/rc-wiring.mjs` → 23 passed（项目配置贯通：真实工作区 `.polishrc.json` 驱动 polish_scan 的中英文句长阈值、polish_trace / polish_humanize 的 threshold、polish_lint 的 hedgingLimit；显式调用参数与 preset 覆盖 rc；receipt 回执含 configPath / configWarnings / ignoredKeys；polish_report 的 lint / trace 探针发现数与单工具一致，scan 探针不再因 note 字段被丢弃）
- `node test/rc-vocab-detect.mjs` → 57 passed（v1.45 词表槽位与开关：buzzwords 的 extend/replace 与词边界、cliches 的 extend/replace 及 deai 是否停用内置词典改写、hedges 让强断词在限定词窗口内免报、acronyms.allow/deny 的白名单与强制展开、gptMarketing/gptAcademic/gptChat 关闭后族分与 cluster/smoking 归零、texTidote 与 absPaths/hardPaging/shortSections/loneSubsection 的选择性开关、fullwidth/uncomparables/redundantAcronyms/passiveDensity、english 的 sentenceRhythm/nominalisation；polish_gpt/polish_english/polish_report/polish_preflight 均回执 configPath，且 report/preflight 的 lint/trace/gpt/english 结果与单工具一致）
- `node test/rc-tools.mjs` → 69 passed（v1.46 阈值与词表收口：库层覆盖 lint 的 shortSectionWords、captionPrompt 的 maxWords 覆盖、template 的 minSectionWords 与 `empty_section` 真正触发、rubric 的 minWordsAbstract、scan 的 extend/replace/字面匹配/ASCII 词边界/CJK 分流/双 replace 优先级/JSON 无损；真实挂载层用 `.polishrc.json` 驱动 polish_lint / polish_template / polish_rubric / polish_caption（lint + draft prompt + echo）/ polish_bib（context / density / claims）/ polish_scan，逐项验证 rc 生效、单次参数覆盖、回执字段；核对 polish_report 的 lint/template/rubric/caption/scan 探针、polish_preflight 的 lint/template/rubric 门、polish_audit 的 rubric 分数与 lint verdict 与单工具一致；`minOverlap > 1` clamp + warning）
- `node test/perf-parity.mjs` → 41 passed（v1.48–v1.51 性能重构的行为等价守卫：`assess` 带/不带 precomputed trace/gpt 输出逐字段一致、只给一项时一致、空对象与 null 回落；report 的 humanize 探针与独立 assess 同分同判；trace/humanize 阈值不一致时不复用；只跑 `checks:['humanize']` 时不会拿别处的 trace 抄近路；lineIndex 缓存重复调用一致、不同字符串不串、空输入安全；counts 的拉丁词/CJK 计数与 splitSentences 的文本、偏移、tiny-fragment 折叠不变；lint/trace/gpt 重复运行逐字节一致、中英混排语言判定仍为 mixed、trace 风险跨次稳定；splitProseSentences 的小数/缩写/软换行/空行分节/CJK 终止符/连续标点串与偏移回切、syllables 启发式计数冻结；inspectMath/assessEnglish/auditRubric 重复运行逐字节一致、inspectMath 重复符号保留首次出现行号与完整计数、assessEnglish 句段计数、auditRubric 评分块非空且 JSON 无损）
- `node test/schema-contract.mjs` → 40 passed（v1.51.1/v1.52.0 工具输出契约守卫：全部 35 工具均声明 `output.schema` 与 `output.render`；对 35 个工具跑 145 次真实 `execute` + `render`（TeX 正文 / 无标题英文段落 / 中文 Markdown / 空输入 / 各 action 分支，云端模型与文件写入全部隔离 stub），逐份用内置 JSON Schema 子集校验器比对 `output.schema`（含 `additionalProperties: false`、`required`、`enum`、`oneOf`、嵌套 items）且 `render` 输出非空；显式钉住 `polish_english` 未识别章节返回 `''` 且渲染显示「未识别章节」、`polish_caption` echo 结果带字符串 `note`）
- `node test/robustness.mjs` → 33 passed（v1.51.2 健壮性与卫生守卫：preset/rubric/template/vocab 对 `constructor`/`toString`/`__proto__` 等继承键回退默认且正常值不变；glossary 的 `__proto__`/`constructor` 分支全链路（创建/重复/覆盖/删除/materialise/branchRows/sync/write/push）不污染 `Object.prototype` 且 `branches` 为 null 原型；state 忽略未知 verdict/kind；8 路并发 `writeText` 同路径全部成功、最终内容为最后一个写入者且无 `.tmp-*` 残留、拒绝把纯文本写入 `.docx`；两份 locale JSON 都声明当前工具数（三十四个/thirty-four）并点名全部已挂载工具——新增工具若忘更新 locale 这里会直接红）
- `node test/verify.mjs` → 85 passed（v1.52.0 二次验证 + 可视化报告：normaliseChecks 子集与未知 id；良性去套话判 PASS（length_shrank 仅作 informational 参考不改判定）；数值增删 / 公式漂移 / 锁定短语 / 禁用词必 FAIL 且 blocker code 去重；仅质量倒退（GPT 腔灌水）默认 WARN、strict=true 升 FAIL；preexisting vs introduced 溯源、maxScoreDrop、limit/omitted、非枚举 allIssues；单稿模式与空输入安全；确定性；HTML 自包含无外链、含 SVG 雷达图与内联 diff、恶意 `</script>` 与 `<img onerror>` 被转义、内嵌 Markdown JSON 可解析；Markdown 表格管道转义；挂载工具：modules 动作、写盘幂等（同内容同文件不堆积）、markdown 伴生文件、includeHtml 不写盘、*.polished.* 自动匹配原稿、autoOriginal=false、缺失 beforeFile / 润色稿报错、outDir 越界拒绝、.polishrc words.forbidden 与 guard-rules.json forbiddenKeywords 同源贯通、mergeRc 字段名契约；每个分支过 output.schema 与 render）
- `node test/verify2.mjs` → 36 passed（v1.53.0 九模块 + 项目策略 + 流水线自动验收：新 `english`/`discourse` 模块命中、分值与指标归一、acronyms 白名单、introduced/preexisting 与 regressedModules；`.polishrc` verify 的 checks 大小写去重、strict/maxScoreDrop 合法/非法值逐键告警、mergeRc 来源与 call 覆盖；挂载工具检查输出 schema、rc 默认生效、显式参数覆盖、configPath 回执、modules 动作列出 9 个；流水线写稿后 verify 摘要、`.polishrc verify.checks` 生效、HTML 报告产物落盘并进入 artifacts、render 显示验证行）
- `node test/rc-sections-glossary.mjs` → 53 passed（v1.47 结构与术语：库层覆盖 `sections.require` 的 promote / demote / 未知名称追加 / 字面转义与共享模板不变、`tolerateEmpty` 对象与数组形式、`withProjectEntries` 的追加/去重/不变性/冲突/auditText；真实挂载层用 `.polishrc.json` 驱动 `polish_template`（rc 生效 + `requireSections` 覆盖）、`polish_glossary`（show / audit / conflicts / add / remove / rc 条目永不落盘）、`polish_rewrite`（rc 术语注入计数 + `target` 默认与显式 `auto`）、`polish_pipeline`（项目术语冲突直接 blocked-conflict）、`polish_report` / `polish_preflight` / `polish_audit` 同源、`polish_caption` 默认语言与显式覆盖、非法 section 开关 warning）
- `node test/rc.mjs` → 44 passed（`.polishrc`：行/块注释与尾逗号可解析、字符串里的 `//`（URL）不被误删、未知键进 ignoredKeys 且不致命、非法阈值只忽略该键并 warning、`passiveLimit>1` 视为占比并 clamp、extend 与 replace 同时给出时 replace 优先并报冲突、四层优先级各覆盖一次且 `sources`/`overridden` 可回答「谁定的」、guard-rules 的 forbidden 与 rc 的 forbidden 合并去重并声明、acronyms.allow/deny 分列、detect 只接受已知白名单布尔、vocabulary 三态 builtin/extended/replaced、向上发现与显式路径越界拒绝、空配置也产出完整形状）
- `node test/panel2.mjs` → 27 passed（面板增强：引用支撑矩阵渲染带 a11y 标签与键盘可达、缺口行高亮、无数据时给引导而非空白、主张文本被 HTML 转义、按 kind 分组并给出整组否决/保留、数值变化被 `factwarn` 标记且 diff 里数字加底纹、跳过的行自成一组、dry-run 条显示采纳/跳过计数、画像卡显示样本数与置信、90 行分组窗口放宽到 80 而扁平变更仍限 12、`<details>` 标签闭合平衡）
- `node test/stats.mjs` → 73 passed（统计报告体检：p 值前导零/APA 体例、`p = 0` 硬伤、P/p 混用、`p` 词边界（`subgroup = .05`、`group=2` 不误读）、LaTeX `\textit{p}` 照常检查、置信区间空格/方括号/连字符与 `95\% CI` 识别、`ciCount` 与 `ciTight`/`ciLoose` 计数、效应量 d/r 标签数值矛盾（中英文）、η² 记法混用、n/N 与 mean ± SD、检验统计量 `t(28) = 2.31`/`F(2, 45)`/`r(48)`/`χ²(1)` 自由度与等号空格、`χ2` 记法、多重比较校正；公式/代码/URL 屏蔽、`limit` 截断、JSON 无损）
- `node test/bibcontext.mjs` → 48 passed（引用生态：cite 句主题词与文献标题匹配、引用密度与堆叠、文献新鲜度、强断词覆盖率矩阵、DOI/arXiv/卷期页交叉检查、在线元数据核验与缓存命中/强制刷新/降级、注入 fetch 不触网）
- `node test/abbrev.mjs` → 18 passed（缩写跨章一致性：多种写法、大小写漂移、首次使用顺序、缺全称；正当 `Full Name (ACRO)` 放行；`SVM (see Table 1)` 这类无关括号不再被当成展开，`SVM (Support Vector Machine)` 仍放行）
- `node test/citation.mjs` → 23 passed（引用句措辞：综述被写成实证证据判 high、强断言、According to 时态、综述带数值；未知类型不臆断；年份与 `Table 2`/`Section 4.1` 定位符不算测量值；`[3]` 键号不算数值；bib 类型推断；limit 与 JSON 无损）
- `node test/voice.mjs` → 8 passed（作者声音画像：句长直方图、连接词语义类别、同作者两稿距离小于不同作者）
- `node test/corpus.mjs` → 215 passed（误报回归防线：90 条样本逐条 schema 校验与 id 唯一、按 probe 真回放、KNOWN_ISSUES 已清零（v1.31 转正最后一条 state-of-the-art 误报）、家族分布与双向覆盖下限、反向夹具证明防线真能拦下未来误报、uncovered 不算通过、整批 JSON 无损）
- `node test/property.mjs` → 10 条性质全成立（随机 + 缩小，可用 `PPROP_SEED` 复现：`diff→apply` 逐字重建目标、`invert→apply` 逐字还原原文、任意 offset 不越界且不匹配即不动、掩码-还原恒等、行索引与朴素 split 一致、lint/grammar 返回体类型与无损稳定、`compareSpans` 对恒等文本必判 ok、`splitUnits` 不丢不造文本且 blank 单元不携带内容、空编辑的 `applyUnits` 逐字节还原原文件、提取出的数字与引文键都能回溯到原文、派生文件名不新增目录层级）
- `node test/demo.mjs` 打印本地与云端真实渲染样例

## v1.28 收尾时修掉的四个真机缺陷

这四个都是「测试全绿、真机报错」，根因是返回值与 `output schema` 不一致，DSH 侧直接拒绝整次工具调用：

1. `polish_apply action=patch` 必然失败——patch 通道把 `rejected` 返回成计数（数字），而 schema 声明为数组（edit 通道确实是数组）。现在 patch 通道省略该字段，计数走 `patchSkipped`。
2. `polish_versions` 的 `restore` / `set` / `states` 三个 action 必然失败——返回体带 `file`、`snapshotId`，schema 未声明且 `additionalProperties:false`。已补声明。
3. 15:05 那轮 `polish_bib` 的 7 个 action 从未加载进运行实例（link 安装的插件改源码后必须 remove+install 换模块代际，关开不换代际），真机仍走旧的单 action 分支。
4. `polish_bib action=context`、`polish_lint` 的强断词表等能力在文档里缺席，README 的验收记录还停在 v1.7.1。

防线：`test/smoke.mjs` 现在在注册处包了一层**返回值 vs output schema** 校验器，任何工具返回不符合声明类型都会让测试直接失败，而不是等真机暴露。

- 真实环境实测（desktop profile，v1.2.9）：`polish_models` 列出 15 个 provider / 51 个模型（50 可用），fan-out 自动选中 `deepseek-official/deepseek-v4-pro` + `sdhj/glm-5.4`（两个不同强模型）；`polish_glossary` 落盘 `<workspace>/.dsh-paper-polish/glossary.json`；`polish_rewrite(panel=true)` 真实调用 2 次（566 in / 1833 out tokens），守卫 pass、51→69 分，并写出 `panel.html` 决策页；其中一路由返回空补全被单独隔离，未影响整批
- 落盘通道：插件用 Node `fs`（原子 tmp+rename）写自己的工作区子目录 `.dsh-paper-polish/`，不覆盖任何既有文件。Host 的 `ctx.fs` 是带审批的工具通道，插件直接用它写盘会被沙箱按 `workspace-write` 拒绝，因此不采用
- 真实云端调用需在有凭据的实例里由会话触发 `polish_models` 确认；逻辑由假 `llm` 服务测试覆盖，路由连通性以 `polish_models` / 面板为准

MIT
