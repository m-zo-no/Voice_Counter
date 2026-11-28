"use strict";

const $ = (id) => document.getElementById(id);
const clamp = (x, min = 0, max = 1) => Math.max(min, Math.min(max, x));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const config = {
  sampleMs: 40,
  quietMs: 3000,
  feedbackMs: 2000,
  maxAttemptMs: 45000,
  baseScore: 50
};

const prompts = [
  ["失礼します。配布物を取りに来ました。入ってもいいですか",
   "しつれいしますはいふぶつをとりにきましたはいってもいいですか",
   "入室のお願い"],
  ["おはようございます。今日もいい天気ですね",
   "おはようございますきょうもいいてんきですね",
   "朝のあいさつ"],
  ["お先に失礼します。お疲れ様でした",
   "おさきにしつれいしますおつかれさまでした",
   "帰りのあいさつ"],
  ["少し難しいです。もう一度教えていただけないでしょうか",
   "すこしむずかしいですもういちどおしえていただけないでしょうか",
   "もう一度教えてほしいとき"],
  ["斎藤先生。出来ました。確認してください",
   "さいとうせんせいできましたかくにんしてください",
   "先生への報告"],
  ["少し頭が痛いです。休んでもいいですか",
   "すこしあたまがいたいですやすんでもいいですか",
   "体調が悪いとき"]
].map(([text, kana, scene]) => ({
  text,
  scene,
  beats: kana.replace(/[ゃゅょぁぃぅぇぉゎ]/g, "").length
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
  $("stage").classList.toggle("countdown", countdown);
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

function timeout(promise, ms, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    })
  ]).finally(() => clearTimeout(timer));
}

function tone(g, frequency, delay = 0, duration = 0.14) {
  if (g.audio?.state !== "running") return;

  const osc = g.audio.createOscillator();
  const gain = g.audio.createGain();
  const t = g.audio.currentTime + delay;

  osc.frequency.value = frequency;
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(0.065, t + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + duration);
  osc.connect(gain);
  gain.connect(g.audio.destination);
  osc.onended = () => {
    osc.disconnect();
    gain.disconnect();
  };
  osc.start(t);
  osc.stop(t + duration + 0.01);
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
    piece.style.setProperty("--spin", `${Math.random() * 800 - 400}deg`);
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
  g.analyser?.disconnect();
  g.silent?.disconnect();
  stopTracks(g.stream);
  g.stream = g.source = g.analyser = g.silent = null;
  g.wave = g.corr = null;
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

function setBusy(busy) {
  $("start").disabled = $("retry").disabled = busy;
  $("start").textContent = busy ? "マイクを準備中…" : "スタート";
  $("retry").textContent = busy ? "マイクを準備中…" : "もう一度チャレンジ";
}

function fail(g, error) {
  if (game !== g) return;
  dispose();
  show("home");
  setBusy(false);

  const messages = {
    NotAllowedError: "マイクが許可されていません。ブラウザーとiPadのマイク設定を確認してください。",
    NotFoundError: "使用できるマイクが見つかりませんでした。",
    NotReadableError: "マイクを開けませんでした。他のアプリで使用中なら閉じてください。"
  };

  $("error").textContent = messages[error.name] || error.message ||
    "マイクを開始できませんでした。";
  $("error").hidden = false;
  $("error").scrollIntoView({ block: "nearest" });
}

function levelDb(g) {
  g.analyser.getFloatTimeDomainData(g.wave);
  let sum = 0;
  let energy = 0;
  for (const x of g.wave) {
    sum += x;
    energy += x * x;
  }
  const n = g.wave.length;
  const power = Math.max(0, energy / n - (sum / n) ** 2);
  return 20 * Math.log10(Math.max(0.00001, Math.sqrt(power)));
}

// 波形の周期から声の高さを推定する。測れないときは null。
function pitchNote(g) {
  const { wave, corr } = g;
  const rate = g.audio.sampleRate;
  const lo = Math.max(2, Math.floor(rate / 650));
  const hi = Math.min(Math.ceil(rate / 65), wave.length >> 1);
  const n = wave.length - hi;
  let best = 0;

  for (let lag = lo; lag <= hi; lag++) {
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

  const floor = Math.max(0.74, best * 0.9);
  for (let lag = lo + 1; lag < hi; lag++) {
    if (corr[lag] >= floor && corr[lag] > corr[lag - 1] &&
        corr[lag] >= corr[lag + 1]) {
      return 12 * Math.log2(rate / lag);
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
  $("confetti").replaceChildren();
  setBusy(true);

  try {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("HTTPSで公開したページを開いてください。");
    }
    const Audio = window.AudioContext || window.webkitAudioContext;
    if (!Audio) {
      throw new Error("このブラウザーではマイクの音を分析できません。");
    }

    g.audio = new Audio();

    // iPad向け：スタートを押した同じ操作の中で両方を要求する。
    const audioReady = g.audio.resume().then(() => true, () => false);
    const micReady = navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: false
      }
    }).then((stream) => {
      if (game !== g) {
        stopTracks(stream);
        return null;
      }
      g.stream = stream;
      return stream;
    });

    const stream = await timeout(micReady, 25000,
      "マイクを取得できませんでした。サイトのマイク許可を確認してください。");
    if (game !== g || !stream) return;

    const ready = await timeout(audioReady, 5000,
      "音声機能の起動が完了しませんでした。ページを開き直してください。");
    if (game !== g) return;
    if (!ready || g.audio.state !== "running") {
      throw new Error("音声機能を起動できませんでした。ページを開き直してください。");
    }

    const track = stream.getAudioTracks()[0];
    if (!track || track.readyState !== "live") {
      throw new Error("使えるマイクが見つかりませんでした。");
    }
    track.addEventListener("ended", () => {
      if (game === g && g.stream === stream) {
        fail(g, new Error("マイクが切断されました。もう一度スタートしてください。"));
      }
    });

    g.analyser = g.audio.createAnalyser();
    g.analyser.fftSize = 2048;
    g.wave = new Float32Array(g.analyser.fftSize);
    g.corr = new Float32Array((g.wave.length >> 1) + 1);
    g.source = g.audio.createMediaStreamSource(stream);
    g.silent = g.audio.createGain();
    g.silent.gain.value = 0;
    g.source.connect(g.analyser);
    g.analyser.connect(g.silent);
    g.silent.connect(g.audio.destination);

    $("progress").textContent = `全 ${g.deck.length} 問`;
    $("prompt").textContent = "";
    $("prompt-content").hidden = true;
    $("controls").hidden = true;
    $("status").classList.remove("blink");
    banner("明るく元気に伝えよう！", "準備中は静かに待ってね。");
    show("game");
    window.scrollTo(0, 0);

    const noise = [];
    const began = performance.now();
    while (game === g && performance.now() - began < 3000) {
      noise.push(levelDb(g));
      await wait(60);
    }
    if (game !== g) return;
    g.threshold = clamp((quantile(noise, 0.5) ?? -65) + 9, -62, -28);

    for (const digit of ["３", "２", "１"]) {
      banner(digit, "", true);
      tone(g, 520);
      await wait(1000);
      if (game !== g) return;
    }

    // 開始音のみ。ここでは紙吹雪を出さない。
    tone(g, 850, 0, 0.12);
    nextRound(g, true);
  } catch (error) {
    fail(g, error);
  } finally {
    if (game === g) setBusy(false);
  }
}

function resetAttempt(r) {
  r.first = null;
  r.last = null;
  r.pending = null;
  r.active = false;
  r.pitchCount = 0;
  r.frames = [];
}

function nextRound(g, firstRound = false) {
  if (game !== g) return;
  clearInterval(g.timer);

  if (g.scores.length === g.deck.length) {
    showResults(g);
    return;
  }

  const index = g.scores.length;
  const r = { item: g.deck[index] };
  resetAttempt(r);
  g.round = r;
  g.phase = "listening";

  $("progress").textContent = `第 ${index + 1} 問 ／ ${g.deck.length} 問`;
  $("prompt").textContent = r.item.text;
  $("prompt-content").hidden = false;
  $("controls").hidden = false;
  $("status").classList.remove("blink");
  $("status").textContent = "読み終わったら、そのまま静かに待ってね。";
  $("next").textContent = index === g.deck.length - 1
    ? "結果を見る" : "次のお題へ";

  const hint = "声に抑揚をつけて、最後の言葉を少し上げてみよう。";
  banner(firstRound ? "スタート！" : r.item.scene, hint);
  $("prompt").focus({ preventScroll: true });

  if (firstRound) {
    setTimeout(() => {
      if (game === g && g.round === r && g.phase === "listening") {
        banner(r.item.scene, hint);
      }
    }, 1100);
  }

  // 開始音を、読み上げと取り違えにくくする。
  const listenAfter = performance.now() + (firstRound ? 160 : 0);
  g.timer = setInterval(() => {
    if (performance.now() >= listenAfter) measure(g, r);
  }, config.sampleMs);
}

function addFrame(r, frame) {
  r.frames.push(frame);
  r.last = frame.time;
  if (frame.note !== null) r.pitchCount++;
}

function enoughVoice(r) {
  if (r.first === null || r.last === null) return false;
  const duration = r.last - r.first + config.sampleMs;
  return r.pitchCount >= 6 &&
    r.frames.length * config.sampleMs >= 450 &&
    duration >= Math.max(950, r.item.beats * 65);
}

function measure(g, r) {
  if (game !== g || g.round !== r || g.phase !== "listening") return;
  if (g.audio.state !== "running") {
    fail(g, new Error("音声機能が中断されました。もう一度スタートしてください。"));
    return;
  }

  const time = performance.now();
  const db = levelDb(g);
  const audible = db > g.threshold;

  if (audible) {
    const frame = { time, db, note: pitchNote(g) };

    // 単発の物音を除くため、連続した入力があってから記録する。
    if (r.pending) {
      if (r.first === null) {
        r.first = r.pending.time;
        $("status").textContent = "聞いているよ。最後まで読んでね。";
      }
      addFrame(r, r.pending);
      r.pending = null;
      r.active = true;
    }

    if (r.active) addFrame(r, frame);
    else r.pending = frame;
  } else {
    r.pending = null;
    r.active = false;
  }

  if (r.first === null) return;

  const quiet = !audible && time - r.last >= config.quietMs;
  if (quiet && enoughVoice(r)) {
    finishRound(g, r, false);
  } else if (quiet || time - r.first >= config.maxAttemptMs) {
    resetAttempt(r);
    $("status").textContent =
      "声を十分に測れませんでした。もう一度読むか、ボタンで進めます。";
  }
}

function analyzeRound(r) {
  const voiced = r.frames.filter((f) => f.note !== null);

  // 前後から孤立した大きな変化を除いて、声の高さの測定ミスを減らす。
  const pitch = voiced.filter((f, i) => {
    const a = voiced[i - 1];
    const b = voiced[i + 1];
    if (!a || !b || b.time - a.time > 125) return true;
    return !(Math.abs(a.note - b.note) < 3 &&
             Math.abs(f.note - a.note) > 8 &&
             Math.abs(f.note - b.note) > 8);
  });

  const notes = pitch.map((f) => f.note);
  const spread = notes.length >= 12
    ? quantile(notes, 0.85) - quantile(notes, 0.15) : null;
  const expression = spread === null ? 0
    : 24 * clamp((spread - 3) / 4) - 6 * clamp((spread - 10) / 5);

  const lastPitch = pitch[pitch.length - 1];
  const tail = lastPitch && r.last - lastPitch.time <= 240
    ? pitch.filter((f) => lastPitch.time - f.time <= 540) : [];

  let rise = null;
  if (tail.length >= 7 && tail[tail.length - 1].time - tail[0].time >= 240) {
    const n = Math.floor(tail.length / 3);
    rise = quantile(tail.slice(-n).map((f) => f.note), 0.5) -
      quantile(tail.slice(0, n).map((f) => f.note), 0.5);
  }

  const ending = rise === null ? 0
    : 19 * clamp((rise - 0.7) / 3) -
      7 * clamp((-rise - 0.8) / 3) -
      4 * clamp((rise - 7) / 5);

  const levels = voiced.map((f) => f.db);
  const dynamics = levels.length >= 12
    ? quantile(levels, 0.85) - quantile(levels, 0.20) : null;
  const articulation = dynamics === null ? 0
    : 7 * clamp((dynamics - 6) / 7) - 5 * clamp((dynamics - 18) / 9);

  const body = voiced.filter((f) => f.time < r.last - 430);
  const end = voiced.filter((f) => f.time >= r.last - 430);
  const drop = body.length >= 8 && end.length >= 4
    ? quantile(body.map((f) => f.db), 0.5) -
      quantile(end.map((f) => f.db), 0.5) : null;
  const fadePenalty = drop === null ? 0 : 8 * clamp((drop - 8) / 10);

  const seconds = (r.last - r.first + config.sampleMs) / 1000;
  const pace = r.item.beats / Math.max(seconds, 0.25);
  const pacePenalty = 10 * Math.max(
    clamp((3.7 - pace) / 2),
    clamp((pace - 7.2) / 4)
  );

  const score = Math.round(clamp(
    config.baseScore + expression + ending + articulation -
      fadePenalty - pacePenalty,
    0, 100
  ));

  return { score, spread, rise, dynamics, drop, pacePenalty };
}

function finishRound(g, r, manual) {
  if (game !== g || g.round !== r || g.phase !== "listening") return;

  // 先に状態を変え、自動判定とボタンが重なっても一度だけ記録する。
  g.phase = "feedback";
  clearInterval(g.timer);

  const result = enoughVoice(r) ? analyzeRound(r) : { score: null };
  g.scores.push({ item: r.item, ...result });

  // ボタンで進むときは、２秒待たずに切り替える。
  if (manual) {
    nextRound(g);
    return;
  }

  const last = g.scores.length === g.deck.length;
  $("status").textContent =
    `参考スコア：${result.score}% ・ ${rating(result.score)}`;
  $("status").classList.add("blink");
  banner("伝えられたね！",
    last ? "まもなく結果を表示します。" : "次のお題に進みます。");

  tone(g, 660);
  tone(g, 880, 0.12);
  if (result.score >= 78) confetti(28);

  setTimeout(() => {
    if (game === g && g.round === r && g.phase === "feedback") {
      nextRound(g);
    }
  }, config.feedbackMs);
}

function appendNote(li, text) {
  const line = document.createElement("span");
  line.className = "note";
  line.textContent = text;
  li.append(line);
}

function showResults(g) {
  stopMic(g);
  g.phase = "results";

  const scored = g.scores.filter((r) => r.score !== null);
  const average = scored.length ? Math.round(
    scored.reduce((sum, r) => sum + r.score, 0) / scored.length
  ) : null;

  $("total").textContent = average === null
    ? `採点できたお題：0／${g.deck.length}問`
    : `全体の参考スコア：${average}% ・ ${rating(average)}（${scored.length}／${g.deck.length}問）`;

  $("score-list").replaceChildren(...g.scores.map((r) => {
    const li = document.createElement("li");
    const mark = document.createElement("strong");
    mark.textContent = r.score === null
      ? "未採点"
      : `${r.score}% ・ ${rating(r.score)}`;
    li.append(r.item.text, mark);

    if (r.score === null) {
      appendNote(li, "採点に必要な声が取れる前に進みました。全体平均には含めません。");
      return li;
    }

    appendNote(li, r.spread === null ? "抑揚：測定不足。"
      : r.spread < 3 ? "抑揚：高さの変化は小さめ。"
      : r.spread > 10 ? "抑揚：高さの変化が大きめ。自然な変化を意識しよう。"
      : "抑揚：声の高さに変化がありました。");

    appendNote(li, r.rise === null ? "語尾：高さを測定できませんでした。"
      : r.rise >= 1.3 ? "語尾：上がる動きがありました。⤴️"
      : r.rise <= -1.3 ? "語尾：下がる動きがありました。"
      : "語尾：高さの変化は小さめ。");

    appendNote(li, r.dynamics === null ? "強弱：測定不足。"
      : r.dynamics < 6 ? "強弱：声の強さの変化は小さめ。"
      : r.dynamics > 18 ? "強弱：一部が強く響きすぎていないか確認。"
      : "強弱：声の強さに変化がありました。");

    if (r.drop !== null && r.drop > 8) {
      appendNote(li, "声の届き方：末尾付近が弱めでした。");
    }
    if (r.pacePenalty >= 1) {
      appendNote(li, "速さ：急ぎすぎず、ゆっくりになりすぎず読もう。");
    }
    appendNote(li, "発音や言葉の区切りは、聞き手と確認しましょう。");
    return li;
  }));

  show("results");
  $("results-title").focus();
  confetti(75);
  [523, 659, 784, 1047].forEach((hz, i) => {
    tone(g, hz, i * 0.13, i === 3 ? 0.42 : 0.20);
  });
}

$("start").addEventListener("click", startGame);
$("retry").addEventListener("click", startGame);

$("next").addEventListener("click", () => {
  const g = game;
  if (!g) return;

  if (g.phase === "listening") {
    finishRound(g, g.round, true);
  } else if (g.phase === "feedback") {
    // すでに採点済みなら、同じお題を記録せずに次へ進む。
    nextRound(g);
  }
});

window.addEventListener("pagehide", () => {
  dispose();
  show("home");
  setBusy(false);
});
