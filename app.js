"use strict";

const $ = (selector) => document.querySelector(selector);

const prompts = [
  "失礼します。配布物を取りに来ました。入ってもいいですか",
  "おはようございます。今日もいい天気ですね",
  "お先に失礼します。お疲れ様でした",
  "少し難しいです。もう一度教えていただけないでしょうか",
  "斎藤先生。出来ました。確認してください",
  "少し頭が痛いです。休んでもいいですか"
];

const settings = {
  pauseMs: 1900,        // この時間だけ声が途切れたら自動で採点
  minVoiceMs: 350,      // 一瞬の物音だけでは採点しない
  sampleMs: 50,
  feedbackMs: 2000
};

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const clamp = (x, min = 0, max = 1) => Math.min(max, Math.max(min, x));

let audio, stream, source, analyser, samples;
let deck = [], scores = [];
let state = "idle";
let timer;
let noiseDb = -58;
let round;

function show(screen) {
  for (const id of ["home", "game", "results"]) {
    document.getElementById(id).hidden = id !== screen;
  }
}

function shuffle(items) {
  const copy = [...items];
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

function tone(freq, delay = 0, duration = 0.15) {
  if (!audio || audio.state !== "running") return;
  const oscillator = audio.createOscillator();
  const gain = audio.createGain();
  const start = audio.currentTime + delay;

  oscillator.type = "sine";
  oscillator.frequency.value = freq;
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(0.10, start + 0.025);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);

  oscillator.connect(gain);
  gain.connect(audio.destination);
  oscillator.onended = () => {
    oscillator.disconnect();
    gain.disconnect();
  };
  oscillator.start(start);
  oscillator.stop(start + duration + 0.01);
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
    piece.style.setProperty("--drift", `${Math.random() * 200 - 100}px`);
    piece.style.setProperty("--spin", `${Math.random() * 900 - 450}deg`);
    fragment.append(piece);
    setTimeout(() => piece.remove(), 2500);
  }
  $("#confetti").append(fragment);
}

async function openAudio() {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("HTTPSページをSafariで開いてください。");
  }

  const AudioContext = window.AudioContext || window.webkitAudioContext;
  if (!AudioContext) {
    throw new Error("このブラウザーは音声分析に対応していません。");
  }

  // タップ直後、マイク許可の待機より先にサウンドを有効化。
  audio ??= new AudioContext();
  await audio.resume();

  stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: false
    }
  });

  const track = stream.getAudioTracks()[0];
  track.addEventListener("ended", () => {
    if (stream?.getAudioTracks().includes(track)) {
      fail(new Error("マイクの接続が切れました。スタートからやり直してください。"));
    }
  });

  analyser = audio.createAnalyser();
  analyser.fftSize = 1024;
  samples = new Float32Array(analyser.fftSize);
  source = audio.createMediaStreamSource(stream);
  source.connect(analyser);
  // 入力をスピーカーにつながないので、自分の声は再生されません。
}

function stopMic() {
  clearInterval(timer);
  source?.disconnect();
  stream?.getTracks().forEach((track) => track.stop());
  stream = source = analyser = samples = null;
}

function readDb() {
  analyser.getFloatTimeDomainData(samples);
  let energy = 0;
  let sum = 0;
  for (const x of samples) {
    energy += x * x;
    sum += x;
  }
  const mean = sum / samples.length;
  const rms = Math.sqrt(Math.max(0, energy / samples.length - mean * mean));
  return 20 * Math.log10(Math.max(rms, 0.00001));
}

function percentile(values, fraction) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) * fraction)];
}

function displayMeter(value) {
  $("#meter").value = value;
  $("#live-score").textContent = `${value}%`;
}

async function startGame() {
  if (state !== "idle" && state !== "results") return;
  state = "setup";
  $("#start").disabled = $("#retry").disabled = true;
  $("#error").hidden = true;

  try {
    await openAudio();

    deck = shuffle(prompts);
    scores = [];
    show("game");
    $("#progress").textContent = "全６問";
    $("#prompt").textContent = "明るく元気な声で伝えよう！";
    $("#status").textContent = "準備中。今はしゃべらずに待ってね。";
    $("#grade").textContent = "";
    $("#grade").classList.remove("blink");
    $("#finish").hidden = true;
    displayMeter(0);
    $("#prompt").focus();

    // 最初の３秒間に周囲の音を測り、声の検出しきい値に使う。
    const room = [];
    const started = performance.now();
    while (state === "setup" && performance.now() - started < 3000) {
      room.push(readDb());
      await wait(60);
    }
    if (state !== "setup") return;
    noiseDb = clamp(percentile(room, 0.5), -75, -40);

    for (const number of ["３", "２", "１"]) {
      $("#prompt").textContent = number;
      $("#status").textContent = number;
      tone(520);
      await wait(1000);
      if (state !== "setup") return;
    }

    $("#prompt").textContent = "スタート！";
    $("#status").textContent = "スタート！";
    tone(850, 0, 0.24);
    confetti(22);
    await wait(650); // 開始音を声として拾いにくくする
    if (state === "setup") nextRound();
  } catch (error) {
    fail(error);
  } finally {
    $("#start").disabled = $("#retry").disabled = false;
  }
}

function nextRound() {
  if (scores.length === deck.length) {
    showResults();
    return;
  }

  const index = scores.length;
  round = { levels: [], lastVoice: 0, meter: 0, consecutive: 0 };
  $("#progress").textContent = `第 ${index + 1} 問 ／ ${deck.length} 問`;
  $("#prompt").textContent = deck[index];
  $("#status").textContent = "お題を読んでね。";
  $("#grade").textContent = "";
  $("#grade").classList.remove("blink");
  $("#finish").disabled = true;
  $("#finish").hidden = false;
  displayMeter(0);
  state = "listening";
  $("#prompt").focus();
  timer = setInterval(measure, settings.sampleMs);
}

function measure() {
  if (state !== "listening" || audio.state !== "running") return;

  const db = readDb();
  const now = performance.now();
  const threshold = Math.max(-58, noiseDb + 10);
  const audible = db > threshold;

  round.consecutive = audible ? round.consecutive + 1 : 0;
  if (round.consecutive >= 2) {
    round.levels.push(db);
    round.lastVoice = now;
  }

  const enough = round.levels.length * settings.sampleMs >= settings.minVoiceMs;
  if (enough && $("#finish").disabled) {
    $("#finish").disabled = false;
    $("#status").textContent = "その調子！";
  }

  const strength = clamp((db - threshold) / 16);
  const target = audible ? 30 + 70 * strength : 0;
  round.meter += (target - round.meter) * 0.28;
  displayMeter(Math.round(round.meter));

  if (round.lastVoice && now - round.lastVoice >= settings.pauseMs) {
    if (enough) {
      finishRound();
    } else {
      // 短い物音が何回も積み重なって採点されないようにする。
      round.levels = [];
      round.lastVoice = 0;
    }
  }
}

function finalScore(levels) {
  const median = percentile(levels, 0.5);
  const variation = percentile(levels, 0.85) - percentile(levels, 0.15);
  const seconds = levels.length * settings.sampleMs / 1000;
  const threshold = Math.max(-58, noiseDb + 10);

  const clarity = clamp((median - threshold) / 14);
  const expression = clamp(variation / 12);
  const duration = clamp(seconds / 1.5);

  return Math.round(25 + 40 * clarity + 20 * expression + 15 * duration);
}

async function finishRound() {
  if (state !== "listening" || $("#finish").disabled) return;
  state = "feedback";
  clearInterval(timer);

  const score = finalScore(round.levels);
  scores.push(score);
  displayMeter(score);
  $("#status").textContent = `このお題のスコア：${score}%`;
  $("#grade").textContent = rating(score);
  $("#grade").classList.add("blink");
  $("#finish").hidden = true;

  tone(660);
  tone(880, 0.12);
  if (score >= 78) confetti(24);

  await wait(settings.feedbackMs);
  if (state === "feedback") nextRound();
}

function showResults() {
  stopMic();
  state = "results";
  const average = Math.round(scores.reduce((sum, score) => sum + score, 0) / scores.length);
  $("#total").textContent = `全体 ${average}% ・ ${rating(average)}`;

  $("#score-list").replaceChildren(...scores.map((score, index) => {
    const item = document.createElement("li");
    const result = document.createElement("strong");
    result.textContent = `${score}% ・ ${rating(score)}`;
    item.append(deck[index], result);
    return item;
  }));

  show("results");
  $("#results-title").focus();
  confetti(75);
  [523, 659, 784, 1047].forEach((frequency, index) => {
    tone(frequency, index * 0.13, index === 3 ? 0.42 : 0.2);
  });
}

function fail(error) {
  stopMic();
  state = "idle";
  show("home");

  const messages = {
    NotAllowedError: "マイクへのアクセスが許可されていません。SafariのWebサイト設定でマイクを許可してから、もう一度スタートしてください。",
    NotFoundError: "使えるマイクが見つかりませんでした。",
    NotReadableError: "マイクを開けませんでした。ほかのアプリでマイクを使用していないか確認してください。"
  };
  $("#error").textContent = messages[error.name] || error.message || "開始できませんでした。";
  $("#error").hidden = false;
}

$("#start").addEventListener("click", startGame);
$("#retry").addEventListener("click", startGame);
$("#finish").addEventListener("click", finishRound);

window.addEventListener("pagehide", () => {
  stopMic();
  state = "idle";
  show("home");
});
