// 2ch ミキサーの音の流れ（Web Audio のノードをつなぐだけ。画面には触らない）
//
// ノード：Web Audio で音を通す部品。GainNode（音量の掛け算）、BiquadFilterNode（周波数で分ける）などがある
//
// チャンネル（A・B 同じ形）
//   入力 → GAIN → EQ（LOW / MID / HI の3帯域に分けて、それぞれの音量を変えて足し直す）→ ●pre
//   ●pre → チャンネルフェーダー → クロスフェーダー → MASTER バス
//   ●pre → CUE 送り（CUE ボタン ON で 1、OFF で 0）→ CUE バス   ※フェーダーより手前（プリフェーダー）
//   ●pre → チャンネルメーター
//
// MASTER バス → MASTER レベル → ●masterOut
// CUE バス ──────────────────→ ●cueOut
// ●cueOut・●masterOut → ヘッドホン部（MIXING / SPLIT）→ PHONES レベル → ●phonesOut
//
// ミキサーは masterOut と phonesOut の2本を出すだけ。スピーカーへの出口（ctx.destination）は
// output.js だけが扱う（将来、出力を2系統にするときは output.js だけを差し替える）。

// AudioParam（音量などの値）を、プツッと鳴らないよう少しずつ目標の値に近づける
// setTargetAtTime：今の値から目標の値へ、timeConstant 秒くらいでなめらかに近づける
function setParam(context, param, value, timeConstant) {
  param.setTargetAtTime(value, context.currentTime, timeConstant);
}

// フィルターを1つ作る（type："lowpass" ＝ 低い音だけ通す、"highpass" ＝ 高い音だけ通す）
// Q（境目の鋭さ）は 0.707 倍（√½）にする。バターワース特性（通す帯域が平らで、境目でなめらかに下がる）
// 注意：Web Audio の lowpass / highpass では、Q を「倍率」ではなく「dB」で指定する決まり。
// そのため 0.707 倍を dB に直した値（約 −3.01dB）を入れる（0.707 をそのまま入れると、境目が盛り上がる）
const BUTTERWORTH_Q_DB = gainToDb(Math.SQRT1_2);

function createFilter(context, type, frequency) {
  const filter = context.createBiquadFilter();
  filter.type = type;
  filter.frequency.value = frequency;
  filter.Q.value = BUTTERWORTH_Q_DB;
  return filter;
}

// 同じフィルターを2段重ねる（リンクウィッツ・ライリー型：境目で 2 つの帯域を足すと元に戻りやすい）
// 1段だと境目からの下がり方がゆるく、下げきっても音が残るため、2段にして急に下がるようにする
function createSteepFilter(context, type, frequency) {
  const first = createFilter(context, type, frequency);
  const second = createFilter(context, type, frequency);
  first.connect(second);
  return { input: first, output: second };
}

// ===== EQ（3バンドのアイソレーター） =====
// 入ってきた音を LOW / MID / HI の3つに分け、それぞれの音量を変えてから足し直す
function createEq(context, eqSettings) {
  const input = context.createGain();
  const output = context.createGain();

  // LOW：境目（lowMidFreq）より低い音
  const lowFilter = createSteepFilter(context, "lowpass", eqSettings.lowMidFreq);
  const lowGain = context.createGain();
  input.connect(lowFilter.input);
  lowFilter.output.connect(lowGain);
  lowGain.connect(output);

  // MID：lowMidFreq より高く、midHighFreq より低い音
  const midHighpass = createSteepFilter(context, "highpass", eqSettings.lowMidFreq);
  const midLowpass = createSteepFilter(context, "lowpass", eqSettings.midHighFreq);
  const midGain = context.createGain();
  input.connect(midHighpass.input);
  midHighpass.output.connect(midLowpass.input);
  midLowpass.output.connect(midGain);
  midGain.connect(output);

  // HI：midHighFreq より高い音
  const highFilter = createSteepFilter(context, "highpass", eqSettings.midHighFreq);
  const highGain = context.createGain();
  input.connect(highFilter.input);
  highFilter.output.connect(highGain);
  highGain.connect(output);

  return {
    input,
    output,
    // 帯域の名前（"hi" / "mid" / "low"）→ その帯域の音量のノード
    bands: { hi: highGain, mid: midGain, low: lowGain },
  };
}

// ===== チャンネル1本 =====
function createChannel(context, settings) {
  const timeConstant = settings.smoothing.timeConstant;

  const gain = context.createGain();         // GAIN
  const eq = createEq(context, settings.eq); // EQ
  const fader = context.createGain();        // チャンネルフェーダー
  const crossfader = context.createGain();   // クロスフェーダー（このチャンネル側の倍率）
  const cueSend = context.createGain();      // CUE 送り（プリフェーダー）
  const analyser = context.createAnalyser(); // チャンネルメーター用（音量を測るノード）

  cueSend.gain.value = 0; // 最初は CUE オフ
  analyser.fftSize = 1024;

  gain.connect(eq.input);
  // ●pre（EQ の出口）から3つに分ける
  eq.output.connect(fader);
  eq.output.connect(cueSend);
  eq.output.connect(analyser);
  fader.connect(crossfader);

  return {
    input: gain,              // デッキをここにつなぐ
    masterSend: crossfader,   // MASTER バスへ
    cueSend: cueSend,         // CUE バスへ
    analyser: analyser,

    // 以下は画面の操作から呼ぶ（倍率 0〜、または ON/OFF を受け取る）
    setGain(value) { setParam(context, gain.gain, value, timeConstant); },
    setEq(band, value) { setParam(context, eq.bands[band].gain, value, timeConstant); },
    setFader(value) { setParam(context, fader.gain, value, timeConstant); },
    setCrossfader(value) { setParam(context, crossfader.gain, value, timeConstant); },
    setCue(on) { setParam(context, cueSend.gain, on ? 1 : 0, settings.smoothing.switchTime); },
  };
}

// ===== ヘッドホン部（MIXING / SPLIT / PHONES レベル） =====
//
//   通常（SPLIT OFF）：cue × MIXING の CUE 側 ＋ master × MIXING の MASTER 側（ステレオのまま）
//   SPLIT ON        ：cue をモノラルにして左耳、master をモノラルにして右耳
//
// 2つの経路（通常・SPLIT）を両方作っておき、音量 1 と 0 を入れ替えて切り替える
function createPhones(context, cueOut, masterOut, settings) {
  const timeConstant = settings.smoothing.timeConstant;

  // --- 通常の経路 ---
  const mixCue = context.createGain();
  const mixMaster = context.createGain();
  const normalPath = context.createGain();
  cueOut.connect(mixCue);
  masterOut.connect(mixMaster);
  mixCue.connect(normalPath);
  mixMaster.connect(normalPath);

  // --- SPLIT の経路 ---
  // ChannelMerger：入力を左右のチャンネルとして1本のステレオにまとめるノード
  // 入力はそれぞれ1チャンネルとして扱われるので、ステレオを入れると (L + R) ÷ 2 のモノラルになる
  const merger = context.createChannelMerger(2);
  const splitPath = context.createGain();
  cueOut.connect(merger, 0, 0);    // 0 番の入力 → 左
  masterOut.connect(merger, 0, 1); // 1 番の入力 → 右
  merger.connect(splitPath);
  splitPath.gain.value = 0; // 最初は SPLIT オフ

  // --- PHONES レベル ---
  const level = context.createGain();
  normalPath.connect(level);
  splitPath.connect(level);

  return {
    output: level,
    // MIXING：CUE 側と MASTER 側の倍率を受け取る
    setMixing(cueGain, masterGain) {
      setParam(context, mixCue.gain, cueGain, timeConstant);
      setParam(context, mixMaster.gain, masterGain, timeConstant);
    },
    setSplit(on) {
      const switchTime = settings.smoothing.switchTime;
      setParam(context, normalPath.gain, on ? 0 : 1, switchTime);
      setParam(context, splitPath.gain, on ? 1 : 0, switchTime);
    },
    setLevel(value) { setParam(context, level.gain, value, timeConstant); },
  };
}

// ===== ミキサー全体 =====
function createMixer(context, settings) {
  const channels = {
    a: createChannel(context, settings),
    b: createChannel(context, settings),
  };

  // MASTER バスと CUE バスは、別々の GainNode（音を足し合わせる場所）
  const masterBus = context.createGain();
  const cueBus = context.createGain();
  for (const channel of Object.values(channels)) {
    channel.masterSend.connect(masterBus);
    channel.cueSend.connect(cueBus);
  }

  // MASTER レベル
  const masterLevel = context.createGain();
  masterBus.connect(masterLevel);

  // MASTER メーター（左右を別々に測る）
  // ChannelSplitter：ステレオを左右の2本に分けるノード
  const masterSplitter = context.createChannelSplitter(2);
  const masterAnalyserL = context.createAnalyser();
  const masterAnalyserR = context.createAnalyser();
  masterAnalyserL.fftSize = 1024;
  masterAnalyserR.fftSize = 1024;
  masterLevel.connect(masterSplitter);
  masterSplitter.connect(masterAnalyserL, 0);
  masterSplitter.connect(masterAnalyserR, 1);

  const phones = createPhones(context, cueBus, masterLevel, settings);

  return {
    channels,
    masterOut: masterLevel,     // MASTER の出口
    phonesOut: phones.output,   // PHONES の出口
    masterAnalysers: { l: masterAnalyserL, r: masterAnalyserR },
    phones,
    setMasterLevel(value) {
      setParam(context, masterLevel.gain, value, settings.smoothing.timeConstant);
    },
  };
}
