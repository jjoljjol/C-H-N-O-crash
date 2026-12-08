#!/usr/bin/env python3
"""app-core 단위 테스트(tests/unit.html)를 headless Chromium 에서 실행한다.

사용법: python3 scripts/test_unit.py
종료 코드: 실패가 하나라도 있으면 1
"""
from __future__ import annotations

import functools
import http.server
import os
import socketserver
import threading
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

# 이 작업 환경에는 Chromium 이 필요로 하는 시스템 라이브러리가 따로 풀려 있다.
# 있으면 LD_LIBRARY_PATH 에 얹고, 없으면 시스템 기본값으로 둔다.
LIB_DIR = Path("/workspace/.libs/root/usr/lib/x86_64-linux-gnu")
if LIB_DIR.is_dir():
    current = os.environ.get("LD_LIBRARY_PATH", "")
    if str(LIB_DIR) not in current.split(":"):
        os.environ["LD_LIBRARY_PATH"] = f"{LIB_DIR}:{current}" if current else str(LIB_DIR)

from playwright.sync_api import sync_playwright  # noqa: E402


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


def main() -> int:
    handler = functools.partial(Quiet, directory=str(ROOT))
    httpd = Server(("127.0.0.1", 0), handler)
    port = httpd.server_address[1]
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    results = None
    errors: list[str] = []
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch()
            page = browser.new_page()
            page.on("pageerror", lambda err: errors.append(str(err)))
            page.on("console", lambda msg: errors.append(msg.text) if msg.type == "error" else None)
            page.goto(f"http://127.0.0.1:{port}/tests/unit.html")
            page.wait_for_function("window.__RESULTS__ !== undefined", timeout=30000)
            results = page.evaluate("window.__RESULTS__")
            print(page.inner_text("#out"))
            browser.close()
    finally:
        httpd.shutdown()
        httpd.server_close()

    if errors:
        print("\n브라우저 오류:")
        for err in errors:
            print(f"  {err}")

    print(f"\n{results['passed']} passed, {results['failed']} failed")
    if results["failed"]:
        for failure in results["failures"]:
            print(f"\n✗ {failure['name']}\n{failure['error']}")
        return 1
    return 0 if not errors else 1


if __name__ == "__main__":
    raise SystemExit(main())
