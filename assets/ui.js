/**
 * ui.js — 渲染
 *
 * 不引任何 CDN。原版依赖 jsdelivr 上的 marked，离线、内网、代理环境都会挂；
 * 这里的图表和标注全部手写 SVG / DOM，一共两百来行，比一个库更可控。
 */

import { CRITERIA, T1_TYPES, T2_TYPES } from './ielts.js';
import { annotationModel } from './checks.js';
import { wordCount, paragraphCount } from './checks.js';

export function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/* ---------------------------- 分数环 ---------------------------- */

export function bandRing(band, label, size = 132) {
  const b = typeof band === 'number' ? band : 0;
  const pct = Math.max(0, Math.min(1, b / 9));
  const r = size / 2 - 10;
  const c = 2 * Math.PI * r;
  const dash = c * pct;
  const hue = bandColor(b);
  return `
  <div class="ring" style="--size:${size}px">
    <svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" aria-hidden="true">
      <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none"
              stroke="var(--ring-track)" stroke-width="9" />
      <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none"
              stroke="${hue}" stroke-width="9" stroke-linecap="round"
              stroke-dasharray="${dash} ${c}" transform="rotate(-90 ${size / 2} ${size / 2})"
              class="ring-arc" />
    </svg>
    <div class="ring-label">
      <span class="ring-num">${typeof band === 'number' ? b.toFixed(1) : '—'}</span>
      ${label ? `<span class="ring-sub">${esc(label)}</span>` : ''}
    </div>
  </div>`;
}

function bandColor(b) {
  if (b < 5) return 'var(--band-low)';
  if (b < 6) return 'var(--band-mid)';
  if (b < 7) return 'var(--band-good)';
  return 'var(--band-high)';
}

/* ---------------------------- 雷达图 ---------------------------- */

export function radar(bands, ids) {
  // viewBox 留了左右各约 60 的余量，标签用 middle 对齐也放得下
  const W = 320, H = 292, cx = W / 2, cy = H / 2, R = 84;
  const n = ids.length;
  const angle = i => (Math.PI * 2 * i) / n - Math.PI / 2;
  const pt = (i, v) => {
    const r = (Math.max(0, Math.min(9, v)) / 9) * R;
    return [cx + Math.cos(angle(i)) * r, cy + Math.sin(angle(i)) * r];
  };

  const grid = [3, 6, 9].map(v => {
    const pts = ids.map((_, i) => pt(i, v).join(',')).join(' ');
    return `<polygon points="${pts}" class="radar-grid" />`;
  }).join('');

  const spokes = ids.map((_, i) => {
    const [x, y] = pt(i, 9);
    return `<line x1="${cx}" y1="${cy}" x2="${x}" y2="${y}" class="radar-spoke" />`;
  }).join('');

  const vals = ids.map(id => (typeof bands[id] === 'number' ? bands[id] : 0));
  const poly = ids.map((_, i) => pt(i, vals[i]).join(',')).join(' ');

  const labels = ids.map((id, i) => {
    const [x, y] = pt(i, 10.75);
    const v = bands[id];
    const dy = i === 0 || (n === 4 && i === 0) ? -2 : 0;
    return `<text x="${x}" y="${y + dy}" text-anchor="middle" class="radar-lab">
      <tspan class="radar-id">${id}</tspan><tspan class="radar-val" dx="3">${typeof v === 'number' ? v.toFixed(1) : '—'}</tspan>
    </text>`;
  }).join('');

  const dots = ids.map((id, i) => {
    const [x, y] = pt(i, vals[i]);
    return `<circle cx="${x}" cy="${y}" r="3.5" class="radar-dot" />`;
  }).join('');

  return `<svg viewBox="0 0 ${W} ${H}" class="radar" role="img" aria-label="四项评分雷达图">
    ${grid}${spokes}
    <polygon points="${poly}" class="radar-area" />
    ${dots}${labels}
  </svg>`;
}

/* ---------------------------- 原文标注 ---------------------------- */

const KIND_CN = {
  grammar: '语法', word_choice: '选词', collocation: '搭配',
  cohesion: '衔接', task: '任务', spelling: '拼写',
  'evidence-weak': '扣分证据', 'evidence-strong': '加分证据',
};

/** 段落边界（不移动字符，只记录偏移） */
function paragraphRanges(text) {
  const out = [];
  const re = /\n\s*\n/g;
  let last = 0, m;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push({ start: last, end: m.index });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ start: last, end: text.length });
  return out.length ? out : [{ start: 0, end: text.length }];
}

export function annotatedEssay(essay, result) {
  const marks = annotationModel(result);
  const paras = paragraphRanges(essay);
  let html = '';
  let idx = 0;

  for (const pr of paras) {
    let inner = '';
    let cur = pr.start;

    for (const m of marks) {
      if (m.end <= pr.start || m.start >= pr.end) continue;
      const s = Math.max(m.start, pr.start);
      const e = Math.min(m.end, pr.end);
      if (s < cur) continue;                  // 与上一处重叠，跳过
      inner += esc(essay.slice(cur, s)).replace(/\n/g, '<br>');
      const text = essay.slice(s, e);
      const attrs = [
        `data-i="${idx}"`,
        `data-kind="${esc(m.kind)}"`,
        `data-fix="${esc(m.correction || '')}"`,
        `data-why="${esc(m.explain || '')}"`,
      ].join(' ');
      inner += `<mark class="mk mk-${esc(m.kind)} sev-${esc(m.severity)}" tabindex="0" ${attrs}>${esc(text)}</mark>`;
      cur = e;
      idx++;
    }

    inner += esc(essay.slice(cur, pr.end)).replace(/\n/g, '<br>');
    html += `<p>${inner}</p>`;
  }
  return html;
}

/* ---------------------------- 维度卡 ---------------------------- */

export function criterionCards(result, ids) {
  return ids.map(id => {
    const meta = CRITERIA[id];
    const c = result.criteria[id] || {};
    const band = c.band;
    const pct = typeof band === 'number' ? (band / 9) * 100 : 0;

    const evid = (arr, cls) => arr.length
      ? `<ul class="evid ${cls}">${arr.map(e => `<li><q>${esc(e.quote)}</q><span>${esc(e.why)}</span></li>`).join('')}</ul>`
      : '';

    return `
    <article class="crit">
      <header class="crit-head">
        <div class="crit-name">
          <span class="crit-id">${meta.short}</span>
          <span class="crit-cn">${meta.cn}</span>
          <span class="crit-en">${meta.en}</span>
        </div>
        <div class="crit-band" style="--c:${bandColor(band ?? 0)}">${typeof band === 'number' ? band.toFixed(1) : '—'}</div>
      </header>
      <div class="crit-bar"><i style="width:${pct}%;background:${bandColor(band ?? 0)}"></i></div>
      <p class="crit-analysis">${esc(c.analysis || '（模型未给出分析）')}</p>
      ${evid(c.evidence_strong || [], 'good')}
      ${evid(c.evidence_weak || [], 'bad')}
      ${c.droppedQuotes ? `<p class="crit-warn">已剔除 ${c.droppedQuotes} 条无法在原文中定位的引用</p>` : ''}
    </article>`;
  }).join('');
}

/* ---------------------------- 错误清单 ---------------------------- */

export function issueTable(issues) {
  if (!issues?.length) return '<p class="empty">没有记录到具体错误。</p>';
  const rows = issues.map(i => `
    <tr>
      <td class="t-type"><span class="chip chip-${esc(i.type)}">${esc(KIND_CN[i.type] || i.type)}</span></td>
      <td class="t-quote"><q>${esc(i.quote)}</q></td>
      <td class="t-fix">${esc(i.correction || '—')}</td>
      <td class="t-why">${esc(i.explain_cn || '')}</td>
    </tr>`).join('');
  return `<div class="table-wrap"><table class="issues">
    <thead><tr><th>类型</th><th>原文</th><th>改为</th><th>为什么</th></tr></thead>
    <tbody>${rows}</tbody></table></div>`;
}

export function upgradeTable(list) {
  if (!list?.length) return '';
  const rows = list.map(u => `
    <tr><td><q>${esc(u.original)}</q></td><td class="arrow">→</td>
    <td><b>${esc(u.upgrade)}</b><div class="dim">${esc(u.cn || '')}</div></td>
    <td class="t-why">${esc(u.why_cn || '')}</td></tr>`).join('');
  return `<div class="table-wrap"><table class="issues upgrades">
    <thead><tr><th>原文</th><th></th><th>升级</th><th>为什么提分</th></tr></thead>
    <tbody>${rows}</tbody></table></div>`;
}

/* ---------------------------- 范文 ---------------------------- */

export function rewriteBlock(rw) {
  if (!rw || rw.error) {
    return `<p class="empty">范文生成失败：${esc(rw?.error || '未返回')}</p>
      ${rw?._raw ? `<pre class="raw">${esc(rw._raw)}</pre>` : ''}`;
  }
  const paras = (rw.rewrite || '').split(/\n\s*\n/).filter(Boolean);
  const notes = rw.paragraph_notes || [];
  const wc = wordCount(rw.rewrite || '');

  return `
  <div class="rewrite-meta">
    <span>${wc} 词</span>
    <span>${paras.length} 段</span>
    ${rw.estimated_band ? `<span>预估 Band ${rw.estimated_band}</span>` : ''}
  </div>
  <div class="rewrite-body">
    ${paras.map((p, i) => {
      const n = notes.find(x => x.index === i + 1) || notes[i];
      return `<div class="rw-para">
        <p>${esc(p)}</p>
        ${n ? `<div class="rw-note"><span class="rw-role">${esc(n.role || '')}</span>${esc(n.change_cn || '')}</div>` : ''}
      </div>`;
    }).join('')}
  </div>`;
}

export function phraseList(list) {
  if (!list?.length) return '';
  return `<div class="phrases">${list.map(p => `
    <div class="phrase">
      <b>${esc(p.phrase)}</b>
      <span>${esc(p.cn || '')}</span>
      <em>${esc(p.use_when || '')}</em>
    </div>`).join('')}</div>`;
}

/* ---------------------------- 行动计划 ---------------------------- */

export function planBlock(plan) {
  if (!plan || plan.error) {
    return `<p class="empty">行动计划生成失败：${esc(plan?.error || '未返回')}</p>
      ${plan?._raw ? `<pre class="raw">${esc(plan._raw)}</pre>` : ''}`;
  }
  const fixes = (plan.fixes || []).map((f, i) => `
    <div class="fix">
      <div class="fix-num">${i + 1}</div>
      <div class="fix-body">
        <p class="fix-problem">${esc(f.problem_cn)}</p>
        ${f.evidence ? `<q class="fix-quote">${esc(f.evidence)}</q>` : ''}
        <p class="fix-drill"><b>练法</b>${esc(f.drill_cn)}</p>
        ${f.self_check ? `<p class="fix-check"><b>交卷前自检</b>${esc(f.self_check)}</p>` : ''}
      </div>
    </div>`).join('');

  const tpl = (plan.structure_template || []).map((s, i) =>
    `<li><span>P${i + 1}</span>${esc(s)}</li>`).join('');

  return `
  ${plan.headline_cn ? `<p class="headline">${esc(plan.headline_cn)}</p>` : ''}
  <div class="fixes">${fixes}</div>
  ${tpl ? `<h4 class="sub">段落骨架</h4><ol class="tpl">${tpl}</ol>` : ''}
  ${plan.next_essay_goal ? `<div class="goal"><span>下一篇的目标</span>${esc(plan.next_essay_goal)}</div>` : ''}
  ${plan.time_plan ? `<div class="timeplan"><span>时间分配</span>${esc(plan.time_plan)}</div>` : ''}`;
}

/* ---------------------------- 顶部摘要 ---------------------------- */

export function summaryBar(result) {
  const gaps = Object.entries(result.criteria)
    .filter(([, c]) => typeof c.band === 'number')
    .map(([id, c]) => `${id} ${c.band.toFixed(1)}`).join(' · ');

  const warn = [];
  if (result.lengthCheck?.under) {
    warn.push(`字数不足 ${result.lengthCheck.have}/${result.lengthCheck.need}，会被扣分`);
  }
  if (result.quoteFidelity < 0.8 && result.issuesReported + result.issuesDropped > 0) {
    warn.push(`引用保真度 ${(result.quoteFidelity * 100).toFixed(0)}%，模型有编造引用的迹象，已剔除`);
  }
  for (const w of result.warnings || []) warn.push(w);

  return `
  <div class="summary">
    <div class="summary-left">
      ${bandRing(result.overall, '总分')}
      <div class="summary-info">
        <h3>${esc(result.typeLabel || '')}</h3>
        <p class="bands">${esc(gaps)}</p>
        ${result.bandGap ? `<p class="gap ${result.bandGap.delta > 0 ? 'neg' : 'pos'}">
          目标 ${esc(result.bandGap.target)}，差 ${Math.abs(result.bandGap.delta).toFixed(1)}
          ${result.bandGap.weakest ? `· 最弱一项 ${result.bandGap.weakest}` : ''}
        </p>` : ''}
        <p class="dim">${result.lengthCheck?.have} 词 · ${paragraphCount(result.essay || '')} 段 · ${esc(result.modelLabel || '')}</p>
      </div>
    </div>
    <div class="summary-right">${radar(result.bands, Object.keys(result.criteria))}</div>
  </div>
  ${warn.length ? `<ul class="warns">${warn.map(w => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}
  ${result.summary_cn ? `<p class="summary-cn">${esc(result.summary_cn)}</p>` : ''}`;
}

/* ---------------------------- 历史 ---------------------------- */

export function historyList(list, activeId) {
  if (!list.length) return '<p class="empty">还没有记录。评完第一篇就会出现在这里。</p>';
  return list.map(h => {
    const d = new Date(h.ts);
    const stamp = `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    const bands = h.bands ? Object.entries(h.bands).map(([k, v]) => `${k}${v}`).join(' ') : '';
    return `<button class="hist ${h.id === activeId ? 'on' : ''}" data-id="${h.id}">
      <span class="hist-band" style="--c:${bandColor(h.overall ?? 0)}">${h.overall != null ? h.overall.toFixed(1) : '—'}</span>
      <span class="hist-main">
        <span class="hist-topic">${esc((h.topic || '无题目').slice(0, 60))}</span>
        <span class="hist-meta">T${h.task} · ${h.wordCount} 词 · ${stamp} · ${esc(bands)}</span>
      </span>
    </button>`;
  }).join('');
}

/* ---------------------------- 兜底 Markdown ---------------------------- */

/** 只在模型没按 JSON 返回时用来保住可读性 */
export function miniMarkdown(md) {
  const lines = String(md || '').split('\n');
  let out = '', inList = false;
  const inline = s => esc(s)
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/`(.+?)`/g, '<code>$1</code>');

  for (const raw of lines) {
    const line = raw.trimEnd();
    if (/^#{1,4}\s/.test(line)) {
      if (inList) { out += '</ul>'; inList = false; }
      const lv = line.match(/^#+/)[0].length;
      out += `<h${Math.min(6, lv + 2)}>${inline(line.replace(/^#+\s*/, ''))}</h${Math.min(6, lv + 2)}>`;
    } else if (/^\s*[-*+]\s/.test(line)) {
      if (!inList) { out += '<ul>'; inList = true; }
      out += `<li>${inline(line.replace(/^\s*[-*+]\s/, ''))}</li>`;
    } else if (line.trim() === '') {
      if (inList) { out += '</ul>'; inList = false; }
      out += '';
    } else {
      if (inList) { out += '</ul>'; inList = false; }
      out += `<p>${inline(line)}</p>`;
    }
  }
  if (inList) out += '</ul>';
  return out;
}

export { bandColor, KIND_CN };
