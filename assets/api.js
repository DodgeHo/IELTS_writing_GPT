/**
 * api.js — 多供应商适配层
 *
 * 两种运行模式：
 *   proxy  —— 请求发到本地 server.py 的 /api/chat，由它转发。
 *             优点：不吃 CORS、可以只在服务端存 Key、手机连同一 Wi-Fi 也能用。
 *   direct —— 浏览器直连供应商。只有对方给了 CORS 头才走得通。
 *
 * 不认识 response_format：各家对 JSON 模式的支持程度不一，硬塞会 400。
 * 统一靠提示词约定 + checks.js 里的容错解析，稳得多。
 */

// 90000 而非 180000：Cloudflare 对回源请求的硬上限是 100s，
// 超了浏览器只会拿到 524，而上游其实已经跑完、token 照扣。
const TIMEOUT_MS = 90000;

/**
 * 本站 API 基址。
 * 用 import.meta.url 推：api.js 恒在 <应用根>/assets/api.js，所以 ../api/ 恒等于应用根下的 api/。
 * 这样根站部署（/api/）与子路径部署（/ielts/writing/api/）都不需要改代码，
 * 也不受页面 URL 是否带尾斜杠影响。
 * 写成 './api/chat' 会被解析成 assets/api/chat，是错的。
 */
const API_BASE = new URL('../api/', import.meta.url);

/** 代理握手魔数：只有真 server.py 会回这个字段，静态服务器的 200 HTML 不可能碰巧撞上 */
export const PROXY_MARK = 'ielts-writing-proxy';

export const apiUrl = (name, search = '') =>
  API_BASE.pathname.replace(/\/+$/, '') + '/' + String(name).replace(/^\/+/, '') + search;

export class ApiError extends Error {
  constructor(message, { status, body, provider } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
    this.provider = provider;
  }
}

function joinUrl(base, path) {
  return String(base || '').replace(/\/+$/, '') + path;
}

function splitSystem(messages) {
  const sys = messages.filter(m => m.role === 'system').map(m => m.content).join('\n\n');
  const rest = messages.filter(m => m.role !== 'system');
  return { sys, rest };
}

/* --------------------------- 请求构造 --------------------------- */

export function buildRequest(cfg, messages, opts = {}) {
  const { protocol, baseUrl, model, apiKey } = cfg;
  const temperature = opts.temperature ?? 0.3;
  const maxTokens = opts.maxTokens ?? 4096;
  const stream = !!opts.stream;

  if (protocol === 'anthropic') {
    const { sys, rest } = splitSystem(messages);
    return {
      url: joinUrl(baseUrl, '/messages'),
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey || '',
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: {
        model,
        max_tokens: maxTokens,
        temperature,
        ...(sys ? { system: sys } : {}),
        ...(stream ? { stream: true } : {}),
        messages: rest.map(m => ({
          role: m.role === 'assistant' ? 'assistant' : 'user',
          content: m.content,
        })),
      },
    };
  }

  if (protocol === 'gemini') {
    const { sys, rest } = splitSystem(messages);
    const path = stream
      ? `/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`
      : `/models/${encodeURIComponent(model)}:generateContent`;
    return {
      url: joinUrl(baseUrl, path),
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey || '',
      },
      body: {
        ...(sys ? { systemInstruction: { parts: [{ text: sys }] } } : {}),
        contents: rest.map(m => ({
          role: m.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: m.content }],
        })),
        generationConfig: {
          temperature,
          maxOutputTokens: maxTokens,
        },
      },
    };
  }

  // openai 兼容
  return {
    url: joinUrl(baseUrl, '/chat/completions'),
    headers: {
      'Content-Type': 'application/json',
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    },
    body: {
      model,
      messages: messages.map(m => ({ role: m.role, content: m.content })),
      temperature,
      max_tokens: maxTokens,
      ...(stream ? { stream: true } : {}),
    },
  };
}

/* --------------------------- 响应解析 --------------------------- */

export function extractText(data, protocol) {
  if (!data) return '';
  if (protocol === 'anthropic') {
    const blocks = Array.isArray(data.content) ? data.content : [];
    return blocks.filter(b => b.type === 'text').map(b => b.text).join('').trim();
  }
  if (protocol === 'gemini') {
    const cands = data.candidates || [];
    if (!cands.length) {
      const reason = data.promptFeedback?.blockReason;
      throw new ApiError(reason ? `Gemini 拒绝生成：${reason}` : 'Gemini 无返回内容');
    }
    const parts = cands[0]?.content?.parts || [];
    return parts.map(p => p.text || '').join('').trim();
  }
  const choice = data.choices?.[0];
  if (!choice) {
    if (data.error) throw new ApiError(data.error.message || JSON.stringify(data.error));
    throw new ApiError('响应中没有 choices');
  }
  const msg = choice.message || {};
  const text = msg.content ?? choice.text ?? '';
  if (!text && msg.reasoning_content) {
    throw new ApiError('该模型只返回了思维链（reasoning_content），请在设置里换一个非推理模型');
  }
  return String(text).trim();
}

function errorFromBody(text, status, provider) {
  let msg = `HTTP ${status}`;
  try {
    const j = JSON.parse(text);
    const e = j.error || j;
    msg = e.message || e.msg || e.error_msg || (typeof e === 'string' ? e : msg);
    if (e.type) msg = `${e.type}: ${msg}`;
  } catch (_) {
    if (text) msg = `${msg} — ${text.slice(0, 300)}`;
  }
  if (status === 401 || status === 403) msg += '（Key 无效、无权限或地域不匹配）';
  if (status === 404) msg += '（端点或模型名不存在，检查 base_url 与 model）';
  if (status === 429) msg += '（限流或额度用尽）';
  return new ApiError(msg, { status, body: text, provider });
}

function friendlyNetworkError(err, viaProxy) {
  const m = String(err?.message || err);
  if (/Failed to fetch|NetworkError|Load failed/i.test(m)) {
    if (viaProxy) {
      return new ApiError(
        '连不上代理。本站的代理没在跑（或网络被挡），把运行模式切成「浏览器直连」再试。',
        { body: m }
      );
    }
    return new ApiError(
      '请求被浏览器拦下了。多半是对方没有返回 CORS 头——把运行模式切到「本站代理」再试。',
      { body: m }
    );
  }
  if (/aborted|AbortError/i.test(m)) return new ApiError('请求超时或被取消');
  return new ApiError(m);
}

/* --------------------------- 单次调用 --------------------------- */

export async function callModel(cfg, messages, opts = {}) {
  const mode = cfg.mode || 'proxy';
  const req = buildRequest(cfg, messages, opts);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeout || TIMEOUT_MS);

  let url, headers, body;
  if (mode === 'proxy') {
    url = apiUrl('chat');
    headers = { 'Content-Type': 'application/json' };
    body = JSON.stringify({
      protocol: cfg.protocol,
      baseUrl: cfg.baseUrl,
      apiKey: cfg.apiKey,
      providerId: cfg.providerId,
      model: cfg.model,
      messages,
      maxTokens: opts.maxTokens ?? 4096,
      temperature: opts.temperature ?? 0.3,
      stream: false,
    });
  } else {
    url = req.url;
    headers = req.headers;
    body = JSON.stringify(req.body);
  }

  try {
    const res = await fetch(url, { method: 'POST', headers, body, signal: ctrl.signal });
    const text = await res.text();
    if (!res.ok) throw errorFromBody(text, res.status, cfg.providerId);

    let data;
    try {
      data = JSON.parse(text);
    } catch (_) {
      throw new ApiError('返回的不是 JSON：' + text.slice(0, 200));
    }

    // 代理模式下，server.py 会把原始结构原样转回，所以仍按协议解析
    const out = extractText(data, cfg.protocol);
    if (!out) throw new ApiError('模型返回了空内容');
    return { text: out, usage: data.usage || null, raw: data };
  } catch (e) {
    if (e instanceof ApiError) throw e;
    throw friendlyNetworkError(e, mode === 'proxy');
  } finally {
    clearTimeout(timer);
  }
}

/* --------------------------- 流式调用 --------------------------- */

/** 通用 SSE 解析：只认 data: 行，按协议挖出增量文本 */
function sseText(payload, protocol) {
  if (!payload || payload === '[DONE]') return '';
  let j;
  try { j = JSON.parse(payload); } catch (_) { return ''; }
  if (protocol === 'anthropic') {
    if (j.type === 'content_block_delta') return j.delta?.text || '';
    return '';
  }
  if (protocol === 'gemini') {
    const parts = j.candidates?.[0]?.content?.parts;
    return parts ? parts.map(p => p.text || '').join('') : '';
  }
  return j.choices?.[0]?.delta?.content || '';
}

export async function streamModel(cfg, messages, onDelta, opts = {}) {
  const mode = cfg.mode || 'proxy';
  const req = buildRequest(cfg, messages, { ...opts, stream: true });
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeout || TIMEOUT_MS);

  let url, headers, body;
  if (mode === 'proxy') {
    url = apiUrl('chat');
    headers = { 'Content-Type': 'application/json' };
    body = JSON.stringify({
      protocol: cfg.protocol, baseUrl: cfg.baseUrl, apiKey: cfg.apiKey,
      providerId: cfg.providerId, model: cfg.model, messages,
      maxTokens: opts.maxTokens ?? 4096, temperature: opts.temperature ?? 0.5, stream: true,
    });
  } else {
    url = req.url; headers = req.headers; body = JSON.stringify(req.body);
  }

  try {
    const res = await fetch(url, { method: 'POST', headers, body, signal: ctrl.signal });
    if (!res.ok) throw errorFromBody(await res.text(), res.status, cfg.providerId);

    const ct = res.headers.get('content-type') || '';
    if (!ct.includes('event-stream')) {
      // 对方没给流，退化成整段
      const data = await res.json();
      const out = extractText(data, cfg.protocol);
      onDelta(out, out);
      return out;
    }

    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    let acc = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop() || '';
      for (const line of lines) {
        const t = line.trim();
        if (!t.startsWith('data:')) continue;
        const piece = sseText(t.slice(5).trim(), cfg.protocol);
        if (piece) {
          acc += piece;
          onDelta(piece, acc);
        }
      }
    }
    return acc;
  } catch (e) {
    if (e instanceof ApiError) throw e;
    throw friendlyNetworkError(e, mode === 'proxy');
  } finally {
    clearTimeout(timer);
  }
}

/* --------------------------- 辅助接口 --------------------------- */

export async function listModels(cfg) {
  const mode = cfg.mode || 'proxy';
  if (mode === 'proxy') {
    // POST 而不是 GET：Key 放 query string 会进 nginx access.log、CF 日志和浏览器历史。
    const res = await fetch(apiUrl('models'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        protocol: cfg.protocol, baseUrl: cfg.baseUrl, apiKey: cfg.apiKey || '',
      }),
      signal: AbortSignal.timeout(30000),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(j.error || '取模型列表失败', { status: res.status });
    return j.models || [];
  }

  let url, headers;
  if (cfg.protocol === 'anthropic') {
    url = joinUrl(cfg.baseUrl, '/models?limit=100');
    headers = { 'x-api-key': cfg.apiKey, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' };
  } else if (cfg.protocol === 'gemini') {
    url = joinUrl(cfg.baseUrl, `/models?key=${encodeURIComponent(cfg.apiKey)}`);
    headers = {};
  } else {
    url = joinUrl(cfg.baseUrl, '/models');
    headers = cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {};
  }

  const res = await fetch(url, { headers });
  const j = await res.json();
  if (!res.ok) throw new ApiError(j.error?.message || '取模型列表失败');

  if (cfg.protocol === 'gemini') {
    return (j.models || [])
      .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
      .map(m => String(m.name).replace(/^models\//, ''));
  }
  if (cfg.protocol === 'anthropic') {
    return (j.data || []).map(m => m.id);
  }
  return (j.data || []).map(m => m.id).sort();
}

/** 用最小的 token 预算试一下能不能通 */
export async function testConnection(cfg) {
  const t0 = performance.now();
  const r = await callModel(cfg, [
    { role: 'user', content: 'Reply with exactly: OK' },
  ], { maxTokens: 16, temperature: 0 });
  return {
    ms: Math.round(performance.now() - t0),
    text: r.text.slice(0, 40),
  };
}
