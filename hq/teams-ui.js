// チームの差し替えの画面（docs/05・07・11）。「対戦の編集」のメニューから開く。
// 前のチームのオーダーは無効になり、内容は対戦の履歴に残る。保存は app.js の runOp を使う。
import {
  fixtureLabel,
  fixtureState,
  participantLabel,
  participantsOf,
  teamTag,
} from "./model.js";

/**
 * ctx: { getIndex, getState, runOp, el, clockText }
 * 戻り値：{ open(fixtureId) }
 */
export function createTeamsUi(ctx) {
  const $ = id => document.getElementById(id);
  const { el } = ctx;
  let openId = null;

  $("team-form").addEventListener("submit", submit);
  $("td-side").addEventListener("change", fillTeams);

  function open(fixtureId) {
    const index = ctx.getIndex();
    const state = ctx.getState();
    const f = index.fixtures.get(fixtureId);
    if (!f) return;
    openId = fixtureId;
    const fs = fixtureState(state, fixtureId);
    const parts = participantsOf(f, fs);
    $("td-target").textContent = `${fixtureLabel(f)}（${parts.map(p => participantLabel(index, p)).join(" 対 ") || "出場未定"}）`;
    $("td-side").replaceChildren(...parts.map((p, i) => option(String(i), `${i + 1}つ目の枠：${participantLabel(index, p)}`)));
    fillTeams();
    $("td-reason").value = "";
    const history = $("td-history");
    history.replaceChildren();
    if (Array.isArray(fs.teamHistory) && fs.teamHistory.length) {
      history.appendChild(el("p", "hint", "この対戦の差し替えの履歴"));
      const ul = el("ul", "msg-list");
      for (const h of fs.teamHistory) {
        const to = h.to ? index.teams.get(h.to)?.name ?? h.to : "空き";
        ul.appendChild(el("li", null, `${ctx.clockText(h.at)} ${h.fromLabel} → ${to}${h.reason ? `（${h.reason}）` : ""}`));
      }
      history.appendChild(ul);
    }
    $("td-errors").replaceChildren();
    $("team-dialog").showModal();
  }

  /** 差し替え先の候補：部ごとにまとめ、選んだ枠の今のチームと相手側のチームは外す */
  function fillTeams() {
    const index = ctx.getIndex();
    const f = index.fixtures.get(openId);
    if (!f) return;
    const parts = participantsOf(f, fixtureState(ctx.getState(), openId));
    const taken = new Set(parts.filter(p => p.type === "team").map(p => p.teamId));
    const sel = $("td-team");
    sel.replaceChildren(option("", "チームを選ぶ"));
    const byDivision = new Map();
    for (const team of index.teams.values()) {
      if (taken.has(team.id)) continue;
      const key = team.divisionId || "";
      if (!byDivision.has(key)) byDivision.set(key, []);
      byDivision.get(key).push(team);
    }
    // 対戦と同じ部を先に出す
    const keys = [...byDivision.keys()].sort((a, b) => (b === f.divisionId) - (a === f.divisionId) || index.divisionOrder.indexOf(a) - index.divisionOrder.indexOf(b));
    for (const key of keys) {
      const group = document.createElement("optgroup");
      group.label = index.divisions.get(key)?.name || "部なし";
      for (const team of byDivision.get(key)) group.appendChild(option(team.id, `${team.name}（${teamTag(index, team)}）`));
      sel.appendChild(group);
    }
  }

  async function submit(event) {
    if (event.submitter && event.submitter.value === "cancel") return;
    event.preventDefault();
    const teamId = $("td-team").value;
    if (!teamId) {
      $("td-errors").replaceChildren(el("li", null, "新しいチームを選んでください。"));
      return;
    }
    const index = ctx.getIndex();
    const ok = await ctx.runOp(
      { type: "teamSet", fixtureId: openId, side: Number($("td-side").value), teamId, reason: $("td-reason").value },
      {
        title: "チームを差し替えてよいですか？",
        success: `「${fixtureLabel(index.fixtures.get(openId))}」のチームを「${index.teams.get(teamId)?.name ?? teamId}」に差し替えました。`,
        errorBox: $("td-errors"),
      },
    );
    if (ok) {
      openId = null;
      $("team-dialog").close();
    }
  }

  function option(value, label) {
    const o = document.createElement("option");
    o.value = value;
    o.textContent = label;
    return o;
  }

  return { open };
}
