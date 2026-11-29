#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
server.py — 本地服务 + API 代理

为什么需要它：
  1. 国内大部分服务（DeepSeek / 智谱 / 百炼 / 火山…）不返回 CORS 头，
     浏览器直接 fetch 会被拦下。走本机转发就没这个问题。
  2. 手机连同一个 Wi-Fi 打开 http://<你的内网IP>:8787 就能用，
     Key 留在电脑上（放进 server_keys.json，前端不用填）。

用法：
    python server.py                     # 本机开发：8787，只监听 127.0.0.1
    python server.py --port 9000
    python server.py --host 0.0.0.0      # 明确要给局域网/手机用
    python server.py --api-only --host 127.0.0.1 --port 8788
                                         # 生产：只做代理，不提供静态文件

生产部署（anlan.store/ielts/writing/）用最后一种：
  nginx 把 /ielts/writing/api/ 反代到 127.0.0.1:8788/api/，静态文件由 nginx 直接发。
  公开到公网后以下三条是底线，不要放宽：
    · 不加载 server_keys.json —— 服务端持 Key 等于把额度发给全网
    · Origin 白名单 —— 只有自己的站点能调
    · 上游只允许 https:443 且拒绝私网地址 —— 否则就是一台 SSRF 跳板

零依赖，只用标准库。不需要 pip install。
"""

import argparse
import ipaddress
import json
import os
import socket
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import deque
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from pathlib import Path

ROOT = Path(__file__).resolve().parent
# 新版把页面放在仓库根目录；旧结构（web/ 子目录）也兼容，两个位置都认
WEB = ROOT / "web" if (ROOT / "web" / "index.html").exists() else ROOT
KEYS_FILE = ROOT / "server_keys.json"

VERBOSE = False
API_ONLY = False
ALLOW_SERVER_KEYS = False
ALLOWED_ORIGINS = set()
DEV_ORIGINS = set()

# 请求体上限：一篇作文 + 提示词远到不了 256KB
BODY_LIMIT = 256 * 1024
MAX_MESSAGES = 32
MAX_TOTAL_CHARS = 120_000
UPSTREAM_TIMEOUT = 85          # < nginx 的 90s，< Cloudflare 的 100s 硬上限
MODELS_TIMEOUT = 30

# 并发上限：每个请求占一个线程，不设限等于把机器交出去
SEM = threading.BoundedSemaphore(6)

# 简易令牌桶：30 次 / 60 秒 / 每个来源 IP
RATE_WINDOW = 60
RATE_MAX = 30
_rate_lock = threading.Lock()
_rate_hits = {}

# 私网 / 保留网段：上游解析到这些地址一律拒绝
PRIVATE_NETS = [
    ipaddress.ip_network(n) for n in (
        "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8",
        "169.254.0.0/16", "172.16.0.0/12", "192.0.0.0/24", "192.168.0.0/16",
        "198.18.0.0/15", "224.0.0.0/4", "240.0.0.0/4",
        "::1/128", "fc00::/7", "fe80::/10", "::/128",
    )
]


def log(*a):
    if VERBOSE:
        print("  ", *a, file=sys.stderr)


def mask_key(text, key=""):
    """日志里不要出现 Key。"""
    s = str(text)
    if key and len(key) > 8:
        s = s.replace(key, key[:5] + "***")
    return s


def load_keys():
    if not ALLOW_SERVER_KEYS:
        return {}
    if not KEYS_FILE.exists():
        return {}
    try:
        data = json.loads(KEYS_FILE.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception as e:  # noqa: BLE001
        print(f"  ! server_keys.json 读取失败：{e}", file=sys.stderr)
        return {}


def join_url(base, path):
    return str(base or "").rstrip("/") + path


def check_outbound(url):
    """出站校验：只许 https:443，且解析结果不能落在私网/保留段。

    已知残余：先解析再连接，两步之间 DNS 可能被换掉（TOCTOU）。
    彻底关掉要改成 IP 直连 + 手工 Host/SNI，工程量大且容易踩 CDN。
    现阶段"只 https + 端口锁 443 + 服务端不持 Key"已经把危害压到
    "拿不到内网数据、最多蹭出口"。
    """
    u = urllib.parse.urlparse(url)
    if u.scheme != "https":
        raise ValueError("上游只允许 https")
    if u.port not in (None, 443):
        raise ValueError("上游只允许 443 端口")
    host = u.hostname
    if not host:
        raise ValueError("上游 host 为空")
    try:
        infos = socket.getaddrinfo(host, 443, proto=socket.IPPROTO_TCP)
    except socket.gaierror as e:
        raise ValueError(f"上游域名解析失败：{e}") from e
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if any(ip in net for net in PRIVATE_NETS) or not ip.is_global:
            raise ValueError("上游解析到私网/保留地址，已拒绝")


class _SafeRedirect(urllib.request.HTTPRedirectHandler):
    """302 也能把请求带到内网，跳转目标要复检。"""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        check_outbound(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


_OPENER = urllib.request.build_opener(_SafeRedirect())


def build_upstream(payload, keys):
    """把前端传来的结构化参数变成真正的 HTTP 请求。

    这里是 api.js 里 buildRequest 的 Python 版。刻意保持一样，
    因为服务端必须能自己拼出 URL —— 否则这个端点就成了一个
    任意 URL 的开放中继，任何能访问到它的人都能拿它去请求别处。
    """
    protocol = payload.get("protocol", "openai")
    base = payload.get("baseUrl", "")
    model = payload.get("model", "")
    api_key = payload.get("apiKey") or ""
    provider_id = payload.get("providerId") or ""

    if not api_key and provider_id:
        api_key = keys.get(provider_id, "")

    messages = payload.get("messages") or []
    temperature = payload.get("temperature", 0.3)
    max_tokens = payload.get("maxTokens", 4096)
    stream = bool(payload.get("stream"))

    if not base:
        raise ValueError("baseUrl 为空")
    if not isinstance(messages, list) or not messages:
        raise ValueError("messages 为空")
    if len(messages) > MAX_MESSAGES:
        raise ValueError(f"消息条数超过上限（{MAX_MESSAGES}）")
    total = sum(len(str(m.get("content", ""))) for m in messages)
    if total > MAX_TOTAL_CHARS:
        raise ValueError("正文过长（>120k 字符）")
    try:
        max_tokens = int(max_tokens)
    except (TypeError, ValueError):
        max_tokens = 4096
    max_tokens = max(16, min(8192, max_tokens))

    sys_msgs = [m.get("content", "") for m in messages if m.get("role") == "system"]
    rest = [m for m in messages if m.get("role") != "system"]

    if protocol == "anthropic":
        body = {
            "model": model,
            "max_tokens": max_tokens,
            "temperature": temperature,
            "messages": [
                {"role": "assistant" if m.get("role") == "assistant" else "user",
                 "content": m.get("content", "")}
                for m in rest
            ],
        }
        if sys_msgs:
            body["system"] = "\n\n".join(sys_msgs)
        if stream:
            body["stream"] = True
        headers = {
            "Content-Type": "application/json",
            "x-api-key": api_key,
            "anthropic-version": "2023-06-01",
        }
        return join_url(base, "/messages"), headers, body

    if protocol == "gemini":
        contents = [
            {"role": "model" if m.get("role") == "assistant" else "user",
             "parts": [{"text": m.get("content", "")}]}
            for m in rest
        ]
        path = (
            f"/models/{urllib.parse.quote(model, safe='')}:streamGenerateContent?alt=sse"
            if stream
            else f"/models/{urllib.parse.quote(model, safe='')}:generateContent"
        )
        body = {
            "contents": contents,
            "generationConfig": {"temperature": temperature, "maxOutputTokens": max_tokens},
        }
        if sys_msgs:
            body["systemInstruction"] = {"parts": [{"text": "\n\n".join(sys_msgs)}]}
        headers = {"Content-Type": "application/json", "x-goog-api-key": api_key}
        return join_url(base, path), headers, body

    body = {
        "model": model,
        "messages": [{"role": m.get("role", "user"), "content": m.get("content", "")} for m in messages],
        "temperature": temperature,
        "max_tokens": max_tokens,
    }
    if stream:
        body["stream"] = True
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    return join_url(base, "/chat/completions"), headers, body


def rate_limited(key):
    now = time.time()
    with _rate_lock:
        dq = _rate_hits.setdefault(key, deque())
        while dq and now - dq[0] > RATE_WINDOW:
            dq.popleft()
        if len(dq) >= RATE_MAX:
            return True
        dq.append(now)
        if len(_rate_hits) > 4096:          # 防内存被刷爆
            for k in [k for k, v in _rate_hits.items() if not v]:
                _rate_hits.pop(k, None)
        return False


class Handler(SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.0"

    # 这个服务给手机用时监听 0.0.0.0，那意味着同一网段的人都读得到根目录——
    # .git/ 里有历史提交（含已吊销的那条 key），server_keys.json 里是明文的真 key。
    DENY_PREFIX = (".git", ".github", "legacy")
    DENY_EXACT = {"server.py", "server_keys.json", "server_keys.example.json",
                  "requirements.txt", "README.md", ".gitignore"}

    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(WEB), **kw)

    # ---------- 安全边界 ----------

    def _denied(self):
        path = urllib.parse.unquote(self.path.split("?")[0]).lstrip("/")
        if not path:
            return False
        parts = [p for p in path.split("/") if p]
        if any(p.startswith(".") for p in parts):
            return True
        if parts[0] in self.DENY_PREFIX:
            return True
        if len(parts) == 1 and parts[0] in self.DENY_EXACT:
            return True
        return not path.endswith((".html", ".css", ".js", ".svg", ".png",
                                  ".jpg", ".jpeg", ".webp", ".ico", ".json",
                                  ".woff2", ".woff", ".ttf", ".map", ""))

    def _origin_ok(self):
        """同源部署时浏览器 POST 一定带 Origin；缺了就退而看 Referer。

        Origin 可以被 curl 伪造，所以这不是认证——它的作用是挡住
        "别人把公开地址写进自己的网页"这一类顺手白嫖。真正的兜底是
        nginx/CF 侧的限速，以及服务端不持 Key。
        """
        if not ALLOWED_ORIGINS:
            return True
        origin = (self.headers.get("Origin") or "").strip().rstrip("/")
        if origin:
            return origin in ALLOWED_ORIGINS
        ref = (self.headers.get("Referer") or "").strip()
        if ref:
            return any(ref.startswith(o + "/") or ref == o for o in ALLOWED_ORIGINS)
        return False

    def _client_ip(self):
        for h in ("CF-Connecting-IP", "X-Real-IP"):
            v = (self.headers.get(h) or "").strip()
            if v:
                return v
        return self.client_address[0] if self.client_address else "?"

    def _guard(self):
        if API_ONLY and not self.path.startswith("/api/"):
            self._json(404, {"error": "not found"})
            return False
        if self._denied() and not self.path.startswith("/api/"):
            self._json(403, {"error": "该路径不对外提供"})
            return False
        return True

    # 安静一点，只在出错时说话；且不记 query（Key 不该进日志）
    def log_message(self, fmt, *args):
        pass

    def log_request(self, code="-", size="-"):
        try:
            c = int(code)
        except (TypeError, ValueError):
            c = 0
        if c >= 400:
            clean = self.path.split("?")[0]
            sys.stderr.write(f"  {self.address_string()} {self.command} {clean} {code}\n")

    def end_headers(self):
        if self.path.startswith("/api/"):
            origin = (self.headers.get("Origin") or "").strip().rstrip("/")
            if origin and (not ALLOWED_ORIGINS or origin in ALLOWED_ORIGINS):
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Vary", "Origin")
                self.send_header("Access-Control-Allow-Headers", "Content-Type")
                self.send_header("Access-Control-Allow-Methods", "GET,POST,OPTIONS")
            self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(204)
        self.end_headers()

    def do_GET(self):
        if self.path.startswith("/api/health"):
            # 前端靠这个魔数判断"代理真的在"，任何静态服务器都撞不上这个字段
            return self._json(200, {"ok": True, "service": "ielts-writing-proxy", "v": 1})
        if self.path.startswith("/api/models"):
            return self._json(405, {"error": "请用 POST"})
        if self.path.startswith("/api/"):
            return self._json(404, {"error": "not found"})
        if self.path.split("?")[0] in ("/", ""):
            self.path = "/index.html"
        if not self._guard():
            return
        return super().do_GET()

    def do_HEAD(self):
        if not self._guard():
            return
        return super().do_HEAD()

    def do_POST(self):
        path = self.path.split("?")[0]
        if path.startswith("/api/chat"):
            return self._proxy_chat()
        if path.startswith("/api/models"):
            return self._models()
        return self._json(404, {"error": "not found"})

    # ---- 代理 ----

    def _read_json(self):
        """读请求体，带长度闸门。超限抛 413 语义的异常。"""
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except (TypeError, ValueError):
            length = 0
        if length > BODY_LIMIT:
            raise OverflowError("请求体过大")
        raw = self.rfile.read(length) if length else b"{}"
        return json.loads(raw or b"{}")

    def _proxy_chat(self):
        if not self._origin_ok():
            return self._json(403, {"error": "来源不被允许"})
        if rate_limited(self._client_ip()):
            self.send_response(429)
            self.send_header("Retry-After", str(RATE_WINDOW))
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.end_headers()
            self.wfile.write(json.dumps({"error": "请求太频繁，稍后再试"}).encode())
            return
        if not SEM.acquire(blocking=False):
            return self._json(503, {"error": "服务忙，请重试"})
        try:
            try:
                payload = self._read_json()
                url, headers, body = build_upstream(payload, load_keys())
                check_outbound(url)
            except OverflowError:
                return self._json(413, {"error": "请求体过大"})
            except Exception as e:  # noqa: BLE001
                return self._json(400, {"error": f"请求构造失败：{e}"})

            key = str(payload.get("apiKey") or "")
            log("→", urllib.parse.urlparse(url).hostname, "stream=", bool(payload.get("stream")))
            data = json.dumps(body).encode("utf-8")
            req = urllib.request.Request(url, data=data, headers=headers, method="POST")

            try:
                with _OPENER.open(req, timeout=UPSTREAM_TIMEOUT) as resp:
                    ctype = resp.headers.get("Content-Type", "")
                    if payload.get("stream") and "event-stream" in ctype:
                        return self._pipe(resp)
                    raw = resp.read()
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json; charset=utf-8")
                    self.send_header("Content-Length", str(len(raw)))
                    self.end_headers()
                    self.wfile.write(raw)
            except urllib.error.HTTPError as e:
                raw = e.read()
                log("← HTTP", e.code, mask_key(raw[:200], key))
                self.send_response(e.code)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)
            except urllib.error.URLError as e:
                self._json(502, {"error": f"连不上上游：{mask_key(e.reason, key)}"})
            except Exception as e:  # noqa: BLE001
                self._json(500, {"error": mask_key(e, key)})
        finally:
            SEM.release()

    # ---- 辅助 ----

    def _pipe(self, resp):
        """SSE 透传：边读边写，浏览器才能看到逐字输出"""
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Connection", "close")
        self.end_headers()
        try:
            while True:
                chunk = resp.readline()
                if not chunk:
                    break
                self.wfile.write(chunk)
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _json(self, code, obj):
        raw = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def _models(self):
        if not self._origin_ok():
            return self._json(403, {"error": "来源不被允许"})
        try:
            payload = self._read_json()
        except OverflowError:
            return self._json(413, {"error": "请求体过大"})
        except Exception:  # noqa: BLE001
            return self._json(400, {"error": "请求体不是 JSON"})

        protocol = payload.get("protocol") or "openai"
        base = payload.get("baseUrl") or ""
        key = payload.get("apiKey") or ""
        if not base:
            return self._json(400, {"error": "缺 baseUrl" })

        if protocol == "anthropic":
            url = join_url(base, "/models?limit=100")
            headers = {"x-api-key": key, "anthropic-version": "2023-06-01"}
        elif protocol == "gemini":
            url = join_url(base, f"/models?key={urllib.parse.quote(key)}")
            headers = {}
        else:
            url = join_url(base, "/models")
            headers = {"Authorization": f"Bearer {key}"} if key else {}

        try:
            check_outbound(url)
            req = urllib.request.Request(url, headers=headers)
            with _OPENER.open(req, timeout=MODELS_TIMEOUT) as r:
                data = json.loads(r.read())
        except urllib.error.HTTPError as e:
            return self._json(e.code, {"error": mask_key(e.read().decode("utf-8", "replace")[:300], key)})
        except Exception as e:  # noqa: BLE001
            return self._json(502, {"error": mask_key(e, key)})

        if protocol == "gemini":
            models = [
                str(m.get("name", "")).replace("models/", "")
                for m in data.get("models", [])
                if "generateContent" in (m.get("supportedGenerationMethods") or [])
            ]
        elif protocol == "anthropic":
            models = [m.get("id") for m in data.get("data", [])]
        else:
            models = sorted(m.get("id") for m in data.get("data", []) if m.get("id"))
        return self._json(200, {"models": models})


def lan_ip():
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:  # noqa: BLE001
        return None


def main():
    global VERBOSE, API_ONLY, ALLOW_SERVER_KEYS
    ap = argparse.ArgumentParser(description="IELTS Writing 陪练 · 本地服务")
    ap.add_argument("--port", type=int, default=8787)
    ap.add_argument("--host", default="127.0.0.1",
                    help="默认只监听本机；要让手机/局域网访问显式写 0.0.0.0")
    ap.add_argument("--api-only", action="store_true",
                    help="只提供 /api/*，静态文件交给 nginx（生产用）")
    ap.add_argument("--origin", action="append", default=[],
                    help="额外允许的来源，可重复；默认允许 https://anlan.store")
    ap.add_argument("--dev-origin", action="append", default=[],
                    help="开发用来源，如 http://127.0.0.1:8787")
    ap.add_argument("--allow-server-keys", action="store_true",
                    help="允许读取 server_keys.json（公开部署千万别开）")
    ap.add_argument("-v", "--verbose", action="store_true")
    args = ap.parse_args()

    VERBOSE = args.verbose
    API_ONLY = args.api_only
    ALLOW_SERVER_KEYS = args.allow_server_keys
    ALLOWED_ORIGINS.update({"https://anlan.store", "https://www.anlan.store"})
    ALLOWED_ORIGINS.update(o.rstrip("/") for o in args.origin)
    ALLOWED_ORIGINS.update(o.rstrip("/") for o in args.dev_origin)

    if not API_ONLY and not (WEB / "index.html").exists():
        print(f"找不到页面：{WEB / 'index.html'}", file=sys.stderr)
        return 1

    keys = load_keys()
    ip = lan_ip()

    print()
    print("  IELTS Writing 陪练 · 代理")
    print(f"  模式   {'仅 API（静态交给 nginx）' if API_ONLY else 'API + 静态文件'}")
    print(f"  目录   {WEB}")
    print(f"  监听   http://{args.host}:{args.port}")
    if args.host == "0.0.0.0" and ip:
        print(f"  手机   http://{ip}:{args.port}   ← 同一个 Wi-Fi 下打开")
    print(f"  来源   {', '.join(sorted(ALLOWED_ORIGINS))}")
    print(f"  代理   /api/chat · 服务端密钥 "
          f"{'已加载 ' + str(len(keys)) + ' 个' if keys else '未加载（前端自带 Key）'}")
    print("  Ctrl+C 停止")
    print()

    srv = ThreadingHTTPServer((args.host, args.port), Handler)
    srv.daemon_threads = True
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\n  已停止")
    return 0


if __name__ == "__main__":
    sys.exit(main())
