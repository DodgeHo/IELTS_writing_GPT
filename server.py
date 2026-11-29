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
    python server.py                # 默认 8787，监听本机 + 局域网
    python server.py --port 9000
    python server.py --host 127.0.0.1   # 只给本机用

零依赖，只用标准库。不需要 pip install。
"""

import argparse
import json
import os
import socket
import sys
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from pathlib import Path

ROOT = Path(__file__).resolve().parent
# 新版把页面放在仓库根目录；旧结构（web/ 子目录）也兼容，两个位置都认
WEB = ROOT / "web" if (ROOT / "web" / "index.html").exists() else ROOT
KEYS_FILE = ROOT / "server_keys.json"

VERBOSE = False


def log(*a):
    if VERBOSE:
        print("  ", *a, file=sys.stderr)


def load_keys():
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


class Handler(SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.0"

    # 这个服务默认监听 0.0.0.0，方便手机连过来。
    # 那就意味着同一网段的人都读得到根目录——.git/ 里有历史提交（含已吊销的那条 key），
    # server_keys.json 里是明文的真 key。这些一律不给。
    DENY_PREFIX = (".git", ".github", "legacy")
    DENY_EXACT = {"server.py", "server_keys.json", "server_keys.example.json",
                  "requirements.txt", "README.md", ".gitignore"}

    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(WEB), **kw)

    def _denied(self):
        from urllib.parse import unquote

        path = unquote(self.path.split("?")[0]).lstrip("/")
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

    def list_directory(self, path):
        """不开放目录浏览：能点开 /assets/ 看文件列表，没必要"""
        self._json(403, {"error": "目录浏览已关闭"})
        return None

    def _guard(self):
        if self._denied() and not self.path.startswith("/api/"):
            self._json(403, {"error": "该路径不对外提供"})
            return False
        return True

    # 安静一点，只在出错时说话
    def log_message(self, fmt, *args):
        if args and str(args[0]).startswith(("4", "5")):
            sys.stderr.write("  %s - %s\n" % (self.address_string(), fmt % args))

    def end_headers(self):
        if self.path.startswith("/api/"):
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Headers", "*")
            self.send_header("Access-Control-Allow-Methods", "GET,POST,OPTIONS")
            self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(204)
        self.end_headers()

    def do_GET(self):
        if self.path.startswith("/api/health"):
            return self._json(200, {"ok": True, "webRoot": str(WEB)})
        if self.path.startswith("/api/models"):
            return self._models()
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
        if not self.path.startswith("/api/chat"):
            return self._json(404, {"error": "not found"})
        try:
            length = int(self.headers.get("Content-Length") or 0)
            payload = json.loads(self.rfile.read(length) or b"{}")
            url, headers, body = build_upstream(payload, load_keys())
        except Exception as e:  # noqa: BLE001
            return self._json(400, {"error": f"请求构造失败：{e}"})

        log("→", url, "stream=", bool(payload.get("stream")))
        data = json.dumps(body).encode("utf-8")
        req = urllib.request.Request(url, data=data, headers=headers, method="POST")

        try:
            with urllib.request.urlopen(req, timeout=300) as resp:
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
            log("← HTTP", e.code, raw[:200])
            self.send_response(e.code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
        except urllib.error.URLError as e:
            self._json(502, {"error": f"连不上上游：{e.reason}"})
        except Exception as e:  # noqa: BLE001
            self._json(500, {"error": str(e)})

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
        from urllib.parse import parse_qs, urlparse

        q = parse_qs(urlparse(self.path).query)
        protocol = (q.get("protocol") or ["openai"])[0]
        base = (q.get("baseUrl") or [""])[0]
        key = (q.get("apiKey") or [""])[0]
        if not base:
            return self._json(400, {"error": "缺 baseUrl"})

        if protocol == "anthropic":
            url = join_url(base, "/models?limit=100")
            headers = {"x-api-key": key, "anthropic-version": "2023-06-01"}
        elif protocol == "gemini":
            url = join_url(base, f"/models?key={key}")
            headers = {}
        else:
            url = join_url(base, "/models")
            headers = {"Authorization": f"Bearer {key}"} if key else {}

        try:
            req = urllib.request.Request(url, headers=headers)
            with urllib.request.urlopen(req, timeout=30) as r:
                data = json.loads(r.read())
        except urllib.error.HTTPError as e:
            return self._json(e.code, {"error": e.read().decode("utf-8", "replace")[:300]})
        except Exception as e:  # noqa: BLE001
            return self._json(502, {"error": str(e)})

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
    global VERBOSE
    ap = argparse.ArgumentParser(description="IELTS Writing 陪练 · 本地服务")
    ap.add_argument("--port", type=int, default=8787)
    ap.add_argument("--host", default="0.0.0.0")
    ap.add_argument("-v", "--verbose", action="store_true")
    args = ap.parse_args()
    VERBOSE = args.verbose

    if not (WEB / "index.html").exists():
        print(f"找不到页面：{WEB / 'index.html'}", file=sys.stderr)
        return 1

    keys = load_keys()
    ip = lan_ip()

    print()
    print("  IELTS Writing 陪练")
    print(f"  目录   {WEB}")
    print(f"  本机   http://localhost:{args.port}")
    if args.host == "0.0.0.0" and ip:
        print(f"  手机   http://{ip}:{args.port}   ← 同一个 Wi-Fi 下打开")
    print(f"  代理   /api/chat  ·  服务端密钥 {'已加载 ' + str(len(keys)) + ' 个' if keys else '未配置（前端自带 Key）'}")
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
