/**
 * Model-facing guidance: a short always-on loop contract plus an on-demand
 * method document registered as a skill.
 * @module
 */

/**
 * The always-on section. Keep it small: it is paid for by every turn of every
 * session, so only the loop and the hard thresholds belong here.
 * @param {{ maxChangeRatio?: number, maxSentenceWords?: number }} options - thresholds mirrored from configuration.
 * @returns {{ name: string, order: number, interpolate: boolean, text: string }} the prompt section.
 */
export function guidanceSection(options = {}) {
  const ratio = Math.round((Number(options.maxChangeRatio) || 0.65) * 100)
  const words = Number(options.maxSentenceWords) || 35
  const keep = Math.round((Number(options.guard?.minRetention) || 0.55) * 100)
  const text = [
    '## Paper polishing loop',
    'When the task is polishing, revising, or language-editing a research manuscript (润色论文 / 改稿 / 降低 AI 味 / 中译英投稿), work in a verified loop instead of rewriting freely:',
    `1. \`polish_scan\` the original to get a baseline score and issue list.`,
    `2. Rewrite in batches of at most 3 sentences (or ~600 characters); preserve every number, citation marker, named entity, term, and claim strength exactly. Never invent data, references, or results.`,
    `3. \`polish_check\` each batch with before/after. A \`fail\` verdict means the batch is wrong: restore the lost facts and retry before continuing. Never claim the polish is done without a passing check.`,
    `4. Use \`polish_vocab\` for substitutions instead of guessing; load the \`paper-polish\` skill for section-specific guidance and the full method.`,
    `5. For a stronger draft or several alternatives, call \`polish_rewrite\` (cloud fan-out, guard-gated, best candidate chosen by measurement; paragraph class decides the route); call \`polish_review\` for an independent reviewer panel, and \`polish_models\` first when the job is large. Cloud calls cost tokens — state the route and spend when you use them.`,
    `6. Formulas, model-assumption sentences, and locked phrases are never edited: the guard compares them byte-for-byte (\`formula_drift\` / \`assumption_touched\`), and maths is not sent to a model. Run \`polish_math\` for symbol/unit/subscript/reference warnings, and \`polish_diff\` to show what a pass actually changed.`,
    `7. Before submitting, run the scanners: \`polish_lint\` (the deterministic pre-delivery gate — LaTeX escaping, full-width punctuation leaked into Latin text, spacing, citation-marker form, section-title/caption/\`\\cite\` spacing, hard-coded Figure/Table numbers instead of \\ref, un-backed strong claims, GPT structure; clear every FAIL todo), \`polish_caption\` (action=lint to check figure/table captions: bold \\textbf title, present tense, <80/<60 words, no Markdown bold, (a)(b) subfigures, undefined acronyms), \`polish_bib\` (the .bib database: duplicate keys, missing required fields, page/DOI/arXiv form), \`polish_grammar\` (rule-based English usage: a/an, doubled words, its/it's, then/than, Chinglish collocations, punctuation spacing, proper-noun casing), \`polish_rubric\` (missing scoring points), \`polish_refs\` (dangling figure/table/citation references), \`polish_trace\` (AI-flavour hotspots), \`polish_gpt\` (GPT sentence-construction tells — em-dash parentheticals, tricolons, "…, thereby underscoring", "not just X but Y"; run action=repair for the free structural wins, then action=prescribe or polish_rewrite mode=degpt for the rest), \`polish_english\` (paragraph/section-level coach: topic unity, sentence rhythm, nominalisation, acronym expansion, Methods/Results tense consistency, paragraph-to-paragraph cohesion, IMRaD moves; action=plan returns English starter stems), \`polish_stats\` (statistical reporting: p-value notation, 95% CI, effect-size labels, n/N, mean ± SD, test statistics t/F/r/χ², multiple-comparison disclosure), then \`polish_preflight\` for ONE verdict across every deterministic gate (lint / refs / math / template / rubric / trace / grammar / stats / bib; blockers are lint FAIL, refs high, bib FAIL); \`polish_pipeline(write=true)\` and \`polish_audit\` carry that same preflight summary automatically — do not recompute it by hand. \`polish_audit\` also reports token spend, cache hit rate, terminology changes, routing decisions, and the outstanding to-do list.`,
    `Defaults: sentence length ≤ ${words} units, per-batch change ratio ≤ ${ratio}%, source content kept ≥ ${keep}% (below that a paragraph is flagged for retry instead of adopted), prefer light edits over rewrites, keep the author's voice and hedge level.`,
  ].join('\n')
  return { name: 'paper-polish:loop', order: 3200, interpolate: false, text }
}

/**
 * The on-demand skill body.
 * @returns {{ name: string, description: string, whenToUse: string, source: string, content: string }} the skill registration.
 */
export function polishSkill() {
  const content = `# 论文润色方法（学术语言改写）

目标：在不改变任何事实、数据、引用与主张强度的前提下，让文字更准确、更简洁、更像人写的学术论文。

## 0. 三条铁律

1. **事实不动**：数值、单位、小数位、百分比、样本量、模型名、数据集名、公式、表格内容、图表编号、引用标记 [12] / (Author, 2020) 一律原样保留。
2. **主张不动**：原文说 suggest 不得改成 prove；原文说“在一定程度上”不得改成“完全”；不得新增“首次/国际领先/显著”等未被数据支撑的强度词。
3. **不造内容**：不新增实验、不新增参考文献、不新增作者没有表达的结论。若原文逻辑有缺口，指出缺口并请作者补，不要自己填。

## 1. 六步闭环（必须按顺序，配工具执行）

| 步 | 动作 | 工具 |
|---|---|---|
| 1 | 取基线：结构、句长、套话密度、评分 | \`polish_scan(text)\` |
| 2 | 分批：一次 ≤ 3 句或 ≤ 600 字（长文按小节切） | — |
| 3 | 改写：先删空转词，再拆长句，再调衔接，最后统一术语 | \`polish_vocab(text/domain)\` |
| 4 | 校验事实守恒与改动幅度 | \`polish_check(before, after)\` |
| 5 | \`fail\` 就回滚重做该批；\`warn\` 逐条判断是否需要修 | — |
| 6 | 全文完成后对整节再跑一次 scan，确认评分上升且无新增 high 项 | \`polish_scan\` |

**没有 \`polish_check\` 通过，禁止对用户说“已润色完成”。**

## 2. 改动优先级（收益从高到低）

1. 删无信息词：` + '`它值得注意的是 / 随着…的不断发展 / It is important to note that / in order to`' + `。
2. 补量化或删除强度词：显著/大幅/明显改善 → 给出「+3.2 pp（p=0.01）」或退回“提高”。
3. 拆长句：英文一句 > ${'35'} 词、中文一句 > ${'62'} 字必拆；一句只承担一个主张。
4. 名词化还原：对 X 进行了分析 → 分析 X；make an improvement → improve。
5. 修病句：` + '“通过…使…”缺主语' + '、“的的”叠用、中英标点混排、千分位与小数位不统一。' + `
6. 换动词：perform an analysis of → analyse；utilize → use；leverage → use。
7. 调整句首：连续 3 句以上同词开头（This/我们/The）时变换信息起点。
8. 统一术语：同一概念只留一种写法（dataset，不用 data set；阈值，不用门限）。

## 3. 分章节要点

- **摘要**：≤ 期刊字数上限；四句骨架（问题—方法—机制—结果数值）；不引用文献；必须出现关键指标数值。
- **引言**：领域需求 → 现有方法不足（带引用）→ 本文做法 → 贡献列表（3 条，可核验）。避免“近年来广泛研究”。
- **方法**：可复现为唯一标准。记号首次出现给定义；时态与原文一致（多数期刊用现在时描述方法、过去时描述你所做的事）。不写“易得”“显然”，给出推导或引用。
- **结果**：每张表/图在正文被明确引用并说明“看什么”。比较必带基线与幅度。禁止只用“更好/更快”。
- **讨论**：解释机制 → 与已有工作对照 → 局限（范围、数据、假设）。避免把相关说成因果。
- **结论**：不引入新数据；不复述摘要原句；给可检验的后续方向。
- **审稿回复（rebuttal）**：逐条致谢 + 说明改动位置（§、行号）+ 补证据；不同意时给理由与文献，不做情绪化辩护；承诺的改动必须真的出现在修改稿里。

## 4. 英文润色细则

- 时态：描述本文动作过去时（we measured），既成事实现在时（water boils），图表呈现现在时（Fig. 3 shows）。
- 语态：方法与结果可被动；讨论与主张用主动（we attribute … to …）。
- 冠词与单复数：可数名词不得裸奔（a model / the model / models）。
- 连词不得叠用（because … so …；although … but …）。
- 数字：句首不写阿拉伯数字，改写成词或重组句子；≥10 用数字（期刊另有规定从其规定）。
- 单位与数字间留空格，% 除外；范围用 en dash（12–18 nm）。
- 缩写首次出现给全称，此后统一；标题与摘要通常不用未定义缩写。
- 避免名词堆叠超过三个（prediction result analysis pipeline → pipeline for analysing prediction results）。

社区实战 prompt 提炼（awesome-ai-research-writing：MSRA/字节Seed/上海AILab/北大/中科大/上交；scipilot-writing-skill 的 IRON RULES），\`polish_rewrite\` 在英文输出时已自动注入这套契约，人工照改时同样适用：

- **角色**：把自己当母语为英语、并为 NeurIPS/ICML/ICLR 审稿的领域作者，对逻辑缺口和语言瑕疵零容忍。
- **常见词优先**：use 不用 utilise，show 未被证明就不用 demonstrate，big 不用 plethora——回归到具体普通的精确词，别堆生僻大词。
- **禁用 em-dash（—）**：把旁注改成定语从句 / 同位语 / 括号 / 另起一句。
- **禁 \\item / 1. 2. 3. 堆砌**：能用连贯散文就还原成段落，除非确是并列项。
- **杀套话**：Moreover / Furthermore / Additionally / It is worth noting that / In summary / As can be observed 这类模板连接词直接删，让逻辑自己接上。
- **空心程度词要证据**：significant / crucial / novel / robust / comprehensive 后面必须跟数值或对比，否则删——这正是 hedging/boosting 要锚定证据的红线。
- **关键信息前置 + 一句一主张**：句长自然错落，最重要的结果放句首。
- **透明可追（scipilot 三段式）**：交付时给 ①改后文本 ②逐条「改了什么 / 为什么」changelog ③必要时中英回译对照验逻辑——对应本插件的 \`polish_diff\` + \`.polish-report\` + \`polish_translate\` 回译。
- **中→英投稿额外**：已完成的实验步骤与具体发现用过去时，仍然成立的模型描述和 Table/Figure 陈述用现在时，同一段不来回切换；下段首句要接住上段关键词或用 However / Thus / In contrast 点明关系；LaTeX 特殊字符 % _ & # 转义，\`\\cite/\\ref/\\label\` 键与公式一律不动；输出 LaTeX 不输出 Markdown。

## 4b. GPT 深度去味（英文论文“不像人”的正解）

GPT 论文被识破，靠的**不是单词**，而是**句子怎么搭出来的**。词表替换（delve→examine）能骗过廉价检测，却骗不过审稿人的眼睛——因为句式还是那个模板。用 \`polish_gpt\` 专治这一层：

- **detect** 打 0-100 的“GPT 句式分”，逐句标出命中：双破折号插入语、\`not just X, but Y\`、\`not only … but also\`、\`A, B, and C\` 三项排比、\`…, thereby underscoring/enabling …\` 分词拔高尾句、\`But why? The answer is …\` 自问自答、\`plays a pivotal role\`、\`a testament to\`、\`in the realm of\`、\`By leveraging X, we …\`、无灵主语 + 拔高动词（This study demonstrates）、以及**句长过于均匀**。
- **repair** 是零 token 的确定性 pass，只做**绝不会改动事实**的结构编辑：\` — \`→逗号、同义反复（\`each and every\`→\`each\`、\`past history\`→\`history\`）、整块删除句首空转引子（\`In today’s fast-paced world,\` / \`It is important to note that\`）。每处改动都重跑数字 / 公式 / 引文 / 锁定短语守恒，动到事实就回滚并列出原因。
- **prescribe** 对剩下**需要判断力**的结构（拆排比、改写否定对比、把分词尾句还原成带主语的陈述句）给出处方——这些绝不自动删，因为改错了就丢了主张。
- 需要“更好的一版”时用 \`polish_rewrite(mode=degpt)\`：它专门命令模型拆模板节奏（换标点、断长句、去自问自答、避免连续同词开头），仍受本地守卫约束。humanize 的 \`rewrite\` 在 GPT 句式分 ≥40 时会自动切到这个模式。

判断标准：一段英文只要出现 \` — \` 插入语 + \`not just … but\` + \`, thereby underscoring …\` + 三项排比 任意两样，基本可断定是生成稿。真人学术写作句子长短参差、列举常两项或四项、几乎不用双破折号做旁白、也很少每段用同一个连接词起头。**降低 GPT 句式的正确顺序**：先 \`polish_gpt(repair)\` 吃免费的结构修复 → \`polish_humanize(deai)\` 清词表 → 再对 \`polish_gpt(prescribe)\` 的剩余结构逐句人工改写或 \`polish_rewrite(mode=degpt)\`。

**别被“写得好的 GPT”骗了。** 一篇用 GPT 写的严肃论文不会说 delve/leverage/not just — 它精确、克制、句长参差，营销 tell 一个不中（\`detect\` 可能接近 0）。它的真实指纹在**学术腔构造族**，\`polish_gpt\` 单列一个 \`academic\` family 专门抓：

- 尾部对举否定 \`…, not Y\`（“individuals, not 290 events”、“prior dependent, not identified bounds”）——最高频
- \`is not X; it is Y\` 对举升华（低频但极诊断）
- \`rather than / instead of\` 对照 hedge（“estimated rather than assumed”，几乎每段一次）
- \`and never X / never present\` 对称否定原则声明
- 链式比较 \`percentage above half-power above rank\`
- 分号把两个独立子句焊成一句、First/Second/Third 清单腔、\`by construction\` 自证

判定看**密度与共现**，不看单词：单条合法，但当 \`尾部 not\` + \`rather than\` + 一条对举/and-never 在同一篇高频共现（\`families.academic.cluster=true\`）就是机器节拍。\`detect\` 会分别报 营销腔/学术腔 命中数与 \`开篇摘要分\`（GPT 语气最集中在首页，整篇平均会被稀释）。这些学术构造**一律只处方、不自动删**（删了会丢主张）——靠 \`polish_rewrite(mode=degpt)\` 或作者重写。这套阈值是用一篇真实 GPT 论文校准的：它对旧版纯营销 detector 打 0，现在整篇 35/elevated、摘要页 46/elevated，而等义的人类改写仍是 6/clean。

**第三族：聊天残留 / 元话语（chat）**。当模型忘了藏住对话，痕迹最露骨也最该先删：\`I hope this helps\` / \`Certainly!\` / \`Let's dive in\`（聊天残留）、\`as of my last training\` / \`not publicly available\` / \`it is believed that\`（知识边界免责声明）、\`the table below compares\` / \`this section presents\`（写文档本身而非主题）、\`I'm not saying… but\` / \`some might say\`（跟假想敌争辩）、\`a testament to\` / \`at its core\` / \`when it comes to\`（装深刻套话）、\`serves as\` / \`boasts\`（回避 is/has）。命中 \`chatbot_residue\` 或 \`knowledge_disclaimer\` 直接置 \`families.chat.smoking=true\`，几乎可断定是生成稿。这套三族（marketing / academic / chat）与“看共现不看单词”的判据，移植自 Wikipedia「Signs of AI writing」(WikiProject AI Cleanup)、blader/humanizer（arXiv:2606.04177 覆盖 30 个 LLM 的语言学研究背书）。

**可读性量化**：\`polish_scan\` 现给美国年级制可读性电池（Flesch 阅读流畅度、Flesch–Kincaid 年级、Gunning Fog、SMOG、ARI），英文段 \`stats.readability.grade\` > 18 触发 medium 告警——密集长句堆三音节抽象名词是另一类可改的硬伤，与 AI 味无关也值得压。

## 5. 中文润色细则

- 删“进行/给予/作出 + 动名词”结构，直接用动词。
- 补主语：中文科技论文允许无主语句，但一段内不得超过两处；“通过实验使性能提高”必须改为“实验表明，性能提高 X%”。
- 长定语切分为短句并列：“一种基于注意力机制的多尺度特征融合的车辆检测方法”→ 拆分说明“方法包含…，用于…”。
- 术语对齐国标/领域惯用译法，中英对照首次出现给出。
- 全角标点用于中文，公式/变量用斜体并留半角括号；避免“的”字链（连续三个“的”必改）。
- 禁词（AI 味高）：赋能、抓手、闭环、深度融合、多维度、全方位、奠定坚实基础、具有重要意义、随着…不断发展、不难发现、显而易见。

## 6. 云端编排（polish_rewrite / polish_review）

本地三件套保证“改得对不对”，云端两件套提高“改得好不好”。铁原则：**云端输出必须先过本地守卫**，插件已内置，但要理解判定依据才能向用户解释。

- 何时用 \`polish_rewrite\`：用户要“更好的版本/几个备选”、当前模型改写反复 fail、整节需统一风格、或中英互投。mode：\`conservative\` 只修错 / \`academic\` 正式化（默认）/ \`concise\` 压字数 / \`native\` 母语化 / \`degpt\` 拆 GPT 句式节奏 / \`translate\` 跨语投稿 / \`rebuttal\` 回复审稿。
- 它做了什么：按段落分块 → 每块并行发给 N 个路由（不同 temperature）→ 每个候选立即 \`polish_check\` → fail 的候选带着 checker 报告自动修一轮 → 按「scan 分 − 违规 − 长度异常 + 保留率」排序选优 → 拼装后再做一次全文守卫；仍 fail 就退回原文并说明原因，绝不静默采用坏稿。
- 何时用 \`polish_review\`：投稿前体检、用户问“这段怎么样”、改写完想要第三方意见。多家模型按 rubric 独立打分，本地按（维度+定位）归并出 consensus；只有单家提出的是 dissent，引用时要标明分歧。
- 成本：大任务先 \`polish_models\` 看可用路由与预计调用数；单次输入 ≤ \`cloud.maxInputChars\`，超出请分节调用。结果尾部会报调用次数与 token 花费，转述给用户。
- 失败处理：\`unavailable / failed / over-budget\` 不要重试轰炸；改走本地 scan+check 手工润色，或在说明理由后调高 \`cloud.maxCalls\`。
- 交付：给出 best 前先用 \`polish_check(原文, best)\` 自证；用 \`perBlock\` 说明哪块由哪个模型改写；换风格时对同一 text 再跑一次并指定 \`mode\` / \`models\`，不要凭记忆重写。

## 7. 术语表、文件改写与整篇流水线

- \`polish_glossary\`：项目级术语表存在工作区 \`.dsh-paper-polish/glossary.json\`。长文开工前先 \`action=learn\` 抽候选（正文里“注意力机制（Attention Mechanism）”这类括注最可靠），确认后 \`action=add\` 落表；之后 \`polish_rewrite\` / \`polish_pipeline\` 会自动把该表作为约束注入，并在改写后用 \`action=audit\` 检查违反项。同义词换来换去是评审最反感的毛病，术语表是根治手段。
- \`polish_apply\`：直接改稿件文件时用，不要手改 \`.tex\`。\`action=plan\` 先列出单元（prose 可改，heading/protected/公式/表格/代码不动）；\`action=edit\` 提交 \`[{index, text}]\`，任何丢失或新增 \\command、$公式$、\\label/\\ref、链接目标的段会被拒绝，未通过 \`polish_check\` 的段同样拒绝；只有显式 \`write=true\` 才写出 \`文件.polished.tex\` 与 \`.polish-report\` 副本，原件永不覆盖。
- \`polish_pipeline\`：整篇一次跑完——分单元 → 注入术语表与 preset → 逐单元云端改写并各自过守卫 → 跨节术语统一 → 产出 \`.polished\` + 报告 + HTML 采纳/回退决策页（\`write=true\`）。长文用它，别一版一版手搓；\`remaining\` 字段会告诉你还剩多少段，可继续调用。
- HTML 决策页：逐块展示原文与各候选（含 verdict/score/retention），点“采纳/保留原文”后生成可直接发回对话的指令，适合让用户拍板而不是模型独断。

## 8. 数学安全、差异化路由与改动可视化

- \`polish_math\`：只告警、不改公式。检查 变量未定义 / 同一符号两义 / 大小写混用 / 单位族混用（mm vs m、K vs °C）/ 下标与求和起点不一致 / 花括号或环境不闭合 / \\label–\\eqref 断链与重号，返回 \`clean|warn|risk\` 与带行号的清单。改稿前后各跑一次；\`risk\` 项交作者决策，绝不让模型“顺手修正”公式。
- 公式隔离：equation / align / gather 等环境、\`$$…$$\`、\\[ … \\]、行内 \`$…$\` 与 Typst 的 \`$ … $\` 块，以及整段只有公式的段落，都不送模型；回填时逐字比对，改动即拒（\`formula_drift\`）。模型假设句（“模型假设”章节、“假设1：”、“不失一般性”、“we assume”）同样按字面锁定（\`assumption_touched\`）。
- 差异化路由：\`polish_rewrite\` / \`polish_pipeline\` 先判段落类型（普通描述 / 推导证明 / 摘要结论 / 误差分析），再按 patch 里 \`routing.<kind>\` 的预设路由分发；未配置的类沿用 \`cloud.models\` 或自动择路。返回的 \`routing\` 字段与 Plugin 页面板都会显示分发记录，可核查“推导是否走了推理强的模型”。
- 保留率门槛：内容保留低于 \`guard.minRetention\`（默认 55%）的段落被标记为待重写且不会自动采纳；只删套话的精简自动豁免（\`cliche_deletion\`），并在记录里说明。
- 改动可视化：\`polish_diff\` 给词级增删高亮 + 公式独立清单（公式不参与 diff）；\`view=side-by-side\` 或 \`htmlFile\` 产出对照页；\`polish_apply\` 的 \`marks\` 与 \`formulas\` 说明逐段增删了多少、锁住了多少处公式。
- 术语闭环：\`polish_glossary(action=extract, file=…)\` 批量抽全文候选（带频次与首现行），确认后 \`action=add\` 入库；\`action=conflicts\` 查一词多译与重名冲突，存在冲突时 \`polish_pipeline\` 停在起点返回 \`blocked-conflict\`，一个 token 也不花。

## 9. 评分点、引用完整性、AI 痕迹与交付报告

- \`polish_rubric\`：数模与科研论文的评分点扫描（template 取 cumcm / mcm / generic）。按权重检查 摘要是否含具体指标、模型假设条数与可核验性、符号说明、模型建立是否真有公式、求解算法是否点名、结果是否有数值、灵敏度分析、稳健性检验、误差分析、优缺点是否两侧都写、参考文献条数、附录代码，输出 todos 缺项清单。结构缺口比语言问题更致命，投稿前先跑它。
- \`polish_refs\`：交叉引用体检。图表与编号公式断号、引用不存在的标签、重复标签、缺题注、cite 键不在文献表、文献列了没被引、编号 [n] 断号、Markdown 图片路径不在工作区。只报位置，编号重排必须人工确认。
- \`polish_bib\`：文献库体检（规则取自 biblint 的 check / dups）。重复键、按条目类型缺必填字段、同条目字段重复、条目括号未闭合、year 非四位整数、页码单连字符或倒置、author 里写 et al、$ 奇偶不配对、@string 重名、标题重复（忽略大小写/标点/虚词）；传 tex 或 texFile 还能查「正文引了库里没有」与「库里有却没人引」。只读，不改 .bib。
- \`polish_grammar\`：英文语法与用法体检，规则型、零 token。冠词 a/an（an MRI、an 8-core 这类发音规则）、重复词、its/it's 与 their/there、then/than、affect/effect、lead/led、comprised of、discuss about、emphasize on、although…but、because…so、标点空格（跳过 e.g./Fig./\\cite 键名）、小写 i、专名大小写、英式美式混用、冗词短语、单位写法。只到 warn/info，不做需要词表的 subject-verb agreement 猜测。
- \`polish_english\`：英文学术写作教练，管句子之上那一层——段内同词开头、句长过于均匀、名词化堆叠、缩写首次出现未展开、段落主题漂移、Methods/Results 时态一致性（Table/Figure 的现在时陈述豁免）、相邻段落衔接，并按检测到的 IMRaD 章节核对必备 move。action=assess 给分与待改（全为 advisory，不阻断），action=plan 直接返回该章节该写的 move 与英文起句模板，action=sections 列可用章节。写英文初稿或改写前先看 plan，改完用 assess 复核。
- \`polish_trace\`：AI 痕迹评估。给 0-100 风险分与逐句 hotspots（连接词开头、句长过于均匀、模型偏好词、三项排比、重复句首与重复短语、评价无数据）。用户说“别太像 AI 写的”时，先拿位置再逐句人工改写，**不要整段重新生成**，那只会换成另一套模板。
- \`polish_translate\`：中英互投的独立分支。逐段翻译并复用项目术语表，公式、数值、引用键、标签逐字守恒，输出新文件 paper.en.tex，中文原件不动。
- \`polish_audit\`：一轮结束交付的报告，覆盖 token 消耗与每次均值、缓存命中率与热点、术语新增/更新/删除与冲突、数学风险、引用完整性、AI 痕迹、路由分发与降级事件、守卫 pass/warn/fail 与阻断原因、遗留待办。数字全部来自本实例测量，缺项写“未记录”而不是编造。
- \`polish_cache\`：结果缓存管理。同一 prompt 重发命中缓存且不计费；action=prune 清掉从未复用的条目。被质疑成本时用它回答，而不是口头保证。
- \`polish_stats\`：统计报告体检，规则型、零 token、只读。p 值（前导零、P/p 大小写、p = 0 的硬伤、比较符空格、同稿混用体例）、置信区间（95% CI 的 % 空格、方括号区间、连字符）、效应量（d/r 标签与数值矛盾、η² 记法混用）、样本量 n/N、mean ± SD 空格、检验统计量写法（t(28) = 2.31、F(2, 45)、r(48)、χ²(1) 的自由度与等号空格、χ2 记法）、多重比较是否说明校正。LaTeX 的 \\textit{p} 与 95\\% CI 照常识别；体例建议只记 info，确定错误才记 warn。投稿前与 \`polish_preflight\` 一起跑。
- \`polish_preflight\`：投稿前一键体检。一次调用跑完 lint / refs / math / template / rubric / trace / grammar / stats（可选 bib），统一成 pass / warn / fail 与 0-100 准备度，输出阻断项、建议项和按优先级排序的待修清单。阻断只看三件事：lint FAIL、refs 高危、bib FAIL；math/template 的风险默认只建议（记号和章节顺序可能是有意的），strict=true 才升级为阻断。交付前用它回答“能不能投”，而不是把每个工具的结果念一遍；\`polish_pipeline(write=true)\` 的成稿与 \`polish_audit\` 报告会自动带上同一份归约，不必重复调用。

## 10. 输出格式建议

- 小改：给「逐句对照」表（原句 / 改句 / 理由），让用户可否决单条。
- 大改：先给改动摘要（删了几处套话、拆了几句、统一了哪些术语），再给全文。
- 保留 LaTeX / Typst 命令、公式、\\ref、\\citep 原样，只动文字节点；不确定时把命令当作占位符（工具已自动屏蔽公式）。
- 若原文存在事实性问题（缺对照、指标口径不符、结论超出数据），单独列出“需作者确认”，不要自作主张改写。

## 11. 交付前自检清单

0. 投稿级交付先跑 \`polish_lint\`（确定性写作门：LaTeX转义/全角混拉丁/多余空格/引用格式/结构（标题大小写与句末标点、题注句点、\\cite 间距、硬编码图表号）/无数据强断词/GPT句式/AI味，必须把 FAIL 的 todos 清零），再 \`polish_caption(action=lint)\` 过一遍图/表题注（\`\\textbf\`短标题、present tense、词数、禁Markdown加粗、子图 (a)(b)、未定义缩写），\`polish_bib\` 查文献库（重复键与缺字段必须清零），\`polish_grammar\` 过一遍英文用法（冠词、易混词、中式搭配、标点空格），\`polish_english(plan)\` 核对目标章节必备 move、\`polish_english(assess)\` 复核段落、时态与衔接，\`polish_stats\` 过一遍统计报告写法（p 值、CI、效应量、检验统计量），\`polish_rubric\` 补缺项，最后 \`polish_preflight\` 汇总成一个结论（有阻断就不交付）、\`polish_refs\`（无 high 级断链）、\`polish_trace\`（风险分不高于原文）、\`polish_gpt(detect)\`（英文句式分不高于原文，先 repair 再核），最后才谈语言打磨。
1. \`polish_check\` verdict = pass，且 retention ≥ 0.6。
2. 数值/引用/专名零变动（violations 列表为空）。
3. 术语变体为 0（variant_drift 无 high 项）；术语表无冲突（\`polish_glossary action=conflicts\`）。
4. 最长句 ≤ 阈值；套话命中数 ≤ 原文。
5. 未新增任何数字、文献、结论；\`polish_math\` 无 \`risk\` 项，或已把 \`risk\` 项原样列给作者。
6. \`polish_diff\` 确认公式零改动（formulaChanged = 0），文字增删与说明一致。
7. 明确告知用户：改动范围、未改的问题、需要作者决策之处。
8. 若用了云端：报出段落类型与所走路由、调用次数与 token 花费，并确认最终文本已通过全文 \`polish_check\`。
9. 若改了文件：说明输出副本路径、被拒绝的段及原因（含 ⚑ 待重写段），确认原件未被覆盖。
10. 若跑了流水线：列出 \`remaining\` 段落数与产物清单（polished / report / panel），必要时继续分批完成。`

  return {
    name: 'paper-polish',
    description: '润色论文时使用的学术改写方法：铁律、校验闭环、分章节要点、中英细则、GPT 句式深度去味、云端多模型编排与交付自检。',
    whenToUse: '需要润色、改稿、降 AI 味（尤其英文“不像人”的句式）、中英学术语言打磨、多模型择优改写、写审稿回复，或用户要求提高论文文字质量时加载。',
    source: 'dsh-paper-polish',
    content,
    invocation: { modelInvocable: true, userInvocable: true },
  }
}
