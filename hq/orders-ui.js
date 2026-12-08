// 本部のオーダー画面（docs/05・docs/11）：対戦ごとのオーダー（代理入力・修正、紙受領、取り消し）、
// オーダーの状況一覧、オーダーの設定。保存は app.js の runOp（GASの判定を正とする）を使う。
import {
  GENDER_RULE,
  GENDER_RULE_LABEL,
  ORDER_STATUS,
  ORDER_STATUS_LABEL,
  PROGRESS,
  defaultOrderSettings,
  effectivePlacement,
  fixedTeamIds,
  fixtureLabel,
  fixtureState,
  matchLabel,
  orderMatchesFor,
  orderOf,
  orderSettingsOf,
  playerOf,
  teamPlayers,
  validateOrder,
} from "./model.js";
import { button, comparePlayers, el } from "./ui.js";

/**
 * ctx: { getIndex, getState, runOp, toast, formatMinute }
 * 戻り値：{ open(fixtureId), render(), dotFor(fixtureId, teamId), openSettings() }
 */
export function createOrderUi(ctx) {
  const $ = id => document.getElementById(id);
  let openId = null; // 開いている対戦
  // 入力中のチーム（teamId → 入力中の中身 [[選手ID, 選手ID]…]。null は提出済みの中身から始める）。
  // 保存か「やめる」まで残し、ほかの端末の保存でダイアログを作り直しても消えない。閉じると捨てる
  const editing = new Map();
  let editingMatches = null; // 対戦ごとの試合の決め方を編集中

  $("od-close").addEventListener("click", () => $("order-dialog").close());
  $("order-dialog").addEventListener("close", () => {
    if ($("order-dialog").open) return; // 閉じてすぐ別の対戦を開いた場合（close は後から届く）
    openId = null;
    editing.clear();
    editingMatches = null;
  });
  $("order-show-all").addEventListener("change", renderPanel);
  $("order-list").addEventListener("click", event => {
    const btn = event.target.closest("[data-id]");
    if (btn) open(btn.dataset.id);
  });
  $("os-form").addEventListener("submit", submitSettings);
  $("os-deadline").addEventListener("change", syncDeadline);

  // -------------------------------------------------------------------------
  // タイムテーブルの印
  // -------------------------------------------------------------------------
  /** 対戦の左右のオーダーの印（docs/04「左右どちらがオーダー提出済か明示」） */
  function dotFor(fixtureId, teamId) {
    const dot = el("span", "order-dot");
    const order = teamId ? orderOf(ctx.getState(), fixtureId, teamId) : null;
    if (!teamId) {
      dot.classList.add("none");
      dot.title = "出場チーム未定";
      return dot;
    }
    if (!order) {
      dot.title = "オーダー未提出";
    } else if (order.status === ORDER_STATUS.paper) {
      dot.classList.add("paper");
      dot.title = `オーダー：${ORDER_STATUS_LABEL.paper}`;
    } else {
      dot.classList.add("done");
      dot.title = `オーダー：${ORDER_STATUS_LABEL[order.status]}`;
    }
    return dot;
  }

  // -------------------------------------------------------------------------
  // 対戦ごとのオーダー
  // -------------------------------------------------------------------------
  function open(fixtureId) {
    openId = fixtureId;
    editing.clear();
    editingMatches = null;
    renderDialog();
    if (!$("order-dialog").open) $("order-dialog").showModal();
  }

  function renderDialog() {
    if (!openId) return;
    const index = ctx.getIndex();
    const state = ctx.getState();
    const f = index.fixtures.get(openId);
    if (!f) {
      $("order-dialog").close();
      return;
    }
    const fs = fixtureState(state, f.id);
    const p = effectivePlacement(f, fs);
    $("od-title").textContent = `オーダー：${fixtureLabel(f)}`;
    const when = p ? `${index.courts.get(p.courtId)?.name ?? p.courtId}コート ${ctx.formatMinute(p.startMinute)}〜` : "未配置";
    $("od-sub").textContent = `${when}　${fs.progress === PROGRESS.notStarted ? "" : "（開始済み。本部は修正できます）"}`;
    const matches = orderMatchesFor(index, state, f.id);
    $("od-rules").textContent = matches.map(matchLabel).join("・");
    $("od-errors").replaceChildren();
    const sides = $("od-sides");
    // 作り直す前に選んでいた欄（ほかの端末の保存で作り直したとき、同じ欄に戻す）
    const focused = sides.contains(document.activeElement) ? document.activeElement.dataset.slot : null;
    const scrollTop = $("order-dialog").scrollTop;
    sides.replaceChildren();
    const teams = fixedTeamIds(f, fs);
    if (!teams.length) sides.appendChild(el("p", "hint", "出場チームが決まっていません。"));
    for (const teamId of teams) sides.appendChild(renderSide(f, teamId, matches));
    // チームの差し替えで無効にしたオーダー（中身は履歴に残っている）
    for (const h of fs.teamHistory || []) {
      if (!h.voidedOrder) continue;
      const name = index.teams.get(h.from)?.name ?? h.from;
      sides.appendChild(el("p", "hint od-voided", `${h.auto ? "順位・結果の変更で無効" : "差し替えで無効"}：${name}のオーダー（${ORDER_STATUS_LABEL[h.voidedOrder.status]}${h.voidedOrder.pairs ? `：${h.voidedOrder.pairs.map(pair => pair.map(playerName).join("・")).join("／")}` : ""}）`));
    }
    renderMatchOverride(f);
    $("order-dialog").scrollTop = scrollTop;
    if (focused) {
      const again = [...sides.querySelectorAll("select[data-slot]")].find(s => s.dataset.slot === focused);
      if (again) again.focus({ preventScroll: true });
    }
  }

  function renderSide(f, teamId, matches) {
    const index = ctx.getIndex();
    const state = ctx.getState();
    const team = index.teams.get(teamId);
    const order = orderOf(state, f.id, teamId);
    const box = el("section", "od-side");
    const head = el("div", "od-head");
    head.appendChild(el("span", "od-team", team ? team.name : teamId));
    const label = order ? `${ORDER_STATUS_LABEL[order.status]}（${timeOf(order.at)}）` : ORDER_STATUS_LABEL.none;
    head.appendChild(el("span", `od-status ${order ? order.status : "none"}`, label));
    box.appendChild(head);

    if (editing.has(teamId)) {
      box.appendChild(renderEditor(f, teamId, matches, order));
      return box;
    }
    if (order && order.pairs) {
      const ol = el("ol", "od-pairs");
      order.pairs.forEach((pair, i) => {
        const li = el("li");
        li.appendChild(el("span", "od-match", matches[i] ? matches[i].name : `${i + 1}試合目`));
        li.appendChild(document.createTextNode(pair.map(id => playerName(id)).join("・")));
        ol.appendChild(li);
      });
      box.appendChild(ol);
      if (order.pairs.length !== matches.length) {
        box.appendChild(el("p", "hint warn-text", `今の試合の数（${matches.length}試合）と合いません。設定を変えた後に提出されたものです。`));
      }
    }
    const buttons = el("div", "od-buttons");
    const edit = button(order && order.pairs ? "修正" : "代理入力", "btn-outline", () => {
      editing.set(teamId, null);
      renderDialog();
    }, "clipboardPen");
    buttons.appendChild(edit);
    if (!order) buttons.appendChild(button("紙で受け取った", "btn-outline", () => markPaper(f, teamId), "paper"));
    if (order) buttons.appendChild(button("取り消し", "btn-text danger-text", () => clearOrder(f, teamId), "undo"));
    box.appendChild(buttons);
    return box;
  }

  function renderEditor(f, teamId, matches, order) {
    const index = ctx.getIndex();
    const state = ctx.getState();
    const wrap = el("div", "od-editor");
    const players = teamPlayers(index, state, teamId).sort(comparePlayers);
    const draft = editing.get(teamId); // 入力中の中身（作り直す前のもの）。なければ提出済みの中身から
    const selects = [];
    matches.forEach((m, i) => {
      const row = el("div", "od-edit-row");
      row.appendChild(el("span", "od-match", matchLabel(m)));
      for (let k = 0; k < 2; k++) {
        const select = document.createElement("select");
        select.setAttribute("aria-label", `${m.name}の${k + 1}人目`);
        select.dataset.slot = `${teamId}:${i}:${k}`; // 作り直したあと、同じ欄に戻るため
        select.appendChild(new Option("—", ""));
        for (const p of players) select.appendChild(new Option(`${p.name}（${genderText(p, state)}）`, p.id));
        const source = draft || (order && order.pairs) || null;
        const current = source && source[i] ? source[i][k] : "";
        select.value = current || "";
        select.addEventListener("change", () => {
          editing.set(teamId, pairs());
          showRules();
        });
        selects.push({ select, i, k });
        row.appendChild(select);
      }
      wrap.appendChild(row);
    });
    const rules = el("ul", "msg-list warn");
    wrap.appendChild(rules);
    const pairs = () => {
      const out = matches.map(() => ["", ""]);
      for (const { select, i, k } of selects) out[i][k] = select.value;
      return out;
    };
    const showRules = () => {
      const r = validateOrder(index, ctx.getState(), f.id, teamId, pairs());
      rules.replaceChildren(...r.rules.map(t => el("li", null, t)));
    };
    showRules();
    // 保存は右端（ツール全体でそろえる。docs/11）
    const buttons = el("div", "od-buttons save-end");
    buttons.appendChild(button("保存", "btn-primary", async () => {
      const team = index.teams.get(teamId);
      const ok = await ctx.runOp(
        { type: "orderSet", fixtureId: f.id, teamId, pairs: pairs() },
        { title: "大会の決まりに合わない点があります。このまま保存しますか？", success: `${team ? team.name : ""}のオーダーを保存しました。`, errorBox: $("od-errors") },
      );
      if (ok) {
        editing.delete(teamId);
        renderDialog();
      }
    }));
    buttons.appendChild(button("やめる", "btn-text", () => {
      editing.delete(teamId);
      renderDialog();
    }));
    wrap.appendChild(buttons);
    return wrap;
  }

  async function markPaper(f, teamId) {
    const team = ctx.getIndex().teams.get(teamId);
    const ok = await ctx.runOp(
      { type: "orderPaper", fixtureId: f.id, teamId },
      { success: `${team ? team.name : ""}の紙のオーダーを受け取りました。`, errorBox: $("od-errors") },
    );
    if (ok) renderDialog();
  }

  async function clearOrder(f, teamId) {
    const team = ctx.getIndex().teams.get(teamId);
    if (!window.confirm(`${team ? team.name : ""}のオーダーを取り消して、未提出に戻しますか？\n（中身は操作履歴に残ります。参加者はもう一度Webで提出できるようになります）`)) return;
    const ok = await ctx.runOp(
      { type: "orderClear", fixtureId: f.id, teamId },
      { success: `${team ? team.name : ""}のオーダーを取り消しました。`, errorBox: $("od-errors") },
    );
    if (ok) renderDialog();
  }

  /** この対戦だけ試合の決め方を変える（オープン戦などで混合でない対戦。docs/11） */
  function renderMatchOverride(f) {
    const index = ctx.getIndex();
    const state = ctx.getState();
    const settings = orderSettingsOf(index, state);
    const own = settings.fixtureMatches && settings.fixtureMatches[f.id];
    const box = $("od-override");
    box.replaceChildren();
    const saveOverride = async (matchesOrNull, message) => {
      const next = clone(settings);
      next.fixtureMatches = { ...(next.fixtureMatches || {}) };
      if (matchesOrNull) next.fixtureMatches[f.id] = matchesOrNull;
      else delete next.fixtureMatches[f.id];
      if (await saveSettings(next, message, $("od-errors"))) {
        editingMatches = null;
        renderDialog();
      }
    };
    if (editingMatches) {
      const editor = matchListEditor(editingMatches);
      box.appendChild(el("p", "hint", "この対戦だけの試合の決め方です。提出済みのオーダーは変わりません。"));
      box.appendChild(editor.node);
      const buttons = el("div", "od-buttons save-end");
      buttons.appendChild(button("保存", "btn-primary", () => saveOverride(editor.value(), `「${fixtureLabel(f)}」の試合の決め方を保存しました。`)));
      if (own) {
        buttons.appendChild(button("基本に戻す", "btn-text", () => saveOverride(null, `「${fixtureLabel(f)}」の試合の決め方を基本に戻しました。`)));
      }
      buttons.appendChild(button("やめる", "btn-text", () => {
        editingMatches = null;
        renderDialog();
      }));
      box.appendChild(buttons);
      return;
    }
    const link = button(own ? "この対戦の試合の決め方を変える（この対戦だけの指定あり）" : "この対戦だけ試合の決め方を変える", "btn-text small", () => {
      editingMatches = clone(orderMatchesFor(index, state, f.id));
      renderDialog();
    });
    box.appendChild(link);
  }

  // -------------------------------------------------------------------------
  // オーダーの状況一覧
  // -------------------------------------------------------------------------
  function renderPanel() {
    const index = ctx.getIndex();
    const state = ctx.getState();
    if (!index) return;
    const showAll = $("order-show-all").checked;
    const rows = [];
    let missing = 0;
    for (const f of index.fixtures.values()) {
      const fs = fixtureState(state, f.id);
      const teams = fixedTeamIds(f, fs);
      if (!teams.length) continue;
      const lacking = teams.filter(t => !orderOf(state, f.id, t));
      if (fs.progress === PROGRESS.notStarted) missing += lacking.length;
      if (!showAll && (fs.progress !== PROGRESS.notStarted || !lacking.length)) continue;
      rows.push({ f, fs, p: effectivePlacement(f, fs), teams, lacking });
    }
    rows.sort((a, b) => (a.p ? a.p.startMinute : 1e9) - (b.p ? b.p.startMinute : 1e9));
    $("order-count").textContent = missing ? `開始前の未提出 ${missing}件` : "開始前の未提出なし";
    const list = $("order-list");
    list.replaceChildren();
    for (const { f, fs, p, teams, lacking } of rows) {
      const li = el("li");
      const btn = el("button", "order-row");
      btn.type = "button";
      btn.dataset.id = f.id;
      const when = p ? `${ctx.formatMinute(p.startMinute)} ${index.courts.get(p.courtId)?.name ?? ""}コート` : "未配置";
      btn.appendChild(el("span", "order-when", when));
      btn.appendChild(el("span", "order-name", fixtureLabel(f)));
      const status = teams.map(t => {
        const o = orderOf(state, f.id, t);
        const name = index.teams.get(t)?.name ?? t;
        return `${name}：${o ? ORDER_STATUS_LABEL[o.status] : "未提出"}`;
      }).join("　");
      btn.appendChild(el("span", `order-teams${lacking.length ? " lacking" : ""}`, status));
      if (fs.progress !== PROGRESS.notStarted) btn.appendChild(el("span", "order-progress", fs.progress === PROGRESS.inProgress ? "進行中" : "終了"));
      li.appendChild(btn);
      list.appendChild(li);
    }
    if (!rows.length) list.appendChild(el("li", "hint", showAll ? "対戦がありません。" : "開始前で未提出の対戦はありません。"));
  }

  function render() {
    renderPanel();
    if (openId && $("order-dialog").open) renderDialog();
  }

  // -------------------------------------------------------------------------
  // オーダーの設定
  // -------------------------------------------------------------------------
  let baseEditor = null;
  let stageEditors = [];

  function openSettings() {
    const index = ctx.getIndex();
    const state = ctx.getState();
    if (!index) return;
    const s = orderSettingsOf(index, state);
    $("os-note").textContent = state.orderSettings
      ? "変えると、これから入力・提出するオーダーに使います。提出済みのオーダーは変わりません。"
      : "まだ保存していません（大会データから作った初期値です）。保存すると、試合開始のときにオーダー未提出の警告が出るようになります。";
    baseEditor = matchListEditor(s.matches);
    $("os-matches").replaceChildren(baseEditor.node);
    $("os-senior").value = s.seniorMaleAsFemaleAge ?? "";
    $("os-max-per").value = s.maxMatchesPerPlayer;
    $("os-max-multi").value = s.maxMultiMatchPlayers;
    const d = s.deadline || { type: "none" };
    $("os-deadline").value = d.type;
    $("os-deadline-min").value = d.minutesBefore ?? 30;
    $("os-deadline-time").value = Number.isInteger(d.time) ? `${String(Math.floor(d.time / 60)).padStart(2, "0")}:${String(d.time % 60).padStart(2, "0")}` : "";
    syncDeadline();
    // 段階ごとの指定
    const stages = $("os-stages");
    stages.replaceChildren();
    stageEditors = [];
    for (const stage of index.data.stages || []) {
      const own = s.stageMatches && s.stageMatches[stage.id];
      const box = el("div", "os-stage");
      const label = el("label", "os-check");
      const check = document.createElement("input");
      check.type = "checkbox";
      check.checked = Boolean(own);
      label.appendChild(check);
      label.appendChild(document.createTextNode(` ${stage.name}は別に決める`));
      box.appendChild(label);
      const editor = matchListEditor(own || s.matches);
      editor.node.hidden = !check.checked;
      check.addEventListener("change", () => {
        editor.node.hidden = !check.checked;
      });
      box.appendChild(editor.node);
      stages.appendChild(box);
      stageEditors.push({ stageId: stage.id, check, editor });
    }
    $("os-stages-box").hidden = !(index.data.stages || []).length;
    const fixtureCount = Object.keys(s.fixtureMatches || {}).length;
    $("os-fixtures").textContent = fixtureCount
      ? `対戦ごとの指定：${fixtureCount}件（各対戦のオーダー画面で変えます）`
      : "対戦ごとの指定は、各対戦のオーダー画面の「この対戦だけ試合の決め方を変える」で行います。";
    $("os-errors").replaceChildren();
    $("os-dialog").showModal();
  }

  function syncDeadline() {
    const type = $("os-deadline").value;
    $("os-deadline-min-box").hidden = type !== "beforeStart";
    $("os-deadline-time-box").hidden = type !== "fixed";
  }

  async function submitSettings(event) {
    if (event.submitter && event.submitter.value === "cancel") return;
    event.preventDefault();
    const index = ctx.getIndex();
    const current = orderSettingsOf(index, ctx.getState());
    const intOrNull = v => (String(v).trim() === "" ? null : Number(v));
    const time = $("os-deadline-time").value;
    const next = {
      ...clone(current),
      matches: baseEditor.value(),
      stageMatches: {},
      seniorMaleAsFemaleAge: intOrNull($("os-senior").value),
      maxMatchesPerPlayer: Number($("os-max-per").value),
      maxMultiMatchPlayers: Number($("os-max-multi").value),
      deadline: {
        type: $("os-deadline").value,
        minutesBefore: Number($("os-deadline-min").value),
        time: time ? Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5)) : null,
      },
    };
    for (const { stageId, check, editor } of stageEditors) {
      if (check.checked) next.stageMatches[stageId] = editor.value();
    }
    if (await saveSettings(next, "オーダーの設定を保存しました。", $("os-errors"))) $("os-dialog").close();
  }

  function saveSettings(settings, success, errorBox) {
    return ctx.runOp({ type: "orderSettings", settings }, { success, errorBox });
  }

  /** 試合の並び（名前と性別の条件）の編集欄。value() で今の並びを返す */
  function matchListEditor(initial) {
    const node = el("div", "match-editor");
    const rows = el("ol", "match-rows");
    node.appendChild(rows);
    const addRow = m => {
      const li = el("li", "match-row");
      const name = document.createElement("input");
      name.type = "text";
      name.value = m.name;
      name.maxLength = 20;
      name.setAttribute("aria-label", "試合の名前");
      const gender = document.createElement("select");
      gender.setAttribute("aria-label", "性別の条件");
      for (const key of Object.keys(GENDER_RULE)) gender.appendChild(new Option(GENDER_RULE_LABEL[key], key));
      gender.value = m.gender;
      const remove = button("削除", "btn-text small", () => {
        if (rows.children.length > 1) li.remove();
      });
      li.append(name, gender, remove);
      rows.appendChild(li);
    };
    (initial && initial.length ? initial : defaultOrderSettings(ctx.getIndex().data).matches).forEach(addRow);
    node.appendChild(button("試合を足す", "btn-text small", () => {
      if (rows.children.length < 9) addRow({ name: `D${rows.children.length + 1}`, gender: GENDER_RULE.any });
    }));
    return {
      node,
      value: () => [...rows.children].map(li => ({ name: li.querySelector("input").value.trim(), gender: li.querySelector("select").value })),
    };
  }

  // -------------------------------------------------------------------------
  // 小物
  // -------------------------------------------------------------------------
  function playerName(id) {
    const p = playerOf(ctx.getIndex(), ctx.getState(), id);
    return p ? p.name : "（不明な選手）";
  }

  function genderText(p, state) {
    if (p.gender === "female") return "女";
    if (p.gender !== "male") return "性別未登録";
    const age = orderSettingsOf(ctx.getIndex(), state).seniorMaleAsFemaleAge;
    return age !== null && age !== undefined && Number.isInteger(p.age) && p.age >= age ? `男・${p.age}歳` : "男";
  }

  function timeOf(iso) {
    const t = Date.parse(iso);
    if (Number.isNaN(t)) return "";
    const d = new Date(t);
    return `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
  }

  function clone(v) {
    return JSON.parse(JSON.stringify(v));
  }

  return { open, render, dotFor, openSettings, isOpen: () => Boolean(openId) };
}
