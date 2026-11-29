// レベルメーター（縦に並んだランプで、音量を表示する）
//
// AnalyserNode（音を測るノード）から、今の音の波形を受け取り、一番大きい振れ幅（ピーク）を dB にして表示する。
// 大きい音にはすぐ上がり、小さくなったときはゆっくり下がる（目で追いやすくするため）。

// container：ランプを並べる要素
// analysers：測るノードの配列（チャンネルは1本、MASTER は左右の2本）
function createMeter(container, analysers, meterSettings) {
  const segmentsDb = meterSettings.segmentsDb;

  // 1本ごとに、ランプの列を作る
  const columns = analysers.map((analyser) => {
    const column = document.createElement("div");
    column.className = "meter-column";

    // ランプは下から順に並べたいので、CSS で column-reverse にしている
    const lamps = segmentsDb.map((_, index) => {
      const lamp = document.createElement("span");
      lamp.className = "meter-lamp";
      if (index >= meterSettings.clipFrom) {
        lamp.classList.add("is-clip");
      } else if (index >= meterSettings.warnFrom) {
        lamp.classList.add("is-warn");
      }
      column.appendChild(lamp);
      return lamp;
    });

    container.appendChild(column);

    return {
      analyser,
      lamps,
      samples: new Float32Array(analyser.fftSize), // 波形を受け取る入れ物
      shownDb: -Infinity, // 今表示している音量
      litCount: 0,        // 今点いているランプの数
    };
  });

  // 毎フレーム呼ぶ。elapsedSeconds：前回から何秒たったか
  function update(elapsedSeconds) {
    for (const column of columns) {
      column.analyser.getFloatTimeDomainData(column.samples);

      // 一番大きい振れ幅（ピーク）を探す
      let peak = 0;
      for (const sample of column.samples) {
        const size = Math.abs(sample);
        if (size > peak) {
          peak = size;
        }
      }
      const db = gainToDb(peak);

      // 上がるときはすぐ、下がるときは decayDbPerSecond の速さでゆっくり
      const fallen = column.shownDb - meterSettings.decayDbPerSecond * elapsedSeconds;
      column.shownDb = Math.max(db, fallen);

      // ランプの数が変わったときだけ、表示を書き換える（毎フレームの書き換えを減らす）
      const count = litSegments(column.shownDb, segmentsDb);
      if (count !== column.litCount) {
        column.lamps.forEach((lamp, index) => {
          lamp.classList.toggle("is-on", index < count);
        });
        column.litCount = count;
      }
    }
  }

  return { update };
}
