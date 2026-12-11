// チームの差し替えの画面（docs/05・07・11）。「対戦の編集」のメニューから開く。
// 前のチームのオーダーは無効になり、内容は対戦の履歴に残る。保存は app.js の runOp を使う。
import {
  fixtureLabel,
  fixtureState,
  isTeamReplaced,
  participantLabel,
  participantsOf,
  sortedDivisionIds,
  teamTag,
} from "./model.js";
import { compareNames, el, option } from "./ui.js";

/**
 * ctx: { getIndex, getState, runOp, clockText }
 * 戻り値：{ open(fixtureId) }
 */
// 「元の枠に戻す」の選択肢の値（チームIDと重ならない）
const REVERT = "__revert__";

export function createTeamsUi(ctx) {
  const $ = id => document.getElementById(id);
  let openId = null;

  $("team-form").addEventListener("submit", submit);
  $("td-side").addEventListener("change", fillTeams);
  $("td-team").addEventListener("change", okLabel);

  /** side を渡すと、その枠を選んだ状態で開く（ダブルクリックで「本部決定」の枠を決めるとき） */
  function open(fixtureId, side = 0) {
    const index = ctx.getIndex();
    const state = ctx.getState();
    const f = index.fixtures.get(fixtureId);
    if (!f) return;
    openId = fixtureId;
    const fs = fixtureState(state, fixtureId);
    const parts = participantsOf(f, fs);
    $("td-target").textContent = `${fixtureLabel(f)}（${parts.map(p => participantLabel(index, p)).join(" 対 ") || "出場未定"}）`;
    $("td-side").replaceChildren(...parts.map((p, i) => option(String(i), `${i + 1}つ目の枠：${participantLabel(index, p)}`)));
    if (side > 0 && side < parts.length) $("td-side").value = String(side);
    fillTeams();
    $("td-reason").value = "";
    const history = $("td-history");
    history.replaceChildren();
    if (Array.isArray(fs.teamHistory) && fs.teamHistory.length) {
      history.appendChild(el("p", "hint", "この対戦の差し替えの履歴"));
      const ul = el("ul", "msg-list");
      for (const h of fs.teamHistory) {
        const to = h.to ? index.teams.get(h.to)?.name ?? h.to : "未定";
        const note = [h.revert ? "元に戻す" : "", h.reason || ""].filter(Boolean).join("、");
        ul.appendChild(el("li", null, `${ctx.clockText(h.at)} ${h.fromLabel} → ${to}${note ? `（${note}）` : ""}`));
      }
      history.appendChild(ul);
    }
    $("td-errors").replaceChildren();
    $("team-dialog").showModal();
    // 選んだ枠が「本部決定」なら、チームを選ぶところから始める（docs/11）
    const chosen = parts[Number($("td-side").value)];
    if (chosen && chosen.type === "undecided") $("td-team").focus();
  }

  /** 本部が確定したリーグの順位（チームID → 順位）。確定前は出さない（順位表と同じ） */
  function confirmedRanks(index, state) {
    const ranks = new Map();
    for (const slot of index.data.placementSlots || []) {
      const conf = state.rankConfirmed && state.rankConfirmed[slot.leagueId];
      const r = conf && conf.ranks ? conf.ranks[slot.teamId] : undefined;
      if (Number.isInteger(r)) ranks.set(slot.teamId, r);
    }
    return ranks;
  }

  /** 差し替え先の候補：部ごとにまとめ、選んだ枠の今のチームと相手側のチームは外す。
   * 本部が差し替えた枠なら、先頭に「元の枠に戻す」（「本部決定」なら未定に戻る。docs/11） */
  function fillTeams() {
    const index = ctx.getIndex();
    const f = index.fixtures.get(openId);
    if (!f) return;
    const state = ctx.getState();
    const fs = fixtureState(state, openId);
    const parts = participantsOf(f, fs);
    const ranks = confirmedRanks(index, state);
    const taken = new Set(parts.filter(p => p.type === "team").map(p => p.teamId));
    const sel = $("td-team");
    sel.replaceChildren(option("", "チームを選ぶ"));
    const side = Number($("td-side").value);
    if (isTeamReplaced(fs, side)) {
      const original = (f.participants || [])[side];
      const text = original && original.type === "undecided" ? "未定に戻す" : "元の枠に戻す";
      sel.appendChild(option(REVERT, `${text}（${participantLabel(index, original)}）`));
    }
    okLabel();
    const byDivision = new Map();
    for (const team of index.teams.values()) {
      if (taken.has(team.id)) continue;
      const key = team.divisionId || "";
      if (!byDivision.has(key)) byDivision.set(key, []);
      byDivision.get(key).push(team);
    }
    // 対戦と同じ部を先に出す
    const order = sortedDivisionIds(index);
    const keys = [...byDivision.keys()].sort((a, b) => (b === f.divisionId) - (a === f.divisionId) || order.indexOf(a) - order.indexOf(b));
    for (const key of keys) {
      const group = document.createElement("optgroup");
      group.label = index.divisions.get(key)?.name || "部なし";
      // 部の中は「リーグ → 確定した順位（未確定は後ろ）→ チーム名」の順
      const teams = byDivision.get(key).slice().sort((a, b) =>
        compareNames(teamTag(index, a), teamTag(index, b))
        || (ranks.get(a.id) ?? Infinity) - (ranks.get(b.id) ?? Infinity)
        || compareNames(a.name, b.name));
      for (const team of teams) {
        const rank = ranks.get(team.id);
        group.appendChild(option(team.id, `（${teamTag(index, team)}${rank ? ` ${rank}位` : ""}）${team.name}`));
      }
      sel.appendChild(group);
    }
  }

  /** 保存ボタンの文字：「元の枠に戻す」を選んだら「元に戻す」 */
  function okLabel() {
    $("td-ok").textContent = $("td-team").value === REVERT ? "元に戻す" : "差し替える";
  }

  async function submit(event) {
    if (event.submitter && event.submitter.value === "cancel") return;
    event.preventDefault();
    const teamId = $("td-team").value;
    if (!teamId) {
      $("td-errors").replaceChildren(el("li", null, "差替え後のチームを選んでください。"));
      return;
    }
    const index = ctx.getIndex();
    const revert = teamId === REVERT;
    const label = fixtureLabel(index.fixtures.get(openId));
    const op = { type: "teamSet", fixtureId: openId, side: Number($("td-side").value), reason: $("td-reason").value };
    if (revert) op.revert = true;
    else op.teamId = teamId;
    const ok = await ctx.runOp(
      op,
      {
        title: revert ? "元の枠に戻してよいですか？" : "チームを差し替えてよいですか？",
        success: revert ? `「${label}」の枠を元に戻しました。` : `「${label}」のチームを「${index.teams.get(teamId)?.name ?? teamId}」に差し替えました。`,
        errorBox: $("td-errors"),
      },
    );
    if (ok) {
      openId = null;
      $("team-dialog").close();
    }
  }

  return { open };
}
