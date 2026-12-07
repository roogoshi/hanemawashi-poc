// 大会設定のタブ（hq/#settings。docs/11）
// 1. 大会の概要（見るだけ）、2. オーダーの設定、3. 結果の設定（1マッチのルール・打ち切り・順位の決め方）、4. 大会データの読み込み
// 設定の中身の画面（ダイアログ）は orders-ui.js・results-ui.js のものを開く。ここは入口と今の設定の要約だけ。
import {
  RANK_CRITERIA,
  allPlayers,
  matchLabel,
  orderSettingsOf,
  resultSettingsOf,
  sortedDivisionIds,
} from "./model.js";
import { el } from "./ui.js";

const $ = id => document.getElementById(id);

const STOP_GROUPS = [
  ["リーグ戦", ["league"]],
  ["トーナメント", ["final", "knockout"]],
  ["オープン戦", ["open"]],
];

export function createSettingsUi(ctx) {
  const { formatMinute } = ctx;
  $("st-order-open").addEventListener("click", () => ctx.openOrderSettings());
  $("st-result-open").addEventListener("click", () => ctx.openResultSettings());

  function render() {
    const index = ctx.getIndex();
    const state = ctx.getState();
    // 大会データがないときは、読み込みの欄だけを出す
    for (const id of ["st-summary-box", "st-order-box", "st-result-box"]) $(id).hidden = !index;
    if (!index) return;
    renderSummary(index, state);
    renderOrder(index, state);
    renderResult(index, state);
  }

  function renderSummary(index, state) {
    const t = index.data.tournament;
    const players = allPlayers(index, state).filter(p => !p.removed);
    const rows = [
      ["大会名", t.name],
      ["日付", dateText(t.eventDate)],
      ["部", sortedDivisionIds(index).map(id => index.divisions.get(id).name).join("・")],
      ["リーグ", `${index.leagues.size}`],
      ["コート数", `${index.data.courts.length}面`],
      ["チーム数", `${index.data.teams.length}`],
      ["選手数", `${players.length}人`],
      ["対戦数", `${index.fixtures.size}`],
      ["取り込んだ日時", state.importedAt ? dateTimeText(state.importedAt) : "－"],
    ];
    $("st-summary").replaceChildren(...rows.flatMap(([k, v]) => [el("dt", null, k), el("dd", null, v)]));
  }

  function renderOrder(index, state) {
    const s = orderSettingsOf(index, state);
    const d = s.deadline || { type: "none" };
    const deadline = d.type === "fixed"
      ? `${formatMinute(d.time)}まで`
      : d.type === "beforeStart" ? `予定開始の${d.minutesBefore}分前まで` : "なし";
    const rows = [
      ["試合", s.matches.map(matchLabel).join("・")],
      ["1人が出られる試合", `${s.maxMatchesPerPlayer}試合まで`],
      ["提出期限", deadline],
    ];
    $("st-order-state").textContent = state.orderSettings ? "" : "まだ保存していません（今は初期値で表示しています）。";
    $("st-order").replaceChildren(...rows.flatMap(([k, v]) => [el("dt", null, k), el("dd", null, v)]));
  }

  function renderResult(index, state) {
    const s = resultSettingsOf(index, state);
    const kinds = new Set([...index.stages.values()].map(st => st.kind));
    const stop = STOP_GROUPS
      .filter(([, ks]) => ks.some(k => kinds.has(k)) && ks.some(k => s.stopWhenDecided.includes(k)))
      .map(([label]) => label);
    const rows = [
      ["1マッチ", `${s.games}ゲーム・${s.points}点（${s.cap}点で打ち切り）`],
      ["勝敗が決まったら行わない", stop.length ? stop.join("・") : "なし"],
      ["順位の基準", s.criteria.map(c => RANK_CRITERIA[c]).join(" → ")],
    ];
    $("st-result").replaceChildren(...rows.flatMap(([k, v]) => [el("dt", null, k), el("dd", null, v)]));
  }

  return { render };
}

function dateText(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
  if (!m) return iso || "－";
  const w = "日月火水木金土"[new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getDay()];
  return `${Number(m[1])}年${Number(m[2])}月${Number(m[3])}日（${w}）`;
}

function dateTimeText(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "－";
  const pad = n => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
