// デッキ（ターンテーブル）1台ぶん
// TEST PRESSING の main.js をもとに、2台作れるよう「関数を呼ぶたびに1台できる」形にまとめ直したもの。
// 音源はブラウザ内だけで扱い、外部には一切送信しない。
//
// root：デッキの HTML（<section class="deck">）。部品は id ではなく class で、この中から探す
// 戻り値の output を、ミキサーのチャンネルの入口につなぐ

// 音声ファイルとして受け付ける拡張子の一覧（m4a は AAC・ALAC、oga は Ogg の音声）
const AUDIO_EXTENSIONS = ["mp3", "wav", "flac", "aiff", "aif", "aifc", "m4a", "ogg", "oga"];

// WAV に変換してから再生する拡張子（AIFF・AIFF-C）
const AIFF_EXTENSIONS = ["aiff", "aif", "aifc"];

// トーンアームの角度（度）。27.4 で針先が一番外側の溝（中心から 44）、45.5 で一番内側の溝（中心から 22）
// （台座の直径を 100 とした SVG の座標で計算した値。TEST PRESSING と同じ）
const TONEARM_START_ANGLE = 27.4;
const TONEARM_END_ANGLE = 45.5;

// 針を落とせる範囲（中心からの距離。台座の直径を 100 とした値）
const GROOVE_OUTER_RADIUS = 44; // 一番外側の溝（曲の始め）
const GROOVE_INNER_RADIUS = 22; // 一番内側の溝（曲の終わり）

// OS の「動きを減らす」設定（prefers-reduced-motion）
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

// ファイル名の拡張子（最後の "." より後ろ）を小文字で返す
function getExtension(file) {
  return file.name.split(".").pop().toLowerCase();
}

// 音声ファイルかどうかを判定する
// 種類名（file.type）が audio/ で始まる、または拡張子が一覧にあれば受け付ける
// （種類名が空だったり、.ogg が "video/ogg" になったりするブラウザがあるため両方見る）
function isAudioFile(file) {
  return file.type.startsWith("audio/") || AUDIO_EXTENSIONS.includes(getExtension(file));
}

// 秒を "1:23" の形にする（曲の長さが分からないうちは 0 として扱う）
function formatTime(seconds) {
  if (!Number.isFinite(seconds)) {
    seconds = 0;
  }
  const minutes = Math.floor(seconds / 60);
  const restSeconds = Math.floor(seconds % 60);
  return minutes + ":" + String(restSeconds).padStart(2, "0");
}

// 秒を、読み上げ用に "1分23秒" の形にする
function formatTimeForSpeech(seconds) {
  if (!Number.isFinite(seconds)) {
    seconds = 0;
  }
  return Math.floor(seconds / 60) + "分" + Math.floor(seconds % 60) + "秒";
}

function createDeck(root, context, settings) {
  // ===== 画面の部品を取得（このデッキの中だけを探す） =====
  const audio = root.querySelector(".deck-audio");
  const fileInput = root.querySelector(".file-input");
  const fileName = root.querySelector(".file-name");
  const playButton = root.querySelector(".play-button");
  const message = root.querySelector(".message");
  const pitchSlider = root.querySelector(".pitch-slider");
  const pitchValue = root.querySelector(".pitch-value");
  const pitchResetButton = root.querySelector(".pitch-reset");
  const seekBar = root.querySelector(".seek-bar");
  const currentTimeText = root.querySelector(".current-time");
  const durationText = root.querySelector(".duration");
  const tonearmArm = root.querySelector(".tonearm-arm");
  const turntable = root.querySelector(".turntable");
  const record = root.querySelector(".record");
  const speedModeRadios = root.querySelectorAll(".mode input[type='radio']");

  // ===== 音の通り道 =====
  // <audio> ─▶ mediaGain ─┐
  //                       ├─▶ output（デッキの出口。ミキサーのチャンネルの GAIN につなぐ）
  // うねる音 ─────────────┘
  // <audio> の音を Web Audio に取り込む入口。これを作ると、<audio> の音は直接スピーカーには出ず、ミキサーを通るようになる
  const mediaSource = context.createMediaElementSource(audio);
  const mediaGain = context.createGain(); // <audio> の音量（うねる音と入れ替えるときに、なめらかに上げ下げする）
  const output = context.createGain();
  mediaSource.connect(mediaGain);
  mediaGain.connect(output);

  // 盤を手で回している間の「うねる音」（中身は scrub-sound.js）
  // 状態（展開中・準備OK・オフの理由）は、画面の小さな表示とコンソールに出す
  const deckName = root.querySelector(".deck-title").textContent; // "DECK A" など
  const scrubStatus = root.querySelector(".scrub-status");
  scrubStatus.hidden = !settings.scrubSound.showStatus;

  function showScrubStatus(text, error) {
    scrubStatus.textContent = "うねる音：" + text;
    // 判定に使った入力機器の情報も一緒に出す（原因の確認用）
    const line = "[SHELF] " + deckName + " うねる音：" + text + "（判定：" + pointerInfoText() + "）";
    if (error) {
      console.warn(line, error); // 失敗したときは、ブラウザが返したエラーの中身も出す（黄色い行）
    } else {
      console.info(line);
    }
  }

  const scrubSound = createScrubSound(context, settings, showScrubStatus);
  scrubSound.output.connect(output);
  const soundSettings = settings.scrubSound;
  let currentSource = null; // 今の曲の音源（展開するときに使う）
  // 離したあと、うねる音から <audio> へ戻している途中か（速さの計算からも使うので、ここで宣言する）
  let isHandingOver = false;
  let handoverSession = 0;  // 戻す処理の通し番号（取りやめたら増やし、古い処理を無視する）

  // ===== ファイル読み込み =====
  let currentUrl = null;     // 今の曲のURL（次の曲を読み込むときに解放する）
  let latestLoadNumber = 0;  // 読み込みの通し番号（AIFF の変換中に次の曲が来たら、古いほうを捨てる）

  async function loadFile(file) {
    latestLoadNumber += 1;
    const loadNumber = latestLoadNumber;

    if (!isAudioFile(file)) {
      fileName.textContent = "音声ファイルを選んでください（" + file.name + " は読み込めません）";
      return;
    }

    // audio に渡すもの。ふつうは選ばれたファイルそのもの
    let source = file;

    // AIFF は、ブラウザ内で WAV に変換してから渡す（変換の中身は aiff-to-wav.js）
    if (AIFF_EXTENSIONS.includes(getExtension(file))) {
      fileName.textContent = file.name + "（WAV に変換中…）";
      try {
        const arrayBuffer = await file.arrayBuffer();
        if (loadNumber !== latestLoadNumber) {
          return; // 待っている間に別のファイルが読み込まれていたら、この結果は捨てる
        }
        source = aiffToWav(arrayBuffer);
      } catch (error) {
        if (loadNumber !== latestLoadNumber) {
          return;
        }
        audio.pause();
        fileName.textContent = file.name;
        message.textContent = error.message;
        playButton.disabled = true;
        setSeekEnabled(false);
        return;
      }
    }

    // 前の曲のうねる音を片付け、<audio> の音量を元に戻す
    cancelHandover();
    scrubSound.unload();
    rampGain(context, mediaGain.gain, 1, soundSettings.pressFade);
    currentSource = source;

    // 前の曲のURLを解放する（メモリの後片付け）
    if (currentUrl) {
      URL.revokeObjectURL(currentUrl);
    }

    // 手元のファイルに、このブラウザの中だけで使えるURLを付けて audio に渡す（アップロードではない）
    currentUrl = URL.createObjectURL(source);
    audio.src = currentUrl;
    resetPosition();

    fileName.textContent = file.name;
    fileName.title = file.name; // 長くて省略されたときも、マウスを乗せれば全部読める
    message.textContent = "";
    playButton.disabled = false;
  }

  fileInput.addEventListener("change", () => {
    const file = fileInput.files[0];
    if (file) {
      loadFile(file);
    }
    fileInput.value = ""; // 同じファイルを選び直しても change が起きるようにする
  });

  // ===== ドラッグ＆ドロップ（このデッキの上に落としたら、このデッキに読み込む） =====
  // dragenter・dragleave は中の部品の上を通るたびに起きるので、「入った回数 − 出た回数」を数える
  let dragDepth = 0;

  function isFileDrag(event) {
    return event.dataTransfer.types.includes("Files");
  }

  root.addEventListener("dragenter", (event) => {
    if (!isFileDrag(event)) {
      return;
    }
    dragDepth += 1;
    root.classList.add("is-dragging");
  });

  root.addEventListener("dragleave", (event) => {
    if (!isFileDrag(event)) {
      return;
    }
    dragDepth -= 1;
    if (dragDepth <= 0) {
      dragDepth = 0;
      root.classList.remove("is-dragging");
    }
  });

  root.addEventListener("drop", (event) => {
    event.preventDefault(); // ブラウザがファイルを開いて画面が切り替わるのを防ぐ
    dragDepth = 0;
    root.classList.remove("is-dragging");
    const file = event.dataTransfer.files[0];
    if (file) {
      loadFile(file);
    }
  });

  // ===== 再生／停止 =====
  function showPlaybackError() {
    message.textContent = "この形式はこのブラウザで再生できません。FLAC などをお試しください。";
    playButton.disabled = true;
    setSeekEnabled(false);
  }

  playButton.addEventListener("click", async () => {
    context.resume(); // ブラウザの決まりで、音の本体はクリックのあとでないと動き出さない
    // 盤を手で押さえている間は、「離したあとに再生するか」だけを切り替える
    if (isScrubbing) {
      resumeAfterScrub = !resumeAfterScrub;
      updatePlayButton();
      return;
    }
    // 離したあと、うねる音から <audio> へ戻している途中なら、戻すのをやめて止める
    if (isHandingOver) {
      cancelHandover();
      audio.pause();
      updatePlayButton();
      return;
    }
    if (audio.paused) {
      try {
        await audio.play();
      } catch (error) {
        if (error.name === "AbortError") {
          return; // 再生開始前に停止を押した場合。エラーではないので無視する
        }
        showPlaybackError();
      }
    } else {
      audio.pause();
    }
  });

  // 盤を手で押さえている間は、音は止まっていても「再生中」として表示する（離せば再開するため）
  function updatePlayButton() {
    const playing = !audio.paused || resumeAfterScrub;
    playButton.textContent = playing ? "停止" : "再生";
    root.classList.toggle("is-playing", playing);
  }

  audio.addEventListener("play", updatePlayButton);
  audio.addEventListener("pause", updatePlayButton);
  audio.addEventListener("ended", updatePlayButton);
  audio.addEventListener("error", showPlaybackError);

  // ===== 速度（回転数 × ピッチ × ナッジ） =====
  // 速度を変えると音の高さも変わるようにする（レコードと同じ動き）
  audio.preservesPitch = false;
  audio.webkitPreservesPitch = false;
  audio.mozPreservesPitch = false;

  const pitchSettings = settings.pitch;
  const nudgeSettings = settings.nudge;

  // フェーダーの範囲と刻みは settings.js から設定する
  pitchSlider.min = String(-pitchSettings.range);
  pitchSlider.max = String(pitchSettings.range);
  pitchSlider.step = String(pitchSettings.step);

  let keyNudge = 1;  // ← / → キーによるナッジの倍率（押していないときは 1）
  let dragNudge = 1; // プラッター外周のドラッグによる倍率（触っていないときは 1）

  // 選ばれている回転数（"33" / "45" / "screw"）
  function currentMode() {
    return root.querySelector(".mode input[type='radio']:checked").value;
  }

  // 今の再生速度 = 回転数 ×（1 + ピッチ% ÷ 100）× ナッジ（計算の中身は mix-math.js の deckRate）
  // 3つとも掛け算なので、どれかを変えても残りは消えない
  function currentRate() {
    return deckRate(currentMode(), Number(pitchSlider.value), keyNudge * dragNudge);
  }

  function applyRate() {
    const rate = currentRate();
    // defaultPlaybackRate：新しい曲を読み込んだときの速度（ナッジは含めない）
    audio.defaultPlaybackRate = deckRate(currentMode(), Number(pitchSlider.value), 1);
    // 同じ値を何度も入れ直さない（ドラッグ中は毎フレーム呼ばれるため）
    if (Math.abs(audio.playbackRate - rate) > 0.00001) {
      audio.playbackRate = rate;
    }
    // 離したあと、うねる音のモーターが元の速さに戻している途中なら、その目標の速さも合わせる
    if (isHandingOver) {
      scrubSound.setRate(rate);
    }
  }

  function updatePitch() {
    const pitch = Number(pitchSlider.value);
    pitchValue.textContent = formatPitch(pitch);
    pitchSlider.setAttribute("aria-valuetext", formatPitch(pitch));
    applyRate();
  }

  // フェーダーのキー操作（実機と同じく上が −、下が ＋）
  // ↓ / ↑：±0.01%、Shift + ↓ / ↑：±0.1%、PageDown / PageUp：±1%、End / Home：+8% / −8%
  handleRangeKeys(pitchSlider, {
    ArrowDown: pitchSettings.keyFine, ArrowUp: -pitchSettings.keyFine,
    PageDown: pitchSettings.keyPage, PageUp: -pitchSettings.keyPage,
    End: "max", Home: "min",
  }, {
    ArrowDown: pitchSettings.keyCoarse, ArrowUp: -pitchSettings.keyCoarse,
  });

  // ホイール：手前に回す（つまみが下へ）と ＋。量にマイナスを付けて、ふつうのスライダーと向きを逆にする
  handleRangeWheel(pitchSlider, pitchSlider, -pitchSettings.wheelStep, -pitchSettings.keyCoarse);

  pitchSlider.addEventListener("input", updatePitch);

  pitchResetButton.addEventListener("click", () => {
    setRangeValue(pitchSlider, 0);
  });

  updatePitch();

  // ===== 回転数（33 / 45 / スクリュー） =====
  // ラジオが切り替わったら速度を計算し直す（ピッチとナッジはそのまま）
  speedModeRadios.forEach((radio) => {
    radio.addEventListener("change", applyRate);
  });
  // 最初の速度は、上の updatePitch() → applyRate() で、選ばれている回転数に合わせてある

  // ===== ナッジ（キーボード） =====
  // ピッチフェーダーにフォーカスがあるとき、← を押している間は遅く、→ を押している間は速く
  // （↑ ↓ などピッチを動かすキーは、上の handleRangeKeys が受け持つ）
  const NUDGE_KEYS = { ArrowLeft: -1, ArrowRight: 1 }; // −1：遅く、+1：速く
  let nudgeKey = null; // 今押しているナッジのキー（押していないときは null）

  function stopKeyNudge() {
    if (nudgeKey === null) {
      return;
    }
    nudgeKey = null;
    keyNudge = 1;
    applyRate();
  }

  pitchSlider.addEventListener("keydown", (event) => {
    const direction = NUDGE_KEYS[event.key];
    if (direction === undefined) {
      return;
    }
    event.preventDefault(); // ブラウザ標準の動き（ピッチが動く）を止める
    if (event.repeat) {
      return; // 押しっぱなしで何度も起きる keydown は無視する
    }
    nudgeKey = event.key;
    keyNudge = 1 + direction * nudgeSettings.keyAmount;
    applyRate();
  });

  pitchSlider.addEventListener("keyup", (event) => {
    if (event.key === nudgeKey) {
      stopKeyNudge();
    }
  });

  pitchSlider.addEventListener("blur", stopKeyNudge); // 押したまま Tab などで離れた場合も戻す

  // ===== 台座の上の位置 =====
  // クリックした位置の、中心からの距離（台座の直径 = 100 の単位）と角度（ラジアン）
  // 中心は、回転しているレコードではなく、回らない台座で測る
  // （回っている要素の四角い範囲は、角度によって大きさが変わってしまうため）
  function pointOnTurntable(event) {
    const rect = turntable.getBoundingClientRect();
    const dx = event.clientX - (rect.left + rect.width / 2);
    const dy = event.clientY - (rect.top + rect.height / 2);
    const scale = 100 / rect.width; // 画面のピクセル → 台座の直径 = 100 の単位
    return {
      x: dx * scale,
      y: dy * scale,
      radius: Math.hypot(dx, dy) * scale,
      // 画面の座標は下が＋なので、atan2 は時計回りに増える（レコードの回る向きと同じ）
      angle: Math.atan2(dy, dx),
    };
  }

  // 場所の境目（中心からの距離）
  const zoneSizes = {
    rimInner: nudgeSettings.rimInnerRadius,
    rimOuter: nudgeSettings.rimOuterRadius,
    grooveInner: GROOVE_INNER_RADIUS,
    grooveOuter: GROOVE_OUTER_RADIUS,
  };

  // その位置の役割（"rim" / "scrub" / "needle" / "label" / "outside"。中身は mix-math.js）
  function zoneOf(point) {
    return turntableZone(point.x, point.y, zoneSizes);
  }

  // ===== ナッジ（プラッター外周のドラッグ） =====
  // 時計回りに回すと速く、反時計回りだと遅くなる。回す速さに応じて効き、手を止めると元の速さに戻る
  let isDraggingRim = false;
  let lastAngle = 0;          // 前回の pointermove のときの角度
  let movedDegrees = 0;       // 前のフレームから動いた角度の合計（度）
  let smoothedSpeed = 0;      // なめらかにした回す速さ（度/秒）
  let lastFrameTime = null;
  let dragFrameId = null;
  let suppressClick = false;  // ドラッグ（外周・左半分）の直後に、ニードルドロップが起きないようにする

  // 毎フレーム、回す速さを計算してナッジの倍率にする
  function dragTick(time) {
    if (lastFrameTime !== null) {
      const elapsedSeconds = (time - lastFrameTime) / 1000;
      if (elapsedSeconds > 0) {
        const speed = movedDegrees / elapsedSeconds;
        // 急に変わりすぎないよう、前の速さとの間をとる（dragSmoothing の割合だけ近づける）
        smoothedSpeed += (speed - smoothedSpeed) * nudgeSettings.dragSmoothing;
        dragNudge = dragNudgeFactor(smoothedSpeed, nudgeSettings.dragSensitivity, nudgeSettings.dragMax);
        applyRate();
      }
    }
    movedDegrees = 0;
    lastFrameTime = time;
    dragFrameId = requestAnimationFrame(dragTick);
  }

  function endRimDrag() {
    if (!isDraggingRim) {
      return;
    }
    isDraggingRim = false;
    cancelAnimationFrame(dragFrameId);
    dragFrameId = null;
    dragNudge = 1;
    applyRate();
    turntable.classList.remove("is-grabbing");
  }

  function startRimDrag(event, point) {
    event.preventDefault();
    turntable.setPointerCapture(event.pointerId); // 台座の外に出ても、ドラッグを受け取り続ける
    isDraggingRim = true;
    lastAngle = point.angle;
    movedDegrees = 0;
    smoothedSpeed = 0;
    lastFrameTime = null;
    turntable.classList.add("is-grabbing");
    dragFrameId = requestAnimationFrame(dragTick);
  }

  // ===== 盤を手で回す（溝の左半分のドラッグ） =====
  // 押している間は音を止め、回した角度だけ再生位置を動かす。時計回りで早送り、反時計回りで巻き戻し
  // 離したとき、押す前に再生中だったら、その位置から再生を再開する
  // 曲を読み込める状態の間は、うねる音が鳴らせる（scrubSound.isReady()）なら音を出し、まだなら無音で位置だけ動かす
  const scrubSettings = settings.scrub;
  let isScrubbing = false;
  let resumeAfterScrub = false; // 離したあとに再生を再開するか
  let scrubLastAngle = 0;       // 前回の pointermove のときの角度
  let scrubTarget = 0;          // 動かしたい再生位置（秒）
  let scrubFrameId = null;
  let soundActive = false;      // 今の操作で、うねる音を鳴らしているか
  let pauseTimer = null;        // <audio> の音量を下げきってから止めるためのタイマー

  function startScrub(event, point) {
    event.preventDefault();
    turntable.setPointerCapture(event.pointerId);
    // 前回離したあとの「<audio> へ戻す途中」なら、盤は回っている（再生中）とみなし、
    // うねる音の今の位置からそのまま続ける（位置を飛ばすと、プツッと鳴るため）
    const wasHandingOver = isHandingOver;
    const wasPlaying = !audio.paused || wasHandingOver;
    cancelHandover();
    isScrubbing = true;
    resumeAfterScrub = wasPlaying;
    scrubLastAngle = point.angle;
    turntable.classList.add("is-grabbing");

    // 押さえた瞬間の速さ（再生中ならピッチ・回転数・ナッジを含めた実際の速さ、止まっていれば 0）
    const rate = wasPlaying ? currentRate() : 0;
    const start = wasHandingOver ? scrubSound.currentPosition() : audio.currentTime;
    // 盤はすぐには止まらず、brakeTime の間に速さ rate から 0 へ落ちながら少し進む（その分だけ先を目標にする）
    scrubTarget = clamp(start + rate * soundSettings.brakeTime / 2, 0, audio.duration);

    soundActive = scrubSound.isReady();
    if (soundActive) {
      // <audio> → うねる音へ、pressFade 秒かけて入れ替える。下げきってから <audio> を止める（プツッと鳴らないように）
      scrubSound.start(start, rate, scrubTarget, wasHandingOver);
      rampGain(context, scrubSound.output.gain, 1, soundSettings.pressFade);
      rampGain(context, mediaGain.gain, 0, soundSettings.pressFade);
      pauseTimer = setTimeout(() => {
        pauseTimer = null;
        audio.pause();
      }, soundSettings.pressFade * 1000 + 5);
    } else {
      audio.pause();
    }
  }

  // 再生位置の書き換えは、1フレームに1回まで（細かく書き換えすぎると、ブラウザの処理が追いつかないため）
  // <audio> が止まる前（音量を下げている途中）は書き換えない（再生中に位置を飛ばすと、音が途切れて聞こえるため）
  function applyScrubPosition() {
    scrubFrameId = null;
    if (audio.paused) {
      audio.currentTime = scrubTarget;
    }
    updatePosition();
  }

  function moveScrub(point) {
    const degrees = angleDifference(scrubLastAngle, point.angle) * 180 / Math.PI;
    scrubLastAngle = point.angle;
    const seconds = scrubSeconds(degrees, scrubSettings.secondsPerTurn, scrubSettings.amount);
    scrubTarget = clamp(scrubTarget + seconds, 0, audio.duration);
    turnRecord(degrees); // レコードの絵も、手の動きに合わせて回す
    if (soundActive) {
      scrubSound.setTarget(scrubTarget); // うねる音は、手の位置を追いかけて鳴る
    }
    if (scrubFrameId === null) {
      scrubFrameId = requestAnimationFrame(applyScrubPosition);
    }
  }

  async function endScrub() {
    if (!isScrubbing) {
      return;
    }
    isScrubbing = false;
    turntable.classList.remove("is-grabbing");
    if (scrubFrameId !== null) {
      cancelAnimationFrame(scrubFrameId);
    }
    // 押してすぐ離した（<audio> をまだ止めていない）ときは、ここで止める
    if (pauseTimer !== null) {
      clearTimeout(pauseTimer);
      pauseTimer = null;
      audio.pause();
    }
    applyScrubPosition(); // 最後の位置を確実に反映する

    // うねる音を鳴らしていた場合
    if (soundActive) {
      if (resumeAfterScrub) {
        handOver(); // モーターで元の速さに戻してから、<audio> へ入れ替える
      } else {
        // 止まっていた場合：うねる音を消して終わり。<audio> の音量は次の再生のために戻しておく（止まっているので鳴らない）
        fadeOutScrubSound();
        rampGain(context, mediaGain.gain, 1, soundSettings.pressFade);
      }
      return;
    }

    // 無音で回していた場合（展開前・スマホなど）：これまで通り、すぐに再生を再開する
    if (!resumeAfterScrub) {
      return;
    }
    resumeAfterScrub = false;
    try {
      await audio.play();
    } catch (error) {
      updatePlayButton();
      if (error.name !== "AbortError") {
        showPlaybackError();
      }
    }
  }

  // うねる音を pressFade 秒で消してから、鳴らすのをやめる
  function fadeOutScrubSound() {
    rampGain(context, scrubSound.output.gain, 0, soundSettings.pressFade);
    const session = handoverSession;
    setTimeout(() => {
      // その間に、また盤を押さえていたら止めない
      if (!isScrubbing && session === handoverSession) {
        scrubSound.stop();
      }
    }, soundSettings.pressFade * 1000 + 20);
  }

  // ===== 離したあと、うねる音から <audio> へ戻す =====
  // 1. うねる音のモーターが、spinUpTime 秒かけて元の速さ（ピッチ・回転数・ナッジを含めた実際の速さ）に戻す
  // 2. 戻りきった位置（＋ <audio> が鳴り始めるまでの遅れの見込み）から、<audio> を音量 0 のまま再生し始める
  // 3. <audio> が鳴り始めたら、releaseFade 秒かけて <audio> へ入れ替える
  // 途中で盤を押さえ直したり、停止を押したり、別の曲を読み込んだりしたら、handoverSession を変えて取りやめる
  // （isHandingOver と handoverSession は、ファイルの上のほう「音の通り道」で宣言している）
  function handOver() {
    isHandingOver = true;
    handoverSession += 1;
    const session = handoverSession;

    scrubSound.motor(currentRate(), soundSettings.spinUpTime, async (position) => {
      if (session !== handoverSession) {
        return;
      }
      const rate = currentRate();
      audio.currentTime = clamp(position + rate * soundSettings.startLead, 0, audio.duration);
      try {
        await audio.play();
      } catch (error) {
        if (session !== handoverSession) {
          return;
        }
        cancelHandover();
        updatePlayButton();
        if (error.name !== "AbortError") {
          showPlaybackError();
        }
        return;
      }
      if (session !== handoverSession) {
        return;
      }
      // <audio> が鳴り始めた：入れ替える
      resumeAfterScrub = false;
      rampGain(context, mediaGain.gain, 1, soundSettings.releaseFade);
      rampGain(context, scrubSound.output.gain, 0, soundSettings.releaseFade);
      setTimeout(() => {
        if (session === handoverSession) {
          scrubSound.stop();
          isHandingOver = false;
        }
      }, soundSettings.releaseFade * 1000 + 20);
    });
  }

  // 戻す途中なら取りやめ、うねる音を消して <audio> の音量を戻す
  function cancelHandover() {
    if (!isHandingOver) {
      return;
    }
    isHandingOver = false;
    handoverSession += 1;
    resumeAfterScrub = false;
    rampGain(context, scrubSound.output.gain, 0, soundSettings.pressFade);
    rampGain(context, mediaGain.gain, 1, soundSettings.pressFade);
    const session = handoverSession;
    setTimeout(() => {
      if (!isScrubbing && session === handoverSession) {
        scrubSound.stop();
      }
    }, soundSettings.pressFade * 1000 + 20);
  }

  // ===== 台座の上のポインター操作（場所で役割を分ける） =====
  turntable.addEventListener("pointerdown", (event) => {
    const point = pointOnTurntable(event);
    const zone = zoneOf(point);
    // ドラッグする場所を押したときは、そのあとのクリック（ニードルドロップ）を無視する
    suppressClick = zone === "rim" || zone === "scrub";
    if (zone === "rim") {
      startRimDrag(event, point);
    } else if (zone === "scrub" && !seekBar.disabled) {
      startScrub(event, point);
    }
    // 右半分（needle）は、クリックのイベントに任せる
  });

  turntable.addEventListener("pointermove", (event) => {
    const point = pointOnTurntable(event);
    if (isDraggingRim) {
      movedDegrees += angleDifference(lastAngle, point.angle) * 180 / Math.PI;
      lastAngle = point.angle;
    } else if (isScrubbing) {
      moveScrub(point);
    } else {
      // 場所に合わせてカーソルを変える（つかめる所は grab、ニードルドロップできる所は指の形）
      const zone = zoneOf(point);
      const ready = !seekBar.disabled; // 曲を読み込んだあとか
      turntable.classList.toggle("is-on-grab", zone === "rim" || (ready && zone === "scrub"));
      turntable.classList.toggle("is-on-needle", ready && zone === "needle");
    }
  });

  // 指を離した・操作が中断された・つかみが外れたときは、どちらのドラッグも終える
  function endDrag() {
    endRimDrag();
    endScrub();
  }

  turntable.addEventListener("pointerup", endDrag);
  turntable.addEventListener("pointercancel", endDrag);
  turntable.addEventListener("lostpointercapture", endDrag);
  turntable.addEventListener("pointerleave", () => {
    turntable.classList.remove("is-on-grab", "is-on-needle");
  });

  // ===== 再生位置（経過時間・シークバー・トーンアーム） =====
  let isDraggingSeekBar = false;

  function updateTonearm(progress) {
    const angle = TONEARM_START_ANGLE + (TONEARM_END_ANGLE - TONEARM_START_ANGLE) * progress;
    tonearmArm.setAttribute("transform", "translate(116 16) rotate(" + angle + ")");
  }

  function updatePosition() {
    currentTimeText.textContent = formatTime(audio.currentTime);
    if (!isDraggingSeekBar) {
      seekBar.value = audio.currentTime;
    }
    seekBar.setAttribute("aria-valuetext",
      formatTimeForSpeech(audio.currentTime) + " / " + formatTimeForSpeech(audio.duration));
    const progress = audio.duration > 0 ? audio.currentTime / audio.duration : 0;
    updateTonearm(progress);
  }

  function setSeekEnabled(enabled) {
    seekBar.disabled = !enabled;
  }

  function resetPosition() {
    setSeekEnabled(false);
    seekBar.max = 0;
    seekBar.value = 0;
    durationText.textContent = formatTime(0);
    currentTimeText.textContent = formatTime(0);
    updateTonearm(0);
  }

  audio.addEventListener("loadedmetadata", () => {
    seekBar.max = audio.duration;
    setSeekEnabled(true);
    durationText.textContent = formatTime(audio.duration);
    updatePosition();
    // 曲の長さが分かったので、うねる音のために音源を展開しておく（裏で行う。長すぎる曲は展開しない）
    if (currentSource) {
      scrubSound.prepare(currentSource, audio.duration);
    }
  });

  // ニードルドロップ（溝の右半分をクリックした位置から再生）
  turntable.addEventListener("click", (event) => {
    if (suppressClick || seekBar.disabled) {
      return;
    }
    const point = pointOnTurntable(event);
    if (zoneOf(point) !== "needle") {
      return; // 左半分（手で回す場所）・ラベル・外周は無視する
    }
    // 外側ほど曲の始め、内側ほど曲の終わり
    const progress = (GROOVE_OUTER_RADIUS - point.radius) / (GROOVE_OUTER_RADIUS - GROOVE_INNER_RADIUS);
    audio.currentTime = progress * audio.duration;
  });

  audio.addEventListener("timeupdate", updatePosition);

  seekBar.addEventListener("input", () => {
    audio.currentTime = Number(seekBar.value);
    currentTimeText.textContent = formatTime(audio.currentTime);
  });

  seekBar.addEventListener("pointerdown", () => {
    isDraggingSeekBar = true;
  });
  window.addEventListener("pointerup", () => {
    isDraggingSeekBar = false;
  });
  window.addEventListener("pointercancel", () => {
    isDraggingSeekBar = false;
  });

  // ===== 回転するレコード =====
  let angle = 0;
  let lastTime = null;
  let animationId = null;

  // 毎フレーム、経過時間 × 回転の速さ を今の角度に足す
  // 回転の速さは playbackRate から読むので、ピッチやナッジで速さが変わっても角度は飛ばない
  // レコードの絵を、今の角度から degrees 度だけ回す（時計回りが＋）
  function turnRecord(degrees) {
    angle = (angle + degrees) % 360;
    record.style.transform = "rotate(" + angle + "deg)";
  }

  // 1周の秒数は settings.js の scrub.secondsPerTurn（手で回したときと同じ値）
  function rotateRecord(time) {
    if (lastTime !== null) {
      const elapsedSeconds = (time - lastTime) / 1000;
      const degreesPerSecond = (360 / scrubSettings.secondsPerTurn) * audio.playbackRate;
      turnRecord(degreesPerSecond * elapsedSeconds);
    }
    lastTime = time;
    animationId = requestAnimationFrame(rotateRecord);
  }

  function startRotation() {
    if (animationId !== null || reducedMotion.matches || audio.paused) {
      return;
    }
    lastTime = null;
    animationId = requestAnimationFrame(rotateRecord);
  }

  function stopRotation() {
    if (animationId !== null) {
      cancelAnimationFrame(animationId);
      animationId = null;
    }
  }

  audio.addEventListener("playing", startRotation);
  audio.addEventListener("pause", stopRotation);
  audio.addEventListener("ended", stopRotation);

  reducedMotion.addEventListener("change", () => {
    if (reducedMotion.matches) {
      stopRotation();
    } else {
      startRotation();
    }
  });

  return { output };
}
