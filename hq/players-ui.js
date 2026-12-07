// 本部の「選手」の画面（docs/05・docs/11）：チームごとの登録選手の一覧と、選手の追加・変更・削除。
// 削除はオーダーの選択肢から外すだけ（removed の印）。IDは変えず、前の内容は操作履歴に残る。
// 保存は app.js の runOp（GASの判定を正とする）を使う。
import {
  GENDER_LABEL,
  allPlayers,
  divisionColor,
  playerOf,
  sortedDivisionIds,
  teamTag,
} from "./model.js";
import { button, compareNames, el, icon } from "./ui.js";

/**
 * ctx: { getIndex, getState, runOp }
 * 戻り値：{ render() }
 */
export function createPlayersUi(ctx) {
  const $ = id => document.getElementById(id);
  let editing = null; // { teamId, playerId? }

  $("pl-division").addEventListener("change", render);
  $("pl-search").addEventListener("input", render);
  $("player-form").addEventListener("submit", submit);
  $("pd-delete").addEventListener("click", toggleRemoved);

  function render() {
    const index = ctx.getIndex();
    const state = ctx.getState();
    if (!index) return;
    fillDivisions(index);
    const division = $("pl-division").value;
    const query = $("pl-search").value.trim().toLowerCase();
    const players = allPlayers(index, state);
    const original = new Set((index.data.players || []).map(p => p.id));
    const box = $("pl-teams");
    box.replaceChildren();
    // 部ごとにまとめ、部の色を付ける。チームは名前の昇順
    const groups = new Map();
    const teams = [...index.teams.values()].sort((a, b) => compareNames(a.name, b.name));
    for (const team of teams) {
      if (division && team.divisionId !== division) continue;
      const members = players
        .filter(p => p.teamId === team.id)
        .sort((a, b) => (a.registrationOrder || 0) - (b.registrationOrder || 0));
      if (query && !team.name.toLowerCase().includes(query) && !members.some(p => p.name.toLowerCase().includes(query))) continue;
      const key = team.divisionId || "";
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(renderTeam(index, state, team, members, original));
    }
    const keys = [...groups.keys()].sort((a, b) => rank(index, a) - rank(index, b));
    for (const key of keys) {
      const section = el("section", "pl-division");
      section.style.setProperty("--div-color", divisionColor(index, key));
      const head = el("h2", "pl-division-head");
      head.appendChild(el("span", "pl-division-dot"));
      head.appendChild(document.createTextNode(index.divisions.get(key)?.name || "部なし"));
      head.appendChild(el("span", "pl-division-count", `${groups.get(key).length}チーム`));
      section.appendChild(head);
      const grid = el("div", "pl-teams-grid");
      grid.append(...groups.get(key));
      section.appendChild(grid);
      box.appendChild(section);
    }
    if (!keys.length) box.appendChild(el("p", "hint", "当てはまるチームがありません。"));
  }

  /** 部の並び（部の名前の昇順。部のないチームは最後） */
  function rank(index, divisionId) {
    const i = sortedDivisionIds(index).indexOf(divisionId);
    return i < 0 ? Infinity : i;
  }

  function fillDivisions(index) {
    const sel = $("pl-division");
    if (sel.options.length) return;
    const all = document.createElement("option");
    all.value = "";
    all.textContent = "すべて";
    sel.appendChild(all);
    for (const id of sortedDivisionIds(index)) {
      const o = document.createElement("option");
      o.value = id;
      o.textContent = index.divisions.get(id).name;
      sel.appendChild(o);
    }
  }

  function renderTeam(index, state, team, members, original) {
    const card = el("section", "pl-team");
    card.style.setProperty("--div-color", divisionColor(index, team.divisionId));
    const head = el("div", "pl-head");
    head.appendChild(el("h3", "pl-name", team.name));
    head.appendChild(el("span", "pl-tag", teamTag(index, team)));
    // チームID：オーダー画面の …/order/?team=ID に使う（docs/11）
    const id = el("span", "pl-id", "ID ");
    id.appendChild(el("span", "pl-id-value", team.id)); // クリックでIDだけを選べる
    head.appendChild(id);
    card.appendChild(head);
    const ul = el("ul", "pl-list");
    for (const p of members) {
      const li = el("li", "pl-row" + (p.removed ? " removed" : ""));
      li.appendChild(el("span", "pl-player", p.name));
      li.appendChild(el("span", "pl-meta", [GENDER_LABEL[p.gender] || "性別未登録", Number.isInteger(p.age) ? `${p.age}歳` : ""].filter(Boolean).join("・")));
      const changed = state.players && state.players[p.id];
      const mark = p.removed ? "削除済み" : !original.has(p.id) ? "当日追加" : changed ? "変更あり" : "";
      if (mark) li.appendChild(el("span", "pl-mark", mark));
      li.appendChild(button("変更", "btn-text small", () => open(index, team, p)));
      ul.appendChild(li);
    }
    if (!members.length) ul.appendChild(el("li", "hint", "登録選手がいません。"));
    card.appendChild(ul);
    card.appendChild(button("選手を追加", "btn-outline btn-small", () => open(index, team, null), "plus"));
    return card;
  }

  function open(index, team, player) {
    editing = { teamId: team.id, playerId: player ? player.id : null };
    $("pd-title").textContent = player ? "選手の変更" : "選手の追加";
    $("pd-team").textContent = `${team.name}（${teamTag(index, team)}）`;
    $("pd-name").value = player ? player.name : "";
    $("pd-gender").value = player && player.gender ? player.gender : "";
    $("pd-age").value = player && Number.isInteger(player.age) ? String(player.age) : "";
    const removed = Boolean(player && player.removed);
    $("pd-removed-note").hidden = !removed;
    // 削除ボタンは変更のときだけ。削除済みなら「削除を取り消す」
    const del = $("pd-delete");
    del.hidden = !player;
    del.replaceChildren(icon(removed ? "undo" : "trash"), removed ? "削除を取り消す" : "この選手を削除");
    del.classList.toggle("danger-text", !removed);
    $("pd-errors").replaceChildren();
    $("player-dialog").showModal();
    $("pd-name").focus();
  }

  /** 入力欄の内容（保存・削除・取り消しで共通） */
  function formPlayer(removed) {
    const age = $("pd-age").value.trim();
    const player = {
      teamId: editing.teamId,
      name: $("pd-name").value,
      gender: $("pd-gender").value || null,
      age: age === "" ? null : Number(age),
      removed,
    };
    if (editing.playerId) player.id = editing.playerId;
    return player;
  }

  function current() {
    return editing && editing.playerId ? playerOf(ctx.getIndex(), ctx.getState(), editing.playerId) : null;
  }

  async function submit(event) {
    if (event.submitter && event.submitter.value === "cancel") return;
    event.preventDefault();
    if (!editing) return;
    const player = formPlayer(Boolean(current()?.removed));
    const name = player.name.trim();
    await save(player, {
      title: "この内容で保存してよいですか？",
      success: editing.playerId ? `「${name}」を保存しました。` : `「${name}」を追加しました。`,
    });
  }

  /** 削除・削除の取り消し。削除は確認してから行う */
  async function toggleRemoved() {
    const before = current();
    if (!before) return;
    const team = ctx.getIndex().teams.get(editing.teamId);
    // 削除・取り消しは、保存前の入力ではなく今の登録内容で行う
    const player = {
      id: before.id,
      teamId: before.teamId,
      name: before.name,
      gender: before.gender ?? null,
      age: Number.isInteger(before.age) ? before.age : null,
      removed: !before.removed,
    };
    if (player.removed) {
      await save(player, {
        title: "この選手を削除してよいですか？",
        success: `「${before.name}」を削除しました。`,
        ask: [
          `${team?.name ?? ""}の「${before.name}」を削除します。`,
          "オーダーの選択肢に出なくなります。提出済みのオーダーと操作履歴の名前は残り、あとで取り消せます。",
        ],
      });
    } else {
      await save(player, {
        title: "削除を取り消してよいですか？",
        success: `「${before.name}」の削除を取り消しました。`,
      });
    }
  }

  async function save(player, options) {
    const ok = await ctx.runOp({ type: "playerSet", player }, { ...options, errorBox: $("pd-errors") });
    if (ok) {
      editing = null;
      $("player-dialog").close();
    }
  }

  return { render };
}
