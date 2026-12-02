// js/mix-math.js と js/settings.js のテスト
//
// 実行方法（Node.js 18 以降。プロジェクトのフォルダで）：
//   node --test

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

// ===== テスト対象を読み込む =====
// ブラウザ用の普通のスクリプトなので、vm（Node の中で別の実行環境を作る機能）で読み込む
// const で宣言したものは外から見えないので、最後に globalThis へ書き出してから取り出す
const context = vm.createContext({ Math, Number, Infinity });
const code = ["settings.js", "mix-math.js"]
  .map((name) => fs.readFileSync(path.join(__dirname, "../js", name), "utf8"))
  .join("\n");
vm.runInContext(code + "\nglobalThis.SETTINGS = SETTINGS;\nglobalThis.SPEED_MODES = SPEED_MODES;", context);

const m = context; // 関数は m.dbToGain(...) のように呼ぶ

// 小数の比較（誤差 1e-9 まで同じとみなす）
function assertClose(actual, expected, message) {
  assert.ok(Math.abs(actual - expected) < 1e-9, (message || "") + `：${actual} は ${expected} ではない`);
}

// ===== dB と倍率 =====
test("dB → 倍率：0dB は 1 倍、−∞dB は 0 倍、+20dB は 10 倍", () => {
  assertClose(m.dbToGain(0), 1);
  assert.strictEqual(m.dbToGain(-Infinity), 0);
  assertClose(m.dbToGain(20), 10);
  assertClose(m.dbToGain(-6), 0.501187233627);
});

test("倍率 → dB：0 倍は −∞dB、往復すると元に戻る", () => {
  assert.strictEqual(m.gainToDb(0), -Infinity);
  assertClose(m.gainToDb(m.dbToGain(-12.5)), -12.5);
});

// ===== GAIN =====
test("GAIN：真ん中は 0dB、左端は minDb、右端は maxDb", () => {
  const s = { minDb: -20, maxDb: 10 };
  assertClose(m.gainKnobToDb(0, s), 0);
  assertClose(m.gainKnobToDb(-1, s), -20);
  assertClose(m.gainKnobToDb(1, s), 10);
  assertClose(m.gainKnobToDb(-0.5, s), -10);
});

// ===== EQ =====
test("EQ：真ん中は 0dB、右端は maxBoostDb", () => {
  const s = { maxBoostDb: 6, maxCutDb: -40, killAtMin: true };
  assertClose(m.eqKnobToDb(0, s), 0);
  assertClose(m.eqKnobToDb(1, s), 6);
  assertClose(m.eqKnobToDb(0.5, s), 3);
});

test("EQ：左に回すほど下がり、左端で完全に消える（killAtMin）", () => {
  const s = { maxBoostDb: 6, maxCutDb: -40, killAtMin: true };
  assertClose(m.eqKnobToDb(-0.5, s), -20);
  assertClose(m.eqKnobToDb(-0.99, s), -39.6);
  assert.strictEqual(m.eqKnobToDb(-1, s), -Infinity);
  assert.strictEqual(m.dbToGain(m.eqKnobToDb(-1, s)), 0);
});

test("EQ：killAtMin が false なら、左端は maxCutDb で止まる", () => {
  const s = { maxBoostDb: 6, maxCutDb: -26, killAtMin: false };
  assertClose(m.eqKnobToDb(-1, s), -26);
});

// ===== フェーダー =====
test("フェーダー：上端 1 倍、下端 0 倍、curve 2 なら真ん中は 0.25 倍", () => {
  assertClose(m.faderToGain(1, 2), 1);
  assertClose(m.faderToGain(0, 2), 0);
  assertClose(m.faderToGain(0.5, 2), 0.25);
  assertClose(m.faderToGain(1.5, 2), 1); // 範囲外は端に収める
});

// ===== クロスフェーダー・MIXING =====
test("クロスフェーダー：左端は A だけ、右端は B だけ", () => {
  const left = m.crossfaderGains(0);
  const right = m.crossfaderGains(1);
  assertClose(left.a, 1);
  assertClose(left.b, 0);
  assertClose(right.a, 0);
  assertClose(right.b, 1);
});

test("クロスフェーダー：どの位置でも、A と B の2乗の和が 1（音の大きさがほぼ一定）", () => {
  for (let x = 0; x <= 1; x += 0.1) {
    const g = m.crossfaderGains(x);
    assertClose(g.a * g.a + g.b * g.b, 1, "位置 " + x.toFixed(1));
  }
  assertClose(m.crossfaderGains(0.5).a, Math.SQRT1_2);
});

test("MIXING：0 は CUE だけ、1 は MASTER だけ", () => {
  assertClose(m.mixingGains(0).cue, 1);
  assertClose(m.mixingGains(0).master, 0);
  assertClose(m.mixingGains(1).cue, 0);
  assertClose(m.mixingGains(1).master, 1);
});

// ===== ピッチ =====
test("ピッチ → 速度：+8% は 1.08 倍、−8% は 0.92 倍", () => {
  assertClose(m.pitchToRate(8), 1.08);
  assertClose(m.pitchToRate(-8), 0.92);
  assertClose(m.pitchToRate(0.01), 1.0001);
});

test("ピッチの表示：符号と小数第2位まで", () => {
  assert.strictEqual(m.formatPitch(0), "0.00%");
  assert.strictEqual(m.formatPitch(-0.001), "0.00%");
  assert.strictEqual(m.formatPitch(1.5), "+1.50%");
  assert.strictEqual(m.formatPitch(-0.01), "−0.01%");
});

test("dB の表示", () => {
  assert.strictEqual(m.formatDb(-Infinity), "−∞dB");
  assert.strictEqual(m.formatDb(0), "0.0dB");
  assert.strictEqual(m.formatDb(3), "+3.0dB");
  assert.strictEqual(m.formatDb(-12.34), "−12.3dB");
});

// ===== 回転数と再生速度 =====
test("回転数：33回転 = 1、45回転 ≈ 1.35、スクリュー ≈ 0.7407", () => {
  assertClose(m.deckRate("33", 0, 1), 1);
  assertClose(m.deckRate("45", 0, 1), 1.35);
  assertClose(m.deckRate("screw", 0, 1), 20 / 27); // 33⅓ ÷ 45 = 0.7407…
});

test("回転数：45回転とスクリューは、ちょうど逆の倍率", () => {
  assertClose(m.deckRate("45", 0, 1) * m.deckRate("screw", 0, 1), 1);
});

test("再生速度：回転数 × ピッチ × ナッジ の掛け算になる", () => {
  assertClose(m.deckRate("45", 2, 1.02), 1.35 * 1.02 * 1.02);
  assertClose(m.deckRate("screw", -8, 0.98), (20 / 27) * 0.92 * 0.98);
  assertClose(m.deckRate("33", 1.5, 1), 1.015);
});

test("再生速度：ナッジが 1 なら、回転数 × ピッチ の速さにぴったり戻る", () => {
  for (const mode of ["33", "45", "screw"]) {
    const base = m.deckRate(mode, 3.25, 1);
    const nudged = m.deckRate(mode, 3.25, 1.02);
    assert.ok(nudged > base, mode + "：ナッジ中は速い");
    assert.strictEqual(m.deckRate(mode, 3.25, 1), base, mode + "：ナッジをやめると元の速さ");
    assertClose(base, m.SPEED_MODES[mode] * m.pitchToRate(3.25), mode);
  }
});

// ===== ナッジ =====
test("ドラッグのナッジ：回す速さに比例し、±max で止まる", () => {
  assertClose(m.dragNudgeFactor(0, 0.0002, 0.1), 1);
  assertClose(m.dragNudgeFactor(180, 0.0002, 0.1), 1.036);
  assertClose(m.dragNudgeFactor(-180, 0.0002, 0.1), 0.964);
  assertClose(m.dragNudgeFactor(100000, 0.0002, 0.1), 1.1);
  assertClose(m.dragNudgeFactor(-100000, 0.0002, 0.1), 0.9);
});

test("角度の差：±180度をまたいでも、短いほうの向きで数える", () => {
  const deg = Math.PI / 180;
  assertClose(m.angleDifference(10 * deg, 20 * deg), 10 * deg);
  assertClose(m.angleDifference(179 * deg, -179 * deg), 2 * deg);
  assertClose(m.angleDifference(-179 * deg, 179 * deg), -2 * deg);
});

// ===== 盤の上の場所と、手で回す操作 =====
const sizes = { rimInner: 44, rimOuter: 52, grooveInner: 22, grooveOuter: 44 };

test("盤の場所：外周・左半分・右半分・ラベル・外側", () => {
  assert.strictEqual(m.turntableZone(-48, 0, sizes), "rim");    // 左の外周
  assert.strictEqual(m.turntableZone(48, 0, sizes), "rim");     // 右の外周
  assert.strictEqual(m.turntableZone(-30, 0, sizes), "scrub");  // 左半分の溝
  assert.strictEqual(m.turntableZone(-20, -20, sizes), "scrub"); // 左上の溝
  assert.strictEqual(m.turntableZone(30, 0, sizes), "needle");  // 右半分の溝
  assert.strictEqual(m.turntableZone(20, 20, sizes), "needle"); // 右下の溝
  assert.strictEqual(m.turntableZone(-10, 0, sizes), "label");
  assert.strictEqual(m.turntableZone(10, 0, sizes), "label");
  assert.strictEqual(m.turntableZone(-60, 0, sizes), "outside");
});

test("盤の場所：境目の値", () => {
  assert.strictEqual(m.turntableZone(-44, 0, sizes), "rim");    // 44 ちょうどは外周
  assert.strictEqual(m.turntableZone(-52, 0, sizes), "rim");    // 外周の一番外
  assert.strictEqual(m.turntableZone(-22, 0, sizes), "scrub");  // 22 ちょうどは溝
  assert.strictEqual(m.turntableZone(0, -30, sizes), "needle"); // 真上（真ん中）はニードルドロップ側
  assert.strictEqual(m.turntableZone(-0.01, -30, sizes), "scrub");
});

test("手で回す：1回転で secondsPerTurn 秒、逆回しで巻き戻し", () => {
  const perTurn = m.SETTINGS.scrub.secondsPerTurn;
  assertClose(perTurn, 1.8); // 33⅓回転：1周 1.8秒
  assertClose(m.scrubSeconds(360, perTurn, 1), 1.8);
  assertClose(m.scrubSeconds(-90, perTurn, 1), -0.45);
  assertClose(m.scrubSeconds(0, perTurn, 1), 0);
  assertClose(m.scrubSeconds(360, perTurn, 2), 3.6); // 効きの倍率
});

test("手で回す：動かした先は 0 秒〜曲の長さに収まる", () => {
  assert.strictEqual(m.clamp(1 + m.scrubSeconds(-720, 1.8, 1), 0, 200), 0);
  assert.strictEqual(m.clamp(199 + m.scrubSeconds(720, 1.8, 1), 0, 200), 200);
});

test("設定：手で回す効きは実機どおり（倍率 1）", () => {
  assert.strictEqual(m.SETTINGS.scrub.amount, 1);
});

// ===== レベルメーター =====
test("メーター：音量に応じて点くランプの数", () => {
  const segments = [-40, -20, -6, -0.1];
  assert.strictEqual(m.litSegments(-Infinity, segments), 0);
  assert.strictEqual(m.litSegments(-30, segments), 1);
  assert.strictEqual(m.litSegments(-6, segments), 3);
  assert.strictEqual(m.litSegments(0, segments), 4);
});

// ===== 設定の値 =====
test("設定：キーのナッジは ±2%、ピッチは 0.01% 刻み", () => {
  assert.strictEqual(m.SETTINGS.nudge.keyAmount, 0.02);
  assert.strictEqual(m.SETTINGS.pitch.step, 0.01);
  assert.strictEqual(m.SETTINGS.pitch.range, 8);
});

test("設定：メーターのランプの音量は、下から順に大きくなっている", () => {
  const segments = m.SETTINGS.meter.segmentsDb;
  for (let i = 1; i < segments.length; i += 1) {
    assert.ok(segments[i] > segments[i - 1], i + " 番目");
  }
});
