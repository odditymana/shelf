// 計算だけの関数（画面や音のノードには触らない）
// Node.js のテスト（tests/mix-math.test.js）からも読み込んで確かめる。
// 数値の設定は引数で受け取り、SETTINGS を直接は読まない（テストで好きな値を渡せるようにするため）。

// ===== dB（デシベル）と倍率 =====
// dB：音量の比を対数で表した単位。+6dB でおよそ2倍、−6dB でおよそ半分
// 倍率 = 10 の (dB ÷ 20) 乗。−∞dB は 0 倍（無音）
function dbToGain(db) {
  if (db === -Infinity) {
    return 0;
  }
  return Math.pow(10, db / 20);
}

// 倍率 → dB（0 倍は −∞dB）
function gainToDb(gain) {
  if (gain <= 0) {
    return -Infinity;
  }
  return 20 * Math.log10(gain);
}

// 値を min〜max の範囲に収める
function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

// ===== GAIN つまみ =====
// つまみの値（−1〜+1）→ dB。左半分は 0〜minDb、右半分は 0〜maxDb に比例させる
function gainKnobToDb(value, gainSettings) {
  if (value < 0) {
    return -value * gainSettings.minDb;
  }
  return value * gainSettings.maxDb;
}

// ===== EQ つまみ =====
// つまみの値（−1〜+1）→ dB。真ん中が 0dB
// 左半分は 0〜maxCutDb、右半分は 0〜maxBoostDb に比例させる
// killAtMin が true なら、左端まで回しきったときだけ −∞dB（完全に消す）
function eqKnobToDb(value, eqSettings) {
  if (value <= -1 && eqSettings.killAtMin) {
    return -Infinity;
  }
  if (value < 0) {
    return -value * eqSettings.maxCutDb; // value が −1 に近いほど maxCutDb に近づく
  }
  return value * eqSettings.maxBoostDb;
}

// ===== フェーダー・レベルつまみ =====
// 位置（0〜1）→ 倍率。curve 乗にする（2 なら位置 0.5 で 0.25 倍 ≒ −12dB）
function faderToGain(position, curve) {
  return Math.pow(clamp(position, 0, 1), curve);
}

// ===== クロスフェーダー =====
// 位置（0 = A 側の端、1 = B 側の端）→ A と B の倍率
// 真ん中で両方 0.707 倍（−3dB）になるカーブ（constant power：2曲を足したときの音の大きさが、
// クロスフェーダーのどの位置でもほぼ同じに聞こえる）
function crossfaderGains(position) {
  const x = clamp(position, 0, 1);
  return {
    a: Math.cos(x * Math.PI / 2),
    b: Math.sin(x * Math.PI / 2),
  };
}

// ===== ヘッドホンの MIXING つまみ =====
// 位置（0 = CUE だけ、1 = MASTER だけ）→ CUE と MASTER の倍率（クロスフェーダーと同じカーブ）
function mixingGains(position) {
  const gains = crossfaderGains(position);
  return { cue: gains.a, master: gains.b };
}

// ===== ピッチ =====
// ピッチ（%）→ 再生速度の倍率。例：+1.5% → 1.015
function pitchToRate(pitch) {
  return 1 + pitch / 100;
}

// ===== 回転数（33 / 45 / スクリュー） =====
// 回転数ごとの基準速度（33回転を 1.0 とする。TEST PRESSING と同じ値）
// 33回転は正確には 33⅓回転（= 100 / 3）。耳で調整する値ではなく決まった比率なので、ここに置く
const SPEED_MODES = {
  "33": 1,
  "45": 45 / (100 / 3),    // 45回転：約1.35倍
  "screw": (100 / 3) / 45, // スクリュー（45回転の盤を33回転で再生）：約0.74倍
};

// デッキの再生速度 = 回転数の倍率 ×（1 + ピッチ% ÷ 100）× ナッジの倍率
// 掛け算なので、どれかを変えてもほかの2つは打ち消されない
// （ナッジをやめて倍率が 1 に戻れば、「回転数 × ピッチ」の速さに正確に戻る）
function deckRate(mode, pitch, nudge) {
  return SPEED_MODES[mode] * pitchToRate(pitch) * nudge;
}

// ピッチを "+1.50%" の形にする（0 のときは "0.00%"）
function formatPitch(pitch) {
  const fixed = pitch.toFixed(2);
  if (fixed === "0.00" || fixed === "-0.00") {
    return "0.00%";
  }
  const sign = pitch > 0 ? "+" : "−"; // マイナスは、ハイフンより見やすい全角の「−」を使う
  return sign + Math.abs(pitch).toFixed(2) + "%";
}

// dB を読み上げ・表示用の文字にする（例："+3.0dB"、"−∞dB"）
function formatDb(db) {
  if (db === -Infinity) {
    return "−∞dB";
  }
  const fixed = db.toFixed(1);
  if (fixed === "0.0" || fixed === "-0.0") {
    return "0.0dB";
  }
  return (db > 0 ? "+" : "−") + Math.abs(db).toFixed(1) + "dB";
}

// ===== ナッジ =====
// プラッター外周を回す速さ（度/秒。時計回りが＋）→ 速度の倍率
// 例：sensitivity 0.0002、180度/秒 → 1.036（+3.6%）。±max を超えない
function dragNudgeFactor(degreesPerSecond, sensitivity, max) {
  return 1 + clamp(degreesPerSecond * sensitivity, -max, max);
}

// 2つの角度（ラジアン）の差を、−π〜+π の範囲で返す
// （例えば 179度 → −179度 に動いたとき、−358度ではなく +2度と数えるため）
function angleDifference(from, to) {
  let diff = to - from;
  while (diff > Math.PI) {
    diff -= 2 * Math.PI;
  }
  while (diff < -Math.PI) {
    diff += 2 * Math.PI;
  }
  return diff;
}

// ===== 盤の上の場所 =====
// 台座の中心からの位置（x：右が＋、y：下が＋。台座の直径 = 100 の単位）から、その場所の役割を返す
//   "rim"    … プラッター外周（ナッジ）
//   "scrub"  … 溝の左半分（手で回して巻き戻し・早送り）
//   "needle" … 溝の右半分（ニードルドロップ。アームのある側）
//   "label"  … ラベル（何もしない）
//   "outside"… 台座の外
// sizes：{ rimInner, rimOuter, grooveInner, grooveOuter }（それぞれ中心からの距離）
function turntableZone(x, y, sizes) {
  const radius = Math.hypot(x, y);
  // 外周を先に見る（溝の一番外側と外周の内側が同じ 44 なので、ちょうど 44 は外周として扱う）
  if (radius >= sizes.rimInner && radius <= sizes.rimOuter) {
    return "rim";
  }
  if (radius > sizes.grooveOuter) {
    return "outside";
  }
  if (radius < sizes.grooveInner) {
    return "label";
  }
  // 中心より左なら手で回す場所、右（ちょうど真ん中を含む）ならニードルドロップ
  return x < 0 ? "scrub" : "needle";
}

// 盤を回した角度（度。時計回りが＋）→ 再生位置を動かす秒数（＋で早送り、−で巻き戻し）
// 例：secondsPerTurn 1.8、amount 1 なら、1回転（360度）で 1.8秒
function scrubSeconds(degrees, secondsPerTurn, amount) {
  return (degrees / 360) * secondsPerTurn * amount;
}

// ===== レベルメーター =====
// 音量（dBFS）→ 点くランプの数。segmentsDb は各ランプが点く音量（下から順）
function litSegments(db, segmentsDb) {
  let count = 0;
  for (const threshold of segmentsDb) {
    if (db >= threshold) {
      count += 1;
    }
  }
  return count;
}
