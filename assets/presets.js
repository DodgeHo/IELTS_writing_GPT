/**
 * presets.js — AI 供应商预设
 *
 * 三条协议就够覆盖几乎所有服务：
 *   openai    → POST {base}/chat/completions, Authorization: Bearer
 *   anthropic → POST {base}/messages, x-api-key + anthropic-version
 *   gemini    → POST {base}/models/{model}:generateContent, x-goog-api-key
 *
 * 模型名一定会过时，所以这里的 models 只是「占位建议」。
 * 界面上有「刷新模型列表」按钮，直接问各家 /models 端点要真实列表——
 * 与其维护一份会烂掉的名单，不如让程序自己去看。
 *
 * direct: 是否允许浏览器直连（受各家 CORS 策略限制，标 false 的走本地代理）
 */

export const PROTOCOLS = {
  openai: { label: 'OpenAI 兼容', hint: '绝大多数国内外服务都用这套' },
  anthropic: { label: 'Anthropic Messages', hint: 'Claude 原生协议' },
  gemini: { label: 'Google Gemini', hint: 'Generative Language API' },
};

export const PROVIDERS = [
  /* ---------------- 国际 ---------------- */
  {
    id: 'openai', name: 'OpenAI', protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    models: ['gpt-5.1', 'gpt-5-mini', 'gpt-4.1'],
    keyUrl: 'https://platform.openai.com/api-keys',
    direct: true, group: '国际',
  },
  {
    id: 'anthropic', name: 'Anthropic Claude', protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    models: ['claude-sonnet-4-6', 'claude-opus-4-6', 'claude-haiku-4-5'],
    keyUrl: 'https://console.anthropic.com/settings/keys',
    direct: true, group: '国际',
    note: '浏览器直连需要 anthropic-dangerous-direct-browser-access 头，已自动附带。',
  },
  {
    id: 'gemini', name: 'Google Gemini', protocol: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    models: ['gemini-2.5-pro', 'gemini-2.5-flash'],
    keyUrl: 'https://aistudio.google.com/apikey',
    direct: true, group: '国际',
  },
  {
    id: 'xai', name: 'xAI Grok', protocol: 'openai',
    baseUrl: 'https://api.x.ai/v1',
    models: ['grok-4', 'grok-3'],
    keyUrl: 'https://console.x.ai',
    direct: true, group: '国际',
  },
  {
    id: 'mistral', name: 'Mistral', protocol: 'openai',
    baseUrl: 'https://api.mistral.ai/v1',
    models: ['mistral-large-latest', 'mistral-medium-latest'],
    keyUrl: 'https://console.mistral.ai/api-keys',
    direct: true, group: '国际',
  },
  {
    id: 'groq', name: 'Groq', protocol: 'openai',
    baseUrl: 'https://api.groq.com/openai/v1',
    models: ['llama-3.3-70b-versatile', 'openai/gpt-oss-120b'],
    keyUrl: 'https://console.groq.com/keys',
    direct: true, group: '国际',
    note: '推理极快，适合跑「精评」模式的四次并行调用。',
  },
  {
    id: 'openrouter', name: 'OpenRouter', protocol: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    models: ['anthropic/claude-sonnet-4.6', 'openai/gpt-5.1', 'google/gemini-2.5-pro'],
    keyUrl: 'https://openrouter.ai/keys',
    direct: true, group: '国际',
    note: '一个 Key 通吃上百个模型，模型名写成 厂商/模型 的形式。',
  },
  {
    id: 'together', name: 'Together AI', protocol: 'openai',
    baseUrl: 'https://api.together.xyz/v1',
    models: ['meta-llama/Llama-3.3-70B-Instruct-Turbo'],
    keyUrl: 'https://api.together.ai/settings/api-keys',
    direct: true, group: '国际',
  },

  /* ---------------- 国内 ---------------- */
  {
    id: 'deepseek', name: 'DeepSeek 深度求索', protocol: 'openai',
    baseUrl: 'https://api.deepseek.com',
    models: ['deepseek-chat', 'deepseek-reasoner'],
    keyUrl: 'https://platform.deepseek.com/api_keys',
    direct: false, group: '国内',
    note: '地址不带 /v1。reasoner 会先输出思维链，评分类任务建议用 chat。',
  },
  {
    id: 'dashscope', name: '阿里百炼 · 通义千问', protocol: 'openai',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    models: ['qwen-plus', 'qwen-max', 'qwen3-max'],
    keyUrl: 'https://bailian.console.aliyun.com',
    direct: false, group: '国内',
    note: 'Key 与地域绑定，跨区调用会 401。',
  },
  {
    id: 'zhipu', name: '智谱 GLM', protocol: 'openai',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    models: ['glm-4.6', 'glm-4-plus', 'glm-4-flash'],
    keyUrl: 'https://open.bigmodel.cn/usercenter/apikeys',
    direct: false, group: '国内',
  },
  {
    id: 'moonshot', name: 'Kimi · 月之暗面', protocol: 'openai',
    baseUrl: 'https://api.moonshot.cn/v1',
    models: ['kimi-k2-turbo-preview', 'moonshot-v1-128k'],
    keyUrl: 'https://platform.moonshot.cn/console/api-keys',
    direct: false, group: '国内',
  },
  {
    id: 'ark', name: '火山方舟 · 豆包', protocol: 'openai',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    models: [],
    keyUrl: 'https://console.volcengine.com/ark',
    direct: false, group: '国内',
    note: '模型名要填推理接入点 ID（ep-xxxxxxxx），不是模型名。',
  },
  {
    id: 'siliconflow', name: '硅基流动 SiliconFlow', protocol: 'openai',
    baseUrl: 'https://api.siliconflow.cn/v1',
    models: ['deepseek-ai/DeepSeek-V3', 'Qwen/Qwen2.5-72B-Instruct'],
    keyUrl: 'https://cloud.siliconflow.cn/account/ak',
    direct: false, group: '国内',
    note: '模型名带 厂商/ 前缀。',
  },
  {
    id: 'hunyuan', name: '腾讯混元', protocol: 'openai',
    baseUrl: 'https://api.hunyuan.cloud.tencent.com/v1',
    models: ['hunyuan-turbos-latest', 'hunyuan-t1-latest'],
    keyUrl: 'https://console.cloud.tencent.com/hunyuan/api-key',
    direct: false, group: '国内',
  },
  {
    id: 'qianfan', name: '百度千帆 · 文心', protocol: 'openai',
    baseUrl: 'https://qianfan.baidubce.com/v2',
    models: ['ernie-4.5-turbo-128k', 'ernie-speed-128k'],
    keyUrl: 'https://console.bce.baidu.com/iam/#/iam/apikey/list',
    direct: false, group: '国内',
    note: 'v2 端点要静态 API Key（Bearer），不是老版的 AK/SK 换 access_token。',
  },
  {
    id: 'minimax', name: 'MiniMax', protocol: 'openai',
    baseUrl: 'https://api.minimax.chat/v1',
    models: ['MiniMax-Text-01', 'abab6.5s-chat'],
    keyUrl: 'https://platform.minimaxi.com/user-center/basic-information/interface-key',
    direct: false, group: '国内',
  },
  {
    id: 'spark', name: '讯飞星火', protocol: 'openai',
    baseUrl: 'https://spark-api-open.xf-yun.com/v1',
    models: ['generalv3.5', '4.0Ultra'],
    keyUrl: 'https://console.xfyun.cn/services/bmx1',
    direct: false, group: '国内',
  },
  {
    id: 'stepfun', name: '阶跃星辰 StepFun', protocol: 'openai',
    baseUrl: 'https://api.stepfun.com/v1',
    models: ['step-2-16k', 'step-1-flash'],
    keyUrl: 'https://platform.stepfun.com/interface-key',
    direct: false, group: '国内',
  },

  /* ---------------- 本地 ---------------- */
  {
    id: 'ollama', name: 'Ollama（本机）', protocol: 'openai',
    baseUrl: 'http://localhost:11434/v1',
    models: ['qwen2.5:14b', 'llama3.1:8b'],
    keyUrl: 'https://ollama.com/download',
    direct: true, group: '本地',
    noKey: true,
    note: '需要设 OLLAMA_ORIGINS=* 才允许网页访问。首屏首次加载较慢。',
  },
  {
    id: 'lmstudio', name: 'LM Studio（本机）', protocol: 'openai',
    baseUrl: 'http://localhost:1234/v1',
    models: [],
    keyUrl: 'https://lmstudio.ai',
    direct: true, group: '本地',
    noKey: true,
    note: '在 LM Studio 里打开 Local Server 并允许 CORS。',
  },
  {
    id: 'custom', name: '自定义站点', protocol: 'openai',
    baseUrl: '',
    models: [],
    direct: true, group: '自定义',
    note: '任何 OpenAI 兼容的中转站都能填。base_url 一般以 /v1 结尾。',
  },
];

export function getProvider(id) {
  return PROVIDERS.find(p => p.id === id) || PROVIDERS[PROVIDERS.length - 1];
}

/** 分组，用于下拉框 */
export function groupedProviders() {
  const groups = {};
  for (const p of PROVIDERS) {
    (groups[p.group] = groups[p.group] || []).push(p);
  }
  return groups;
}
