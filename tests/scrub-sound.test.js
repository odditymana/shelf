// うねる音（scrub-sound.js の Worklet 部分）のテスト
// 実行：node --test
//
// Worklet はブラウザのオーディオ用スレッドで動くので、Node の中に「にせもの」の
// AudioWorkletProcessor・registerProcessor・sampleRate を用意して、処理だけを動かす

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SAMPLE_RATE = 1000; // テストを軽くするため、1秒 = 1000 サンプルにする
const BLOCK = 128;        // ブラウザと同じく、128 サンプルずつ処理する

// 新しい Worklet を1つ作る
function createProcessor() {
  let registered = null;
  const posted = []; // Worklet からページへ送られたメッセージ
  class FakeProcessor {
    constructor() {
      this.port = { onmessage: null, postMessage: (message) => posted.push(message) };
    }
  }
  const context = vm.createContext({
    AudioWorkletProcessor: FakeProcessor,
    registerProcessor: (name, cls) => { registered = cls; },
    sampleRate: SAMPLE_RATE,
  });
  const code = fs.readFileSync(path.join(__dirname, "../js/scrub-sound.js"), "utf8");
  vm.runInContext(code + "\nscrubProcessorSource();", context);
  const processor = new registered();
  const send = (message) => processor.port.onmessage({ data: message });
  return { processor, send, posted };
}

// 10秒ぶんの音（50Hz のサイン波。直流なし）
function sineChannel() {
  const data = new Float32Array(SAMPLE_RATE * 10);
  for (let i = 0; i < data.length; i += 1) {
    data[i] = Math.sin(2 * Math.PI * 50 * i / SAMPLE_RATE);
  }
  return data;
}

// blocks ブロックぶん処理して、左チャンネルの出力をつなげて返す
function run(processor, blocks) {
  const result = [];
  for (let b = 0; b < blocks; b += 1) {
    const out = [new Float32Array(BLOCK), new Float32Array(BLOCK)];
    processor.process([], [out]);
    result.push(...out[0]);
  }
  return result;
}

const seconds = (s) => Math.ceil((s * SAMPLE_RATE) / BLOCK); // 秒 → ブロック数
const peak = (samples) => Math.max(...samples.map(Math.abs));
const mean = (samples) => samples.reduce((a, b) => a + b, 0) / samples.length;

test("鳴らしていないときは無音", () => {
  const { processor, send } = createProcessor();
  send({ type: "load", channels: [sineChannel()] });
  assert.strictEqual(peak(run(processor, 4)), 0);
});

test("止まった盤（速さ 0・目標も同じ位置）からは音が出ない", () => {
  const { processor, send } = createProcessor();
  send({ type: "load", channels: [sineChannel()] });
  send({ type: "start", position: 2, rate: 0, target: 2 });
  assert.ok(peak(run(processor, seconds(0.5))) < 1e-6);
});

test("手の位置を追いかけて、目標の位置に追いつく（早送り）", () => {
  const { processor, send } = createProcessor();
  send({ type: "load", channels: [sineChannel()] });
  send({ type: "start", position: 2, rate: 0, target: 2 });
  send({ type: "target", position: 2.5 });
  const samples = run(processor, seconds(0.5));
  assert.ok(peak(samples) > 0.3, "動いている間は音が出る");
  assert.ok(Math.abs(processor.position / SAMPLE_RATE - 2.5) < 0.005, "2.5秒に追いつく：" + processor.position / SAMPLE_RATE);
});

test("逆に回すと、逆向き（負の速さ）に読む", () => {
  const { processor, send } = createProcessor();
  send({ type: "load", channels: [sineChannel()] });
  send({ type: "start", position: 3, rate: 0, target: 3 });
  send({ type: "target", position: 2.5 });
  run(processor, 1);
  assert.ok(processor.velocity < 0, "速さが負");
  run(processor, seconds(0.5));
  assert.ok(Math.abs(processor.position / SAMPLE_RATE - 2.5) < 0.005);
});

test("手を止めると音が消え、直流（音の中心のずれ）も残らない", () => {
  const { processor, send } = createProcessor();
  send({ type: "load", channels: [sineChannel()] });
  send({ type: "start", position: 2, rate: 0, target: 2 });
  send({ type: "target", position: 2.3 });
  run(processor, seconds(0.5));          // 追いついて止まる
  const tail = run(processor, seconds(0.5));
  assert.ok(peak(tail) < 1e-3, "止まったあとはほぼ無音：" + peak(tail));
  assert.ok(Math.abs(mean(tail)) < 1e-4, "中心のずれがない");
});

test("押さえた瞬間は、それまでの速さから少しずつ止まる（いきなり 0 にならない）", () => {
  const { processor, send } = createProcessor();
  send({ type: "load", channels: [sineChannel()] });
  send({ type: "start", position: 2, rate: 1.2, target: 2.048 });
  // 10ms（10 サンプル）だけ処理する
  const out = [new Float32Array(10), new Float32Array(10)];
  processor.process([], [out]);
  assert.ok(processor.velocity > 0.5, "10ms 後はまだ速い：" + processor.velocity);
  assert.ok(peak([...out[0]]) > 0.3, "押さえた直後は音が出ている");
});

test("曲の範囲の外は読まない（位置は 0〜曲の長さに収まり、音は出ない）", () => {
  const { processor, send } = createProcessor();
  send({ type: "load", channels: [sineChannel()] });
  send({ type: "start", position: 0.05, rate: 0, target: 0.05 });
  send({ type: "target", position: -5 });
  run(processor, seconds(1));
  assert.ok(processor.position >= 0, "0 より前に行かない");
  send({ type: "start", position: 9.95, rate: 0, target: 9.95 });
  send({ type: "target", position: 20 });
  run(processor, seconds(1));
  assert.ok(processor.position <= SAMPLE_RATE * 10 - 1, "曲の長さを超えない");
});

test("モーター：spinUp 秒で指定の速さに戻り、戻りきった位置を知らせる", () => {
  const { processor, send, posted } = createProcessor();
  send({ type: "load", channels: [sineChannel()] });
  send({ type: "start", position: 2, rate: 0, target: 2 });
  send({ type: "motor", rate: 1.35, spinUp: 0.15 }); // 45回転の速さ
  run(processor, seconds(0.1));
  assert.ok(processor.velocity < 1.35, "まだ戻りきっていない");
  run(processor, seconds(0.1));
  assert.strictEqual(processor.velocity, 1.35);
  const done = posted.find((m) => m.type === "motor-done");
  assert.ok(done, "戻りきったことを知らせる");
  // 0 から 1.35 へ直線で 0.15秒 → 進む量は 1.35 × 0.15 ÷ 2 ≈ 0.101秒
  assert.ok(Math.abs(done.position - (2 + 1.35 * 0.15 / 2)) < 0.01, "位置：" + done.position);
});

test("押さえ直し（fromCurrent）では、位置を飛ばさずに続ける", () => {
  const { processor, send } = createProcessor();
  send({ type: "load", channels: [sineChannel()] });
  send({ type: "start", position: 2, rate: 0, target: 2 });
  send({ type: "motor", rate: 1, spinUp: 0.1 });
  run(processor, seconds(0.2));
  const before = processor.position;
  send({ type: "start", position: 0, rate: 1, target: before / SAMPLE_RATE + 0.04, fromCurrent: true });
  assert.strictEqual(processor.position, before, "位置が 0 に飛ばない");
});
