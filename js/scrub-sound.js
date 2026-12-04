// うねる音（盤を手で回している間に鳴らす音）
//
// 普段の再生は <audio> のまま。曲を読み込んだときに、同じ音源をメモリ上に展開（デコード）しておき、
// 盤を手で回している間だけ、AudioWorklet（音を1サンプルずつ自分で計算できる仕組み）で鳴らす。
//
// 手の「速さ」ではなく「位置」を受け取り、その位置をなめらかに追いかけながら音を読む。
// こうすると、速さは位置の変化から自然に決まり（逆に回せば逆再生）、位置が少しずつずれることもない。

// ===== AudioWorklet の中で動く部分 =====
// この関数の中身は、ページとは別の場所（オーディオ用のスレッド）で動く。
// 普通の関数として書いておき、読み込むときに文字列にして渡す（下の loadScrubModule）。
// そのため、この中からは外の変数や関数（SETTINGS、clamp など）は使えない。
function scrubProcessorSource() {
  class ScrubProcessor extends AudioWorkletProcessor {
    constructor() {
      super();
      this.channels = null;   // 展開した音（[左, 右] の Int16Array。メモリを減らすため 16bit の整数で持つ）
      this.length = 0;        // 音の長さ（サンプル数）
      this.mode = "off";      // "off"：鳴らさない / "hand"：手の位置を追いかける / "motor"：モーターで元の速さに戻す
      this.position = 0;      // 今読んでいる位置（サンプル単位。小数もあり）
      this.velocity = 0;      // 1サンプルごとに進む量（1 = ふつうの速さ、負 = 逆回転）

      // 手の位置（目標）。メッセージは画面の更新ごと（約 60回/秒）にしか来ないので、
      // 前の目標から新しい目標へ、直線でなめらかにつなぐ
      this.rampFrom = 0;
      this.rampTo = 0;
      this.rampLength = 1;
      this.rampDone = 1;
      this.samplesSinceTarget = 0;

      // モーター（離したあと、元の速さに戻す）
      this.motorRate = 1;
      this.motorStep = 0;
      this.motorReported = true;

      this.samplesSinceReport = 0; // 今の位置をページに知らせてからのサンプル数

      this.amp = 0;            // 速さに応じた音量（止まった盤からは音が出ないので、遅いほど小さく）
      this.dcLastIn = [0, 0];  // 直流（音の中心のずれ）を取り除くフィルターの、前のサンプル
      this.dcLastOut = [0, 0];

      this.config = {
        followTime: 0.03,
        velocitySmoothing: 0.01,
        silenceSpeed: 0.05,
        ampSmoothing: 0.005,
        dcCutHz: 10,
        maxRampTime: 0.05,
      };

      this.port.onmessage = (event) => this.handleMessage(event.data);
    }

    // 今の目標位置（直線でつないでいる途中の値）
    currentTarget() {
      return this.rampFrom + (this.rampTo - this.rampFrom) * (this.rampDone / this.rampLength);
    }

    handleMessage(message) {
      if (message.type === "config") {
        Object.assign(this.config, message.config);
      } else if (message.type === "load") {
        // モノラルの音は、左右に同じものを使う
        this.channels = [message.channels[0], message.channels[1] || message.channels[0]];
        this.length = this.channels[0].length;
        this.mode = "off";
      } else if (message.type === "unload") {
        this.channels = null;
        this.length = 0;
        this.mode = "off";
      } else if (message.type === "start") {
        // 押さえた瞬間：今の再生位置から、今の速さで読み始め、手の位置を追いかける
        // fromCurrent のとき（離したあと戻している途中に、押さえ直した）は、位置と速さを飛ばさずにそのまま続ける
        const continuing = message.fromCurrent && this.mode !== "off";
        if (!continuing) {
          this.position = message.position * sampleRate;
          this.velocity = message.rate;
          this.amp = Math.min(1, Math.abs(message.rate) / this.config.silenceSpeed);
          this.dcLastIn = [0, 0];
          this.dcLastOut = [0, 0];
        }
        this.rampFrom = message.target * sampleRate;
        this.rampTo = this.rampFrom;
        this.rampLength = 1;
        this.rampDone = 1;
        this.samplesSinceTarget = 0;
        this.mode = "hand";
      } else if (message.type === "target") {
        // 新しい手の位置。前のメッセージからの間隔をかけて、なめらかに移す
        const maxRamp = Math.round(this.config.maxRampTime * sampleRate);
        this.rampFrom = this.currentTarget();
        this.rampTo = message.position * sampleRate;
        this.rampLength = Math.min(maxRamp, Math.max(64, this.samplesSinceTarget));
        this.rampDone = 0;
        this.samplesSinceTarget = 0;
      } else if (message.type === "motor") {
        // 離したとき：spinUp 秒かけて、速さを rate へ直線で戻す
        this.mode = "motor";
        this.motorRate = message.rate;
        const steps = Math.max(1, Math.round(message.spinUp * sampleRate));
        this.motorStep = Math.abs(message.rate - this.velocity) / steps;
        this.motorReported = false;
      } else if (message.type === "rate") {
        this.motorRate = message.rate; // 戻している途中にピッチなどが変わったとき
      } else if (message.type === "stop") {
        this.mode = "off";
        this.amp = 0;
      }
    }

    // 位置 position の音を、前後のサンプルの間を直線で補う（線形補間）ことで読む。範囲の外は無音
    // 音は Int16（−32768〜32767 の整数）で持っているので、32768 で割って −1〜1 の大きさに戻す
    read(channel, position) {
      const index = Math.floor(position);
      if (index < 0 || index >= this.length - 1) {
        return 0;
      }
      const frac = position - index;
      return (channel[index] + (channel[index + 1] - channel[index]) * frac) / 32768;
    }

    process(inputs, outputs) {
      const out = outputs[0];
      const frames = out[0].length;
      if (this.mode === "off" || !this.channels) {
        for (const channel of out) {
          channel.fill(0);
        }
        return true; // true：このあとも動かし続ける
      }

      const c = this.config;
      const follow = 1 / (c.followTime * sampleRate);           // 目標との差のうち、1サンプルで縮める割合
      const smooth = 1 / (c.velocitySmoothing * sampleRate);    // 速さの変化をなめらかにする割合
      const ampSmooth = 1 / (c.ampSmoothing * sampleRate);
      const dcR = 1 - (2 * Math.PI * c.dcCutHz) / sampleRate;  // 直流を取り除くフィルターの係数

      for (let i = 0; i < frames; i += 1) {
        if (this.mode === "hand") {
          if (this.rampDone < this.rampLength) {
            this.rampDone += 1;
          }
          this.samplesSinceTarget += 1;
          // 目標に追いつくのに必要な速さへ、少しずつ近づける（急に変わると音がぶつ切りになるため）
          const wanted = (this.currentTarget() - this.position) * follow;
          this.velocity += (wanted - this.velocity) * smooth;
        } else {
          // モーター：決まった量ずつ速さを近づける。届いたら、その位置をページに知らせる
          if (this.velocity < this.motorRate) {
            this.velocity = Math.min(this.motorRate, this.velocity + this.motorStep);
          } else if (this.velocity > this.motorRate) {
            this.velocity = Math.max(this.motorRate, this.velocity - this.motorStep);
          }
          if (!this.motorReported && this.velocity === this.motorRate) {
            this.motorReported = true;
            this.port.postMessage({ type: "motor-done", position: this.position / sampleRate });
          }
        }

        // 位置を進める（曲の範囲の中に収める）
        this.position = Math.min(Math.max(this.position + this.velocity, 0), Math.max(this.length - 1, 0));

        // 速さが silenceSpeed より遅いほど、音を小さくする
        const wantedAmp = Math.min(1, Math.abs(this.velocity) / c.silenceSpeed);
        this.amp += (wantedAmp - this.amp) * ampSmooth;

        for (let ch = 0; ch < out.length; ch += 1) {
          const input = this.read(this.channels[Math.min(ch, 1)], this.position) * this.amp;
          // 直流カット：ごく低い音（dcCutHz 以下）を取り除き、音の中心を 0 に保つ
          const output = input - this.dcLastIn[ch] + dcR * this.dcLastOut[ch];
          this.dcLastIn[ch] = input;
          this.dcLastOut[ch] = output;
          out[ch][i] = output;
        }
      }

      // 今読んでいる位置を、約 20ms ごとにページへ知らせる（押さえ直したときに、その位置から続けるため）
      this.samplesSinceReport += frames;
      if (this.samplesSinceReport >= sampleRate * 0.02) {
        this.samplesSinceReport = 0;
        this.port.postMessage({ type: "position", position: this.position / sampleRate });
      }
      return true;
    }
  }

  registerProcessor("scrub-processor", ScrubProcessor);
}

// ===== ページ側の部分 =====

// 展開した音（Float32。−1〜1 の小数、1サンプル4バイト）を、Int16（−32768〜32767 の整数、2バイト）に変換する
// メモリが半分になる。16bit は CD と同じ細かさなので、耳で分かる差はない
// −1〜1 を超える値（MP3 などでまれに出る）は、端の値に切りそろえる
function floatToInt16(data) {
  const result = new Int16Array(data.length);
  for (let i = 0; i < data.length; i += 1) {
    const value = Math.max(-1, Math.min(1, data[i]));
    // +1 は 32767 まで（Int16 の最大）。−1 は −32768
    result[i] = Math.round(value < 0 ? value * 32768 : value * 32767);
  }
  return result;
}

// Worklet の読み込みは、AudioContext ごとに1回だけ（2台のデッキで共有する）
const scrubModuleLoads = new WeakMap();

function loadScrubModule(context) {
  if (!scrubModuleLoads.has(context)) {
    // 上の関数を文字列にして、data: URL（URL の中にコードを直接書く形）で読み込む。
    // index.html をダブルクリックで開いた場合（file://）でも読み込めるのは、この形だけだったため
    const code = "(" + scrubProcessorSource.toString() + ")();";
    const url = "data:text/javascript;charset=utf-8," + encodeURIComponent(code);
    scrubModuleLoads.set(context, context.audioWorklet.addModule(url));
  }
  return scrubModuleLoads.get(context);
}

// 音量をなめらかに変える（seconds 秒かけて value まで直線で）。急に変えると「プツッ」と鳴るため
function rampGain(context, gain, value, seconds) {
  const now = context.currentTime;
  gain.cancelScheduledValues(now);
  gain.setValueAtTime(gain.value, now);
  gain.linearRampToValueAtTime(value, now + seconds);
}

// うねる音を使えない理由（使えるときは null）
// マウスやトラックパッドなど、細かく指せる入力機器が1つでもあればオン（any-pointer: fine）
// 1つもない端末（スマホ・タブレットなど）では、メモリと処理の重さを避けるため、初期設定では使わない
function scrubSoundOffReason(context, soundSettings) {
  if (!context.audioWorklet) {
    return "このブラウザは AudioWorklet に対応していないため";
  }
  const hasFinePointer = window.matchMedia("(any-pointer: fine)").matches;
  if (!hasFinePointer && !soundSettings.onTouchDevices) {
    return "タッチ端末のため";
  }
  return null;
}

// 判定に使った入力機器の情報を、確認用の文字にする（コンソールに出す）
//   pointer      … 主な入力機器（fine：マウスなど細かく指せる / coarse：指など粗い / none：なし）
//   any-pointer  … つながっている入力機器のどれか（複数当てはまることがある）
//   hover        … 主な入力機器でカーソルを乗せられるか
//   maxTouchPoints … 同時にタッチできる点の数（タッチ画面がなければ 0）
function pointerInfoText() {
  const matching = (feature, values) =>
    values.filter((value) => window.matchMedia("(" + feature + ": " + value + ")").matches).join("+") || "なし";
  return "pointer=" + matching("pointer", ["fine", "coarse", "none"]) +
    ", any-pointer=" + matching("any-pointer", ["fine", "coarse", "none"]) +
    ", hover=" + matching("hover", ["hover", "none"]) +
    ", any-hover=" + matching("any-hover", ["hover", "none"]) +
    ", maxTouchPoints=" + navigator.maxTouchPoints;
}

// デッキ1台ぶんのうねる音
// 戻り値の output（音量の部品）を、デッキの出口につなぐ
// onStatus(text, error)：状態が変わるたびに呼ばれる（画面とコンソールに出すため）。error は失敗したときだけ
function createScrubSound(context, settings, onStatus) {
  const soundSettings = settings.scrubSound;
  const offReason = scrubSoundOffReason(context, soundSettings);
  const enabled = offReason === null;
  const output = context.createGain();
  output.gain.value = 0;  // ふだんは無音

  let node = null;         // AudioWorkletNode（読み込みが終わるまでは null）
  let workletError = null; // Worklet の読み込みに失敗したときのエラー
  let loaded = false;      // 今の曲の展開が終わり、鳴らせる状態か
  let loadNumber = 0;      // 展開の通し番号（展開中に次の曲が来たら、古いほうを捨てる）
  let onMotorDone = null;  // モーターが元の速さに戻ったときに呼ぶ関数
  let lastPosition = 0;    // Worklet が最後に知らせてきた、読んでいる位置（秒）

  // 状態を知らせる
  function status(text, error) {
    if (onStatus) {
      onStatus(text, error);
    }
  }

  // 曲を読み込む前の状態（使えないときは、その理由）
  function idleStatus() {
    if (!enabled) {
      status("オフ（" + offReason + "）");
    } else if (workletError) {
      status("オフ（Worklet を読み込めませんでした）", workletError);
    } else {
      status("—");
    }
  }

  const ready = enabled ? setup() : Promise.resolve();
  idleStatus();

  async function setup() {
    try {
      await loadScrubModule(context);
      node = new AudioWorkletNode(context, "scrub-processor", { numberOfInputs: 0, outputChannelCount: [2] });
      node.port.postMessage({
        type: "config",
        config: {
          followTime: soundSettings.followTime,
          velocitySmoothing: soundSettings.velocitySmoothing,
          silenceSpeed: soundSettings.silenceSpeed,
          ampSmoothing: soundSettings.ampSmoothing,
          dcCutHz: soundSettings.dcCutHz,
          maxRampTime: soundSettings.maxRampTime,
        },
      });
      node.port.onmessage = (event) => {
        if (event.data.type === "position") {
          lastPosition = event.data.position;
        } else if (event.data.type === "motor-done" && onMotorDone) {
          lastPosition = event.data.position;
          const callback = onMotorDone;
          onMotorDone = null;
          callback(event.data.position);
        }
      };
      node.connect(output);
    } catch (error) {
      node = null; // 使えない環境では、無音のまま（手で回す操作そのものは動く）
      workletError = error;
      idleStatus();
    }
  }

  function send(message, transfer) {
    if (node) {
      node.port.postMessage(message, transfer || []);
    }
  }

  return {
    output,

    // 今の曲で鳴らせるか
    isReady() {
      return loaded && node !== null;
    },

    // 曲を展開して Worklet に渡す。曲が長すぎるとき・使えないときは何もしない（無音のまま）
    async prepare(source, duration) {
      loadNumber += 1;
      const myNumber = loadNumber;
      loaded = false;
      send({ type: "unload" });
      if (!enabled) {
        idleStatus();
        return;
      }
      if (!(duration <= soundSettings.maxSeconds)) {
        status("オフ（曲が " + Math.round(soundSettings.maxSeconds / 60) + "分より長いため）");
        return;
      }
      status("展開中…");
      const startTime = performance.now();
      try {
        await ready;
        if (!node) {
          idleStatus(); // Worklet を読み込めなかった
          return;
        }
        const arrayBuffer = await source.arrayBuffer();
        const buffer = await context.decodeAudioData(arrayBuffer);
        if (myNumber !== loadNumber || !node) {
          return; // 展開している間に、別の曲が読み込まれた
        }
        // 各チャンネルを Int16 に変換する（ブラウザの展開機能は必ず Float32 で返すので、ここで変換する）
        const channels = [];
        for (let ch = 0; ch < Math.min(buffer.numberOfChannels, 2); ch += 1) {
          channels.push(floatToInt16(buffer.getChannelData(ch)));
        }
        // 変換したデータそのものを Worklet へ引き渡す（transfer。コピーしないのでメモリが増えない）。
        // できないブラウザでは、コピーして渡す
        try {
          send({ type: "load", channels }, channels.map((data) => data.buffer));
        } catch (error) {
          send({ type: "load", channels });
        }
        loaded = true;
        // 使ったメモリの目安：サンプル数 × チャンネル数 × 2バイト（Int16）
        // Float32 の展開結果（buffer）は、この関数を抜けたあとブラウザが片付ける
        const megabytes = (buffer.length * channels.length * 2) / 1000000; // 1MB = 100万バイト（README の表と同じ）
        const seconds = (performance.now() - startTime) / 1000;
        status("準備OK（展開 " + seconds.toFixed(1) + " 秒、約 " + Math.round(megabytes) + "MB）");
      } catch (error) {
        if (myNumber !== loadNumber) {
          return;
        }
        loaded = false; // 展開に失敗（メモリ不足など）。無音のまま
        status("オフ（展開に失敗しました）", error);
      }
    },

    // 曲を捨てる（次の曲を読み込むとき）
    unload() {
      loadNumber += 1;
      loaded = false;
      onMotorDone = null;
      idleStatus();
      send({ type: "unload" });
      rampGain(context, output.gain, 0, soundSettings.pressFade);
    },

    // 押さえた瞬間：position（秒）から速さ rate で鳴らし始め、target（秒）を追いかける
    // fromCurrent が true なら、鳴らしている途中の位置と速さをそのまま続ける（位置を飛ばさない）
    start(position, rate, target, fromCurrent) {
      onMotorDone = null;
      send({ type: "start", position, rate, target, fromCurrent: Boolean(fromCurrent) });
    },

    // Worklet が今読んでいる位置（秒。約 20ms ごとに更新）
    currentPosition() {
      return lastPosition;
    },

    // 手の位置（秒）
    setTarget(position) {
      send({ type: "target", position });
    },

    // 離したとき：spinUp 秒かけて速さを rate に戻し、戻りきったら done（その位置の秒数）を呼ぶ
    motor(rate, spinUp, done) {
      onMotorDone = done;
      send({ type: "motor", rate, spinUp });
    },

    // 戻している途中に速さ（ピッチなど）が変わったとき
    setRate(rate) {
      send({ type: "rate", rate });
    },

    // 鳴らすのをやめる（音量はその前に 0 にしておく）
    stop() {
      onMotorDone = null;
      send({ type: "stop" });
    },
  };
}
