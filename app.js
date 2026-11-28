"use strict";

const $ = (id) => document.getElementById(id);
const clamp = (x, low = 0, high = 1) => Math.max(low, Math.min(high, x));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const config = {
  sampleMs: 50,
  quietMs: 3000,       // 発声後、この時間だけ静かなら終了とみなす
  feedbackMs: 2000,
  maxAttemptMs: 45000
};

const prompts = [
  {
    text: "失礼します。配布物を取りに来ました。入ってもいいですか",
    kana: "しつれいしますはいふぶつをとりにきましたはいってもいいですか",
    scene: "入室のお願い",
    hint: "用件を伝えてから、入ってよいか丁寧にたずねよう。"
  },
  {
    text: "おはようございます。今日もいい天気ですね",
    kana: "おはようございますきょうもいいてんきですね",
    scene: "朝のあいさつ",
    hint: "目の前の相手に声をかけるつもりで、自然に伝えよう。"
  },
  {
    text: "お先に失礼します。お疲れ様でした",
    kana: "おさきにしつれいしますおつかれさまでした",
    scene: "帰りのあいさつ",
    hint: "相手をねぎらう気持ちで、穏やかに伝えよう。"
  },
  {
    text: "少し難しいです。もう一度教えていただけないでしょうか",
    kana: "すこしむずかしいですもういちどおしえていただけないでしょうか",
    scene: "もう一度教えてほしいとき",
    hint: "困っていることとお願いを、落ち着いて伝えよう。"
  },
  {
    text: "斎藤先生。出来ました。確認してください",
    kana: "さいとうせんせいできましたかくにんしてください",
    scene: "先生への報告",
    hint: "できたことと、確認してほしいことを伝えよう。"
  },
  {
    text: "少し頭が痛いです。休んでもいいですか",
    kana: "すこしあたまがいたいですやすんでもいいですか",
    scene: "体調が悪いとき",
    hint: "無理に明るくせず、体調とお願いを落ち着いて伝えよう。"
  }
].map((item) => ({
  ...item,
  beats: Array.from(item.kana.replace(/[ゃゅょぁぃぅぇぉゎ]/g, "")).length
}));

let game = null;

function show(id) {
  for (const name of ["home", "game", "results"]) {
    $(name).hidden = name !== id;
  }
}

function banner(title, hint = "", countdown = false) {
  $("stage-title").textContent = title;
  $("stage-hint").textContent = hint;
  $("stage-title").parentElement.classList.toggle("countdown", countdown);
}

function meter(value) {
  const n = Math.round(clamp(value, 0, 100));
  $("meter").value = n;
  $("live").textContent = `${n}%`;
}

function shuffle(list) {
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function rating(score) {
  if (score >= 90) return "最高！";
  if (score >= 78) return "とてもいいね！";
  if (score >= 63) return "いいね！";
  if (score >= 45) return "ふつう";
  return "がんばろう";
}

function quantile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.round((sorted.length - 1) * p)];
}

function withTimeout(promise, ms, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    })
  ]).finally(() => clearTimeout(timer));
}

function tone(g, hz, delay = 0, duration = 0.16) {
  const audio = g.audio;
  if (audio?.state !== "running") return;

  const oscillator = audio.createOscillator();
  const gain = audio.createGain();
  const t = audio.currentTime + delay;

  oscillator.frequency.value = hz;
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(0.075, t + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + duration);

  oscillator.connect(gain);
  gain.connect(audio.destination);
  oscillator.onended = () => {
    oscillator.disconnect();
    gain.disconnect();
  };
  oscillator.start(t);
  oscillator.stop(t + duration + 0.01);
}

function confetti(count) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;

  const colors = ["#ff7097", "#ffca47", "#39b99b", "#9369e9", "#51aaf6"];
  const fragment = document.createDocumentFragment();

  for (let i = 0; i < count; i++) {
    const piece = document.createElement("i");
    piece.className = "piece";
    piece.style.left = `${Math.random() * 100}%`;
    piece.style.backgroundColor = colors[i % colors.length];
    piece.style.setProperty("--time", `${1 + Math.random() * 1.4}s`);
    piece.style.setProperty("--drift", `${Math.random() * 160 - 80}px`);
    piece.style.setProperty("--spin", `${Math.random() * 900 - 450}deg`);
    fragment.append(piece);
    setTimeout(() => piece.remove(), 2500);
  }

  $("confetti").append(fragment);
}

function stopTracks(stream) {
  stream?.getTracks().forEach((track) => track.stop());
}

function stopMic(g) {
  clearInterval(g.timer);
  g.source?.disconnect();
  g.silentOutput?.disconnect();
  stopTracks(g.stream);
  g.source = g.silentOutput = g.stream = g.analyser = g.wave = g.corr = null;
}

function dispose() {
  const g = game;
  game = null;
  if (!g) return;

  stopMic(g);
  if (g.audio && g.audio.state !== "closed") {
    g.audio.close().catch(() => {});
  }
}

function fail(g, error) {
  if (game !== g) return;

  dispose();
  show("home");
  $("start").disabled = $("retry").disabled = false;
  $("start").textContent = "スタート";
  $("retry").textContent = "もう一度チャレンジ";

  const messages = {
    NotAllowedError:
      "マイクが許可されていません。ブラウザーのサイト設定とiPadのマイク設定を確認してください。",
    NotFoundError:
      "使用できるマイクが見つかりませんでした。",
    NotReadableError:
      "マイクを開けませんでした。他のアプリで使用中なら閉じてから、もう一度試してください。"
  };

  $("error").textContent =
    messages[error.name] || error.message || "マイクを開始できませんでした。";
  $("error").hidden = false;
  $("error").scrollIntoView({ block: "nearest" });
}

function levelDb(g) {
  g.analyser.getFloatTimeDomainData(g.wave);
  let sum = 0;
  let energy = 0;

  for (const value of g.wave) {
    sum += value;
    energy += value * value;
  }

  const mean = sum / g.wave.length;
  const power = Math.max(0, energy / g.wave.length - mean * mean);
  return 20 * Math.log10(Math.max(Math.sqrt(power), 0.00001));
}

// 波形の繰り返し周期から声の高さを推定。
// 周期が不明瞭な区間には null を返す。
function pitchHz(g) {
  const { wave, corr } = g;
  const rate = g.audio.sampleRate;
  const minLag = Math.floor(rate / 650);
  const maxLag = Math.min(Math.ceil(rate / 65), wave.length >> 1);
  const length = wave.length - maxLag;
  let best = 0;

  for (let lag = minLag; lag <= maxLag; lag++) {
    let xy = 0;
    let xx = 0;
    let yy = 0;

    for (let i = 0; i < length; i += 4) {
      const x = wave[i];
      const y = wave[i + lag];
      xy += x * y;
      xx += x * x;
      yy += y * y;
    }

    corr[lag] = xy / (Math.sqrt(xx * yy) + 1e-10);
    best = Math.max(best, corr[lag]);
  }

  const minimum = Math.max(0.74, best * 0.9);
  for (let lag = minLag + 1; lag < maxLag; lag++) {
    if (corr[lag] >= minimum &&
        corr[lag] > corr[lag - 1] &&
        corr[lag] >= corr[lag + 1]) {
      return rate / lag;
    }
  }

  return null;
}

async function startGame() {
  if (game && game.phase !== "results") return;
  dispose();

  const g = { phase: "setup", deck: shuffle(prompts), scores: [] };
  game = g;
  $("error").hidden = true;
  $("start").disabled = $("retry").disabled = true;
  $("start").textContent = $("retry").textContent = "マイクを準備中…";

  try {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("HTTPSで公開したページをブラウザーで開いてください。");
    }

    const Audio = window.AudioContext || window.webkitAudioContext;
    if (!Audio) {
      throw new Error("このブラウザーではマイクの音を分析できません。");
    }

    g.audio = new Audio();

    // どちらかの完了を待ってからもう一方を始めるのではなく、
    // 同じタップ内で両方を要求する。
    const audioReady = g.audio.resume().then(() => true, () => false);

    const micReady = navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: false
      }
    }).then((input) => {
      // タイムアウトや画面移動の後にマイクが届いた場合はすぐに解放。
      if (game !== g) {
        stopTracks(input);
        return null;
      }
      g.stream = input;
      return input;
    });

    const input = await withTimeout(
      micReady,
      25000,
      "マイクを取得できませんでした。サイトのマイク許可を確認し、ページを開き直してください。"
    );
    if (game !== g || !input) return;

    const ready = await withTimeout(
      audioReady,
      5000,
      "マイクは取得できましたが、音声機能が起動しませんでした。ページを開き直して、もう一度スタートしてください。"
    );
    if (game !== g) return;
    if (!ready || g.audio.state !== "running") {
      throw new Error("音声機能を開始できませんでした。ページを開き直してください。");
    }

    const track = input.getAudioTracks()[0];
    if (!track || track.readyState !== "live") {
      throw new Error("有効なマイクが見つかりませんでした。");
    }
    track.addEventListener("ended", () => {
      if (game === g && g.stream === input) {
        fail(g, new Error("マイクの接続が切れました。もう一度スタートしてください。"));
      }
    });

    g.analyser = g.audio.createAnalyser();
    g.analyser.fftSize = 2048;
    g.wave = new Float32Array(g.analyser.fftSize);
    g.corr = new Float32Array((g.wave.length >> 1) + 1);
    g.source = g.audio.createMediaStreamSource(input);

    // 分析経路は動かすが、マイクの音はスピーカーから流さない。
    g.silentOutput = g.audio.createGain();
    g.silentOutput.gain.value = 0;
    g.source.connect(g.analyser);
    g.analyser.connect(g.silentOutput);
    g.silentOutput.connect(g.audio.destination);

    show("game");
    $("progress").textContent = `第 1 問 ／ ${g.deck.length} 問`;
    $("prompt").textContent = g.deck[0].text;
    $("prompt").focus();
    $("status").textContent = "カウントダウンが終わるまで待ってね。";
    $("grade").textContent = "";
    $("grade").classList.remove("blink");
    $("mode").textContent = "";
    meter(0);
    banner("明るく元気な声で伝えよう！", "場面に合う声で。準備中は静かに待ってね。");

    const noise = [];
    const begin = performance.now();
    while (game === g && performance.now() - begin < 3000) {
      noise.push(levelDb(g));
      await wait(60);
    }
    if (game !== g) return;

    const roomLevel = quantile(noise, 0.5) ?? -65;
    g.threshold = clamp(roomLevel + 9, -62, -28);

    for (const digit of ["３", "２", "１"]) {
      banner(digit, "", true);
      tone(g, 520);
      await wait(1000);
      if (game !== g) return;
    }

    banner("スタート！");
    tone(g, 850, 0, 0.24);
    confetti(22);
    await wait(600); // 効果音を発話として拾いにくくする
    if (game === g) nextRound(g);
  } catch (error) {
    fail(g, error);
  } finally {
    if (game === g) {
      $("start").disabled = $("retry").disabled = false;
      $("start").textContent = "スタート";
      $("retry").textContent = "もう一度チャレンジ";
    }
  }
}

function resetAttempt(r) {
  r.first = null;
  r.last = null;
  r.pending = null;
  r.hasPitch = false;
  r.pitchCount = 0;
  r.frames = [];
}

function nextRound(g) {
  if (g.scores.length === g.deck.length) {
    showResults(g);
    return;
  }

  const r = { item: g.deck[g.scores.length], shownLevel: 0 };
  resetAttempt(r);
  g.round = r;
  g.phase = "listening";

  $("progress").textContent = `第 ${g.scores.length + 1} 問 ／ ${g.deck.length} 問`;
  $("prompt").textContent = r.item.text;
  $("status").textContent = "お題を声に出して読んでね。";
  $("grade").textContent = "";
  $("grade").classList.remove("blink");
  $("mode").textContent = "読み終わったら、そのまま静かに待ってね。";
  banner(r.item.scene, r.item.hint);
  meter(0);
  $("prompt").focus();

  g.timer = setInterval(() => measure(g, r), config.sampleMs);
}

function addFrame(r, frame) {
  r.frames.push(frame);
  r.last = frame.time;
  if (frame.note !== null) r.pitchCount++;
}

function measure(g, r) {
  if (game !== g || g.phase !== "listening" || g.round !== r) return;

  if (g.audio.state !== "running") {
    fail(g, new Error("音声機能が中断されました。ページに戻った状態でもう一度スタートしてください。"));
    return;
  }

  const time = performance.now();
  const db = levelDb(g);
  const audible = db > g.threshold;
  const target = audible ? 100 * clamp((db - g.threshold) / 20) : 0;
  r.shownLevel += (target - r.shownLevel) * 0.35;
  meter(r.shownLevel);

  if (audible) {
    const hz = pitchHz(g);
    const frame = { time, db, note: hz === null ? null : 12 * Math.log2(hz) };

    // 単発の物音で始まらないよう、連続した入力を確認する。
    if (r.pending) {
      if (r.first === null) {
        r.first = r.pending.time;
        $("status").textContent = "聞いているよ。最後まで読んでね。";
      }
      addFrame(r, r.pending);
      r.pending = null;
      r.hasPitch = true; // この入力区間は継続中
    }

    if (r.hasPitch) addFrame(r, frame);
    else r.pending = frame;
  } else {
    r.pending = null;
    r.hasPitch = false;
  }

  if (r.first === null) return;

  const quiet = time - r.last;
  const spokenMs = r.last - r.first + config.sampleMs;
  const enough =
    r.pitchCount >= 6 &&
    r.frames.length * config.sampleMs >= 450 &&
    spokenMs >= Math.max(1000, r.item.beats * 65);

  if (!audible && quiet >= config.quietMs && enough) {
    finishRound(g, r);
  } else if ((!audible && quiet >= config.quietMs) ||
             time - r.first >= config.maxAttemptMs) {
    resetAttempt(r);
    r.shownLevel = 0;
    meter(0);
    $("status").textContent = "静かなところで、同じお題を最初から読んでね。";
  }
}

function paceScore(beats, seconds) {
  // お題の読みがなを最後まで読んだと仮定した、全体の速さ。
  const pace = beats / Math.max(seconds, 0.25);
  if (pace < 4) return clamp((pace - 1.8) / 2.2);
  if (pace > 7) return clamp((11 - pace) / 4);
  return 1;
}

function analyzeRound(r) {
  const frames = r.frames;
  const voiced = frames.filter((f) => f.note !== null);
  const seconds = (r.last - r.first + config.sampleMs) / 1000;
  const pace = paceScore(r.item.beats, seconds);

  // 絶対的な高さ、語尾が上がったか下がったかは採点しない。
  // 変化が大きいほど加点するのではなく、極端な変化だけを参考にする。
  let toneScore = null;
  if (voiced.length >= 12) {
    const notes = voiced.map((f) => f.note);
    const spread = quantile(notes, 0.85) - quantile(notes, 0.15);
    toneScore = 1 - 0.35 * clamp((spread - 8) / 7);
  }

  // 発話内の中央値との比較。録音全体の絶対音量は点数に使わない。
  const midLevel = quantile(frames.map((f) => f.db), 0.5);
  let run = 0;
  let longestRun = 0;
  let longestGap = 0;

  for (let i = 0; i < frames.length; i++) {
    if (i > 0) {
      const gap = frames[i].time - frames[i - 1].time;
      longestGap = Math.max(longestGap, gap - config.sampleMs);
      if (gap > config.sampleMs * 2) run = 0;
    }
    run = frames[i].db > midLevel + 12 ? run + 1 : 0;
    longestRun = Math.max(longestRun, run);
  }

  // 語尾の無声音を弱い声と誤認しにくいよう、有声フレームで比較。
  const cut = r.last - 450;
  const ending = voiced.filter((f) => f.time >= cut);
  const body = voiced.filter((f) => f.time < cut);
  const endingDrop = ending.length >= 4 && body.length >= 6
    ? quantile(body.map((f) => f.db), 0.5) -
      quantile(ending.map((f) => f.db), 0.5)
    : null;

  const balance = clamp(
    1 - (longestRun >= 3 ? 0.20 : 0)
      - (endingDrop === null ? 0 : 0.30 * clamp((endingDrop - 8) / 10))
  );

  // 後半に音が集中しているかの情報。単語の速さや詰まりとは別。
  const midpoint = (r.first + r.last) / 2;
  const firstHalf = frames.filter((f) => f.time < midpoint).length;
  const secondHalf = frames.length - firstHalf;
  const denseTail = firstHalf >= 6 && secondHalf >= firstHalf * 1.45;

  const parts = [[pace, 0.40], [balance, 0.30]];
  if (toneScore !== null) parts.push([toneScore, 0.30]);
  const weight = parts.reduce((sum, [, w]) => sum + w, 0);
  const score = Math.round(
    100 * parts.reduce((sum, [value, w]) => sum + value * w, 0) / weight
  );

  return { score, toneScore, pace, balance, longestGap, denseTail, endingDrop };
}

async function finishRound(g, r) {
  if (game !== g || g.phase !== "listening" || g.round !== r) return;
  g.phase = "feedback";
  clearInterval(g.timer);

  const result = analyzeRound(r);
  g.scores.push({ item: r.item, ...result });
  meter(0);

  $("status").textContent = `このお題の参考スコア：${result.score}%`;
  $("grade").textContent = rating(result.score);
  $("grade").classList.add("blink");
  $("mode").textContent = "";

  banner(
    "伝えられたね！",
    g.scores.length === g.deck.length ? "まもなく結果を表示します。" : "次のお題に進みます。"
  );

  tone(g, 660);
  tone(g, 880, 0.12);
  if (result.score >= 78) confetti(24);

  await wait(config.feedbackMs);
  if (game === g && g.phase === "feedback") nextRound(g);
}

function showResults(g) {
  stopMic(g);
  g.phase = "results";

  const average = Math.round(
    g.scores.reduce((sum, result) => sum + result.score, 0) / g.scores.length
  );
  $("total").textContent = `全体の参考スコア ${average}% ・ ${rating(average)}`;

  const pct = (value) => `${Math.round(value * 100)}%`;

  $("score-list").replaceChildren(...g.scores.map((r) => {
    const li = document.createElement("li");
    const mark = document.createElement("strong");
    mark.textContent = `${r.score}% ・ ${rating(r.score)}`;
    li.append(r.item.text, mark);

    const toneText = r.toneScore === null
      ? "高さの変化は測定不足（配点外）。"
      : `高さの変化の参考点 ${pct(r.toneScore)}。`;

    const gapText = r.longestGap >= 950
      ? `途中に約 ${(r.longestGap / 1000).toFixed(1)} 秒の無音。意味に沿った区切りか聞いて確認。`
      : "長い無音は検出されませんでした。間がないこと自体は減点しません。";

    const endingText = r.endingDrop === null
      ? "語尾の音量差は測定不足。"
      : r.endingDrop > 8
        ? "末尾付近が弱め。言葉が最後まで聞こえたか確認。"
        : "末尾付近で大きな音量低下は検出されませんでした。";

    const details = [
      `声のトーン・抑揚：${toneText} 強弱・語尾の収め方が「${r.item.scene}」に合っていたかは聞き手が確認。`,
      `速さ：${pct(r.pace)}（全文を読んだと仮定した全体の目安）。` +
        (r.denseTail ? "後半に音が集中する傾向がありました。" : "") +
        "後半だけ急いだり、ゆっくりすぎて意味が途切れたりしていないか聞いて確認。",
      `間・区切り：${gapText}`,
      `声量バランス：${pct(r.balance)}。${endingText} 一語だけ強く響いていないかも聞いて確認。`,
      "発音の明瞭さ：自動採点なし。台詞を見ずに言葉を聞き分けられたか確認。方言やアクセントの違いは減点しません。"
    ];

    for (const text of details) {
      const line = document.createElement("span");
      line.className = "note";
      line.textContent = text;
      li.append(line);
    }

    return li;
  }));

  show("results");
  $("results-title").focus();
  confetti(75);

  [523, 659, 784, 1047].forEach((hz, i) => {
    tone(g, hz, i * 0.13, i === 3 ? 0.42 : 0.2);
  });
}

$("start").addEventListener("click", startGame);
$("retry").addEventListener("click", startGame);

window.addEventListener("pagehide", () => {
  dispose();
  show("home");
  $("start").disabled = $("retry").disabled = false;
  $("start").textContent = "スタート";
  $("retry").textContent = "もう一度チャレンジ";
});
