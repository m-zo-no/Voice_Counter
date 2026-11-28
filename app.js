"use strict";

const $ = (id) => document.getElementById(id);

const prompts = [
  {
    text: "失礼します。配布物を取りに来ました。入ってもいいですか",
    kana: "しつれいしますはいふぶつをとりにきましたはいってもいいですか",
    endings: ["入ってもいいですか", "はいってもいいですか"]
  },
  {
    text: "おはようございます。今日もいい天気ですね",
    kana: "おはようございますきょうもいいてんきですね",
    endings: ["いい天気ですね", "良い天気ですね", "いいてんきですね"]
  },
  {
    text: "お先に失礼します。お疲れ様でした",
    kana: "おさきにしつれいしますおつかれさまでした",
    endings: ["お疲れ様でした", "お疲れさまでした", "おつかれさまでした"]
  },
  {
    text: "少し難しいです。もう一度教えていただけないでしょうか",
    kana: "すこしむずかしいですもういちどおしえていただけないでしょうか",
    endings: ["いただけないでしょうか", "頂けないでしょうか"]
  },
  {
    text: "斎藤先生。出来ました。確認してください",
    kana: "さいとうせんせいできましたかくにんしてください",
    endings: ["確認してください", "確認して下さい", "かくにんしてください"]
  },
  {
    text: "少し頭が痛いです。休んでもいいですか",
    kana: "すこしあたまがいたいですやすんでもいいですか",
    endings: ["休んでもいいですか", "やすんでもいいですか"]
  }
].map((item) => ({
  ...item,
  beats: Array.from(item.kana.replace(/[ゃゅょぁぃぅぇぉゎ]/g, "")).length
}));

const config = {
  sampleMs: 50,
  recognizedPauseMs: 850,   // 末尾を認識できた場合の無音
  fallbackPauseMs: 2800,    // 認識なし・認識漏れの場合の無音
  feedbackMs: 2000,
  maxSpeechMs: 25000        // 周囲の音が続く場合などの区切り
};

const SpeechRecognition =
  window.SpeechRecognition || window.webkitSpeechRecognition;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const clamp = (x, min = 0, max = 1) => Math.max(min, Math.min(max, x));
const normalize = (s) =>
  s.normalize("NFKC").replace(/[\p{P}\p{S}\s]/gu, "");

let audio, stream, source, analyser, wave;
let game = null;

function show(id) {
  for (const name of ["home", "game", "results"]) {
    $(name).hidden = name !== id;
  }
}

function shuffle(list) {
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function rating(n) {
  if (n >= 90) return "最高！";
  if (n >= 78) return "とてもいいね！";
  if (n >= 63) return "いいね！";
  if (n >= 45) return "ふつう";
  return "がんばろう";
}

function meter(n) {
  const value = Math.round(clamp(n, 0, 100));
  $("meter").value = value;
  $("live").textContent = `${value}%`;
}

function tone(hz, delay = 0, duration = 0.16) {
  if (audio?.state !== "running") return;
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  const t = audio.currentTime + delay;
  osc.frequency.value = hz;
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(0.075, t + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + duration);
  osc.connect(gain);
  gain.connect(audio.destination);
  osc.onended = () => { osc.disconnect(); gain.disconnect(); };
  osc.start(t);
  osc.stop(t + duration + 0.01);
}

function confetti(count) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const colors = ["#ff7097", "#ffca47", "#39b99b", "#9369e9", "#51aaf6"];
  for (let i = 0; i < count; i++) {
    const p = document.createElement("i");
    p.className = "piece";
    p.style.left = `${Math.random() * 100}%`;
    p.style.backgroundColor = colors[i % colors.length];
    p.style.setProperty("--time", `${1 + Math.random() * 1.4}s`);
    p.style.setProperty("--drift", `${Math.random() * 160 - 80}px`);
    p.style.setProperty("--spin", `${Math.random() * 900 - 450}deg`);
    $("confetti").append(p);
    setTimeout(() => p.remove(), 2500);
  }
}

function quantile(values, p) {
  if (!values.length) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.round((sorted.length - 1) * p)];
}

function levelDb() {
  analyser.getFloatTimeDomainData(wave);
  let sum = 0;
  let energy = 0;
  for (const x of wave) {
    sum += x;
    energy += x * x;
  }
  const mean = sum / wave.length;
  const rms = Math.sqrt(Math.max(0, energy / wave.length - mean * mean));
  return 20 * Math.log10(Math.max(rms, 0.00001));
}

// 音の波が繰り返す周期から声の高さを推定。
// 周期がはっきりしない無声音や物音には null を返す。
function pitchHz() {
  const rate = audio.sampleRate;
  const minLag = Math.floor(rate / 650);
  const maxLag = Math.min(Math.ceil(rate / 65), wave.length >> 1);
  const n = wave.length - maxLag;
  const corr = new Float32Array(maxLag + 1);
  let best = 0;

  for (let lag = minLag; lag <= maxLag; lag++) {
    let xy = 0, xx = 0, yy = 0;
    for (let i = 0; i < n; i += 4) {
      const x = wave[i];
      const y = wave[i + lag];
      xy += x * y;
      xx += x * x;
      yy += y * y;
    }
    corr[lag] = xy / (Math.sqrt(xx * yy) + 1e-10);
    best = Math.max(best, corr[lag]);
  }

  // 最初の十分に強い山を選び、倍音による誤検出を抑える。
  const threshold = Math.max(0.72, best * 0.9);
  for (let lag = minLag + 1; lag < maxLag; lag++) {
    if (corr[lag] >= threshold &&
        corr[lag] > corr[lag - 1] &&
        corr[lag] >= corr[lag + 1]) {
      return rate / lag;
    }
  }
  return null;
}

function stopRecognition(r) {
  const rec = r?.recognizer;
  if (!rec) return;
  r.recognizer = null;
  rec.onstart = rec.onresult = rec.onerror = rec.onend = null;
  try { rec.abort(); } catch {}
}

function stopMic() {
  source?.disconnect();
  stream?.getTracks().forEach((track) => track.stop());
  stream = source = analyser = wave = null;
}

function dispose() {
  if (game) {
    clearInterval(game.timer);
    stopRecognition(game.round);
  }
  game = null;
  stopMic();
}

function fail(g, message) {
  if (game !== g) return;
  dispose();
  show("home");
  $("start").disabled = $("retry").disabled = false;
  $("error").textContent = message;
  $("error").hidden = false;
}

async function startGame() {
  if (game && game.phase !== "results") return;

  const g = {
    phase: "setup",
    deck: shuffle(prompts),
    scores: [],
    recognition: Boolean($("use-recognition").checked && SpeechRecognition)
  };
  game = g;
  $("error").hidden = true;
  $("start").disabled = $("retry").disabled = true;

  try {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("HTTPSで公開したページをSafariで開いてください。");
    }
    const Audio = window.AudioContext || window.webkitAudioContext;
    if (!Audio) throw new Error("このブラウザーは音の分析に対応していません。");

    audio ??= new Audio();
    await audio.resume();
    if (game !== g) return;

    const input = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: false }
    });
    if (game !== g) {
      input.getTracks().forEach((track) => track.stop());
      return;
    }

    stream = input;
    input.getAudioTracks()[0]?.addEventListener("ended", () => {
      if (stream === input) fail(g, "マイクの接続が切れました。もう一度スタートしてください。");
    });

    analyser = audio.createAnalyser();
    analyser.fftSize = 2048;
    wave = new Float32Array(analyser.fftSize);
    source = audio.createMediaStreamSource(input);
    source.connect(analyser); // マイクの音はスピーカーへ出さない。

    show("game");
    $("progress").textContent = "全６問";
    $("prompt").textContent = "明るく元気な声で伝えよう！";
    $("prompt").focus();
    $("status").textContent = "準備中。静かに待ってね。";
    $("grade").textContent = "";
    $("grade").classList.remove("blink");
    $("mode").textContent = "";
    meter(0);

    const noise = [];
    const begin = performance.now();
    while (game === g && performance.now() - begin < 3000) {
      noise.push(levelDb());
      await wait(60);
    }
    if (game !== g) return;
    g.threshold = Math.max(-61, clamp(quantile(noise, 0.5), -78, -35) + 9);

    for (const n of ["３", "２", "１"]) {
      $("prompt").textContent = n;
      $("status").textContent = n;
      tone(520);
      await wait(1000);
      if (game !== g) return;
    }

    $("prompt").textContent = "スタート！";
    $("status").textContent = "スタート！";
    tone(850, 0, 0.24);
    confetti(22);
    await wait(550);
    if (game === g) nextRound(g);
  } catch (error) {
    fail(g, error.name === "NotAllowedError"
      ? "マイクが許可されていません。Safariの設定でマイクを許可してください。"
      : error.message || "マイクを開始できませんでした。");
  } finally {
    if (game === g) $("start").disabled = $("retry").disabled = false;
  }
}

function startRecognition(g, r) {
  if (!g.recognition || g.phase !== "listening" || g.round !== r) return;

  let rec;
  try {
    rec = new SpeechRecognition();
    rec.lang = "ja-JP";
    rec.continuous = true;
    rec.interimResults = true;
    r.recognizer = rec;

    const current = () =>
      game === g && g.phase === "listening" && r.recognizer === rec;

    rec.onstart = () => {
      if (current()) $("mode").textContent = "日本語の音声認識を使用中";
    };

    rec.onresult = (event) => {
      if (!current()) return;
      let text = "";
      for (let i = 0; i < event.results.length; i++) {
        text += event.results[i][0].transcript;
      }
      const heard = normalize(text);

      // 完全一致を要求せず、表記の違いを許容する。
      // 末尾だけを言った場合の誤判定を減らすため、文字数も確認。
      r.endHeard =
        heard.length >= Math.ceil(normalize(r.item.text).length * 0.55) &&
        r.item.endings.some((ending) => heard.endsWith(normalize(ending)));
    };

    rec.onerror = (event) => {
      if (!current() || event.error === "no-speech") return;
      if (["not-allowed", "service-not-allowed", "audio-capture",
           "language-not-supported"].includes(event.error)) {
        g.recognition = false;
      }
      stopRecognition(r);
      $("mode").textContent = "音の分析だけで自動判定中";
    };

    rec.onend = () => {
      if (!current()) return;
      r.recognizer = null;
      $("mode").textContent = r.endHeard
        ? "お題の末尾を認識しました"
        : "音の分析だけで自動判定中";
    };

    rec.start();
  } catch {
    stopRecognition(r);
    $("mode").textContent = "音の分析だけで自動判定中";
  }
}

function nextRound(g) {
  if (g.scores.length === g.deck.length) {
    showResults(g);
    return;
  }

  const r = {
    item: g.deck[g.scores.length],
    first: null,
    last: null,
    streakStart: 0,
    streak: 0,
    voicedMs: 0,
    pitches: [],
    endHeard: false
  };
  g.round = r;
  g.phase = "listening";

  $("progress").textContent = `第 ${g.scores.length + 1} 問 ／ ${g.deck.length} 問`;
  $("prompt").textContent = r.item.text;
  $("status").textContent = "お題を声に出して読んでね。";
  $("grade").textContent = "";
  $("grade").classList.remove("blink");
  $("mode").textContent = g.recognition
    ? "音声認識を準備中"
    : "音の分析だけで自動判定中";
  meter(0);
  $("prompt").focus();

  startRecognition(g, r);
  g.timer = setInterval(() => measure(g, r), config.sampleMs);
}

function paceScore(beats, seconds) {
  const pace = beats / Math.max(seconds, 0.25);
  // 1秒あたり4～7拍を満点帯とする、練習用の設定。
  if (pace < 4) return clamp((pace - 1.8) / 2.2);
  if (pace > 7) return clamp((11 - pace) / 4);
  return 1;
}

function pitchScores(r) {
  const values = r.pitches.map((p) => p.note);
  let lift = 0.5;
  let ending = 0.5;
  let endingMeasured = false;

  if (values.length >= 8) {
    // 本人の中央値よりどれくらい上に声が動いたかを測る。
    const upper = quantile(values, 0.9) - quantile(values, 0.5);
    lift = 0.35 + 0.65 * clamp(upper / 3.5);
  }

  if (r.pitches.length && r.last !== null) {
    const tail = r.pitches.filter((p) => p.time >= r.last - 650);
    if (tail.length >= 6) {
      const third = Math.floor(tail.length / 3);
      const early = quantile(tail.slice(0, third).map((p) => p.note), 0.5);
      const late = quantile(tail.slice(-third).map((p) => p.note), 0.5);
      ending = clamp(0.5 + (late - early) / 6);
      endingMeasured = true;
    }
  }
  return { lift, ending, endingMeasured };
}

function measure(g, r) {
  if (game !== g || g.phase !== "listening" || g.round !== r ||
      audio?.state !== "running") return;

  const now = performance.now();
  const db = levelDb();

  if (db > g.threshold) {
    if (r.streak === 0) r.streakStart = now;
    r.streak++;
  } else {
    r.streak = 0;
  }

  if (r.streak >= 2) {
    if (r.first === null) {
      r.first = r.streakStart;
      $("status").textContent = "聞いているよ。語尾まで届けよう！";
    }
    r.last = now;
    r.voicedMs += config.sampleMs;
    const hz = pitchHz();
    if (hz !== null) r.pitches.push({ time: now, note: 12 * Math.log2(hz) });
  }

  if (r.first === null) return;

  if (r.streak >= 2) {
    const energy = clamp((db - g.threshold) / 13);
    const { lift } = pitchScores(r);
    meter(100 * (0.55 * energy + 0.45 * lift));
  }

  const quietMs = now - r.last;
  const spokenMs = r.last - r.first + config.sampleMs;
  const enough = r.voicedMs >= 400;
  const timedOut = now - r.first >= config.maxSpeechMs;

  // 短い物音や、文の途中の一息だけでは進みにくくする。
  const plausibleFallback =
    spokenMs >= Math.max(1000, r.item.beats * 70);

  if (enough && (
    (r.endHeard && quietMs >= config.recognizedPauseMs) ||
    (plausibleFallback && quietMs >= config.fallbackPauseMs) ||
    timedOut
  )) {
    finishRound(g, r);
  } else if (quietMs >= config.fallbackPauseMs) {
    r.first = r.last = null;
    r.voicedMs = 0;
    r.pitches = [];
    r.endHeard = false;
    meter(0);
    $("status").textContent = "お題を最初から読んでね。";
  }
}

async function finishRound(g, r) {
  if (game !== g || g.phase !== "listening" || g.round !== r) return;
  g.phase = "feedback";
  clearInterval(g.timer);
  stopRecognition(r);

  const seconds = (r.last - r.first + config.sampleMs) / 1000;
  const pace = paceScore(r.item.beats, seconds);
  const { lift, ending, endingMeasured } = pitchScores(r);
  const score = Math.round(100 * (0.35 * lift + 0.35 * pace + 0.30 * ending));

  g.scores.push({ item: r.item, score, lift, pace, ending, endingMeasured });
  meter(score);
  $("status").textContent = `このお題のスコア：${score}%`;
  $("grade").textContent = rating(score);
  $("grade").classList.add("blink");

  tone(660);
  tone(880, 0.12);
  if (score >= 78) confetti(24);

  await wait(config.feedbackMs);
  if (game === g && g.phase === "feedback") nextRound(g);
}

function showResults(g) {
  stopMic();
  g.phase = "results";
  const average = Math.round(
    g.scores.reduce((sum, result) => sum + result.score, 0) / g.scores.length
  );

  $("total").textContent = `全体 ${average}% ・ ${rating(average)}`;
  $("score-list").replaceChildren(...g.scores.map((r) => {
    const li = document.createElement("li");
    const score = document.createElement("strong");
    const detail = document.createElement("span");
    const pct = (n) => `${Math.round(n * 100)}%`;
    score.textContent = `${r.score}% ・ ${rating(r.score)}`;
    detail.className = "note";
    detail.textContent =
      `抑揚 ${pct(r.lift)} ／ 速さ ${pct(r.pace)} ／ ` +
      (r.endingMeasured ? `語尾 ${pct(r.ending)}` : "語尾：測定不足（中間点）");
    li.append(r.item.text, score, detail);
    return li;
  }));

  show("results");
  $("results-title").focus();
  confetti(75);
  [523, 659, 784, 1047].forEach((hz, i) => {
    tone(hz, i * 0.13, i === 3 ? 0.42 : 0.2);
  });
}

$("start").addEventListener("click", startGame);
$("retry").addEventListener("click", startGame);

window.addEventListener("pagehide", () => {
  dispose();
  show("home");
  $("start").disabled = $("retry").disabled = false;
});
