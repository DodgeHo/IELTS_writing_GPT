/**
 * store.js — 本地存储
 *
 * 全部留在浏览器里，不上传任何服务器。Key 也一样。
 * localStorage 会被同源页面读到，所以别在公共电脑上存生产 Key。
 */

const K = {
  settings: 'ielts.v2.settings',
  history: 'ielts.v2.history',
  draft: 'ielts.v2.draft',
};

const DEFAULTS = {
  providerId: 'deepseek',
  protocol: 'openai',
  baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-chat',
  apiKey: '',
  mode: 'proxy',
  task: 2,
  mode2: 'standard',      // 评分模式 standard | deep
  targetBand: '',
  theme: 'auto',
  t1Type: 'trend',
  t2Type: 'opinion',
};

function read(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (_) {
    return fallback;
  }
}

function write(key, val) {
  try {
    localStorage.setItem(key, JSON.stringify(val));
    return true;
  } catch (e) {
    console.warn('写入本地存储失败（可能超配额）', e);
    return false;
  }
}

export const settings = {
  load() { return { ...DEFAULTS, ...read(K.settings, {}) }; },
  save(s) { return write(K.settings, s); },
  reset() { localStorage.removeItem(K.settings); return { ...DEFAULTS }; },
};

export const draft = {
  load() { return read(K.draft, { topic: '', essay: '' }); },
  save(d) { return write(K.draft, d); },
};

export const history = {
  all() { return read(K.history, []); },

  add(entry) {
    const list = history.all();
    // 只存必要字段，范文很长，占配额
    const compact = {
      id: entry.ts + '-' + Math.random().toString(36).slice(2, 7),
      ts: entry.ts,
      task: entry.task,
      topic: (entry.topic || '').slice(0, 400),
      essay: entry.essay,
      bands: entry.bands,
      overall: entry.overall,
      wordCount: entry.lengthCheck?.have ?? 0,
      typeLabel: entry.typeLabel || '',
      mode: entry.mode,
      summary_cn: entry.summary_cn || '',
      model: entry.modelLabel || '',
    };
    list.unshift(compact);
    // 上限 24 篇，超出丢最老的
    while (list.length > 24) list.pop();
    if (!write(K.history, list)) {
      // 配额炸了就从最老的开始砍
      while (list.length > 4 && !write(K.history, list)) list.pop();
    }
    return compact;
  },

  get(id) { return history.all().find(h => h.id === id); },

  remove(id) {
    write(K.history, history.all().filter(h => h.id !== id));
  },

  clear() { localStorage.removeItem(K.history); },

  stats() {
    const list = history.all();
    if (!list.length) return null;
    const byTask = { 1: [], 2: [] };
    for (const h of list) if (h.overall != null) byTask[h.task]?.push(h.overall);
    const avg = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
    return {
      count: list.length,
      avgT1: avg(byTask[1]),
      avgT2: avg(byTask[2]),
      best: Math.max(...list.map(h => h.overall ?? 0)),
      trend: list.slice(0, 8).reverse().map(h => ({ ts: h.ts, overall: h.overall })),
    };
  },
};

export function exportAll() {
  return {
    exportedAt: new Date().toISOString(),
    version: 2,
    settings: { ...settings.load(), apiKey: '' }, // 导出不带 Key
    history: history.all(),
  };
}

export function importAll(obj) {
  if (!obj || typeof obj !== 'object') throw new Error('文件格式不对');
  if (obj.settings) {
    const cur = settings.load();
    settings.save({ ...cur, ...obj.settings, apiKey: cur.apiKey });
  }
  if (Array.isArray(obj.history)) write(K.history, obj.history.slice(0, 24));
}
