#!/usr/bin/env python3
"""icon.svg 에서 PWA 설치용 PNG 아이콘을 만든다.

생성물
  icon-192.png            192×192  (any)      — manifest, favicon, apple-touch-icon
  icon-512.png            512×512  (any)      — manifest, 스플래시
  icon-maskable-512.png   512×512  (maskable) — 안드로이드 적응형 아이콘용 안전 여백 포함

SVG 는 svglib 로 PDF 로 옮긴 뒤 4배 해상도로 렌더링하고 LANCZOS 로 줄여
가장자리를 매끄럽게 한다. maskable 은 배경을 화면 끝까지 채우고
그림 전체를 80% 로 줄여 안전 영역(지름 80% 원) 안에 넣는다.

사용법: python3 scripts/make_icons.py
필요: svglib, reportlab, pymupdf, pillow  (아이콘 생성 때만)
"""
from __future__ import annotations

import io
from pathlib import Path

import pymupdf
from PIL import Image
from reportlab.graphics import renderPDF
from svglib.svglib import svg2rlg

ROOT = Path(__file__).resolve().parents[1]
SVG = ROOT / "icon.svg"

# maskable: 화면 끝까지 채우는 배경 위에 그림을 80% 로 줄여 가운데 둔다.
MASKABLE_SVG = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" role="img" aria-label="C·H·N·O Crash">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#2c1206"/>
      <stop offset="0.55" stop-color="#14163a"/>
      <stop offset="1" stop-color="#040814"/>
    </linearGradient>
    <linearGradient id="brew" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#ff9a34"/>
      <stop offset="0.52" stop-color="#ff6f61"/>
      <stop offset="0.78" stop-color="#6a73ff"/>
      <stop offset="1" stop-color="#8fb4ea"/>
    </linearGradient>
    <linearGradient id="rim" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#ffb266"/>
      <stop offset="1" stop-color="#a3adff"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" fill="#05070d"/>
  <g transform="translate(51.2 51.2) scale(0.8)">
    <circle cx="256" cy="196" r="150" fill="none" stroke="#ff9a34" stroke-opacity="0.18" stroke-width="2"/>
    <circle cx="256" cy="196" r="104" fill="none" stroke="#6a73ff" stroke-opacity="0.22" stroke-width="2"/>
    <g stroke="#ffb266" stroke-width="16" stroke-linecap="round" fill="none" opacity="0.85">
      <path d="M206 150c-16-22 12-34 0-56"/>
      <path d="M256 142c-16-24 14-36 0-60"/>
      <path d="M306 150c-16-22 12-34 0-56"/>
    </g>
    <path d="M168 212h176l-16 132a48 48 0 0 1-48 44h-48a48 48 0 0 1-48-44z" fill="url(#brew)"/>
    <path d="M344 240h26a38 38 0 0 1 0 76h-16" fill="none" stroke="#a3adff" stroke-width="18" stroke-linecap="round"/>
    <path d="M168 212h176" stroke="#fff3e4" stroke-width="14" stroke-linecap="round"/>
  </g>
</svg>
"""


def render_svg(svg_path: Path, box: int, supersample: int = 4) -> Image.Image:
    """SVG → PDF → 고해상도 PNG → 정확한 정사각 크기로 축소."""
    drawing = svg2rlg(str(svg_path))
    buf = io.BytesIO()
    renderPDF.drawToFile(drawing, buf)
    buf.seek(0)
    pdf = pymupdf.open(stream=buf.read(), filetype="pdf")
    page = pdf[0]
    side = page.rect.width
    scale = (box * supersample) / side
    pix = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), alpha=True)
    img = Image.frombytes("RGBA", (pix.width, pix.height), pix.samples)
    img = img.resize((box * supersample, box * supersample), Image.LANCZOS)
    return img.resize((box, box), Image.LANCZOS)


def main() -> int:
    tmp = ROOT / ".icon-maskable.svg"
    tmp.write_text(MASKABLE_SVG, encoding="utf-8")
    try:
        targets = [
            (SVG, 192, ROOT / "icon-192.png"),
            (SVG, 512, ROOT / "icon-512.png"),
            (tmp, 512, ROOT / "icon-maskable-512.png"),
        ]
        for svg_path, box, out in targets:
            img = render_svg(svg_path, box)
            img.save(out, "PNG", optimize=True)
            print(f"{out.relative_to(ROOT)}  {img.size[0]}x{img.size[1]}  {out.stat().st_size} bytes")
    finally:
        tmp.unlink(missing_ok=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
