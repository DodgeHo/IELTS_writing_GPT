/**
 * main.js — 装配
 */

import { PROVIDERS, getProvider, groupedProviders, PROTOCOLS } from './presets.js';
import { settings as store, draft, history, exportAll, importAll } from './store.js';
import { runEvaluation } from './pipeline.js';
import { callModel, streamModel, listModels, testConnection, ApiError, apiUrl, PROXY_MARK } from './api.js';
import { wordCount, paragraphCount } from './checks.js';
import * as UI from './ui.js';
import { T1_TYPES, T2_TYPES, buildChatMessages, guessT1Type, guessT2Type } from './ielts.js';

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];

const S = store.load();
let current = null;       // 最近一次评分结果
let busy = false;
let proxyAvailable = false;
let chatHistory = [];

/* ------------------------------ 主题 ------------------------------ */

function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  S.theme = t;
  store.save(S);
}

function cycleTheme() {
  const order = ['auto', 'light', 'dark'];
  applyTheme(order[(order.indexOf(S.theme || 'auto') + 1) % 3]);
}

/* ------------------------------ 分段控件 ------------------------------ */

function syncSeg(attr, value) {
  $$(`.seg-btn[data-${attr}]`).forEach(b => b.classList.toggle('on', b.dataset[attr] === String(value)));
}

/* ------------------------------ 题型下拉 ------------------------------ */

function fillTypeOptions() {
  const map = Number(S.task) === 1 ? T1_TYPES : T2_TYPES;
  const sel = $('#taskType');
  sel.innerHTML = Object.entries(map)
    .map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('');
  const key = Number(S.task) === 1 ? (S.t1Type || 'trend') : (S.t2Type || 'opinion');
  sel.value = map[key] ? key : Object.keys(map)[0];
  $('#paneTypeLabel').textContent = Number(S.task) === 1 ? 'Task 1 图表' : 'Task 2 议论文';
}

/* ------------------------------ 供应商面板 ------------------------------ */

function fillProviders() {
  const groups = groupedProviders();
  const sel = $('#provider');
  sel.innerHTML = Object.entries(groups).map(([g, list]) =>
    `<optgroup label="${g}">${list.map(p => `<option value="${p.id}">${p.name}</option>`).join('')}</optgroup>`
  ).join('');
  sel.value = S.providerId;
}

function loadProviderIntoForm(id, { keepKey = false, keepModel = false } = {}) {
  const p = getProvider(id);
  S.providerId = p.id;
  S.protocol = p.protocol;
  // 切供应商时用预设地址；重启页面时保留用户自己填过的地址
  if (!keepModel || !S.baseUrl) S.baseUrl = p.baseUrl;
  if (!keepKey) S.apiKey = S.keys?.[p.id] || '';
  if (!keepModel) S.model = p.models?.[0] || '';

  $('#provider').value = p.id;
  $('#baseUrl').value = S.baseUrl;
  $('#apiKey').value = S.apiKey || '';
  $('#model').value = S.model || '';

  const dl = $('#modelList');
  dl.innerHTML = (p.models || []).map(m => `<option value="${m}">`).join('');

  $('#providerNote').textContent = p.note || '';
  $('#modeNote').textContent = p.direct
    ? '这家允许浏览器直连，但 Key 会暴露在前端。建议仍走代理。'
    : '这家没有开放 CORS，必须走「本站代理」。';
  if (!p.direct && S.mode !== 'proxy') {
    S.mode = 'proxy';
    $('#runMode').value = 'proxy';
  }
  store.save(S);
  updateModelTag();
}

function updateModelTag() {
  const p = getProvider(S.providerId);
  const short = S.model ? S.model.split('/').pop() : '未选模型';
  $('#modelTag').textContent = `${p.name.split(' ')[0]} · ${short}`;
  $('#modelTag').title = `${p.name} / ${S.model || '—'}`;
}

/* ------------------------------ 运行模式探测 ------------------------------ */

async function detectProxy() {
  // 三重判定：HTTP 200 + Content-Type 是 JSON + 魔数对得上。
  // 只看 r.ok 会被静态站点的 200 HTML 骗过去（子路径部署时尤其危险）。
  proxyAvailable = false;
  try {
    const r = await fetch(apiUrl('health'), {
      cache: 'no-store',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(4000),
    });
    if (!r.ok) throw new Error('bad status');
    const ct = (r.headers.get('content-type') || '').toLowerCase();
    if (!ct.includes('application/json')) throw new Error('not json');
    const j = await r.json();
    proxyAvailable = j?.ok === true && j?.service === PROXY_MARK;
  } catch (_) {
    proxyAvailable = false;
  }
  if (!proxyAvailable && S.mode === 'proxy') {
    S.mode = 'direct';
    $('#runMode').value = 'direct';
    $('#modeNote').textContent = '没检测到本站代理，已切到浏览器直连。直连需要供应商返回 CORS 头；国内多数服务不支持，评分会失败，但页面其余功能不受影响。';
  }
  $('#runMode').querySelector('option[value="proxy"]').textContent =
    proxyAvailable ? '本站代理（推荐）' : '本站代理（不可用）';
}

/* ------------------------------ 字数 ------------------------------ */

function updateCounts() {
  const essay = $('#essay').value;
  const need = Number(S.task) === 1 ? 150 : 250;
  const n = wordCount(essay);
  const el = $('#wordCounter');
  el.textContent = `${n} / ${need} 词`;
  el.classList.toggle('under', n > 0 && n < need);
  el.classList.toggle('ok', n >= need);
  $('#paraInfo').textContent = `${paragraphCount(essay)} 段`;
  $('#topicLen').textContent = `${wordCount($('#topic').value)} 词`;
}

/* ------------------------------ 阶段进度 ------------------------------ */

const STAGE_LABELS = {
  preflight: '预检',
  score: '评分',
  synth: '合成总评',
  verify: '核对引用',
  coach: '重写范文 + 行动计划',
};

function renderStages(list) {
  const box = $('#stages');
  if (!list || !list.length) { box.hidden = true; return; }
  box.hidden = false;
  box.innerHTML = list.map(s => `
    <div class="stage ${s.state}">
      <span class="dot"></span>
      <span class="stage-label">${UI.esc(s.label || STAGE_LABELS[s.key] || s.key)}</span>
      <span class="stage-detail">${UI.esc(s.detail || '')}</span>
    </div>`).join('');
}

/* ------------------------------ 结果渲染 ------------------------------ */

function renderResult(r) {
  r.modelLabel = `${getProvider(S.providerId).name} · ${S.model}`;

  $('#emptyState').hidden = true;
  $('.tab-panels').style.display = '';

  $('#panelOverview').innerHTML = UI.summaryBar(r)
    + `<div class="crits">${UI.criterionCards(r, Object.keys(r.criteria))}</div>`
    + (r.strengths?.length ? `<div class="block"><h4 class="sub">站得住的地方</h4>
        <ul class="strengths">${r.strengths.map(s => `<li>${UI.esc(s)}</li>`).join('')}</ul></div>` : '')
    + (r.next_band_gap ? `<div class="block"><h4 class="sub">差在哪（逐项）</h4>
        <pre class="gap-list">${UI.esc(r.next_band_gap)}</pre></div>` : '');

  $('#panelMarkup').innerHTML = `
    <div class="markup-head">
      <p class="dim">划线的句子都是你自己的原文。悬停或点一下看批注。</p>
      <div class="legend">
        <span><i class="lg lg-evidence-strong"></i>加分证据</span>
        <span><i class="lg lg-evidence-weak"></i>扣分证据</span>
        <span><i class="lg lg-grammar"></i>语法</span>
        <span><i class="lg lg-word_choice"></i>选词</span>
        <span><i class="lg lg-cohesion"></i>衔接</span>
        <span><i class="lg lg-task"></i>任务</span>
      </div>
    </div>
    <div class="essay-view">${UI.annotatedEssay(r.essay || $('#essay').value, r)}</div>`;

  $('#panelIssues').innerHTML =
    `<div class="block"><h4 class="sub">错误清单（${r.issues.length}）</h4>${UI.issueTable(r.issues)}</div>`
    + (r.lexical_upgrades?.length
      ? `<div class="block"><h4 class="sub">词汇升级</h4>${UI.upgradeTable(r.lexical_upgrades)}</div>` : '');

  $('#panelRewrite').innerHTML =
    `<div class="block"><h4 class="sub">升级到 Band ${r.targetBand} 的版本</h4>${UI.rewriteBlock(r.rewrite)}</div>`
    + (r.rewrite?.reusable_phrases?.length
      ? `<div class="block"><h4 class="sub">可复用的表达</h4>${UI.phraseList(r.rewrite.reusable_phrases)}</div>` : '');

  $('#panelPlan').innerHTML = UI.planBlock(r.plan);

  chatHistory = [];
  $('#chatLog').innerHTML = `<p class="empty">现在可以追问了。比如「第五段的主旨句能不能再具体点」。</p>`;
}

/* ------------------------------ 运行 ------------------------------ */

function setBusy(v) {
  busy = v;
  $('#btnRun').disabled = v;
  $('#btnRun').querySelector('.btn-label').textContent = v ? '评分中…' : '开始评分';
  $('#btnRun').querySelector('.btn-spin').hidden = !v;
}

function showError(msg) {
  const box = $('#errBox');
  box.hidden = false;
  box.textContent = msg;
}

async function run() {
  if (busy) return;
  const essay = $('#essay').value.trim();
  const topic = $('#topic').value.trim();

  $('#errBox').hidden = true;

  if (!essay) return showError('先写点什么再评。');
  if (wordCount(essay) < 40) return showError('太短了，少于 40 词评不出东西。');

  const p = getProvider(S.providerId);
  if (!p.noKey && !S.apiKey) {
    showError('还没配置 API Key。点右上角齿轮填一下。');
    openDrawer('settings');
    return;
  }
  if (!S.model) return showError('还没选模型。设置里选一个，或点「拉取列表」。');

  const cfg = {
    protocol: S.protocol,
    baseUrl: S.baseUrl,
    apiKey: S.apiKey,
    model: S.model,
    providerId: S.providerId,
    mode: S.mode,
  };

  const task = Number(S.task);
  const stageList = [];
  const upsert = (patch) => {
    const i = stageList.findIndex(s => s.key === patch.key);
    if (i >= 0) stageList[i] = { ...stageList[i], ...patch };
    else stageList.push(patch);
    renderStages(stageList);
  };

  setBusy(true);
  renderStages([{ key: 'preflight', label: '预检', state: 'run' }]);
  switchTab('overview');

  try {
    const r = await runEvaluation({
      cfg, task, topic, essay,
      targetBand: S.targetBand ? Number(S.targetBand) : null,
      t1Type: task === 1 ? S.t1Type : null,
      t2Type: task === 2 ? S.t2Type : null,
      mode: S.mode2,
      onStage: upsert,
      onProgress: ({ done, total }) => {
        const s = stageList.find(x => x.key === 'score');
        if (s) { s.detail = `${done}/${total}`; renderStages(stageList); }
      },
    });

    r.essay = essay;
    current = r;
    renderResult(r);

    const saved = history.add({
      ...r, ts: r.ts,
      modelLabel: r.modelLabel,
    });
    refreshHistory(saved.id);
    gotoView('result');
  } catch (e) {
    const msg = e instanceof ApiError ? e.message : (e?.message || String(e));
    showError(msg);
    upsert({ key: 'score', label: '评分', state: 'error', detail: msg.slice(0, 80) });
  } finally {
    setBusy(false);
  }
}

/* ------------------------------ 标签页 ------------------------------ */

function switchTab(name) {
  $$('#resultTabs .tab').forEach(t => t.classList.toggle('on', t.dataset.tab === name));
  $$('.tabpanel').forEach(p => p.classList.toggle('on', p.dataset.panel === name));
}

/* ------------------------------ 视图（移动端） ------------------------------ */

function gotoView(v) {
  $$('.mob-btn[data-view]').forEach(b => b.classList.toggle('on', b.dataset.view === v));
  document.body.dataset.view = v;
}

/* ------------------------------ 抽屉 ------------------------------ */

function openDrawer(id) {
  const el = document.getElementById('drawer' + id[0].toUpperCase() + id.slice(1));
  el.classList.add('open');
  el.setAttribute('aria-hidden', 'false');
  $('#scrim').hidden = false;
  document.body.style.overflow = 'hidden';
}

function closeDrawers() {
  $$('.drawer').forEach(d => { d.classList.remove('open'); d.setAttribute('aria-hidden', 'true'); });
  $('#scrim').hidden = true;
  document.body.style.overflow = '';
}

/* ------------------------------ 历史 ------------------------------ */

function refreshHistory(activeId) {
  const list = history.all();
  $('#historyList').innerHTML = UI.historyList(list, activeId || current?.histId);
  $$('#historyList .hist').forEach(btn => {
    btn.addEventListener('click', () => loadHistory(btn.dataset.id));
  });

  const st = history.stats();
  $('#historyStats').innerHTML = st ? `
    <div class="stat"><b>${st.count}</b><span>篇</span></div>
    <div class="stat"><b>${st.avgT1 != null ? st.avgT1.toFixed(1) : '—'}</b><span>Task1 均分</span></div>
    <div class="stat"><b>${st.avgT2 != null ? st.avgT2.toFixed(1) : '—'}</b><span>Task2 均分</span></div>
    <div class="stat"><b>${st.best.toFixed(1)}</b><span>最高</span></div>` : '';
}

async function loadHistory(id) {
  const h = history.get(id);
  if (!h) return;
  // 历史只存了摘要，完整结果要靠重新评分；这里先把原文填回去并提示
  $('#essay').value = h.essay;
  $('#topic').value = h.topic || '';
  updateCounts();
  closeDrawers();
  showError(`已载入 ${new Date(h.ts).toLocaleString('zh-CN')} 那一篇的原文与题目（当时 ${h.overall?.toFixed(1)} 分）。要重新生成完整诊断，点一次「开始评分」。`);
  gotoView('input');
}

/* ------------------------------ 追问 ------------------------------ */

async function askChat(q) {
  const log = $('#chatLog');
  if (log.querySelector('.empty')) log.innerHTML = '';
  log.insertAdjacentHTML('beforeend', `<div class="msg me">${UI.esc(q)}</div>`);
  const holder = document.createElement('div');
  holder.className = 'msg ai';
  holder.textContent = '…';
  log.appendChild(holder);
  log.scrollTop = log.scrollHeight;

  const cfg = {
    protocol: S.protocol, baseUrl: S.baseUrl, apiKey: S.apiKey,
    model: S.model, providerId: S.providerId, mode: S.mode,
  };
  const msgs = buildChatMessages({
    question: q,
    essay: current?.essay || $('#essay').value,
    topic: $('#topic').value,
    task: Number(S.task),
    result: current,
    history: chatHistory,
  });

  try {
    let acc = '';
    await streamModel(cfg, msgs, (_, full) => {
      acc = full;
      holder.innerHTML = UI.miniMarkdown(full);
      log.scrollTop = log.scrollHeight;
    }, { maxTokens: 1600, temperature: 0.5 });
    chatHistory.push({ role: 'user', content: q });
    chatHistory.push({ role: 'assistant', content: acc });
    if (chatHistory.length > 12) chatHistory = chatHistory.slice(-12);
  } catch (e) {
    holder.classList.add('bad');
    holder.textContent = e.message || String(e);
  }
}

/* ------------------------------ 标注气泡 ------------------------------ */

const KIND_LABEL = {
  grammar: '语法', word_choice: '选词', collocation: '搭配',
  cohesion: '衔接', task: '任务', spelling: '拼写',
  'evidence-weak': '扣分证据', 'evidence-strong': '加分证据',
};

function showTip(mk) {
  const layer = $('#tipLayer');
  layer.innerHTML = '';

  const head = document.createElement('b');
  head.textContent = KIND_LABEL[mk.dataset.kind] || mk.dataset.kind || '';
  layer.appendChild(head);

  if (mk.dataset.fix) {
    const d = document.createElement('div');
    d.className = 'tip-fix';
    d.textContent = '→ ' + mk.dataset.fix;
    layer.appendChild(d);
  }
  if (mk.dataset.why) {
    const d = document.createElement('div');
    d.className = 'tip-why';
    d.textContent = mk.dataset.why;
    layer.appendChild(d);
  }

  layer.hidden = false;

  // 贴着标注定位，碰到窗口边就往里推
  const r = mk.getBoundingClientRect();
  const tw = layer.offsetWidth;
  const th = layer.offsetHeight;
  const pad = 10;

  let left = r.left + r.width / 2 - tw / 2;
  left = Math.max(pad, Math.min(window.innerWidth - tw - pad, left));

  let top = r.top - th - 8;
  if (top < pad) top = r.bottom + 8;
  if (top + th > window.innerHeight - pad) top = Math.max(pad, r.top - th - 8);

  layer.style.left = `${Math.round(left)}px`;
  layer.style.top = `${Math.round(top)}px`;
}

function hideTip() {
  $('#tipLayer').hidden = true;
}

/* ------------------------------ 事件绑定 ------------------------------ */

function bind() {
  /* 任务 / 模式 */
  $$('.seg-btn[data-task]').forEach(b => b.addEventListener('click', () => {
    S.task = Number(b.dataset.task);
    store.save(S);
    syncSeg('task', S.task);
    fillTypeOptions();
    updateCounts();
  }));
  $$('.seg-btn[data-mode]').forEach(b => b.addEventListener('click', () => {
    S.mode2 = b.dataset.mode;
    store.save(S);
    syncSeg('mode', S.mode2);
  }));

  $('#taskType').addEventListener('change', e => {
    if (Number(S.task) === 1) S.t1Type = e.target.value; else S.t2Type = e.target.value;
    store.save(S);
  });

  $('#targetBand').addEventListener('change', e => {
    S.targetBand = e.target.value; store.save(S);
  });

  /* 输入 */
  let saveTimer;
  const onEdit = () => {
    updateCounts();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => draft.save({ topic: $('#topic').value, essay: $('#essay').value }), 600);
  };
  $('#essay').addEventListener('input', onEdit);
  $('#topic').addEventListener('input', onEdit);

  $('#btnClearEssay').addEventListener('click', () => {
    if (!$('#essay').value.trim() || confirm('清空当前作文？')) {
      $('#essay').value = '';
      onEdit();
      $('#essay').focus();
    }
  });

  $('#btnSampleTopic').addEventListener('click', () => {
    $('#topic').value = Number(S.task) === 1
      ? 'The chart below shows the percentage of households in owned and rented accommodation in England and Wales between 1918 and 2011.'
      : 'Some people believe that universities should only offer places to students with the highest grades, while others think everyone should have an equal opportunity to study. Discuss both views and give your own opinion.';
    onEdit();
  });

  /* 运行 */
  $('#btnRun').addEventListener('click', run);

  /* 标签页 */
  $('#resultTabs').addEventListener('click', e => {
    const t = e.target.closest('.tab');
    if (t) switchTab(t.dataset.tab);
  });

  /* 顶栏 */
  $('#btnTheme').addEventListener('click', cycleTheme);
  $('#btnSettings').addEventListener('click', () => openDrawer('settings'));
  $('#btnHistory').addEventListener('click', () => { refreshHistory(); openDrawer('history'); });
  $('#scrim').addEventListener('click', closeDrawers);
  $$('[data-close]').forEach(b => b.addEventListener('click', closeDrawers));
  $('#btnSettingsClose').addEventListener('click', closeDrawers);

  /* 移动端导航 */
  $$('.mob-btn').forEach(b => b.addEventListener('click', () => {
    if (b.dataset.view) gotoView(b.dataset.view);
    else openDrawer(b.dataset.drawer);
  }));

  /* 设置 */
  $('#provider').addEventListener('change', e => {
    S.keys = S.keys || {};
    if (S.apiKey) S.keys[S.providerId] = S.apiKey;
    loadProviderIntoForm(e.target.value);
  });
  $('#baseUrl').addEventListener('change', e => { S.baseUrl = e.target.value.trim(); store.save(S); });
  $('#apiKey').addEventListener('change', e => {
    S.apiKey = e.target.value.trim();
    S.keys = S.keys || {};
    S.keys[S.providerId] = S.apiKey;
    store.save(S);
  });
  $('#model').addEventListener('change', e => { S.model = e.target.value.trim(); store.save(S); updateModelTag(); });
  $('#runMode').addEventListener('change', e => { S.mode = e.target.value; store.save(S); });

  $('#btnReveal').addEventListener('click', () => {
    const el = $('#apiKey');
    el.type = el.type === 'password' ? 'text' : 'password';
    $('#btnReveal').textContent = el.type === 'password' ? '显示' : '隐藏';
  });

  $('#btnFetchModels').addEventListener('click', async () => {
    const btn = $('#btnFetchModels');
    btn.textContent = '…';
    try {
      const ms = await listModels({
        protocol: S.protocol, baseUrl: S.baseUrl, apiKey: S.apiKey, mode: S.mode,
      });
      const dl = $('#modelList');
      dl.innerHTML = ms.map(m => `<option value="${UI.esc(m)}">`).join('');
      btn.textContent = `${ms.length} 个`;
      if (ms.length && !ms.includes(S.model)) {
        S.model = ms[0];
        $('#model').value = ms[0];
        store.save(S); updateModelTag();
      }
    } catch (e) {
      btn.textContent = '失败';
      $('#testResult').textContent = e.message;
    }
    setTimeout(() => { if (btn.textContent === '失败') btn.textContent = '拉取列表'; }, 2500);
  });

  $('#btnTest').addEventListener('click', async () => {
    const out = $('#testResult');
    out.textContent = '测试中…';
    try {
      const r = await testConnection({
        protocol: S.protocol, baseUrl: S.baseUrl, apiKey: S.apiKey,
        model: S.model, providerId: S.providerId, mode: S.mode,
      });
      out.textContent = `通了 · ${r.ms} ms · 回显「${r.text}」`;
      out.className = 'note ok';
    } catch (e) {
      out.textContent = e.message;
      out.className = 'note bad';
    }
  });

  /* 数据 */
  $('#btnExport').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(exportAll(), null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `ielts-writing-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
  });
  $('#btnImport').addEventListener('click', () => $('#importFile').click());
  $('#importFile').addEventListener('change', async e => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      importAll(JSON.parse(await f.text()));
      Object.assign(S, store.load());
      refreshHistory();
      alert('导入完成');
    } catch (err) {
      alert('导入失败：' + err.message);
    }
  });
  $('#btnReset').addEventListener('click', () => {
    if (!confirm('清空所有本地设置与历史记录？Key 也会被删掉。')) return;
    localStorage.clear();
    location.reload();
  });

  /* 追问 */
  $('#chatForm').addEventListener('submit', e => {
    e.preventDefault();
    const q = $('#chatInput').value.trim();
    if (!q || busy) return;
    $('#chatInput').value = '';
    askChat(q);
  });

  /* 标注气泡：事件委托，标注重绘后不用重新绑定 */
  const panels = $('.tab-panels');
  panels.addEventListener('pointerover', e => {
    const mk = e.target.closest?.('.mk');
    if (mk) showTip(mk);
  });
  panels.addEventListener('pointerout', e => {
    if (e.target.closest?.('.mk')) hideTip();
  });
  panels.addEventListener('focusin', e => {
    const mk = e.target.closest?.('.mk');
    if (mk) showTip(mk);
  });
  panels.addEventListener('focusout', hideTip);
  window.addEventListener('scroll', hideTip, { passive: true });

  /* 快捷键 */
  document.addEventListener('keydown', e => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); run(); }
    if (e.key === 'Escape') closeDrawers();
  });
}

/* ------------------------------ 启动 ------------------------------ */

async function boot() {
  applyTheme(S.theme || 'auto');
  fillProviders();
  fillTypeOptions();
  loadProviderIntoForm(S.providerId, { keepKey: true, keepModel: true });
  S.apiKey = S.keys?.[S.providerId] || S.apiKey || '';
  $('#apiKey').value = S.apiKey;
  $('#runMode').value = S.mode || 'proxy';

  syncSeg('task', S.task);
  syncSeg('mode', S.mode2 || 'standard');
  $('#targetBand').value = S.targetBand || '';

  const d = draft.load();
  $('#topic').value = d.topic || '';
  $('#essay').value = d.essay || '';
  updateCounts();

  bind();
  await detectProxy();
  refreshHistory();
  gotoView('input');

  if (!S.apiKey && getProvider(S.providerId).noKey !== true) {
    setTimeout(() => openDrawer('settings'), 400);
  }
}

boot();

// 便于在控制台排查
window.__ielts = { get current() { return current; }, S };
