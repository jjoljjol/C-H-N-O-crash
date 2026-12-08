/*
 * unit.test.js — app-core.js 단위 테스트 (브라우저 실행)
 * 실행: python3 scripts/test_unit.py
 */
import '../app-core.js';

const C = globalThis.CHNOCrash;

const results = { passed: 0, failed: 0, failures: [], cases: [] };

function test(name, fn) {
  try {
    fn();
    results.passed += 1;
    results.cases.push({ name, ok: true });
  } catch (err) {
    results.failed += 1;
    results.failures.push({ name, error: String(err && err.stack ? err.stack : err) });
    results.cases.push({ name, ok: false, error: String(err) });
  }
}

function eq(actual, expected, msg) {
  if (actual !== expected) {
    throw new Error((msg || '값이 다릅니다') + ` — 기대 ${JSON.stringify(expected)}, 실제 ${JSON.stringify(actual)}`);
  }
}

function near(actual, expected, tol, msg) {
  if (!isFinite(actual) || Math.abs(actual - expected) > tol) {
    throw new Error((msg || '값이 허용 오차를 벗어났습니다') + ` — 기대 ${expected}±${tol}, 실제 ${actual}`);
  }
}

function ok(value, msg) {
  if (!value) throw new Error(msg || '참이어야 합니다');
}

function colorDistance(a, b) {
  const x = C.hexToRgb(a);
  const y = C.hexToRgb(b);
  return Math.sqrt((x.r - y.r) ** 2 + (x.g - y.g) ** 2 + (x.b - y.b) ** 2);
}

// ── 카페인 모델 ──────────────────────────────────────────────
test('반감기 5시간이면 5시간 뒤 절반', () => {
  const dose = { mg: 200, atMs: 0 };
  near(C.remainingMg(dose, 5 * C.HOUR_MS, 5), 100, 1e-9);
  near(C.remainingMg(dose, 10 * C.HOUR_MS, 5), 50, 1e-9);
});

test('미래에 마실 잔은 잔량에 더하지 않는다', () => {
  eq(C.remainingMg({ mg: 100, atMs: 1000 }, 500, 5), 0);
});

test('여러 잔의 합', () => {
  const doses = [{ mg: 100, atMs: 0 }, { mg: 100, atMs: 5 * C.HOUR_MS }];
  near(C.totalAt(doses, 5 * C.HOUR_MS, 5), 150, 1e-9);
});

test('임계 이하로 내려가기까지 남은 시간', () => {
  const doses = [{ mg: 200, atMs: 0 }];
  near(C.minutesUntilBelow(doses, 100, 5, 0), 300, 1);
  eq(C.minutesUntilBelow(doses, 250, 5, 0), 0);
});

test('숙면 임계값 — 자동은 체중 × 민감도', () => {
  near(C.sleepThresholdMg({ weightKg: 70, sensitivity: 'normal' }), 49, 0.001);
  near(C.sleepThresholdMg({ weightKg: 70, sensitivity: 'sensitive' }), 35, 0.001);
  eq(C.sleepThresholdMg({ thresholdMode: 'manual', thresholdMg: 60 }), 60);
});

test('나이 보정 — 청소년은 짧게, 65세 이상은 길게', () => {
  near(C.effectiveHalfLifeHours({ age: 30, baseHalfLifeHours: 5 }), 5, 1e-9);
  near(C.effectiveHalfLifeHours({ age: 16, baseHalfLifeHours: 5 }), 4.6, 1e-9);
  near(C.effectiveHalfLifeHours({ age: 70, baseHalfLifeHours: 5 }), 6, 1e-9);
});

test('청소년 1일 권고량은 체중 × 2.5mg', () => {
  eq(C.dailyLimitMg({ age: 16, weightKg: 50 }), 125);
  eq(C.dailyLimitMg({ age: 30, weightKg: 80 }), 400);
});

test('상태 판정 — 안전/주의/위험', () => {
  eq(C.statusFor(40, 50), 'safe');
  eq(C.statusFor(50, 50), 'safe');
  eq(C.statusFor(80, 50), 'care');
  eq(C.statusFor(120, 50), 'risk');
});

test('시간 표기', () => {
  eq(C.formatDuration(0), '0분');
  eq(C.formatDuration(45), '45분');
  eq(C.formatDuration(180), '3시간');
  eq(C.formatDuration(192), '3시간 12분');
  eq(C.formatClock(new Date(2026, 11, 8, 7, 5).getTime()), '07:05');
});

test('취침 시각은 아직 안 지났으면 내일', () => {
  const now = new Date(2026, 11, 8, 22, 0).getTime();
  const bed = new Date(C.bedtimeDate(now, '23:30'));
  eq(bed.getDate(), 8);
  const bed2 = new Date(C.bedtimeDate(now, '21:00'));
  eq(bed2.getDate(), 9);
});

test('과거 시각 — 아직 안 지난 시각은 어제로', () => {
  const now = new Date(2026, 11, 8, 10, 0).getTime();
  const late = new Date(C.pastTimeToday('23:30', now));
  eq(late.getDate(), 7);
  eq(late.getHours(), 23);
  const early = new Date(C.pastTimeToday('08:00', now));
  eq(early.getDate(), 8);
});

test('취침 예상 잔량과 판정', () => {
  const profile = { age: 30, weightKg: 70, sensitivity: 'normal', baseHalfLifeHours: 5, bedtime: '23:30' };
  const now = new Date(2026, 11, 8, 21, 30).getTime();
  const doses = [{ mg: 150, atMs: now }];
  const f = C.forecastAtBedtime(doses, profile, now);
  near(f.mg, 150 * Math.pow(0.5, 2 / 5), 0.001);
  eq(f.threshold, 49);
  eq(f.status, 'risk');
});

test('감쇠 곡선 샘플 수', () => {
  const curve = C.decayCurve([{ mg: 100, atMs: 0 }], 5, 0, 10 * C.HOUR_MS, 20);
  eq(curve.length, 21);
  near(curve[0].mg, 100, 1e-9);
});

test('오늘 섭취량 합계', () => {
  const now = new Date(2026, 11, 8, 15, 0).getTime();
  const start = C.startOfToday(now);
  const doses = [
    { mg: 100, atMs: start + 1000 },
    { mg: 50, atMs: start - 1000 }
  ];
  eq(C.totalIntakeSince(doses, start), 100);
});

// ── Crash Gradient ──────────────────────────────────────────
test('정거장 비율은 정확한 팔레트를 돌려준다', () => {
  const high = C.themeForRatio(3);
  eq(high.key, 'espresso');
  eq(high.colors.bgTop, C.STOPS[0].colors.bgTop);
  const low = C.themeForRatio(0);
  eq(low.key, 'midnight');
  eq(low.colors.accent, C.STOPS[C.STOPS.length - 1].colors.accent);
  const mid = C.themeForRatio(1);
  eq(mid.key, 'twilight');
});

test('정거장 사이는 두 색 사이값', () => {
  const theme = C.themeForRatio(1.975); // 2.4(에스프레소) ~ 1.55(선셋)의 중간
  ok(theme.t > 0.4 && theme.t < 0.6, 't가 중간이어야 합니다: ' + theme.t);
  const distFromEspresso = colorDistance(theme.colors.glowA, C.STOPS[0].colors.glowA);
  const distFromSunset = colorDistance(theme.colors.glowA, C.STOPS[1].colors.glowA);
  ok(distFromEspresso > 4, '에스프레소와 달라야 합니다');
  ok(distFromSunset > 4, '선셋과 달라야 합니다');
});

test('그라데이션은 비율에 따라 연속적으로 변한다', () => {
  let prev = C.themeForRatio(0);
  for (let r = 0.02; r <= 3.2; r += 0.02) {
    const cur = C.themeForRatio(r);
    const delta = colorDistance(prev.colors.glowA, cur.colors.glowA);
    ok(delta < 10, `r=${r.toFixed(2)} 에서 색이 ${delta.toFixed(1)} 만큼 튐`);
    prev = cur;
  }
});

test('0mg 에서는 가장 어두운 팔레트', () => {
  const t = C.themeForRatio(C.ratioFor(0, 49));
  eq(t.key, 'midnight');
  eq(t.colors.bgTop, '#040814');
});

test('비율 계산은 임계 0 에서도 안전', () => {
  eq(C.ratioFor(100, 0), 0);
  eq(C.ratioFor(-5, 49), 0);
  near(C.ratioFor(98, 49), 2, 1e-9);
});

test('OKLab 왕복 변환이 원래 색으로 돌아온다', () => {
  const hex = '#ff9a34';
  const back = C.rgbToHex(C.oklabToRgb(C.rgbToOklab(C.hexToRgb(hex))));
  eq(back, hex);
});

test('lerpColor 양 끝', () => {
  eq(C.lerpColor('#112233', '#445566', 0), '#112233');
  eq(C.lerpColor('#112233', '#445566', 1), '#445566');
});

test('CSS 변수 묶음에 필요한 키가 모두 있다', () => {
  const vars = C.themeCssVars(C.themeForRatio(1));
  ['--bg-top', '--bg-bottom', '--glow-a', '--glow-b', '--glow-a-soft', '--accent', '--accent-soft', '--ink'].forEach((key) => {
    ok(typeof vars[key] === 'string' && vars[key].length > 0, key + ' 누락');
  });
  ok(vars['--glow-a-soft'].startsWith('rgba('), 'glow 는 rgba 여야 합니다');
});

test('미리보기 시각은 0~14시간으로 제한', () => {
  const now = 1000;
  eq(C.previewTime(now, 3), now + 3 * C.HOUR_MS);
  eq(C.previewTime(now, 99), now + 14 * C.HOUR_MS);
  eq(C.previewTime(now, -4), now);
});

// ── 내 음료 ─────────────────────────────────────────────────
test('용량 문자열 파싱', () => {
  eq(C.parseVolumeText('355ml'), 355);
  eq(C.parseVolumeText('355 mL'), 355);
  eq(C.parseVolumeText('1.5 L'), 1500);
  eq(C.parseVolumeText('12 x 355 ml'), 355);
  eq(C.parseVolumeText('500'), 500);
  ok(Number.isNaN(C.parseVolumeText('')), '빈 문자열은 NaN');
});

test('카페인 문자열 파싱', () => {
  eq(C.parseCaffeineText('150mg'), 150);
  eq(C.parseCaffeineText(' 75 '), 75);
  eq(C.parseCaffeineText(0), 0);
});

test('내 음료 검증 — 정상 입력', () => {
  const r = C.validateCustomDrink({ name: ' 집에서 내린 콜드브루 ', category: 'coffee', volumeMl: '350ml', caffeineMg: '180mg' });
  ok(r.ok, JSON.stringify(r.errors));
  eq(r.value.name, '집에서 내린 콜드브루');
  eq(r.value.volumeMl, 350);
  eq(r.value.caffeineMg, 180);
  eq(r.value.category, 'coffee');
});

test('내 음료 검증 — 빈 이름·잘못된 용량·과한 카페인', () => {
  const bad = C.validateCustomDrink({ name: '  ', category: 'coffee', volumeMl: 'abc', caffeineMg: 5000 });
  ok(!bad.ok);
  ok(bad.errors.name && bad.errors.volumeMl && bad.errors.caffeineMg, '세 오류가 모두 있어야 합니다');
});

test('내 음료 검증 — 잘못된 분류는 커피로 대체', () => {
  const r = C.validateCustomDrink({ name: '이상한 차', category: 'zzz', volumeMl: 300, caffeineMg: 40 });
  ok(!r.ok);
  ok(r.errors.category, '분류 오류');
});

test('내 음료 → 목록 아이템 변환', () => {
  const item = C.customToItem({ id: 'c1', name: '콜드브루', category: 'coffee', volumeMl: 350, caffeineMg: 180, brand: '내 음료' });
  eq(item.variants.length, 1);
  eq(item.variants[0].caffeine_mg, 180);
  eq(item.variants[0].label, '350ml');
  eq(item.isCustom, true);
});

test('100mL 당 카페인', () => {
  near(C.mgPer100(180, 350), 51.428, 0.01);
  eq(C.mgPer100(100, 0), 0);
});

test('저장된 내 음료 정리 — 깨진 항목·중복 제거', () => {
  const list = C.normalizeStoredCustoms([
    { id: 'a', name: '콜드브루', category: 'coffee', volumeMl: 350, caffeineMg: 180 },
    { id: 'a', name: '중복', category: 'coffee', volumeMl: 350, caffeineMg: 180 },
    { id: 'b', name: '', category: 'tea', volumeMl: 300, caffeineMg: 30 },
    { id: 'c', name: '녹차', category: 'tea', volumeMl: '300', caffeineMg: '30' },
    null
  ]);
  eq(list.length, 2);
  eq(list[0].id, 'a');
  eq(list[1].id, 'c');
});

// ── 바코드 ─────────────────────────────────────────────────
test('바코드 번호 정규화', () => {
  eq(C.normalizeBarcode('880 1056 012033'), '8801056012033');
  eq(C.normalizeBarcode('1234'), '');
  eq(C.normalizeBarcode('abcd-8801056012033'), '8801056012033');
});

test('Open Food Facts 응답 해석 — 용량과 카페인', () => {
  const json = {
    status: 1,
    product: {
      code: '8801056012033',
      product_name: 'Cold Brew Black',
      brands: 'Some Brand, Other',
      product_quantity: 355,
      nutriments: { caffeine_100g: 0.042 },
      categories_tags: ['en:coffees']
    }
  };
  const p = C.parseOffProduct(json, '8801056012033');
  ok(p.ok);
  eq(p.name, 'Cold Brew Black');
  eq(p.brand, 'Some Brand');
  eq(p.volumeMl, 355);
  near(p.caffeineMg, 149.1, 0.2);
  eq(p.category, 'coffee');
});

test('Open Food Facts — 1L 표기와 한국어 이름', () => {
  const json = {
    status: 1,
    product: { product_name_ko: '콜드브루', quantity: '1 L', categories_tags: ['en:coffees'] }
  };
  const p = C.parseOffProduct(json);
  eq(p.name, '콜드브루');
  eq(p.volumeMl, 1000);
  eq(p.caffeineMg, null);
});

test('Open Food Facts — 없는 제품', () => {
  const p = C.parseOffProduct({ status: 0 }, '8801056012033');
  ok(!p.ok);
  eq(p.reason, 'not_found');
  eq(p.barcode, '8801056012033');
});

test('바코드 초안 — 조회 실패 시 번호만 남긴다', () => {
  const draft = C.barcodeDraft({ ok: false, barcode: '8801056012033' });
  eq(draft.name, '');
  eq(draft.volumeMl, '');
  eq(draft.caffeineMg, '');
  eq(draft.barcode, '8801056012033');
});

test('Open Food Facts URL', () => {
  eq(C.offProductUrl('880 1056 012033').startsWith('https://world.openfoodfacts.org/api/v2/product/8801056012033.json'), true);
  eq(C.offProductUrl('12'), '');
});

// ── 수면 피드백 ─────────────────────────────────────────────
test('잔량이 많을수록 기대 잠들기 시간이 길다', () => {
  let prev = C.expectedLatencyMin(0, 49);
  [10, 25, 49, 75, 120, 200].forEach((mg) => {
    const v = C.expectedLatencyMin(mg, 49);
    ok(v > prev, mg + 'mg 에서 증가해야 합니다');
    prev = v;
  });
});

test('기대 잠들기 시간 범위', () => {
  near(C.expectedLatencyMin(0, 49), 20, 1e-9);
  near(C.expectedLatencyMin(49, 49), 20 + 60 * Math.LN2, 0.01);
  ok(C.expectedLatencyMin(2000, 49) <= 180, '180분에서 잘려야 합니다');
});

function syntheticRecords(trueHL, count) {
  const threshold = 49;
  const out = [];
  for (let i = 0; i < count; i++) {
    const bedAtMs = new Date(2026, 11, 1 + i, 23, 30).getTime();
    /* 잔량이 임계 근처에서 크게 벗어나지 않도록 다양한 양·시각을 섞는다 */
    const doses = [{ mg: 40 + (i % 5) * 30, atMs: bedAtMs - (1.5 + (i % 4) * 1.2) * C.HOUR_MS }];
    const residual = C.totalAt(doses, bedAtMs, trueHL);
    const latency = C.expectedLatencyMin(residual, threshold) + ((i % 3) - 1) * 2;
    out.push({ id: 'r' + i, bedAtMs, latencyMin: Math.round(latency), quality: 3, doses });
  }
  return out;
}

test('수면 기록으로 반감기를 추정한다 — 짧은 쪽', () => {
  const records = syntheticRecords(3.6, 8);
  const est = C.estimateHalfLife(records, { currentHalfLifeHours: 5, thresholdMg: 49 });
  eq(est.applied, true);
  near(est.halfLife, 3.6, 0.6, '추정값');
  ok(est.delta < 0, '현재값보다 짧아져야 합니다');
});

test('수면 기록으로 반감기를 추정한다 — 긴 쪽', () => {
  const records = syntheticRecords(7.5, 8);
  const est = C.estimateHalfLife(records, { currentHalfLifeHours: 5, thresholdMg: 49 });
  near(est.halfLife, 7.5, 1.3, '추정값');
  ok(est.delta > 0.4, '현재값보다 확실히 길어져야 합니다');
});

test('한 번에 1.5시간 넘게 보정하지 않는다', () => {
  const records = syntheticRecords(8.8, 8);
  const est = C.estimateHalfLife(records, { currentHalfLifeHours: 5, thresholdMg: 49 });
  ok(est.halfLife <= 6.5 + 1e-9, '상한 6.5h: ' + est.halfLife);
  ok(est.halfLife >= 5, '이 경우 위로만 움직입니다');
});

test('표본이 없으면 현재 반감기 유지', () => {
  const est = C.estimateHalfLife([], { currentHalfLifeHours: 5, thresholdMg: 49 });
  eq(est.halfLife, 5);
  eq(est.samples, 0);
  eq(est.applied, false);
});

test('카페인 없는 기록은 추정에서 제외', () => {
  const est = C.estimateHalfLife([{ bedAtMs: Date.now(), latencyMin: 40, doses: [] }], { currentHalfLifeHours: 5, thresholdMg: 49 });
  eq(est.samples, 0);
  eq(est.skipped, 1);
});

test('추정값은 3.0~9.0시간 안에 머문다', () => {
  const records = syntheticRecords(2.0, 12).concat(syntheticRecords(12, 4));
  const est = C.estimateHalfLife(records, { currentHalfLifeHours: 5, thresholdMg: 49 });
  ok(est.halfLife >= 3 && est.halfLife <= 9, '범위: ' + est.halfLife);
});

test('표본 하나면 few_samples 로 표시', () => {
  const est = C.estimateHalfLife(syntheticRecords(6, 1), { currentHalfLifeHours: 5, thresholdMg: 49 });
  eq(est.samples, 1);
  eq(est.reason, 'few_samples');
});

test('기록 시점의 잔량 계산', () => {
  const bedAtMs = 1000;
  const record = { bedAtMs, doses: [{ mg: 100, atMs: 0 }] };
  near(C.recordResidual(record, 5), 100 * Math.pow(0.5, bedAtMs / C.HOUR_MS / 5), 1e-9);
  eq(C.recordResidual({}, 5), 0);
});

// ── 결과 ────────────────────────────────────────────────────
const summaryEl = document.getElementById('summary');
if (summaryEl) {
  summaryEl.textContent = `${results.passed} passed, ${results.failed} failed`;
  summaryEl.className = results.failed === 0 ? 'pass' : 'fail';
  const out = document.getElementById('out');
  out.innerHTML = results.cases
    .map((c) => `<div class="${c.ok ? 'pass' : 'fail'}">${c.ok ? '✓' : '✗'} ${c.name}${c.ok ? '' : ' — ' + c.error}</div>`)
    .join('');
}
window.__RESULTS__ = results;
