// features.js ver.01.01 : 英単語クエスト【英検版】 追加機能（01.02: メッセージ✉・バグ報告を追加／01.01: 発音の読み上げ(TTS)）
//   下タブ（ホーム／学習／ガチャ／ミッション／メニュー）・新ホーム（あいさつ／今日の目標／7日カレンダー／続きから／苦手復習）
//   ログインボーナス（週7日）・デイリーミッション（毎日3つ＋全達成ボーナス）・ガチャ天井(30回でSSR以上)と10連SR以上確定
//   装備画面（スロット表示／前回と同じ装備）・PWA（ホーム画面に追加／オフライン起動／更新通知）
//
// 【運用ルール】 index.html は今後ほぼ編集しない。画面の変更・機能追加はこのファイルに書く。
//   ・バージョンを変えるときは、下の APP_VERSION だけを書き換える（メニュー表示・Service Workerのキャッシュ名に反映される）
//   ・既存の関数は「const _元 = App.xxx; App.xxx = function(){ ... _元.apply(this, arguments) ... }」の形で包んで拡張する
//   ・サーバー(eiken-service)に保存される進捗は state.ext（このファイルが使う追加データ）に入る
(function () {
"use strict";
const APP_VERSION = "01.02";   // ★ 公開のたびに、ここだけを変更する
const $ = id => document.getElementById(id);
const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const jst = ms => new Date(ms + 9 * 3600e3).toISOString().slice(0, 10);   // 日本時間の日付 YYYY-MM-DD
const today = () => jst(Date.now());
const gameDay = () => jst(Date.now() - 4 * 3600e3);                        // 4:00までは前日扱い（ログインボーナス用）

/* ================= 追加データ（SAVE.ext）：サーバーにも同期される ================= */
function ext() {
  const e = SAVE.ext = SAVE.ext || {};
  e.lb = e.lb || { ws: "", stamps: 0, last: "" };
  e.dm = e.dm || { date: "", p: {}, claimed: {}, bonus: false };
  e.dayLog = e.dayLog || {};
  e.bonusPt = e.bonusPt || 0;     // ログボ・デイリーで得たPTの累計（サーバーが不正な増加を見張る）
  e.pity = e.pity || 0;
  e.lastEquip = e.lastEquip || [];
  return e;
}
function commit(ms) { Sync.markDirty(); persist(); Sync.scheduleFlush(ms || 1500); }
function grantPt(n) { SAVE.player.pt += n; ext().bonusPt += n; }

// 既存の保存・読込に ext を通す
const _snap = snapshotState;
snapshotState = function () { const o = _snap.apply(this, arguments); o.ext = JSON.parse(JSON.stringify(ext())); return o; };
const _apply = applyServerState;
applyServerState = function (st) { _apply.apply(this, arguments); if (st && st.ext) SAVE.ext = JSON.parse(JSON.stringify(st.ext)); };
const _rec = Sync.reconcile;
Sync.reconcile = function (res) {      // 先生側で進捗がリセットされた時は、追加データも初期化する
  const reset = SAVE.hasSave && !res.state && SAVE.sync.rev > res.rev;
  const r = _rec.apply(this, arguments);
  if (reset) SAVE.ext = {};
  return r;
};

/* ================= ログインボーナス（月曜4:00リセット） ================= */
const LB = [10, 10, 15, 15, 20, 20, 50];
function weekStart(day) { const d = new Date(day + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() - (d.getUTCDay() + 6) % 7); return d.toISOString().slice(0, 10); }
function lbState() {
  const s = ext().lb, ws = weekStart(gameDay());
  if (s.ws !== ws) { s.ws = ws; s.stamps = 0; s.last = ""; }
  return s;
}
window.fxLb = function () {
  const s = lbState(); if (s.last === gameDay() || s.stamps >= 7) return;
  const r = LB[s.stamps]; grantPt(r); s.stamps++; s.last = gameDay();
  commit(); toast("🎁 ログインボーナス ✦" + r + "PT 獲得！"); refreshMission();
};

/* ================= デイリーミッション（0:00更新・日付×生徒番号で固定） ================= */
const MP = [
  { id: "c10", m: "correct", n: 10, t: "10問正解する", r: 15, tier: 0 },
  { id: "play1", m: "play", n: 1, t: "学習を1回完了する", r: 15, tier: 0 },
  { id: "c20", m: "correct", n: 20, t: "20問正解する", r: 20, tier: 1 },
  { id: "weak5", m: "weak", n: 5, t: "苦手な単語を5回正解する", r: 20, tier: 1 },
  { id: "spell5", m: "spell", n: 5, t: "スペル入力で5問正解する", r: 20, tier: 1 },
  { id: "combo5", m: "combo", n: 1, t: "1回のプレイで5コンボを達成", r: 30, tier: 2 },
  { id: "perfect", m: "perfect", n: 1, t: "全問正解でクリアする", r: 30, tier: 2 },
  { id: "endless10", m: "endless", n: 1, t: "エンドレスで10問以上正解する", r: 30, tier: 2 }];
const BONUS_ALL = 30;
function seed(s) { let h = 2166136261; for (const c of s) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }
function todays() {
  const d = today(), n = (Sync.auth && Sync.auth.number) || "";
  return [0, 1, 2].map(t => { const l = MP.filter(x => x.tier === t); return l[seed(d + n + t) % l.length]; });
}
function mState() {
  const m = ext().dm, d = today();
  if (m.date !== d) { m.date = d; m.p = {}; m.claimed = {}; m.bonus = false; }
  return m;
}
const mAdd = (k, n) => { const m = mState(); m.p[k] = (m.p[k] || 0) + n; };
function dayAdd() {
  const L = ext().dayLog, d = today();
  L[d] = (L[d] || 0) + 1;
  const ks = Object.keys(L).sort();
  while (ks.length > 30) delete L[ks.shift()];
}
window.fxDm = function (id) {
  const m = mState(), d = todays().find(x => x.id === id);
  if (!d || m.claimed[id] || (m.p[d.m] || 0) < d.n) return;
  m.claimed[id] = true; grantPt(d.r); commit(); toast("🎁 ✦" + d.r + "PT 獲得！"); refreshMission();
};
window.fxDmBonus = function () {
  const m = mState(); if (m.bonus || !todays().every(d => m.claimed[d.id])) return;
  m.bonus = true; grantPt(BONUS_ALL); commit(); toast("🎉 全達成ボーナス ✦" + BONUS_ALL + "PT 獲得！"); refreshMission();
};
function readyCount() {
  const s = lbState(), m = mState(), ds = todays();
  let n = (s.last !== gameDay() && s.stamps < 7) ? 1 : 0;
  ds.forEach(d => { if ((m.p[d.m] || 0) >= d.n && !m.claimed[d.id]) n++; });
  if (!m.bonus && ds.every(d => m.claimed[d.id])) n++;
  return n;
}

// 回答ごと・終了ごとの集計（既存関数を包む。既存コードは無変更）
const _ra = App.resolveAnswer;
App.resolveAnswer = function (correct, word) {
  let weak = false, before = 0;
  try { const st = SAVE.stats[word.id]; if (st) { before = st.correct; weak = st.shown >= 5 && st.correct / st.shown <= 0.75; } } catch (e) {}
  const r = _ra.apply(this, arguments);
  try {
    const st = SAVE.stats[word.id];
    if (st && st.correct > before) {           // 保険証などで無効化された分は数えない
      mState(); mAdd("correct", 1); dayAdd();
      if (weak) mAdd("weak", 1);
      if (this.session && this.session.mode && this.session.mode.id === "spell") mAdd("spell", 1);
    }
  } catch (e) {}
  return r;
};
const _fs = App.finishSession;
App.finishSession = function () {
  const s = this.session, was = !!(s && !s.finished);
  const r = _fs.apply(this, arguments);
  try {
    if (was && s.finished && s.answerTimes.length > 0) {
      const tot = s.answerTimes.length;
      mState(); mAdd("play", 1);
      if (s.comboMax >= 5) mAdd("combo", 1);
      if (!s.endless && s.correctCount === tot) mAdd("perfect", 1);
      if (s.endless && s.correctCount >= 10) mAdd("endless", 1);
      commit(600);
    }
  } catch (e) {}
  return r;
};
// 「続きから」用に、最後に遊んだ条件を覚える
const _bq = App.beginQuiz;
App.beginQuiz = function () {
  const r = _bq.apply(this, arguments);
  try {
    const s = this.session;
    if (s && !s.finished) {
      const e = ext();
      e.lastPlay = Object.assign({}, s.nav);
      e.lastEquip = (s.items || []).slice(0, 3);
      Sync.markDirty(); persist();
    }
  } catch (e) {}
  return r;
};

/* ================= スタイル ================= */
(function () {
  const st = document.createElement("style");
  st.textContent = `
@keyframes fxWiggle{0%,55%,100%{transform:rotate(0)}62%{transform:rotate(-5deg)}70%{transform:rotate(5deg)}78%{transform:rotate(-3deg)}86%{transform:rotate(3deg)}}
@keyframes fxGlow{50%{box-shadow:0 0 14px 3px rgba(227,182,83,.7)}}
@keyframes hmFloat{50%{transform:translateY(-4px)}}
.fx-ready{animation:fxWiggle 1.8s ease-in-out infinite,fxGlow 1.8s ease-in-out infinite;background:linear-gradient(160deg,var(--gold-bright),var(--gold))!important;color:#241705!important;border-color:var(--gold)!important}
#fx-tabbar{display:none;position:absolute;left:0;right:0;bottom:0;z-index:40;background:rgba(10,12,23,.97);border-top:1px solid var(--line);padding-bottom:env(safe-area-inset-bottom)}
#fx-tabbar button{flex:1;position:relative;background:none;border:0;color:var(--text-faint);padding:9px 0 8px;cursor:pointer;display:flex;flex-direction:column;align-items:center;gap:2px;font-family:inherit}
#fx-tabbar button.on{color:var(--gold-bright);background:rgba(227,182,83,.10)}
.tb-i{font-size:1.45rem;line-height:1.1}.tb-l{font-size:.62rem;font-weight:700}
.tb-dot{position:absolute;top:3px;left:calc(50% + 10px);min-width:16px;height:16px;border-radius:8px;background:var(--red);color:#fff;font-size:10px;line-height:16px;padding:0 4px;text-align:center}
#app.has-tabs .screen{padding-bottom:calc(84px + env(safe-area-inset-bottom))}
#app.has-tabs .backbtn,#app.has-tabs .topbar>span:not(.pagetitle){display:none}
#app.has-tabs .topbar{justify-content:center}
#hm-top{display:flex;align-items:center;gap:8px;margin-bottom:10px}
#hm-name{flex:1;min-width:0;font-weight:900;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#hm-name .rank{font-size:.7rem;color:var(--gold-bright);font-weight:700;margin-left:4px}
.hm-chip{background:var(--bg-panel-3);border:1px solid var(--line);border-radius:14px;padding:4px 10px;font-size:.78rem;white-space:nowrap}
#hm-hero{display:flex;gap:12px;align-items:center;background:linear-gradient(135deg,#2c2766,#4a2a6e);border:1px solid var(--violet-dim);border-radius:16px;padding:12px 14px;margin:8px 0 10px}
.hm-mascot{font-size:2.8rem;line-height:1;animation:hmFloat 3s ease-in-out infinite}
.hm-hbody{flex:1;min-width:0}
#hm-greet{font-weight:900;font-size:1.02rem}#hm-msg{font-size:.78rem;margin-top:2px}#hm-sub{font-size:.72rem;color:var(--gold-bright);margin-top:2px}
.hm-barrow{display:flex;justify-content:space-between;font-size:.68rem;color:#cfd6ee;margin-top:7px}
.hm-track{height:7px;background:rgba(255,255,255,.18);border-radius:4px;overflow:hidden;margin-top:3px}
.hm-track>div{height:100%;border-radius:4px;transition:width .5s}
#homeExpBar{background:var(--violet)}#hm-goalbar{background:var(--gold)}#hm-bar{background:var(--teal)}
#hm-cal{background:var(--bg-panel-2);border:1px solid var(--line);border-radius:14px;padding:8px 6px;margin-bottom:10px}
.hm-ct{font-size:.72rem;color:var(--text-dim);margin:0 4px 4px}.hm-row{display:flex;gap:4px}
.hm-d{flex:1;text-align:center;font-size:.62rem;color:var(--text-faint)}
.hm-d i{display:block;width:26px;height:26px;line-height:26px;margin:3px auto 0;border-radius:50%;border:2px solid var(--line);font-style:normal;font-size:.85rem;color:transparent}
.hm-d.on i{background:var(--teal);border-color:var(--teal);color:#06231a}
.hm-d.today{color:var(--gold-bright);font-weight:900}.hm-d.today i{border-color:var(--gold)}
#hm-acts{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:8px}
.hm-act{border:1px solid var(--violet-dim);border-radius:14px;padding:12px 8px;color:var(--text-main);font-family:inherit;font-size:.92rem;font-weight:900;cursor:pointer;text-align:center;background:linear-gradient(160deg,var(--violet-dim),#3a3170);min-width:0}
.hm-act small{display:block;font-weight:400;font-size:.66rem;opacity:.85;margin-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.hm-act.weak{background:linear-gradient(160deg,#a8631c,#6e3d0f);border-color:#c98a3a}.hm-act:disabled{opacity:.4;cursor:default}
#hm-mis{background:var(--bg-panel-2);border:1px solid var(--line);border-radius:14px;padding:12px;font-size:.82rem;cursor:pointer;display:flex;justify-content:space-between;align-items:center;gap:8px}
#hm-mis.ready{border-color:var(--gold);background:rgba(227,182,83,.12)}
.fx-banner{border-radius:12px;padding:9px 10px;margin-bottom:8px;font-size:.78rem;text-align:center;background:var(--bg-panel-3)}
.fx-banner.ready{background:rgba(227,182,83,.18);border:2px solid var(--gold);font-size:.84rem}
.fx-mis{border-radius:12px;padding:8px 10px;margin:8px 0;background:var(--bg-panel-2);border:2px solid transparent}
.fx-mis.ready{border-color:var(--gold);background:rgba(227,182,83,.13)}.fx-mis.got{opacity:.55}
.fx-mrow{display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:.8rem}
.fx-mbtn{width:auto!important;margin:0!important;padding:7px 10px!important;font-size:.72rem!important;white-space:nowrap;flex-shrink:0}
.fx-prog{height:6px;background:rgba(255,255,255,.12);border-radius:3px;overflow:hidden;margin-top:6px}.fx-prog>div{height:100%;background:var(--teal)}
.fx-lbgrid{display:grid;grid-template-columns:repeat(7,1fr);gap:4px;margin:6px 0;text-align:center;font-size:.64rem}
.fx-lbgrid div{padding:5px 0;border-radius:8px;background:var(--bg-panel-3)}.fx-lbgrid div.on{background:var(--teal);color:#06231a;font-weight:900}
.fx-sec{margin:12px 0 4px;font-weight:900;color:var(--gold-bright);font-size:.85rem}
.fx-slots{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin-bottom:8px}
.fx-slot{border:2px dashed var(--line);border-radius:10px;padding:6px 3px;text-align:center;font-size:.66rem;min-height:56px;display:flex;flex-direction:column;justify-content:center;gap:1px;color:var(--text-faint)}
.fx-slot.on{border-style:solid;cursor:pointer;color:var(--text-main);background:var(--bg-panel-2)}
.fx-slot span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.fx-slot small{color:var(--text-faint);font-size:.56rem}
#fx-pity{text-align:center;margin:-4px 0 10px}
.fx-menutip{font-size:.72rem;color:var(--text-dim);line-height:1.7;margin-top:6px}
@media (prefers-reduced-motion:reduce){.fx-ready,.hm-mascot{animation:none}}
@media (max-height:700px){.hm-mascot{font-size:2rem}#hm-hero{padding:8px 10px;margin:4px 0 6px}#hm-sub{display:none}.hm-d i{width:22px;height:22px;line-height:22px}}`;
  document.head.appendChild(st);
})();

/* ================= 画面の組み立て（ホーム再構成・メニュー・下タブ） ================= */
const TABS = [["home", "🏠", "ホーム"], ["learn", "📘", "学習"], ["gacha", "🎰", "ガチャ"], ["mission", "🎯", "ミッション", "tb-mission"], ["menu", "☰", "メニュー"]];
let installEvt = null;
function buildShell() {
  const app = $("app"), home = $("screen-home");
  // ホーム：既存のIDは残す（既存コードが書き込むため）
  home.innerHTML = `
    <div id="hm-top"><div class="seal small" id="homeLvSeal">Lv1</div>
      <div id="hm-name"><span id="homeName">冒険者</span><span class="rank" id="homeRank"></span></div>
      <div class="hm-chip">✦ <b id="homePt">0</b></div><div class="hm-chip">🔥 <b id="hm-streak">0</b>日</div></div>
    <div class="hint sync-line" id="homeSync" style="margin:0 0 4px"><span id="homeSyncText"></span><button class="relogin" id="homeRelogin" style="display:none" onclick="App.relogin()">再ログイン</button></div>
    <div id="hm-hero"><div class="hm-mascot">🦉</div><div class="hm-hbody">
      <div id="hm-greet"></div><div id="hm-msg"></div><div id="hm-sub"></div>
      <div class="hm-barrow"><span>EXP</span><span id="homeExpTxt"></span></div><div class="hm-track"><div id="homeExpBar" style="width:0"></div></div>
      <div class="hm-barrow"><span id="hm-goal"></span></div><div class="hm-track"><div id="hm-goalbar" style="width:0"></div></div>
      <div class="hm-barrow"><span id="hm-prog"></span></div><div class="hm-track"><div id="hm-bar" style="width:0"></div></div></div></div>
    <div id="hm-cal"></div>
    <div id="hm-acts"><button type="button" class="hm-act" id="hm-continue" onclick="fxContinue()"></button><button type="button" class="hm-act weak" id="hm-weak" onclick="App.pickMode('weak')"></button></div>
    <div id="hm-mis" onclick="App.go('mission')"></div>`;

  // メニュー（プレイヤー情報・設定・ログアウトをまとめる）
  const menu = document.createElement("div"); menu.className = "screen"; menu.id = "screen-menu";
  menu.innerHTML = `<div class="topbar"><span class="pagetitle">メニュー</span></div>
    <button class="btn" onclick="App.go('player')"><span class="ico">🧙</span><div>プレイヤー情報<span class="sub">成績・ハイスコア・習得状況</span></div></button>
    <button class="btn" onclick="App.go('settings')"><span class="ico">⚙️</span><div>設定<span class="sub">BGM・効果音・同期</span></div></button>
    <div class="panel" id="fx-install" style="margin-bottom:10px">
      <div style="font-weight:900;font-size:.85rem">📲 ホーム画面に追加</div>
      <div class="fx-menutip" id="fx-install-tip"></div>
      <button type="button" class="btn small" id="fx-install-btn" style="display:none;margin-top:8px;margin-bottom:0" onclick="fxInstall()">アプリとして追加する</button></div>
    <div class="grow"></div>
    <button class="dangerbtn" onclick="App.logout()">ログアウト</button>
    <div style="text-align:center;font-size:.7rem;color:var(--text-faint);margin:10px 0 0">英単語クエスト ver.${APP_VERSION}　<span id="fx-acct"></span></div>`;
  app.insertBefore(menu, $("toast"));

  // 戻るボタンの行き先を、メニューに変更
  const pb = document.querySelector("#screen-player .backbtn"); if (pb) pb.setAttribute("onclick", "App.go('menu')");

  // 下タブ
  const nav = document.createElement("nav"); nav.id = "fx-tabbar";
  nav.style.cssText = "display:none";
  nav.innerHTML = TABS.map(([s, i, l, b]) =>
    `<button type="button" data-s="${s}"><span class="tb-i">${i}</span><span class="tb-l">${l}</span>${b ? `<span class="tb-dot" id="${b}" style="display:none"></span>` : ""}</button>`).join("");
  nav.onclick = e => {
    const b = e.target.closest("button"); if (!b) return;
    const cur = document.querySelector(".screen.active");
    if (cur && cur.id === "screen-" + b.dataset.s) return;
    App.go(b.dataset.s);
  };
  app.appendChild(nav);
}
buildShell();

const _go = App.go;
App.go = function (screen) {
  _go.apply(this, arguments);
  try {
    const on = TABS.some(t => t[0] === screen), nav = $("fx-tabbar");
    $("app").classList.toggle("has-tabs", on);
    nav.style.display = on ? "flex" : "none";
    nav.querySelectorAll("button").forEach(b => b.classList.toggle("on", b.dataset.s === screen));
    if (screen === "menu") renderMenu();
    badges();
  } catch (e) { console.error(e); }
};
const _gbs = App.goBackSettings;
App.goBackSettings = function () { if (Sync.auth && SAVE.hasSave) this.go("menu"); else _gbs.apply(this, arguments); };

function setBadge(id, v) { const e = $(id); if (!e) return; e.textContent = v || ""; e.style.display = v ? "" : "none"; }
function badges() { try { const n = readyCount(); setBadge("tb-mission", n > 9 ? "9+" : n || ""); } catch (e) {} }
function refreshMission() {
  const a = document.querySelector(".screen.active");
  if (a && a.id === "screen-mission") App.renderMission();
  if (a && a.id === "screen-home") App.renderHome();
  badges();
}

/* ================= ホーム ================= */
const _rh = App.renderHome;
App.renderHome = function () { _rh.apply(this, arguments); try { fillHome(); } catch (e) { console.error(e); } };
function streak() {
  const L = ext().dayLog; let d = Date.now();
  if (!(L[jst(d)] > 0)) d -= 864e5;
  let n = 0; while (L[jst(d)] > 0) { n++; d -= 864e5; }
  return n;
}
function fillHome() {
  if (!$("hm-greet")) return;
  const set = (id, t) => { const e = $(id); if (e) e.textContent = t; };
  const e = ext(), t = today(), q = e.dayLog[t] || 0, s = streak();
  const name = (Sync.auth && Sync.auth.name) || "冒険者";
  const hr = new Date(Date.now() + 9 * 3600e3).getUTCHours();
  set("hm-streak", s);
  set("hm-greet", (hr >= 5 && hr < 11 ? "おはよう" : hr >= 11 && hr < 18 ? "こんにちは" : "こんばんは") + "、" + name + "！");
  set("hm-msg", q ? `今日は ${q} 問 正解！` : "今日はまだ学習していないよ。まずは10問！");
  set("hm-sub", s ? `🔥 ${s}日連続で学習中` : "今日の学習で連続記録をスタートしよう");
  let mastered = 0;
  for (const id in SAVE.stats) { const st = SAVE.stats[id]; if (st.shown >= 5 && st.correct / st.shown >= 0.8) mastered++; }
  const tot = WORDS.length, pct = tot ? Math.round(mastered / tot * 100) : 0;
  set("hm-prog", `✅ 習得ずみ ${mastered}/${tot} 語（${pct}%）`); set("hm-goal", `🎯 今日の目標 ${Math.min(q, 10)}/10問`);
  $("hm-bar").style.width = pct + "%"; $("hm-goalbar").style.width = Math.min(100, q * 10) + "%";

  // 7日カレンダー
  const W = ["日", "月", "火", "水", "木", "金", "土"]; let n = 0, h = "";
  for (let i = 6; i >= 0; i--) {
    const d = jst(Date.now() - i * 864e5), on = (e.dayLog[d] || 0) >= 1;
    if (on) n++;
    h += `<div class="hm-d${on ? " on" : ""}${i === 0 ? " today" : ""}">${W[new Date(d + "T00:00:00Z").getUTCDay()]}<i>✔</i></div>`;
  }
  $("hm-cal").innerHTML = `<div class="hm-ct">📅 直近7日　<b>${n}/7</b> 日学習</div><div class="hm-row">${h}</div>`;

  // 続きから／苦手復習
  const lp = e.lastPlay, mode = lp && MODES.find(m => m.id === lp.mode), wk = weakWordPool().length;
  const c = $("hm-continue"), w = $("hm-weak");
  c.disabled = !mode;
  c.innerHTML = "▶ 続きから<small>" + (mode ? esc(mode.label + (lp.level ? "・" + lp.level : "") + (lp.sub ? "・" + lp.sub : "")) : "まだ記録がありません") + "</small>";
  w.disabled = wk < 10;
  w.innerHTML = "⚠️ 苦手を復習<small>" + (wk >= 10 ? wk + "語を集中攻略" : wk ? "10語以上で解放（現在" + wk + "語）" : "苦手な単語なし 🎉") + "</small>";

  // ミッション概要
  const m = mState(), ds = todays(), done = ds.filter(d => (m.p[d.m] || 0) >= d.n).length, r = readyCount(), mis = $("hm-mis");
  mis.className = r ? "ready" : "";
  mis.innerHTML = `<span>🎯 今日のミッション <b>${done}/3</b> 達成　📅 ログボ <b>${lbState().stamps}/7</b></span>` + (r ? `<span class="tb-dot" style="position:static">${r > 9 ? "9+" : r}</span>` : "<span>▶</span>");
}
window.fxContinue = function () {
  const lp = ext().lastPlay, mode = lp && MODES.find(m => m.id === lp.mode);
  if (!mode) return;
  const sub = mode.sub_kind && lp.sub ? { kind: mode.sub_kind, val: lp.sub } : null;
  const range = lp.range && /^\d+-\d+$/.test(lp.range) ? lp.range.split("-").map(Number) : null;
  if (mode.id !== "weak" && (!lp.level || !LEVELS.includes(lp.level))) { App.go("learn"); return; }
  if (mode.sub_kind && !sub) { App.go("learn"); return; }
  App.nav = { mode: mode.id, level: lp.level || null, sub: sub, format: lp.format || null, range: range };
  App.goEquip();
};

/* ================= ミッション画面（デイリー＋ログボを上に追加） ================= */
const _rm = App.renderMission;
App.renderMission = function () {
  _rm.apply(this, arguments);
  try {
    const box = $("missionList"); if (!box) return;
    const s = lbState(), m = mState(), day = gameDay(), can = s.last !== day && s.stamps < 7, ds = todays(), allDone = ds.every(d => m.claimed[d.id]), r = readyCount();
    let h = r ? `<div class="fx-banner ready">🎁 受け取れる報酬が <b>${r}</b> 件あります！</div>`
      : `<div class="fx-banner">${allDone && m.bonus ? "✨ 今日のミッションは全部クリア！" : "💪 ミッションに挑戦して報酬をゲットしよう"}</div>`;
    h += `<div class="fx-sec">📅 今週のログインボーナス</div><div class="fx-lbgrid">` +
      LB.map((p, i) => `<div class="${i < s.stamps ? "on" : ""}">${i + 1}日<br>${i < s.stamps ? "✔" : "✦" + p}</div>`).join("") + `</div>
      <button type="button" class="btn small ${can ? "fx-ready" : ""}" style="justify-content:center" ${can ? "" : "disabled"} onclick="fxLb()">${s.stamps >= 7 ? "✔ 今週は全部受取済み" : can ? `🎁 今日の分（${s.stamps + 1}日目 ✦${LB[s.stamps]}PT）を受け取る` : "✔ 今日の分は受取済み"}</button>
      <div class="hint" style="margin-bottom:4px">月曜4:00にリセットされます</div>
      <div class="fx-sec">🎯 今日のミッション</div>`;
    ds.forEach(d => {
      const p = Math.min(m.p[d.m] || 0, d.n), done = p >= d.n, got = !!m.claimed[d.id];
      const btn = got ? `<button class="btn small ghost fx-mbtn" disabled>✔ 受取済</button>`
        : done ? `<button class="btn small fx-mbtn fx-ready" onclick="fxDm('${d.id}')">🎁 ✦${d.r}PT</button>`
        : `<button class="btn small ghost fx-mbtn" disabled>✦${d.r}PT（あと${d.n - p}）</button>`;
      h += `<div class="fx-mis ${got ? "got" : done ? "ready" : ""}"><div class="fx-mrow"><span>${got ? "✅ " : ""}${esc(d.t)}（${p}/${d.n}）</span>${btn}</div><div class="fx-prog"><div style="width:${p / d.n * 100}%"></div></div></div>`;
    });
    h += m.bonus ? `<button class="btn small ghost" style="justify-content:center" disabled>✔ 全達成ボーナス受取済み</button>`
      : allDone ? `<button class="btn small fx-ready" style="justify-content:center" onclick="fxDmBonus()">🎁 全達成ボーナス ✦${BONUS_ALL}PT を受け取る</button>`
      : `<button class="btn small ghost" style="justify-content:center" disabled>全達成ボーナス ✦${BONUS_ALL}PT（3つ達成で解放）</button>`;
    h += `<div class="fx-sec">🏅 チャレンジミッション（何度でも挑戦）</div>`;
    box.insertAdjacentHTML("afterbegin", h);
  } catch (e) { console.error(e); }
};

/* ================= ガチャ：天井と10連のSR以上確定 ================= */
const PITY = 30;
let pull = null;
const _rr = App.rollRarity;
App.rollRarity = function () {
  const e = ext(); let r = _rr.apply(this, arguments);
  const idx = pull ? pull.i++ : 0;
  if (e.pity >= PITY - 1 && r !== "SSR" && r !== "UR") r = Math.random() < 0.75 ? "SSR" : "UR";                  // 天井
  else if (pull && pull.n === 10 && idx === 9 && !pull.sr && !["SR", "SSR", "UR"].includes(r)) {                // 10連はSR以上1つ確定
    let x = Math.random() * 20; r = x < 12 ? "SR" : x < 18 ? "SSR" : "UR";
  }
  if (pull && ["SR", "SSR", "UR"].includes(r)) pull.sr = true;
  e.pity = (r === "SSR" || r === "UR") ? 0 : e.pity + 1;
  return r;
};
const _pg = App.pullGacha;
App.pullGacha = function (n) { pull = { n: n, i: 0, sr: false }; try { return _pg.apply(this, arguments); } finally { pull = null; } };
const _rg = App.renderGacha;
App.renderGacha = function () {
  _rg.apply(this, arguments);
  try {
    let el = $("fx-pity");
    if (!el) { el = document.createElement("div"); el.id = "fx-pity"; el.className = "hint"; document.querySelector("#screen-gacha .pt-strip").insertAdjacentElement("afterend", el); }
    el.innerHTML = `🎯 SSR以上が確定するまで あと <b style="color:var(--gold-bright)">${PITY - ext().pity}</b> 回<br>10連は <b>SR以上が1つ以上</b> 確定！`;
  } catch (e) {}
};

/* ================= 装備画面：スロット表示と「前回と同じ装備」 ================= */
const _rel = App.renderEquipList;
App.renderEquipList = function () {
  _rel.apply(this, arguments);
  try {
    const list = $("equipList"); if (!list) return;
    let bar = $("fx-eqbar");
    if (!bar) { bar = document.createElement("div"); bar.id = "fx-eqbar"; list.parentNode.insertBefore(bar, list); }
    const sel = App.equipSelected || [];
    let h = '<div class="fx-slots">';
    for (let i = 0; i < 3; i++) {
      const n = sel[i], it = n && App.findItem(n);
      h += it ? `<div class="fx-slot on" style="border-color:${RARITY_COLOR[it.rarity]}" onclick="fxEqOff(${i})"><b style="color:${RARITY_COLOR[it.rarity]}">${it.rarity}</b><span>${esc(n)}</span><small>タップで外す</small></div>`
        : '<div class="fx-slot"><span>空き</span></div>';
    }
    h += "</div>";
    if (ext().lastEquip.length) h += '<button type="button" class="btn small ghost" style="justify-content:center" onclick="fxEqLast()">↺ 前回と同じ装備</button>';
    bar.innerHTML = h;
  } catch (e) {}
};
window.fxEqOff = function (i) { if (App.equipSelected[i] != null) { App.equipSelected.splice(i, 1); App.renderEquipList(); } };
window.fxEqLast = function () {
  const mode = MODES.find(m => m.id === App.nav.mode); if (!mode) return;
  const left = Object.assign({}, SAVE.inventory), out = [];
  ext().lastEquip.forEach(n => {
    const it = App.findItem(n);
    if (it && (left[n] || 0) > 0 && itemRelevant(it, mode.qtype, App.nav.format)) { left[n]--; out.push(n); }
  });
  App.equipSelected = out.slice(0, 3); App.renderEquipList();
  if (!out.length) toast("前回の装備は、今は使えません");
};

/* ================= メニュー・PWA ================= */
const isPwa = () => (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) || navigator.standalone === true;
function renderMenu() {
  const a = Sync.auth; if ($("fx-acct")) $("fx-acct").textContent = a ? (a.name || "") + "（" + a.number + "）" : "";
  const tip = $("fx-install-tip"), btn = $("fx-install-btn"); if (!tip) return;
  if (isPwa()) { tip.textContent = "✅ アプリとして使用中です。"; btn.style.display = "none"; return; }
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  tip.textContent = ios ? "Safariの共有ボタン（□↑）→「ホーム画面に追加」で、アプリのように使えます。" : "ホーム画面に追加すると、アプリのように起動できます。";
  btn.style.display = installEvt ? "block" : "none";
}
window.addEventListener("beforeinstallprompt", e => { e.preventDefault(); installEvt = e; renderMenu(); });
window.fxInstall = function () { if (!installEvt) return; installEvt.prompt(); installEvt = null; renderMenu(); };

/* ================= 発音の読み上げ（TTS・端末の音声機能を使用／サーバー不要） =================
   ・問題が英語のとき：🔊ボタンで読み上げ。日本語→英語やスペル入力のときは、答え合わせ画面で読み上げ（答えのヒントにならないように）
   ・メニューに「自動で読み上げる」スイッチ（この端末に保存） */
const TTS_KEY = "eq_tts_auto";
const tts = { ok: ("speechSynthesis" in window) && typeof SpeechSynthesisUtterance !== "undefined", voice: null, seq: 0, auto: false };
try { tts.auto = localStorage.getItem(TTS_KEY) === "1"; } catch (e) {}
function ttsVoice() {
  if (!tts.ok) return;
  const en = speechSynthesis.getVoices().filter(v => /^en[-_]/i.test(v.lang));
  const sc = v => (/^en[-_]US$/i.test(v.lang) ? 4 : 0) + (/google/i.test(v.name) ? 3 : 0) + (/samantha|natural|enhanced|premium/i.test(v.name) ? 1 : 0);
  tts.voice = en.sort((a, b) => sc(b) - sc(a))[0] || null;
}
if (tts.ok) { ttsVoice(); if (speechSynthesis.addEventListener) speechSynthesis.addEventListener("voiceschanged", ttsVoice); }
function ttsStop() { tts.seq++; if (tts.ok) { try { speechSynthesis.cancel(); } catch (e) {} } document.querySelectorAll(".fx-spk.on").forEach(b => b.classList.remove("on")); }
function ttsSpeak(text, btn) {
  if (!tts.ok || !text) return;
  ttsStop();
  const my = ++tts.seq, u = new SpeechSynthesisUtterance(text);
  u.lang = "en-US"; u.rate = .85; if (tts.voice) u.voice = tts.voice;
  const done = () => { if (tts.seq === my && btn) btn.classList.remove("on"); };
  u.onend = done; u.onerror = done;
  if (btn) btn.classList.add("on");
  try { speechSynthesis.speak(u); } catch (e) { done(); }
}
function ttsAuto(on) {
  tts.auto = !!on; try { localStorage.setItem(TTS_KEY, on ? "1" : "0"); } catch (e) {}
  if (on && tts.ok) { try { const u = new SpeechSynthesisUtterance(" "); u.volume = 0; speechSynthesis.speak(u); } catch (e) {} }   // iPhoneは操作中に一度発話しておくと自動再生できる
}
function spkBtn(id, text) {
  const b = document.createElement("button");
  b.type = "button"; b.className = "fx-spk"; b.id = id; b.textContent = "🔊"; b.setAttribute("aria-label", "発音を聞く");
  b.onclick = e => { e.stopPropagation(); ttsSpeak(text, b); };
  return b;
}
(function () {
  const st = document.createElement("style");
  st.textContent = ".fx-spk{border:1px solid var(--line,#3a3f55);background:rgba(255,255,255,.08);color:inherit;border-radius:999px;width:40px;height:40px;font-size:18px;cursor:pointer;margin:6px 0 0}.fx-spk.on{background:var(--gold,#f5c542);color:#241705}.fx-tts-row{display:flex;align-items:center;justify-content:space-between;gap:10px}.fx-tts-row input{width:22px;height:22px}";
  document.head.appendChild(st);
})();
const _rq = App.renderQuestion;
App.renderQuestion = function () {
  ttsStop();
  const r = _rq.apply(this, arguments);
  try {
    const s = this.session, q = $("qWord"); if (!s || !q || !tts.ok) return r;
    const old = $("fx-spk"); if (old) old.remove();
    if (s.mode.dirEN) {          // 問題文が英語のときだけ表示
      const w = this.currentWord(); q.insertAdjacentElement("afterend", spkBtn("fx-spk", w.en));
      if (tts.auto) setTimeout(() => ttsSpeak(w.en, $("fx-spk")), 200);
    }
  } catch (e) {}
  return r;
};
const _sf = App.showFeedback;
App.showFeedback = function (ok, score, word) {
  const r = _sf.apply(this, arguments);
  try {
    if (!tts.ok || !word) return r;
    const d = document.querySelector("#feedbackOverlay .fb-detail .w");
    if (d && !$("fx-spk2")) d.insertAdjacentElement("afterend", spkBtn("fx-spk2", word.en));
    if (tts.auto && this.session && !this.session.mode.dirEN) setTimeout(() => ttsSpeak(word.en, $("fx-spk2")), 150);   // 日本語→英語・スペル入力は答え合わせで読む
  } catch (e) {}
  return r;
};
const _go2 = App.go;
App.go = function (screen) {
  if (screen !== "quiz") ttsStop();
  const r = _go2.apply(this, arguments);
  if (screen === "menu" && tts.ok && !$("fx-tts-panel")) {
    const m = $("screen-menu"), anchor = $("fx-install");
    if (m && anchor) {
      const p = document.createElement("div"); p.className = "panel"; p.id = "fx-tts-panel"; p.style.marginBottom = "10px";
      p.innerHTML = '<label class="fx-tts-row"><span><b style="font-size:.85rem">🔊 自動で発音を読み上げる</b><span class="fx-menutip" style="display:block">英単語を自動で音声再生します（端末の音声機能を使用）</span></span><input type="checkbox" id="fx-tts-auto"></label>';
      anchor.insertAdjacentElement("beforebegin", p);
      const cb = $("fx-tts-auto"); cb.checked = tts.auto; cb.onchange = () => ttsAuto(cb.checked);
    }
  }
  return r;
};

/* ================= メッセージ（講師→生徒）・バグ報告 =================
   サーバーに messageList / messageRead / bugReport が入るまでは、✉もバグ報告も表示されない（messageList が成功したときだけ表示） */
const MSG = { list: null, at: 0, open: null, on: false };
const tok = () => (Sync.auth && Sync.auth.token) || "";
(function () {
  const st = document.createElement("style");
  st.textContent = "#hm-mail{position:relative;background:var(--bg-panel-3);border:1px solid var(--line);border-radius:14px;padding:3px 9px;font-size:1rem;color:inherit;cursor:pointer}#hm-mail .dot{position:absolute;top:-6px;right:-5px;background:var(--red);color:#fff;font-size:.62rem;border-radius:9px;min-width:16px;padding:0 4px;line-height:16px;text-align:center}.fx-modal{position:fixed;inset:0;z-index:80;background:rgba(0,0,0,.7);display:flex;align-items:center;justify-content:center;padding:16px}.fx-sheet{background:var(--bg-panel);border:1px solid var(--line);border-radius:14px;padding:16px;width:100%;max-width:440px;max-height:80vh;overflow:auto}.fx-msg{background:var(--bg-panel-2);border-radius:10px;padding:10px;margin:8px 0;cursor:pointer}.fx-msg.unread{border-left:4px solid var(--gold)}.fx-prev{font-size:.75rem;color:var(--text-dim);margin-top:3px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.fx-body{font-size:.88rem;margin-top:8px;line-height:1.6;word-break:break-word}.fx-tag{font-size:.62rem;border-radius:6px;padding:1px 5px;color:#fff;background:var(--red);margin-right:4px}.fx-field{width:100%;box-sizing:border-box;background:var(--bg-deep);color:var(--text-main);border:1px solid var(--line);border-radius:8px;padding:8px;font-size:.88rem;margin:6px 0;font-family:inherit}";
  document.head.appendChild(st);
})();
function fxModal(id, html) {
  let m = $(id);
  if (!m) { m = document.createElement("div"); m.id = id; m.className = "fx-modal"; m.onclick = e => { if (e.target === m) m.remove(); }; document.body.appendChild(m); }
  m.innerHTML = '<div class="fx-sheet">' + html + '<button class="btn small" style="margin:8px 0 0" onclick="document.getElementById(\'' + id + '\').remove()">閉じる</button></div>';
}
const linkify = t => esc(t).replace(/\n/g, "<br>").replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation()" style="color:#8ec5ff;word-break:break-all">$1</a>');
function msgDot() {
  const n = MSG.list ? MSG.list.filter(g => !g.read).length : 0, d = $("hm-maildot");
  if (d) { d.textContent = n > 9 ? "9+" : n; d.style.display = n ? "" : "none"; }
}
function msgShowUi() {       // サーバーが対応しているときだけ、✉とバグ報告ボタンを出す
  if (!MSG.on) return;
  const top = $("hm-top");
  if (top && !$("hm-mail")) { const b = document.createElement("button"); b.type = "button"; b.id = "hm-mail"; b.setAttribute("aria-label", "メッセージ"); b.innerHTML = '✉️<span class="dot" id="hm-maildot" style="display:none"></span>'; b.onclick = () => fxMsgOpen(); top.appendChild(b); }
  const m = $("screen-menu"), out = m && m.querySelector(".dangerbtn");
  if (m && out && !$("fx-bug-btn")) { const b = document.createElement("button"); b.className = "btn"; b.id = "fx-bug-btn"; b.innerHTML = '<span class="ico">🐛</span><div>バグ報告<span class="sub">おかしいところを先生に送る</span></div>'; b.onclick = () => fxBugOpen(); out.insertAdjacentElement("beforebegin", b); }
  msgDot();
}
function msgFetch(force) {
  if (!tok()) return Promise.resolve();
  if (!force && MSG.list && Date.now() - MSG.at < 60000) { msgShowUi(); return Promise.resolve(); }
  return api({ action: "messageList", token: tok() }, { timeout: 10000 }).then(r => {
    if (r && r.result === "success") {
      MSG.on = true; MSG.at = Date.now();
      MSG.list = (r.messages || []).sort((a, b) => (b.important ? 1 : 0) - (a.important ? 1 : 0) || Date.parse(b.createdAt) - Date.parse(a.createdAt));
    }
  }).catch(() => {}).then(msgShowUi);
}
function msgRead(ids) {
  ids = ids.filter(id => { const g = (MSG.list || []).find(x => x.id === id); if (g && !g.read) { g.read = true; return true; } return false; });
  msgDot();
  if (ids.length) api({ action: "messageRead", token: tok(), ids: ids }, { timeout: 10000 }).catch(() => {});
}
function msgRender() {
  if (!$("fx-msg-modal")) return;
  let h = '<h2 style="margin:0 0 10px">✉️ メッセージ</h2>';
  if (!MSG.list) h += '<p class="hint">読み込めませんでした。電波の良い場所でもう一度お試しください。</p>';
  else if (!MSG.list.length) h += '<p class="hint">届いているメッセージはありません。</p>';
  else {
    if (MSG.list.filter(x => !x.read).length > 1) h += '<button class="btn small" onclick="fxMsgAllRead()">すべて既読にする</button>';
    h += MSG.list.map(g => {
      const open = MSG.open === g.id, dt = new Date(g.createdAt).toLocaleDateString("ja-JP", { month: "numeric", day: "numeric" });
      return `<div class="fx-msg ${g.read ? "" : "unread"}" onclick="fxMsgToggle('${esc(g.id)}')"><div style="display:flex;gap:6px;align-items:center">${g.read ? "" : '<span class="fx-tag">NEW</span>'}${g.important ? '<span class="fx-tag" style="background:#b36b00">📌重要</span>' : ""}<b style="flex:1;min-width:0">${esc(g.title)}</b><span class="hint" style="margin:0">${dt}</span></div>`
        + (open ? `<div class="fx-body">${linkify(g.body)}</div>` : `<div class="fx-prev">${esc(String(g.body || "").replace(/\s+/g, " ").slice(0, 40))}</div>`) + "</div>";
    }).join("");
  }
  fxModal("fx-msg-modal", h);
}
window.fxMsgOpen = function () { fxModal("fx-msg-modal", ""); msgRender(); msgFetch(true).then(msgRender); };
window.fxMsgToggle = function (id) { MSG.open = MSG.open === id ? null : id; if (MSG.open) msgRead([id]); msgRender(); };
window.fxMsgAllRead = function () { msgRead((MSG.list || []).filter(x => !x.read).map(x => x.id)); msgRender(); };
document.addEventListener("visibilitychange", () => { if (!document.hidden && Sync.auth) msgFetch(false); });

const BUG_CATS = ["表示がおかしい", "動かない・止まる", "問題や答えが間違っている", "ポイント・ガチャ・ミッション", "その他"];
let bugBusy = false, bugScreen = "home";
window.fxBugOpen = function () {
  fxModal("fx-bug-modal", `<h2 style="margin:0 0 6px">🐛 バグ報告</h2><div class="hint" style="margin:0">おかしいところを教えてね。バージョンや端末の情報は自動で一緒に送られます。</div>
    <select id="fx-bug-cat" class="fx-field">${BUG_CATS.map(c => `<option>${c}</option>`).join("")}</select>
    <textarea id="fx-bug-body" class="fx-field" rows="5" maxlength="500" placeholder="どの画面で、何をしたら、どうなった？（5文字以上）"></textarea>
    <div id="fx-bug-note" class="hint" style="min-height:18px;margin:0 0 6px"></div>
    <button class="btn gold" id="fx-bug-send" style="justify-content:center" onclick="fxBugSend()">送信する</button>`);
};
window.fxBugSend = async function () {
  if (bugBusy) return;
  const note = $("fx-bug-note"), btn = $("fx-bug-send"), body = $("fx-bug-body").value.trim();
  if (body.length < 5) { note.textContent = "もう少しくわしく書いてね（5文字以上）"; return; }
  bugBusy = true; btn.disabled = true; note.textContent = "送信中…";
  let msg = "通信できませんでした。電波の良い場所でもう一度お試しください";
  try {
    const r = await api({ action: "bugReport", token: tok(), category: $("fx-bug-cat").value, body: body, appVersion: APP_VERSION, screen: bugScreen, pwa: isPwa(), ua: navigator.userAgent.slice(0, 200) }, { timeout: 10000 });
    if (r && r.result === "success") { fxModal("fx-bug-modal", '<h2 style="margin:0 0 10px">🐛 バグ報告</h2><p style="text-align:center;font-weight:700">送信しました。ありがとう！</p>'); bugBusy = false; return; }
    msg = r && r.message === "too_many" ? "今日は送れる回数の上限です。また明日おねがいします" : "送信できませんでした。しばらくしてからもう一度お試しください";
  } catch (e) {}
  note.textContent = msg; btn.disabled = false; bugBusy = false;      // 入力した内容は残す
};
const _go3 = App.go;
App.go = function (screen) {
  if (screen !== "menu") bugScreen = screen;
  const r = _go3.apply(this, arguments);
  if (screen === "home" || screen === "menu") { msgShowUi(); msgFetch(false); }
  return r;
};

document.title = "英単語クエスト";
if ("serviceWorker" in navigator) {
  let reloaded = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => { if (!reloaded) { reloaded = true; location.reload(); } });
  navigator.serviceWorker.register("sw.js?v=" + APP_VERSION).then(reg => {     // バージョンが変わると新しいSWとして入れ替わる
    const ask = w => {
      const bar = document.createElement("div");
      bar.style.cssText = "position:fixed;left:10px;right:10px;bottom:calc(10px + env(safe-area-inset-bottom, 0px));z-index:99;background:var(--gold);color:#241705;padding:10px;border-radius:12px;text-align:center;font-weight:900";
      bar.innerHTML = "新しいバージョンがあります　<button style='padding:6px 12px;border-radius:8px;border:0;font-family:inherit;font-weight:700'>更新する</button>";
      bar.querySelector("button").onclick = () => w.postMessage("SKIP_WAITING");   // 押した時だけ切り替え（プレイ中に勝手に再読込しない）
      document.body.appendChild(bar);
    };
    if (reg.waiting && navigator.serviceWorker.controller) ask(reg.waiting);
    reg.addEventListener("updatefound", () => {
      const w = reg.installing; if (!w) return;
      w.addEventListener("statechange", () => { if (w.state === "installed" && navigator.serviceWorker.controller) ask(w); });
    });
  }).catch(() => {});
}
})();
