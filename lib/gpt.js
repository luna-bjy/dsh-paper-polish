/**
 * GPT-syntax fingerprint: the structures a large model leans on that a human
 * researcher rarely builds on purpose. `trace.js` already flags vocabulary and
 * rhythm; `humanize.js` scores the six human-voice dimensions. This module is
 * deliberately orthogonal — it isolates the *sentence-construction* tells that
 * make a GPT-written paper "not read like a person wrote it", almost all of them
 * English, because English is where GPT prose is most recognisable:
 *
 *   em-dash parentheticals · "not just X, but Y" · "not only … but also" ·
 *   A, B, and C tricolons · colon reveals · ", thereby enabling …" participle
 *   tails · rhetorical self-answers · "By leveraging X, we …" · "This study
 *   demonstrates" · "plays a pivotal role" · "a testament to" · "in the realm
 *   of" · "unlock the potential" · "whether you are a beginner or an expert" ·
 *   "from startups to Fortune 500" pseudo-ranges · adjective piles …
 *
 * Three exports:
 *   gptSignature(text)   count every construction, measure its density, return
 *                        a 0-100 GPT-structure score with per-sentence rows.
 *   gptPrescribe(text)   an ordered fix list — the structural moves a human (or
 *                        a cloud rewrite) makes, never silently applied here.
 *   GPT_SAFE_EDITS       the subset that IS provably safe to auto-apply without
 *                        touching a fact: punctuation (em dash → comma), empty
 *                        framing clauses, and tautology pairs ("each and every"
 *                        → "each"). humanize.deai runs these as its GPT pass.
 *
 * Nothing here rewrites a claim. A high score says "a reviewer would suspect a
 * model" and points at the exact lines; the cure is construction the author owns.
 * @module
 */

import { maskProtected, unmask, splitSentences, counts, extractNumbers, extractCitations } from './text.js'
import { extractFormulas } from './formula.js'

/**
 * One GPT construction: an id, a global regex, a weight toward the score, the
 * Chinese label a reviewer would use, the human-readable reason it reads as
 * machine-made, and the concrete move to fix it.
 */
export const GPT_SYNTAX = [
  {
    id: 'emdash', lang: 'en', weight: 2, label: '破折号插入语',
    re: /\s[—–]\s/g,
    why: '“词 — 解释 — 词”的双破折号插入语是模型最爱的补充结构，人写论文里更常见的是括号、逗号或干脆另起一句。',
    move: '保留信息，把插入语改成逗号从句、圆括号，或直接拆成独立短句。',
  },
  {
    id: 'neg_contrast', lang: 'en', weight: 3, label: '「不仅是X而是Y」对比',
    re: /\bnot\s+(?:just|only|merely|simply|about)\b[^.!?]{0,70}\b(?:but|is)\b/gi,
    why: '“This is not just X, it is Y” 是 GPT 的升华模板，读十遍还是同一个修辞骨架，人不会这样写每一段。',
    move: '直接说 Y 是什么、为什么，删掉否定的那半句铺垫。',
  },
  {
    id: 'not_only', lang: 'en', weight: 2, label: '「not only…but also」',
    re: /\bnot\s+only\b[^.!?]{0,90}\bbut\s+(?:also\b|it\b|they\b|we\b|this\b)/gi,
    why: '并列递进被模型用成条件反射，一篇里出现三次以上就很扎眼。',
    move: '拆成两句，或把弱的那半直接删掉——多数时候重点只落在后半句。',
  },
  {
    id: 'tricolon', lang: 'en', weight: 2, label: 'A, B, and C 三项排比',
    re: /, [A-Za-z][^,.!?]{1,26}, (?:and|or) /g,
    why: '整齐的三项并列（“robust, scalable, and efficient”）是模型对节奏的执念，真人列举常常两项或四项。',
    move: '砍到两项，或给其中一项补一句展开，打破等长对称。',
  },
  {
    id: 'participle_tail', lang: 'en', weight: 3, label: '「, thereby enabling…」分词尾',
    re: /,\s*(?:thus|thereby)?\s*(?:enabling|ensuring|empowering|unlocking|leveraging|fostering|cultivating|showcasing|underscoring|highlighting|demonstrating|reflecting|signaling|paving|boosting|driving|shaping|transforming|revolutionizing|facilitating|streamlining)\b/gi,
    why: '句尾挂一个现在分词做“意义拔高”（“…, thereby improving efficiency”）是 GPT 收尾的招牌动作。',
    move: '把分词从句还原成带主语的独立句，或直接删掉——真正的贡献要由数据和前文支撑，不是由尾句宣称。',
  },
  {
    id: 'colon_reveal', lang: 'en', weight: 1, label: '冒号揭示句',
    re: /[a-z]:\s+(?:this|it|these|that|what\s+(?:makes|means)|the\s+(?:key|reason|difference|answer))/gi,
    why: '“X: this means Y” 的冒号—揭示结构被模型用来制造“深刻感”，用多了很做作。',
    move: '把冒号后面的解释并进主句，或换成 because / which 引导的正常从句。',
  },
  {
    id: 'rhetorical_selfanswer', lang: 'en', weight: 3, label: '自问自答',
    re: /\b(?:But\s+why\b|The answer (?:is|lies)|Simply put|In short,|The (?:key|main|real) (?:point|reason|answer) is)\b/gi,
    why: '反问一句再自己作答（“But why? The answer lies in…”）是聊天体的残留，学术论文极少这样推进论证。',
    move: '删掉问句，直接把答案写成陈述句。',
  },
  {
    id: 'by_gerund', lang: 'en', weight: 2, label: '「By leveraging X, we…」',
    re: /\bBy\s+(?:leveraging|utilizing|harnessing|employing|integrating|combining|incorporating|adopting|implementing|effectively|seamlessly)\b/gi,
    why: '“By leveraging X, we achieve Y” 的手段—目的模板，动词永远是那五个。',
    move: '换具体动词（we trained / we measured / we fused），或直接以方法作主语。',
  },
  {
    id: 'abstract_subject', lang: 'en', weight: 1, label: '「This study demonstrates」',
    re: /\b(?:This|That|These|The\s+present)\s+(?:study|research|paper|work|approach|method|framework|model|system|analysis|investigation)\s+(?:demonstrates?|shows?|reveals?|highlights?|underscores?|suggests?|indicates?|illustrates?|establishes?|confirms?|proves?)\b/gi,
    why: '无灵主语 + 拔高动词（“This study demonstrates”）本身合法，但模型每段开头都用同一句就显出套路。',
    move: '结果句改用数据主语（The F1 score rises to…），把“本文表明”整段只留一次。',
  },
  {
    id: 'plays_role', lang: 'en', weight: 2, label: '「plays a pivotal role」',
    re: /\bplays?\s+(?:a|an)\s+(?:crucial|vital|pivotal|key|critical|important|significant|instrumental|central)\s+role\b/gi,
    why: '“plays a crucial role” 是万能空谓语，说了等于没说。',
    move: '写清到底做了什么、贡献多大，用数值或机制替换。',
  },
  {
    id: 'testament', lang: 'en', weight: 3, label: '「a testament to」',
    re: /\b(?:a|the)\s+testament\s+to\b/gi,
    why: '“is a testament to…” 是模型拔高结论的头号标志，人几乎不用。',
    move: '改成中性陈述（shows / is consistent with / results from）。',
  },
  {
    id: 'realm', lang: 'en', weight: 3, label: '「in the realm/landscape of」',
    re: /\b(?:in|within|navigating|across)\s+the\s+(?:realm|landscape|world|era|age|domain|sphere)\s+of\b/gi,
    why: '“In the realm of X” / “In today’s fast-paced world” 开场是 GPT 的固定引子。',
    move: '删掉时代背景，直接从研究对象或具体事实进入。',
  },
  {
    id: 'unlock', lang: 'en', weight: 3, label: '「unlock the potential」',
    re: /\bunlock(?:s|ing|ed)?\s+(?:the\s+)?(?:full\s+|true\s+)?(?:power|potential|possibilities|capabilities|value|benefits)\b/gi,
    why: '“unlock the potential/power of” 是营销腔，学术语域里几乎不成立。',
    move: '说清解锁了什么、量化提升，或删掉。',
  },
  {
    id: 'empower', lang: 'en', weight: 2, label: '「empower」',
    re: /\bempower(?:s|ing|ed)?\b/gi,
    why: '“empower users/businesses” 是商业文案词，混进论文里格外像生成。',
    move: '改为 enable / allow / support，并写明对谁、有何具体作用。',
  },
  {
    id: 'whether_or', lang: 'en', weight: 1, label: '「whether … or …」万能覆盖',
    re: /\bwhether\s+(?:you|it|they|the\s+\w+|a|an)[^.!?]{2,70}\bor\b/gi,
    why: '“whether you are a beginner or an expert” 式的穷举覆盖，是模型讨好所有读者的口头禅。',
    move: '若确有多情形，逐项给出；否则限定到真正讨论的那一类。',
  },
  {
    id: 'pseudo_range', lang: 'en', weight: 1, label: '「from X to Y」假范围',
    re: /\bfrom\s+[A-Za-z][^.!?]{2,45}\bto\s+[A-Za-z][^.!?]{2,45}?\b[,.;]/gi,
    why: '“from startups to Fortune 500 companies” 用跨度制造“无所不包”的错觉，常与数据无关。',
    move: '只保留与本文相关的端点，或删掉这层修辞。',
  },
  {
    id: 'adjective_pile', lang: 'en', weight: 2, label: '营销形容词串',
    re: /\b(?:cutting-edge|state-of-the-art|revolutionary|game-changing|transformative|groundbreaking|innovative|holistic|seamless|robust|scalable|advanced|powerful|comprehensive)\b/gi,
    why: '单个高级形容词没问题，堆在一起就是模型在“显得厉害”而非在描述结果。',
    move: '留下真正有定义的那一个，其余换成可核验的指标名。',
  },
  {
    id: 'crucial_moreover', lang: 'en', weight: 1, label: '连接词开头',
    re: /(?:^|[.!?]\s+)(?:Moreover|Furthermore|Additionally|In addition|What's more|Notably|Importantly|Significantly|Crucially|Interestingly),\s/gi,
    why: '每段都用一个递进连接词起头，是模型最稳定的节奏特征。',
    move: '多数直接删（句子逻辑本就成立）；确需承接时换更具体的指代。',
  },
  {
    id: 'zh_bujin', lang: 'zh', weight: 2, label: '「不仅…而且…」',
    re: /不仅(?:仅)?(?:是|仅)?[^。！？；]{1,40}?(?:而且|更是|还是|亦|同样)/gu,
    why: '中文的 “not only…but also”——模型递进的默认句式。',
    move: '删掉前半的铺垫，直接陈述要强调的那一层。',
  },
  {
    id: 'zh_wulun', lang: 'zh', weight: 2, label: '「无论…都…」',
    re: /(?:无论|不管)[^。！？；]{1,30}?(?:都|也|皆|均)/gu,
    why: '“无论是…还是…都…”的万能覆盖，是中文 GPT 讨好式排比。',
    move: '限定到实际讨论的情形，去掉“无论”。',
  },
  {
    id: 'zh_congdao', lang: 'zh', weight: 1, label: '「从…到…」',
    re: /从[^。！？；，]{1,14}到[^。！？；]{1,14}/gu,
    why: '“从理论到实践、从微观到宏观”的跨度修辞，常无实指。',
    move: '只保留确有内容的一端，或列出具体项。',
  },
]

/**
 * Academic-GPT constructions. A well-written paper a model produced does NOT say
 * "delve / leverage / unlock the potential" — it is precise, dry, and sentence
 * lengths are varied (so it scores clean on the marketing tells above). Its real
 * fingerprint is a different REGISTER: relentless contrastive hedges and antithetic
 * pivots. Each is individually legitimate; it is their DENSITY and CO-OCCURRENCE that
 * read as machine cadence — measured per 100 sentences, because a long methods
 * section otherwise dilutes them into nothing. Calibrated against a genuine GPT
 * contest paper where trailing "…, not Y" ran ~1.2/100 sentences and
 * "rather than / instead of" ~2.5/100.
 */
export const GPT_ACADEMIC = [
  {
    id: 'trailing_not', lang: 'en', family: 'academic', weight: 2, label: '尾部「…, not Y」',
    re: /,\s*not\s+(?:the\s+|an?\s+)?[\w'’\-]+(?:\s+[\w'’\-]+){0,4}(?=[.,;:!?])/g,
    why: 'GPT 收尾爱挂一个否定义正："290 individuals, not 290 events"、"prior dependent, not identified bounds"。单看正常，全篇十几处就是机器节拍。',
    move: '把后半的否定并进主句（写成 "individuals (not events)"），或直接删——读者要的是肯定判断。',
  },
  {
    id: 'antithesis_pivot', lang: 'en', family: 'academic', weight: 4, label: '「is not X; it is Y」对举',
    re: /\bis not\b[^.;:!?]{2,55}[;:]\s*(?:it|this|that|these|they)\s+(?:is|are|simply|really)\b/gi,
    why: '"That narrowing is not measurement; it is the prior asserting…" 是模型最爱的“纠正错觉”句式，低频但极诊断。',
    move: '直接陈述 Y 是什么，删掉“它不是 X”的铺垫——别用否定来抬升肯定。',
  },
  {
    id: 'rather_than', lang: 'en', family: 'academic', weight: 1, label: '「rather than / instead of」对照',
    re: /\b(?:rather than|instead of)\b/gi,
    why: '"estimated rather than assumed"、"conditional sensitivity rather than prediction"——用对照来显得严谨，GPT 几乎每段来一次。',
    move: '对照不必要就删后半；确需对比时用完整句写明两种做法的差别。',
  },
  {
    id: 'and_never', lang: 'en', family: 'academic', weight: 3, label: '「and never X / never present」',
    re: /\b(?:and never|never\s+(?:present|report|claim|state|imply|treat|quote))\b/gi,
    why: '"we report the conditional distribution and never a vote count"、"never present inferred shares as observed counts"——GPT 用对称否定做“原则声明”。',
    move: '换成正常让步句（"we report … only; vote counts are not identifiable"），或直接删。',
  },
  {
    id: 'chained_ladder', lang: 'en', family: 'academic', weight: 2, label: '链式比较 A above B above C',
    re: /\b[\w-]+\s+(?:above|below|over|under|than)\s+[\w-]+\s+(?:above|below|over|under|than)\s+[\w-]+/gi,
    why: '"percentage above half-power above rank"——GPT 用连缀比较级一次排三档，读起来像排序表而非散文。',
    move: '给每档一个具体数值或改用列表，别把比较塞进一句长句。',
  },
  {
    id: 'struct_enum', lang: 'en', family: 'academic', weight: 1, label: 'First/Second/Third 枚举腔',
    re: /\b(?:First|Second|Third|Fourth),\s/gi,
    why: '"First, … Second, … Third, …" 把结论排成整齐清单，是模型组织摘要的默认骨架。',
    move: '合并或改写：让最重要的发现自己站头，不必 1/2/3 报数。',
  },
  {
    id: 'semicolon_join', lang: 'en', family: 'academic', weight: 1, label: '分号连写两个子句',
    re: /[a-z];\s+(?:[a-z]|\b(?:it|this|that|we|the|only|both|absolute)\b)/g,
    why: 'GPT 用分号把两个独立子句焊成一句（"identified; absolute vote counts … cannot"），密度一高就显出刻意。',
    move: '多数改写成句号两短句，或把后半降级为从句。',
  },
  {
    id: 'by_construction', lang: 'en', family: 'academic', weight: 2, label: '「by construction / trivially」自证',
    re: /\b(?:by construction|trivially|self-evidently)\b/gi,
    why: '"compatibility is 100% by construction"——GPT 用“按构造如此”把方法的循环性说得像优点。',
    move: '直说这是方法的固有假设并交代它排除了什么，别用 "by construction" 掩盖。',
  },
]

for (const entry of GPT_SYNTAX) if (entry.family === undefined) entry.family = 'marketing'

/**
 * Chat-leakage & meta register: the tells that survive when a model forgets to hide
 * the conversation. High precision — a careful human almost never writes "I hope this
 * helps", "as of my last training update", or "the table below compares" into a paper.
 * Adapted from Wikipedia "Signs of AI writing" (WikiProject AI Cleanup) and blader/humanizer
 * (https://github.com/blader/humanizer), which the arXiv:2606.04177 30-LLM study backs.
 */
export const GPT_CHAT = [
  {
    id: 'chatbot_residue', lang: 'en', family: 'chat', weight: 5, label: '聊天残留',
    re: /\b(?:I hope this helps|Of course!|Certainly!|Absolutely!|Great question!|You'?re absolutely right|Would you like me to|Want me to|Should I continue|let me know if|Let'?s dive in|Let'?s explore|Let'?s break (?:this|it) down)\b/gi,
    why: '聊天语气直接漏进正文（“希望这有帮助！”“当然！”“让我们深入探讨”），是最露骨、最不该出现的机器痕迹。',
    move: '删掉整块客套，正文直接自成一体。',
  },
  {
    id: 'stock_shell', lang: 'en', family: 'chat', weight: 3, label: '固定套话外壳',
    re: /\b(?:it (?:is|'?s) (?:important|worth|crucial|essential|interesting) to (?:note|mention|remember|understand|point out)|it should be (?:noted|mentioned|pointed out)|needless to say|it goes without saying|when it comes to|in today'?s (?:fast[-\s]paced |modern |digital |ever[-\s]changing )?(?:world|era|age|landscape|society))\b/gi,
    why: '与主题无关的多词模板（“值得注意的是…”“在当今快节奏的世界…”），换个话题照用不误——正是模型回归到统计均值的痕迹。',
    move: '整块删掉外壳，直接说要说的内容。',
  },
  {
    id: 'staged_runup', lang: 'en', family: 'chat', weight: 3, label: '铺垫式开场',
    re: /\b(?:here'?s what you need to know|now let'?s (?:look|talk|dive|break)|without further ado|heads up|quick note|real talk|the thing is|here'?s the thing|let'?s be honest)\b/gi,
    why: '先预告要点再说要点（“以下是你需要知道的”“说实话”），是聊天/短视频脚本腔，不是学术行文。',
    move: '删铺垫，直接给判断；"honestly" 在句内是正常词，独立成句开场才是 tell。',
  },
  {
    id: 'strawman_argue', lang: 'en', family: 'chat', weight: 3, label: '跟假想敌争辩',
    re: /\b(?:this isn'?t (?:mainly|just|really|only) about|i'?m not saying(?: that)?|to be clear|don'?t get me wrong|this is not to say|some(?:one)? might say|a tempting approach would be|one might be tempted|you might think|it would be easy to just)\b/gi,
    why: '反驳一个正文里从没出现的反对意见（“我并不是说…”“你可能觉得…但”），是模型给早期草稿补的防杠话术。',
    move: '删掉虚构的异议；若确有真实反对意见，正面引出来再回应。',
  },
  {
    id: 'deep_saying', lang: 'en', family: 'chat', weight: 2, label: '装深刻的空话',
    re: /\b(?:at its core|fundamentally,|the (?:real|deeper|true|underlying) (?:question|issue|point|challenge)|what (?:really )?matters (?:most )?is|the heart of the matter|the (?:language|currency|architecture|skeleton) of)\b/gi,
    why: '把普通观点包装成“真正的核心问题是…”“X 是 Y 的语言/货币”，拔高不加信息。',
    move: '用具体主张替换套话，删掉“the real question is”这类帽子。',
  },
  {
    id: 'aphorism_mirror', lang: 'en', family: 'chat', weight: 3, label: '「X 是 Y 的镜子」式警句',
    re: /\bis (?:not (?:a|just) )?(?:a|the) (?:mirror|trap|symptom|canary|bedrock|testament|promise|window|map) of\b/gi,
    why: '"X is not a tool but a mirror of Z" 式格言，模型爱把普通名词升级成隐喻。',
    move: '说清 X 具体做了什么，隐喻删掉。',
  },
  {
    id: 'vague_connection', lang: 'en', family: 'chat', weight: 2, label: '含糊关联',
    re: /\b(?:associated with|in association with|connected to|in connection with|linked to|tied to)\b/gi,
    why: '说两件事“有关联”却不说怎么关联（“他与领导层有关联”——是 CEO 还是顾问？）；模型回避承诺具体关系。',
    move: '点名关系（创立/领导/顾问/合著），不知道就保留模糊但别堆一串。',
  },
  {
    id: 'borrowed_authority', lang: 'en', family: 'chat', weight: 3, label: '借来的权威',
    re: /\b(?:experts? (?:argue|believe|say|note|suggest)|observers?(?: have)? (?:cited|noted)|industry reports?|some critics?|several publications|cited, featured|active social media presence|over [\d,]+ followers)\b/gi,
    why: '拿匿名权威（“专家认为”“多家媒体报道”）替一句没人负责的主张背书。',
    move: '有真来源就点名，没有就删掉这条无据主张。',
  },
  {
    id: 'knowledge_disclaimer', lang: 'en', family: 'chat', weight: 4, label: '知识边界免责声明',
    re: /\b(?:as of \d{4}|(?:as of|up to|per) my last training|to (?:the |my )?best of (?:my |the )?knowledge|while (?:specific|detailed|further) (?:details|information) (?:are|is|remain) (?:limited|scarce|unavailable)|based on available information|not publicly available|not widely (?:documented|disclosed|reported|available)|it is believed that|it appears that)\b/gi,
    why: '模型把“我的知识到哪为止”写进正文（“截至…”“据现有资料”“似乎/据信”），再用臆测填坑。',
    move: '说清来源到底给不给这条信息，或直接删句；免责声明留在心里别写进论文。',
  },
  {
    id: 'meta_document', lang: 'en', family: 'chat', weight: 3, label: '写文档本身而非主题',
    re: /\b(?:the (?:table|figure|chart|list) below (?:compares|shows|lists|summarizes|details)|this (?:section|paper|document|report|study) (?:is organized|provides|presents|compares|outlines|walks through)|in the following pages|generated from|compiled from)\b/gi,
    why: '描述文档自述（“下表比较了…”“本节整理了…”“由…生成”），而非讲主题；模型爱交代自己怎么组织。',
    move: '删掉读者已经能看到的结构交代，直接给结论。',
  },
  {
    id: 'repeated_closer', lang: 'en', family: 'chat', weight: 3, label: '戏剧化短句收尾',
    re: /\b(?:that (?:is|'?s) the (?:real|true|actual|big) (?:win|point|takeaway|idea)|read that again|let that sink in|the (?:lesson|message|point) (?:is|was) (?:clear|simple)|the takeaway is|and that changes everything)\b/gi,
    why: '段末单句金句（“这才是真正的胜利。”“品品这句话。”）要求读者停下来，而不是补充新事实。',
    move: '重复的收尾句删掉；只留带新事实或后果的短句。',
  },
  {
    id: 'copula_avoid', lang: 'en', family: 'chat', weight: 2, label: '回避 is/are/has',
    re: /\b(?:serves as|stands as|functions as|operates as|acts as|represents a|marks a|boasts|refers to)\b/gi,
    why: '该用 is/has 时模型换成更长的短语（“gallery serves as space”“boasts four spaces”）。',
    move: '直接用 is / are / has。',
  },
]

for (const entry of GPT_ACADEMIC) if (entry.family === undefined) entry.family = 'academic'
for (const entry of GPT_CHAT) if (entry.family === undefined) entry.family = 'chat'
/** Every construction the signature scans: marketing + academic + chat. */
const ALL_TELLS = [...GPT_SYNTAX, ...GPT_ACADEMIC, ...GPT_CHAT]


/** Redundant word-pairs that carry zero information — safe to compress, never a fact. */
export const GPT_SAFE_REDUNDANCIES = [
  { re: /\b(?:each and every|every single one of us)\b/giu, use: (m) => /^each/i.test(m) ? 'each' : 'every', why: '冗余并列压成一个词' },
  { re: /\b(?:past history|future plans|end result|final outcome|basic fundamentals|unexpected surprise|close proximity|personal opinion|added bonus|small in size)\b/giu, use: (m) => m.split(' ').slice(1).join(' '), why: '同义反复：删掉多余的前缀' },
  { re: /\b(?:very unique|quite essential|absolutely necessary|completely eliminate|total annihilation)\b/giu, use: (m) => m.split(' ')[1], why: '强词已含极限义，去掉加强副词' },
  { re: /\b(?:currently now|now currently|in today’s modern world|in this day and age,?\s*)\b/giu, use: '', why: '时代套话整块删除' },
  { re: /\b(?:due to the fact that|in light of the fact that| owing to the fact that)\b/giu, use: 'because', why: '从句压成一个连词' },
  { re: /\b(?:has the ability to|have the ability to|is able to|are able to)\b/giu, use: (m) => /\bhas?\b|^is|^are/i.test(m) ? 'can' : 'can', why: '能力陈述改情态动词' },
  { re: /\b(?:a myriad of|numerous amounts of)\b/giu, use: 'many', why: '量词换成朴素数词' },
  { re: /\b(?:advance planning|make a decision|give an answer|provide a solution)\b/giu, use: (m) => ({ 'advance planning': 'planning', 'make a decision': 'decide', 'give an answer': 'answer', 'provide a solution': 'solve' })[m.toLowerCase()] ?? m, why: '名词化还原成动词' },
]

/** Sentence-initial framing clauses the model inserts and a human cuts. */
export const GPT_SAFE_FRAMERS = [
  { re: /^(?:It\s+(?:is|’s|'s)\s+(?:important|worth|crucial|essential|noteworthy|interesting)\s+to\s+(?:note|mention|highlight|observe|point\s+out),?\s+that\s+)/iu, why: '引导语空洞：直接陈述后面的事实' },
  { re: /^(?:It\s+(?:is|’s|'s)\s+(?:important|crucial|vital)\s+to\s+(?:note|remember|understand)\s+that\s+)/iu, why: 'same framing clause' },
  { re: /^(?:Needless\s+to\s+say,?\s+|It\s+goes\s+without\s+saying\s+that\s+)/iu, why: '断言无据的开场套话' },
  { re: /^(?:In\s+(?:today[’']s|the\s+modern|the\s+fast[-\s]?paced|this\s+day\s+and\s+age|an\s+era\s+of)[^,.!?]{0,34}[,.]\s+)/iu, why: '时代背景引子，删后直接进入主题' },
]

/** The em dash → comma rule: pure punctuation, never touches a number, formula or citation. */
const EMDASH_RULE = { re: /\s[—–]\s/gu, use: ', ', why: '双破折号插入语的标点改为逗号（信息不变）' }

/**
 * Count every GPT construction in a passage and measure its structure density.
 * @param {string} text - manuscript prose; LaTeX/Typst markup is tolerated.
 * @param {{ limit?: number }} [options] - cap on returned per-sentence rows.
 * @returns {object} `{ score, verdict, lang, density, signals, rows, stats, note }`.
 */
export function gptSignature(text, options = {}) {
  const source = String(text ?? '')
  const limit = positive(options.limit, 60)
  const { text: masked } = maskProtected(source)
  const units = splitSentences(masked).filter(entry => entry.kind === 'sentence')
  if (units.length === 0) {
    return { score: 0, verdict: 'clean', lang: 'unknown', density: 0, signals: [], rows: [],
      families: { marketing: { hits: 0, perSentence: 0, constructs: 0 }, academic: { hits: 0, per100: 0, constructs: 0, cluster: false }, chat: { hits: 0, per100: 0, constructs: 0, smoking: false } },
      clusterAny: false,
      openingScore: null,
      stats: { sentences: 0, hits: 0, lengthCV: 0, emDashes: 0, distinctConstructs: 0, academicPer100: 0, chatPer100: 0, cluster: false, clusterAny: false, smoking: false }, note: '没有可评估的句子。' }
  }

  const starts = lineStarts(source)
  const signals = new Map()
  const rows = units.map((entry, index) => {
    const sentence = entry.text
    const flags = []
    let risk = 0
    for (const tell of ALL_TELLS) {
      const found = sentence.match(tell.re)
      const n = found === null ? 0 : found.length
      if (n === 0) continue
      risk += tell.weight * Math.min(n, 3)
      flags.push(tell.label)
      const prev = signals.get(tell.id) ?? { id: tell.id, label: tell.label, lang: tell.lang, family: tell.family, weight: tell.weight, count: 0, why: tell.why, move: tell.move, examples: [] }
      prev.count += n
      if (prev.examples.length < 3) prev.examples.push({ index: index + 1, line: lineOf(starts, entry.start), excerpt: clip(sentence, 110) })
      signals.set(tell.id, prev)
    }
    return { index: index + 1, line: lineOf(starts, entry.start), flags, risk,
      words: counts(sentence).words + counts(sentence).cjk, excerpt: clip(sentence, 140) }
  })

  // Split the hits by family. Marketing tells are scored by per-sentence density
  // (a short passage saturates fast, which is correct); academic tells are scored by
  // rate-per-100-sentences because a long paper dilutes them to zero otherwise.
  let mktHits = 0
  let acadHits = 0
  let chatHits = 0
  const acadSet = new Set()
  const mktSet = new Set()
  const chatSet = new Set()
  for (const s of signals.values()) {
    if (s.family === 'academic') { acadHits += s.count; acadSet.add(s.id) } else if (s.family === 'chat') { chatHits += s.count; chatSet.add(s.id) } else { mktHits += s.count; mktSet.add(s.id) }
  }
  const total = mktHits + acadHits + chatHits
  const density = total / units.length
  const heavy = rows.filter(row => row.risk >= 6).length

  // Rhythm: GPT prose keeps sentence length suspiciously uniform.
  const lens = rows.map(row => Math.max(1, row.words))
  const mean = lens.reduce((a, b) => a + b, 0) / lens.length
  const sd = Math.sqrt(lens.reduce((t, v) => t + (v - mean) ** 2, 0) / lens.length)
  const cv = mean === 0 ? 0 : sd / mean
  const flat = cv < 0.34 && units.length >= 5

  const emDash = (masked.match(/\s[—–]\s/g) ?? []).length
  const emDensity = emDash / units.length

  const mktDensity = mktHits / units.length
  const mktScore = Math.min(46, mktDensity * 13)
    + Math.min(16, heavy * 4)
    + Math.min(12, emDensity * 10)
    + (flat ? 10 : 0)

  // Academic: per-100-sentence rate, attenuated for very short passages so a 5-sentence
  // human snippet can't trip it (short inputs are judged by marketing tells anyway).
  const denom = Math.max(12, units.length)
  const rAcad = acadHits / denom * 100
  // A lone academic tell (one semicolon, one "rather than") is normal prose — damp it
  // unless several distinct ones co-occur. But when the signature CLUSTER fires, the
  // construction is diagnostic on its own, even in a short abstract: no damping there.
  const cluster = (acadSet.has('trailing_not') || acadSet.has('semicolon_join'))
    && acadSet.has('rather_than')
    && (acadSet.has('antithesis_pivot') || acadSet.has('and_never') || acadSet.has('chained_ladder') || acadSet.has('by_construction'))
  const acadDistinct = [...acadSet].length
  const damp = cluster ? 1 : Math.min(1, 0.5 + units.length / 40)
  const rateTerm = Math.min(30, rAcad * 3.2) * (acadDistinct >= 2 ? 1 : 0.3)
  const acadScore = (rateTerm + (cluster ? 8 : 0) + Math.min(10, acadDistinct * 1.6)) * damp

  // Chat leakage: a few high-precision hits matter. Residue + knowledge-disclaimer are
  // near-proof a careful human didn't write this on purpose.
  const chatDistinct = [...chatSet].length
  const smoking = chatSet.has('chatbot_residue') || chatSet.has('knowledge_disclaimer')
  const rChat = chatHits / denom * 100
  const chatScore = (smoking ? 34 : 0) + Math.min(30, rChat * 2.4) + Math.min(10, chatDistinct * 1.5)
  // Cross-family reinforcement — the "look for clusters, no single marker is proof" rule
  // Wikipedia editors stress: tells from two/three families together weigh more.
  const famActive = [mktScore >= 12, acadScore >= 12, chatScore >= 12].filter(Boolean).length
  const synergy = famActive >= 3 ? 9 : famActive >= 2 ? 5 : 0
  const clusterAny = famActive >= 2 || cluster

  const score = clamp(Math.round(Math.max(
    mktScore,
    mktScore * 0.4 + acadScore,
    mktScore * 0.3 + chatScore,
    chatScore,
    (mktScore + acadScore + chatScore) * 0.5 + synergy,
  )))
  const verdict = score >= 52 ? 'high' : score >= 30 ? 'elevated' : score >= 15 ? 'some' : 'clean'

  // The opening block (abstract / summary sheet) is where GPT voice concentrates most
  // and where reviewers first judge it; report its sub-score so a diluted whole-doc
  // average can't hide a saturated first page.
  const opening = units.length > 24 ? signatureOfSlice(units, 0, 24) : null

  const rowsSorted = [...rows].sort((a, b) => b.risk - a.risk)
  const note = smoking
    ? '检测到聊天残留 / 知识边界免责声明——这类是几乎不可能由人故意写进稿子的机器痕迹，优先删。'
    : verdict === 'high'
      ? (cluster ? '学术 GPT 腔：对照否定 + rather-than + 分号焊接密集共现，结构层需逐句拆，别整段重生。'
        : `GPT 句式密度 ${round(density)}/句：结构层问题突出，逐句改写 hotspots。`)
      : verdict === 'elevated'
        ? (cluster ? '共现的对照/对举句式把“严谨”写成了机器节拍——这是学术 GPT 的典型签名，按处方拆。'
          : (chatDistinct >= 2 ? '命中多处套话外壳/元话语/假想敌争辩（chat 族），删壳直接说内容。'
            : '若干句式命中 GPT 模板，改 high 风险处即可显著降低“机器感”。'))
        : opening !== null && opening >= 30
          ? `整篇平均不高，但开篇/摘要句式分 ${opening}：GPT 语气集中在前面，审稿人最先读到的正是那里。`
          : '句子构造接近人写，只有零星模板痕迹。'

  return {
    score, verdict,
    lang: detectLang(masked),
    density: round(density),
    families: {
      marketing: { hits: mktHits, perSentence: round(mktDensity), constructs: mktSet.size },
      academic: { hits: acadHits, per100: round(rAcad), constructs: acadDistinct, cluster },
      chat: { hits: chatHits, per100: round(rChat), constructs: chatDistinct, smoking },
    },
    clusterAny,
    openingScore: opening,
    signals: [...signals.values()].sort((a, b) => (b.count * b.weight) - (a.count * a.weight)),
    rows: rowsSorted.slice(0, limit),
    omitted: Math.max(0, rows.length - limit),
    stats: {
      sentences: units.length, hits: total, heavy,
      lengthCV: round(cv), avgWords: round(mean),
      emDashes: emDash, distinctConstructs: signals.size,
      academicPer100: round(rAcad), chatPer100: round(rChat), cluster, clusterAny, smoking,
    },
    note,
  }
}

/** Score a contiguous run of substantive sentences (used for the opening/abstract block). */
function signatureOfSlice(units, from, to) {
  // Skip front matter noise: title lines, "Table of Contents", page numbers.
  const prose = units.filter(entry => counts(entry.text).words + counts(entry.text).cjk >= 8).slice(from, to)
  if (prose.length === 0) return 0
  let hits = 0
  let heavy = 0
  for (const entry of prose) {
    let risk = 0
    for (const tell of ALL_TELLS) {
      const found = entry.text.match(tell.re)
      const n = found === null ? 0 : found.length
      if (n === 0) continue
      hits += n
      risk += tell.weight * Math.min(n, 3)
    }
    if (risk >= 6) heavy += 1
  }
  const perSentence = hits / prose.length
  const per100 = hits / Math.max(12, prose.length) * 100
  return clamp(Math.round(Math.max(
    Math.min(52, perSentence * 13) + Math.min(16, heavy * 4),
    Math.min(48, per100 * 2.2),
  )))
}


/**
 * Turn a signature into an ordered fix list. Structural moves are prescribed,
 * never applied silently — rewriting a tricolon into prose needs judgement.
 * @param {string} text - manuscript prose.
 * @param {{ limit?: number }} [options] - cap.
 * @returns {object} `{ ok, score, verdict, items, counts, safeAutoCount, summary }`.
 */
export function gptPrescribe(text, options = {}) {
  const sig = gptSignature(text, options)
  const limit = positive(options.limit, 24)
  const items = sig.signals.map(signal => ({
    id: signal.id, label: signal.label, lang: signal.lang, count: signal.count,
    severity: signal.weight >= 3 ? 'high' : signal.weight === 2 ? 'medium' : 'low',
    issue: `命中 GPT 句式「${signal.label}」${signal.count} 次`,
    move: signal.move, why: signal.why,
    examples: signal.examples.slice(0, 2).map(row => `行 ${row.line}：${row.excerpt}`),
  }))
  if (sig.stats.lengthCV < 0.34 && sig.stats.sentences >= 5) {
    items.push({ id: 'rhythm', label: '句长过于均匀', lang: 'any', count: sig.stats.sentences,
      severity: 'medium', issue: `全篇句长变异系数仅 ${sig.stats.lengthCV}，长短几乎一致`,
      move: '让相邻句长短错落：合并两个中句，或把长句末尾拆成短句', why: '模型的节奏过于整齐，真人写作忽长忽短', examples: [] })
  }
  const rank = { high: 0, medium: 1, low: 2 }
  items.sort((a, b) => rank[a.severity] - rank[b.severity])
  const counts = {}
  for (const item of items) counts[item.severity] = (counts[item.severity] ?? 0) + 1
  const safeAuto = safeEditCount(text)

  return {
    ok: true,
    score: sig.score,
    verdict: sig.verdict,
    density: sig.density,
    families: sig.families,
    openingScore: sig.openingScore,
    items: items.slice(0, limit),
    omitted: Math.max(0, items.length - limit),
    counts,
    safeAutoCount: safeAuto,
    stats: sig.stats,
    summary: items.length === 0
      ? '句式构造上没有 GPT 模板痕迹。'
      : sig.stats.smoking
        ? `检测到聊天残留/知识免责声明（chat 族 ${sig.families.chat.constructs} 类）——这类几乎不可能由人故意写进稿子，优先整块删；另有营销 ${sig.families.marketing.hits} / 学术 ${sig.families.academic.hits} 处构造。`
        : sig.families.academic.cluster
          ? `共现的学术 GPT 签名（尾部「…, not」+「rather than」+ 对举/「and never」）——营销词一个没中，但句式仍是机器腔：学术 ${sig.families.academic.per100}/100 句、开篇句式分 ${sig.openingScore ?? sig.score}。这类**只能改写、删词无效**（safe pass 仅 ${safeAuto} 处标点/同义反复），逐项见下方处方，配合 polish_rewrite(mode=degpt)。`
          : `${items.length} 类 GPT 句式（高 ${counts.high ?? 0} 类；营销 ${sig.families.marketing.hits} / 学术 ${sig.families.academic.hits} / 聊天套话 ${sig.families.chat.hits} 处）。其中 ${safeAuto} 处可用零 token 安全 pass 直接改（破折号标点、空洞引导语、同义反复）；其余三项排比、分词尾、否定对比、对照否定、元话语等属结构改写，需人来改或交给云端 rewrite 的 degpt 模式。`,
    note: sig.note,
  }
}

/** How many safe auto-edits the passage currently offers (used by both exports and tests). */
export function safeEditCount(text) {
  const { text: masked } = maskProtected(text)
  let n = (masked.match(EMDASH_RULE.re) ?? []).length
  for (const rule of GPT_SAFE_REDUNDANCIES) n += (masked.match(rule.re) ?? []).length
  for (const unit of splitSentences(masked).filter(u => u.kind === 'sentence')) {
    if (GPT_SAFE_FRAMERS.some(f => f.re.test(unit.text))) n += 1
  }
  return n
}

/**
 * The safe structural edits. Returns candidate strings; the caller (humanize.deai)
 * re-checks each and rolls back anything that disturbs a number, citation,
 * formula, or locked phrase. Framers need a fresh masked snapshot per hit so a
 * formula never shifts the offsets — see the pitfall this mirrors.
 * @param {string} text - manuscript source.
 * @returns {{ inline: object[], framers: object[] }} two edit groups.
 */
export function planSafeEdits(text) {
  const { text: masked } = maskProtected(String(text ?? ''))
  const inline = []
  const push = (group, rule) => group.push(rule)
  push(inline, EMDASH_RULE)
  for (const rule of GPT_SAFE_REDUNDANCIES) inline.push(rule)

  const framers = []
  for (const unit of splitSentences(masked).filter(u => u.kind === 'sentence')) {
    const framer = GPT_SAFE_FRAMERS.find(f => f.re.test(unit.text))
    if (framer === undefined) continue
    const stripped = unit.text.replace(framer.re, '').trim()
    if (stripped.replace(/[^\p{L}\p{N}]/gu, '').length < 6) continue
    framers.push({ masked: unit.text, after: capitalise(stripped), why: framer.why })
  }
  return { inline, framers }
}

/**
 * Deterministic, guarded GPT-structure repair — the zero-token counterpart of
 * gptPrescribe. It applies ONLY provably-safe edits: em-dash punctuation, tautology
 * pairs, and empty sentence-initial framing. Any edit that would move a number,
 * citation, formula or locked phrase is rolled back and reported, never silently kept.
 * Rhetorical structures that carry meaning (tricolons, "not just X but Y") are left
 * for gptPrescribe / the cloud degpt rewrite.
 * @param {string} text - manuscript source.
 * @param {{ format?: string, protectedPhrases?: string[], limit?: number }} [options] - policy.
 * @returns {object} `{ ok, text, changed, edits, skipped, scoreBefore, scoreAfter, delta, note }`.
 */
export function deGpt(text, options = {}) {
  const source = String(text ?? '')
  const format = options.format ?? 'tex'
  const limit = positive(options.limit, 200)
  const locked = (options.protectedPhrases ?? []).filter(Boolean)
    .filter(phrase => source.includes(phrase))
  const base = {
    formulas: fingerprintFormulas(source, format),
    commands: fingerprintCommands(source),
    numbers: multiset(extractNumbers(source)),
    cites: multiset(citeKeys(source)),
    format,
    locked,
  }
  const before = gptSignature(source, {})
  const edits = []
  const skipped = []
  let current = source

  const apply = (candidate, kind, line, why, from, to) => {
    if (edits.length >= limit) {
      skipped.push({ kind, line, why, reason: '达到改动上限', from: clip(from), to: clip(to) })
      return false
    }
    const problem = unsafe(candidate, base)
    if (problem !== undefined) {
      skipped.push({ kind, line, why, reason: problem, from: clip(from), to: clip(to) })
      return false
    }
    edits.push({ kind, line, why, from: clip(from, 64), to: clip(to, 64) })
    current = candidate
    return true
  }

  const plan = planSafeEdits(current)
  for (const rule of plan.inline) {
    const re = new RegExp(rule.re.source, rule.re.flags)
    const single = new RegExp(rule.re.source, rule.re.flags.replace(/g/g, ''))
    for (let guard = 0; guard < 200; guard++) {
      const maskedNow = maskProtected(current)
      re.lastIndex = 0
      const m = re.exec(maskedNow.text)
      if (m === null || m[0].length === 0) break
      const seg = maskedNow.text.slice(m.index, m.index + m[0].length)
      const rebuilt = maskedNow.text.slice(0, m.index) + seg.replace(single, rule.use) + maskedNow.text.slice(m.index + m[0].length)
      const candidate = unmask(rebuilt, maskedNow.spans)
      if (candidate === current) break
      const to = typeof rule.use === 'function' ? rule.use(m[0]) : rule.use
      if (!apply(candidate, 'gpt-inline', lineOf(lineStarts(current), m.index), rule.why, m[0], to)) break
    }
  }

  for (let round = 0; round < 16; round++) {
    const next = planSafeEdits(current).framers[0]
    if (next === undefined) break
    const maskedNow = maskProtected(current)
    const at = maskedNow.text.indexOf(next.masked)
    if (at < 0) break
    const rebuilt = maskedNow.text.slice(0, at) + next.after + maskedNow.text.slice(at + next.masked.length)
    const candidate = unmask(rebuilt, maskedNow.spans)
    if (!apply(candidate, 'gpt-framer', lineOf(lineStarts(current), at), next.why, next.masked, next.after)) break
  }

  const after = gptSignature(current, {})
  return {
    ok: true,
    text: current,
    changed: current !== source,
    edits,
    skipped,
    scoreBefore: before.score,
    scoreAfter: after.score,
    delta: after.score - before.score,
    verdictBefore: before.verdict,
    verdictAfter: after.verdict,
    densityBefore: before.density,
    densityAfter: after.density,
    remaining: gptPrescribe(current, { limit: 6 }),
    note: edits.length === 0
      ? '没有可安全自动改的结构：剩下的三项排比、否定对比、分词拔高尾句需要人或云端改写。'
      : `本地拆掉 ${edits.length} 处 GPT 结构（跳过 ${skipped.length} 处可能伤及事实的），句式分 ${before.score} → ${after.score}。${after.score >= 40 ? `仍有 ${after.stats.hits} 处句式模板，需结构改写。` : ''}`,
  }
}

/* -------------------------------------------------------------------- helpers */

function detectLang(masked) {
  const cjk = (masked.match(/[\u3400-\u9fff]/g) ?? []).length
  const latin = (masked.match(/[A-Za-z]/g) ?? []).length
  if (cjk === 0 && latin === 0) return 'unknown'
  if (cjk === 0) return 'en'
  if (latin === 0) return 'zh'
  return latin >= cjk * 1.6 ? 'en' : latin <= cjk * 0.5 ? 'zh' : 'mixed'
}

function lineStarts(source) {
  const starts = [0]
  for (let i = 0; i < source.length; i++) if (source[i] === '\n') starts.push(i + 1)
  return starts
}
function lineOf(starts, offset) {
  let low = 0, high = starts.length - 1
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (starts[mid] <= offset) low = mid
    else high = mid - 1
  }
  return low + 1
}
function capitalise(sentence) {
  const t = String(sentence).replace(/^[\s,、：:；;]+/, '')
  if (/^[\u3400-\u9fff]/u.test(t)) return t
  return t.replace(/^[a-z]/, c => c.toUpperCase())
}
function clip(value, size = 110) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  return text.length > size ? `${text.slice(0, size)}…` : text
}
function round(v) { return Math.round(Number(v) * 100) / 100 }
function clamp(v) { return Math.max(0, Math.min(100, v)) }
function positive(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback
}

/* ------------------------------------------- guarded-repair helpers (deGpt) */

/** Sorted-joined multiset fingerprint of number or citation tokens. */
function multiset(values) {
  return [...values].sort().join('\u241F')
}

/** Flatten extractCitations' two lists into comparable marker strings. */
function citeKeys(text) {
  const found = extractCitations(text)
  return [...(found.brackets ?? []), ...(found.authorYear ?? [])]
}

/** Order-sensitive formula signature; a re-ordered span must be rejected. */
function fingerprintFormulas(source, format) {
  try {
    return extractFormulas(source, format).map(span => `${span.kind}:${String(span.raw ?? '').trim()}`).join('|')
  } catch {
    return ''
  }
}

/** Order-insensitive inventory of LaTeX commands; prose edits must never change it. */
function fingerprintCommands(source) {
  return (String(source).match(/\\[a-zA-Z]+\*?/g) ?? []).sort().join(',')
}

/** Refuse a candidate whose facts, formulas or locked phrases moved. */
function unsafe(candidate, base) {
  if (fingerprintFormulas(candidate, base.format) !== base.formulas) return '公式字节发生变化'
  if (fingerprintCommands(candidate) !== base.commands) return 'LaTeX 命令结构发生变化'
  if (multiset(extractNumbers(candidate)) !== base.numbers) return '数字集合发生变化'
  if (multiset(citeKeys(candidate)) !== base.cites) return '引文键发生变化'
  for (const phrase of base.locked) {
    if (!candidate.includes(phrase)) return `锁定短语丢失：${phrase}`
  }
  return undefined
}

/** Exposed so prompts.js and humanize.js share one authoritative tell list (marketing + academic). */
export const GPT_TELL_SUMMARY = ALL_TELLS.map(t => ({ id: t.id, label: t.label, lang: t.lang, family: t.family, why: t.why, move: t.move }))
export { EMDASH_RULE }
