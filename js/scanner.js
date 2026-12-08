/*
 * js/scanner.js — 카메라·사진 바코드 스캔 (서버 없이 브라우저에서만)
 *
 * 1순위: 브라우저 내장 BarcodeDetector (Chrome·Android·Edge)
 * 2순위: @zxing/browser 를 필요할 때만 CDN 에서 불러오는 폴백
 * 3순위: 화면에서 직접 번호 입력 (app.js 가 처리)
 *
 * 카메라 영상과 사진은 브라우저 밖으로 나가지 않는다. 조회할 때는
 * 읽어 낸 바코드 숫자만 Open Food Facts 로 보낸다.
 */
(function (root) {
  'use strict';

  var ZXING_URL = 'https://cdn.jsdelivr.net/npm/@zxing/browser@0.1.5/+esm';
  var FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'itf', 'qr_code'];

  var stream = null;
  var videoEl = null;
  var timer = null;
  var detector = null;
  var zxingReader = null;
  var zxingControls = null;
  var running = false;
  var lastValue = '';
  var lastAt = 0;

  function hasNativeDetector() {
    return typeof root.BarcodeDetector === 'function';
  }

  function stop() {
    running = false;
    if (timer) {
      root.clearInterval(timer);
      timer = null;
    }
    if (zxingControls && typeof zxingControls.stop === 'function') {
      try { zxingControls.stop(); } catch (error) { /* 이미 멈춤 */ }
    }
    zxingControls = null;
    if (zxingReader && typeof zxingReader.reset === 'function') {
      try { zxingReader.reset(); } catch (error) { /* 무시 */ }
    }
    zxingReader = null;
    if (stream) {
      stream.getTracks().forEach(function (track) { track.stop(); });
      stream = null;
    }
    if (videoEl) {
      try { videoEl.pause(); } catch (error) { /* 무시 */ }
      videoEl.srcObject = null;
    }
    videoEl = null;
    detector = null;
  }

  function emit(code, onCode) {
    var value = String(code || '').replace(/[^0-9]/g, '');
    if (!value || value.length < 8 || value.length > 14) return;
    var now = Date.now();
    if (value === lastValue && now - lastAt < 2500) return; // 같은 코드 연속 인식 방지
    lastValue = value;
    lastAt = now;
    onCode(value);
  }

  async function nativeDetectLoop(onCode) {
    if (!running || !videoEl) return;
    try {
      if (videoEl.readyState >= 2) {
        var codes = await detector.detect(videoEl);
        if (codes && codes.length) {
          emit(codes[0].rawValue, onCode);
        }
      }
    } catch (error) {
      /* 프레임 하나 실패는 무시하고 계속 */
    }
    if (running) timer = root.setTimeout(function () { nativeDetectLoop(onCode); }, 220);
  }

  async function startZxing(onCode, onStatus) {
    onStatus('브라우저에 내장 스캐너가 없어 대체 스캐너를 불러오는 중이에요…');
    var mod;
    try {
      mod = await import(/* webpackIgnore: true */ ZXING_URL);
    } catch (error) {
      onStatus('대체 스캐너를 불러오지 못했어요. 사진으로 스캔하거나 바코드 번호를 직접 입력해 주세요.');
      return false;
    }
    if (!running || !videoEl) return false;
    try {
      zxingReader = new mod.BrowserMultiFormatReader();
      zxingControls = await zxingReader.decodeFromVideoElement(videoEl, function (result) {
        if (result) emit(result.getText(), onCode);
      });
      onStatus('카메라를 향해 바코드를 비춰 주세요.');
      return true;
    } catch (error) {
      onStatus('카메라 스캔을 시작하지 못했어요. 바코드 번호를 직접 입력해 주세요.');
      return false;
    }
  }

  /* 카메라를 열고 인식되는 즉시 onCode(barcode) 를 부른다. */
  async function start(video, options) {
    var opts = options || {};
    var onCode = typeof opts.onCode === 'function' ? opts.onCode : function () {};
    var onStatus = typeof opts.onStatus === 'function' ? opts.onStatus : function () {};
    stop();
    if (!root.navigator || !root.navigator.mediaDevices || !root.navigator.mediaDevices.getUserMedia) {
      onStatus('이 브라우저는 카메라를 지원하지 않아요. 바코드 번호를 직접 입력해 주세요.');
      return false;
    }
    try {
      stream = await root.navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } }
      });
    } catch (error) {
      var name = error && error.name;
      if (name === 'NotAllowedError') {
        onStatus('카메라 권한이 거부되었어요. 주소창의 권한을 허용하거나 바코드 번호를 직접 입력해 주세요.');
      } else if (name === 'NotFoundError' || name === 'OverconstrainedError') {
        onStatus('사용할 수 있는 카메라를 찾지 못했어요. 사진으로 스캔하거나 번호를 직접 입력해 주세요.');
      } else {
        onStatus('카메라를 열지 못했어요. 사진으로 스캔하거나 번호를 직접 입력해 주세요.');
      }
      return false;
    }

    videoEl = video;
    videoEl.srcObject = stream;
    videoEl.muted = true;
    videoEl.setAttribute('playsinline', '');
    try {
      await videoEl.play();
    } catch (error) {
      /* 일부 브라우저는 재생 시작을 미루지만 프레임은 들어온다 */
    }
    running = true;

    if (hasNativeDetector()) {
      try {
        var supported = [];
        if (typeof root.BarcodeDetector.getSupportedFormats === 'function') {
          supported = await root.BarcodeDetector.getSupportedFormats();
        }
        var formats = supported.length ? FORMATS.filter(function (f) { return supported.indexOf(f) >= 0; }) : FORMATS;
        detector = new root.BarcodeDetector({ formats: formats });
        onStatus('카메라를 향해 바코드를 비춰 주세요.');
        nativeDetectLoop(onCode);
        return true;
      } catch (error) {
        detector = null;
      }
    }
    return startZxing(onCode, onStatus);
  }

  async function zxing() {
    var mod = await import(/* webpackIgnore: true */ ZXING_URL);
    return mod;
  }

  /* 사진 파일에서 바코드를 읽는다. 실패하면 null. */
  async function decodeFile(file, onStatus) {
    if (!file) return null;
    var status = typeof onStatus === 'function' ? onStatus : function () {};
    var url = root.URL.createObjectURL(file);
    try {
      if (hasNativeDetector()) {
        try {
          var bitmap = await root.createImageBitmap(file);
          var det = new root.BarcodeDetector({ formats: FORMATS });
          var codes = await det.detect(bitmap);
          if (bitmap.close) bitmap.close();
          if (codes && codes.length) return String(codes[0].rawValue).replace(/[^0-9]/g, '');
        } catch (error) {
          /* 내장 감지기가 사진을 못 읽으면 ZXing 으로 */
        }
      }
      status('사진에서 바코드를 찾는 중이에요…');
      var mod = await zxing();
      var reader = new mod.BrowserMultiFormatReader();
      var result = await reader.decodeFromImageUrl(url);
      if (result) return String(result.getText()).replace(/[^0-9]/g, '');
      status('사진에서 바코드를 찾지 못했어요. 번호를 직접 입력해 주세요.');
      return null;
    } catch (error) {
      status('사진을 읽지 못했어요. 바코드 번호를 직접 입력해 주세요.');
      return null;
    } finally {
      root.URL.revokeObjectURL(url);
    }
  }

  /* Open Food Facts 조회. 네트워크가 막히면 reason:'network'. */
  async function lookup(barcode, timeoutMs) {
    var core = root.CHNOCrash;
    var url = core.offProductUrl(barcode);
    if (!url) return { ok: false, reason: 'bad_barcode', barcode: String(barcode || '') };
    var controller = typeof root.AbortController === 'function' ? new root.AbortController() : null;
    var timeout = root.setTimeout(function () {
      if (controller) controller.abort();
    }, timeoutMs || 9000);
    try {
      var res = await root.fetch(url, {
        headers: { Accept: 'application/json' },
        signal: controller ? controller.signal : undefined
      });
      if (!res.ok) {
        return { ok: false, reason: res.status === 404 ? 'not_found' : 'http_' + res.status, barcode: barcode };
      }
      var json = await res.json();
      return core.parseOffProduct(json, barcode);
    } catch (error) {
      return { ok: false, reason: 'network', barcode: String(barcode || '') };
    } finally {
      root.clearTimeout(timeout);
    }
  }

  root.CHNOScan = {
    hasNativeDetector: hasNativeDetector,
    start: start,
    stop: stop,
    isRunning: function () { return running; },
    decodeFile: decodeFile,
    lookup: lookup
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
