// TEST PRESSING MIX：全体をつなぐ
//   デッキ A / B → ミキサー（チャンネル A / B → MASTER・CUE）→ 出力（PHONES / MASTER の切替）
// 音源はブラウザ内だけで処理し、外部には一切送信しない。

// ===== 音の本体 =====
// AudioContext：Web Audio の本体。ノードはすべてこれから作る
// ブラウザの決まりで、最初はクリックなどの操作があるまで止まっている（下で resume する）
const context = new AudioContext();

const mixer = createMixer(context, SETTINGS);
const output = createOutput(context, { master: mixer.masterOut, phones: mixer.phonesOut }, SETTINGS);

// デッキを作って、ミキサーのチャンネルにつなぐ
const decks = {
  a: createDeck(document.querySelector('[data-deck="a"]'), context, SETTINGS),
  b: createDeck(document.querySelector('[data-deck="b"]'), context, SETTINGS),
};
decks.a.output.connect(mixer.channels.a.input);
decks.b.output.connect(mixer.channels.b.input);

// 最初にどこかを操作したときに、音の本体を動かす
function resumeAudio() {
  if (context.state === "suspended") {
    context.resume();
  }
}
document.addEventListener("pointerdown", resumeAudio, true);
document.addEventListener("keydown", resumeAudio, true);

// ===== ドロップの保険 =====
// デッキの外にファイルを落としたときに、ブラウザがファイルを開いて画面が切り替わるのを防ぐ
window.addEventListener("dragover", (event) => event.preventDefault());
window.addEventListener("drop", (event) => event.preventDefault());

// ===== 画面の操作 → ミキサー =====
// つまみ・フェーダーの input を探して、値が変わったら apply(値) を呼ぶ。最初の値もすぐ反映する
// describe(値) は読み上げ用の文字（aria-valuetext）を返す
function bindRange(selector, apply, describe) {
  const input = document.querySelector(selector);
  function update() {
    const value = Number(input.value);
    apply(value);
    input.setAttribute("aria-valuetext", describe(value));
  }
  input.addEventListener("input", update);
  update();
  return input;
}

// 位置（0〜1）を "75%" のような文字にする（レベル系の読み上げ用）
function formatPosition(value) {
  return Math.round(value * 100) + "%";
}

// --- チャンネル A / B ---
for (const name of ["a", "b"]) {
  const channel = mixer.channels[name];

  bindRange("#gain-" + name,
    (value) => channel.setGain(dbToGain(gainKnobToDb(value, SETTINGS.gain))),
    (value) => formatDb(gainKnobToDb(value, SETTINGS.gain)));

  for (const band of ["hi", "mid", "low"]) {
    bindRange("#" + band + "-" + name,
      (value) => channel.setEq(band, dbToGain(eqKnobToDb(value, SETTINGS.eq))),
      (value) => formatDb(eqKnobToDb(value, SETTINGS.eq)));
  }

  const fader = bindRange("#fader-" + name,
    (value) => channel.setFader(faderToGain(value, SETTINGS.fader.curve)),
    formatPosition);
  setupChannelFader(fader);

  // CUE ボタン（押すたびに ON / OFF。aria-pressed で読み上げにも状態を伝える）
  const cueButton = document.querySelector("#cue-" + name);
  cueButton.addEventListener("click", () => {
    const on = cueButton.getAttribute("aria-pressed") !== "true";
    cueButton.setAttribute("aria-pressed", String(on));
    channel.setCue(on);
  });
}

// --- クロスフェーダー ---
const crossfader = bindRange("#crossfader",
  (value) => {
    const gains = crossfaderGains(value);
    mixer.channels.a.setCrossfader(gains.a);
    mixer.channels.b.setCrossfader(gains.b);
  },
  (value) => {
    if (Math.abs(value - 0.5) < 0.005) {
      return "中央";
    }
    return value < 0.5 ? "A 寄り " + formatPosition(1 - value * 2) : "B 寄り " + formatPosition(value * 2 - 1);
  });
setupCrossfader(crossfader);

// --- MASTER ---
bindRange("#master-level",
  (value) => mixer.setMasterLevel(faderToGain(value, SETTINGS.fader.curve)),
  formatPosition);

// --- ヘッドホン部 ---
bindRange("#phones-mixing",
  (value) => {
    const gains = mixingGains(value);
    mixer.phones.setMixing(gains.cue, gains.master);
  },
  (value) => "CUE " + formatPosition(1 - value) + "、MASTER " + formatPosition(value));

bindRange("#phones-level",
  (value) => mixer.phones.setLevel(faderToGain(value, SETTINGS.fader.curve)),
  formatPosition);

const splitButton = document.querySelector("#phones-split");
splitButton.addEventListener("click", () => {
  const on = splitButton.getAttribute("aria-pressed") !== "true";
  splitButton.setAttribute("aria-pressed", String(on));
  mixer.phones.setSplit(on);
});

// --- OUTPUT（PHONES / MASTER のどちらを PC の出力に出すか） ---
const outputRadios = document.querySelectorAll('input[name="output"]');
function updateOutput() {
  output.select(document.querySelector('input[name="output"]:checked').value);
}
outputRadios.forEach((radio) => radio.addEventListener("change", updateOutput));
updateOutput();

// つまみの見た目とマウス操作を付ける（bindRange のあとに呼ぶ。どちらも同じ input を見る）
document.querySelectorAll(".knob-input").forEach((input) => setupKnob(input, SETTINGS.knob));

// ===== レベルメーター =====
const meters = [
  createMeter(document.querySelector("#meter-a"), [mixer.channels.a.analyser], SETTINGS.meter),
  createMeter(document.querySelector("#meter-b"), [mixer.channels.b.analyser], SETTINGS.meter),
  createMeter(document.querySelector("#meter-master"), [mixer.masterAnalysers.l, mixer.masterAnalysers.r], SETTINGS.meter),
];

// 毎フレーム、全部のメーターを更新する
let lastMeterTime = null;
function updateMeters(time) {
  const elapsedSeconds = lastMeterTime === null ? 0 : (time - lastMeterTime) / 1000;
  lastMeterTime = time;
  meters.forEach((meter) => meter.update(elapsedSeconds));
  requestAnimationFrame(updateMeters);
}
requestAnimationFrame(updateMeters);
