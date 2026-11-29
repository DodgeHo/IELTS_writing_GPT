/**
 * pipeline.js — 评分流水线
 *
 * 顺序不是随便拍的，每一步都在解决上一步的不可靠：
 *
 *   preflight（代码）     词数、字数惩罚、题型判定 —— 不算的东西不交给模型
 *   score（模型）         按档位表逐条比对，先写证据再给分
 *   verify（代码）        引用必须能在原文里找到，找不到就丢掉
 *   aggregate（代码）     四项平均、半分取整、总分权重 —— 模型不做算术
 *   coach（模型，并行）   重写范文 + 下一篇行动计划
 *
 * 两种模式：
 *   standard  1 次评分调用。快、便宜，适合日常练一篇看个大概。
 *   deep      4 次并行（每维度一次，提示词里只放该维度的档位表）。
 *             注意力不被稀释，单维度稳定性明显更好；多花的钱买的是这个。
 */

import { callModel } from './api.js';
import {
  buildScoringMessages, buildRewriteMessages, buildActionPlanMessages,
  criteriaFor, guessT1Type, guessT2Type, T1_TYPES, T2_TYPES,
} from './ielts.js';
import {
  lengthCheck, wordCount, normalizeResult, overallBand, snapBand,
  parseJSONLoosely, verifyQuotes, gapToTarget,
} from './checks.js';

/** 合并 deep 模式下四份只含单维度的结果 */
function mergeDeep(parts, essay, task) {
  const expected = criteriaFor(task).map(c => c.id);
  const criteria = {};
  let issues = [];
  let upgrades = [];
  const gaps = [];
  const strengths = [];

  for (const p of parts) {
    for (const id of expected) {
      if (p.criteria?.[id] && !criteria[id]) {
        criteria[id] = p.criteria[id];
        if (p.criteria[id].band != null) {
          const g = String(p.next_band_gap || '').trim();
          if (g) gaps.push(g.startsWith(id) ? g : `${id}：${g}`);
        }
      }
    }
    if (Array.isArray(p.issues)) issues = issues.concat(p.issues);
    if (Array.isArray(p.lexical_upgrades)) upgrades = upgrades.concat(p.lexical_upgrades);
    if (Array.isArray(p.strengths)) strengths.push(...p.strengths);
  }

  // 同一条错误被多个维度重复提出时去重
  const seen = new Set();
  issues = issues.filter(i => {
    const k = (i.quote || '').slice(0, 60) + '|' + (i.correction || '').slice(0, 40);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  }).sort((a, b) => sevRank(b.severity) - sevRank(a.severity)).slice(0, 16);

  return {
    criteria,
    issues,
    lexical_upgrades: upgrades.slice(0, 10),
    strengths: [...new Set(strengths)].slice(0, 4),
    next_band_gap: gaps.join('\n'),
    summary_cn: '',
    meta: parts[0]?.meta || {},
  };
}

function sevRank(s) {
  return s === 'high' ? 3 : s === 'medium' ? 2 : 1;
}

/** 把四份单维度诊断压成一段总评（deep 模式专用，内容短所以便宜） */
async function synthesize(cfg, merged, task) {
  const detail = Object.entries(merged.criteria)
    .map(([id, c]) => `${id} = ${c.band}\n${c.analysis}`)
    .join('\n\n');
  const msgs = [
    { role: 'system', content: 'You are an IELTS examiner writing a short Chinese diagnosis. Output raw JSON only.' },
    {
      role: 'user',
      content: `以下是四个维度的独立评分结果，请合成总评。只输出 JSON：

{"summary_cn":"<中文 3-4 句，直指最卡分的那一件事，不要泛泛而谈>","biggest_blocker":"<criterion id>","positionsal_note_cn":"<中文一句：立场/概述是否贯穿全文>"}

## 各维度
${detail}

## 任务
IELTS Writing ${task === 1 ? 'Task 1' : 'Task 2'}。`,
    },
  ];
  const out = await callModel(cfg, msgs, { maxTokens: 600, temperature: 0.2 });
  const j = parseJSONLoosely(out.text);
  merged.summary_cn = j.summary_cn || '';
  merged.biggest_blocker = j.biggest_blocker || null;
  merged.position_note_cn = j.positionsal_note_cn || '';
  return merged;
}

export async function runEvaluation(opts) {
  const {
    cfg, task, topic, essay, targetBand = null,
    t1Type = null, t2Type = null, mode = 'standard',
    onStage = () => {}, onProgress = () => {}, signal,
  } = opts;

  const criteria = criteriaFor(task);
  const ids = criteria.map(c => c.id);
  const t0 = Date.now();

  /* ---------- 0. 预检（纯代码） ---------- */
  onStage({ key: 'preflight', label: '预检', state: 'run' });
  const len = lengthCheck(essay, task);
  const type1 = t1Type || guessT1Type(topic);
  const type2 = t2Type || guessT2Type(topic);
  onStage({ key: 'preflight', label: '预检', state: 'done', detail: `${len.have} 词` });

  /* ---------- 1. 评分 ---------- */
  const totalScoreCalls = mode === 'deep' ? ids.length + 1 : 1;
  let done = 0;
  let raw;

  const extraWarnings = [];

  if (mode === 'deep') {
    onStage({ key: 'score', label: `分维度评分（${ids.length} 路并行）`, state: 'run' });
    const settled = await Promise.allSettled(ids.map(id =>
      callModel(cfg, buildScoringMessages({
        task, topic, essay, wordCount: len.have, targetBand, t1Type: type1, t2Type: type2,
        criterionFilter: id,
      }), { maxTokens: 3000, temperature: 0.2 })
        .then(r => parseJSONLoosely(r.text))
    ));

    // 一路失败不该拖垮整次评分——少一项好过全部作废
    const ok = [];
    const failed = [];
    settled.forEach((s, i) => {
      done++;
      if (s.status === 'fulfilled') ok.push(s.value);
      else failed.push(`${ids[i]}（${(s.reason?.message || '失败').slice(0, 50)}）`);
      onProgress({ stage: 'score', done, total: totalScoreCalls });
    });

    if (!ok.length) {
      throw new Error(`四个维度都没评出来。${settled[0]?.reason?.message || ''}`);
    }
    raw = mergeDeep(ok, essay, task);
    if (failed.length) extraWarnings.push(`未评出的维度：${failed.join('、')}`);
    onStage({ key: 'score', label: `分维度评分（${ids.length} 路并行）`, state: 'done', detail: `${ok.length}/${ids.length}` });

    onStage({ key: 'synth', label: '合成总评', state: 'run' });
    raw = await synthesize(cfg, raw, task);
    done++; onProgress({ stage: 'score', done, total: totalScoreCalls });
    onStage({ key: 'synth', label: '合成总评', state: 'done' });
  } else {
    onStage({ key: 'score', label: '评分', state: 'run' });
    const r = await callModel(cfg, buildScoringMessages({
      task, topic, essay, wordCount: len.have, targetBand, t1Type: type1, t2Type: type2,
    }), { maxTokens: 6000, temperature: 0.2 });
    try {
      raw = parseJSONLoosely(r.text);
    } catch (_) {
      throw new Error('模型没有按 JSON 返回，收到的是普通叙述。这个模型可能不擅长严格格式——换一个模型，或点右上「精评」把任务拆成四路再试。');
    }
    done++; onProgress({ stage: 'score', done, total: totalScoreCalls });
    onStage({ key: 'score', label: '评分', state: 'done' });
  }

  /* ---------- 2. 校验 + 归一 ---------- */
  onStage({ key: 'verify', label: '核对引用', state: 'run' });
  const result = normalizeResult(raw, { essay, task, expectedIds: ids });
  result.task = task;
  result.topic = topic;
  result.typeLabel = task === 1 ? T1_TYPES[type1]?.label : T2_TYPES[type2]?.label;
  result.lengthCheck = len;
  result.warnings.push(...extraWarnings);

  // 缺维度不能蒙混过关：少一项就少了一整条评分依据，
  // 拿单项分数当总分是最容易骗到人的错
  const missing = ids.filter(id => result.criteria[id]?.band == null);
  if (missing.length === ids.length) {
    throw new Error(
      '四项评分都没拿到有效分数。模型可能没按 JSON 格式回答，或这个模型不擅长结构化输出——换一个模型，或改用「标准」模式重试。'
    );
  }
  if (missing.length) {
    result.warnings.push(`缺少维度：${missing.join('、')}。总分为其余维度的均值，参考价值有限。`);
  }

  const bands = {};
  for (const id of ids) bands[id] = result.criteria[id]?.band ?? null;
  result.bands = bands;
  result.overall = overallBand(Object.values(bands));
  result.bandGap = gapToTarget(bands, targetBand);

  // 引用保真度：命中的引用占比，低就说明模型在瞎编
  const reported = result.issuesReported + result.issuesDropped;
  result.quoteFidelity = reported ? result.issuesReported / reported : 1;
  onStage({
    key: 'verify', label: '核对引用', state: 'done',
    detail: reported ? `${result.issuesReported}/${reported} 条引用在原文中定位成功` : '无引用',
  });

  /* ---------- 3. 教练环节（并行） ---------- */
  const target = snapBand(Math.min(8.5, (result.overall || 6) + 1));
  result.targetBand = target;

  onStage({ key: 'coach', label: '重写范文 + 行动计划', state: 'run' });
  const [rewriteRes, planRes] = await Promise.allSettled([
    callModel(cfg, buildRewriteMessages({ task, topic, essay, result, targetBand: target }),
      { maxTokens: 4000, temperature: 0.4 }),
    callModel(cfg, buildActionPlanMessages({ task, topic, essay, result }),
      { maxTokens: 2500, temperature: 0.3 }),
  ]);

  const rewrite = rewriteRes.status === 'fulfilled'
    ? safeParse(rewriteRes.value.text)
    : { error: rewriteRes.reason?.message || '重写失败' };
  const plan = planRes.status === 'fulfilled'
    ? safeParse(planRes.value.text)
    : { error: planRes.reason?.message || '行动计划生成失败' };

  // 范文也过一遍引用校验：段落说明里提到的原文必须真实
  if (rewrite?.rewrite) {
    const rw = verifyQuotes(essay, (rewrite.reusable_phrases || []).map(p => ({ ...p, quote: p.phrase })));
    rewrite.reusable_phrases = rw.kept;
  }

  onStage({ key: 'coach', label: '重写范文 + 行动计划', state: 'done' });

  result.rewrite = rewrite;
  result.plan = plan;
  result.elapsedMs = Date.now() - t0;
  result.mode = mode;
  result.callCount = mode === 'deep' ? ids.length + 3 : 3;
  result.ts = Date.now();

  return result;
}

function safeParse(text) {
  try { return parseJSONLoosely(text); } catch (e) {
    return { _raw: text, error: '模型未按 JSON 返回，以下是原文' };
  }
}
