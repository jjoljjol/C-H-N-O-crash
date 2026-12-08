#!/usr/bin/env python3
"""C·H·N·O Crash E2E 테스트 (Playwright, Chromium headless).

- 데스크톱 1280×800 / 모바일 390×844
- 그라데이션 변화, 미리보기 슬라이더, 내 음료, 즐겨찾기, 바코드(고정 응답),
  수면 피드백 보정, 과다 섭취 가드
- console error / pageerror 0건, 가로 오버플로 0
- PWA: manifest·아이콘·서비스 워커, beforeinstallprompt preventDefault 없음
- 최종 스크린샷: downloads/chno-crash-desktop.png, downloads/chno-crash-mobile.png

사용법: python3 tests/e2e_test.py [-v]
"""
from __future__ import annotations

import functools
import http.server
import json
import os
import re
import socketserver
import threading
import time
import unittest
from pathlib import Path
from urllib.request import urlopen

LIB_DIR = Path("/workspace/.libs/root/usr/lib/x86_64-linux-gnu")
if LIB_DIR.is_dir():
    _current = os.environ.get("LD_LIBRARY_PATH", "")
    if str(LIB_DIR) not in _current.split(":"):
        os.environ["LD_LIBRARY_PATH"] = f"{LIB_DIR}:{_current}" if _current else str(LIB_DIR)

from playwright.sync_api import sync_playwright  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
DOWNLOAD_DIR = ROOT.parents[1] / "downloads"
DOWNLOAD_DIR.mkdir(parents=True, exist_ok=True)

DESKTOP = {"width": 1280, "height": 800}
MOBILE = {"width": 390, "height": 844}

DOSE_KEY = "chno.crash.doses.v1"
FAV_KEY = "chno.crash.fav.v1"
CUSTOM_KEY = "chno.crash.custom.v1"

OFF_FIXTURE = {
    "status": 1,
    "product": {
        "code": "8801056012033",
        "product_name": "Cold Brew Black",
        "brands": "Some Brand",
        "product_quantity": 355,
        "nutriments": {"caffeine_100g": 0.042},
        "categories_tags": ["en:coffees"],
    },
}


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


class ServerFixture:
    def __init__(self) -> None:
        handler = functools.partial(QuietHandler, directory=str(ROOT))
        self.httpd = Server(("127.0.0.1", 0), handler)
        self.port = self.httpd.server_address[1]
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)

    def __enter__(self) -> "ServerFixture":
        self.thread.start()
        return self

    def __exit__(self, *_exc) -> None:
        self.httpd.shutdown()
        self.httpd.server_close()

    @property
    def base(self) -> str:
        return f"http://127.0.0.1:{self.port}"


class CrashE2E(unittest.TestCase):
    server: ServerFixture
    browser = None
    playwright = None

    @classmethod
    def setUpClass(cls) -> None:
        cls.server = ServerFixture().__enter__()
        cls.playwright = sync_playwright().start()
        cls.browser = cls.playwright.chromium.launch()

    @classmethod
    def tearDownClass(cls) -> None:
        if cls.browser:
            cls.browser.close()
        if cls.playwright:
            cls.playwright.stop()
        cls.server.__exit__()

    # ── helpers ────────────────────────────────────────────────
    def new_page(self, viewport=None, mobile=False, seed=None):
        context = self.browser.new_context(
            viewport=viewport or DESKTOP,
            is_mobile=mobile,
            has_touch=mobile,
            device_scale_factor=1,
        )
        page = context.new_page()
        errors: list[str] = []
        page.on("console", lambda msg: errors.append(f"console.{msg.type}: {msg.text}") if msg.type == "error" else None)
        page.on("pageerror", lambda err: errors.append(f"pageerror: {err}"))

        # 광고 스크립트는 테스트에서 빈 응답으로 대체해 네트워크 잡음을 없앤다.
        page.route("https://pagead2.googlesyndication.com/**", lambda route: route.fulfill(
            status=200, content_type="application/javascript", body="/* ads stub */"))
        page.route("**/api/v2/product/**", lambda route: route.fulfill(
            status=200, content_type="application/json", body=json.dumps(OFF_FIXTURE)))

        page.goto(self.server.base + "/index.html", wait_until="networkidle")
        if seed:
            page.evaluate(
                """(seed) => {
                    for (const [key, value] of Object.entries(seed)) {
                        localStorage.setItem(key, JSON.stringify(value));
                    }
                }""",
                seed,
            )
            page.reload(wait_until="networkidle")
        page.wait_for_timeout(400)
        self.assertEqual(errors, [], "페이지 로드 중 오류")
        return context, page, errors

    def add_mega(self, page):
        page.fill("#search", "메가리카노")
        page.wait_for_timeout(250)
        page.locator(".drink-row").first.click()
        page.wait_for_timeout(350)
        self.assertTrue(page.locator('[data-guard="force"]').count(), "가드 모달이 떠야 합니다")
        page.click('[data-guard="force"]')
        page.wait_for_timeout(500)

    def css_var(self, page, name):
        return page.evaluate(
            "(name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim()", name)

    # ── 데스크톱 ───────────────────────────────────────────────
    def test_01_desktop_load(self):
        self.context, self.page, self.errors = self.new_page(DESKTOP)
        page = self.page
        self.assertEqual(page.title(), "C·H·N·O Crash — 카페인 타이머 v2 · 잔량이 색으로 흐른다")
        self.assertIn("63개 음료", page.inner_text("#list-count"))
        self.assertEqual(page.inner_text("#now-mg"), "0")
        self.assertEqual(page.inner_text("#theme-name"), "미드나잇 네이비")
        self.assertEqual(page.locator(".chip").count(), 9)
        self.assertEqual(page.locator(".brand-row").count(), 27)
        self.assertEqual(page.evaluate("document.documentElement.scrollWidth"), DESKTOP["width"])
        self.assertEqual(self.errors, [])
        self.context.close()

    def test_02_guard_and_gradient_shift(self):
        self.context, self.page, self.errors = self.new_page(DESKTOP)
        page = self.page
        before_glow = self.css_var(page, "--glow-a")
        before_bg = self.css_var(page, "--bg-top")

        page.fill("#search", "메가리카노")
        page.wait_for_timeout(250)
        page.locator(".drink-row").first.click()
        page.wait_for_timeout(350)
        self.assertIn("지금은 조금 무거워요", page.inner_text("#modal-title"))
        self.assertTrue(page.locator('[data-partner-slot="partner-recommendation"]').count(), "제휴 슬롯")
        self.assertIn("취침", page.inner_text("#modal-body"))
        page.click('[data-guard="force"]')
        page.wait_for_timeout(600)

        self.assertEqual(page.inner_text("#now-mg"), "354")
        self.assertEqual(page.inner_text("#theme-name"), "에스프레소 앰버")
        self.assertIn("각성", page.inner_text("#theme-mood"))
        self.assertIn("354", page.inner_text("#log-total"))
        page.wait_for_timeout(1400)  # @property 전환
        after_glow = self.css_var(page, "--glow-a")
        after_bg = self.css_var(page, "--bg-top")
        self.assertNotEqual(before_glow, after_glow, "glow 색이 바뀌어야 합니다")
        self.assertNotEqual(before_bg, after_bg, "배경색이 바뀌어야 합니다")
        self.assertIn("14시간", page.inner_text("#sleep-countdown"))
        self.assertEqual(self.errors, [])
        self.desk_page = page
        self.desk_context = self.context

    def test_03_preview_slider(self):
        now = int(time.time() * 1000)
        dose = {"id": "p1", "itemId": "mega-megalicano", "brand": "메가MGC커피", "name": "메가리카노",
                "label": "946ml", "volumeMl": 946, "mg": 354, "atMs": now - 60 * 1000}
        context, page, errors = self.new_page(DESKTOP, seed={DOSE_KEY: [dose]})
        self.errors = errors
        page.eval_on_selector(
            "#preview-range",
            "el => { el.value = '10'; el.dispatchEvent(new Event('input', { bubbles: true })); }",
        )
        page.wait_for_timeout(1400)
        self.assertEqual(page.inner_text("#preview-offset"), "+10시간")
        self.assertFalse(page.locator("#preview-reset").is_hidden(), "지금으로 버튼")
        projected = int(page.inner_text("#now-mg"))
        self.assertLess(projected, 354, "10시간 뒤 잔량은 줄어야 합니다")
        self.assertNotEqual(page.inner_text("#theme-name"), "에스프레소 앰버", "색이 이동해야 합니다")
        self.assertIn("미리보기", page.inner_text("#chart-hint"))
        self.assertEqual(page.evaluate("document.documentElement.scrollWidth"), DESKTOP["width"])

        page.click("#preview-reset")
        page.wait_for_timeout(1400)
        self.assertEqual(page.inner_text("#preview-offset"), "지금")
        self.assertGreaterEqual(int(page.inner_text("#now-mg")), 350)
        self.assertLessEqual(int(page.inner_text("#now-mg")), 355)
        self.assertEqual(self.errors, [])
        context.close()

    def test_04_desktop_screenshot(self):
        now = int(time.time() * 1000)
        dose = {"id": "s1", "itemId": "mega-megalicano", "brand": "메가MGC커피", "name": "메가리카노",
                "label": "946ml", "volumeMl": 946, "mg": 354, "atMs": now - 60 * 1000}
        context, page, errors = self.new_page(DESKTOP, seed={DOSE_KEY: [dose]})
        page.wait_for_timeout(1500)
        self.assertEqual(page.inner_text("#theme-name"), "에스프레소 앰버")
        page.screenshot(path=str(DOWNLOAD_DIR / "chno-crash-desktop.png"), full_page=False)
        self.assertTrue((DOWNLOAD_DIR / "chno-crash-desktop.png").exists())
        self.assertEqual(errors, [])
        context.close()

    def test_05_custom_drink(self):
        context, page, errors = self.new_page(DESKTOP)
        self.errors = errors
        page.fill("#search", "")
        page.wait_for_timeout(200)
        page.click("#btn-custom")
        page.wait_for_timeout(300)
        page.fill("#cf-name", "집 콜드브루")
        page.fill("#cf-volume", "350")
        page.fill("#cf-caffeine", "28")
        page.wait_for_timeout(200)
        self.assertIn("8.0", page.inner_text("#cf-per100"))
        page.click("#cf-save")
        page.wait_for_timeout(500)
        self.assertIn("내 음료에 저장했어요", page.inner_text("#toast-text"))

        page.fill("#search", "집 콜드브루")
        page.wait_for_timeout(300)
        self.assertEqual(page.locator(".drink-row.is-custom").count(), 1)
        page.locator(".drink-row.is-custom").first.click()
        page.wait_for_timeout(400)
        self.assertIn("내 음료 수정", page.inner_text("#modal-body"))
        page.keyboard.press("Escape")
        page.wait_for_timeout(300)
        page.locator(".drink-row.is-custom .drink-add").first.click()
        page.wait_for_timeout(600)
        self.assertIn("28mg 기록", page.inner_text("#toast-text"))
        page.fill("#search", "")
        page.wait_for_timeout(200)
        self.assertEqual(self.errors, [])
        context.close()

    def test_06_favorite_persists(self):
        context, page, errors = self.new_page(DESKTOP)
        self.errors = errors
        page.fill("#search", "아메리카노")
        page.wait_for_timeout(300)
        star = page.locator('.drink-row [data-fav]').first
        star.click()
        page.wait_for_timeout(250)
        self.assertEqual(star.get_attribute("aria-pressed"), "true")
        page.reload(wait_until="networkidle")
        page.wait_for_timeout(400)
        page.click('[data-filter="fav"]')
        page.wait_for_timeout(300)
        self.assertGreaterEqual(page.locator(".drink-row").count(), 1)
        self.assertEqual(self.errors, [])
        context.close()

    def test_07_barcode_lookup(self):
        self.context, self.page, self.errors = self.new_page(DESKTOP)
        page = self.page
        page.click("#btn-scan")
        page.wait_for_timeout(300)
        page.fill("#bc-number", "880 1056 012033")
        page.click("#bc-lookup")
        page.wait_for_timeout(900)
        self.assertEqual(page.input_value("#sr-name"), "Cold Brew Black")
        self.assertEqual(page.input_value("#sr-volume"), "355")
        self.assertEqual(page.input_value("#sr-caffeine"), "149.1")
        page.click("#sr-save")
        page.wait_for_timeout(600)
        self.assertIn("내 음료에 저장했어요", page.inner_text("#toast-text"))
        page.fill("#search", "Cold Brew")
        page.wait_for_timeout(300)
        self.assertEqual(page.locator(".drink-row.is-custom").count(), 1)
        self.assertEqual(self.errors, [])
        self.context.close()

    def test_08_sleep_feedback(self):
        now = int(time.time() * 1000)
        dose = {
            "id": "seed1", "itemId": "mega-megalicano", "brand": "메가MGC커피",
            "name": "메가리카노", "label": "946ml", "volumeMl": 946, "mg": 354,
            "atMs": now - 4 * 3600 * 1000,
        }
        self.context, self.page, self.errors = self.new_page(DESKTOP, seed={DOSE_KEY: [dose]})
        page = self.page
        self.assertEqual(page.inner_text("#sleep-records"), "기록 0개")
        bed_minus_1h = time.strftime("%H:%M", time.localtime((now - 3600 * 1000) / 1000))

        page.click("#btn-sleep")
        page.wait_for_timeout(350)
        for latency in ("60", "75"):
            page.fill("#sl-bed", bed_minus_1h)
            page.fill("#sl-latency", latency)
            page.click("#sl-save")
            page.wait_for_timeout(500)
        self.assertIn("기록 2개", page.inner_text("#sleep-records"))
        self.assertIn("3.5시간", page.inner_text(".estimate-box"), "추정값이 보여야 합니다")
        page.click("#sl-apply")
        page.wait_for_timeout(600)
        self.assertIn("3.5시간", page.inner_text("#hl-value"), "한 번에 1.5시간까지만 보정")
        self.assertEqual(self.errors, [])
        self.context.close()

    def test_09_pwa_assets(self):
        self.context, self.page, self.errors = self.new_page(DESKTOP)
        page = self.page
        manifest = page.evaluate("document.querySelector('link[rel=manifest]').getAttribute('href')")
        self.assertEqual(manifest, "manifest.webmanifest")
        data = page.evaluate("fetch('manifest.webmanifest').then(r => r.json())")
        self.assertEqual(data["short_name"], "C·H·N·O Crash")
        sizes = {icon["sizes"] for icon in data["icons"]}
        self.assertIn("192x192", sizes)
        self.assertIn("512x512", sizes)
        self.assertTrue(any(icon.get("purpose") == "maskable" for icon in data["icons"]))
        for icon in ("icon-192.png", "icon-512.png", "icon-maskable-512.png", "icon.svg"):
            self.assertTrue((ROOT / icon).exists(), icon)
        page.wait_for_timeout(800)
        registered = page.evaluate(
            "navigator.serviceWorker ? navigator.serviceWorker.getRegistrations().then(r => r.length) : 0")
        self.assertGreaterEqual(registered, 1, "서비스 워커 등록")
        source = (ROOT / "app.js").read_text(encoding="utf-8")
        self.assertIn("beforeinstallprompt", source, "설치 프롬프트를 잡아 두어야 합니다")
        code = re.sub(r"/\*[\s\S]*?\*/", "", source)  # 주석은 빼고 코드만 본다
        at = code.index("beforeinstallprompt")
        self.assertNotIn("preventDefault", code[max(0, at - 200):at + 400],
                         "설치 배너를 가로채지 않아야 합니다")
        # beforeinstallprompt 를 잡아 두고, 앱 설치 버튼이 그 프롬프트를 띄우는지
        page.evaluate(
            """() => {
                window.__installCalls = 0;
                const ev = new Event('beforeinstallprompt');
                ev.prompt = () => { window.__installCalls += 1; };
                ev.userChoice = Promise.resolve({ outcome: 'dismissed' });
                window.dispatchEvent(ev);
            }"""
        )
        page.eval_on_selector("#btn-install", "el => el.click()")
        page.wait_for_timeout(200)
        self.assertEqual(page.evaluate("window.__installCalls"), 1, "버튼이 실제 설치 프롬프트를 띄워야 합니다")
        self.assertFalse(page.is_visible("#modal-title"), "프롬프트가 있으면 도움말 모달은 띄우지 않습니다")
        # 프롬프트를 이미 쓴 뒤에는 안내 모달로 대체
        page.evaluate("() => { const ev = new Event('appinstalled'); window.dispatchEvent(ev); }")
        page.eval_on_selector("#btn-install", "el => el.click()")
        page.wait_for_timeout(300)
        self.assertEqual(page.evaluate("window.__installCalls"), 1)
        self.assertIn("홈 화면에 추가하면", page.inner_text("#modal-body"))
        self.assertEqual(self.errors, [])
        self.context.close()

    # ── 모바일 ─────────────────────────────────────────────────
    def test_10_mobile(self):
        now = int(time.time() * 1000)
        dose = {
            "id": "seed2", "itemId": "mega-megalicano", "brand": "메가MGC커피",
            "name": "메가리카노", "label": "946ml", "volumeMl": 946, "mg": 354,
            "atMs": now - 6 * 3600 * 1000,
        }
        self.context, self.page, self.errors = self.new_page(MOBILE, mobile=True, seed={DOSE_KEY: [dose]})
        page = self.page
        self.assertLessEqual(page.evaluate("document.documentElement.scrollWidth"), MOBILE["width"])
        self.assertEqual(page.inner_text("#theme-name"), "에스프레소 앰버")

        page.eval_on_selector(
            "#preview-range",
            "el => { el.value = '14'; el.dispatchEvent(new Event('input', { bubbles: true })); }",
        )
        page.wait_for_timeout(1600)
        self.assertIn(page.inner_text("#theme-name"), ("미드나잇 네이비", "코발트 블루"))
        page.screenshot(path=str(DOWNLOAD_DIR / "chno-crash-mobile.png"), full_page=False)

        page.click("#preview-reset")
        page.wait_for_timeout(400)
        self.assertEqual(page.evaluate("document.documentElement.scrollWidth"), MOBILE["width"])
        self.assertEqual(self.errors, [])
        self.context.close()

    def test_11_docs_pages(self):
        with urlopen(self.server.base + "/guide.html", timeout=10) as response:
            self.assertEqual(response.status, 200)
        self.context, self.page, self.errors = self.new_page(DESKTOP)
        page = self.page
        for path in ("guide.html", "privacy.html", "terms.html"):
            page.goto(f"{self.server.base}/{path}", wait_until="networkidle")
            self.assertEqual(page.locator("h1").count(), 1, path)
            self.assertLessEqual(page.evaluate("document.documentElement.scrollWidth"), DESKTOP["width"], path)
        self.assertEqual(self.errors, [])
        self.context.close()


if __name__ == "__main__":
    unittest.main(verbosity=2)
