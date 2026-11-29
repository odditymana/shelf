// 最終出力（スピーカー／ヘッドホンへの出口）
//
// ミキサーから MASTER と PHONES の2本を受け取り、今は PC の標準出力が1つしかないので、
// どちらか片方を選んで ctx.destination（ブラウザの音の出口）につなぐ。
//
// ctx.destination に触るのは、このファイルだけ。
// 将来オーディオインターフェースで MASTER と PHONES を別々の出口に出すときは、
// このファイルの createOutput を差し替えるだけで済む（ミキサー側は変えない）。
//   例1：出力を4チャンネルにして、1-2ch に MASTER、3-4ch に PHONES を流す（ChannelMerger を使う）
//   例2：MASTER と PHONES をそれぞれ MediaStream にして、setSinkId で別々の機器に出す

// sources：{ master: AudioNode, phones: AudioNode }
function createOutput(context, sources, settings) {
  // それぞれの出口用の音量（選ばれているほうが 1、もう片方が 0）
  const gates = {
    master: context.createGain(),
    phones: context.createGain(),
  };

  for (const name of Object.keys(gates)) {
    sources[name].connect(gates[name]);
    gates[name].connect(context.destination);
    gates[name].gain.value = 0;
  }

  // name："phones" または "master"
  function select(name) {
    for (const key of Object.keys(gates)) {
      // 切り替えの「プツッ」を防ぐため、少しだけ時間をかけて入れ替える
      gates[key].gain.setTargetAtTime(key === name ? 1 : 0, context.currentTime, settings.smoothing.switchTime);
    }
  }

  return { select };
}
