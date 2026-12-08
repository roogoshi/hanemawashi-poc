// 本部の「結果」の画面（docs/07・docs/11）：結果の入力、リーグの順位表、同率のときの本部の判断、結果の設定。
// 結果入力のダイアログはタイムテーブルからも開く（操作バーの「結果」と「結果未入力」の印）。
// 保存は app.js の runOp（GASの判定を正とする）を使う。
import {
  MATCH_STATUS,
  MATCH_STATUS_LABEL,
  PROGRESS,
  RANK_CRITERIA,
  RANK_CRITERIA_FORMULA,
  RANK_COUNTING_NOTE,
  applyOp,
  divisionColor,
  effectivePlacement,
  fixtureLabel,
  fixtureResult,
  fixtureState,
  leagueStandings,
  matchOutcome,
  orderMatchesFor,
  orderOf,
  STOP_STAGE_KINDS,
  stopsWhenDecided,
  participantLabel,
  participantsOf,
  playerOf,
  rankConfirmation,
  resultSettingsOf,
  sortedDivisionIds,
} from "./model.js";
import { button, compareNames, el, icon } from "./ui.js";

const OFFICIAL = i => `第${i + 1}ダブルス`;
const PROGRESS_TEXT = {
  [PROGRESS.notStarted]: "開始前",
  [PROGRESS.inProgress]: "進行中",
  [PROGRESS.finished]: "終了",
};
/** チームが決まっていない対戦の案内（オープン戦の「本部決定」の枠など） */
const UNDECIDED_NOTE = "タイムテーブルで対戦を選び「対戦の編集」でチームを決めると、結果を入れられます。";
/** 同率で決まらないときの案内（docs/07） */
const RANK_NOTE = "ジャンケンや本部判断などにより、該当チームの順位を決定してください。";
/** 順位の決め手（表の順位の下に小さく出す。1つ目の基準で決まったときは出さない） */
const REASON_TEXT = {
  headToHead: "直接対戦",
  subgroup: "同率どうし",
  manual: "本部判断",
};
/** 順位の基準のうち、集計の列の下に値を出すもの（列・率か差か） */
const CRITERIA_COLUMN = {
  teamDiff: ["wins", "diff"],
  teamRate: ["wins", "rate"],
  matchDiff: ["matches", "diff"],
  matchRate: ["matches", "rate"],
  gameDiff: ["games", "diff"],
  gameRate: ["games", "rate"],
  pointDiff: ["points", "diff"],
  pointRate: ["points", "rate"],
};
const reasonText = reason => (reason ? REASON_TEXT[reason] || RANK_CRITERIA[reason] || "" : "");

/**
 * ctx: { getIndex, getState, runOp, formatMinute, clockText, toast }
 * 戻り値：{ render(), open(fixtureId), scoreText(fixtureId), canEnter(fixtureId) }
 */
export function createResultsUi(ctx) {
  const $ = id => document.getElementById(id);
  let divisionId = null; // 見ている部（1段目の切り替え）
  let leagueId = null; // 順位表で見ているリーグ（2段目でリーグを選んでいるときだけ）
  let pick = null; // 2段目で選んでいるもの（リーグID か "@finals"・"@others"）
  const lastPick = new Map(); // 部ごとに前に見ていたもの（部を切り替えて戻ったとき、それを出す）
  let editing = null; // 結果を入れている対戦のID
  let ranking = null; // { leagueId, teams } 順位を決めている同率のチーム

  $("result-form").addEventListener("submit", submitResult);
  $("result-form").addEventListener("input", refreshPreview);

  // 今入力しているマッチの枠。その枠の警告は、枠から出るまで出さない
  let activeBox = null;
  function setActive(target) {
    const box = target ? target.closest(".rd-match") : null;
    if (box === activeBox) return;
    activeBox = box;
    refreshPreview();
  }
  $("result-form").addEventListener("focusin", e => setActive(e.target));
  $("result-form").addEventListener("focusout", e => setActive(e.relatedTarget));

  $("result-form").addEventListener("change", onFormChange);
  $("rd-clear").addEventListener("click", clearResult);
  $("rd-clear").prepend(icon("undo"));
  $("rank-form").addEventListener("submit", submitRank);
  $("rc-form").addEventListener("submit", submitConfirm);
  $("rs-form").addEventListener("submit", submitSettings);

  // -------------------------------------------------------------------------
  // 結果の画面
  // -------------------------------------------------------------------------
  function render() {
    const index = ctx.getIndex();
    const state = ctx.getState();
    if (!index) return;
    renderMissing(index, state);
    renderSwitch(index);
    renderLegend();
    renderStandings(index, state);
    renderFinals(index, state);
    renderOthers(index, state);
    applyPick();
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
    // 部の色は試合名の頭の小さい丸だけに使う
    btn.style.setProperty("--div-color", divisionColor(index, f.divisionId));
    const p = effectivePlacement(f, fixtureState(state, f.id));
    btn.appendChild(el("span", "order-when", p ? `${ctx.formatMinute(p.startMinute)} ${index.courts.get(p.courtId)?.name ?? ""}コート` : "未配置"));
    btn.appendChild(el("span", "order-name rs-fname", fixtureLabel(f)));
    const names = participantsOf(f, fixtureState(state, f.id)).slice(0, 2).map(x => participantLabel(index, x));
    const score = scoreText(f.id);
    btn.appendChild(el("span", "order-teams", score ? `${names[0]}　${score}　${names[1]}` : names.join(" 対 ")));
    // チームが決まっていない対戦（オープン戦の「本部決定」など）は、決め方を案内する
    const why = canEnter(f.id);
    if (why) {
      btn.classList.add("undecided");
      btn.appendChild(el("span", "order-progress", UNDECIDED_NOTE));
    }
    btn.addEventListener("click", () => open(f.id));
    li.appendChild(btn);
    return li;
  }

  /**
   * 表示の切り替え（2段。docs/11 2026-12-07）。
   * 1段目：部（部の色の丸＋部の名前、名前の昇順）。
   * 2段目：その部のリーグ・「トーナメント」・「そのほか」。押したものを下に出す。
   * 並べるものが1つだけの部では2段目を出さず、その1つを出す。部を切り替えて戻ると、前に見ていたものを出す
   */
  function renderSwitch(index) {
    const fixtures = [...index.fixtures.values()];
    const divisions = sortedDivisionIds(index).filter(id => fixtures.some(f => f.divisionId === id));
    if (!divisions.includes(divisionId)) divisionId = divisions[0] ?? null;
    const kindOf = f => index.stages.get(f.stageId)?.kind;
    const mine = fixtures.filter(f => f.divisionId === divisionId);
    // 2段目に並べるもの：{ key（リーグID か "@finals"・"@others"）, label }
    const items = [...index.leagues.values()]
      .filter(l => l.divisionId === divisionId && mine.some(f => f.leagueId === l.id))
      .sort((a, b) => compareNames(a.name, b.name))
      .map(l => ({ key: l.id, label: l.name }));
    if (mine.some(f => isBracket(index, f))) items.push({ key: "@finals", label: "トーナメント" });
    if (mine.some(f => !isBracket(index, f) && (kindOf(f) !== "league" || !f.leagueId))) items.push({ key: "@others", label: "そのほか" });
    if (!items.some(it => it.key === pick)) {
      const last = lastPick.get(divisionId);
      pick = items.some(it => it.key === last) ? last : items[0]?.key ?? null;
    }
    if (pick) lastPick.set(divisionId, pick);
    leagueId = pick && !pick.startsWith("@") ? pick : null;

    $("rs-divisions").replaceChildren(...divisions.map(id => {
      const b = el("button", "rs-league");
      b.type = "button";
      b.setAttribute("aria-pressed", id === divisionId ? "true" : "false");
      b.style.setProperty("--div-color", divisionColor(index, id));
      b.appendChild(el("span", "pl-division-dot"));
      b.appendChild(document.createTextNode(index.divisions.get(id)?.name ?? ""));
      b.addEventListener("click", () => {
        if (id === divisionId) return;
        divisionId = id;
        pick = null;
        render();
      });
      return b;
    }));
    const sub = $("rs-leagues");
    sub.hidden = items.length < 2;
    sub.replaceChildren(...items.map(it => {
      const b = el("button", "rs-league rs-sub");
      b.type = "button";
      b.setAttribute("aria-pressed", it.key === pick ? "true" : "false");
      b.textContent = it.label;
      b.addEventListener("click", () => {
        if (it.key === pick) return;
        pick = it.key;
        render();
      });
      return b;
    }));
    $("rs-switch").hidden = !divisions.length;
  }

  /**
   * 2段目で選んだものを出す。リーグのときは下にその部のトーナメントとそのほかの対戦も続け、
   * 「トーナメント」「そのほか」のときはそれだけを出す
   */
  function applyPick() {
    $("rs-standings-box").hidden = !leagueId;
    if (leagueId) return;
    if (pick !== "@finals") $("rs-finals-box").hidden = true;
    if (pick !== "@others") $("rs-others-box").hidden = true;
  }

  /** 星取表の凡例（欄の見本を並べる。説明文の代わり） */
  function renderLegend() {
    const box = $("rs-legend");
    if (box.childElementCount) return;
    const sample = (cls, build, label) => {
      const span = el("span", "legend-ic");
      const s = el("span", `rs-legend-cell ${cls}`);
      build(s);
      span.append(s, document.createTextNode(label));
      return span;
    };
    box.append(
      sample("mark", s => s.append(el("span", "rs-mark", "○")), "勝ち"),
      sample("mark", s => s.append(el("span", "rs-mark", "●")), "負け"),
      sample("running", s => s.append(icon("play")), "進行中（開始時刻）"),
    );
  }

  /** 順位表：チームは配置の順で固定、右に集計と順位（docs/07）。対戦の欄を押すと結果を入れる */
  function renderStandings(index, state) {
    if (!leagueId) return;
    const s = leagueStandings(index, state, leagueId);
    const league = index.leagues.get(leagueId);
    $("rs-league-name").textContent = `${index.divisions.get(league.divisionId)?.name ?? ""} ${league.name}`.trim();
    const conf = rankConfirmation(index, state, leagueId, s);
    renderConfirm(index, state, s, conf);
    const criteria = resultSettingsOf(index, state).criteria;
    $("rs-criteria").textContent = `順位の基準：${criteria.map(c => RANK_CRITERIA[c]).join(" → ")}（同率は直接対戦 → 同率どうしで数え直し → 本部の判断）`;

    const table = $("rs-table");
    const head = el("tr");
    head.appendChild(el("th", "rs-team-h", "チーム"));
    // 横の見出しもチーム名（長い名前は2行まで、それ以上は「…」で略す。全部はマウスを乗せると出る）
    s.teams.forEach(t => {
      const th = el("th", "rs-vs-h");
      th.scope = "col";
      th.title = index.teams.get(t)?.name ?? t;
      th.appendChild(el("span", "rs-vs-name", index.teams.get(t)?.name ?? t));
      head.appendChild(th);
    });
    for (const label of ["勝", "敗", "マッチ", "ゲーム", "得点", "順位"]) head.appendChild(el("th", "rs-num-h", label));
    const body = s.teams.map(t => {
      const row = s.rows.get(t);
      const tr = el("tr");
      const name = el("th", "rs-team");
      name.scope = "row";
      name.appendChild(document.createTextNode(index.teams.get(t)?.name ?? t));
      tr.appendChild(name);
      s.teams.forEach(o => tr.appendChild(vsCell(index, state, s.fixtures, t, o)));
      const st = row.stats;
      tr.appendChild(numCell(String(st.wins), criteriaValues(st, "wins", criteria)));
      tr.appendChild(el("td", "rs-num", String(st.losses)));
      tr.appendChild(numCell(`${st.matches[0]}-${st.matches[1]}`, criteriaValues(st, "matches", criteria)));
      tr.appendChild(numCell(`${st.games[0]}-${st.games[1]}`, criteriaValues(st, "games", criteria)));
      tr.appendChild(numCell(`${st.points[0]}-${st.points[1]}`, criteriaValues(st, "points", criteria)));
      // 順位は本部が確定するまで出さない（途中の順位は出さない。docs/11）。確定のあとは確定した順位
      const fixed = conf.confirmed ? conf.confirmed.ranks[t] : null;
      const rank = el("td", "rs-rank" + (fixed ? "" : " none"), fixed ? String(fixed) : "－");
      rank.title = fixed ? `確定した順位（${ctx.clockText(conf.confirmed.at)}）` : "順位は「順位を確定」すると出ます";
      // 決め手は、今の結果での順位が確定した順位と同じときだけ出す（確定のあとで結果が変わったときは出さない）
      const why = fixed && row.rank === fixed ? reasonText(row.reason) : "";
      if (why) {
        rank.appendChild(el("span", "rs-rank-why", why));
        rank.title += `。決め手：${why}`;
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

  /**
   * 集計の欄（「6-3」など）。順位の基準に使う率・差があれば下に小さく出す（例：66.7%・+3）。
   * 押すと計算式（6 ÷ 9 ＝ 66.7%）に切り替わる（iPadではマウスを乗せられないため）
   */
  function numCell(text, values) {
    const td = el("td", "rs-num", text);
    for (const v of values) {
      const b = el("button", "rs-crit", v.short);
      b.type = "button";
      b.title = `${v.label}：${v.formula}`;
      b.setAttribute("aria-label", `${v.label} ${v.formula}`);
      b.addEventListener("click", () => {
        const open = b.classList.toggle("open");
        b.textContent = open ? v.formula : v.short;
      });
      td.appendChild(b);
    }
    return td;
  }

  /**
   * 列（wins・matches・games・points）に出す順位の基準の値（基準の順）。
   * 数の基準は欄の数字そのものなので出さない。結果のないチームも出さない
   */
  function criteriaValues(st, column, criteria) {
    if (!st.played) return [];
    const pair = {
      wins: [st.wins, st.losses],
      matches: st.matches,
      games: st.games,
      points: st.points,
    }[column];
    const out = [];
    for (const c of criteria) {
      const kind = CRITERIA_COLUMN[c];
      if (!kind || kind[0] !== column) continue;
      if (kind[1] === "diff") {
        const d = pair[0] - pair[1];
        const short = d > 0 ? `+${d}` : d < 0 ? `−${-d}` : "0";
        out.push({ label: RANK_CRITERIA[c], short, formula: `${pair[0]} − ${pair[1]} ＝ ${short}` });
      } else {
        // 率の分母：チーム勝率は結果の入った対戦の数（引き分けも入る）、ほかは取った＋取られた
        const n = pair[0];
        const den = column === "wins" ? st.played : pair[0] + pair[1];
        const short = den ? `${(n / den * 100).toFixed(1)}%` : "－";
        out.push({ label: RANK_CRITERIA[c], short, formula: `${n} ÷ ${den} ＝ ${short}` });
      }
    }
    return out;
  }

  /**
   * 対戦の欄（行のチームから見た結果）。同じチームどうしは斜線。
   * 同じ2チームの対戦が2つ以上ある（リーグを二巡する）ときは、欄の中に対戦ごとのボタンを並べる
   */
  function vsCell(index, state, fixtures, t, o) {
    if (t === o) return el("td", "rs-vs self");
    const found = fixtures.filter(x => {
      const teams = participantsOf(x, fixtureState(state, x.id)).slice(0, 2).map(p => p.teamId);
      return teams.includes(t) && teams.includes(o);
    });
    const td = el("td", "rs-vs");
    if (!found.length) return td;
    if (found.length === 1) {
      // 進行中の欄はタイムテーブルと同じ淡い青にする（状態の色をそろえる）
      td.classList.add(fixtureState(state, found[0].id).progress);
      td.appendChild(vsButton(index, state, found[0], t));
      return td;
    }
    td.classList.add("multi");
    const order = f => [Number(f.displayNumber) || 0, f.startMinute ?? 0];
    found.sort((a, b) => order(a)[0] - order(b)[0] || order(a)[1] - order(b)[1]);
    for (const f of found) {
      const btn = vsButton(index, state, f, t);
      btn.classList.add(`is-${fixtureState(state, f.id).progress}`);
      td.appendChild(btn);
    }
    return td;
  }

  /** 対戦の欄の中のボタン（1つの対戦）。押すと結果入力を開く */
  function vsButton(index, state, f, t) {
    const fs = fixtureState(state, f.id);
    const r = fixtureResult(index, state, f.id);
    const btn = el("button", "rs-vs-btn");
    btn.type = "button";
    btn.title = `${fixtureLabel(f)}（${PROGRESS_TEXT[fs.progress]}）：結果を${r ? "直す" : "入れる"}`;
    // 試合番号を欄の左上に小さく
    btn.appendChild(el("span", "rs-fno", String(f.displayNumber ?? "")));
    const main = el("span", "rs-main");
    if (r) {
      const side = r.teams.indexOf(t);
      const mark = r.winner === null ? "△" : r.winner === side ? "○" : "●";
      btn.classList.add(r.winner === null ? "draw" : r.winner === side ? "win" : "lose");
      main.appendChild(el("span", "rs-mark", mark));
      main.appendChild(el("span", "rs-score", `${r.matchWins[side]}-${r.matchWins[1 - side]}`));
    } else {
      // 結果がないときは状態を文字で出す（進行中はタイムテーブルと同じ「▶12:03〜」）
      btn.classList.add(fs.progress === PROGRESS.finished ? "missing" : fs.progress === PROGRESS.inProgress ? "running" : "empty");
      if (fs.progress === PROGRESS.inProgress && fs.actualStart) {
        main.appendChild(icon("play"));
        main.appendChild(document.createTextNode(`${ctx.clockText(fs.actualStart)}〜`));
      } else {
        main.textContent = fs.progress === PROGRESS.finished ? "未入力" : PROGRESS_TEXT[fs.progress];
      }
    }
    btn.appendChild(main);
    btn.addEventListener("click", () => open(f.id));
    return btn;
  }

  /** 見出しの右：結果の数・確定の状態と、確定・取り消しのボタン */
  function renderConfirm(index, state, s, conf) {
    const st = $("rs-league-state");
    const box = $("rs-confirm");
    box.replaceChildren();
    if (conf.confirmed) {
      const c = conf.confirmed;
      // 一部の順位だけ確定したときは、どの順位かを出す
      const which = conf.all ? "" : `（${conf.positions.map(r => `${r}位`).join("・")}）`;
      st.textContent = `順位確定${which} ${ctx.clockText(c.at)}（結果 ${c.played}／${c.total}対戦で確定）`;
      st.className = "rs-league-state done";
      if (conf.stale) {
        st.textContent = "順位確定後に結果が入力されました。確定し直してください。前回の" + st.textContent;
        st.className = "rs-league-state stale";
        box.appendChild(button("確定し直す", "btn-primary btn-small", () => confirmRanks(s)));
      } else if (!conf.all) {
        // 残りの順位を確定する
        box.appendChild(button("順位を確定", s.complete ? "btn-primary btn-small" : "btn-outline btn-small", () => confirmRanks(s)));
      }
      box.appendChild(button("確定を取り消す", "btn-text small", unconfirm, "undo"));
    } else {
      st.textContent = `結果 ${s.played}／${s.total}対戦・順位は未確定`;
      st.className = "rs-league-state";
      // 全対戦の結果がそろったら目立たせる（そろっていなくても確定はできる）
      box.appendChild(button("順位を確定", s.complete ? "btn-primary btn-small" : "btn-outline btn-small", () => confirmRanks(s)));
    }
  }

  /**
   * 順位を確定する画面を開く（docs/11）。確定ずみの順位は選んだ状態で出し、
   * 未確定なら全対戦が終わっているときだけ全部を選んでおく
   */
  function confirmRanks(s) {
    const index = ctx.getIndex();
    const conf = rankConfirmation(index, ctx.getState(), leagueId, s);
    const name = t => index.teams.get(t)?.name ?? t;
    const byRank = new Map();
    for (const t of s.teams.slice().sort((a, b) => s.rows.get(a).rank - s.rows.get(b).rank)) {
      const r = s.rows.get(t).rank;
      if (!byRank.has(r)) byRank.set(r, []);
      byRank.get(r).push(t);
    }
    let tiedAny = false;
    $("rc-sub").textContent = `${$("rs-league-name").textContent}　結果 ${s.played}／${s.total}対戦`;
    $("rc-rows").replaceChildren(...[...byRank].map(([r, teams]) => {
      const tied = teams.some(t => s.rows.get(t).tie);
      if (tied) tiedAny = true;
      const row = el("label", "os-check rc-row" + (tied ? " tied" : ""));
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.value = String(r);
      cb.disabled = tied;
      cb.checked = !tied && (conf.confirmed ? conf.positions.includes(r) : s.complete);
      row.append(cb, el("span", "rc-rank", `${r}位`), el("span", "rc-team", teams.map(name).join("・")));
      if (tied) row.appendChild(el("span", "rc-note", "同率"));
      return row;
    }));
    const hint = $("rc-tie-hint");
    hint.hidden = !tiedAny;
    hint.textContent = s.complete ? "同率の順位は、表の下の「順位を決める」で決めると選べます。" : "同率の順位は、まだ選べません。";
    $("rc-errors").replaceChildren();
    $("rc-dialog").showModal();
  }

  async function submitConfirm(event) {
    event.preventDefault();
    if (event.submitter && event.submitter.value === "cancel") {
      $("rc-dialog").close();
      return;
    }
    const positions = [...$("rc-rows").querySelectorAll("input:checked")].map(cb => Number(cb.value));
    if (!positions.length) {
      $("rc-errors").replaceChildren(el("li", null, "確定する順位を選んでください（確定をやめるときは「確定を取り消す」を押します）。"));
      return;
    }
    const index = ctx.getIndex();
    const state = ctx.getState();
    const s = leagueStandings(index, state, leagueId);
    const conf = rankConfirmation(index, state, leagueId, s);
    const op = { type: "rankConfirm", leagueId, confirm: true, positions };
    const name = t => index.teams.get(t)?.name ?? t;
    const ask = positions.map(r => {
      const teams = s.teams.filter(t => s.rows.get(t).rank === r);
      const why = teams.length === 1 ? reasonText(s.rows.get(teams[0]).reason) : "";
      return `${r}位　${teams.map(name).join("・")}${why ? `（${why}）` : ""}`;
    });
    for (const r of conf.positions) if (!positions.includes(r)) ask.push(`${r}位の確定を外します。`);
    // 確定で空きの枠に入るチーム（入っていたチームが変わるものは警告に出る）
    const trial = applyOp(index, state, op, new Date().toISOString(), { force: true });
    if (trial.ok) 
      if ((trial.changes || []).some(c => !c.from && c.to)) ask.push("");{
      for (const c of trial.changes || []) {
        if (!c.from && c.to) ask.push(`「${fixtureLabel(index.fixtures.get(c.fixtureId))}」に「${name(c.to)}」が入ります。`);
      }
    }
    const part = positions.length < new Set(s.teams.map(t => s.rows.get(t).rank)).size;
    const ok = await ctx.runOp(op, {
      title: `${$("rs-league-name").textContent}の${part ? "選んだ順位" : "順位"}をこれで確定しますか？`,
      ask,
      okLabel: "確定する",
      success: "順位を確定しました。",
      errorBox: $("rc-errors"),
    });
    if (ok) $("rc-dialog").close();
  }

  function unconfirm() {
    ctx.runOp(
      { type: "rankConfirm", leagueId, confirm: false },
      {
        title: "順位の確定を取り消しますか？",
        ask: ["取り消すと、順位は表に出なくなります。この順位で決勝などの枠に入れたチームは外します（開始した対戦と、本部が差し替えた枠はそのまま）。"],
        okLabel: "取り消す",
        success: "順位の確定を取り消しました。",
      },
    );
  }

  // -------------------------------------------------------------------------
  // トーナメント（決勝・順位決定戦など。部ごと）
  // -------------------------------------------------------------------------
  /** トーナメントの表に出す対戦（リーグ戦・オープン戦以外） */
  function isBracket(index, f) {
    const kind = index.stages.get(f.stageId)?.kind;
    return Boolean(kind) && kind !== "league" && kind !== "open";
  }

  /** 見ている部のトーナメント。勝者の枠でつながる順に左から列に並べる */
  function renderFinals(index, state) {
    const fixtures = [...index.fixtures.values()].filter(f => isBracket(index, f) && f.divisionId === divisionId);
    $("rs-finals-box").hidden = !fixtures.length;
    if (!fixtures.length) return;
    $("rs-finals-name").textContent = `${index.divisions.get(divisionId)?.name ?? ""} トーナメント`.trim();
    const ids = new Set(fixtures.map(f => f.id));
    const depth = new Map();
    const depthOf = (f, seen) => {
      if (depth.has(f.id)) return depth.get(f.id);
      if (seen.has(f.id)) return 0;
      seen.add(f.id);
      let d = 0;
      for (const p of f.participants || []) {
        if (p.type === "fixtureOutcome" && ids.has(p.fixtureId)) d = Math.max(d, depthOf(index.fixtures.get(p.fixtureId), seen) + 1);
      }
      depth.set(f.id, d);
      return d;
    };
    fixtures.forEach(f => depthOf(f, new Set()));
    const startOf = f => effectivePlacement(f, fixtureState(state, f.id))?.startMinute ?? Infinity;
    const cols = [];
    for (const f of fixtures.slice().sort((a, b) => startOf(a) - startOf(b))) {
      const d = depth.get(f.id);
      if (!cols[d]) cols[d] = [];
      cols[d].push(f);
    }
    $("rs-finals").replaceChildren(...cols.filter(Boolean).map(col => {
      const c = el("div", "rs-round");
      c.append(...col.map(f => bracketCard(index, state, f)));
      return c;
    }));
    requestAnimationFrame(drawBracketLines);
  }

  /**
   * 勝ち上がりの線：前の対戦の札の右から、次の対戦の枠（「準決勝1の勝者」など）の左へ。
   * 勝者が決まった線は濃い色で、勝ったチームの行から引く（敗者の枠なら負けたチームの行から）
   */
  function drawBracketLines() {
    const box = $("rs-finals");
    box.querySelector("svg.rs-lines")?.remove();
    if ($("rs-finals-box").hidden || !box.childElementCount) return;
    const base = box.getBoundingClientRect();
    const at = node => {
      const r = node.getBoundingClientRect();
      return { left: r.left - base.left + box.scrollLeft, right: r.right - base.left + box.scrollLeft, mid: (r.top + r.bottom) / 2 - base.top + box.scrollTop };
    };
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("class", "rs-lines");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("width", String(box.scrollWidth));
    svg.setAttribute("height", String(box.scrollHeight));
    for (const row of box.querySelectorAll(".rs-bk-side[data-from]")) {
      const src = [...box.querySelectorAll(".rs-bk")].find(c => c.dataset.fid === row.dataset.from);
      if (!src) continue;
      const decided = src.querySelector(row.dataset.outcome === "loser" ? ".rs-bk-side.lose" : ".rs-bk-side.win");
      const a = at(src);
      const b = at(row);
      const x1 = Math.round(a.right);
      const y1 = Math.round(decided ? at(decided).mid : a.mid);
      const x2 = Math.round(at(row.closest(".rs-bk")).left);
      const y2 = Math.round(b.mid);
      const xm = Math.round((x1 + x2) / 2);
      const path = document.createElementNS(NS, "path");
      path.setAttribute("d", `M${x1} ${y1}H${xm}V${y2}H${x2}`);
      path.setAttribute("class", decided ? "rs-line won" : "rs-line");
      svg.appendChild(path);
    }
    box.prepend(svg);
  }

  // 画面の幅が変わったら線を引き直す
  if (typeof ResizeObserver === "function") new ResizeObserver(() => drawBracketLines()).observe($("rs-finals"));

  /** トーナメントの対戦の札：対戦名と時刻、2チーム（元の枠の名前と取ったマッチ数）。押すと結果を入れる */
  function bracketCard(index, state, f) {
    const fs = fixtureState(state, f.id);
    const r = fixtureResult(index, state, f.id);
    const card = el("button", `rs-bk ${fs.progress}`);
    card.type = "button";
    card.dataset.fid = f.id;
    const why = canEnter(f.id);
    card.disabled = Boolean(why);
    card.title = why ? `${fixtureLabel(f)}：${why}` : `${fixtureLabel(f)}（${PROGRESS_TEXT[fs.progress]}）：結果を${r ? "直す" : "入れる"}`;
    const head = el("span", "rs-bk-head");
    head.appendChild(el("span", "rs-bk-title", fixtureLabel(f)));
    const p = effectivePlacement(f, fs);
    let when;
    if (fs.progress === PROGRESS.inProgress && fs.actualStart) {
      when = el("span", "rs-bk-when running");
      when.append(icon("play"), document.createTextNode(`${ctx.clockText(fs.actualStart)}〜`));
    } else {
      when = el("span", "rs-bk-when", fs.progress === PROGRESS.finished ? "終了" : p ? `${ctx.formatMinute(p.startMinute)} ${index.courts.get(p.courtId)?.name ?? ""}コート` : "未配置");
    }
    head.appendChild(when);
    card.appendChild(head);
    participantsOf(f, fs).slice(0, 2).forEach((part, i) => {
      const row = el("span", "rs-bk-side");
      const teamId = part.type === "team" ? part.teamId : null;
      const side = r && teamId ? r.teams.indexOf(teamId) : -1;
      if (side >= 0 && r.winner !== null) row.classList.add(r.winner === side ? "win" : "lose");
      const names = el("span", "rs-bk-team");
      names.appendChild(el("span", teamId ? "rs-bk-name" : "rs-bk-tbd", participantLabel(index, part)));
      // チームが入った枠は、元の枠（「Aリーグ 1位」など）を小さく添える
      const orig = (f.participants || [])[i];
      if (teamId && orig && orig.type !== "team") names.appendChild(el("span", "rs-bk-src", participantLabel(index, orig)));
      // 勝ち上がりの線を引く元（前の対戦）
      if (orig && orig.type === "fixtureOutcome") {
        row.dataset.from = orig.fixtureId;
        row.dataset.outcome = orig.outcome;
      }
      row.appendChild(names);
      row.appendChild(el("span", "rs-bk-score", side >= 0 ? String(r.matchWins[side]) : ""));
      card.appendChild(row);
    });
    card.addEventListener("click", () => open(f.id));
    return card;
  }

  /** 同率で決まらないチーム（本部が決める）と、本部が決めた順位 */
  function renderTies(index, state, s) {
    const box = $("rs-ties");
    box.replaceChildren();
    const name = t => index.teams.get(t)?.name ?? t;
    // 同率の判断は、リーグの全対戦の結果がそろってから出す（途中は同率になりやすいため）
    for (const g of s.complete ? s.unresolved : []) {
      const p = el("div", "rs-tie");
      p.appendChild(el("span", null, `同率で順位が決まりません：${g.map(name).join("・")}`));
      p.appendChild(button("順位を決める", "btn-outline btn-small", () => openRank(s, g)));
      box.appendChild(p);
    }
    const decisions = (state.rankDecisions && state.rankDecisions[leagueId]) || {};
    for (const d of Object.values(decisions)) {
      const p = el("div", "rs-tie decided");
      const order = d.teams.slice().sort((a, b) => d.ranks[a] - d.ranks[b]);
      // 成績が変わって同率の組が変わると、この判断は使われない
      const used = [...s.rows.entries()].some(([t, r]) => r.manual && d.teams.includes(t));
      // 保存しているのは組の中の順番（1から）。上から「→」でつなぐ（同じ順番は「＝」）
      const chain = order.map((t, i) => (i ? (d.ranks[t] === d.ranks[order[i - 1]] ? " ＝ " : " → ") : "") + name(t)).join("");
      p.appendChild(el("span", null, `本部が決めた順位：${chain}`));
      if (!used) p.appendChild(el("span", "rs-stale", "（今の成績では使っていません）"));
      p.appendChild(button("取り消す", "btn-text small", () => ctx.runOp(
        { type: "rankSet", leagueId, teams: d.teams, ranks: null },
        { title: "本部が決めた順位を取り消しますか？", ask: ["取り消すと、同率のチームは同じ順位に戻ります。"], success: "順位の判断を取り消しました。" },
      ), "undo"));
      box.appendChild(p);
    }
  }

  /**
   * リーグ戦でもトーナメントでもない対戦（オープン戦など）の結果。見ている部の分だけ。
   * 開始前の対戦も含め、試合番号の順に並べる
   */
  function renderOthers(index, state) {
    const rows = [...index.fixtures.values()]
      .filter(f => f.divisionId === divisionId)
      .filter(f => !isBracket(index, f) && (index.stages.get(f.stageId)?.kind !== "league" || !f.leagueId))
      .sort((a, b) => (Number(a.displayNumber) || 0) - (Number(b.displayNumber) || 0));
    $("rs-others-box").hidden = !rows.length;
    $("rs-others-name").textContent = `${index.divisions.get(divisionId)?.name ?? ""} そのほかの対戦（オープン戦など）`.trim();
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
    if (why) {
      ctx.toast(`${why}。${UNDECIDED_NOTE}`, true);
      return;
    }
    const f = index.fixtures.get(fixtureId);
    const fs = fixtureState(state, fixtureId);
    editing = fixtureId;
    const rules = resultSettingsOf(index, state);
    const teams = participantsOf(f, fs).slice(0, 2).map(p => p.teamId);
    $("rd-title").textContent = fixtureLabel(f);
    const p = effectivePlacement(f, fs);
    // 状態はタイムテーブルと同じ色のラベル（進行中に入れるときに気づけるように）
    const sub = $("rd-sub");
    sub.replaceChildren(
      el("span", `rd-state ${fs.progress}`, PROGRESS_TEXT[fs.progress]),
      document.createTextNode(p ? `${index.courts.get(p.courtId)?.name ?? ""}コート ${ctx.formatMinute(p.startMinute)}〜` : "未配置"),
    );
    if (fs.result) sub.appendChild(document.createTextNode(`　前回の入力 ${ctx.clockText(fs.result.at)}`));
    $("rd-rules").textContent = `${rules.games}ゲーム（${Math.ceil(rules.games / 2)}ゲーム先取）・${rules.points}点${rules.cap > rules.points ? `・${rules.points - 1}オールからは2点差・${rules.cap}点で打ち切り` : ""}`;
    // チーム名の頭に部の色の点（docs/11）
    teams.slice(0, 2).forEach((id, i) => {
      const team = index.teams.get(id);
      const node = $(`rd-team-${i}`);
      node.textContent = team?.name ?? "";
      if (team?.divisionId) node.style.setProperty("--div-color", divisionColor(index, team.divisionId));
      else node.style.removeProperty("--div-color");
    });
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

  /** ペアの欄：選手の名前を1人1行で縦に積む（オーダーがなければ「（オーダーなし）」） */
  function pairBox(index, state, fixtureId, teamId, i, side) {
    const box = el("div", `rd-pair ${side}`);
    const o = orderOf(state, fixtureId, teamId);
    const pair = o && Array.isArray(o.pairs) ? o.pairs[i] : null;
    if (!pair) {
      box.appendChild(el("span", "rd-player none", "（オーダーなし）"));
      return box;
    }
    for (const id of pair) box.appendChild(el("span", "rd-player", playerOf(index, state, id)?.name ?? ""));
    return box;
  }

  /**
   * 点数の欄を半角数字だけにする。日本語入力がオンのまま打ったら、その場で確定させて半角に直す
   * （ブラウザから日本語入力は切り替えられないため）。iPad などは inputMode="numeric" で数字のキーボード
   */
  function halfWidthDigits(input) {
    const fix = () => {
      const v = input.value.replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/[^0-9]/g, "").slice(0, 2);
      if (v !== input.value) input.value = v;
    };
    input.addEventListener("compositionupdate", () => {
      requestAnimationFrame(() => {
        if (document.activeElement !== input) return;
        input.blur();
        input.focus();
      });
    });
    input.addEventListener("input", e => {
      if (!e.isComposing) fix();
    });
    input.addEventListener("compositionend", () => {
      fix();
      refreshPreview();
    });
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
    body.appendChild(pairBox(index, state, f.id, teams[0], i, "left"));
    const games = el("div", "rd-games");
    for (let g = 0; g < rules.games; g++) {
      const line = el("div", "rd-game");
      line.appendChild(el("span", "rd-game-no", `${g + 1}G`));
      const val = saved && saved.games[g] ? saved.games[g] : ["", ""];
      [0, 1].forEach(side => {
        const input = document.createElement("input");
        // 数字の欄は文字で受け、全角の数字は半角に直す（日本語入力がオンのままでも打てるように）
        input.type = "text";
        input.inputMode = "numeric";
        input.pattern = "[0-9]*";
        input.maxLength = 2;
        input.autocomplete = "off";
        input.className = "rd-point";
        halfWidthDigits(input);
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
    body.appendChild(pairBox(index, state, f.id, teams[1], i, "right"));
    box.appendChild(body);
    const note = el("p", "rd-stop-note", "「未実施」を「通常」にすると、スコアを入力できます。");
    note.hidden = true;
    box.appendChild(note);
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
    if (box && event.target.classList.contains("rd-status")) {
      // 手で種類を選んだマッチは、自動で未実施にしない
      box.dataset.manual = "1";
      delete box.dataset.autoStop;
      syncMatch(box);
    }
    refreshPreview();
  }

  /** 入力欄から送る形を作る。片方だけの点数は errors に足す */
  function readMatch(box) {
    return readOne(box, 0, []);
  }

  function readMatches(errors) {
    return [...$("rd-matches").querySelectorAll(".rd-match")].map((box, i) => readOne(box, i, errors));
  }

  function readOne(box, i, errors) {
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
  }

  /**
   * 打ち切りの段階では、勝敗が決まった後のマッチを自動で「未実施」にする。
   * 点数を入れた・手で種類を選んだマッチは変えない。勝敗が決まらなくなったら「通常」に戻す
   */
  function autoStop(rules) {
    const boxes = [...$("rd-matches").querySelectorAll(".rd-match")];
    const stop = stopsWhenDecided(ctx.getIndex(), ctx.getState(), editing);
    const need = Math.floor(boxes.length / 2) + 1;
    const wins = [0, 0];
    boxes.forEach((box, i) => {
      const decided = stop && Math.max(...wins) >= need;
      const status = box.querySelector(".rd-status");
      const empty = [...box.querySelectorAll(".rd-point")].every(x => x.value.trim() === "");
      if (decided && !box.dataset.manual && status.value === MATCH_STATUS.played && empty) {
        status.value = MATCH_STATUS.notPlayed;
        box.dataset.autoStop = "1";
        syncMatch(box);
      } else if (!decided && box.dataset.autoStop) {
        status.value = MATCH_STATUS.played;
        delete box.dataset.autoStop;
        syncMatch(box);
      }
      box.querySelector(".rd-stop-note").hidden = !(decided && status.value === MATCH_STATUS.notPlayed);
      const o = matchOutcome(readMatch(box), rules);
      if (o.winner !== null) wins[o.winner] += 1;
    });
  }

  /** 入れながら、マッチごとの勝敗・チームの勝ち数・ルールに合わない点を出す */
  function refreshPreview() {
    if (!editing) return;
    const index = ctx.getIndex();
    const state = ctx.getState();
    const rules = resultSettingsOf(index, state);
    autoStop(rules);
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
      // 入力中のマッチ枠の警告は、枠から出るまで出さない
      const shown = box === activeBox ? [] : o.problems;
      box.querySelector(".rd-warn").replaceChildren(...(started ? shown : []).map(p => el("li", null, p)));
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
  function openRank(s, teams, lead = "") {
    const index = ctx.getIndex();
    ranking = { leagueId, teams };
    $("rank-note").textContent = lead ? `${lead}${RANK_NOTE}` : RANK_NOTE;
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
    // 打ち切り：大会にある段階の種類だけ出す（決勝と順位決定戦は「トーナメント」にまとめる）
    const kinds = new Set([...index.stages.values()].map(st => st.kind));
    const groups = [
      ["リーグ戦", ["league"]],
      ["トーナメント（決勝・順位決定戦など）", ["final", "knockout"]],
      ["オープン戦", ["open"]],
    ].filter(([, ks]) => ks.some(k => kinds.has(k)));
    $("rs-stop-list").replaceChildren(...groups.map(([label, ks]) => {
      const row = el("label", "os-check");
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.dataset.kinds = ks.join(",");
      cb.checked = ks.some(k => s.stopWhenDecided.includes(k));
      row.append(cb, document.createTextNode(label));
      return row;
    }));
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
      // 選んだ基準の計算式（選び直すと変わる）
      const formula = el("span", "rs-formula");
      const showFormula = () => { formula.textContent = RANK_CRITERIA_FORMULA[sel.value] || ""; };
      sel.addEventListener("change", showFormula);
      showFormula();
      label.appendChild(formula);
      box.appendChild(label);
    }
    $("rs-counting").replaceChildren(...RANK_COUNTING_NOTE.map(t => el("li", null, t)));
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
      stopWhenDecided: [...$("rs-stop-list").querySelectorAll("input:checked")].flatMap(cb => cb.dataset.kinds.split(",")).filter(k => STOP_STAGE_KINDS.includes(k)),
    };
    const ok = await ctx.runOp({ type: "resultSettings", settings }, { success: "結果の設定を保存しました。", errorBox: $("rs-errors") });
    if (ok) $("rs-dialog").close();
  }

  return { render, open, openSettings, scoreText, canEnter };
}
