// 本部の「選手」の画面（docs/05・docs/11）：チームごとの登録選手の一覧と、選手の追加・変更・欠場
// 欠場はオーダーの選択肢から外すだけ（removed の印）。IDは変えず、前の内容は操作履歴に残る。
// 保存は app.js の runOp（GASの判定を正とする）を使う。
import {
  GENDER_LABEL,
  allPlayers,
  orderSettingsOf,
  divisionColor,
  playerOf,
  sortedDivisionIds,
  teamTag,
} from "./model.js";
import { button, compareNames, comparePlayers, el, icon } from "./ui.js";

/**
 * ctx: { getIndex, getState, runOp }
 * 戻り値：{ render() }
 */
export function createPlayersUi(ctx) {
  const $ = id => document.getElementById(id);
  let editing = null; // { teamId, playerId? }

  $("pl-division").addEventListener("change", render); // ラジオボタンの change が上がってくる
  $("pl-search").addEventListener("input", render);
  $("player-form").addEventListener("submit", submit);
  $("pd-delete").addEventListener("click", toggleRemoved);

  function render() {
    const index = ctx.getIndex();
    const state = ctx.getState();
    if (!index) return;
    fillDivisions(index);
    const division = divisionValue();
    const query = $("pl-search").value.trim().toLowerCase();
    const players = allPlayers(index, state);
    const original = new Set((index.data.players || []).map(p => p.id));
    const seniorAge = orderSettingsOf(index, state).seniorMaleAsFemaleAge;
    const box = $("pl-teams");
    box.replaceChildren();
    // 部ごとにまとめ、部の色を付ける。チームは名前の昇順
    const groups = new Map();
    const teams = [...index.teams.values()].sort((a, b) => compareNames(a.name, b.name));
    for (const team of teams) {
      if (division && team.divisionId !== division) continue;
      const members = players
        .filter(p => p.teamId === team.id)
        .sort(comparePlayers);
      if (query && !team.name.toLowerCase().includes(query) && !members.some(p => p.name.toLowerCase().includes(query))) continue;
      const key = team.divisionId || "";
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(renderTeam(index, state, team, members, original, seniorAge));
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

  /** 部の切り替え（「すべて」と部ごと。部の色の点付き）。選んでいた部は残す */
  function fillDivisions(index) {
    const box = $("pl-division");
    if (box.childElementCount) return;
    const choices = [
      { id: "", name: "すべて" },
      ...sortedDivisionIds(index).map(id => ({ id, name: index.divisions.get(id).name })),
    ];
    for (const d of choices) {
      const label = el("label", "pl-chip" + (d.id ? "" : " all"));
      const input = el("input");
      input.type = "radio";
      input.name = "pl-division";
      input.value = d.id;
      input.checked = !d.id;
      label.appendChild(input);
      if (d.id) label.style.setProperty("--div-color", divisionColor(index, d.id));
      label.appendChild(el("span", null, d.name));
      box.appendChild(label);
    }
  }

  /** 選んでいる部（「すべて」は ""） */
  function divisionValue() {
    const checked = $("pl-division").querySelector("input:checked");
    return checked ? checked.value : "";
  }

  function renderTeam(index, state, team, members, original, seniorAge) {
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
      // 名前の下に「女性枠も可」（N歳以上の男性。オーダーの判定と同じ条件。docs/11）
      const who = el("span", "pl-player");
      who.appendChild(el("span", "pl-player-name", p.name));
      const asFemale = p.gender === "male" && Number.isInteger(seniorAge) && Number.isInteger(p.age) && p.age >= seniorAge;
      if (asFemale) who.appendChild(el("span", "pl-as-female", "女性枠も可"));
      li.appendChild(who);
      // 性別はオーダー画面と同じ色の印（男：青、女：赤）
      const meta = el("span", "pl-meta");
      const gender = p.gender === "male" || p.gender === "female" ? p.gender : "none";
      meta.appendChild(el("span", `pl-gender ${gender}`, gender === "none" ? "性別未登録" : GENDER_LABEL[p.gender].slice(0, 1)));
      if (Number.isInteger(p.age)) meta.appendChild(el("span", "pl-age", `${p.age}歳`));
      const changed = state.players && state.players[p.id];
      const mark = p.removed ? "当日欠場" : !original.has(p.id) ? "当日追加" : changed ? "変更あり" : "";
      if (mark) li.appendChild(el("span", "pl-mark", mark));
      li.appendChild(meta);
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
    // 欠場ボタンは変更のときだけ。当日欠場なら「欠場を取り消す」
    const del = $("pd-delete");
    del.hidden = !player;
    del.replaceChildren(icon(removed ? "undo" : "userOff"), removed ? "欠場を取り消す" : "この選手を欠場");
    del.classList.toggle("danger-text", !removed);
    $("pd-errors").replaceChildren();
    $("player-dialog").showModal();
    $("pd-name").focus();
  }

  /** 入力欄の内容（保存・欠場・取り消しで共通） */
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

  /** 欠場・欠場の取り消し。欠場は確認してから行う */
  async function toggleRemoved() {
    const before = current();
    if (!before) return;
    const team = ctx.getIndex().teams.get(editing.teamId);
    // 欠場・取り消しは、保存前の入力ではなく今の登録内容で行う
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
        title: "この選手を欠場にしてよいですか？",
        success: `「${before.name}」を欠場にしました。`,
        ask: [
          `${team?.name ?? ""}の「${before.name}」を欠場にします。`,
          "オーダーの選択肢に出なくなります。提出済みのオーダーと操作履歴の名前は残り、あとで取り消せます。",
        ],
      });
    } else {
      await save(player, {
        title: "欠場を取り消してよいですか？",
        success: `「${before.name}」の欠場を取り消しました。`,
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
