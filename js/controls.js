// つまみ（ノブ）とフェーダーの操作
//
// どちらも、中身は <input type="range">（ブラウザ標準のスライダー）。
// 値は input が持ち、変わったら "input" イベントを出す。音を変える側は、そのイベントだけを聞けばよい。
// こうしておくと、キーボード操作やスクリーンリーダーの読み上げもブラウザの仕組みのまま使える。

// input の値を書き換えて、"input" イベントを出す
// （JS で value を書き換えても、input イベントは自動では起きないため）
function setRangeValue(input, value) {
  const min = Number(input.min);
  const max = Number(input.max);
  const step = Number(input.step) || 0.01;
  // 刻みに丸めて、範囲に収める（0.1 + 0.2 = 0.30000000000000004 のような誤差を消す）
  const rounded = Math.round(value / step) * step;
  const clamped = Math.min(max, Math.max(min, Number(rounded.toFixed(4))));
  if (Number(input.value) === clamped) {
    return;
  }
  input.value = String(clamped);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

// キー操作を自分で決める（縦向きのスライダーは、キーとつまみの動く向きがブラウザによって違うため）
// keys：{ "ArrowUp": +0.05, ... } のように、キー → 増やす量。"min" / "max" は端へ移動
// Shift を押しているときは shiftKeys を使う（細かく動かす）
function handleRangeKeys(input, keys, shiftKeys) {
  input.addEventListener("keydown", (event) => {
    const table = event.shiftKey && shiftKeys ? shiftKeys : keys;
    const amount = table[event.key];
    if (amount === undefined) {
      return; // 決めていないキーは、ブラウザ標準の動きに任せる
    }
    event.preventDefault(); // 標準の動きを止める（二重に動かないように）

    if (amount === "min") {
      setRangeValue(input, Number(input.min));
    } else if (amount === "max") {
      setRangeValue(input, Number(input.max));
    } else {
      setRangeValue(input, Number(input.value) + amount);
    }
  });
}

// マウスホイールで値を動かす（上に回すと増える）
// amount：1目盛りで動かす量。Shift を押しているときは shiftAmount
function handleRangeWheel(input, target, amount, shiftAmount) {
  target.addEventListener("wheel", (event) => {
    event.preventDefault(); // 画面のスクロールを止める
    const size = event.shiftKey ? shiftAmount : amount;
    // Shift + ホイールで横スクロール扱いになるブラウザがあるので、deltaX も見る
    const delta = event.deltaY !== 0 ? event.deltaY : event.deltaX;
    setRangeValue(input, Number(input.value) + (delta < 0 ? size : -size));
  }, { passive: false }); // passive: false にしないと preventDefault が効かない
}

// ===== つまみ（ノブ） =====
// HTML の形：
//   <div class="knob">
//     <input type="range" class="knob-input visually-hidden" ...>  ← 値・キーボード・読み上げ
//     <div class="knob-dial" aria-hidden="true">...</div>          ← 見た目とマウス操作
//     <label class="knob-label">HI</label>
//   </div>
//
// マウス：上下にドラッグで回す（Shift で細かく）、ダブルクリックで初期値に戻す、ホイールでも回せる
// キーボード：↑→ で増やす、↓← で減らす（Shift で細かく）、PageUp / PageDown で大きく、Home / End で端
function setupKnob(input, knobSettings) {
  const dial = input.parentElement.querySelector(".knob-dial");
  const min = Number(input.min);
  const max = Number(input.max);
  const range = max - min;
  const isCentered = min < 0 && max > 0; // 真ん中が 0 のつまみ（GAIN・EQ）

  // 値に合わせて、つまみの向きを変える（左端 −135度 〜 右端 +135度）
  function render() {
    const ratio = (Number(input.value) - min) / range;
    dial.style.setProperty("--angle", (-135 + ratio * 270) + "deg");
  }

  // --- マウス（ポインター）でドラッグ ---
  let startY = 0;
  let startValue = 0;

  dial.addEventListener("pointerdown", (event) => {
    event.preventDefault();          // 文字の選択などを防ぐ
    input.focus();                   // キーボードでも続けて操作できるように
    dial.setPointerCapture(event.pointerId); // つまみの外に出ても、ドラッグを受け取り続ける
    startY = event.clientY;
    startValue = Number(input.value);
  });

  dial.addEventListener("pointermove", (event) => {
    if (!dial.hasPointerCapture(event.pointerId)) {
      return;
    }
    // 上へ動かすほど増える。Shift を押していると 5分の1 の細かさ
    const fineness = event.shiftKey ? 0.2 : 1;
    let value = startValue + ((startY - event.clientY) / knobSettings.dragPixels) * range * fineness;
    // 真ん中が 0 のつまみは、0 の近くで止まりやすくする（センタークリック）
    if (isCentered && Math.abs(value) < range * 0.015) {
      value = 0;
    }
    setRangeValue(input, value);
  });

  // ダブルクリックで初期値（HTML の value に書いた値）に戻す
  dial.addEventListener("dblclick", () => {
    setRangeValue(input, Number(input.defaultValue));
  });

  handleRangeWheel(input, dial, range / 40, range / 200);

  handleRangeKeys(input, {
    ArrowUp: range / 40, ArrowRight: range / 40,
    ArrowDown: -range / 40, ArrowLeft: -range / 40,
    PageUp: range / 8, PageDown: -range / 8,
    Home: "min", End: "max",
  }, {
    ArrowUp: range / 200, ArrowRight: range / 200,
    ArrowDown: -range / 200, ArrowLeft: -range / 200,
  });

  input.addEventListener("input", render);
  render();
}

// ===== チャンネルフェーダー（縦。上が最大） =====
// ↑ で上げる、↓ で下げる（Shift で細かく）、PageUp / PageDown で大きく、Home で一番下、End で一番上
function setupChannelFader(input) {
  handleRangeKeys(input, {
    ArrowUp: 0.05, ArrowRight: 0.05,
    ArrowDown: -0.05, ArrowLeft: -0.05,
    PageUp: 0.2, PageDown: -0.2,
    Home: "min", End: "max",
  }, {
    ArrowUp: 0.01, ArrowRight: 0.01,
    ArrowDown: -0.01, ArrowLeft: -0.01,
  });
  handleRangeWheel(input, input, 0.02, 0.005);
}

// ===== クロスフェーダー（横。左が A、右が B） =====
// ← → で動かす（Shift で細かく）、Home で A 側の端、End で B 側の端、ダブルクリックで真ん中
function setupCrossfader(input) {
  handleRangeKeys(input, {
    ArrowRight: 0.05, ArrowUp: 0.05,
    ArrowLeft: -0.05, ArrowDown: -0.05,
    PageUp: 0.25, PageDown: -0.25,
    Home: "min", End: "max",
  }, {
    ArrowRight: 0.01, ArrowUp: 0.01,
    ArrowLeft: -0.01, ArrowDown: -0.01,
  });
  input.addEventListener("dblclick", () => {
    setRangeValue(input, 0.5);
  });
}
