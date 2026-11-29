/**
 * ielts.js — 评分标准与提示词内核
 *
 * 评分标准出处：IELTS Writing Band Descriptors (public version)
 *   Task 1: Task Achievement / Coherence and Cohesion / Lexical Resource / Grammatical Range and Accuracy
 *   Task 2: Task Response  / Coherence and Cohesion / Lexical Resource / Grammatical Range and Accuracy
 * 英文为官方公开版原文的节选（保留关键措辞），中文为对照释义，非官方译文。
 *
 * 设计原则（来自 AES 研究）：
 *   1. 把开放打分化成「对照档位描述做匹配」——档位表越具体，评分一致性越高。
 *   2. 先写证据再给分（evidence-before-score），比先给分再解释可靠 15-25%。
 *   3. 引用必须是原文逐字子串，避免模型编造不存在的错误。
 */

export const CRITERIA = {
  TR: { id: 'TR', en: 'Task Response', cn: '任务回应', short: 'TR' },
  TA: { id: 'TA', en: 'Task Achievement', cn: '任务完成', short: 'TA' },
  CC: { id: 'CC', en: 'Coherence and Cohesion', cn: '连贯与衔接', short: 'CC' },
  LR: { id: 'LR', en: 'Lexical Resource', cn: '词汇资源', short: 'LR' },
  GRA: { id: 'GRA', en: 'Grammatical Range and Accuracy', cn: '语法多样性与准确性', short: 'GRA' },
};

const CC_DESC = [
  ['9', 'uses cohesion in such a way that it attracts no attention; skilfully manages paragraphing',
    '衔接不露痕迹；分段技巧纯熟。'],
  ['8', 'sequences information and ideas logically; manages all aspects of cohesion well; uses paragraphing sufficiently and appropriately',
    '信息与观点按逻辑排序；各方面衔接处理得当；分段充分且合理。'],
  ['7', 'logically organises information and ideas; there is clear progression throughout; uses a range of cohesive devices appropriately although there may be some under-/over-use; presents a clear central topic within each paragraph',
    '逻辑组织清晰、全文推进明确；衔接手段有一定变化，但可能用少或滥用；每段有明确主题。'],
  ['6', 'arranges information and ideas coherently and there is a clear overall progression; uses cohesive devices effectively, but cohesion within and/or between sentences may be faulty or mechanical; may not always use referencing clearly or appropriately; uses paragraphing, but not always logically',
    '整体连贯、有推进；衔接手段用得有效但常显机械；指代有时不清；分段存在但不总合理。'],
  ['5', 'presents information with some organisation but there may be a lack of overall progression; makes inadequate, inaccurate or over-use of cohesive devices; may be repetitive because of lack of referencing and substitution; may not write in paragraphs, or paragraphing may be inadequate',
    '有一定组织但整体推进不足；衔接手段不足、不准或过度；因缺少指代替换而重复；可能不分段或分段不当。'],
  ['4', 'presents information and ideas but these are not arranged coherently and there is no clear progression; uses some basic cohesive devices but these may be inaccurate or repetitive; may not write in paragraphs or their use may be confusing',
    '信息未连贯排列、没有明确推进；仅有基础衔接词且可能不准或重复；可能不分段。'],
];

const LR_DESC = [
  ['9', 'uses a wide range of vocabulary with very natural and sophisticated control of lexical features; rare minor errors occur only as "slips"',
    '词汇量大，掌控自然精妙；偶有失误也只是口误式笔误。'],
  ['8', 'uses a wide range of vocabulary fluently and flexibly to convey precise meanings; skilfully uses uncommon lexical items but there may be occasional inaccuracies in word choice and collocation; produces rare errors in spelling and/or word formation',
    '词汇量大且灵活达意；能熟练使用不常见词汇，偶尔在选词与搭配上不准；拼写/构词错误极少。'],
  ['7', 'uses a sufficient range of vocabulary to allow some flexibility and precision; uses less common lexical items with some awareness of style and collocation; may produce occasional errors in word choice, spelling and/or word formation',
    '词汇量足以支撑一定的灵活与准确；使用较不常见词汇，对语体与搭配有一定意识；偶有选词、拼写、构词错误。'],
  ['6', 'uses an adequate range of vocabulary for the task; attempts to use less common vocabulary but with some inaccuracy; makes some errors in spelling and/or word formation, but they do not impede communication',
    '词汇量够用；尝试使用不常见词汇但不够准确；有一些拼写/构词错误但不妨碍理解。'],
  ['5', 'uses a limited range of vocabulary, but this is minimally adequate for the task; may make noticeable errors in spelling and/or word formation that may cause some difficulty for the reader',
    '词汇有限，勉强够用；拼写/构词错误明显，给读者造成困难。'],
  ['4', 'uses only basic vocabulary which may be used repetitively or which may be inappropriate for the task; has limited control of word formation and/or spelling; errors may cause strain for the reader',
    '只有基础词汇且常常重复或用错；构词与拼写掌控有限，读者费力。'],
];

const GRA_DESC = [
  ['9', 'uses a wide range of structures with full flexibility and accuracy; rare minor errors occur only as "slips"',
    '句式丰富，灵活准确；偶有失误也只是口误式笔误。'],
  ['8', 'uses a wide range of structures; the majority of sentences are error-free; makes only very occasional errors or inappropriacies',
    '句式丰富；多数句子无误；极少错误或不当。'],
  ['7', 'uses a variety of complex structures; produces frequent error-free sentences; has good control of grammar and punctuation but may make a few errors',
    '能使用多种复杂句式；经常出现完全无误的句子；语法与标点掌控良好，但仍有少数错误。'],
  ['6', 'uses a mix of simple and complex sentence forms; makes some errors in grammar and punctuation but they rarely reduce communication',
    '简单句与复杂句混用；语法与标点有一些错误，但很少影响理解。'],
  ['5', 'uses only a limited range of structures; attempts complex sentences but these tend to be less accurate than simple sentences; may make frequent grammatical errors and punctuation may be faulty; errors can cause some difficulty for the reader',
    '句式有限；尝试复杂句但准确度低于简单句；语法错误较多、标点有问题，理解受阻。'],
  ['4', 'uses only a very limited range of structures with only rare use of subordinate clauses; some structures are accurate but errors predominate, and punctuation is often faulty',
    '句式极为有限，很少用从句；少数结构正确但错误占主导，标点常出错。'],
];

const TA_DESC = [
  ['9', 'fully satisfies all the requirements of the task; clearly presents a fully developed response',
    '完全满足任务要求；给出充分展开的回应。'],
  ['8', 'covers all requirements of the task sufficiently; presents, highlights and illustrates key features/bullet points clearly and appropriately',
    '充分覆盖任务各项要求；清晰恰当地呈现、突出并说明关键特征/要点。'],
  ['7', 'covers the requirements of the task; presents a clear overview of main trends, differences or stages; clearly presents and highlights key features/bullet points but could be more fully extended',
    '覆盖任务要求；给出关于主要趋势、差异或阶段的清晰概述；突出关键特征/要点，但展开可以更充分。'],
  ['6', 'addresses the requirements of the task; presents an overview with information appropriately selected; presents and adequately highlights key features/bullet points but details may be irrelevant, inappropriate or inaccurate',
    '回应了任务要求；给出概述且信息选择基本得当；突出关键特征/要点，但细节可能不相关、不恰当或不准确。'],
  ['5', 'generally addresses the task; the format may be inappropriate in places; recounts detail mechanically with no clear overview; there may be no data to support the description; presents, but inadequately covers, key features/bullet points; there may be a tendency to focus on details',
    '大体回应任务但格式有时不当；机械罗列细节、缺少清晰概述；可能没有数据支撑描述；提到关键特征但覆盖不足；容易纠缠细节。'],
  ['4', 'attempts to address the task but does not cover all key features/bullet points; the format may be inappropriate; fails to clearly explain the key features; may confuse key features/bullet points with detail; parts may be unclear, irrelevant, repetitive or inaccurate',
    '尝试回应但未覆盖全部关键特征；格式可能不当；未能清楚解释关键特征；把关键特征与细节混为一谈；部分内容不清、无关、重复或不准确。'],
];

const TR_DESC = [
  ['9', 'fully addresses all parts of the task; presents a fully developed position in answer to the question with relevant, fully extended and well supported ideas',
    '完整回应任务所有部分；针对问题给出充分展开的立场，论点相关、扩展充分、论据有力。'],
  ['8', 'sufficiently addresses all parts of the task; presents a well-developed response to the question with relevant, extended and supported ideas',
    '充分回应任务所有部分；对问题给出发展良好的回应，论点相关、有扩展、有支撑。'],
  ['7', 'addresses all parts of the task; presents a clear position throughout the response; presents, extends and supports main ideas, but there may be a tendency to over-generalise and/or supporting ideas may lack focus',
    '回应任务所有部分；全文立场清晰；主要论点有展开与支撑，但可能过于概括、支撑论点不够聚焦。'],
  ['6', 'addresses all parts of the task although some parts may be more fully covered than others; presents a relevant position although the conclusions may become unclear or repetitive; presents relevant main ideas but some may be inadequately developed or unclear',
    '回应任务所有部分，但各部分覆盖不均；立场相关，但结论可能变得不清或重复；主要论点相关，但有些展开不足或不清。'],
  ['5', 'addresses the task only partially; the format may be inappropriate in places; expresses a position but the development is not always clear and there may be no conclusions drawn; presents some main ideas but these are limited and not sufficiently developed; there may be irrelevant detail',
    '只部分回应任务；格式有时不当；表达了立场但发展不总清晰、可能没有结论；提出了一些主要论点但有限、展开不足；可能有无关细节。'],
  ['4', 'responds to the task only in a minimal way or the answer is tangential; the format may be inappropriate; presents a position but this is unclear; presents some main ideas but these are difficult to identify and may be repetitive, irrelevant or not well supported',
    '仅最低限度回应，或答案偏题；格式可能不当；有立场但不清晰；主要论点难以识别，可能重复、无关或缺乏支撑。'],
];

/** 某种任务类型下的四条评分维度 */
export function criteriaFor(task) {
  return task === 1
    ? [CRITERIA.TA, CRITERIA.CC, CRITERIA.LR, CRITERIA.GRA]
    : [CRITERIA.TR, CRITERIA.CC, CRITERIA.LR, CRITERIA.GRA];
}

function descTableRows(rows) {
  return rows.map(([band, en, cn]) =>
    `Band ${band}\n  EN: ${en}\n  CN: ${cn}`
  ).join('\n\n');
}

/** 取某条维度的档位表文本 */
export function rubricText(task, criterionId) {
  if (criterionId === 'CC') return descTableRows(CC_DESC);
  if (criterionId === 'LR') return descTableRows(LR_DESC);
  if (criterionId === 'GRA') return descTableRows(GRA_DESC);
  if (criterionId === 'TA') return descTableRows(TA_DESC);
  if (criterionId === 'TR') return descTableRows(TR_DESC);
  return '';
}

/* ------------------------------------------------------------------ */
/* Task 1 题型判定 —— 不同类型考官的关注点不同                          */
/* ------------------------------------------------------------------ */

export const T1_TYPES = {
  trend: {
    label: '趋势图（线图/柱图）',
    focus: 'overview 必须点出主要趋势（上升/下降/波动/稳定）与最值；数据要分组对比，不要逐条罗列；时态按年份处理（过去用过去时，future 用将来）。',
  },
  proportion: {
    label: '占比图（饼图/百分比）',
    focus: 'overview 要点出最大/最小份额与整体结构变化；比较用 proportion/percentage/share，避免绝对值表述错位。',
  },
  table: {
    label: '表格',
    focus: 'overview 要点出跨行跨列的共同特征；挑选最有对比价值的几组数据，其余合并概括。',
  },
  process: {
    label: '流程图',
    focus: 'overview 要点出流程的起点终点与阶段数；必须用被动语态 + 顺序标记（first, subsequently, once…）；不要写数据趋势。',
  },
  map: {
    label: '地图',
    focus: 'overview 要点出总体变化方向（如农田变住宅）；必须用方位词（north of / adjacent to / on the site of）与变化动词（demolished, converted into, extended）。',
  },
  mixed: {
    label: '组合图（两图）',
    focus: '两个图都要覆盖，且必须写出两图之间的关联；overview 要同时概括两组信息。',
  },
};

/** 极轻量的题型启发式判断（只在用户没指定时用） */
export function guessT1Type(topic) {
  const t = (topic || '').toLowerCase();
  if (/process|stage|step|how .* (is|are) (made|produced|recycled)|流程图/.test(t)) return 'process';
  if (/map|plan|layout|site|island|town of|village of|地图/.test(t)) return 'map';
  if (/pie chart|proportion|percentage|share|饼图/.test(t)) return 'proportion';
  if (/table|表格/.test(t)) return 'table';
  if (/two (charts|graphs)|and the (chart|graph|table)|combination|组合/.test(t)) return 'mixed';
  return 'trend';
}

/** Task 2 题型判定 */
export function guessT2Type(topic) {
  const t = (topic || '').toLowerCase();
  if (/discuss both views|both sides|discuss both/.test(t)) return 'discussion';
  if (/to what extent|do you agree|agree or disagree|agree or disagree/.test(t)) return 'opinion';
  if (/advantages? (and|or) disadvantages?|benefits? (and|or) drawbacks?|positive or negative/.test(t)) return 'advdis';
  if (/what are the (causes|reasons)|why is this|what problems|solutions?|measures?/.test(t)) return 'problem';
  if (/two-part|two questions|question 1|first question/.test(t)) return 'twopart';
  return 'opinion';
}

export const T2_TYPES = {
  opinion: { label: '观点类（agree/disagree）', focus: '必须从头到尾保持同一立场，不要中途模棱两可；结论必须重申立场。' },
  discussion: { label: '讨论类（discuss both views）', focus: '两个观点都要充分展开，且必须给出自己的立场；不能只描述两方就结束。' },
  advdis: { label: '利弊类', focus: '利弊必须与题目问法对应——问"是否利大于弊"就必须给判断，不能只列清单。' },
  problem: { label: '问题解决类', focus: '原因/问题与解决方案要一一对应；方案必须具体可执行，不能停在"政府应该重视"。' },
  twopart: { label: '两问类', focus: '两个问句都要明确回答，且各有独立段落；漏答一问是致命伤。' },
};

/* ------------------------------------------------------------------ */
/* 提示词构建                                                          */
/* ------------------------------------------------------------------ */

export const SYSTEM_EXAMINER = `You are a certified IELTS Writing examiner who has marked thousands of scripts. You are known for being strict and evidence-driven, not encouraging.

Non-negotiable rules:
1. Score ONLY against the official public band descriptors supplied in the user message. Do not invent criteria or use CEFR.
2. Bands are whole or half bands only: 4, 4.5, 5, 5.5, 6, 6.5, 7, 7.5, 8, 8.5, 9. Never output 6.3 or "around 6.5".
3. Evidence discipline: every string in an "evidence" array MUST be copied verbatim from the candidate's essay — a contiguous substring, same spelling and punctuation, no ellipsis, no paraphrase, no invented sentences. If you cannot find a literal quote, do not claim the point.
4. Reason before scoring: fill "analysis" first, then choose "band". A band is justified only if the essay shows the positive features of that band; the presence of lower-band negative features caps it.
5. Do not inflate. Real candidate essays cluster at 5.5–6.5. Award 7+ only when the specific band-7 features are demonstrably present and you can quote them.
6. Under-length essays (Task 1 < 150 words, Task 2 < 250 words) are penalised in the task criterion — state this explicitly in that criterion's analysis.
7. Output raw JSON only. No markdown fences, no commentary before or after.`;

export const SYSTEM_COACH = `You are an IELTS writing coach. You rewrite and design practice, you do not re-score.
Rules:
- Preserve the candidate's own ideas, examples and argument order. Improve expression and structure, do not replace the essay with a generic model answer on the same topic.
- Every change you make must be traceable to one of the diagnosed issues.
- Output raw JSON only. No markdown fences.`;

function jsonSchemaFor(task, criteria) {
  const ids = criteria.map(c => c.id);
  return `{
  "meta": {"task": ${task}, "prompt_type": "<string: the sub-type you detected>", "position_stated": <true|false>},
  "criteria": {
${ids.map(id => `    "${id}": {
      "analysis": "<3-5 sentences: which band features ARE present, which are ABSENT, and why the band is not higher>",
      "evidence_strong": [{"quote": "<verbatim>", "why": "<what band feature this demonstrates>"}],
      "evidence_weak": [{"quote": "<verbatim>", "why": "<what band feature this violates>"}],
      "band": <number>
    }`).join(',\n')}
  },
  "next_band_gap": "<for each criterion, one concrete observable thing missing to reach the next half band; Chinese>",
  "strengths": ["<Chinese, 2-3 items, each must point at a quoted feature>"],
  "summary_cn": "<Chinese, 3-4 sentences, direct diagnosis of the single biggest score blocker>",
  "issues": [
    {
      "quote": "<verbatim substring of the essay, one sentence or clause>",
      "type": "grammar|word_choice|collocation|cohesion|task|spelling",
      "criterion": "${ids[0]}|${ids[1]}|${ids[2]}|${ids[3]}",
      "correction": "<the corrected version of that quote>",
      "explain_cn": "<Chinese, why it is wrong and the rule behind it>",
      "severity": "high|medium|low"
    }
  ],
  "lexical_upgrades": [
    {"original": "<verbatim phrase from essay>", "upgrade": "<better phrase>", "cn": "<Chinese gloss>", "why_cn": "<why the upgrade raises the band>"}
  ]
}`;
}

export function buildScoringMessages({ task, topic, essay, wordCount, targetBand, t1Type, t2Type, criterionFilter }) {
  const criteria = criterionFilter
    ? criteriaFor(task).filter(c => c.id === criterionFilter)
    : criteriaFor(task);

  const rubricBlocks = criteria.map(c =>
    `### ${c.id} — ${c.en} (${c.cn})\n${rubricText(task, c.id)}`
  ).join('\n\n');

  const lengthRule = task === 1 ? 150 : 250;
  const typeNote = task === 1
    ? `Detected Task 1 sub-type: ${T1_TYPES[t1Type]?.label || t1Type}. Examiner focus for this sub-type: ${T1_TYPES[t1Type]?.focus || ''}`
    : `Detected Task 2 sub-type: ${T2_TYPES[t2Type]?.label || t2Type}. Examiner focus for this sub-type: ${T2_TYPES[t2Type]?.focus || ''}`;

  const scope = criterionFilter
    ? `You are scoring ONLY the "${criterionFilter}" criterion. Return the same JSON shape but only that one key inside "criteria".`
    : `Score all ${criteria.length} criteria.`;

  const user = `## Task
IELTS Writing ${task === 1 ? 'Task 1 (Academic)' : 'Task 2'}.
${typeNote}
Minimum length: ${lengthRule} words. Candidate wrote: ${wordCount} words.
${targetBand ? `The candidate's target band is ${targetBand}. Be explicit about the distance to it.` : ''}

## Rubric (official public band descriptors, condensed)
${rubricBlocks}

## Candidate's prompt / question
"""
${topic || '(not provided — judge task fulfilment only on internal consistency and state that you cannot verify task coverage)'}
"""

## Candidate's essay (verbatim; quotes in your output must match this text exactly)
"""
${essay}
"""

## Instruction
${scope}
Look for what is ABSENT as carefully as what is present: an essay that never states a clear position is not band 7 TR no matter how good the grammar is.
Also record "position_stated": whether a clear position/overview appears in the introduction AND is maintained to the end.
List 6-12 issues. Every issue quote must be a real substring of the essay above.
List 4-8 lexical upgrades, again quoting the original verbatim.

Return exactly this JSON shape:
${jsonSchemaFor(task, criteria)}`;

  return [
    { role: 'system', content: SYSTEM_EXAMINER },
    { role: 'user', content: user },
  ];
}

export function buildRewriteMessages({ task, topic, essay, result, targetBand }) {
  const issues = (result.issues || [])
    .filter(i => i.severity !== 'low')
    .slice(0, 14)
    .map(i => `- [${i.criterion}/${i.type}] "${i.quote}" → "${i.correction}" (${i.explain_cn})`)
    .join('\n');

  const bands = Object.entries(result.criteria || {})
    .map(([k, v]) => `${k}: ${v.band}`).join(', ');

  const user = `## Job
Rewrite this IELTS Writing ${task === 1 ? 'Task 1' : 'Task 2'} essay to approximately band ${targetBand}, keeping the candidate's own ideas, examples and line of argument. Do not swap in a different essay.

Current bands: ${bands}
Topic: ${topic || '(not provided)'}

## Diagnosed issues to fix
${issues || '(none recorded)'}

## Original essay
"""
${essay}
"""

## Requirements
- ${task === 1 ? '150-190' : '250-290'} words.
- Fix every issue listed above; do not introduce new vocabulary the candidate could not plausibly use.
- Keep the same paragraph count or one more, not fewer.

## Output JSON
{
  "rewrite": "<the full rewritten essay, plain text, paragraphs separated by \\n\\n>",
  "paragraph_notes": [{"index": 1, "role": "<what this paragraph must do>", "change_cn": "<Chinese: what you changed and why it lifts the band>"}],
  "reusable_phrases": [{"phrase": "<English phrase worth memorising>", "cn": "<Chinese>", "use_when": "<Chinese: in what situation>"}],
  "estimated_band": <number>
}`;

  return [
    { role: 'system', content: SYSTEM_COACH },
    { role: 'user', content: user },
  ];
}

export function buildActionPlanMessages({ task, topic, essay, result }) {
  const issueList = (result.issues || [])
    .map(i => `- [${i.severity}/${i.criterion}/${i.type}] "${i.quote}" → "${i.correction}"`)
    .join('\n');
  const gap = result.next_band_gap || '';

  const user = `## Job
Turn this diagnosis into the candidate's next practice cycle. This is the part that actually raises the band, so be concrete and mechanical — no "read more" or "practise more" advice.

Task: IELTS Writing ${task === 1 ? 'Task 1' : 'Task 2'}
Topic: ${topic || '(not provided)'}
Bands: ${Object.entries(result.criteria || {}).map(([k, v]) => `${k}=${v.band}`).join(', ')}

## Diagnosis
${result.summary_cn || ''}

Gap to next band: ${gap}

## Issues
${issueList || '(none)'}

## Output JSON
{
  "headline_cn": "<one sentence: the single change that would raise the band most>",
  "fixes": [
    {
      "problem_cn": "<the recurring error pattern, stated as a rule the candidate can check>",
      "evidence": "<one verbatim quote from the essay that shows it>",
      "drill_cn": "<a 10-minute drill that targets exactly this, doable without a teacher>",
      "self_check": "<a yes/no question the candidate asks before submitting>"
    }
  ],
  "next_essay_goal": "<one measurable goal for the next essay, e.g. 'every body paragraph ends with a sentence that answers the question directly'>",
  "structure_template": ["<paragraph 1 role>", "<paragraph 2 role>", "<...>"],
  "time_plan": "<Chinese: how to spend the 20 or 40 minutes, minute by minute>"
}
Keep it to 3 fixes — the three that move the score most.`;

  return [
    { role: 'system', content: SYSTEM_COACH },
    { role: 'user', content: user },
  ];
}

/** 追问考官：把诊断结果作为上下文 */
export function buildChatMessages({ question, essay, topic, task, result, history }) {
  const ctx = result
    ? `Candidate's bands: ${Object.entries(result.criteria || {}).map(([k, v]) => `${k}=${v.band}`).join(', ')}
Diagnosis: ${result.summary_cn || ''}
Issues: ${(result.issues || []).slice(0, 10).map(i => `"${i.quote}" → "${i.correction}"`).join('; ')}`
    : '(no scoring has been run yet)';

  const sys = `You are the examiner who just marked this script. Answer follow-up questions in Chinese (English only for quotes from the essay). Be specific and refer back to the candidate's actual sentences. If the candidate asks "why not band 7", quote the missing feature from the descriptor. Never flatter.

${ctx}

## The essay under discussion (Task ${task})
"""
${essay || ''}
"""

## Topic
${topic || '(not provided)'}`;

  return [
    { role: 'system', content: sys },
    ...(history || []),
    { role: 'user', content: question },
  ];
}
