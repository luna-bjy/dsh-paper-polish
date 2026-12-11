/**
 * Rule and vocabulary tables for the paper-polish plugin. Every entry is
 * literal data with a precompiled matcher, so scan results are reproducible and
 * the model never has to recall a checklist from memory.
 * @module
 */

/** One dictionary row: `[pattern, replacements, note]`. */
const row = (pattern, to, note = '', severity = 'medium') => ({ pattern, to, note, severity })

/* ---------------- English: AI-flavoured diction ---------------- */

export const EN_CLICHE = [
  row('\\bdelv(?:e|es|ed|ing)\\b', ['examine', 'study', 'analyse'], '填充式强调词，直接说做了什么'),
  row('\\bleverag(?:e|es|ed|ing)\\b', ['use', 'apply', 'employ'], '除非真的“杠杆式放大”，否则用 use'),
  row('\\bharness(?:ing|ed)?\\b', ['use', 'exploit', 'apply'], '流行语；方法部分用中性动词'),
  row('\\butiliz(?:e|es|ed|ation|ing)\\b', ['use', 'used'], 'use 即可'),
  row('\\butil(?:e|es|ed|isation)\\b', ['use'], '同上'),
  row('\\bseamless(?:ly)?\\b', ['direct', 'without extra steps'], '营销词'),
  row('\\brobust(?:ness)?\\b(?!\\s+(?:to|against))', ['reliable', 'stable', 'well-supported'], '除非定义了鲁棒性度量'),
  row('\\bcomprehensive(?:ly)?\\b', ['full', 'detailed', '(delete)'], '用范围与数量替代形容词'),
  row('\\bpivotal|\\bcrucial|\\bvital|\\bparamount\\b', ['important', 'necessary', 'key'], '强度词通胀'),
  row('\\bcornerstone|\\bbackbone of|\\bbedrock\\b', ['core', 'central component'], '隐喻堆叠'),
  row('\\blandscape\\b', ['field', 'setting', 'data'], '“研究版图”式套话'),
  row('\\bparadigm shift|\\brevolutioniz\\w*\\b', ['substantial change', '(delete)'], '除非论文被公认开创性'),
  row('\\brealm of\\b', ['field of', 'area of'], '套话'),
  row('\\btapestry\\b', ['mix', 'variety'], '比喻套话'),
  row('\\bmyriad|\\bcopious(?:ly)?\\b', ['many', 'numerous', '(state count)'], '数量应给数值'),
  row('\\bplay[s]? (?:a (?:crucial|vital|pivotal|key|important)) role\\b', ['is central to', 'contributes to', '(state how)'], '空转句式：改为具体机制'),
  row('\\bit is (?:worth noting|important to note|noteworthy) that\\b', ['(delete the clause)'], '删除引导语，直接陈述'),
  row('\\bit should be (?:noted|mentioned|observed) that\\b', ['(delete)'], '同上'),
  row('\\bin today[’\']s (?:world|era|society|landscape)\\b', ['(delete)', 'since YEAR'], '泛化开场'),
  row('\\bwith the rapid development of\\b', ['since YEAR', '(delete)'], '中式英语开场套话'),
  row('\\bit goes without saying\\b', ['(delete)'], '断言无据'),
  row('\\ba testament to\\b', ['shows', 'indicates'], '结论拔高套话'),
  row('\\bunderscor(?:e|es|ed|ing)|\\bpave[sd]? the way\\b', ['show', 'suggest', 'enable'], '结果部分避免解读性动词'),
  row('\\belucidat(?:e|es|ed|ing)\\b', ['explain', 'clarify'], '故作高深'),
  row('\\bfacilitat(?:e|es|ed|ion|ing)\\b', ['enable', 'help', 'support'], '除非真的降低难度'),
  row('\\benabl(?:e|es|ed|ing) .{0,30}\\bsuccessfully\\b', ['(drop successfully)'], 'enabled 已含结果'),
  row('\\bin order to\\b', ['to'], '冗长'),
  row('\\bdue to the fact that\\b', ['because', 'since'], '冗长'),
  row('\\bin light of the fact that\\b', ['because', 'given'], '冗长'),
  row('\\bfor the purpose of\\b', ['to'], '冗长'),
  row('\\bwith regard to|in terms of\\b', ['for', 'on', '(rephrase)'], '“就……而言”式填充'),
  row('\\bnovel(?:y)?\\b', ['new', '(name what is new)'], 'novel 需要具体支撑'),
  row('\\b(?:groundbreaking|cutting-edge|state-of-the-art)\\b', ['recent', 'best reported', '(cite baseline)'], '主张强度需数据'),
  row('\\bholistic\\b', ['integrated', 'end-to-end', '(specify coverage)'], '模糊'),
  row('\\bseamless(?:ly)? integrate|\\bfurther more\\b', ['integrate directly', 'moreover'], '营销词'),
  row('\\bnotable(?:ly)?\\b', ['substantial', '(give the number)'], '强度词需量化'),
  row('\\bsignificant(?:ly)?\\b(?!\\s+(?:at|of|,\\s*p\\s*[<=]))', ['(give estimate ± CI, or drop)'], '未附统计检验时不算“显著”'),
  row('\\bsubstantial(?:ly)?\\b(?!\\s+(?:of|in)\\s+\\d)', ['(give the number)', 'large'], '同上'),
  row('\\bfirstly,|secondly,|lastly,', ['first,', 'second,', 'finally,'], '叙述序列直接用 first/next'),
  row('\\bin conclusion,\\b|\\bto sum up\\b|\\bsummarizing\\b', ['(delete)', 'Overall,'], '结论标记可省'),
  row('\\bthese findings highlight\\b', ['these results show', 'we observed'], 'highlight 过度解读'),
  row('\\bholds promise|promise[sd]? to\\b', ['may support', '(state the evidence)'], '展望套话'),
  row('\\bfoster(?:ing|ed)?\\b', ['promote', 'increase'], '抽象动词'),
  row('\\bcater to\\b', ['serve', 'address'], '口语'),
  row('\\bmore and more|an increasing number of\\b', ['\\d+', 'growing (with citation)'], '给数量或引文'),
  row('\\bvarious|\\bnumerous\\b(?!\\s+\\w+\\s+\\d)', ['(name them)', '\\d'], '避免“各种”而不列举'),
  row('\\bcomprehensive(?:ly)? (?:analy[sz]ed|reviewed)\\b', ['reviewed \\d+ studies'], '范围要具体'),
]

/* ---------------- English: colloquial and weak syntax ---------------- */

export const EN_COLLOQUIAL = [
  row('\\bget(?:s|ting)?\\b(?! access to data)', ['obtain', 'receive', 'reach'], '口语动词'),
  row('\\bgot\\b', ['obtained', 'achieved'], '口语'),
  row('\\bthing(?:s)?\\b', ['factor', 'component', 'variable', '(name it)'], '指代不清'),
  row('\\bstuff\\b', ['material', 'data', 'content'], '口语'),
  row('\\ba lot of|lots of\\b', ['many', 'substantial', '(give count)'], '口语'),
  row('\\bkind of|sort of\\b', ['somewhat', '(quantify)'], '口语'),
  row('\\bbig\\b', ['large', 'substantial', 'major'], '口语'),
  row('\\bhuge\\b', ['large', '(give magnitude)'], '口语'),
  row('\\bfigured? out\\b', ['determined', 'derived'], '短语动词'),
  row('\\blook(?:s|ed|ing)? into\\b', ['examined', 'investigated'], '短语动词'),
  row('\\bcame? up with\\b', ['proposed', 'developed'], '短语动词'),
  row('\\bput together\\b', ['assembled', 'constructed'], '短语动词'),
  row('\\bfinds? out\\b', ['detects', 'reports'], '口语'),
]

export const EN_WEAK = [
  row('\\bmake(?:s|d)? (?:an? )?(?:improvement|improvements)\\b', ['improve'], '名词化'),
  row('\\bmake(?:s|d)? (?:a|the) decision\\b', ['decided'], '名词化'),
  row('\\bmake(?:s|d)? use of\\b', ['use'], '名词化'),
  row('\\bperform(?:s|ed)? an? analysis of\\b', ['analysed'], '名词化'),
  row('\\bconduct(?:s|ed)? a study (?:of|on)\\b', ['studied'], '名词化'),
  row('\\bgive(?:s|d)? consideration to\\b', ['considered'], '名词化'),
  row('\\bprovide(?:s|d)? (?:assistance|support) to\\b', ['helped', 'supported'], '名词化'),
  row('\\bcarry out|carried out\\b', ['performed', 'executed'], '短语动词'),
  row('\\btake[s|d]? into account\\b', ['accounted for', 'included'], '冗长'),
  row('\\bis able to|was able to\\b', ['can', 'could'], '冗长'),
  row('\\bhas the ability to\\b', ['can'], '冗长'),
  row('\\bthere (?:is|are) (?:a|an|some)? ?\\w+ that\\b', ['(recast with an active subject)'], '存在句式削弱主谓'),
  row('\\bit is (?:possible|likely) to\\b', ['can', 'may'], '冗长'),
  row('\\bon the basis of\\b', ['using', 'from'], '冗长'),
  row('\\bby means of\\b', ['using', 'with'], '冗长'),
  row('\\bhave been shown to\\b', ['show'], '被动堆叠'),
]

export const EN_HEDGES = [
  row('\\bmay possibly could\\b', ['may'], '重复对冲'),
  row('\\bsuggests? that .{0,60}\\bprove[sd]?\\b', ['(drop prove after suggest)'], '对冲与断言冲突'),
  row('\\bwe believe that\\b', ['we propose', 'our data indicate'], '无据信念'),
  row('\\bit seems that\\b', ['we observed', '(give evidence)'], '模糊'),
  row('\\bto some extent\\b', ['(quantify)', 'partially'], '模糊'),
  row('\\brelatively|comparatively\\b', ['(give the reference value)'], '缺少比较对象'),
  row('\\bsomewhat\\b', ['(quantify)'], '模糊'),
  row('\\bquite\\b', ['(quantify)', 'substantially'], '模糊'),
]

export const EN_VAGUE = [
  row('\\brecent(?:ly)? studies|previous work\\b(?!\\s*\\[|,? \\(?\\d{4})', ['(add citation)'], '指代需可核验'),
  row('\\bmany researchers\\b', ['(cite)'], '无主体'),
  row('\\bhigh(?:ly)? effective\\b(?!\\s+(?:at|in)\\s+\\d)', ['effective (give metric)'], '缺度量'),
  row('\\bgood performance\\b', ['\\d+\\s\\w+ accuracy', 'best reported (with table)'], '缺指标'),
  row('\\bspeed up|faster\\b(?!\\s+than|\\s+\\d)', ['(give speedup factor)'], '缺对比值'),
  row('\\blow cost|cheap(?:er)?\\b', ['(give cost or unit price)'], '缺数值'),
  row('\\bsignificant improvement\\b(?! of \\d)', ['improved X by \\d\\s%'], '缺幅度'),
]

export const EN_CONNECTIVES = {
  contrast: ['however', 'nevertheless', 'by contrast', 'whereas', 'although', 'even so'],
  addition: ['in addition', 'moreover', 'furthermore', 'also', 'besides'],
  cause: ['because', 'since', 'owing to', 'as a result of', 'given that'],
  result: ['therefore', 'thus', 'hence', 'accordingly', 'as a consequence'],
  concession: ['although', 'while', 'despite', 'notwithstanding', 'admittedly'],
  sequence: ['first', 'next', 'then', 'subsequently', 'finally'],
  purpose: ['to', 'so that', 'so as to', 'in order that'],
  condition: ['if', 'provided that', 'unless', 'when', 'whenever'],
  example: ['for example', 'for instance', 'such as', 'including', 'namely'],
  summary: ['overall', 'in summary', 'taken together', 'these results indicate'],
}

/* ---------------- Chinese: AI 味与口语 ---------------- */

export const ZH_CLICHE = [
  row('随着.{0,18}(?:的)?(?:不断)?(?:发展|进步|普及|深入)', ['(删除或改为具体时间/事件)'], '中式开场模板'),
  row('值(?:得|的)注意(?:的|性是|的是)', ['(删除)'], '引导语空洞'),
  row('众所周知', ['(给出来源或删除)'], '需证据支撑'),
  row('(?:综|总)而上之|综上所述|由此可[见知]', ['(删除)', '本文结论为'], '段末套话'),
  row('不难发现|显而易[见]|显然', ['(给出依据)'], '跳过论证'),
  row('具有重要意义|具有重要的(?:理论|实际)意义|意义(?:重大|深远)', ['(写明具体用途或收益)'], '空转评价'),
  row('奠定(?:了)?(?:坚实|良好|重要)?(?:的)?基础', ['(写明为哪个后续工作提供什么)'], '展望套话'),
  row('显著(?:的)?(?:提升|提高|改善|增强|优化|增长)', ['提高 X（给数值）', '(删除强度词)'], '“显著”需附数据或统计检验'),
  row('提供了(?:有力的|重要的|坚实的)?(?:支撑|保障|参考)', ['(写明支撑了什么指标)'], '空转'),
  row('(?:充分|有效|大幅|极大)(?:地)?(?:提升|提高|改善|增强|优化)', ['(给出数值与基线)'], '程度词缺量化'),
  row('日益(?:增长|增加|突出|重要)|愈发', ['(给数值或引文)'], '趋势需数据'),
  row('(?:赋能|抓手|闭环|生态|底座|顶层设计)', ['(改为具体机制名)'], '行业黑话'),
  row('深度(?:融合|结合|耦合|挖掘)', ['(写明融合方式)'], '模糊'),
  row('多(?:维度|角度)|全方位|立体化', ['(列出维度)'], '未列举即模糊'),
  row('(?:某|这)些(?:结果|数据|现象)(?:表明|说明|揭示)', ['结果为 X 时……（给条件）'], '需要具体所指'),
  row('取(?:得)?了(?:良好|显著|优异|理想)(?:的)?(?:效果|结果|表现)', ['(给指标数值)'], '缺量化'),
  row('(?:能够|可以)(?:较好|良好|有效)地', ['(给出幅度)'], '缺量化'),
  row('(?:进一步)?(?:完)?(?:善|优化)(?:了)?(?:体系|机制|流程)', ['(写明改动项)'], '流程黑话'),
  row('(?:达到|处于)(?:国内|国际)(?:领先|先进)水平', ['(删除或给对比表)'], '主张需外部对比'),
  row('(?:本|该)(?:研究|工作)(?:首次|创造性)地', ['(说明差异点即可)'], '优先权主张要谨慎'),
  row('在一定程度上', ['(量化)', '部分地'], '模糊'),
  row('(?:效果)?(?:较为|比较)(?:理想|明显|突出)', ['(给指标)'], '缺量化'),
  row('(?:广泛|大量)(?:应用于|关注|研究)', ['(给范围或引用)'], '无边界'),
  row('(?:存在|面临)(?:较大|严重)?(?:问题|挑战|瓶颈)', ['(点名问题)'], '未具体化'),
  row('(?:具有)?较(?:强|高|好)的(?:鲁棒性|泛化能力|稳定性)', ['(给测试集与数值)'], '缺指标'),
  row('(?:显著|明显)(?:优于|低于|高于)', ['优于基线 \\d+ \\unit (p=…)'], '缺对比值与检验'),
]

export const ZH_COLLOQUIAL = [
  row('(?:搞|弄|整)(?:一下|定|好|出)', ['制备', '构建', '得到'], '口语'),
  row('咱们|我们(?:觉得|认为|看)', ['本文', '我们认为(附依据)'], '口语'),
  row('挺(?:好|多|大|高)|特别(?:好|多)|超级', ['较为理想', '显著(附数值)'], '口语程度词'),
  row('说白了|换句话说', ['即', '也即'], '口语'),
  row('拿.{0,8}来说|举个例子来说', ['例如', '以 X 为例'], '口语'),
  row('差不多|大概(?:其|)?', ['约 \\d+（附误差）', '接近'], '模糊'),
  row('一大堆|一揽子|好些', ['大量（附计数）', '若干（列举）'], '口语'),
  row('(?:很|非常)难', ['难以（说明难点）'], '口语'),
  row('用到了|用了一下', ['采用', '使用'], '口语'),
  row('看看|试着', ['考察', '尝试'], '口语'),
  row('结果是.{0,4}的$', ['实验结果为……'], '口语句式'),
  row('把(?:它|这)?', ['将该……', '(改为主谓完整句)'], '把字句口语化'),
  row('因为.{0,20}所以', ['由于……因此……', '……，因此……'], '因果口语'),
  row('这个|那个', ['该', '所述'], '指示词口语'),
]

export const ZH_WEAK = [
  row('对.{0,18}进行(?:了)?(?:分析|研究|探讨|讨论)', ['分析 X', '研究 X'], '名词化（“对…进行”）'),
  row('进行(?:了)?(?:计算|实验|测试|验证|评估)', ['计算', '实验验证', '评估'], '名词化'),
  row('作(?:了)?(?:出|出)?(?:贡献|改进|优化)', ['改进了', '贡献为'], '名词化'),
  row('给予(?:了)?(?:支持|关注|重视)', ['支持', '关注'], '名词化'),
  row('(?:在)?(?:基础)?上(?:开展|进行)', ['采用', '基于'], '冗长'),
  row('(?:通|通)过(?:使用|采用|运(?:用|行))', ['采用', '使用'], '重复介词'),
  row('为了(?:能够)?', ['为', '以便'], '冗长'),
  row('(?:本|该)文(?:认为|提出)(?:了)?', ['提出', '本文提出'], '保留一处即可'),
  row('(?:可|能够)(?:以)?(?:实现|达到)', ['得到', '达到'], '实现体冗余'),
  row('具有(?:一定)?(?:的)?(?:优势|优点)', ['优于 X（附对比）'], '未列举优势'),
]

export const ZH_CONNECTIVES = {
  递进: ['此外', '并且', '同时', '进一步'],
  转折: ['然而', '但', '不过', '尽管如此'],
  因果: ['由于', '因此', '因而', '可见'],
  条件: ['若', '只要', '仅当', '在……条件下'],
  顺序: ['首先', '其次', '随后', '最后'],
  举例: ['例如', '如', '以……为例', '具体地'],
  目的: ['为', '以便', '从而'],
  总结: ['总体来看', '结果表明', '综合上述', '本文结论'],
}

/** Terms that drift between two spellings inside one manuscript. */
export const VARIANT_GROUPS = [
  ['dataset', 'data set'], ['pre-process', 'preprocess'], ['online learning', 'online-learning'],
  ['state of the art', 'state-of-the-art', 'SOTA'], ['real time', 'real-time', 'realtime'],
  ['e.g.', 'for example'], ['i.e.', 'that is'], ['towards', 'toward'], ['analyse', 'analyze'],
  ['behaviour', 'behavior'], ['model', '网络模型', '模型'], ['accuracy', '准确率', '准确度'],
  ['precision', '精确率', '精密度'], ['recall', '召回率', '查全率'], ['robustness', '鲁棒性', '稳健性'],
  ['threshold', '阈值', '门限'], ['baseline', '基线方法', '基准'], ['ablation', '消融实验', '消融'],
  ['pipeline', '流程', '管线'], ['framework', '框架', '架构'], ['latency', '时延', '延迟'],
  ['throughput', '吞吐量', '通量'], ['sample', '样本', '样例'], ['feature', '特征', '特性'],
]

/**
 * Format rules. `scope` limits a rule to the language that dominates the span,
 * so a Chinese sentence ending in 。 after a Latin acronym is not flagged.
 */
export const FORMAT_RULES = [
  { id: 'ascii_in_cjk', scope: 'zh', note: '中文句中的半角逗号/句号', pattern: /[\u4e00-\u9fff][,.](?=[\u4e00-\u9fff])/g, fix: '改为全角，或全文统一半角' },
  { id: 'cjk_in_ascii', scope: 'en', note: '英文句中的全角标点', pattern: /[A-Za-z]{2}\s*[，。；：？！]/g, fix: '英文段落使用半角标点' },
  { id: 'space_before_unit', scope: 'any', note: '数字与 SI 单位粘连', pattern: /\d(?:kg|mg|mL|mm|nm|μm|µm|Hz|GHz|kW|mol|mM|μM|nM)(?![A-Za-z])/g, fix: '数字与单位间加空格（% 除外）' },
  { id: 'space_before_percent', scope: 'any', note: '数字与 % 之间有空格', pattern: /\d\s+%/g, fix: '写作 12%' },
  { id: 'double_space', scope: 'any', note: '连续多个空格', pattern: /\S {2,}\S/g, fix: '压缩为单空格' },
  { id: 'straight_quote', scope: 'any', note: '直引号混排', pattern: /"[^"\n]{2,80}"/g, fix: '统一为排版引号 “ ” 或全部直引号' },
  { id: 'hyphen_range', scope: 'any', note: '数值区间用连字符', pattern: /\b\d+\s?-\s?\d+\b/g, fix: '区间用 en dash：12–18' },
  { id: 'mixed_mu', scope: 'any', note: 'µ 与 μ 混用', pattern: /µm|μm/g, fix: '全文统一为 μm', needsVariety: true },
  { id: 'stacked_punct', scope: 'any', note: '标点叠用或括号内空成分', pattern: /[，、；]\s*[。！？]|（[^（）]{0,30}[，,]\s*）/g, fix: '删除多余标点，补齐括号内容' },
  { id: 'citation_glue', scope: 'any', note: '引用标记与正文粘连', pattern: /\][A-Za-z\u4e00-\u9fff]/g, fix: '标记后留空格，或把它移到句点前' },
]

/** Passive-voice detector for English sentences. */
export const PASSIVE = /\b(?:is|are|was|were|be|been|being)\s+(?:\w+ly\s+)?([a-z]+(?:ed|en|wn|ne|de|it|ut|ilt|own|ung))\b/gi

/** Sentence-opening token collection. */
export const OPENER_LENGTH = 3

/** Weight per severity when computing the heuristic quality score. */
export const SEVERITY_WEIGHT = { high: 6, medium: 2, low: 1 }

/** English word forms counted as function words for rhythm checks. */
export const STOPWORDS = new Set(['the', 'a', 'an', 'of', 'and', 'to', 'in', 'is', 'are', 'was', 'were', 'for', 'on', 'with', 'that', 'this', 'it', 'as', 'by', 'be', 'or', 'from', 'we', 'our'])
