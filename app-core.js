/*
 * app-core.js — C·H·N·O Crash 계산 엔진
 *
 * DOM 을 모르는 순수 함수만 모았다. 브라우저에서는 window.CHNOCrash,
 * Node/테스트에서는 module.exports 로 노출된다.
 *
 * 담당
 *   1. 카페인 잔량 (지수 반감기 모델)과 숙면·일일 기준
 *   2. Crash Gradient — 잔량/임계 비율 → 색 팔레트 연속 보간 (OKLab)
 *   3. 내 음료 — 입력값 파싱·검증·저장 형태 정규화
 *   4. 바코드 — 번호 정규화, Open Food Facts 응답 해석
 *   5. 수면 피드백 — 잠들기까지 걸린 시간으로 개인 반감기 추정
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.CHNOCrash = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var MINUTE_MS = 60 * 1000;
  var HOUR_MS = 60 * MINUTE_MS;

  /* ── 1. 카페인 모델 ───────────────────────────────────────── */

  /* 민감도별 숙면 안전 임계 농도 (mg/kg). 1일 권고량을 야간 잔량 기준으로
   * 환산한 실용 기준값이며 의학적 진단 기준이 아니다. */
  var SENSITIVITY = {
    sensitive: { mgPerKg: 0.5, label: '민감' },
    normal: { mgPerKg: 0.7, label: '보통' },
    tolerant: { mgPerKg: 1.0, label: '둔감' }
  };

  /* 카페인의 겉보기 분포용적(Vd) ≈ 0.6 L/kg — 혈장 농도 추정에 쓴다. */
  var VD_L_PER_KG = 0.6;

  var HALF_LIFE_MIN = 3.0;
  var HALF_LIFE_MAX = 9.0;

  var DEFAULT_PROFILE = {
    age: 35,
    weightKg: 70,
    sensitivity: 'normal',
    baseHalfLifeHours: 5.0,
    bedtime: '23:30',
    thresholdMode: 'auto', // 'auto' = 체중·민감도 기준, 'manual' = 직접 지정
    thresholdMg: 50,
    mute: false
  };

  function clamp(value, min, max) {
    if (!isFinite(value)) return min;
    return Math.min(max, Math.max(min, value));
  }

  function round1(value) {
    return Math.round((Number(value) || 0) * 10) / 10;
  }

  /* 나이에 따른 반감기 보정. 20~49세 = 1.0, 청소년은 짧게, 50세 이상은 길게. */
  function ageHalfLifeFactor(age) {
    var a = Number(age);
    if (!isFinite(a) || a <= 0) return 1.0;
    if (a < 19) return 0.92;
    if (a < 50) return 1.0;
    if (a < 65) return 1.1;
    return 1.2;
  }

  function effectiveHalfLifeHours(profile) {
    var p = profile || {};
    var base = Number(p.baseHalfLifeHours);
    if (!isFinite(base) || base <= 0) base = DEFAULT_PROFILE.baseHalfLifeHours;
    return base * ageHalfLifeFactor(p.age);
  }

  /* 숙면 안전 임계값(mg). 자동 모드 = 체중 × 민감도 계수. */
  function sleepThresholdMg(profile) {
    var p = profile || {};
    if (p.thresholdMode === 'manual') {
      var manual = Number(p.thresholdMg);
      return isFinite(manual) && manual >= 0 ? manual : 50;
    }
    var weight = Number(p.weightKg);
    if (!isFinite(weight) || weight <= 0) weight = DEFAULT_PROFILE.weightKg;
    var sens = SENSITIVITY[p.sensitivity] || SENSITIVITY.normal;
    return Math.round(weight * sens.mgPerKg * 10) / 10;
  }

  /* 식약처 1일 카페인 섭취권고량: 만 19세 미만 2.5mg/kg, 성인 400mg/일. */
  function dailyLimitMg(profile) {
    var p = profile || {};
    var age = Number(p.age);
    if (isFinite(age) && age > 0 && age < 19) {
      var weight = Number(p.weightKg);
      if (!isFinite(weight) || weight <= 0) weight = DEFAULT_PROFILE.weightKg;
      return Math.round(weight * 2.5);
    }
    return 400;
  }

  function isYouth(profile) {
    var age = Number((profile || {}).age);
    return isFinite(age) && age > 0 && age < 19;
  }

  /* 특정 시각의 잔량. dose = { mg, atMs } */
  function remainingMg(dose, atMs, halfLifeHours) {
    if (!dose) return 0;
    var hl = Number(halfLifeHours);
    if (!isFinite(hl) || hl <= 0) return 0;
    var elapsedH = (atMs - dose.atMs) / HOUR_MS;
    if (elapsedH < 0) return 0; // 미래에 마실 잔은 아직 체내에 없다
    return (Number(dose.mg) || 0) * Math.pow(0.5, elapsedH / hl);
  }

  /* 여러 잔의 합. doses = [{ mg, atMs }] */
  function totalAt(doses, atMs, halfLifeHours) {
    var list = doses || [];
    var sum = 0;
    for (var i = 0; i < list.length; i++) {
      sum += remainingMg(list[i], atMs, halfLifeHours);
    }
    return sum;
  }

  /* 잔량이 임계값 아래로 내려가기까지 남은 분. 여러 잔이 겹쳐도 이분법으로 푼다. */
  function minutesUntilBelow(doses, thresholdMg, halfLifeHours, nowMs) {
    var threshold = Number(thresholdMg);
    if (!isFinite(threshold) || threshold < 0) threshold = 0;
    var now = typeof nowMs === 'number' ? nowMs : Date.now();
    if (totalAt(doses, now, halfLifeHours) <= threshold) return 0;

    var lo = 0;
    var hi = 48 * 60;
    if (totalAt(doses, now + hi * MINUTE_MS, halfLifeHours) > threshold) return Infinity;
    for (var i = 0; i < 64; i++) {
      var mid = (lo + hi) / 2;
      if (totalAt(doses, now + mid * MINUTE_MS, halfLifeHours) > threshold) lo = mid;
      else hi = mid;
    }
    return hi;
  }

  function mgPerKg(mg, weightKg) {
    var w = Number(weightKg);
    if (!isFinite(w) || w <= 0) w = DEFAULT_PROFILE.weightKg;
    return (Number(mg) || 0) / w;
  }

  function plasmaMgPerL(mg, weightKg) {
    var w = Number(weightKg);
    if (!isFinite(w) || w <= 0) w = DEFAULT_PROFILE.weightKg;
    return (Number(mg) || 0) / (w * VD_L_PER_KG);
  }

  /* 취침 예정 시각(오늘 또는 내일)의 timestamp */
  function bedtimeDate(nowMs, hhmm) {
    var now = new Date(typeof nowMs === 'number' ? nowMs : Date.now());
    var parts = String(hhmm || '23:30').split(':');
    var h = parseInt(parts[0], 10);
    var m = parseInt(parts[1], 10);
    if (!isFinite(h)) h = 23;
    if (!isFinite(m)) m = 30;
    var target = new Date(now.getTime());
    target.setHours(h, m, 0, 0);
    if (target.getTime() <= now.getTime()) target.setDate(target.getDate() + 1);
    return target;
  }

  /* 과거의 시각(HH:MM)을 timestamp 로. 오늘 그 시각이 아직 안 지났으면 어제로 본다.
   * 수면 피드백에서 "어젯밤 누운 시각"을 받을 때 쓴다. */
  function pastTimeToday(hhmm, nowMs) {
    var now = typeof nowMs === 'number' ? nowMs : Date.now();
    var parts = String(hhmm || '23:30').split(':');
    var h = parseInt(parts[0], 10);
    var m = parseInt(parts[1], 10);
    if (!isFinite(h)) h = 23;
    if (!isFinite(m)) m = 30;
    var target = new Date(now);
    target.setHours(h, m, 0, 0);
    if (target.getTime() > now) target.setDate(target.getDate() - 1);
    return target.getTime();
  }

  function forecastAtBedtime(doses, profile, nowMs) {
    var p = profile || DEFAULT_PROFILE;
    var now = typeof nowMs === 'number' ? nowMs : Date.now();
    var hl = effectiveHalfLifeHours(p);
    var bedtime = bedtimeDate(now, p.bedtime);
    var mg = totalAt(doses, bedtime.getTime(), hl);
    var threshold = sleepThresholdMg(p);
    return {
      atMs: bedtime.getTime(),
      mg: mg,
      threshold: threshold,
      status: statusFor(mg, threshold)
    };
  }

  /* 숙면 상태: 안전(임계 이하) / 주의(임계~2배) / 위험(2배 초과) */
  function statusFor(mg, threshold) {
    var t = Number(threshold);
    if (!isFinite(t) || t <= 0) t = 1;
    if (mg <= t) return 'safe';
    if (mg <= t * 2) return 'care';
    return 'risk';
  }

  var STATUS_LABEL = { safe: '안전', care: '주의', risk: '위험' };

  function formatDuration(minutes) {
    var m = Math.round(Number(minutes) || 0);
    if (m <= 0) return '0분';
    if (!isFinite(m)) return '—';
    var h = Math.floor(m / 60);
    var rest = m % 60;
    if (h === 0) return rest + '분';
    if (rest === 0) return h + '시간';
    return h + '시간 ' + rest + '분';
  }

  function formatClock(ms) {
    var d = new Date(ms);
    var h = d.getHours();
    var m = d.getMinutes();
    return (h < 10 ? '0' + h : String(h)) + ':' + (m < 10 ? '0' + m : String(m));
  }

  function decayCurve(doses, halfLifeHours, fromMs, toMs, steps) {
    var n = Math.max(2, Math.round(steps || 60));
    var out = [];
    var span = toMs - fromMs;
    for (var i = 0; i <= n; i++) {
      var t = fromMs + (span * i) / n;
      out.push({ t: t, mg: totalAt(doses, t, halfLifeHours) });
    }
    return out;
  }

  function totalIntakeSince(doses, sinceMs) {
    var list = doses || [];
    var sum = 0;
    for (var i = 0; i < list.length; i++) {
      if (list[i].atMs >= sinceMs) sum += Number(list[i].mg) || 0;
    }
    return sum;
  }

  function startOfToday(nowMs) {
    var d = new Date(typeof nowMs === 'number' ? nowMs : Date.now());
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }

  /* ── 2. Crash Gradient ────────────────────────────────────── */

  /* 비율(잔량 ÷ 숙면 임계)에 따라 색이 흐르는 다섯 정거장.
   * 에스프레소 앰버(각성) → 선셋 코랄 → 트와라이트 인디고 → 코발트 블루 →
   * 미드나잇 네이비(수면 준비). 정거장 사이는 OKLab 에서 선형 보간한다. */
  var STOPS = [
    {
      ratio: 2.4,
      key: 'espresso',
      name: '에스프레소 앰버',
      mood: '각성 · 고농도',
      colors: {
        bgTop: '#2c1206', bgBottom: '#0c0704',
        glowA: '#ff9a34', glowB: '#c2410c',
        accent: '#ffb266', accent2: '#ff7d2e',
        ink: '#fff3e4'
      }
    },
    {
      ratio: 1.55,
      key: 'sunset',
      name: '선셋 코랄',
      mood: '전환기 · 아직 높음',
      colors: {
        bgTop: '#2a0f18', bgBottom: '#0d0509',
        glowA: '#ff6f61', glowB: '#b5235a',
        accent: '#ff9d86', accent2: '#ff5f6d',
        ink: '#fff0ec'
      }
    },
    {
      ratio: 1.0,
      key: 'twilight',
      name: '트와라이트 인디고',
      mood: '경계 · 숙면 임계',
      colors: {
        bgTop: '#14163a', bgBottom: '#06070f',
        glowA: '#6a73ff', glowB: '#2b36a8',
        accent: '#a3adff', accent2: '#6470ff',
        ink: '#eef0ff'
      }
    },
    {
      ratio: 0.55,
      key: 'cobalt',
      name: '코발트 블루',
      mood: '감소 · 수면 준비',
      colors: {
        bgTop: '#0a1630', bgBottom: '#040812',
        glowA: '#3f7ae0', glowB: '#1f3f8f',
        accent: '#8fb6ff', accent2: '#4f86e8',
        ink: '#eaf2ff'
      }
    },
    {
      ratio: 0.15,
      key: 'midnight',
      name: '미드나잇 네이비',
      mood: '고요 · 0mg 근접',
      colors: {
        bgTop: '#040814', bgBottom: '#010206',
        glowA: '#8fb4ea', glowB: '#27406e',
        accent: '#a8c6f5', accent2: '#6d93cc',
        ink: '#e8eefb'
      }
    }
  ];

  var COLOR_KEYS = ['bgTop', 'bgBottom', 'glowA', 'glowB', 'accent', 'accent2', 'ink'];

  function ratioFor(mg, thresholdMg) {
    var value = Number(mg);
    var threshold = Number(thresholdMg);
    if (!isFinite(value) || value <= 0) return 0;
    if (!isFinite(threshold) || threshold <= 0) return 0;
    return value / threshold;
  }

  function clamp01(value) {
    if (!isFinite(value)) return 0;
    return Math.min(1, Math.max(0, value));
  }

  function hexToRgb(hex) {
    var value = String(hex || '').trim().replace('#', '');
    if (value.length === 3) {
      value = value[0] + value[0] + value[1] + value[1] + value[2] + value[2];
    }
    if (!/^[0-9a-fA-F]{6}$/.test(value)) return { r: 0, g: 0, b: 0 };
    return {
      r: parseInt(value.slice(0, 2), 16),
      g: parseInt(value.slice(2, 4), 16),
      b: parseInt(value.slice(4, 6), 16)
    };
  }

  function rgbToHex(rgb) {
    function part(v) {
      var n = Math.round(clamp(v, 0, 255));
      return (n < 16 ? '0' : '') + n.toString(16);
    }
    return '#' + part(rgb.r) + part(rgb.g) + part(rgb.b);
  }

  function srgbToLinear(channel) {
    var c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }

  function linearToSrgb(value) {
    var c = value <= 0.0031308 ? value * 12.92 : 1.055 * Math.pow(value, 1 / 2.4) - 0.055;
    return c * 255;
  }

  function rgbToOklab(rgb) {
    var r = srgbToLinear(rgb.r);
    var g = srgbToLinear(rgb.g);
    var b = srgbToLinear(rgb.b);
    var l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
    var m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
    var s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;
    var l_ = Math.cbrt(l);
    var m_ = Math.cbrt(m);
    var s_ = Math.cbrt(s);
    return {
      L: 0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_,
      a: 1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_,
      b: 0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_
    };
  }

  function oklabToRgb(lab) {
    var l_ = lab.L + 0.3963377774 * lab.a + 0.2158037573 * lab.b;
    var m_ = lab.L - 0.1055613458 * lab.a - 0.0638541728 * lab.b;
    var s_ = lab.L - 0.0894841775 * lab.a - 1.2914855480 * lab.b;
    var l = l_ * l_ * l_;
    var m = m_ * m_ * m_;
    var s = s_ * s_ * s_;
    var r = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
    var g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
    var b = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s;
    return {
      r: linearToSrgb(r),
      g: linearToSrgb(g),
      b: linearToSrgb(b)
    };
  }

  /* 두 색을 OKLab 에서 섞는다. t=0 → a, t=1 → b. */
  function lerpColor(aHex, bHex, t) {
    var k = clamp01(t);
    if (k === 0) return String(aHex).toLowerCase();
    if (k === 1) return String(bHex).toLowerCase();
    var labA = rgbToOklab(hexToRgb(aHex));
    var labB = rgbToOklab(hexToRgb(bHex));
    return rgbToHex(oklabToRgb({
      L: labA.L + (labB.L - labA.L) * k,
      a: labA.a + (labB.a - labA.a) * k,
      b: labA.b + (labB.b - labA.b) * k
    }));
  }

  function mixPalettes(palA, palB, t) {
    var out = {};
    for (var i = 0; i < COLOR_KEYS.length; i++) {
      var key = COLOR_KEYS[i];
      out[key] = lerpColor(palA[key], palB[key], t);
    }
    return out;
  }

  /* 비율 → 팔레트. 정거장 밖은 양 끝으로 고정, 안쪽은 이웃 정거장 사이 보간. */
  function themeForRatio(ratio) {
    var r = Number(ratio);
    if (!isFinite(r) || r < 0) r = 0;
    var first = STOPS[0];
    var last = STOPS[STOPS.length - 1];
    if (r >= first.ratio) {
      return {
        ratio: r, key: first.key, name: first.name, mood: first.mood,
        colors: Object.assign({}, first.colors),
        from: first.key, to: first.key, t: 0
      };
    }
    if (r <= last.ratio) {
      return {
        ratio: r, key: last.key, name: last.name, mood: last.mood,
        colors: Object.assign({}, last.colors),
        from: last.key, to: last.key, t: 0
      };
    }
    for (var i = 0; i < STOPS.length - 1; i++) {
      var hi = STOPS[i];
      var lo = STOPS[i + 1];
      if (r <= hi.ratio && r >= lo.ratio) {
        var span = hi.ratio - lo.ratio;
        var t = span > 0 ? (hi.ratio - r) / span : 0;
        /* 표시 이름은 색이 더 가까운 쪽을 쓴다 (t<0.5 → 위 정거장). */
        var near = t <= 0.5 ? hi : lo;
        return {
          ratio: r, key: near.key, name: near.name, mood: near.mood,
          colors: mixPalettes(hi.colors, lo.colors, t),
          from: hi.key, to: lo.key, t: t
        };
      }
    }
    return { ratio: r, key: last.key, name: last.name, mood: last.mood, colors: Object.assign({}, last.colors), from: last.key, to: last.key, t: 0 };
  }

  function rgba(hex, alpha) {
    var rgb = hexToRgb(hex);
    return 'rgba(' + rgb.r + ', ' + rgb.g + ', ' + rgb.b + ', ' + alpha + ')';
  }

  /* CSS 변수 묶음. app.js 가 documentElement.style.setProperty 로 그대로 꽂는다. */
  function themeCssVars(theme) {
    var c = theme.colors;
    return {
      '--bg-top': c.bgTop,
      '--bg-bottom': c.bgBottom,
      '--glow-a': c.glowA,
      '--glow-b': c.glowB,
      '--glow-a-soft': rgba(c.glowA, 0.5),
      '--glow-b-soft': rgba(c.glowB, 0.42),
      '--accent': c.accent,
      '--accent-2': c.accent2,
      '--accent-soft': rgba(c.accent, 0.16),
      '--accent-line': rgba(c.accent, 0.42),
      '--ink': c.ink
    };
  }

  /* 미리보기 슬라이더 범위 */
  var PREVIEW_MAX_HOURS = 14;

  function previewTime(nowMs, hoursAhead) {
    var h = clamp(Number(hoursAhead) || 0, 0, PREVIEW_MAX_HOURS);
    return nowMs + h * HOUR_MS;
  }

  /* ── 3. 내 음료 ───────────────────────────────────────────── */

  var CUSTOM_CATEGORIES = [
    { id: 'coffee', label: '커피' },
    { id: 'tea', label: '티' },
    { id: 'energy', label: '에너지' },
    { id: 'etc', label: '기타' }
  ];

  var CUSTOM_LIMITS = { nameMax: 40, volumeMin: 10, volumeMax: 2000, caffeineMax: 1000 };

  function parseNumberText(text) {
    if (typeof text === 'number') return isFinite(text) ? text : NaN;
    var match = String(text == null ? '' : text).replace(/,/g, '.').match(/-?\d+(\.\d+)?/);
    return match ? Number(match[0]) : NaN;
  }

  /* "355ml" / "1.5 L" / "12 x 355 ml" → mL (묶음 표기는 1개 기준) */
  function parseVolumeText(text) {
    var raw = String(text == null ? '' : text).toLowerCase().trim();
    if (!raw) return NaN;
    var multi = raw.match(/(\d+)\s*[x×]\s*(\d+(?:[.,]\d+)?)/);
    var target = raw;
    if (multi) target = multi[2];
    var match = target.match(/(\d+(?:[.,]\d+)?)\s*(ml|밀리리터|l|리터|ℓ|g|그램)?/);
    if (!match) return NaN;
    var value = Number(match[1].replace(',', '.'));
    if (!isFinite(value)) return NaN;
    var unit = match[2] || '';
    if (unit === 'l' || unit === '리터' || unit === 'ℓ') value *= 1000;
    return value;
  }

  /* "150mg" / "150" → mg */
  function parseCaffeineText(text) {
    if (typeof text === 'number') return isFinite(text) ? text : NaN;
    var raw = String(text == null ? '' : text).toLowerCase().trim();
    if (!raw) return NaN;
    return parseNumberText(raw);
  }

  function isCustomCategory(id) {
    for (var i = 0; i < CUSTOM_CATEGORIES.length; i++) {
      if (CUSTOM_CATEGORIES[i].id === id) return true;
    }
    return false;
  }

  function categoryLabel(id) {
    for (var i = 0; i < CUSTOM_CATEGORIES.length; i++) {
      if (CUSTOM_CATEGORIES[i].id === id) return CUSTOM_CATEGORIES[i].label;
    }
    return '기타';
  }

  /* 입력값 검증. 항상 {ok, value, errors} 를 돌려주고 value 는 저장 가능한 형태. */
  function validateCustomDrink(input) {
    var raw = input || {};
    var errors = {};

    var name = String(raw.name == null ? '' : raw.name).trim().replace(/\s+/g, ' ');
    if (!name) errors.name = '음료 이름을 입력해 주세요.';
    else if (name.length > CUSTOM_LIMITS.nameMax) {
      errors.name = '이름은 ' + CUSTOM_LIMITS.nameMax + '자까지 저장할 수 있어요.';
    }

    var volume = parseVolumeText(raw.volumeMl != null ? raw.volumeMl : raw.volume);
    if (!isFinite(volume)) errors.volumeMl = '용량을 숫자로 입력해 주세요. (예: 355)';
    else if (volume < CUSTOM_LIMITS.volumeMin || volume > CUSTOM_LIMITS.volumeMax) {
      errors.volumeMl = '용량은 ' + CUSTOM_LIMITS.volumeMin + '~' + CUSTOM_LIMITS.volumeMax + 'mL 사이로 입력해 주세요.';
    }

    var caffeine = parseCaffeineText(raw.caffeineMg != null ? raw.caffeineMg : raw.caffeine);
    if (!isFinite(caffeine)) errors.caffeineMg = '카페인 양을 숫자로 입력해 주세요. (예: 150)';
    else if (caffeine < 0 || caffeine > CUSTOM_LIMITS.caffeineMax) {
      errors.caffeineMg = '카페인은 0~' + CUSTOM_LIMITS.caffeineMax + 'mg 사이로 입력해 주세요.';
    }

    var category = String(raw.category || 'coffee');
    if (!isCustomCategory(category)) {
      errors.category = '분류를 선택해 주세요.';
      category = 'coffee';
    }

    var ok = Object.keys(errors).length === 0;
    return {
      ok: ok,
      errors: errors,
      value: {
        name: name,
        category: category,
        volumeMl: ok ? Math.round(volume) : 0,
        caffeineMg: ok ? Math.round(caffeine * 10) / 10 : 0,
        brand: String(raw.brand || '내 음료').trim().slice(0, 30) || '내 음료',
        barcode: raw.barcode ? normalizeBarcode(raw.barcode) : ''
      }
    };
  }

  function mgPer100(caffeineMg, volumeMl) {
    var v = Number(volumeMl);
    if (!isFinite(v) || v <= 0) return 0;
    return ((Number(caffeineMg) || 0) / v) * 100;
  }

  /* 저장된 내 음료 → 목록에서 쓰는 item 형태 (기본 DB 와 같은 모양) */
  function customToItem(drink) {
    if (!drink) return null;
    var volume = Math.round(Number(drink.volumeMl) || 0);
    var mg = Number(drink.caffeineMg) || 0;
    return {
      id: drink.id,
      brand: drink.brand || '내 음료',
      brand_id: 'custom',
      name: drink.name,
      category: 'custom',
      customCategory: drink.category || 'etc',
      tags: [drink.name, categoryLabel(drink.category), '내 음료', drink.barcode || ''].filter(Boolean),
      source_id: 'custom',
      barcode: drink.barcode || '',
      isCustom: true,
      variants: [{
        label: volume + 'ml',
        volume_ml: volume,
        caffeine_mg: mg,
        confidence: 'user'
      }]
    };
  }

  /* localStorage 에서 읽은 값 정리. 깨진 항목은 조용히 버린다. */
  function normalizeStoredCustoms(raw) {
    var list = Array.isArray(raw) ? raw : [];
    var out = [];
    var seen = {};
    for (var i = 0; i < list.length; i++) {
      var item = list[i];
      if (!item || typeof item !== 'object') continue;
      var id = String(item.id || '').trim();
      if (!id || seen[id]) continue;
      var check = validateCustomDrink(item);
      if (!check.ok) continue;
      seen[id] = true;
      out.push({
        id: id,
        name: check.value.name,
        category: check.value.category,
        volumeMl: check.value.volumeMl,
        caffeineMg: check.value.caffeineMg,
        brand: check.value.brand,
        barcode: check.value.barcode,
        createdAt: Number(item.createdAt) || 0,
        updatedAt: Number(item.updatedAt) || 0
      });
    }
    return out;
  }

  function newCustomId(nowMs) {
    var now = typeof nowMs === 'number' ? nowMs : Date.now();
    return 'c' + now.toString(36) + Math.random().toString(36).slice(2, 6);
  }

  /* ── 4. 바코드 ────────────────────────────────────────────── */

  /* 사용자가 친 번호·스캔 결과에서 숫자만 남긴다. 8~14자리만 유효. */
  function normalizeBarcode(text) {
    var digits = String(text == null ? '' : text).replace(/[^0-9]/g, '');
    if (digits.length < 8 || digits.length > 14) return '';
    return digits;
  }

  function firstNumber(text) {
    var match = String(text == null ? '' : text).match(/\d+(?:[.,]\d+)?/);
    return match ? Number(match[0].replace(',', '.')) : NaN;
  }

  /* Open Food Facts v2 product JSON → 저장 가능한 초안.
   * 카페인 정보는 비어 있는 제품이 많으므로 null 이면 사용자가 채운다. */
  function parseOffProduct(json, barcode) {
    var code = normalizeBarcode(barcode);
    if (!json || typeof json !== 'object') return { ok: false, reason: 'bad_response', barcode: code };
    if (Number(json.status) !== 1 || !json.product) {
      return { ok: false, reason: 'not_found', barcode: code };
    }
    var p = json.product;
    var name = String(p.product_name_ko || p.product_name || '').trim();
    var brand = String(p.brands || '').split(',')[0].trim();
    if (!name && brand) name = brand;

    var volume = NaN;
    if (isFinite(Number(p.product_quantity)) && Number(p.product_quantity) > 0) {
      volume = Number(p.product_quantity);
    } else if (p.quantity) {
      volume = parseVolumeText(p.quantity);
    } else if (p.serving_size) {
      volume = parseVolumeText(p.serving_size);
    }

    var caffeine = null;
    var n = p.nutriments || {};
    if (isFinite(Number(n.caffeine_serving)) && Number(n.caffeine_serving) > 0) {
      caffeine = Number(n.caffeine_serving);
    } else if (isFinite(Number(n.caffeine_100g)) && Number(n.caffeine_100g) >= 0 && isFinite(volume)) {
      /* 카페인은 g/100g 단위로 들어온다 → mg 로 환산 */
      caffeine = Number(n.caffeine_100g) * 1000 * (volume / 100);
    }

    return {
      ok: true,
      barcode: code || String(p.code || ''),
      name: name,
      brand: brand || '조회한 제품',
      volumeMl: isFinite(volume) && volume > 0 ? Math.round(volume) : null,
      caffeineMg: caffeine != null && isFinite(caffeine) ? Math.round(caffeine * 10) / 10 : null,
      category: guessCategory(p)
    };
  }

  function guessCategory(product) {
    var tags = (product.categories_tags || []).join(' ').toLowerCase();
    var text = ((product.product_name || '') + ' ' + (product.product_name_ko || '')).toLowerCase();
    if (/energy|에너지/.test(tags + ' ' + text)) return 'energy';
    if (/tea|차|티/.test(tags + ' ' + text)) return 'tea';
    if (/coffee|커피/.test(tags + ' ' + text)) return 'coffee';
    return 'etc';
  }

  /* 조회 결과를 음료 입력 폼 초안으로 */
  function barcodeDraft(product) {
    if (!product || !product.ok) {
      return { name: '', category: 'etc', volumeMl: '', caffeineMg: '', barcode: (product && product.barcode) || '' };
    }
    return {
      name: product.name || '',
      brand: product.brand || '내 음료',
      category: product.category || 'etc',
      volumeMl: product.volumeMl == null ? '' : product.volumeMl,
      caffeineMg: product.caffeineMg == null ? '' : product.caffeineMg,
      barcode: product.barcode || ''
    };
  }

  /* Open Food Facts 조회 URL. 테스트에서도 같은 함수를 쓴다. */
  function offProductUrl(barcode) {
    var code = normalizeBarcode(barcode);
    if (!code) return '';
    return 'https://world.openfoodfacts.org/api/v2/product/' + code +
      '.json?fields=code,product_name,product_name_ko,brands,quantity,product_quantity,serving_size,nutriments,categories_tags';
  }

  /* ── 5. 수면 피드백 ───────────────────────────────────────── */

  var SLEEP_QUALITY = [
    { value: 5, label: '아주 잘 잤다' },
    { value: 4, label: '잘 잤다' },
    { value: 3, label: '보통' },
    { value: 2, label: '뒤척였다' },
    { value: 1, label: '거의 못 잤다' }
  ];

  var LATENCY_BASE_MIN = 20;
  var LATENCY_LOG_MIN = 60;
  var LATENCY_MAX_MIN = 180;

  /* 임계 대비 잔량(x) → 기대 잠들기 시간(분).
   * x=0(카페인 없음) 20분, x=1(숙면 임계) 62분, x=2 86분, x=4 117분.
   * 로그 곡선이라 아주 높은 잔량에서도 값이 계속 벌어져, 기록이 반감기를
   * 가려내는 데 쓸 수 있다. 180분에서 자른다. 진단이 아닌 휴리스틱이다. */
  function expectedLatencyMin(residualMg, thresholdMg) {
    var t = Number(thresholdMg);
    if (!isFinite(t) || t <= 0) t = 1;
    var x = Math.max(0, Number(residualMg) || 0) / t;
    var value = LATENCY_BASE_MIN + LATENCY_LOG_MIN * Math.log(1 + x);
    return Math.min(LATENCY_MAX_MIN, value);
  }

  function recordResidual(record, halfLifeHours) {
    if (!record || !Array.isArray(record.doses)) return 0;
    return totalAt(record.doses, record.bedAtMs, halfLifeHours);
  }

  /* 수면 기록들로 개인 반감기를 격자 탐색.
   * 손실 = 평균 제곱오차(분²) + lambda × (현재값에서 벗어난 정도)².
   * 표본이 적을수록 현재값 근처에 머물도록 정규화한다. */
  function estimateHalfLife(records, options) {
    var opts = options || {};
    var current = Number(opts.currentHalfLifeHours);
    if (!isFinite(current) || current <= 0) current = DEFAULT_PROFILE.baseHalfLifeHours;
    var threshold = Number(opts.thresholdMg);
    if (!isFinite(threshold) || threshold <= 0) threshold = 50;
    var lambda = isFinite(Number(opts.lambda)) ? Number(opts.lambda) : 0;
    var min = isFinite(Number(opts.min)) ? Number(opts.min) : HALF_LIFE_MIN;
    var max = isFinite(Number(opts.max)) ? Number(opts.max) : HALF_LIFE_MAX;
    var step = isFinite(Number(opts.step)) && Number(opts.step) > 0 ? Number(opts.step) : 0.05;

    var list = Array.isArray(records) ? records : [];
    var used = [];
    var skipped = 0;
    for (var i = 0; i < list.length; i++) {
      var rec = list[i] || {};
      var latency = Number(rec.latencyMin);
      if (!isFinite(latency) || latency < 0 || !isFinite(Number(rec.bedAtMs))) { skipped++; continue; }
      if (!Array.isArray(rec.doses) || !rec.doses.length) { skipped++; continue; }
      if (recordResidual(rec, current) < 1) { skipped++; continue; }
      used.push({ record: rec, latency: latency });
    }

    if (!used.length) {
      return {
        halfLife: current, samples: 0, skipped: skipped,
        rms: null, delta: 0, applied: false, reason: 'no_samples'
      };
    }

    /* 표본이 적을수록 현재 반감기에 강하게 붙잡아 둔다.
     * 8개면 lambda 2.5, 3개면 6.7 — 기록이 쌓일수록 데이터가 이긴다. */
    if (!lambda) lambda = clamp(20 / used.length, 1.5, 10);

    var bestHL = current;
    var bestLoss = Infinity;
    var bestRms = null;
    for (var hl = min; hl <= max + 1e-9; hl += step) {
      var sum = 0;
      for (var k = 0; k < used.length; k++) {
        var residual = recordResidual(used[k].record, hl);
        var predicted = expectedLatencyMin(residual, threshold);
        var diff = predicted - used[k].latency;
        sum += diff * diff;
      }
      var mse = sum / used.length;
      var drift = hl - current;
      var loss = mse + lambda * drift * drift;
      if (loss < bestLoss - 1e-9) {
        bestLoss = loss;
        bestHL = hl;
        bestRms = Math.sqrt(mse);
      }
    }

    bestHL = clamp(bestHL, min, max);
    /* 한 번에 1.5시간 넘게 움직이지 않는다. 기록 몇 개로 반감기를 크게
     * 흔들면 다음 잠자리 예측이 오히려 불안해지므로, 보정은 조금씩 쌓는다. */
    var maxDelta = isFinite(Number(opts.maxDelta)) ? Math.abs(Number(opts.maxDelta)) : 1.5;
    bestHL = clamp(bestHL, current - maxDelta, current + maxDelta);
    bestHL = Math.round(clamp(bestHL, min, max) * 10) / 10;
    return {
      halfLife: bestHL,
      samples: used.length,
      skipped: skipped,
      rms: bestRms == null ? null : Math.round(bestRms * 10) / 10,
      delta: Math.round((bestHL - current) * 10) / 10,
      applied: true,
      reason: used.length < 2 ? 'few_samples' : 'ok'
    };
  }

  return {
    MINUTE_MS: MINUTE_MS,
    HOUR_MS: HOUR_MS,
    SENSITIVITY: SENSITIVITY,
    VD_L_PER_KG: VD_L_PER_KG,
    HALF_LIFE_MIN: HALF_LIFE_MIN,
    HALF_LIFE_MAX: HALF_LIFE_MAX,
    DEFAULT_PROFILE: DEFAULT_PROFILE,
    STATUS_LABEL: STATUS_LABEL,
    STOPS: STOPS,
    COLOR_KEYS: COLOR_KEYS,
    PREVIEW_MAX_HOURS: PREVIEW_MAX_HOURS,
    CUSTOM_CATEGORIES: CUSTOM_CATEGORIES,
    CUSTOM_LIMITS: CUSTOM_LIMITS,
    SLEEP_QUALITY: SLEEP_QUALITY,

    clamp: clamp,
    round1: round1,
    ageHalfLifeFactor: ageHalfLifeFactor,
    effectiveHalfLifeHours: effectiveHalfLifeHours,
    sleepThresholdMg: sleepThresholdMg,
    dailyLimitMg: dailyLimitMg,
    isYouth: isYouth,
    remainingMg: remainingMg,
    totalAt: totalAt,
    minutesUntilBelow: minutesUntilBelow,
    mgPerKg: mgPerKg,
    plasmaMgPerL: plasmaMgPerL,
    bedtimeDate: bedtimeDate,
    pastTimeToday: pastTimeToday,
    forecastAtBedtime: forecastAtBedtime,
    statusFor: statusFor,
    formatDuration: formatDuration,
    formatClock: formatClock,
    decayCurve: decayCurve,
    totalIntakeSince: totalIntakeSince,
    startOfToday: startOfToday,

    ratioFor: ratioFor,
    themeForRatio: themeForRatio,
    themeCssVars: themeCssVars,
    lerpColor: lerpColor,
    hexToRgb: hexToRgb,
    rgbToHex: rgbToHex,
    rgbToOklab: rgbToOklab,
    oklabToRgb: oklabToRgb,
    previewTime: previewTime,

    parseNumberText: parseNumberText,
    parseVolumeText: parseVolumeText,
    parseCaffeineText: parseCaffeineText,
    validateCustomDrink: validateCustomDrink,
    mgPer100: mgPer100,
    customToItem: customToItem,
    normalizeStoredCustoms: normalizeStoredCustoms,
    newCustomId: newCustomId,
    categoryLabel: categoryLabel,

    normalizeBarcode: normalizeBarcode,
    parseOffProduct: parseOffProduct,
    barcodeDraft: barcodeDraft,
    offProductUrl: offProductUrl,

    expectedLatencyMin: expectedLatencyMin,
    recordResidual: recordResidual,
    estimateHalfLife: estimateHalfLife
  };
});
