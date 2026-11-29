# IELTS Writing 陪练 · v2

按 IELTS 官方公开的 band descriptors 逐维度诊断，每一个扣分点都要能在你的原文里找到依据。
纯前端 + 一个零依赖的本地代理，没有构建步骤，没有第三方 CDN。

> 2026-11-29 起本仓库的根目录就是新版。旧版已归档到 `legacy/`，说明见 [legacy/README.md](legacy/README.md)。

---

## 跑起来

```bash
python server.py
```

浏览器打开 `http://localhost:8787`，右上角齿轮填 API Key。

手机要和电脑连同一个 Wi-Fi，打开终端里打印的那个 `http://192.168.x.x:8787` 地址。
Key 可以只在电脑上填一次：把 `server_keys.example.json` 复制成 `server_keys.json`，
手机端留空 Key 也能用（请求由电脑代发）。

> `server_keys.json` 已经在 `.gitignore` 里，不会被提交。

没有 Python 也能跑：直接用任意静态服务器托管仓库根目录，界面会退化成「浏览器直连」模式。
直连要求对方返回 CORS 头——OpenAI、Claude、Gemini、OpenRouter 可以；
DeepSeek、智谱、百炼、火山这些国内服务不行，必须走代理。

> 不要直接双击 `index.html`。页面用的是 ES modules，`file://` 协议下浏览器会拦掉模块加载。

---

## 和旧版比，改了什么

旧版是「把 6 个提示词依次丢给模型，把返回的 markdown 拼起来」。能用，但有五个硬伤：

| 问题 | 旧版 | 现在 |
|---|---|---|
| 评分依据 | 提示词里手写的一段「4-8 分」描述 | 官方 band descriptors 全档位（4–9），英文原文 + 中文对照 |
| 引用可信度 | 模型说哪句错就是哪句 | 每处引用都要能在原文里**逐字定位**，定位不到直接剔除并告诉你剔了几条 |
| 分数计算 | 模型自己算平均 | 代码算。半分取整、Task2 双权重、字数惩罚，都不交给模型 |
| 调用次数 | 6 次串行（慢，且中途失败整篇作废） | 标准 3 次 / 精评 7 次（4 路并行），单路失败只少一个维度 |
| 维度标签 | 文件名与内容错位（`_cc.txt` 里写的是任务回应） | 按任务类型取对应描述符：Task 1 用 Task Achievement，Task 2 用 Task Response |

### 流水线

```
预检（代码）      词数、字数惩罚、题型判定 —— 能用代码算的不问模型
   ↓
评分（模型）      先写分析再给分；每处证据必须是原文子串
   ↓
核对（代码）      引用逐字定位，假的剔除；四项均值、半分取整
   ↓
教练（模型，并行） 重写范文（保留你的观点）+ 下一篇行动计划
```

两个模式：

- **标准**：1 次调用评完四项。快、便宜，日常练一篇够用。
- **精评**：4 路并行，每次只喂一个维度的档位表，注意力不被稀释；
  再花一次调用把四份诊断压成总评。贵一些，但单维度评分明显更稳。

---

## 支持的 AI

预设里带了这些，选完自动填好地址和协议，只需要 Keys：

**国际** OpenAI · Anthropic Claude · Google Gemini · xAI Grok · Mistral · Groq · OpenRouter · Together
**国内** DeepSeek · 阿里百炼（通义千问）· 智谱 GLM · Kimi · 火山方舟（豆包）· 硅基流动 · 腾讯混元 · 百度千帆 · MiniMax · 讯飞星火 · 阶跃星辰
**本地** Ollama · LM Studio
**自定义** 任何 OpenAI 兼容的中转站

三条协议覆盖全部：`openai`（`/chat/completions`）、`anthropic`（`/messages`）、`gemini`（`/models/{model}:generateContent`）。

模型名一定会过时，所以列表不是硬编码的——设置里点「拉取列表」，直接问服务商 `/models` 要真实可用的模型。

---

## 文件

```
index.html            单页骨架
assets/app.css        手写样式，深浅主题 + 三档响应式 + 打印样式
assets/ielts.js       官方 band descriptors、题型判定、提示词构建
assets/checks.js      确定性校验：词数、引用定位、分数、JSON 容错
assets/api.js         三条协议的请求构造与适配
assets/presets.js     供应商预设
assets/pipeline.js    流水线编排
assets/store.js       localStorage 持久化
assets/ui.js          渲染（手写 SVG 雷达图与分数环）
assets/main.js        装配
server.py             静态服务 + /api/chat 代理（标准库，零依赖）
legacy/               2026-11-29 归档的旧版，见 legacy/README.md
```

部署到 GitHub Pages 时只上传 `index.html` 与 `assets/`，
`legacy/`、`server.py`、`server_keys.json` 都不进构建产物。

---

## 已知边界

- **估分不是成绩。** 任何 LLM 评分都和真人考官有系统性偏差，不同模型之间也可能差半分。
  这个工具的价值在于「指出证据 + 给出可执行的下一步」，不在于那个数字。
- **字数统计**按空格切分、连字符算一个词，与雅思笔阅卷口径一致；但官方从未公布扣分公式，
  所以只报「差多少词」，不猜扣几分。
- **精评模式**在弱模型上不一定更好——如果模型连单项档位表都读不明白，四路并行只会让四次都跑偏。
  遇到这种情况先换模型。
- 历史记录只存摘要（分数 + 原文 + 题目），完整诊断要重新跑一次。这是为了不撑爆 localStorage。
