/**
 * checks.js — 确定性校验
 *
 * 这一层不交给模型。凡是能用代码算准的东西，一律不交给 LLM：
 * 词数、引用是否真实存在于原文、分数平均与四舍五入、字数惩罚。
 * 研究结论很一致：模型在算术与「逐字引用」上都会出错，而这两件事恰好
 * 是学生最容易发现、也最伤信任的错误。
 */

/* ---------------------------- 词数 ---------------------------- */

/** IELTS 口径：按空格切分，连字符算一个词，纯标点不算 */
export function wordCount(text) {
  if (!text) return 0;
  return text
    .trim()
    .split(/\s+/)
    .filter(tok => /[A-Za-z0-9\u00C0-\u024F]/.test(tok))
    .length;
}

export function cjkCount(text) {
  const m = (text || '').match(/[\u4e00-\u9fa5]/g);
  return m ? m.length : 0;
}

/** 段落数（空行分隔）*/
export function paragraphCount(text) {
  return (text || '').split(/\n\s*\n/).filter(p => p.trim().length > 0).length;
}

export function lengthCheck(text, task) {
  const need = task === 1 ? 150 : 250;
  const have = wordCount(text);
  return {
    have,
    need,
    under: have < need,
    // 官方没有明文的扣分公式，只说 under length 会被 penalty；这里只报差多少词
    shortfall: Math.max(0, need - have),
  };
}

/* ------------------------ 引用真实性校验 ------------------------ */

const QUOTE_MAP = {
  '\u2018': "'", '\u2019': "'", '\u201B': "'",
  '\u201C': '"', '\u201D': '"', '\u201F': '"',
  '\u2013': '-', '\u2014': '-', '\u2212': '-',
  '\u00A0': ' ', '\u2009': ' ', '\u202F': ' ',
};

function normalize(s) {
  return (s || '')
    .replace(/[\u2018\u2019\u201B\u201C\u201D\u201F\u2013\u2014\u2212\u00A0\u2009\u202F]/g, c => QUOTE_MAP[c] || c)
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 在原文中定位 quote。
 * 三级匹配：精确 → 规范化空白/引号 → 忽略大小写。
 * 返回 {found, start, end, level}
 */
export function locateQuote(essay, quote) {
  if (!essay || !quote) return { found: false };
  const q = quote.trim();
  if (!q) return { found: false };

  // 1. 精确
  let idx = essay.indexOf(q);
  if (idx >= 0) return { found: true, start: idx, end: idx + q.length, level: 'exact' };

  // 2. 规范化（把原文也逐字符映射，保持长度不变，才能回填位置）
  const normEssay = normalize(essay);
  const normQuote = normalize(q);
  idx = normEssay.indexOf(normQuote);
  if (idx >= 0) {
    // 规范化只替换字符+折叠空白，长度可能变化；用宽松回填：
    // 在原文里按「去空白」序列做一次对齐
    const mapped = mapNormalizedToOriginal(essay, idx, normQuote.length);
    if (mapped) return { found: true, start: mapped.start, end: mapped.end, level: 'normalized' };
  }

  // 3. 忽略大小写 + 规范化
  idx = normEssay.toLowerCase().indexOf(normQuote.toLowerCase());
  if (idx >= 0) {
    const mapped = mapNormalizedToOriginal(essay, idx, normQuote.length);
    if (mapped) return { found: true, start: mapped.start, end: mapped.end, level: 'case-insensitive' };
  }

  return { found: false };
}

/** 把规范化文本上的 [idx, idx+len) 映射回原文偏移 */
function mapNormalizedToOriginal(original, idx, len) {
  // 逐字符扫描原文，生成与 normalize 相同的序列并记录偏移
  let out = '';
  const map = []; // map[i] = 原文偏移
  let prevSpace = false;
  for (let i = 0; i < original.length; i++) {
    let c = original[i];
    const rep = QUOTE_MAP[c];
    if (rep !== undefined) c = rep;
    const isSpace = /\s/.test(c);
    if (isSpace) {
      if (prevSpace) continue;
      c = ' ';
      prevSpace = true;
    } else {
      prevSpace = false;
    }
    out += c;
    map.push(i);
  }
  // normalize 还会 trim 首尾
  const lead = out.length - out.trimStart().length;
  const startInNorm = idx + lead;
  const endInNorm = Math.min(startInNorm + len - 1, map.length - 1);
  if (startInNorm >= map.length) return null;
  return { start: map[startInNorm], end: map[endInNorm] + 1 };
}

/** 批量校验：返回清洗后的 issues 与统计 */
export function verifyQuotes(essay, items, quoteField = 'quote') {
  const kept = [];
  const dropped = [];
  for (const item of items || []) {
    const q = item?.[quoteField];
    const loc = locateQuote(essay, q);
    if (loc.found) {
      kept.push({ ...item, _range: [loc.start, loc.end], _match: loc.level });
    } else {
      dropped.push(item);
    }
  }
  return {
    kept,
    dropped,
    verified: items?.length || 0,
    fidelity: items?.length ? kept.length / items.length : 1,
  };
}

/* ---------------------------- 分数 ---------------------------- */

/** IELTS 只认整分与半分 */
export function snapBand(x) {
  if (typeof x !== 'number' || !isFinite(x)) return null;
  const clamped = Math.max(0, Math.min(9, x));
  return Math.round(clamped * 2) / 2;
}

/**
 * 四项平均 → 最近的半分。
 * 官方口径：平均分四舍五入到最近的 0.5（.25 → .5，.75 → 下一整分）。
 */
export function overallBand(bands) {
  const vals = bands.filter(b => typeof b === 'number');
  if (!vals.length) return null;
  const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
  return Math.ceil(avg * 2 - 1e-9) / 2; // 半分成对的上取整
}

/** 一次完整的 Writing 估分：Task 1 权重 1，Task 2 权重 2 */
export function writingScore(t1Band, t2Band) {
  if (t1Band == null && t2Band == null) return null;
  if (t1Band == null) return t2Band;
  if (t2Band == null) return t1Band;
  const raw = (t1Band + 2 * t2Band) / 3;
  return Math.ceil(raw * 2 - 1e-9) / 2;
}

/** 距离目标还差几分，以及「最划算的提分点」*/
export function gapToTarget(bands, target) {
  if (!target) return null;
  const cur = overallBand(Object.values(bands));
  if (cur == null) return null;
  const delta = target - cur;
  // 哪一项最拖后腿
  const entries = Object.entries(bands).filter(([, v]) => typeof v === 'number');
  const weakest = entries.sort((a, b) => a[1] - b[1])[0];
  return { current: cur, target, delta: Math.round(delta * 2) / 2, weakest: weakest ? weakest[0] : null };
}

/* ------------------------ JSON 容错解析 ------------------------ */

export function parseJSONLoosely(raw) {
  if (raw == null) throw new Error('空响应');
  let s = String(raw).trim();

  // 去掉 markdown 围栏
  s = s.replace(/^```(?:json|JSON)?\s*/m, '').replace(/```\s*$/m, '').trim();

  try { return JSON.parse(s); } catch (_) { /* 继续尝试 */ }

  // 截取第一个 { 到最后一个 }
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a >= 0 && b > a) {
    const sliced = s.slice(a, b + 1);
    try { return JSON.parse(sliced); } catch (_) { /* 继续 */ }
    // 常见的尾逗号
    try { return JSON.parse(sliced.replace(/,\s*([}\]])/g, '$1')); } catch (_) { /* 继续 */ }
  }
  throw new Error('无法解析为 JSON：' + s.slice(0, 200));
}

/* ------------------------ 结果归一化 ------------------------ */

/**
 * 把模型返回的原始对象清洗成可信结果：
 *  - 引用必须能在原文里找到，找不到的直接丢掉并计数
 *  - 分数必须落在 0.5 网格上
 *  - 维度顺序与名称按官方来，不信任模型自己起的名字
 */
export function normalizeResult(raw, { essay, task, expectedIds }) {
  const warnings = [];
  const criteria = {};

  const src = raw?.criteria || {};
  for (const id of expectedIds) {
    const c = src[id] || {};
    const band = snapBand(Number(c.band));

    const strong = verifyQuotes(essay, c.evidence_strong).kept;
    const weak = verifyQuotes(essay, c.evidence_weak).kept;
    const sAll = c.evidence_strong || [];
    const wAll = c.evidence_weak || [];
    const badQuotes = (sAll.length - strong.length) + (wAll.length - weak.length);

    criteria[id] = {
      band,
      analysis: c.analysis || '',
      evidence_strong: strong,
      evidence_weak: weak,
      droppedQuotes: badQuotes,
      reported: { strong: sAll.length, weak: wAll.length },
    };
    if (badQuotes > 0) warnings.push(`${id}：${badQuotes} 条引用未在原文中找到，已剔除`);
  }

  const issueCheck = verifyQuotes(essay, raw?.issues || []);
  const upgradeCheck = verifyQuotes(essay, raw?.lexical_upgrades || [], 'original');

  return {
    task,
    criteria,
    issues: issueCheck.kept,
    issuesDropped: issueCheck.dropped.length,
    issuesReported: issueCheck.verified,
    lexical_upgrades: upgradeCheck.kept,
    strengths: Array.isArray(raw?.strengths) ? raw.strengths.filter(s => typeof s === 'string') : [],
    summary_cn: raw?.summary_cn || '',
    next_band_gap: raw?.next_band_gap || '',
    meta: raw?.meta || {},
    warnings,
  };
}

/** 把校验通过的引用按位置排序，供行内标注用 */
export function annotationModel(result) {
  const marks = [];
  for (const it of result.issues) {
    if (!it._range) continue;
    marks.push({
      start: it._range[0],
      end: it._range[1],
      kind: it.type || 'grammar',
      severity: it.severity || 'medium',
      correction: it.correction,
      explain: it.explain_cn,
      criterion: it.criterion,
      quote: it.quote,
      source: 'issue',
    });
  }
  for (const [id, c] of Object.entries(result.criteria)) {
    for (const e of c.evidence_weak) {
      if (!e._range) continue;
      marks.push({
        start: e._range[0], end: e._range[1], kind: 'evidence-weak',
        severity: 'low', correction: '', explain: e.why, criterion: id, quote: e.quote, source: 'evidence',
      });
    }
    for (const e of c.evidence_strong) {
      if (!e._range) continue;
      marks.push({
        start: e._range[0], end: e._range[1], kind: 'evidence-strong',
        severity: 'low', correction: '', explain: e.why, criterion: id, quote: e.quote, source: 'evidence',
      });
    }
  }
  // 重叠时保留高优先级（issue > evidence）
  marks.sort((a, b) => (a.start - b.start) || (b.end - a.end));
  const merged = [];
  for (const m of marks) {
    const last = merged[merged.length - 1];
    if (last && m.start < last.end) {
      if (m.source === 'issue' && last.source !== 'issue') merged[merged.length - 1] = m;
      continue;
    }
    merged.push(m);
  }
  return merged;
}
