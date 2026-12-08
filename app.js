/*
 * app.js — C·H·N·O Crash (카페인 타이머 v2)
 *
 * • 음료 DB: data/caffeine_beverages_ko.json (브랜드 공식 표기·라벨·식약처)
 * • 계산·보간: app-core.js (반감기 모델, Crash Gradient, 검증, 추정)
 * • 스캔: js/scanner.js (BarcodeDetector → ZXing → 수동 입력)
 * • 저장: localStorage (프로필 / 기록 / 즐겨찾기 / 내 음료 / 수면 기록)
 */
(function () {
  'use strict';

  var C = window.CHNOCrash;
  var Scan = window.CHNOScan;

  /* ── PWA 설치 프롬프트 ───────────────────────────────────────
     크롬이 "설치 가능" 시점에 보내는 beforeinstallprompt 를 그대로 잡아 둔다.
     event.preventDefault() 를 부르지 않으므로 크롬 자동 설치 배너는 계속 뜨고,
     앱 설치 버튼을 누르면 같은 프롬프트를 그때 바로 띄운다. */
  var deferredInstallPrompt = null;

  window.addEventListener('beforeinstallprompt', function (event) {
    deferredInstallPrompt = event;
  });

  window.addEventListener('appinstalled', function () {
    deferredInstallPrompt = null;
    var installedBtn = document.getElementById('btn-install');
    if (installedBtn) installedBtn.hidden = true;
  });

  var KEY = {
    profile: 'chno.crash.profile.v1',
    doses: 'chno.crash.doses.v1',
    favorites: 'chno.crash.fav.v1',
    recent: 'chno.crash.recent.v1',
    lastVariant: 'chno.crash.lastVariant.v1',
    custom: 'chno.crash.custom.v1',
    sleep: 'chno.crash.sleep.v1',
    briefing: 'chno.crash.briefing.v1',
    warned: 'chno.crash.warned.v1'
  };

  /* ── 제휴 · 광고 슬롯 ─────────────────────────────────────────
     섭취 가드 모달의 "대신 이건 어때요" 아래에 들어가는 자리.
     쿠팡 파트너스·애드센스·AdMob 네이티브를 붙일 때 이 객체만 고치면 된다.

       PARTNER_RECOMMENDATION_SLOT.enabled = true;
       PARTNER_RECOMMENDATION_SLOT.render = function () {
         return '<a class="partner-card" ...>...</a>';
       };
  */
  var PARTNER_RECOMMENDATION_SLOT = {
    id: 'partner-recommendation',
    enabled: false,
    title: '제휴 추천 자리',
    subtitle: '쿠팡 파트너스 · 애드센스 · AdMob 네이티브 광고를 연결할 수 있는 슬롯입니다.',
    render: null
  };

  var CATEGORIES = [
    { id: 'all', label: '전체' },
    { id: 'fav', label: '★' },
    { id: 'recent', label: '최근' },
    { id: 'custom', label: '내 음료' },
    { id: 'franchise', label: '프랜차이즈' },
    { id: 'rtd', label: '편의점' },
    { id: 'energy', label: '에너지' },
    { id: 'tea_soda', label: '차·탄산' },
    { id: 'etc', label: '기준값' }
  ];

  var SIDE_EFFECTS = [
    { icon: '😴', title: '잠들기까지 길어져요', desc: '아데노신 수용체를 막아 졸림을 미루고, 취침 6시간 전에 마셔도 잠자리에 드는 시간이 늘어날 수 있어요.' },
    { icon: '🌙', title: '깊은 잠이 줄어요', desc: '서파수면과 렘수면이 줄어, 잠은 자도 개운하지 않고 꿈이 자주 끊길 수 있어요.' },
    { icon: '💓', title: '두근거림 · 심박 상승', desc: '각성 효과로 안정시 심박수가 오르고 예민해지거나 손이 떨릴 수 있어요.' },
    { icon: '🔥', title: '속쓰림 · 위산', desc: '위산 분비를 늘려 공복에 마시면 속이 쓰리거나 역류가 심해질 수 있어요.' },
    { icon: '💧', title: '이뇨 · 탈수', desc: '소변량이 늘어 수분이 빠지고, 늦게 마시면 밤중에 화장실에 가게 돼요.' },
    { icon: '🔁', title: '내성 · 반동 피로', desc: '자주 마시면 같은 양으로 덜 깨어나고, 줄이면 피로가 몰려옵니다. 며칠 쉬면 돌아와요.' }
  ];

  var state = {
    data: null,
    itemsById: new Map(),
    custom: [],
    profile: Object.assign({}, C.DEFAULT_PROFILE),
    doses: [],
    favorites: new Set(),
    recent: [],
    lastVariant: {},
    sleepRecords: [],
    filter: 'all',
    favOnly: false,
    query: '',
    previewHours: 0,
    modalOpen: false,
    lastRemoved: null,
    toastTimer: null,
    pendingLog: null,
    scanBusy: false,
    scanDraft: null,
    ui: { sizeItemId: null, editingId: null, category: 'coffee', sensitivity: 'normal', thresholdMode: 'auto' }
  };

  function $(sel) { return document.querySelector(sel); }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function loadJSON(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      if (!raw) return fallback;
      var parsed = JSON.parse(raw);
      return parsed == null ? fallback : parsed;
    } catch (error) {
      return fallback;
    }
  }

  function saveJSON(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (error) {
      /* 저장 공간이 없거나 사생활 보호 모드면 조용히 넘어간다 */
    }
  }

  function normalizeProfile(raw) {
    var p = Object.assign({}, C.DEFAULT_PROFILE, raw || {});
    p.age = C.clamp(Math.round(Number(p.age) || 35), 10, 99);
    p.weightKg = C.clamp(Number(p.weightKg) || 70, 30, 200);
    p.baseHalfLifeHours = C.clamp(Number(p.baseHalfLifeHours) || 5, C.HALF_LIFE_MIN, C.HALF_LIFE_MAX);
    if (!C.SENSITIVITY[p.sensitivity]) p.sensitivity = 'normal';
    if (p.thresholdMode !== 'manual') p.thresholdMode = 'auto';
    p.thresholdMg = C.clamp(Number(p.thresholdMg) || 50, 0, 400);
    if (!/^\d{1,2}:\d{2}$/.test(String(p.bedtime))) p.bedtime = '23:30';
    p.mute = !!p.mute;
    return p;
  }

  function loadState() {
    state.profile = normalizeProfile(loadJSON(KEY.profile, {}));
    var rawDoses = loadJSON(KEY.doses, []);
    state.doses = (Array.isArray(rawDoses) ? rawDoses : []).filter(function (d) {
      return d && isFinite(Number(d.mg)) && isFinite(Number(d.atMs)) && Number(d.atMs) > 0;
    }).map(function (d) {
      return {
        id: String(d.id || ''),
        itemId: d.itemId,
        brand: d.brand,
        name: d.name,
        label: d.label,
        volumeMl: Number(d.volumeMl) || 0,
        mg: Number(d.mg) || 0,
        atMs: Number(d.atMs),
        isCustom: !!d.isCustom
      };
    });
    var fav = loadJSON(KEY.favorites, []);
    state.favorites = new Set(Array.isArray(fav) ? fav.map(String) : []);
    var recent = loadJSON(KEY.recent, []);
    state.recent = Array.isArray(recent) ? recent.map(String).slice(0, 12) : [];
    state.lastVariant = loadJSON(KEY.lastVariant, {}) || {};
    state.custom = C.normalizeStoredCustoms(loadJSON(KEY.custom, []));
    var sleepRecords = loadJSON(KEY.sleep, []);
    state.sleepRecords = (Array.isArray(sleepRecords) ? sleepRecords : []).filter(function (r) {
      return r && isFinite(Number(r.bedAtMs)) && isFinite(Number(r.latencyMin));
    }).map(function (r) {
      return {
        id: String(r.id || ''),
        bedAtMs: Number(r.bedAtMs),
        latencyMin: Number(r.latencyMin),
        quality: Number(r.quality) || 3,
        note: String(r.note || ''),
        doses: Array.isArray(r.doses) ? r.doses.map(function (d) {
          return { mg: Number(d.mg) || 0, atMs: Number(d.atMs) || 0 };
        }) : [],
        savedAt: Number(r.savedAt) || 0
      };
    });
  }

  function saveDoses() { saveJSON(KEY.doses, state.doses); }
  function saveProfile() { saveJSON(KEY.profile, state.profile); }
  function saveCustom() { saveJSON(KEY.custom, state.custom); }
  function saveSleep() { saveJSON(KEY.sleep, state.sleepRecords); }

  async function loadData() {
    try {
      var res = await fetch('data/caffeine_beverages_ko.json', { cache: 'no-cache' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      state.data = await res.json();
    } catch (error) {
      state.data = { items: [], sources: [], note: '음료 DB를 불러오지 못했어요.' };
    }
    indexItems();
  }

  function indexItems() {
    state.itemsById = new Map();
    (state.data.items || []).forEach(function (item) {
      state.itemsById.set(item.id, item);
    });
    state.custom.forEach(function (drink) {
      var item = C.customToItem(drink);
      if (item) state.itemsById.set(item.id, item);
    });
  }

  function allItems() {
    var list = (state.data && state.data.items ? state.data.items.slice() : []);
    state.custom.forEach(function (drink) {
      var item = C.customToItem(drink);
      if (item) list.push(item);
    });
    return list;
  }

  function matchesQuery(item, query) {
    if (!query) return true;
    var q = query.toLowerCase();
    if (String(item.name || '').toLowerCase().indexOf(q) >= 0) return true;
    if (String(item.brand || '').toLowerCase().indexOf(q) >= 0) return true;
    if (String(item.name_en || '').toLowerCase().indexOf(q) >= 0) return true;
    if (item.barcode && String(item.barcode).indexOf(q) >= 0) return true;
    return (item.tags || []).some(function (tag) {
      return String(tag).toLowerCase().indexOf(q) >= 0;
    });
  }

  function isEstimated(item) {
    return (item.variants || []).every(function (v) { return v.confidence === 'estimated'; });
  }

  function mgRange(item) {
    var values = (item.variants || []).map(function (v) { return Number(v.caffeine_mg) || 0; });
    if (!values.length) return '0mg';
    var min = Math.min.apply(null, values);
    var max = Math.max.apply(null, values);
    if (min === max) return Math.round(min) + 'mg';
    return Math.round(min) + '~' + Math.round(max) + 'mg';
  }

  function variantSummary(item) {
    var volumes = (item.variants || []).map(function (v) { return Number(v.volume_ml) || 0; });
    if (!volumes.length) return '';
    var min = Math.min.apply(null, volumes);
    var max = Math.max.apply(null, volumes);
    if (item.isCustom) return min + 'ml · ' + Math.round(C.mgPer100(item.variants[0].caffeine_mg, min)) + 'mg/100ml';
    if (min === max) return min + 'ml';
    return min + '~' + max + 'ml · ' + item.variants.length + '가지';
  }

  function currentItems() {
    var query = state.query.trim();
    var list = allItems();
    if (state.favOnly || state.filter === 'fav') {
      list = list.filter(function (item) { return state.favorites.has(item.id); });
    } else if (state.filter === 'recent') {
      var order = new Map();
      state.recent.forEach(function (id, index) { order.set(id, index); });
      list = list.filter(function (item) { return order.has(item.id); });
      list.sort(function (a, b) { return order.get(a.id) - order.get(b.id); });
    } else if (state.filter === 'custom') {
      list = list.filter(function (item) { return item.isCustom; });
    } else if (state.filter !== 'all') {
      list = list.filter(function (item) { return item.category === state.filter; });
    }
    return list.filter(function (item) { return matchesQuery(item, query); });
  }

  function categoryCount(id) {
    var list = allItems();
    if (id === 'all') return list.length;
    if (id === 'fav') return state.favorites.size;
    if (id === 'recent') return state.recent.length;
    if (id === 'custom') return state.custom.length;
    return list.filter(function (item) { return item.category === id; }).length;
  }

  /* ── 화면: 칩 ─────────────────────────────────────────────── */
  function renderChips() {
    var wrap = $('#chips');
    wrap.innerHTML = CATEGORIES.map(function (cat) {
      var count = categoryCount(cat.id);
      return '<button type="button" class="chip" role="tab" data-filter="' + cat.id + '"' +
        ' aria-selected="' + (state.filter === cat.id ? 'true' : 'false') + '">' +
        escapeHtml(cat.label) + '<span class="count">' + count + '</span></button>';
    }).join('');
  }

  /* ── 화면: 음료 목록 ──────────────────────────────────────── */
  function rowHtml(item) {
    var fav = state.favorites.has(item.id);
    var note = isEstimated(item) ? ' <span class="hint-inline">추정</span>' : '';
    return '<div class="drink-row' + (item.isCustom ? ' is-custom' : '') + '" data-item="' + escapeHtml(item.id) + '" tabindex="0" role="button" aria-label="' +
      escapeHtml(item.name) + ' ' + escapeHtml(mgRange(item)) + '">' +
      '<button type="button" class="fav" data-fav="' + escapeHtml(item.id) + '" aria-pressed="' + (fav ? 'true' : 'false') + '" aria-label="즐겨찾기">' + (fav ? '★' : '☆') + '</button>' +
      '<span class="drink-main"><span class="drink-name">' + escapeHtml(item.name) + '</span>' +
      '<span class="drink-size">' + escapeHtml(variantSummary(item)) + note + '</span></span>' +
      '<span class="drink-mg">' + escapeHtml(mgRange(item)) + '</span>' +
      '<button type="button" class="drink-add" data-quick="' + escapeHtml(item.id) + '" aria-label="' + escapeHtml(item.name) + ' 바로 기록">＋</button>' +
      '</div>';
  }

  function renderList() {
    var list = currentItems();
    $('#list-count').textContent = list.length + '개 음료';
    var hint = $('#list-hint');
    if (state.query) hint.textContent = '검색: ' + state.query;
    else if (state.favOnly || state.filter === 'fav') hint.textContent = '즐겨찾기';
    else if (state.filter === 'custom') hint.textContent = '내가 추가한 음료';
    else hint.textContent = '브랜드 순';

    var wrap = $('#beverage-list');
    var empty = $('#empty');
    if (!list.length) {
      wrap.innerHTML = '';
      empty.hidden = false;
      return;
    }
    empty.hidden = true;

    var groups = new Map();
    list.forEach(function (item) {
      var brand = item.brand || '기타';
      if (!groups.has(brand)) groups.set(brand, []);
      groups.get(brand).push(item);
    });
    var order = Array.from(groups.keys());
    order.sort(function (a, b) {
      if (a === '내 음료') return -1;
      if (b === '내 음료') return 1;
      return 0;
    });

    wrap.innerHTML = order.map(function (brand) {
      return '<div class="brand-row"><span>' + escapeHtml(brand) + '</span><span>' + groups.get(brand).length + '</span></div>' +
        groups.get(brand).map(rowHtml).join('');
    }).join('');
  }

  /* ── 화면: 타이머 · 테마 ─────────────────────────────────── */
  function currentContext() {
    var now = Date.now();
    var hl = C.effectiveHalfLifeHours(state.profile);
    var threshold = C.sleepThresholdMg(state.profile);
    var atMs = C.previewTime(now, state.previewHours);
    var total = C.totalAt(state.doses, atMs, hl);
    var ratio = C.ratioFor(total, threshold);
    var theme = C.themeForRatio(ratio);
    return {
      now: now, atMs: atMs, hl: hl, threshold: threshold,
      total: total, ratio: ratio, theme: theme,
      status: C.statusFor(total, threshold),
      untilMin: C.minutesUntilBelow(state.doses, threshold, hl, atMs),
      bedtime: C.forecastAtBedtime(state.doses, state.profile, now)
    };
  }

  function applyTheme(theme) {
    var vars = C.themeCssVars(theme);
    var root = document.documentElement;
    Object.keys(vars).forEach(function (key) {
      root.style.setProperty(key, vars[key]);
    });
    var chip = $('#theme-chip');
    var name = $('#theme-name');
    if (name) name.textContent = theme.name;
    if (chip) chip.setAttribute('aria-label', '지금 테마: ' + theme.name + ' — ' + theme.mood);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme.colors.bgTop);
  }

  function renderTimer() {
    var ctx = currentContext();
    applyTheme(ctx.theme);

    var previewing = state.previewHours > 0;
    $('#now-mg').textContent = Math.round(ctx.total);
    var badge = $('#status-badge');
    badge.setAttribute('data-status', ctx.status);
    badge.textContent = C.STATUS_LABEL[ctx.status];
    $('#theme-mood').textContent = ctx.theme.name + ' · ' + ctx.theme.mood;

    $('#threshold-label').textContent = Math.round(ctx.threshold) + 'mg';
    $('#ratio-label').textContent = ctx.ratio.toFixed(1) + '배';

    var fillPct = Math.min(100, (ctx.ratio / 3) * 100);
    $('#meter-fill').style.width = fillPct + '%';
    $('#meter-mark').style.left = (1 / 3 * 100) + '%';
    $('#ratio-meter').setAttribute('aria-label',
      '숙면 기준 ' + Math.round(ctx.threshold) + 'mg 대비 ' + ctx.ratio.toFixed(1) + '배');

    if (ctx.untilMin === 0) {
      $('#sleep-countdown').textContent = '지금은 숙면 구간';
      $('#safe-clock').textContent = '지금';
    } else if (!isFinite(ctx.untilMin)) {
      $('#sleep-countdown').textContent = '48시간 이상';
      $('#safe-clock').textContent = '—';
    } else {
      $('#sleep-countdown').textContent = C.formatDuration(ctx.untilMin) + ' 남음';
      $('#safe-clock').textContent = C.formatClock(ctx.atMs + ctx.untilMin * C.MINUTE_MS);
    }
    $('.sleep-caption') && ($('.sleep-caption').hidden = true);
    $('#bedtime-label').textContent = state.profile.bedtime;
    $('#bedtime-mg').textContent = Math.round(ctx.bedtime.mg) + 'mg';

    $('#pill-mgkg').textContent = C.mgPerKg(ctx.total, state.profile.weightKg).toFixed(2);
    $('#pill-plasma').textContent = C.plasmaMgPerL(ctx.total, state.profile.weightKg).toFixed(1);
    $('#pill-half').textContent = ctx.hl.toFixed(1);

    var offset = $('#preview-offset');
    offset.textContent = previewing ? '+' + trimHours(state.previewHours) + '시간' : '지금';
    $('#preview-clock').textContent = C.formatClock(ctx.atMs);
    $('#preview-mg').textContent = Math.round(ctx.total) + 'mg';
    $('#preview').classList.toggle('is-live', previewing);
    $('#preview-reset').hidden = !previewing;
    $('#preview-range').value = String(state.previewHours);
    $('#chart-hint').textContent = previewing
      ? '미리보기 +' + trimHours(state.previewHours) + '시간'
      : '지금 → 14시간';

    drawChart(ctx);
  }

  function trimHours(hours) {
    var value = Number(hours) || 0;
    return Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/0$/, '');
  }

  function drawChart(ctx) {
    var svg = $('#curve');
    if (!svg) return;
    var W = 640;
    var H = 190;
    var padX = 6;
    var padTop = 10;
    var padBottom = 14;
    var now = ctx.now;
    var start = now - 1 * C.HOUR_MS;
    var end = now + C.PREVIEW_MAX_HOURS * C.HOUR_MS;
    var samples = C.decayCurve(state.doses, ctx.hl, start, end, 120);
    var actualNow = C.totalAt(state.doses, now, ctx.hl);
    var maxMg = Math.max(ctx.threshold * 1.6, actualNow * 1.15, 10);
    samples.forEach(function (s) { if (s.mg > maxMg) maxMg = s.mg; });

    function xOf(t) { return padX + ((t - start) / (end - start)) * (W - padX * 2); }
    function yOf(mg) { return padTop + (H - padTop - padBottom) * (1 - mg / maxMg); }

    var line = samples.map(function (s, i) {
      return (i === 0 ? 'M' : 'L') + xOf(s.t).toFixed(1) + ' ' + yOf(s.mg).toFixed(1);
    }).join(' ');
    var area = line + ' L' + xOf(end).toFixed(1) + ' ' + (H - padBottom) + ' L' + xOf(start).toFixed(1) + ' ' + (H - padBottom) + ' Z';

    var bedX = xOf(ctx.bedtime.atMs);
    var showBed = ctx.bedtime.atMs >= start && ctx.bedtime.atMs <= end;
    var previewX = xOf(ctx.atMs);
    var showPreview = state.previewHours > 0;

    svg.innerHTML =
      '<defs><linearGradient id="curveFill" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0" stop-color="' + ctx.theme.colors.accent + '" stop-opacity="0.34"/>' +
      '<stop offset="1" stop-color="' + ctx.theme.colors.accent + '" stop-opacity="0"/>' +
      '</linearGradient></defs>' +
      '<line x1="0" y1="' + yOf(ctx.threshold).toFixed(1) + '" x2="' + W + '" y2="' + yOf(ctx.threshold).toFixed(1) +
      '" stroke="#ff7a7a" stroke-opacity="0.55" stroke-width="1.4" stroke-dasharray="5 6"/>' +
      (showBed ? '<line x1="' + bedX.toFixed(1) + '" y1="' + padTop + '" x2="' + bedX.toFixed(1) + '" y2="' + (H - padBottom) +
        '" stroke="#ffffff" stroke-opacity="0.28" stroke-width="1.2" stroke-dasharray="3 5"/>' : '') +
      '<path d="' + area + '" fill="url(#curveFill)"/>' +
      '<path d="' + line + '" fill="none" stroke="' + ctx.theme.colors.accent + '" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round"/>' +
      '<circle cx="' + xOf(now).toFixed(1) + '" cy="' + yOf(actualNow).toFixed(1) + '" r="4.5" fill="' + ctx.theme.colors.accent + '"/>' +
      (showPreview ? '<line x1="' + previewX.toFixed(1) + '" y1="' + padTop + '" x2="' + previewX.toFixed(1) + '" y2="' + (H - padBottom) +
        '" stroke="#ffffff" stroke-opacity="0.55" stroke-width="1.2" stroke-dasharray="2 4"/>' : '');
  }

  /* ── 화면: 오늘 기록 ─────────────────────────────────────── */
  function todayDoses() {
    var start = C.startOfToday(Date.now());
    return state.doses.filter(function (d) { return d.atMs >= start; });
  }

  function renderLog() {
    var today = todayDoses();
    var total = today.reduce(function (sum, d) { return sum + d.mg; }, 0);
    $('#log-total').textContent = Math.round(total) + 'mg · ' + today.length + '잔';
    $('#log-empty').hidden = today.length > 0;
    $('#btn-clear-day').hidden = today.length === 0;
    var list = $('#log-list');
    list.innerHTML = today.slice().sort(function (a, b) { return b.atMs - a.atMs; }).map(function (d) {
      return '<li class="log-item">' +
        '<span class="log-time">' + C.formatClock(d.atMs) + '</span>' +
        '<span class="log-name">' + escapeHtml(d.name) + (d.label ? ' <span class="hint-inline">' + escapeHtml(d.label) + '</span>' : '') + '</span>' +
        '<span class="log-mg">' + Math.round(d.mg) + 'mg</span>' +
        '<button type="button" class="log-del" data-del="' + escapeHtml(d.id) + '" aria-label="기록 삭제">×</button>' +
        '</li>';
    }).join('');
  }

  /* ── 화면: 수면 패널 ────────────────────────────────────── */
  function estimateNow() {
    return C.estimateHalfLife(state.sleepRecords, {
      currentHalfLifeHours: state.profile.baseHalfLifeHours,
      thresholdMg: C.sleepThresholdMg(state.profile)
    });
  }

  function renderSleepPanel() {
    var est = estimateNow();
    var base = state.profile.baseHalfLifeHours;
    var hl = C.effectiveHalfLifeHours(state.profile);
    $('#hl-value').textContent = hl.toFixed(1) + '시간';
    var note = $('#hl-note');
    if (Math.abs(base - C.DEFAULT_PROFILE.baseHalfLifeHours) < 0.001) {
      note.textContent = '기본값';
    } else {
      note.textContent = '보정됨 · 기본 5.0시간';
    }
    $('#sleep-records').textContent = '기록 ' + state.sleepRecords.length + '개';
    var advice = $('#sleep-advice');
    if (state.sleepRecords.length < 2) {
      advice.textContent = '기록 2개부터 보정을 제안해요';
    } else if (est.applied) {
      advice.textContent = '지금 기록으로 ' + est.halfLife.toFixed(1) + '시간까지 맞출 수 있어요';
    } else {
      advice.textContent = '카페인을 마신 날 기록해 주세요';
    }
  }

  /* ── 렌더 묶음 ───────────────────────────────────────────── */
  function renderAll() {
    renderChips();
    renderList();
    renderLog();
    renderSleepPanel();
    renderTimer();
  }

  /* ── 모달 ────────────────────────────────────────────────── */
  function openModal(html, options) {
    var opts = options || {};
    var modal = $('#modal');
    var backdrop = $('#backdrop');
    $('#modal-body').innerHTML = html;
    modal.hidden = false;
    backdrop.hidden = false;
    state.modalOpen = true;
    document.body.style.overflow = 'hidden';
    requestAnimationFrame(function () {
      modal.classList.add('is-open');
      backdrop.classList.add('is-open');
    });
    var target = opts.focus ? modal.querySelector(opts.focus) : modal.querySelector('button, input, select');
    if (target) target.focus({ preventScroll: true });
  }

  function closeModal() {
    var modal = $('#modal');
    var backdrop = $('#backdrop');
    modal.classList.remove('is-open');
    backdrop.classList.remove('is-open');
    state.modalOpen = false;
    if (Scan && Scan.isRunning()) Scan.stop();
    document.body.style.overflow = '';
    window.setTimeout(function () {
      if (!modal.classList.contains('is-open')) {
        modal.hidden = true;
        backdrop.hidden = true;
        $('#modal-body').innerHTML = '';
      }
    }, 200);
  }

  function showToast(message, withUndo) {
    var toast = $('#toast');
    $('#toast-text').textContent = message;
    $('#toast-undo').hidden = !withUndo;
    toast.hidden = false;
    requestAnimationFrame(function () { toast.classList.add('is-open'); });
    window.clearTimeout(state.toastTimer);
    state.toastTimer = window.setTimeout(hideToast, withUndo ? 5200 : 2600);
  }

  function hideToast() {
    var toast = $('#toast');
    toast.classList.remove('is-open');
    window.setTimeout(function () { toast.hidden = true; }, 200);
  }

  /* ── 기록 추가 ───────────────────────────────────────────── */
  function logDrink(item, variant, options) {
    var opts = options || {};
    if (!opts.skipGuard) {
      var guard = evaluateGuard(item, variant);
      if (guard) {
        showGuardModal(item, variant, guard);
        return;
      }
    }
    var now = Date.now();
    var dose = {
      id: 'd' + now.toString(36) + Math.random().toString(36).slice(2, 6),
      itemId: item.id,
      brand: item.brand,
      name: item.name,
      label: variant.label,
      volumeMl: variant.volume_ml,
      mg: Number(variant.caffeine_mg) || 0,
      atMs: now,
      isCustom: !!item.isCustom
    };
    state.doses.push(dose);

    if (item.id !== 'rest') {
      state.lastVariant[item.id] = variant.label;
      saveJSON(KEY.lastVariant, state.lastVariant);
      state.recent = [item.id].concat(state.recent.filter(function (id) { return id !== item.id; })).slice(0, 12);
      saveJSON(KEY.recent, state.recent);
    }

    state.previewHours = 0;
    saveDoses();
    closeModal();
    renderAll();
    showToast(dose.mg > 0
      ? item.name + ' ' + variant.label + ' · ' + Math.round(dose.mg) + 'mg 기록'
      : item.name + ' · 카페인 0mg으로 기록했어요');
  }

  function logRest(name) {
    var item = { id: 'rest', brand: '휴식', name: name, category: 'etc', variants: [] };
    logDrink(item, { label: '카페인 0mg', volume_ml: 0, caffeine_mg: 0 }, { skipGuard: true });
    closeModal();
  }

  function deleteDose(id) {
    var index = -1;
    for (var i = 0; i < state.doses.length; i++) {
      if (state.doses[i].id === id) { index = i; break; }
    }
    if (index < 0) return;
    state.lastRemoved = state.doses.splice(index, 1)[0];
    saveDoses();
    renderAll();
    showToast('기록을 지웠어요', true);
  }

  function undoDelete() {
    if (!state.lastRemoved) return;
    state.doses.push(state.lastRemoved);
    state.lastRemoved = null;
    saveDoses();
    renderAll();
    hideToast();
  }

  /* ── 섭취 가드 ──────────────────────────────────────────── */
  function evaluateGuard(item, variant) {
    var mg = Number(variant.caffeine_mg) || 0;
    if (mg <= 0) return null;
    var p = state.profile;
    var now = Date.now();
    var hl = C.effectiveHalfLifeHours(p);
    var threshold = C.sleepThresholdMg(p);
    var limit = C.dailyLimitMg(p);
    var dayTotal = C.totalIntakeSince(state.doses, C.startOfToday(now)) + mg;
    var projected = state.doses.concat([{ mg: mg, atMs: now }]);
    var bed = C.forecastAtBedtime(projected, p, now);
    var reasons = [];

    if (dayTotal > limit) {
      reasons.push({
        title: '오늘 권장량을 넘어요',
        desc: '지금까지 ' + Math.round(dayTotal - mg) + 'mg + 이 음료 ' + Math.round(mg) +
          'mg = ' + Math.round(dayTotal) + 'mg. 1일 권고 ' + limit + 'mg를 ' +
          Math.round(dayTotal - limit) + 'mg 초과합니다.'
      });
    }
    if (bed.mg > threshold) {
      reasons.push({
        title: '취침 때까지 카페인이 남아요',
        desc: '취침 ' + p.bedtime + ' 예상 잔류 ' + Math.round(bed.mg) + 'mg — 숙면 기준 ' +
          Math.round(threshold) + 'mg보다 ' + Math.round(bed.mg - threshold) + 'mg 높아요.'
      });
    }
    if (!reasons.length) return null;
    return { mg: mg, dayTotal: dayTotal, limit: limit, bed: bed, threshold: threshold, reasons: reasons };
  }

  function partnerSlotHtml() {
    var slot = PARTNER_RECOMMENDATION_SLOT;
    if (slot.enabled && typeof slot.render === 'function') {
      try {
        var custom = slot.render();
        if (custom) return String(custom);
      } catch (error) { /* 기본 자리 표시 */ }
    }
    return '<div class="partner-slot" data-partner-slot="' + escapeHtml(slot.id) + '">' +
      '<span class="ps-tag">제휴 · 광고 자리</span>' +
      '<p class="ps-title">' + escapeHtml(slot.title) + '</p>' +
      '<p class="ps-sub">' + escapeHtml(slot.subtitle) + '</p>' +
      '</div>';
  }

  function showGuardModal(item, variant, guard) {
    state.pendingLog = { item: item, variant: variant };
    var reasons = guard.reasons.map(function (reason) {
      return '<li><span class="ico" aria-hidden="true">!</span><span class="txt"><b>' +
        escapeHtml(reason.title) + '</b><span class="desc">' + escapeHtml(reason.desc) + '</span></span></li>';
    }).join('');
    var alternatives = [
      { name: '루이보스 티', icon: '🍵' },
      { name: '캐모마일 허브티', icon: '🌼' },
      { name: '디카페인 아메리카노', icon: '☕' },
      { name: '탄산수', icon: '💧' },
      { name: '보리차', icon: '🫖' }
    ];
    openModal('<div class="modal-card">' +
      '<div class="modal-icon" data-tone="danger" aria-hidden="true">⚠️</div>' +
      '<p class="modal-kicker">한 번만 확인할게요</p>' +
      '<h2 id="modal-title">' + escapeHtml(item.name) + ' ' + escapeHtml(variant.label) + ' — 지금은 조금 무거워요</h2>' +
      '<p class="modal-sub">' + escapeHtml(item.brand) + ' · ' + Math.round(guard.mg) + 'mg</p>' +
      '<ul class="effect-list guard-reasons">' + reasons + '</ul>' +
      '<p class="modal-kicker" style="margin-top:14px;">대신 이건 어때요</p>' +
      '<div class="alt-grid">' + alternatives.map(function (alt) {
        return '<button type="button" class="alt-btn" data-alt="' + escapeHtml(alt.name) + '">' +
          '<span aria-hidden="true">' + alt.icon + '</span>' + escapeHtml(alt.name) +
          '<small>0mg</small></button>';
      }).join('') + '</div>' +
      partnerSlotHtml() +
      '<p class="modal-kicker" style="margin-top:14px;">쉬어가는 팁</p>' +
      '<ul class="tip-list">' +
        '<li>15~20분 파워납 — 짧게 자면 각성과 피로가 함께 풀려요.</li>' +
        '<li>물 한 컵 — 갈증과 두통을 줄이고 이뇨로 빠진 수분을 채워요.</li>' +
        '<li>가벼운 스트레칭 — 어깨·목을 3분만 풀어도 졸음이 가셔요.</li>' +
      '</ul>' +
      '<div class="modal-actions">' +
        '<button type="button" class="primary-btn" data-guard="rest">대신 휴식/대체음료 기록</button>' +
        '<button type="button" class="ghost-btn" data-guard="force">그래도 마시고 타이머 시작</button>' +
      '</div></div>', { focus: '[data-guard="rest"]' });
  }

  /* ── 사이즈 선택 ────────────────────────────────────────── */
  function openSizeModal(itemId) {
    var item = state.itemsById.get(itemId);
    if (!item) return;
    state.ui.sizeItemId = item.id;
    var body = '<div class="modal-card">' +
      '<p class="modal-kicker">' + escapeHtml(item.brand) + '</p>' +
      '<h2 id="modal-title">' + escapeHtml(item.name) + '</h2>' +
      '<p class="modal-sub">' + escapeHtml(variantSummary(item)) + (isEstimated(item) ? ' · 추정값' : '') + '</p>' +
      '<div class="size-list">' + (item.variants || []).map(function (variant, index) {
        var per100 = C.mgPer100(variant.caffeine_mg, variant.volume_ml);
        return '<button type="button" class="size-btn" data-size="' + index + '">' +
          '<span class="sz-label">' + escapeHtml(variant.label) + '</span>' +
          '<span class="sz-meta">' + Math.round(variant.volume_ml) + 'ml · ' + Math.round(per100) + 'mg/100ml</span>' +
          '<span class="sz-mg">' + Math.round(variant.caffeine_mg) + 'mg</span>' +
          '</button>';
      }).join('') + '</div>' +
      (item.isCustom
        ? '<div class="modal-actions"><button type="button" class="ghost-btn" data-act="custom-edit">내 음료 수정</button>' +
          '<button type="button" class="ghost-btn" data-act="custom-delete">내 음료에서 삭제</button></div>'
        : '') +
      '</div>';
    openModal(body, { focus: '.size-btn' });
  }

  /* ── 내 음료 폼 ─────────────────────────────────────────── */
  function customFormHtml(drink, errorMap) {
    var d = drink || { name: '', category: 'coffee', volumeMl: '', caffeineMg: '', barcode: '' };
    var errors = errorMap || {};
    function err(field) {
      return errors[field] ? '<span class="error">' + escapeHtml(errors[field]) + '</span>' : '<span class="error"></span>';
    }
    return '<form id="custom-form" novalidate>' +
      '<div class="modal-card">' +
      '<div class="modal-icon" aria-hidden="true">＋</div>' +
      '<p class="modal-kicker">' + (drink && drink.id ? '내 음료 수정' : '내 음료 추가') + '</p>' +
      '<h2 id="modal-title">' + (drink && drink.id ? '내 음료를 고쳐요' : '마시는 것을 그대로 적어 주세요') + '</h2>' +
      '<p class="modal-sub">이름·용량·카페인만 있으면 기본 DB와 똑같이 검색하고 즐겨찾기하고 원클릭으로 타이머를 시작할 수 있어요.</p>' +
      '<div class="form-grid">' +
        '<label class="field full' + (errors.name ? ' has-error' : '') + '"><span>이름</span>' +
          '<input id="cf-name" name="name" maxlength="40" autocomplete="off" placeholder="예: 집에서 내린 콜드브루" value="' + escapeHtml(d.name) + '" />' + err('name') + '</label>' +
        '<label class="field full' + (errors.category ? ' has-error' : '') + '"><span>분류</span>' +
          '<div class="seg" id="cf-category">' + C.CUSTOM_CATEGORIES.map(function (cat) {
            return '<button type="button" data-cat="' + cat.id + '" aria-pressed="' + ((d.category || 'coffee') === cat.id ? 'true' : 'false') + '">' + cat.label + '</button>';
          }).join('') + '</div>' + err('category') + '</label>' +
        '<label class="field' + (errors.volumeMl ? ' has-error' : '') + '"><span>용량 (mL)</span>' +
          '<input id="cf-volume" name="volume" inputmode="decimal" autocomplete="off" placeholder="355" value="' + escapeHtml(d.volumeMl) + '" />' + err('volumeMl') + '</label>' +
        '<label class="field' + (errors.caffeineMg ? ' has-error' : '') + '"><span>카페인 (mg)</span>' +
          '<input id="cf-caffeine" name="caffeine" inputmode="decimal" autocomplete="off" placeholder="150" value="' + escapeHtml(d.caffeineMg) + '" />' + err('caffeineMg') + '</label>' +
        '<p class="form-note full" id="cf-per100">100mL당 카페인 — 용량과 카페인을 넣으면 계산해 드려요.</p>' +
      '</div>' +
      (d.barcode ? '<p class="form-note">바코드 ' + escapeHtml(d.barcode) + ' 로 저장합니다.</p>' : '') +
      '<div class="modal-actions">' +
        '<button type="submit" class="primary-btn" id="cf-save">' + (drink && drink.id ? '수정 저장' : '내 음료에 저장') + '</button>' +
        (drink && drink.id ? '<button type="button" class="ghost-btn" data-act="custom-delete">삭제</button>' : '') +
        '<button type="button" class="ghost-btn" data-act="close">닫기</button>' +
      '</div>' +
      '</div></form>';
  }

  function openCustomModal(drink) {
    state.scanDraft = null;
    state.ui.editingId = drink && drink.id ? drink.id : null;
    state.ui.category = (drink && drink.category) || 'coffee';
    openModal(customFormHtml(drink), { focus: '#cf-name' });
    updatePer100();
  }

  function updatePer100() {
    var out = $('#cf-per100');
    if (!out) return;
    var volume = C.parseVolumeText($('#cf-volume') ? $('#cf-volume').value : '');
    var caffeine = C.parseCaffeineText($('#cf-caffeine') ? $('#cf-caffeine').value : '');
    if (isFinite(volume) && volume > 0 && isFinite(caffeine)) {
      out.textContent = '100mL당 카페인 ' + C.mgPer100(caffeine, volume).toFixed(1) + 'mg · 한 잔 ' + Math.round(caffeine) + 'mg';
    } else {
      out.textContent = '100mL당 카페인 — 용량과 카페인을 넣으면 계산해 드려요.';
    }
  }

  function saveCustomForm() {
    var form = $('#custom-form');
    if (!form) return;
    var input = {
      name: $('#cf-name').value,
      category: state.ui.category || 'coffee',
      volumeMl: $('#cf-volume').value,
      caffeineMg: $('#cf-caffeine').value,
      barcode: state.scanDraft ? state.scanDraft.barcode : ''
    };
    var check = C.validateCustomDrink(input);
    if (!check.ok) {
      var existing = state.ui.editingId
        ? state.custom.filter(function (d) { return d.id === state.ui.editingId; })[0]
        : input;
      openModal(customFormHtml(Object.assign({}, existing, input), check.errors), { focus: '#cf-name' });
      updatePer100();
      return;
    }
    var now = Date.now();
    var editingId = state.ui.editingId;
    var drink;
    if (editingId) {
      drink = state.custom.filter(function (d) { return d.id === editingId; })[0];
      if (drink) {
        drink.name = check.value.name;
        drink.category = check.value.category;
        drink.volumeMl = check.value.volumeMl;
        drink.caffeineMg = check.value.caffeineMg;
        drink.barcode = check.value.barcode || drink.barcode;
        drink.updatedAt = now;
      }
    } else {
      drink = {
        id: C.newCustomId(now),
        name: check.value.name,
        category: check.value.category,
        volumeMl: check.value.volumeMl,
        caffeineMg: check.value.caffeineMg,
        brand: '내 음료',
        barcode: check.value.barcode,
        createdAt: now,
        updatedAt: now
      };
      state.custom.unshift(drink);
    }
    saveCustom();
    indexItems();
    closeModal();
    renderAll();
    showToast('내 음료에 저장했어요 · ' + check.value.name);
  }

  function deleteCustomDrink(id) {
    var target = state.custom.filter(function (d) { return d.id === id; })[0];
    if (!target) return;
    state.custom = state.custom.filter(function (d) { return d.id !== id; });
    state.favorites.delete(id);
    saveJSON(KEY.favorites, Array.from(state.favorites));
    saveCustom();
    indexItems();
    closeModal();
    renderAll();
    showToast('내 음료에서 지웠어요 · ' + target.name);
  }

  /* ── 바코드 ─────────────────────────────────────────────── */
  function barcodeModalHtml() {
    return '<div class="modal-card">' +
      '<button type="button" class="modal-close" data-act="close" aria-label="닫기">×</button>' +
      '<p class="modal-kicker">바코드 스캔</p>' +
      '<h2 id="modal-title">바코드로 음료를 찾아요</h2>' +
      '<p class="modal-sub">카메라나 사진으로 바코드를 읽고, 무료 오픈 DB(Open Food Facts)에서 제품명·용량을 가져옵니다. 카페인 양은 비어 있으면 직접 채워 주세요. 사진과 영상은 브라우저 밖으로 나가지 않고, 읽은 숫자만 조회에 쓰입니다.</p>' +
      '<div class="scan-stage" id="scan-stage" hidden><video id="scan-video" muted playsinline></video><span class="scan-frame" aria-hidden="true"></span><span class="scan-hint">바코드를 사각형 안에 맞춰 주세요</span></div>' +
      '<div class="scan-actions">' +
        '<button type="button" class="primary-btn" id="scan-start">카메라 스캔 시작</button>' +
        '<button type="button" class="ghost-btn" id="scan-photo-btn">사진으로 스캔</button>' +
        '<input type="file" id="scan-photo" accept="image/*" capture="environment" hidden />' +
      '</div>' +
      '<p class="scan-status" id="scan-status" aria-live="polite">카메라가 없어도 번호를 직접 입력할 수 있어요.</p>' +
      '<form id="barcode-form" class="form-grid">' +
        '<label class="field full"><span>바코드 번호 (8~14자리)</span>' +
          '<input id="bc-number" inputmode="numeric" autocomplete="off" placeholder="예: 8801056012033" />' +
          '<span class="error" id="bc-error"></span></label>' +
        '<button type="submit" class="primary-btn full" id="bc-lookup">번호로 조회</button>' +
      '</form>' +
      '<div id="scan-result" hidden></div>' +
      '</div>';
  }

  function openBarcodeModal() {
    state.scanDraft = null;
    state.scanBusy = false;
    openModal(barcodeModalHtml(), { focus: '#bc-number' });
  }

  function scanStatus(message) {
    var el = $('#scan-status');
    if (el) el.textContent = message;
  }

  function stopCameraUi() {
    if (Scan) Scan.stop();
    var stage = $('#scan-stage');
    if (stage) stage.hidden = true;
    var start = $('#scan-start');
    if (start) start.textContent = '카메라 스캔 시작';
  }

  async function startCameraScan() {
    if (state.scanBusy) return;
    state.scanBusy = true;
    var startBtn = $('#scan-start');
    if (startBtn) startBtn.disabled = true;
    try {
      await loadScannerThenStart();
    } finally {
      state.scanBusy = false;
      if (startBtn) startBtn.disabled = false;
    }
  }

  async function loadScannerThenStart() {
    var stage = $('#scan-stage');
    if (!stage) return;
    stage.hidden = false;
    var video = $('#scan-video');
    var ok = await Scan.start(video, {
      onCode: function (barcode) {
        stopCameraUi();
        scanStatus('바코드 ' + barcode + ' 를 읽었어요. 제품을 조회하는 중…');
        lookupAndPrefill(barcode);
      },
      onStatus: scanStatus
    });
    if (ok) {
      var btn = $('#scan-start');
      if (btn) btn.textContent = '스캔 중지';
    } else {
      stage.hidden = true;
    }
  }

  function renderScanResult(product, barcode) {
    var draft = C.barcodeDraft(product);
    state.scanDraft = draft;
    var wrap = $('#scan-result');
    if (!wrap) return;
    var found = product && product.ok;
    var title = found ? product.name : '제품을 찾지 못했어요';
    var meta = found
      ? (product.brand || '') + (product.volumeMl ? ' · ' + product.volumeMl + 'ml' : '') +
        (product.caffeineMg != null ? ' · 카페인 ' + Math.round(product.caffeineMg) + 'mg' : ' · 카페인 정보 없음')
      : '이름과 용량을 직접 입력해 내 음료로 저장할 수 있어요.';
    wrap.hidden = false;
    wrap.innerHTML =
      '<div class="prod-card"><p class="prod-name">' + escapeHtml(title) + '</p>' +
      '<p class="prod-meta">' + escapeHtml(meta) + (barcode ? ' · 바코드 ' + escapeHtml(barcode) : '') + '</p></div>' +
      '<div class="form-grid">' +
        '<label class="field full"><span>이름</span><input id="sr-name" maxlength="40" value="' + escapeHtml(draft.name) + '" /></label>' +
        '<label class="field"><span>분류</span><select id="sr-category">' + C.CUSTOM_CATEGORIES.map(function (cat) {
          return '<option value="' + cat.id + '"' + (draft.category === cat.id ? ' selected' : '') + '>' + cat.label + '</option>';
        }).join('') + '</select></label>' +
        '<label class="field"><span>용량 (mL)</span><input id="sr-volume" inputmode="decimal" value="' + escapeHtml(draft.volumeMl) + '" /></label>' +
        '<label class="field full"><span>카페인 (mg) <span class="hint-inline">비어 있으면 직접 입력</span></span>' +
          '<input id="sr-caffeine" inputmode="decimal" value="' + escapeHtml(draft.caffeineMg) + '" /></label>' +
        '<p class="form-note full" id="sr-error"></p>' +
      '</div>' +
      '<div class="modal-actions">' +
        '<button type="button" class="primary-btn" id="sr-save">내 음료로 저장</button>' +
        '<button type="button" class="ghost-btn" id="sr-save-start">저장하고 타이머 시작</button>' +
      '</div>';
    var nameInput = $('#sr-name');
    if (nameInput) nameInput.focus({ preventScroll: true });
  }

  async function lookupAndPrefill(barcode) {
    var code = C.normalizeBarcode(barcode);
    if (!code) {
      scanStatus('바코드 번호가 올바르지 않아요. 8~14자리 숫자를 입력해 주세요.');
      return;
    }
    scanStatus('Open Food Facts에서 ' + code + ' 를 찾는 중…');
    var product = await Scan.lookup(code);
    if (product.ok) {
      scanStatus('제품을 찾았어요. 카페인 양을 확인해 주세요.');
    } else if (product.reason === 'not_found') {
      scanStatus('이 바코드는 Open Food Facts에 없어요. 이름·용량을 직접 채워 저장할 수 있어요.');
    } else if (product.reason === 'network') {
      scanStatus('네트워크가 막혀 조회하지 못했어요. 이름·용량을 직접 채워 저장할 수 있어요.');
    } else {
      scanStatus('조회에 실패했어요. 직접 입력해 저장할 수 있어요.');
    }
    renderScanResult(product, code);
  }

  function saveScannedDrink(andStart) {
    if (!state.scanDraft) return;
    var input = {
      name: $('#sr-name') ? $('#sr-name').value : state.scanDraft.name,
      category: $('#sr-category') ? $('#sr-category').value : state.scanDraft.category,
      volumeMl: $('#sr-volume') ? $('#sr-volume').value : state.scanDraft.volumeMl,
      caffeineMg: $('#sr-caffeine') ? $('#sr-caffeine').value : state.scanDraft.caffeineMg,
      barcode: state.scanDraft.barcode
    };
    var check = C.validateCustomDrink(input);
    if (!check.ok) {
      var err = $('#sr-error');
      if (err) err.textContent = Object.keys(check.errors).map(function (k) { return check.errors[k]; }).join(' ');
      return;
    }
    var now = Date.now();
    var existing = state.custom.filter(function (d) { return d.barcode && d.barcode === check.value.barcode; })[0];
    var drink = existing;
    if (existing) {
      existing.name = check.value.name;
      existing.category = check.value.category;
      existing.volumeMl = check.value.volumeMl;
      existing.caffeineMg = check.value.caffeineMg;
      existing.updatedAt = now;
    } else {
      drink = {
        id: C.newCustomId(now),
        name: check.value.name,
        category: check.value.category,
        volumeMl: check.value.volumeMl,
        caffeineMg: check.value.caffeineMg,
        brand: '내 음료',
        barcode: check.value.barcode,
        createdAt: now,
        updatedAt: now
      };
      state.custom.unshift(drink);
    }
    saveCustom();
    indexItems();
    closeModal();
    var item = C.customToItem(drink);
    if (andStart) {
      logDrink(item, item.variants[0]);
    } else {
      renderAll();
      showToast('내 음료에 저장했어요 · ' + drink.name);
    }
  }

  /* ── 수면 피드백 ────────────────────────────────────────── */
  function sleepModalHtml() {
    var lastBed = state.sleepRecords.slice().sort(function (a, b) { return b.bedAtMs - a.bedAtMs; })[0];
    var defaultBed = lastBed ? C.formatClock(lastBed.bedAtMs) : '23:30';
    var est = estimateNow();
    var recordsHtml = state.sleepRecords.length
      ? '<ul class="record-list">' + state.sleepRecords.slice().sort(function (a, b) { return b.bedAtMs - a.bedAtMs; }).slice(0, 6).map(function (r) {
        var quality = C.SLEEP_QUALITY.filter(function (q) { return q.value === r.quality; })[0];
        return '<li class="record-item"><span><b>' + escapeHtml(C.formatClock(r.bedAtMs)) + ' 누움 · ' + r.latencyMin + '분 만에 잠</b>' +
          '<span class="rec-sub">' + (quality ? quality.label : '체감') + ' · 그날 기록 ' + r.doses.length + '잔</span></span>' +
          '<button type="button" class="log-del" data-sleep-del="' + escapeHtml(r.id) + '" aria-label="기록 삭제">×</button></li>';
      }).join('') + '</ul>'
      : '<p class="form-note">아직 기록이 없어요. 어젯밤 기록부터 남겨 주세요.</p>';

    var estimateHtml = '<div class="estimate-box">' +
      (est.applied
        ? '기록 <b>' + est.samples + '개</b>로 보면 지금 반감기 <b>' + state.profile.baseHalfLifeHours.toFixed(1) + '시간</b>을 <b>' + est.halfLife.toFixed(1) + '시간</b>으로 맞출 수 있어요.' +
          '<br /><span class="hint-inline">한 번에 1.5시간까지만 움직입니다. 기록이 쌓일수록 정확해져요.</span>'
        : '보정하려면 카페인을 마신 날의 기록이 2개 이상 필요해요.') +
      '</div>';

    return '<div class="modal-card">' +
      '<button type="button" class="modal-close" data-act="close" aria-label="닫기">×</button>' +
      '<p class="modal-kicker">수면 피드백</p>' +
      '<h2 id="modal-title">잠든 기록으로 내 반감기를 맞춰요</h2>' +
      '<p class="modal-sub">누운 시각과 잠들기까지 걸린 시간을 적어 주세요. 그날의 카페인 기록으로 계산한 잔량이 잠들기까지의 시간과 얼마나 맞는지 비교해, 개인 반감기를 3.0~9.0시간 안에서 보정합니다. 모든 계산과 기록은 이 브라우저에만 남습니다.</p>' +
      '<form id="sleep-form" novalidate>' +
        '<div class="form-grid">' +
          '<label class="field"><span>잠자리에 누운 시각</span><input type="time" id="sl-bed" value="' + escapeHtml(defaultBed) + '" required /></label>' +
          '<label class="field"><span>잠들기까지 (분)</span><input id="sl-latency" inputmode="numeric" value="20" /></label>' +
          '<label class="field"><span>수면 체감</span><select id="sl-quality">' + C.SLEEP_QUALITY.map(function (q) {
            return '<option value="' + q.value + '"' + (q.value === 3 ? ' selected' : '') + '>' + q.label + '</option>';
          }).join('') + '</select></label>' +
          '<label class="field"><span>메모 <span class="hint-inline">선택</span></span><input id="sl-note" maxlength="40" placeholder="예: 늦게 마신 커피" /></label>' +
          '<p class="form-note full" id="sl-error"></p>' +
        '</div>' +
        '<div class="modal-actions"><button type="submit" class="primary-btn" id="sl-save">기록 저장</button></div>' +
      '</form>' +
      recordsHtml +
      estimateHtml +
      '<div class="modal-actions">' +
        '<button type="button" class="primary-btn" id="sl-apply"' + (est.applied ? '' : ' disabled') + '>보정 적용' +
          (est.applied ? ' (' + est.halfLife.toFixed(1) + '시간)' : '') + '</button>' +
        '<button type="button" class="ghost-btn" data-act="close">닫기</button>' +
      '</div>' +
      '</div>';
  }

  function openSleepModal() {
    openModal(sleepModalHtml(), { focus: '#sl-latency' });
  }

  function saveSleepRecord() {
    var bed = $('#sl-bed') ? $('#sl-bed').value : '';
    var latency = Number($('#sl-latency') ? $('#sl-latency').value : NaN);
    var quality = Number($('#sl-quality') ? $('#sl-quality').value : 3);
    var note = $('#sl-note') ? $('#sl-note').value.trim().slice(0, 40) : '';
    var error = $('#sl-error');
    if (!/^\d{1,2}:\d{2}$/.test(bed)) {
      if (error) error.textContent = '누운 시각을 입력해 주세요.';
      return;
    }
    if (!isFinite(latency) || latency < 0 || latency > 240) {
      if (error) error.textContent = '잠들기까지 걸린 시간은 0~240분 사이로 입력해 주세요.';
      return;
    }
    var now = Date.now();
    var bedAtMs = C.pastTimeToday(bed, now);
    var record = {
      id: 's' + now.toString(36) + Math.random().toString(36).slice(2, 5),
      bedAtMs: bedAtMs,
      latencyMin: Math.round(latency),
      quality: quality,
      note: note,
      doses: state.doses.map(function (d) { return { mg: d.mg, atMs: d.atMs }; }),
      savedAt: now
    };
    state.sleepRecords.push(record);
    saveSleep();
    renderSleepPanel();
    openModal(sleepModalHtml(), { focus: '#sl-latency' });
    showToast('수면 기록을 저장했어요');
  }

  function applyHalfLife() {
    var est = estimateNow();
    if (!est.applied) return;
    state.profile.baseHalfLifeHours = est.halfLife;
    saveProfile();
    renderAll();
    closeModal();
    showToast('반감기를 ' + est.halfLife.toFixed(1) + '시간으로 보정했어요');
  }

  function deleteSleepRecord(id) {
    state.sleepRecords = state.sleepRecords.filter(function (r) { return r.id !== id; });
    saveSleep();
    renderSleepPanel();
    openModal(sleepModalHtml(), { focus: '#sl-latency' });
  }

  /* ── 설정 ───────────────────────────────────────────────── */
  function openSettingsModal() {
    var p = state.profile;
    var body = '<div class="modal-card">' +
      '<button type="button" class="modal-close" data-act="close" aria-label="닫기">×</button>' +
      '<p class="modal-kicker">설정</p>' +
      '<h2 id="modal-title">내 몸 기준으로 계산해요</h2>' +
      '<p class="modal-sub">나이·체중·민감도로 숙면 임계값과 1일 권고량을 정합니다. 값은 기기에만 저장됩니다.</p>' +
      '<form id="settings-form">' +
        '<div class="form-grid">' +
          '<label class="field"><span>나이</span><input id="st-age" inputmode="numeric" value="' + p.age + '" /></label>' +
          '<label class="field"><span>체중 (kg)</span><input id="st-weight" inputmode="decimal" value="' + p.weightKg + '" /></label>' +
          '<div class="field full"><span>카페인 민감도</span><div class="seg" id="st-sensitivity">' +
            ['sensitive', 'normal', 'tolerant'].map(function (key) {
              return '<button type="button" data-sens="' + key + '" aria-pressed="' + (p.sensitivity === key ? 'true' : 'false') + '">' +
                C.SENSITIVITY[key].label + '</button>';
            }).join('') + '</div></div>' +
          '<label class="field"><span>취침 예정</span><input type="time" id="st-bedtime" value="' + escapeHtml(p.bedtime) + '" /></label>' +
          '<label class="field"><span>숙면 임계값</span><input id="st-threshold" inputmode="numeric" value="' + Math.round(C.sleepThresholdMg(p)) + '" /></label>' +
          '<div class="field full"><span>임계값 방식</span><div class="seg" id="st-threshold-mode">' +
            '<button type="button" data-thmode="auto" aria-pressed="' + (p.thresholdMode === 'auto' ? 'true' : 'false') + '">자동 (체중 × 민감도)</button>' +
            '<button type="button" data-thmode="manual" aria-pressed="' + (p.thresholdMode === 'manual' ? 'true' : 'false') + '">직접 지정</button>' +
          '</div></div>' +
          '<p class="form-note full">오늘 권고량 ' + C.dailyLimitMg(p) + 'mg · 유효 반감기 ' + C.effectiveHalfLifeHours(p).toFixed(1) + '시간 (수면 피드백으로 보정)</p>' +
        '</div>' +
        '<div class="modal-actions">' +
          '<button type="submit" class="primary-btn">저장</button>' +
          '<button type="button" class="ghost-btn" data-act="reset-profile">기본값으로 되돌리기</button>' +
        '</div>' +
      '</form>' +
      '</div>';
    state.ui.sensitivity = p.sensitivity;
    state.ui.thresholdMode = p.thresholdMode;
    openModal(body, { focus: '#st-age' });
    var thresholdInput = $('#st-threshold');
    if (thresholdInput) thresholdInput.disabled = p.thresholdMode !== 'manual';
  }

  function saveSettings() {
    var age = Number($('#st-age').value);
    var weight = Number($('#st-weight').value);
    var bedtime = $('#st-bedtime').value;
    var threshold = Number($('#st-threshold').value);
    var profile = Object.assign({}, state.profile, {
      age: age,
      weightKg: weight,
      bedtime: bedtime,
      thresholdMg: threshold,
      sensitivity: state.ui.sensitivity,
      thresholdMode: state.ui.thresholdMode
    });
    state.profile = normalizeProfile(profile);
    saveProfile();
    closeModal();
    renderAll();
    showToast('설정을 저장했어요');
  }

  /* ── 안내 · 출처 · 그라데이션 ───────────────────────────── */
  function effectListHtml(items) {
    return '<ul class="effect-list">' + items.map(function (e) {
      return '<li><span class="ico" aria-hidden="true">' + e.icon + '</span>' +
        '<span class="txt"><b>' + escapeHtml(e.title) + '</b>' +
        '<span class="desc">' + escapeHtml(e.desc) + '</span></span></li>';
    }).join('') + '</ul>';
  }

  function showBriefing() {
    var p = state.profile;
    var html = '<div class="modal-card">' +
      '<button type="button" class="modal-close" data-act="close" aria-label="닫기">×</button>' +
      '<div class="modal-icon" aria-hidden="true">☕</div>' +
      '<p class="modal-kicker">C·H·N·O · 카페인 브리핑</p>' +
      '<h2 id="modal-title">마시기 전에, 몸에 남는 시간을 알고 마셔요</h2>' +
      '<p class="modal-sub">카페인은 반감기 <b>' + C.effectiveHalfLifeHours(p).toFixed(1) +
        '시간</b>마다 절반씩 줄어들어요. 지금 마신 한 잔이 잠자리에 얼마나 남을지 화면 색으로도 보여 줍니다.</p>' +
      effectListHtml(SIDE_EFFECTS) +
      '<div class="limit-box">' +
        '<div><span class="k">성인 1일 권고 (식약처)</span><span class="v">400<small>mg</small></span></div>' +
        '<div><span class="k">내 기준 1일 권고</span><span class="v">' + C.dailyLimitMg(p) + '<small>mg</small></span></div>' +
        '<div><span class="k">숙면 안전 임계값</span><span class="v">' + Math.round(C.sleepThresholdMg(p)) + '<small>mg</small></span></div>' +
        '<div><span class="k">유효 반감기</span><span class="v">' + C.effectiveHalfLifeHours(p).toFixed(1) + '<small>시간</small></span></div>' +
      '</div>' +
      '<div class="modal-actions"><button type="button" class="primary-btn" data-act="close">확인 · 타이머로 돌아가기</button></div>' +
      '</div>';
    openModal(html);
  }

  function openGradientModal() {
    var ctx = currentContext();
    var stops = C.STOPS.slice().reverse();
    var html = '<div class="modal-card">' +
      '<button type="button" class="modal-close" data-act="close" aria-label="닫기">×</button>' +
      '<p class="modal-kicker">Crash Gradient</p>' +
      '<h2 id="modal-title">잔량이 줄면 색이 흐릅니다</h2>' +
      '<p class="modal-sub">지금은 <b>' + escapeHtml(ctx.theme.name) + '</b>. 숙면 기준의 ' + ctx.ratio.toFixed(1) + '배가 남아 있어요. 색은 다섯 정거장을 OKLab에서 연속 보간합니다.</p>' +
      '<ul class="effect-list">' + stops.map(function (stop) {
        return '<li><span class="ico" style="width:16px;height:16px;border-radius:5px;background:' + stop.colors.glowA + '"></span>' +
          '<span class="txt"><b>' + escapeHtml(stop.name) + '</b><span class="desc">' + escapeHtml(stop.mood) +
          ' · 숙면 기준의 ' + stop.ratio + '배</span></span></li>';
      }).join('') + '</ul>' +
      '<div class="modal-actions"><button type="button" class="primary-btn" data-act="close">확인</button></div>' +
      '</div>';
    openModal(html);
  }

  function openSourcesModal() {
    var sources = (state.data && state.data.sources) || [];
    var html = '<div class="modal-card">' +
      '<button type="button" class="modal-close" data-act="close" aria-label="닫기">×</button>' +
      '<p class="modal-kicker">데이터 출처</p>' +
      '<h2 id="modal-title">숫자는 어디서 왔나요</h2>' +
      '<p class="modal-sub">브랜드 공식 영양정보·제품 라벨·식약처 자료를 정리했습니다. 매장·시즌·원두에 따라 달라질 수 있어요.</p>' +
      '<ul class="effect-list">' + sources.map(function (source) {
        return '<li><span class="ico" aria-hidden="true">·</span><span class="txt"><b>' + escapeHtml(source.label) + '</b>' +
          '<span class="desc">' + escapeHtml(source.note || '') + '</span></span></li>';
      }).join('') + '</ul>' +
      '<p class="modal-note">' + escapeHtml((state.data && state.data.note) || '') + '</p>' +
      '<div class="modal-actions"><button type="button" class="primary-btn" data-act="close">확인</button></div>' +
      '</div>';
    openModal(html);
  }

  function requestInstall() {
    var promptEvent = deferredInstallPrompt;
    if (!promptEvent || typeof promptEvent.prompt !== 'function') {
      openInstallHelp();
      return;
    }
    var clearPrompt = function () { deferredInstallPrompt = null; };
    try {
      promptEvent.prompt();
      if (promptEvent.userChoice && typeof promptEvent.userChoice.then === 'function') {
        promptEvent.userChoice.then(clearPrompt, clearPrompt);
      } else {
        clearPrompt();
      }
    } catch (err) {
      clearPrompt();
      openInstallHelp();
    }
  }

  function openInstallHelp() {
    openModal('<div class="modal-card">' +
      '<button type="button" class="modal-close" data-act="close" aria-label="닫기">×</button>' +
      '<p class="modal-kicker">앱처럼 쓰기</p>' +
      '<h2 id="modal-title">홈 화면에 추가하면 오프라인에서도 열려요</h2>' +
      '<ul class="effect-list">' +
        '<li><span class="ico">🤖</span><span class="txt"><b>Android Chrome</b><span class="desc">오른쪽 위 ⋮ → 홈 화면에 추가</span></span></li>' +
        '<li><span class="ico">🍎</span><span class="txt"><b>iPhone Safari</b><span class="desc">공유 → 홈 화면에 추가</span></span></li>' +
        '<li><span class="ico">💻</span><span class="txt"><b>데스크톱 Chrome·Edge</b><span class="desc">주소창 오른쪽 설치 아이콘</span></span></li>' +
      '</ul>' +
      '<div class="modal-actions"><button type="button" class="primary-btn" data-act="close">확인</button></div>' +
      '</div>');
  }

  function openSourcesFromFooter() { openSourcesModal(); }

  /* ── 설정 시트에서 쓰는 상태 토글 ───────────────────────── */
  function setSeg(el, attr, value) {
    if (!el) return;
    Array.prototype.forEach.call(el.querySelectorAll('[' + attr + ']'), function (btn) {
      btn.setAttribute('aria-pressed', btn.getAttribute(attr) === value ? 'true' : 'false');
    });
  }

  /* ── 이벤트 ─────────────────────────────────────────────── */
  function bindEvents() {
    $('#beverage-list').addEventListener('click', function (event) {
      var star = event.target.closest('[data-fav]');
      if (star) {
        var favId = star.getAttribute('data-fav');
        if (state.favorites.has(favId)) state.favorites.delete(favId);
        else state.favorites.add(favId);
        saveJSON(KEY.favorites, Array.from(state.favorites));
        renderChips();
        renderList();
        return;
      }
      var quick = event.target.closest('[data-quick]');
      if (quick) {
        var qItem = state.itemsById.get(quick.getAttribute('data-quick'));
        if (!qItem) return;
        var label = state.lastVariant[qItem.id];
        var qVariant = (qItem.variants || []).filter(function (v) { return v.label === label; })[0];
        logDrink(qItem, qVariant || qItem.variants[0]);
        return;
      }
      var row = event.target.closest('[data-item]');
      if (row) {
        var item = state.itemsById.get(row.getAttribute('data-item'));
        if (!item) return;
        /* 내 음료는 수정·삭제로 들어갈 수 있도록 항상 사이즈 시트를 연다 */
        if (item.isCustom || (item.variants || []).length > 1) openSizeModal(item.id);
        else logDrink(item, item.variants[0]);
      }
    });

    $('#beverage-list').addEventListener('keydown', function (event) {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      var row = event.target.closest('[data-item]');
      if (!row) return;
      event.preventDefault();
      row.click();
    });

    $('#chips').addEventListener('click', function (event) {
      var chip = event.target.closest('[data-filter]');
      if (!chip) return;
      state.filter = chip.getAttribute('data-filter');
      state.favOnly = false;
      $('#btn-fav-only').setAttribute('aria-pressed', 'false');
      renderChips();
      renderList();
    });

    var search = $('#search');
    search.addEventListener('input', function () {
      state.query = search.value;
      $('#btn-clear').hidden = !search.value;
      renderList();
    });
    $('#btn-clear').addEventListener('click', function () {
      search.value = '';
      state.query = '';
      $('#btn-clear').hidden = true;
      renderList();
      search.focus();
    });

    $('#btn-fav-only').addEventListener('click', function () {
      state.favOnly = !state.favOnly;
      if (state.favOnly) state.filter = 'all';
      this.setAttribute('aria-pressed', state.favOnly ? 'true' : 'false');
      renderChips();
      renderList();
    });

    $('#btn-custom').addEventListener('click', function () { openCustomModal(null); });
    $('#btn-empty-custom').addEventListener('click', function () { openCustomModal(null); });
    $('#btn-scan').addEventListener('click', openBarcodeModal);
    $('#btn-settings').addEventListener('click', openSettingsModal);
    $('#btn-info').addEventListener('click', showBriefing);
    $('#btn-sources').addEventListener('click', openSourcesFromFooter);
    $('#btn-sources-2').addEventListener('click', openSourcesModal);
    $('#btn-sleep').addEventListener('click', openSleepModal);
    $('#btn-install').addEventListener('click', requestInstall);
    $('#theme-chip').addEventListener('click', openGradientModal);

    $('#preview-range').addEventListener('input', function () {
      state.previewHours = Number(this.value) || 0;
      renderTimer();
    });
    $('#preview-reset').addEventListener('click', function () {
      state.previewHours = 0;
      renderTimer();
    });

    $('#log-list').addEventListener('click', function (event) {
      var del = event.target.closest('[data-del]');
      if (del) deleteDose(del.getAttribute('data-del'));
    });
    $('#btn-clear-day').addEventListener('click', function () {
      var start = C.startOfToday(Date.now());
      var removed = state.doses.filter(function (d) { return d.atMs >= start; });
      if (!removed.length) return;
      state.doses = state.doses.filter(function (d) { return d.atMs < start; });
      state.lastRemoved = null;
      saveDoses();
      renderAll();
      showToast(removed.length + '건의 오늘 기록을 지웠어요');
    });

    $('#backdrop').addEventListener('click', closeModal);
    var modal = $('#modal');
    modal.addEventListener('click', function (event) {
      var close = event.target.closest('[data-act="close"], .modal-close');
      if (close) { closeModal(); return; }
      var guardBtn = event.target.closest('[data-guard]');
      if (guardBtn) {
        var action = guardBtn.getAttribute('data-guard');
        if (action === 'rest') { logRest('물 한 컵과 짬짬이 휴식'); return; }
        if (action === 'force' && state.pendingLog) {
          var pending = state.pendingLog;
          state.pendingLog = null;
          logDrink(pending.item, pending.variant, { skipGuard: true });
        }
        return;
      }
      var alt = event.target.closest('[data-alt]');
      if (alt) { logRest(alt.getAttribute('data-alt')); return; }
      var size = event.target.closest('[data-size]');
      if (size) {
        var item = state.itemsById.get(state.ui.sizeItemId);
        if (item) {
          var variant = item.variants[Number(size.getAttribute('data-size'))];
          if (variant) logDrink(item, variant);
        }
        return;
      }
      var edit = event.target.closest('[data-act="custom-edit"]');
      if (edit) {
        var editing = state.ui.sizeItemId ? state.custom.filter(function (d) { return d.id === state.ui.sizeItemId; })[0] : null;
        if (editing) openCustomModal(editing);
        return;
      }
      var del = event.target.closest('[data-act="custom-delete"]');
      if (del) {
        var deleteId = state.ui.sizeItemId || state.ui.editingId;
        if (deleteId) deleteCustomDrink(deleteId);
        return;
      }
      var reset = event.target.closest('[data-act="reset-profile"]');
      if (reset) {
        state.profile = Object.assign({}, C.DEFAULT_PROFILE);
        saveProfile();
        closeModal();
        renderAll();
        showToast('설정을 기본값으로 되돌렸어요');
        return;
      }
      var sleepDel = event.target.closest('[data-sleep-del]');
      if (sleepDel) { deleteSleepRecord(sleepDel.getAttribute('data-sleep-del')); return; }
      var cat = event.target.closest('[data-cat]');
      if (cat) {
        state.ui.category = cat.getAttribute('data-cat');
        setSeg($('#cf-category'), 'data-cat', state.ui.category);
        return;
      }
      var sens = event.target.closest('[data-sens]');
      if (sens) {
        state.ui.sensitivity = sens.getAttribute('data-sens');
        setSeg($('#st-sensitivity'), 'data-sens', state.ui.sensitivity);
        return;
      }
      var thmode = event.target.closest('[data-thmode]');
      if (thmode) {
        state.ui.thresholdMode = thmode.getAttribute('data-thmode');
        setSeg($('#st-threshold-mode'), 'data-thmode', state.ui.thresholdMode);
        var input = $('#st-threshold');
        if (input) input.disabled = state.ui.thresholdMode !== 'manual';
        return;
      }
      var scanStart = event.target.closest('#scan-start');
      if (scanStart) {
        if (Scan.isRunning()) { stopCameraUi(); scanStatus('카메라를 멈췄어요.'); }
        else startCameraScan();
        return;
      }
      var photoBtn = event.target.closest('#scan-photo-btn');
      if (photoBtn) {
        var input = $('#scan-photo');
        if (input) input.click();
        return;
      }
      var saveOnly = event.target.closest('#sr-save');
      if (saveOnly) { saveScannedDrink(false); return; }
      var saveStart = event.target.closest('#sr-save-start');
      if (saveStart) { saveScannedDrink(true); return; }
      var apply = event.target.closest('#sl-apply');
      if (apply) { applyHalfLife(); return; }
    });

    modal.addEventListener('input', function (event) {
      if (event.target.id === 'cf-volume' || event.target.id === 'cf-caffeine') updatePer100();
    });

    modal.addEventListener('submit', function (event) {
      event.preventDefault();
      var id = event.target.id;
      if (id === 'custom-form') saveCustomForm();
      else if (id === 'barcode-form') {
        var value = $('#bc-number').value;
        var code = C.normalizeBarcode(value);
        if (!code) {
          $('#bc-error').textContent = '8~14자리 숫자를 입력해 주세요.';
          return;
        }
        $('#bc-error').textContent = '';
        lookupAndPrefill(code);
      } else if (id === 'sleep-form') saveSleepRecord();
      else if (id === 'settings-form') saveSettings();
    });

    modal.addEventListener('change', function (event) {
      if (event.target.id === 'scan-photo') {
        var file = event.target.files && event.target.files[0];
        if (!file) return;
        scanStatus('사진에서 바코드를 찾는 중…');
        Scan.decodeFile(file, scanStatus).then(function (code) {
          if (code) {
            scanStatus('바코드 ' + code + ' 를 읽었어요.');
            lookupAndPrefill(code);
          } else {
            scanStatus('사진에서 바코드를 찾지 못했어요. 번호를 직접 입력해 주세요.');
          }
        });
      }
    });

    $('#toast-undo').addEventListener('click', undoDelete);

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && state.modalOpen) closeModal();
    });

    window.addEventListener('storage', function (event) {
      if (event.key === KEY.doses || event.key === KEY.profile) {
        loadState();
        indexItems();
        renderAll();
      }
    });
  }

  /* ── 시작 ────────────────────────────────────────────────── */
  async function init() {
    loadState();
    await loadData();
    bindEvents();
    renderAll();

    if (window.matchMedia && !window.matchMedia('(display-mode: standalone)').matches) {
      $('#btn-install').hidden = false;
    }

    if ('serviceWorker' in navigator) {
      var registerWorker = function () {
        navigator.serviceWorker.register('sw.js').catch(function () { /* 오프라인 캐시는 있으면 좋은 것 */ });
      };
      if (document.readyState === 'complete') registerWorker();
      else window.addEventListener('load', registerWorker);
    }

    window.setInterval(function () {
      renderTimer();
    }, 20000);

    var lastDay = C.startOfToday(Date.now());
    window.setInterval(function () {
      var day = C.startOfToday(Date.now());
      if (day !== lastDay) {
        lastDay = day;
        renderAll();
      }
    }, 60000);

    /* 매니페스트 바로가기 (?scan=1) 로 들어오면 스캔을 연다 */
    try {
      var params = new URLSearchParams(window.location.search);
      if (params.get('scan') === '1') openBarcodeModal();
    } catch (error) { /* 구형 브라우저 */ }

    /* 수면 패널의 반감기 표기가 탭 복귀 때 최신인지 확인 */
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) {
        renderSleepPanel();
        renderTimer();
      }
    });
  }

  document.addEventListener('DOMContentLoaded', init);
})();
