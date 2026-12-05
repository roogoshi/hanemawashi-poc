// 本部の「結果」の画面（docs/07・docs/11）：結果の入力、リーグの順位表、同率のときの本部の判断、結果の設定。
// 結果入力のダイアログはタイムテーブルからも開く（操作バーの「結果」と「結果未入力」の印）。
// 保存は app.js の runOp（GASの判定を正とする）を使う。
import {
  MATCH_STATUS,
  MATCH_STATUS_LABEL,
  PROGRESS,
  RANK_CRITERIA,
  divisionColor,
  effectivePlacement,
  fixtureLabel,
  fixtureResult,
  fixtureState,
  leagueStandings,
  matchOutcome,
  orderMatchesFor,
  orderOf,
  participantLabel,
  participantsOf,
  playerOf,
  resultSettingsOf,
} from "./model.js";

const OFFICIAL = i => `第${i + 1}ダブルス`;
/** 同率で決まらないときの案内（docs/07） */
const RANK_NOTE = "ジャンケンや本部判断などにより、該当チームの順位を決定してください。";

/**
 * ctx: { getIndex, getState, runOp, el, icon, formatMinute, clockText }
 * 戻り値：{ render(), open(fixtureId), scoreText(fixtureId), canEnter(fixtureId) }
 */
export function createResultsUi(ctx) {
  const $ = id => document.getElementById(id);
  const { el } = ctx;
  let leagueId = null; // 順位表で見ているリーグ
  let editing = null; // 結果を入れている対戦のID
  let ranking = null; // { leagueId, teams } 順位を決めている同率のチーム

  $("result-form").addEventListener("submit", submitResult);
  $("result-form").addEventListener("input", refreshPreview);
  $("result-form").addEventListener("change", onFormChange);
  $("rd-clear").addEventListener("click", clearResult);
  $("rank-form").addEventListener("submit", submitRank);
  $("rs-open").addEventListener("click", openSettings);
  $("rs-form").addEventListener("submit", submitSettings);

  // -------------------------------------------------------------------------
  // 結果の画面
  // -------------------------------------------------------------------------
  function render() {
    const index = ctx.getIndex();
    const state = ctx.getState();
    if (!index) return;
    renderMissing(index, state);
    renderLeagueTabs(index);
    renderStandings(index, state);
    renderOthers(index, state);
  }

  /** 終了して結果がまだの対戦（終わった順） */
  function renderMissing(index, state) {
    const rows = [...index.fixtures.values()]
      .filter(f => fixtureState(state, f.id).progress === PROGRESS.finished && !fixtureState(state, f.id).result)
      .sort((a, b) => endedAt(state, a.id).localeCompare(endedAt(state, b.id)));
    $("rs-missing-count").textContent = rows.length ? `${rows.length}件` : "なし";
    const list = $("rs-missing");
    list.replaceChildren(...rows.map(f => fixtureRow(index, state, f)));
    $("rs-missing-empty").hidden = rows.length > 0;
  }

  function endedAt(state, id) {
    return fixtureState(state, id).actualEnd || "";
  }

  function fixtureRow(index, state, f) {
    const li = el("li");
    const btn = el("button", "order-row rs-row");
    btn.type = "button";
    const p = effectivePlacement(f, fixtureState(state, f.id));
    btn.appendChild(el("span", "order-when", p ? `${ctx.formatMinute(p.startMinute)} ${index.courts.get(p.courtId)?.name ?? ""}コート` : "未配置"));
    btn.appendChild(el("span", "order-name", fixtureLabel(f)));
    const names = participantsOf(f, fixtureState(state, f.id)).slice(0, 2).map(x => participantLabel(index, x));
    const score = scoreText(f.id);
    btn.appendChild(el("span", "order-teams", score ? `${names[0]}　${score}　${names[1]}` : names.join(" 対 ")));
    btn.addEventListener("click", () => open(f.id));
    li.appendChild(btn);
    return li;
  }

  /** リーグの切り替え（部の色の丸＋「1部 Aリーグ」） */
  function renderLeagueTabs(index) {
    const leagues = [...index.leagues.values()].filter(l => [...index.fixtures.values()].some(f => f.leagueId === l.id));
    if (!leagues.some(l => l.id === leagueId)) leagueId = leagues[0]?.id ?? null;
    const box = $("rs-leagues");
    box.replaceChildren(...leagues.map(l => {
      const b = el("button", "rs-league");
      b.type = "button";
      b.setAttribute("aria-pressed", l.id === leagueId ? "true" : "false");
      b.style.setProperty("--div-color", divisionColor(index, l.divisionId));
      b.appendChild(el("span", "pl-division-dot"));
      b.appendChild(document.createTextNode(`${index.divisions.get(l.divisionId)?.name ?? ""} ${l.name}`.trim()));
      b.addEventListener("click", () => {
        leagueId = l.id;
        render();
      });
      return b;
    }));
    $("rs-standings-box").hidden = !leagues.length;
  }

  /** 順位表：チームは配置の順で固定、右に集計と順位（docs/07）。対戦の欄を押すと結果を入れる */
  function renderStandings(index, state) {
    if (!leagueId) return;
    const s = leagueStandings(index, state, leagueId);
    const league = index.leagues.get(leagueId);
    $("rs-league-name").textContent = `${index.divisions.get(league.divisionId)?.name ?? ""} ${league.name}`.trim();
    $("rs-league-state").textContent = s.complete ? `全${s.total}対戦の結果あり` : `暫定（結果 ${s.played}／${s.total}対戦）`;
    $("rs-league-state").classList.toggle("done", s.complete);
    const criteria = resultSettingsOf(index, state).criteria;
    $("rs-criteria").textContent = `順位の基準：${criteria.map(c => RANK_CRITERIA[c]).join(" → ")}（同率は直接対戦 → 同率どうしで数え直し → 本部の判断）`;

    const table = $("rs-table");
    const head = el("tr");
    head.appendChild(el("th", "rs-team-h", "チーム"));
    s.teams.forEach((t, i) => {
      const th = el("th", "rs-vs-h", String(i + 1));
      th.title = index.teams.get(t)?.name ?? t;
      head.appendChild(th);
    });
    for (const label of ["勝", "敗", "マッチ", "ゲーム", "得点", "順位"]) head.appendChild(el("th", "rs-num-h", label));
    const body = s.teams.map((t, i) => {
      const row = s.rows.get(t);
      const tr = el("tr");
      const name = el("th", "rs-team");
      name.scope = "row";
      name.appendChild(el("span", "rs-no", String(i + 1)));
      name.appendChild(document.createTextNode(index.teams.get(t)?.name ?? t));
      tr.appendChild(name);
      s.teams.forEach(o => tr.appendChild(vsCell(index, state, s.fixtures, t, o)));
      const st = row.stats;
      tr.appendChild(el("td", "rs-num", String(st.wins)));
      tr.appendChild(el("td", "rs-num", String(st.losses)));
      tr.appendChild(el("td", "rs-num", `${st.matches[0]}-${st.matches[1]}`));
      tr.appendChild(el("td", "rs-num", `${st.games[0]}-${st.games[1]}`));
      tr.appendChild(el("td", "rs-num", `${st.points[0]}-${st.points[1]}`));
      const rank = el("td", "rs-rank" + (row.tie ? " tie" : ""), st.played ? String(row.rank) : "－");
      if (row.tie) rank.title = "同率で決まっていません（本部の判断が要ります）";
      if (row.manual) {
        rank.appendChild(el("span", "rs-manual", "判断"));
        rank.title = "本部が決めた順位";
      }
      tr.appendChild(rank);
      return tr;
    });
    const thead = el("thead");
    thead.appendChild(head);
    const tbody = el("tbody");
    tbody.append(...body);
    table.replaceChildren(thead, tbody);
    renderTies(index, state, s);
  }

  /** 対戦の欄（行のチームから見た結果）。同じチームどうしは斜線 */
  function vsCell(index, state, fixtures, t, o) {
    if (t === o) return el("td", "rs-vs self");
    const f = fixtures.find(x => {
      const teams = participantsOf(x, fixtureState(state, x.id)).slice(0, 2).map(p => p.teamId);
      return teams.includes(t) && teams.includes(o);
    });
    const td = el("td", "rs-vs");
    if (!f) return td;
    const r = fixtureResult(index, state, f.id);
    const btn = el("button", "rs-vs-btn");
    btn.type = "button";
    btn.title = `${fixtureLabel(f)}：結果を${r ? "直す" : "入れる"}`;
    if (r) {
      const side = r.teams.indexOf(t);
      const mark = r.winner === null ? "△" : r.winner === side ? "○" : "●";
      btn.classList.add(r.winner === null ? "draw" : r.winner === side ? "win" : "lose");
      btn.appendChild(el("span", "rs-mark", mark));
      btn.appendChild(el("span", "rs-score", `${r.matchWins[side]}-${r.matchWins[1 - side]}`));
    } else {
      const fs = fixtureState(state, f.id);
      btn.classList.add(fs.progress === PROGRESS.finished ? "missing" : "empty");
      btn.textContent = fs.progress === PROGRESS.finished ? "未入力" : fs.progress === PROGRESS.inProgress ? "進行中" : "";
    }
    btn.addEventListener("click", () => open(f.id));
    td.appendChild(btn);
    return td;
  }

  /** 同率で決まらないチーム（本部が決める）と、本部が決めた順位 */
  function renderTies(index, state, s) {
    const box = $("rs-ties");
    box.replaceChildren();
    const name = t => index.teams.get(t)?.name ?? t;
    // 結果がまだ1つもないリーグは、全チームが同率になるだけなので出さない
    for (const g of s.played ? s.unresolved : []) {
      const p = el("div", "rs-tie");
      p.appendChild(el("span", null, `同率で順位が決まりません：${g.map(name).join("・")}`));
      const b = el("button", "btn-outline btn-small", "順位を決める");
      b.type = "button";
      b.addEventListener("click", () => openRank(s, g));
      p.appendChild(b);
      box.appendChild(p);
    }
    const decisions = (state.rankDecisions && state.rankDecisions[leagueId]) || {};
    for (const d of Object.values(decisions)) {
      const p = el("div", "rs-tie decided");
      const order = d.teams.slice().sort((a, b) => d.ranks[a] - d.ranks[b]);
      // 成績が変わって同率の組が変わると、この判断は使われない
      const used = [...s.rows.entries()].some(([t, r]) => r.manual && d.teams.includes(t));
      // 保存しているのは組の中の順番（1から）。使っているときは表と同じ順位で見せる
      const shown = t => used ? `${s.rows.get(t)?.rank ?? d.ranks[t]}位` : `組の中で${d.ranks[t]}番`;
      p.appendChild(el("span", null, `本部が決めた順位：${order.map(t => `${name(t)}（${shown(t)}）`).join("・")}`));
      if (!used) p.appendChild(el("span", "rs-stale", "（今の成績では使っていません）"));
      const b = el("button", "btn-text small", "取り消す");
      b.type = "button";
      b.addEventListener("click", () => ctx.runOp(
        { type: "rankSet", leagueId, teams: d.teams, ranks: null },
        { title: "本部が決めた順位を取り消しますか？", ask: ["取り消すと、同率のチームは同じ順位に戻ります。"], success: "順位の判断を取り消しました。" },
      ));
      p.appendChild(b);
      box.appendChild(p);
    }
  }

  /** リーグ戦でない対戦（決勝・オープン戦など）の結果 */
  function renderOthers(index, state) {
    const rows = [...index.fixtures.values()]
      .filter(f => index.stages.get(f.stageId)?.kind !== "league" || !f.leagueId)
      .filter(f => fixtureState(state, f.id).progress !== PROGRESS.notStarted || fixtureState(state, f.id).result);
    $("rs-others-box").hidden = !rows.length;
    $("rs-others").replaceChildren(...rows.map(f => fixtureRow(index, state, f)));
  }

  // -------------------------------------------------------------------------
  // 結果の入力（紙の表紙に近い並び：左右にチームと選手、真ん中にゲームの点数。docs/07）
  // -------------------------------------------------------------------------
  /** 結果を入れられるか（出場チームが2つとも決まっている）。入れられなければ理由 */
  function canEnter(fixtureId) {
    const index = ctx.getIndex();
    const state = ctx.getState();
    const f = index && index.fixtures.get(fixtureId);
    if (!f) return "対戦を1件選ぶと使えます";
    const parts = participantsOf(f, fixtureState(state, fixtureId)).slice(0, 2);
    if (parts.length < 2 || parts.some(p => p.type !== "team" || !p.teamId)) return "出場チームが決まっていません";
    return "";
  }

  function open(fixtureId) {
    const index = ctx.getIndex();
    const state = ctx.getState();
    const why = canEnter(fixtureId);
    if (why) return;
    const f = index.fixtures.get(fixtureId);
    const fs = fixtureState(state, fixtureId);
    editing = fixtureId;
    const rules = resultSettingsOf(index, state);
    const teams = participantsOf(f, fs).slice(0, 2).map(p => p.teamId);
    $("rd-title").textContent = fixtureLabel(f);
    const p = effectivePlacement(f, fs);
    $("rd-sub").textContent = [
      p ? `${index.courts.get(p.courtId)?.name ?? ""}コート ${ctx.formatMinute(p.startMinute)}〜` : "未配置",
      fs.progress === PROGRESS.finished ? "終了" : fs.progress === PROGRESS.inProgress ? "進行中" : "開始前",
      fs.result ? `前回の入力 ${ctx.clockText(fs.result.at)}` : "",
    ].filter(Boolean).join("　");
    $("rd-rules").textContent = `${rules.games}ゲーム（${Math.ceil(rules.games / 2)}ゲーム先取）・${rules.points}点${rules.cap > rules.points ? `・${rules.points - 1}オールからは2点差・${rules.cap}点で打ち切り` : ""}`;
    $("rd-team-0").textContent = index.teams.get(teams[0])?.name ?? "";
    $("rd-team-1").textContent = index.teams.get(teams[1])?.name ?? "";
    const matches = orderMatchesFor(index, state, fixtureId);
    const saved = fs.result ? fs.result.matches : [];
    const box = $("rd-matches");
    box.replaceChildren(...matches.map((m, i) => matchEditor(index, state, f, teams, i, rules, saved[i])));
    $("rd-errors").replaceChildren();
    $("rd-clear").hidden = !fs.result;
    refreshPreview();
    $("result-dialog").showModal();
    box.querySelector("input")?.focus();
  }

  function pairNames(index, state, fixtureId, teamId, i) {
    const o = orderOf(state, fixtureId, teamId);
    const pair = o && Array.isArray(o.pairs) ? o.pairs[i] : null;
    if (!pair) return "（オーダーなし）";
    return pair.map(id => playerOf(index, state, id)?.name ?? "").join("・");
  }

  function matchEditor(index, state, f, teams, i, rules, saved) {
    const box = el("div", "rd-match");
    box.dataset.match = String(i);
    const head = el("div", "rd-match-head");
    head.appendChild(el("span", "rd-match-name", OFFICIAL(i)));
    const status = document.createElement("select");
    status.className = "rd-status";
    status.setAttribute("aria-label", `${OFFICIAL(i)}の結果の種類`);
    for (const key of Object.keys(MATCH_STATUS)) {
      const o = document.createElement("option");
      o.value = key;
      o.textContent = MATCH_STATUS_LABEL[key];
      status.appendChild(o);
    }
    status.value = saved ? saved.status : MATCH_STATUS.played;
    head.appendChild(status);
    const winner = document.createElement("select");
    winner.className = "rd-winner";
    winner.setAttribute("aria-label", `${OFFICIAL(i)}の勝ったペア`);
    [["", "勝ったペアを選ぶ"], ["0", `勝ち：${index.teams.get(teams[0])?.name ?? "左"}`], ["1", `勝ち：${index.teams.get(teams[1])?.name ?? "右"}`]].forEach(([v, t]) => {
      const o = document.createElement("option");
      o.value = v;
      o.textContent = t;
      winner.appendChild(o);
    });
    winner.value = saved && (saved.winner === 0 || saved.winner === 1) ? String(saved.winner) : "";
    head.appendChild(winner);
    head.appendChild(el("span", "rd-match-score"));
    box.appendChild(head);

    const body = el("div", "rd-match-body");
    body.appendChild(el("div", "rd-pair left", pairNames(index, state, f.id, teams[0], i)));
    const games = el("div", "rd-games");
    for (let g = 0; g < rules.games; g++) {
      const line = el("div", "rd-game");
      line.appendChild(el("span", "rd-game-no", `${g + 1}G`));
      const val = saved && saved.games[g] ? saved.games[g] : ["", ""];
      [0, 1].forEach(side => {
        const input = document.createElement("input");
        input.type = "number";
        input.inputMode = "numeric";
        input.min = "0";
        input.max = "99";
        input.className = "rd-point";
        input.dataset.game = String(g);
        input.dataset.side = String(side);
        input.value = val[side] === "" ? "" : String(val[side]);
        input.setAttribute("aria-label", `${OFFICIAL(i)} ${g + 1}ゲーム目 ${side === 0 ? "左" : "右"}の点数`);
        line.appendChild(input);
        if (side === 0) line.appendChild(el("span", "rd-dash", "－"));
      });
      games.appendChild(line);
    }
    body.appendChild(games);
    body.appendChild(el("div", "rd-pair right", pairNames(index, state, f.id, teams[1], i)));
    box.appendChild(body);
    box.appendChild(el("ul", "msg-list warn rd-warn"));
    syncMatch(box);
    return box;
  }

  /** 結果の種類に合わせて、点数の欄と勝者の選び方を出し分ける */
  function syncMatch(box) {
    const status = box.querySelector(".rd-status").value;
    const noPoints = status === MATCH_STATUS.walkover || status === MATCH_STATUS.notPlayed;
    box.querySelector(".rd-games").hidden = noPoints;
    box.querySelector(".rd-winner").hidden = !(status === MATCH_STATUS.retired || status === MATCH_STATUS.walkover);
    box.classList.toggle("muted", status === MATCH_STATUS.notPlayed);
  }

  function onFormChange(event) {
    const box = event.target.closest(".rd-match");
    if (box && event.target.classList.contains("rd-status")) syncMatch(box);
    refreshPreview();
  }

  /** 入力欄から送る形を作る。片方だけの点数は errors に足す */
  function readMatches(errors) {
    return [...$("rd-matches").querySelectorAll(".rd-match")].map((box, i) => {
      const status = box.querySelector(".rd-status").value;
      const m = { status, games: [] };
      if (status === MATCH_STATUS.played || status === MATCH_STATUS.retired) {
        const lines = [...box.querySelectorAll(".rd-game")];
        lines.forEach((line, g) => {
          const [a, b] = [...line.querySelectorAll("input")].map(x => x.value.trim());
          if (a === "" && b === "") return;
          if (a === "" || b === "") {
            errors.push(`${OFFICIAL(i)}の${g + 1}ゲーム目は両方の点数を入れてください。`);
            return;
          }
          m.games.push([Number(a), Number(b)]);
        });
      }
      if (status === MATCH_STATUS.retired || status === MATCH_STATUS.walkover) {
        const w = box.querySelector(".rd-winner").value;
        if (w !== "") m.winner = Number(w);
      }
      return m;
    });
  }

  /** 入れながら、マッチごとの勝敗・チームの勝ち数・ルールに合わない点を出す */
  function refreshPreview() {
    if (!editing) return;
    const index = ctx.getIndex();
    const state = ctx.getState();
    const rules = resultSettingsOf(index, state);
    const matches = readMatches([]);
    const wins = [0, 0];
    [...$("rd-matches").querySelectorAll(".rd-match")].forEach((box, i) => {
      const m = matches[i];
      const o = matchOutcome(m, rules);
      if (o.winner !== null) wins[o.winner] += 1;
      const score = box.querySelector(".rd-match-score");
      score.textContent = m.status === MATCH_STATUS.notPlayed ? "" : o.winner === null ? "" : `${o.winner === 0 ? "左" : "右"}の勝ち（${o.games[0]}-${o.games[1]}）`;
      box.querySelector(".rd-pair.left").classList.toggle("won", o.winner === 0);
      box.querySelector(".rd-pair.right").classList.toggle("won", o.winner === 1);
      // 点数をまだ入れていない試合は、警告を出さない
      const started = m.games.length || m.status !== MATCH_STATUS.played;
      box.querySelector(".rd-warn").replaceChildren(...(started ? o.problems : []).map(p => el("li", null, p)));
    });
    $("rd-total").textContent = `${wins[0]} － ${wins[1]}`;
  }

  async function submitResult(event) {
    event.preventDefault();
    if (event.submitter && event.submitter.value === "cancel") {
      $("result-dialog").close();
      editing = null;
      return;
    }
    const errors = [];
    const matches = readMatches(errors);
    if (errors.length) {
      $("rd-errors").replaceChildren(...errors.map(e => el("li", null, e)));
      return;
    }
    const ok = await ctx.runOp(
      { type: "resultSet", fixtureId: editing, matches },
      { title: "このまま保存しますか？", success: "結果を保存しました。", errorBox: $("rd-errors") },
    );
    if (ok) {
      $("result-dialog").close();
      editing = null;
    }
  }

  async function clearResult() {
    const index = ctx.getIndex();
    const label = fixtureLabel(index.fixtures.get(editing));
    const ok = await ctx.runOp(
      { type: "resultClear", fixtureId: editing },
      { title: "結果を取り消しますか？", ask: [`「${label}」の結果を消して、未入力に戻します。前の内容は操作履歴に残ります。`], success: "結果を取り消しました。", errorBox: $("rd-errors") },
    );
    if (ok) {
      $("result-dialog").close();
      editing = null;
    }
  }

  /** タイムテーブルに出す結果（「2－1」）。結果がなければ空 */
  function scoreText(fixtureId) {
    const index = ctx.getIndex();
    const r = index && fixtureResult(index, ctx.getState(), fixtureId);
    return r ? `${r.matchWins[0]}－${r.matchWins[1]}` : "";
  }

  // -------------------------------------------------------------------------
  // 同率のときの順位（本部の判断）
  // -------------------------------------------------------------------------
  function openRank(s, teams) {
    const index = ctx.getIndex();
    ranking = { leagueId, teams };
    $("rank-note").textContent = RANK_NOTE;
    const first = Math.min(...teams.map(t => s.rows.get(t).rank));
    $("rank-sub").textContent = `${$("rs-league-name").textContent}　${first}位〜${first + teams.length - 1}位を決めます`;
    $("rank-rows").replaceChildren(...teams.map(t => {
      const label = el("label", "rank-row");
      label.appendChild(el("span", "rank-team", index.teams.get(t)?.name ?? t));
      const sel = document.createElement("select");
      sel.dataset.team = t;
      for (let r = 1; r <= teams.length; r++) {
        const o = document.createElement("option");
        o.value = String(r);
        o.textContent = `${first + r - 1}位`;
        sel.appendChild(o);
      }
      label.appendChild(sel);
      return label;
    }));
    $("rank-errors").replaceChildren();
    $("rank-dialog").showModal();
  }

  async function submitRank(event) {
    event.preventDefault();
    if (event.submitter && event.submitter.value === "cancel") {
      $("rank-dialog").close();
      return;
    }
    const ranks = {};
    for (const sel of $("rank-rows").querySelectorAll("select")) ranks[sel.dataset.team] = Number(sel.value);
    const ok = await ctx.runOp(
      { type: "rankSet", leagueId: ranking.leagueId, teams: ranking.teams, ranks },
      { success: "順位を決めました。", errorBox: $("rank-errors") },
    );
    if (ok) $("rank-dialog").close();
  }

  // -------------------------------------------------------------------------
  // 結果の設定（大会ごと：ゲーム数・点数・順位の基準の並び）
  // -------------------------------------------------------------------------
  const CRITERIA_SLOTS = 4;

  function openSettings() {
    const index = ctx.getIndex();
    const s = resultSettingsOf(index, ctx.getState());
    $("rs-games").value = String(s.games);
    $("rs-points").value = String(s.points);
    $("rs-cap").value = String(s.cap);
    const box = $("rs-criteria-list");
    box.replaceChildren();
    for (let i = 0; i < CRITERIA_SLOTS; i++) {
      const label = el("label", "rs-criterion");
      label.appendChild(el("span", null, `${i + 1}番目`));
      const sel = document.createElement("select");
      const none = document.createElement("option");
      none.value = "";
      none.textContent = i === 0 ? "選んでください" : "（なし）";
      sel.appendChild(none);
      for (const [key, name] of Object.entries(RANK_CRITERIA)) {
        const o = document.createElement("option");
        o.value = key;
        o.textContent = name;
        sel.appendChild(o);
      }
      sel.value = s.criteria[i] || "";
      label.appendChild(sel);
      box.appendChild(label);
    }
    $("rs-errors").replaceChildren();
    $("rs-dialog").showModal();
  }

  async function submitSettings(event) {
    event.preventDefault();
    if (event.submitter && event.submitter.value === "cancel") {
      $("rs-dialog").close();
      return;
    }
    const criteria = [...$("rs-criteria-list").querySelectorAll("select")].map(s => s.value).filter(Boolean);
    const settings = {
      games: Number($("rs-games").value),
      points: Number($("rs-points").value),
      cap: Number($("rs-cap").value),
      criteria,
    };
    const ok = await ctx.runOp({ type: "resultSettings", settings }, { success: "結果の設定を保存しました。", errorBox: $("rs-errors") });
    if (ok) $("rs-dialog").close();
  }

  return { render, open, scoreText, canEnter };
}
