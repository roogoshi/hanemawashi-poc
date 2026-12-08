// 本部 タイムテーブル画面。
// 状態の変更は model.js の純粋関数で行い、store に保存できてから画面へ反映する。
import {
  formatMinute,
  validateAgainstSchema,
  validateSemantics,
} from "../shared/operations-validate.js";
import { el, icon, option, pageTitle } from "./ui.js";
import {
  PROGRESS,
  PROGRESS_LABEL,
  PRINT_STATUS,
  PRINT_STATUS_LABEL,
  SLOT_MINUTES,
  applyOp,
  divisionColor as divisionColorOf,
  basePlacement,
  buildIndex,
  effectivePlacement,
  estimatedStart,
  fixtureLabel,
  fixtureState,
  hasOperations,
  initialState,
  participantLabel,
  participantsOf,
  playerOf,
  printStatus,
  sortedDivisionIds,
} from "./model.js";
import { createOrderUi } from "./orders-ui.js";
import { createPlayersUi } from "./players-ui.js";
import { createTeamsUi } from "./teams-ui.js";
import { createPrintUi, printIconName } from "./print-ui.js";
import { createResultsUi } from "./results-ui.js";
import { createSettingsUi } from "./settings-ui.js";
import { GasError, callGas, createStore, loadSettings, saveSettings } from "./store.js";

const SCHEMA_URL = "../interop/operations-export-v1.schema.json";
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const OP_LABEL = {
  start: "試合開始",
  end: "終了",
  undoStart: "開始を取消",
  undoEnd: "終了を取消",
  move: "コート・時間変更",
  swap: "入れ替え",
  shift: "時間をずらす",
  import: "JSON取込",
  orderSubmit: "オーダー提出",
  orderSet: "オーダー代理入力・修正",
  orderPaper: "紙オーダー受領",
  orderClear: "オーダー取り消し",
  orderSettings: "オーダーの設定",
  playerSet: "選手の追加・変更・欠場",
  teamSet: "チームの差し替え",
  printMark: "審判用紙の印刷",
  printClear: "印刷の記録の取り消し",
  resultSet: "結果の入力",
  resultClear: "結果の取り消し",
  resultSettings: "結果の設定",
  rankSet: "順位の判断",
  rankConfirm: "順位の確定",
};

const $ = id => document.getElementById(id);
const settings = loadSettings();
const store = createStore(settings);

let index = null;
let state = null;
let pendingImport = null;
let schemaPromise = null;
let selected = new Set();
let lastClicked = null;
// 複数選択モード（iPadなどキーボードのない端末向け）。オンの間はタップで選択に追加・解除する
let multiMode = false;
// 保存中（共有のときは GAS の応答待ち）。この間は操作ボタンを押せない
let busy = false;
let grid = { start: 540, end: 1080, rows: 27 };
// オーダーの画面（orders-ui.js）・選手のタブ（players-ui.js）・チームの差し替え（teams-ui.js）。保存は runOp を使う
let orderUi = null;
let playersUi = null;
let teamsUi = null;
let printUi = null;
let resultsUi = null;
let settingsUi = null;
// 表示中のタブ（timetable / results / players）。アドレスの # で覚える
let view = "timetable";
// 表の行は20分ごとに線を引くが、位置は5分単位で計算する（1試合15分などの大会でも正しい位置と高さにする）
const GRID_STEP = 5;
const STEPS_PER_SLOT = SLOT_MINUTES / GRID_STEP;
/** 開始・終了（分）から表の行の指定（見出し行の次が1マス目）を作る */
function gridRowFor(startMinute, endMinute) {
  const from = 2 + Math.round((startMinute - grid.start) / GRID_STEP);
  const span = Math.max(1, Math.round((endMinute - startMinute) / GRID_STEP));
  return `${from} / span ${span}`;
}

// ---------------------------------------------------------------------------
// 起動
// ---------------------------------------------------------------------------
async function boot() {
  bindStatus();
  bindEvents();
  orderUi = createOrderUi({
    getIndex: () => index,
    getState: () => state,
    runOp: (op, options) => runOp(op, options),
    toast,
    formatMinute,
  });
  const shared = { getIndex: () => index, getState: () => state, runOp: (op, options) => runOp(op, options), clockText };
  playersUi = createPlayersUi(shared);
  teamsUi = createTeamsUi(shared);
  printUi = createPrintUi({
    ...shared,
    formatMinute,
    toast,
    confirm: (title, lines, okLabel) => confirmWarnings(title, lines, okLabel),
    select: id => {
      selected = new Set([id]);
      lastClicked = id;
      refreshSelection();
      document.querySelector(`.fx[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
    },
  });
  resultsUi = createResultsUi({ ...shared, formatMinute, toast });
  settingsUi = createSettingsUi({
    ...shared,
    formatMinute,
    openOrderSettings: () => orderUi.openSettings(),
    openResultSettings: () => resultsUi.openSettings(),
  });
  window.addEventListener("hashchange", showView);
  bindNav();
  tickClock();
  window.addEventListener("resize", fitGrid);
  window.visualViewport?.addEventListener("resize", fitGrid);
  reserveBarSpace();
  if (window.ResizeObserver) {
    new ResizeObserver(() => {
      reserveBarSpace();
      fitGrid();
    }).observe($("actionbar"));
  }
  setInterval(tickClock, 15000);
  try {
    const current = await store.loadCurrent();
    if (current) {
      setData(current.data, current.state);
    } else {
      showEmpty();
    }
  } catch (error) {
    showEmpty();
    toast("保存データを読み込めませんでした：" + error.message, true);
  }
  store.onExternalChange(latest => applyExternal(latest));
}

/** 別の端末・タブの変更を反映する。取り込み直しがあれば大会データから読み直す。 */
async function applyExternal(latest) {
  if (!latest) return;
  if (!index || latest.tournamentId !== state.tournamentId || latest.importedAt !== state.importedAt) {
    try {
      const current = await store.loadCurrent();
      if (current) {
        setData(current.data, current.state);
        toast("大会データを読み込み直しました。");
      }
    } catch (error) {
      // 次の定期読み込みで取り直す
    }
    return;
  }
  if (latest.version === state.version) return;
  state = latest;
  render();
  toast(store.kind === "gas" ? "ほかの端末の変更を反映しました。" : "別のタブでの変更を反映しました。");
}

function setData(data, nextState) {
  index = buildIndex(data);
  state = nextState;
  selected = new Set([...selected].filter(id => index.fixtures.has(id)));
  $("event-name").textContent = data.tournament.name;
  $("empty").hidden = true;
  $("nav-open").hidden = false;
  showView();
}

/** 大会データがないとき：大会設定のうち「大会データの読み込み」だけを出す */
function showEmpty() {
  $("board").hidden = true;
  $("players-view").hidden = true;
  $("results-view").hidden = true;
  $("settings-view").hidden = false;
  $("nav-open").hidden = true;
  $("view-name").textContent = "";
  $("actionbar").hidden = true;
  $("empty").hidden = false;
  reserveBarSpace();
  settingsUi.render();
  prepareImport();
}

const VIEW_NAME = {
  timetable: "タイムテーブル",
  results: "結果",
  players: "選手",
  settings: "大会設定",
};
const VIEW_HASH = {
  "#results": "results",
  "#players": "players",
  "#settings": "settings",
};

/** アドレスの # に合わせて画面を切り替える（#results：結果、#players：選手、#settings：大会設定、ほか：タイムテーブル） */
function showView() {
  view = VIEW_HASH[location.hash] || "timetable";
  for (const link of document.querySelectorAll("#nav-drawer [data-view]")) {
    if (link.dataset.view === view) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  closeNav();
  if (!index) return;
  $("view-name").textContent = VIEW_NAME[view];
  document.title = pageTitle(`はねまわし 本部 ${VIEW_NAME[view]}`);
  closeEditMenu();
  $("board").hidden = view !== "timetable";
  $("players-view").hidden = view !== "players";
  $("results-view").hidden = view !== "results";
  $("settings-view").hidden = view !== "settings";
  if (view === "settings") prepareImport();
  // 操作バーはタイムテーブルの対戦を操作するもの。結果・選手のタブでは出さない
  $("actionbar").hidden = view !== "timetable";
  reserveBarSpace();
  render();
}

const NAV_PIN_KEY = "hanemawashi:v1:navPinned";
// 固定できるのは広い画面だけ（狭いと表が狭くなりすぎるため）
const NAV_PIN_MEDIA = window.matchMedia("(min-width: 1024px)");

function navPinned() {
  return document.body.classList.contains("nav-pinned");
}

/** 固定の設定と画面の幅に合わせて、メニューを左に出したままにするか、ふだんどおり閉じるか */
function applyNavPin() {
  const drawer = $("nav-drawer");
  const want = localStorage.getItem(NAV_PIN_KEY) === "1";
  const pinned = want && NAV_PIN_MEDIA.matches;
  if (pinned !== navPinned() || pinned !== (drawer.open && !drawer.matches(":modal"))) {
    if (drawer.open) drawer.close();
    document.body.classList.toggle("nav-pinned", pinned);
    if (pinned) drawer.show(); // 重ねずに出す（本文は右へずらす）
  }
  $("nav-pin").setAttribute("aria-pressed", String(want));
  $("nav-pin-label").textContent = want ? "メニューの固定を外す" : "メニューを固定";
  fitGrid();
}

/** 左のメニュー：ボタンで開き、項目・外側・Esc・×で閉じる。固定しているときは閉じない */
function bindNav() {
  const drawer = $("nav-drawer");
  $("nav-pin").addEventListener("click", () => {
    const want = localStorage.getItem(NAV_PIN_KEY) === "1";
    localStorage.setItem(NAV_PIN_KEY, want ? "0" : "1");
    applyNavPin();
  });
  NAV_PIN_MEDIA.addEventListener("change", applyNavPin);
  applyNavPin();
  // 取込プレビューは手元の開発サーバーだけにあるので、手元で開いたときだけメニューに出す
  $("nav-import-preview").hidden = !["127.0.0.1", "localhost", "[::1]"].includes(location.hostname);
  $("nav-open").addEventListener("click", () => {
    closeEditMenu();
    drawer.showModal();
    $("nav-open").setAttribute("aria-expanded", "true");
    $("drawer-nav").focus();
  });
  $("nav-close").addEventListener("click", closeNav);
  // 項目は今の画面でも閉じる（# が変わらないと hashchange が来ないため）
  for (const link of drawer.querySelectorAll("[data-view]")) link.addEventListener("click", closeNav);
  drawer.addEventListener("click", event => {
    if (event.target === drawer) closeNav();
  });
  drawer.addEventListener("close", () => $("nav-open").setAttribute("aria-expanded", "false"));
}

function closeNav() {
  const drawer = $("nav-drawer");
  if (navPinned()) return;
  if (drawer.open) drawer.close();
}

// ---------------------------------------------------------------------------
// 描画
// ---------------------------------------------------------------------------
function render() {
  if (view === "players") {
    playersUi.render();
    return;
  }
  if (view === "results") {
    resultsUi.render();
    return;
  }
  if (view === "settings") {
    settingsUi.render();
    return;
  }
  computeGridRange();
  renderLegend();
  renderGrid();
  renderUnscheduled();
  orderUi.render();
  printUi.render();
  renderLog();
  updateActions();
  tickClock();
  fitGrid();
}

/** ページの下に操作バーの高さ分の余白を取る（フッターなどが操作バーの裏に隠れないように） */
function reserveBarSpace() {
  document.body.style.paddingBottom = `${$("actionbar").hidden ? 0 : $("actionbar").offsetHeight + 24}px`;
}

/** 表の枠の下端を操作バーの上にそろえる（裏に入ると横スクロールバーが隠れて横に動かせないため） */
function fitGrid() {
  const wrap = $("grid-wrap");
  const bar = $("actionbar");
  if (!wrap || !bar || $("board").hidden) return;
  const viewport = window.visualViewport ? window.visualViewport.height : window.innerHeight;
  // 枠の上端はページの先頭からの位置で見る（ページを下へ動かしても同じ高さにする）
  const barTop = Math.min(bar.getBoundingClientRect().top, viewport);
  const wrapTopInPage = wrap.getBoundingClientRect().top + window.scrollY;
  const height = Math.round(barTop - wrapTopInPage - 12);
  wrap.style.maxHeight = `${Math.max(240, height)}px`;
}

function computeGridRange() {
  const t = index.data.tournament;
  let start = Number.isInteger(t.startMinute) ? t.startMinute : 540;
  let end = Number.isInteger(t.targetEndMinute) ? t.targetEndMinute : start + 540;
  for (const f of index.fixtures.values()) {
    const p = effectivePlacement(f, fixtureState(state, f.id));
    if (!p) continue;
    start = Math.min(start, p.startMinute);
    end = Math.max(end, p.endMinute);
  }
  start = Math.floor(start / SLOT_MINUTES) * SLOT_MINUTES;
  end = Math.ceil(end / SLOT_MINUTES) * SLOT_MINUTES;
  grid = { start, end, rows: (end - start) / SLOT_MINUTES };
}

/** 対戦名。JSONの displayName を優先し、なければ「部＋リーグ 番号」を組み立てる。 */
function fixtureTitle(f) {
  if (f.displayName) return f.displayName;
  const division = index.divisions.get(f.divisionId)?.name || "";
  const league = f.leagueId ? index.leagues.get(f.leagueId)?.name || "" : "";
  const stage = index.stages.get(f.stageId)?.name || "";
  const number = f.displayNumber ? ` ${f.displayNumber}` : "";
  return `${division}${league || stage}${number}`.trim();
}

function divisionColor(divisionId) {
  return divisionColorOf(index, divisionId);
}

function renderLegend() {
  const box = $("legend");
  box.replaceChildren();
  // 部の名前の昇順（1部→4部）
  for (const id of sortedDivisionIds(index)) {
    const span = el("span", null, index.divisions.get(id).name);
    const sw = el("i", "sw");
    sw.style.background = divisionColor(id);
    span.prepend(sw);
    box.appendChild(span);
  }
  // 状態の凡例（開始前は白なので出さない）
  const states = [
    ["#e3eefd", "進行中"],
    ["#ececef", "終了"],
  ];
  for (const [color, label] of states) {
    const span = el("span", null, label);
    const sw = el("i", "sw");
    sw.style.background = color;
    span.prepend(sw);
    box.appendChild(span);
  }
  // オーダーの丸（チーム名の左）
  for (const [cls, label] of [["", "オーダー未提出"], ["done", "提出済み"], ["paper", "紙受領"]]) {
    const span = el("span", "legend-ic", label);
    span.prepend(el("span", `order-dot ${cls}`.trim()));
    box.appendChild(span);
  }
  // 審判用紙の印（オーダー待ちのごく薄い印と、手書き・追加提出は吹き出しで説明）
  for (const [status, label] of [["ready", "印刷待ち"], ["printed", "印刷済み"], ["reprint", "再印刷待ち"]]) {
    const span = el("span", "legend-ic", label);
    const mark = el("span", `print-mark ${status}`);
    mark.appendChild(icon(printIconName(status)));
    span.prepend(mark);
    box.appendChild(span);
  }
  // 結果を入れた対戦の印（スコアは出さない。docs/11）。終了前はオレンジ、終了後は灰色
  for (const [cls, label] of [["result-done early", "結果入力済み（試合終了前）"], ["result-done", "結果入力済み"]]) {
    const span = el("span", "legend-ic", label);
    const mark = el("span", cls);
    mark.appendChild(icon("check"));
    span.prepend(mark);
    box.appendChild(span);
  }
  // 変更したときだけ表に出る印は後ろに置く（docs/11）
  const movedLegend = el("span", "legend-ic", "編集済み");
  movedLegend.prepend(icon("history"));
  box.appendChild(movedLegend);
  const teamLegend = el("span", "legend-ic", "チーム差し替え");
  teamLegend.prepend(icon("swapTeam"));
  box.appendChild(teamLegend);
  const counts = { notStarted: 0, inProgress: 0, finished: 0 };
  for (const f of index.fixtures.values()) counts[fixtureState(state, f.id).progress]++;
  // 進み具合の件数は凡例と分けて右に置く
  box.appendChild(el("span", "legend-count", `開始前 ${counts.notStarted}／進行中 ${counts.inProgress}／終了 ${counts.finished}（全${index.fixtures.size}対戦）`));
}

function renderGrid() {
  const g = $("grid");
  const courts = index.courtOrder;
  g.style.gridTemplateColumns = `64px repeat(${courts.length}, minmax(140px, 1fr))`;
  g.style.gridTemplateRows = `34px repeat(${grid.rows * STEPS_PER_SLOT}, calc(var(--row-h) / ${STEPS_PER_SLOT}))`;
  const frag = document.createDocumentFragment();

  const corner = el("div", "corner");
  place(corner, 1, 1);
  frag.appendChild(corner);
  courts.forEach((courtId, ci) => {
    const head = el("div", "cell-head", `${index.courts.get(courtId).name}コート`);
    head.setAttribute("role", "columnheader");
    place(head, ci + 2, 1);
    frag.appendChild(head);
  });
  for (let r = 0; r < grid.rows; r++) {
    const minute = grid.start + r * SLOT_MINUTES;
    const isHour = minute % 60 === 0;
    const time = el("div", "cell-time" + (isHour ? " hour" : ""), formatMinute(minute));
    time.style.gridColumn = "1";
    time.style.gridRow = gridRowFor(minute, minute + SLOT_MINUTES);
    frag.appendChild(time);
    courts.forEach((_, ci) => {
      const bg = el("div", "cell-bg" + (isHour ? " hour" : ""));
      bg.style.gridColumn = String(ci + 2);
      bg.style.gridRow = gridRowFor(minute, minute + SLOT_MINUTES);
      frag.appendChild(bg);
    });
  }

  const now = el("div", "now-line");
  now.id = "now-line";
  now.hidden = true;
  frag.appendChild(now);

  for (const f of index.fixtures.values()) {
    const fs = fixtureState(state, f.id);
    const p = effectivePlacement(f, fs);
    if (!p) continue;
    const ci = courts.indexOf(p.courtId);
    if (ci < 0) continue;
    const block = renderFixture(f, fs, p);
    block.style.gridColumn = String(ci + 2);
    block.style.gridRow = gridRowFor(p.startMinute, p.endMinute);
    frag.appendChild(block);
  }
  g.replaceChildren(frag);
}

function renderFixture(f, fs, p) {
  const block = el("div", `fx ${fs.progress}` + (selected.has(f.id) ? " selected" : ""));
  block.dataset.id = f.id;
  block.tabIndex = 0;
  block.setAttribute("role", "gridcell");
  block.setAttribute("aria-selected", selected.has(f.id) ? "true" : "false");
  block.style.setProperty("--div-color", divisionColor(f.divisionId));

  // 1行目：対戦名（番号が切れないよう1行を使う）
  const top = el("div", "top");
  top.appendChild(el("span", "num", fixtureTitle(f)));
  block.appendChild(top);

  const parts = participantsOf(f, fs);
  parts.slice(0, 2).forEach((part, i) => {
    const side = el("div", "side" + (part.type === "team" ? "" : " tbd"));
    side.appendChild(orderUi.dotFor(f.id, part.type === "team" ? part.teamId : null));
    const nameEl = el("span", "name", participantLabel(index, part));
    // 順位・結果から入ったチームは、元の枠（「Aリーグ 1位」など）を吹き出しで出す
    if (fs.autoTeams && fs.autoTeams[i] && fs.autoTeams[i] === part.teamId) nameEl.title = participantLabel(index, (f.participants || [])[i]);
    side.appendChild(nameEl);
    // 本部が差し替えた枠には印を付け、元のチームと理由を吹き出しで出す（自動で入ったチームは差し替えではない）
    const manual = fs.teams && fs.teams[i] && fs.teams[i] !== (fs.autoTeams && fs.autoTeams[i]);
    const replaced = manual ? [...(fs.teamHistory || [])].reverse().find(h => h.side === i && !h.auto) : null;
    if (replaced) {
      const mark = el("span", "replaced");
      mark.appendChild(icon("swapTeam"));
      mark.title = `差し替え（元：${replaced.fromLabel}${replaced.reason ? `、${replaced.reason}` : ""}）`;
      side.appendChild(mark);
    }
    block.appendChild(side);
  });

  const icons = el("div", "icons");
  // 審判用紙の印（docs/06）。押すと印刷する。Tab の止まり先は枠だけにする
  const ps = printStatus(index, state, f.id);
  const pr = el("button", `print-mark ${ps.status}`);
  pr.type = "button";
  pr.tabIndex = -1;
  pr.title = `審判用紙：${PRINT_STATUS_LABEL[ps.status]}${ps.reasons.length ? `（${ps.reasons.join(" ")}）` : ""}
押すと印刷します`;
  pr.setAttribute("aria-label", `審判用紙を印刷（${PRINT_STATUS_LABEL[ps.status]}）`);
  pr.appendChild(icon(printIconName(ps.status)));
  icons.appendChild(pr);
  if (p.moved) {
    // 編集済みの印（コート・時間を変えた対戦だけ）。元の配置は吹き出しで出す
    const moved = el("span", "moved");
    moved.appendChild(icon("history"));
    const base = basePlacement(f);
    moved.title = `編集済み（元の予定：${base ? `${index.courts.get(base.courtId)?.name ?? base.courtId}コート ${formatMinute(base.startMinute)}` : "未配置"}）`;
    icons.appendChild(moved);
  }
  // 結果はスコアを出さず、入れたことだけ印で出す（終了前はオレンジ）。終了して未入力なら押せる「結果未入力」（docs/11）
  const score = resultsUi.scoreText(f.id);
  if (score) {
    const early = fs.progress !== PROGRESS.finished;
    const done = el("span", "result-done" + (early ? " early" : ""));
    done.appendChild(icon("check"));
    const label = early ? `結果入力済み・まだ${PROGRESS_LABEL[fs.progress]}（${score}）` : `結果入力済み（${score}）`;
    done.title = label;
    done.setAttribute("aria-label", label);
    icons.appendChild(done);
  } else if (fs.progress === PROGRESS.finished) {
    const rm = el("button", "result-missing");
    rm.type = "button";
    rm.tabIndex = -1;
    rm.title = "押すと結果を入れます";
    rm.appendChild(icon("clipboardPen"));
    rm.appendChild(document.createTextNode("結果未入力"));
    icons.appendChild(rm);
  }
  // 状態は最下行の右端。文字は出さず背景色で表し、進行中だけ▶と開始時刻（12:03〜）を出す（docs/11）
  const st = el("span", "state");
  if (fs.progress === PROGRESS.inProgress) st.appendChild(icon("play"));
  const startedAt = fs.progress === PROGRESS.inProgress && fs.actualStart ? clockText(fs.actualStart) : "";
  if (startedAt) st.appendChild(document.createTextNode(`${startedAt}〜`));
  const played = playedText(fs);
  st.title = played ? `${PROGRESS_LABEL[fs.progress]} ${played}` : PROGRESS_LABEL[fs.progress];
  icons.appendChild(st);
  block.appendChild(icons);

  const sideNames = parts.slice(0, 2).map(part => participantLabel(index, part)).join(" 対 ");
  // マウスを乗せたときの説明：予定と、実際に試合をした時間
  const tip = [
    fixtureTitle(f),
    `予定：${index.courts.get(p.courtId)?.name}コート ${formatMinute(p.startMinute)}〜${formatMinute(p.endMinute)}`,
  ];
  if (played) tip.push(`実際：${played}`);
  const est = estimatedStart(index, state, f.id);
  if (est) tip.push(`見込み：${formatMinute(est.startMinute)}ごろ（コートの進みが約${Math.abs(est.offsetMinutes)}分${est.offsetMinutes < 0 ? "早い" : "遅れ"}）`);
  block.title = tip.join("\n");
  block.setAttribute("aria-label", `${fixtureLabel(f)}、${sideNames}、${index.courts.get(p.courtId)?.name}コート、${formatMinute(p.startMinute)}〜${formatMinute(p.endMinute)}、${PROGRESS_LABEL[fs.progress]}${played ? ` ${played}` : ""}`);
  return block;
}

function renderUnscheduled() {
  const list = $("unscheduled-list");
  list.replaceChildren();
  const rows = [...index.fixtures.values()].filter(f => !effectivePlacement(f, fixtureState(state, f.id)));
  $("unscheduled").hidden = rows.length === 0;
  for (const f of rows) {
    const li = el("li");
    const parts = participantsOf(f, fixtureState(state, f.id)).slice(0, 2).map(part => participantLabel(index, part));
    const btn = el("button", "unsched-item" + (selected.has(f.id) ? " selected" : ""), `${fixtureTitle(f)}（${parts.join(" 対 ") || "出場未定"}）`);
    btn.type = "button";
    btn.dataset.id = f.id;
    btn.setAttribute("aria-pressed", selected.has(f.id) ? "true" : "false");
    li.appendChild(btn);
    list.appendChild(li);
  }
}

function renderLog() {
  const ol = $("log");
  ol.replaceChildren();
  for (const entry of state.log.slice(-80).reverse()) {
    // 結果・順位の確定で枠が変わった対戦は、あとに「枠の変更」としてまとめて出す
    const shown = entry.op === "rankConfirm" ? [] : entry.op === "resultSet" || entry.op === "resultClear" ? (entry.ids || []).slice(0, 1) : entry.ids || [];
    const names = shown.map(id => fixtureLabel(index.fixtures.get(id))).join("、");
    let text = `${clockText(entry.at)} ${OP_LABEL[entry.op] || entry.op}：${names}`;
    if (entry.op === "move" && entry.detail) {
      const c = id => index.courts.get(id)?.name ?? id;
      const from = entry.detail.from;
      text += `（${from ? `${c(from.courtId)}コート ${formatMinute(from.startMinute)}` : "未配置"} → ${c(entry.detail.to.courtId)}コート ${formatMinute(entry.detail.to.startMinute)}）`;
    }
    if (entry.op === "shift" && entry.detail && Number.isInteger(entry.detail.deltaMinutes)) {
      text += `（${shiftText(entry.detail.deltaMinutes)}）`;
    }
    if (entry.op === "swap" && entry.detail && Array.isArray(entry.detail.from)) {
      const c = id => index.courts.get(id)?.name ?? id;
      const at = p => `${c(p.courtId)}コート ${formatMinute(p.startMinute)}`;
      const [a, b] = entry.detail.from;
      text += `（${at(a)} ⇄ ${at(b)}）`;
    }
    if (entry.op.startsWith("order") && entry.op !== "orderSettings" && entry.detail && entry.detail.teamId) {
      text += `（${index.teams.get(entry.detail.teamId)?.name ?? entry.detail.teamId}）`;
    }
    if (entry.op === "teamSet" && entry.detail) {
      const name = id => (id ? index.teams.get(id)?.name ?? id : "未確定の枠");
      const note = [entry.detail.revert ? "元に戻す" : "", entry.detail.reason || ""].filter(Boolean).map(t => `、${t}`).join("");
      text += `（${name(entry.detail.from)} → ${name(entry.detail.to)}${note}）`;
    }
    if (entry.op === "printMark" && entry.detail && entry.detail.how === "handwritten") text += "（手書きで補った）";
    if (entry.op === "resultSet" && entry.detail && entry.detail.score) text += `（${entry.detail.score}${entry.detail.before ? "、修正" : ""}）`;
    if (entry.op === "rankSet" && entry.detail) {
      const league = index.leagues.get(entry.detail.leagueId);
      const name = t => index.teams.get(t)?.name ?? t;
      // ranks は同率の組の中の順番（1から）。上から「→」でつなぐ（同じ順番は「＝」）
      const r = entry.detail.ranks;
      const order = r ? entry.detail.teams.slice().sort((a, b) => r[a] - r[b]) : [];
      const chain = order.map((t, i) => (i ? (r[t] === r[order[i - 1]] ? " ＝ " : " → ") : "") + name(t)).join("");
      text += `${league ? `${index.divisions.get(league.divisionId)?.name ?? ""}${league.name}` : ""}（${r ? chain : "取り消し"}）`;
    }
    if (entry.op === "rankConfirm" && entry.detail) {
      const league = index.leagues.get(entry.detail.leagueId);
      const name = t => index.teams.get(t)?.name ?? t;
      const r = entry.detail.ranks;
      // 一部の順位だけ確定することもあるので、順位の番号を付けて並べる
      const order = r ? Object.keys(r).sort((a, b) => r[a] - r[b]) : [];
      const chain = order.map(t => `${r[t]}位 ${name(t)}`).join("、");
      text += `${league ? `${index.divisions.get(league.divisionId)?.name ?? ""}${league.name}` : ""}（${entry.detail.confirm === false ? "取り消し" : chain}）`;
    }
    // 順位・結果から後の対戦の枠が変わった
    if (entry.detail && Array.isArray(entry.detail.changes) && entry.detail.changes.length) {
      const name = t => (t ? index.teams.get(t)?.name ?? t : "空き");
      text += `　枠の変更：${entry.detail.changes.map(c => `${fixtureLabel(index.fixtures.get(c.fixtureId))} ${name(c.from)}→${name(c.to)}`).join("、")}`;
    }
    if (entry.op === "playerSet" && entry.detail) {
      const after = entry.detail.after || playerOf(index, state, entry.detail.playerId) || {};
      const team = index.teams.get(entry.detail.teamId)?.name ?? entry.detail.teamId;
      const what = !entry.detail.before ? "追加"
        : after.removed && !entry.detail.before.removed ? "欠場"
        : !after.removed && entry.detail.before.removed ? "欠場の取り消し"
        : "変更";
      text += `${team} ${after.name ?? ""}（${what}）`;
    }
    const li = el("li", null, text);
    if (entry.device) li.appendChild(el("span", "log-device", entry.device));
    ol.appendChild(li);
  }
}

function tickClock() {
  const d = new Date();
  $("clock").textContent = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  $("today").textContent = `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}(${"日月火水木金土"[d.getDay()]})`;
  const line = $("now-line");
  if (!line || !index) return;
  const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const minute = d.getHours() * 60 + d.getMinutes();
  if (today !== index.data.tournament.eventDate || minute < grid.start || minute >= grid.end) {
    line.hidden = true;
    return;
  }
  const offset = minute - grid.start;
  const row = Math.floor(offset / GRID_STEP);
  line.hidden = false;
  line.style.gridColumn = "2 / -1";
  line.style.gridRow = String(row + 2);
  line.style.marginTop = `calc(var(--row-h) / ${STEPS_PER_SLOT} * ${(offset % GRID_STEP) / GRID_STEP})`;
}

// ---------------------------------------------------------------------------
// 選択と操作
// ---------------------------------------------------------------------------
function orderedIds() {
  return [...index.fixtures.values()]
    .map(f => ({ f, p: effectivePlacement(f, fixtureState(state, f.id)) }))
    .filter(x => x.p)
    .sort((a, b) => a.p.startMinute - b.p.startMinute || index.courtOrder.indexOf(a.p.courtId) - index.courtOrder.indexOf(b.p.courtId))
    .map(x => x.f.id);
}

function onBlockActivate(id, event) {
  if (event.shiftKey && lastClicked) {
    const ids = orderedIds();
    const a = ids.indexOf(lastClicked);
    const b = ids.indexOf(id);
    if (a >= 0 && b >= 0) {
      if (!(event.ctrlKey || event.metaKey)) selected.clear();
      ids.slice(Math.min(a, b), Math.max(a, b) + 1).forEach(x => selected.add(x));
    }
  } else if (event.ctrlKey || event.metaKey || multiMode) {
    if (selected.has(id)) selected.delete(id);
    else selected.add(id);
    lastClicked = id;
  } else {
    selected = new Set([id]);
    lastClicked = id;
  }
  refreshSelection();
}

function refreshSelection() {
  document.querySelectorAll(".fx").forEach(node => {
    const on = selected.has(node.dataset.id);
    node.classList.toggle("selected", on);
    node.setAttribute("aria-selected", on ? "true" : "false");
  });
  document.querySelectorAll(".unsched-item").forEach(node => {
    const on = selected.has(node.dataset.id);
    node.classList.toggle("selected", on);
    node.setAttribute("aria-pressed", on ? "true" : "false");
  });
  updateActions();
}

function selectedFixtures() {
  return [...selected].map(id => index.fixtures.get(id)).filter(Boolean);
}

function updateActions() {
  const fx = index ? selectedFixtures() : [];
  const progress = fx.map(f => fixtureState(state, f.id).progress);
  $("selection-info").textContent = fx.length === 0 ? "未選択" : fx.length === 1 ? fixtureLabel(fx[0]) : `${fx.length}件選択`;
  // 複数選択のやり方を、0〜1件選択のときに案内する（Macは ⌘ キーでも同じ）
  const mod = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? "⌘" : "Ctrl";
  $("selection-hint").textContent = multiMode
    ? "タップで追加・解除（複数選択オン）"
    : fx.length > 1 ? "Escで選択解除"
      // タッチの端末（iPadなど）には「複数選択」ボタンを案内する
      : matchMedia("(pointer: coarse)").matches ? "「複数選択」でまとめて選べます" : `${mod}・Shift＋クリックで複数選択`;
  $("act-start").disabled = !fx.length || progress.some(p => p !== PROGRESS.notStarted);
  $("act-end").disabled = !fx.length || progress.some(p => p !== PROGRESS.inProgress);
  $("act-undo").disabled = fx.length !== 1 || progress[0] === PROGRESS.notStarted;
  $("act-order").disabled = fx.length !== 1;
  $("act-result").disabled = fx.length !== 1 || Boolean(resultsUi.canEnter(fx[0].id));
  $("act-result").title = fx.length === 1 && resultsUi.canEnter(fx[0].id) ? resultsUi.canEnter(fx[0].id) : "選んだ対戦の結果を入れる・直す";
  $("act-print").disabled = !fx.length;
  $("act-edit").disabled = !fx.length;
  $("act-clear").disabled = !fx.length;
  if (busy) {
    for (const id of ["act-start", "act-end", "act-edit", "act-undo", "act-order", "act-print", "act-result"]) $(id).disabled = true;
  }
  // 次にやる操作だけを塗る（docs/11）。複数選んだときは、それぞれの次の操作をすべて塗る
  const next = new Set(fx.map(f => nextAction(f.id)));
  for (const [id, action] of [
    ["act-print", "print"],
    ["act-start", "start"],
    ["act-end", "end"],
    ["act-order", "order"],
    ["act-result", "result"],
    ["act-edit", "edit"],
  ]) {
    const on = next.has(action) && !$(id).disabled;
    $(id).classList.toggle("btn-primary", on);
    $(id).classList.toggle("btn-outline", !on);
  }
  if ($("act-edit").disabled) closeEditMenu();
  else if (!$("edit-menu").hidden) fillEditMenu();
}

/**
 * 対戦の次にやる操作（ふだんの流れ：オーダー→印刷→試合開始→終了→結果）。
 * 開始前：「本部決定」の枠が空いていれば edit、オーダーがそろっていなければ order、印刷が要れば print、印刷済みなら start。
 * 進行中は end。終了して結果がなければ result、結果があれば null
 */
function nextAction(id) {
  const fs = fixtureState(state, id);
  const progress = fs.progress;
  if (progress === PROGRESS.inProgress) return "end";
  if (progress === PROGRESS.finished) return fs.result ? null : "result";
  if (progress !== PROGRESS.notStarted) return null;
  if (undecidedSide(id) >= 0) return "edit";
  const status = printStatus(index, state, id).status;
  if (status === PRINT_STATUS.notReady) return "order";
  if (status === PRINT_STATUS.printed) return "start";
  return "print";
}

/**
 * 「対戦の編集」のメニューで押せるもの（docs/11）。押せないものは理由を返す。
 * 1件：コート・時間を変える（未配置の対戦の配置も兼ねる）／チームを差し替える。2件：入れ替える。2件以上：時間をずらす
 */
function editActions() {
  const fx = selectedFixtures();
  const states = fx.map(f => fixtureState(state, f.id));
  const notStarted = states.every(fs => fs.progress === PROGRESS.notStarted);
  const placed = fx.every((f, i) => {
    const p = effectivePlacement(f, states[i]);
    return p && !p.multiCourt;
  });
  const started = "開始前の対戦だけ使えます";
  return {
    move: fx.length !== 1 ? "1件選ぶと使えます" : !notStarted ? started : "",
    team: fx.length !== 1 ? "1件選ぶと使えます" : !notStarted ? started : "",
    swap: fx.length !== 2 ? "2件選ぶと使えます" : !notStarted ? started : !placed ? "未配置・複数コートの対戦は使えません" : "",
    shift: fx.length < 2 ? "2件以上選ぶと使えます" : !notStarted ? started : !placed ? "未配置・複数コートの対戦は使えません" : "",
  };
}

function fillEditMenu() {
  const why = editActions();
  for (const item of $("edit-menu").querySelectorAll("[data-act]")) {
    const reason = why[item.dataset.act];
    item.disabled = Boolean(reason) || busy;
    item.querySelector(".menu-why").textContent = reason;
  }
}

function toggleEditMenu() {
  if (!$("edit-menu").hidden) {
    closeEditMenu();
    return;
  }
  fillEditMenu();
  $("edit-menu").hidden = false;
  $("act-edit").setAttribute("aria-expanded", "true");
  const first = $("edit-menu").querySelector("[data-act]:not(:disabled)");
  if (first) first.focus();
}

function closeEditMenu() {
  if (!$("edit-menu") || $("edit-menu").hidden) return;
  $("edit-menu").hidden = true;
  $("act-edit").setAttribute("aria-expanded", "false");
}

function runEditAction(act) {
  closeEditMenu();
  if (act === "move") openMove();
  else if (act === "team") {
    // 「本部決定」の枠が空いていれば、その枠を選んだ状態で開く
    const [id] = [...selected];
    teamsUi.open(id, Math.max(0, undecidedSide(id)));
  }
  else if (act === "swap") doSwap();
  else if (act === "shift") openShift();
}

/**
 * 操作を保存し、保存できてから画面に反映する。
 * 先にこの端末の状態で確かめ（誤りはすぐ出す、警告は確認する）、保存先でもう一度判定する。
 * 共有のときは、ほかの端末の操作で判定が変わることがある（GASの判定を正とする）。
 * errorBox を渡すと、誤りをダイアログの中に出す。
 */
async function runOp(op, { title, success, errorBox, ask, okLabel } = {}) {
  if (busy || !index) return false;
  const showErrors = errors => {
    if (errorBox) errorBox.replaceChildren(...errors.map(msg => el("li", null, msg)));
    else toast(errors.join("\n"), true);
  };
  let force = false;
  const local = applyOp(index, state, op, new Date().toISOString(), { force: false });
  if (!local.ok && !local.needsConfirm) {
    showErrors(local.errors);
    return false;
  }
  if (!local.ok) {
    if (!(await confirmWarnings(title, [...(ask || []), ...local.warnings], okLabel))) return false;
    force = true;
  } else if (ask) {
    // 削除など、警告がなくても確かめてから行う操作
    if (!(await confirmWarnings(title, ask, okLabel))) return false;
  }
  setBusy(true);
  try {
    let result = await store.apply(op, { force });
    if (!result.ok && result.needsConfirm && !force) {
      // ほかの端末の操作で、新たに警告が出るようになった
      setBusy(false);
      await refreshState();
      if (!(await confirmWarnings(title, result.warnings))) return false;
      setBusy(true);
      force = true;
      result = await store.apply(op, { force });
    }
    if (!result.ok) {
      await refreshState();
      showErrors(result.errors && result.errors.length ? result.errors : ["保存できませんでした。"]);
      return false;
    }
    state = result.state;
    render();
    toast(success + (force ? "\n（警告を確認のうえ実行）" : ""));
    return true;
  } catch (error) {
    const message = error instanceof GasError && error.network
      ? error.message + "\n届いていない可能性があります。画面の状態を確かめてから、もう一度押してください。"
      : error.message;
    // ダイアログから保存したときは、ダイアログの中にも出す（後ろの画面だけでは気づけないため）
    if (errorBox) errorBox.replaceChildren(el("li", null, message));
    toast(message, true);
    return false;
  } finally {
    setBusy(false);
  }
}

/** 保存先の最新の状態を読み直す（失敗しても今の表示のまま）。 */
async function refreshState() {
  try {
    const latest = await store.loadState(index.data.tournament.id);
    if (latest && latest.tournamentId === state.tournamentId) {
      state = latest;
      render();
    }
  } catch {
    // 今の表示のまま
  }
}

let busyTimer = null;
function setBusy(value) {
  busy = value;
  document.body.classList.toggle("is-busy", value);
  updateActions();
  // 保存中の印。すぐ終わるときにちらつかないよう少し待ってから出す。ダイアログが開いていればその中に出す
  const note = $("busy-note");
  clearTimeout(busyTimer);
  if (value) {
    busyTimer = setTimeout(() => {
      const dialogs = document.querySelectorAll("dialog[open]");
      const host = dialogs.length ? dialogs[dialogs.length - 1] : document.body;
      if (note.parentElement !== host) host.appendChild(note);
      note.hidden = false;
    }, 150);
  } else {
    note.hidden = true;
  }
}

async function doStart() {
  const ids = [...selected];
  await runOp({ type: "start", ids }, { title: "開始してよいですか？", success: `${ids.length}件を開始しました。` });
}

async function doEnd() {
  const ids = [...selected];
  await runOp({ type: "end", ids }, { success: `${ids.length}件を終了にしました。` });
}

async function doUndo() {
  const [id] = [...selected];
  const before = fixtureState(state, id).progress;
  const name = fixtureLabel(index.fixtures.get(id));
  const ok = await runOp({ type: "undo", ids: [id] }, { success: "取り消しました。" });
  if (ok) toast(`「${name}」を${PROGRESS_LABEL[before]}から${PROGRESS_LABEL[fixtureState(state, id).progress]}に戻しました。`);
}

async function doSwap() {
  const ids = orderedIds().filter(id => selected.has(id));
  if (ids.length !== 2) return;
  const [a, b] = ids.map(id => fixtureLabel(index.fixtures.get(id)));
  await runOp({ type: "swap", ids }, { title: "入れ替えてよいですか？", success: `「${a}」と「${b}」のコート・時刻を入れ替えました。` });
}

function shiftText(delta) {
  return delta > 0 ? `${delta}分遅く` : `${-delta}分早く`;
}

function openShift() {
  const ids = orderedIds().filter(id => selected.has(id));
  const list = $("shift-list");
  list.replaceChildren(...ids.map(id => {
    const f = index.fixtures.get(id);
    const p = effectivePlacement(f, fixtureState(state, id));
    return el("li", null, `${fixtureLabel(f)}（${index.courts.get(p.courtId)?.name}コート ${formatMinute(p.startMinute)}）`);
  }));
  const options = [];
  for (let d = -120; d <= 120; d += SLOT_MINUTES) {
    if (d !== 0) options.push(option(String(d), shiftText(d), d === SLOT_MINUTES));
  }
  $("shift-delta").replaceChildren(...options);
  $("shift-errors").replaceChildren();
  $("shift-dialog").dataset.ids = JSON.stringify(ids);
  $("shift-dialog").showModal();
}

async function submitShift(event) {
  const dialog = $("shift-dialog");
  if (event.submitter && event.submitter.value === "cancel") return;
  event.preventDefault();
  const ids = JSON.parse(dialog.dataset.ids || "[]");
  const delta = Number($("shift-delta").value);
  $("shift-errors").replaceChildren();
  const ok = await runOp(
    { type: "shift", ids, deltaMinutes: delta },
    { title: "この変更を実行してよいですか？", success: `${ids.length}件の開始時刻を${shiftText(delta)}しました。`, errorBox: $("shift-errors") },
  );
  if (ok) dialog.close();
}

function openMove() {
  const [id] = [...selected];
  const f = index.fixtures.get(id);
  const p = effectivePlacement(f, fixtureState(state, id));
  const base = basePlacement(f);
  // 未配置の対戦は、仮に置いたときの所要時間を使う
  const duration = p ? p.endMinute - p.startMinute
    : (base ? base.endMinute - base.startMinute : effectivePlacement(f, { override: { courtId: index.courtOrder[0], startMinute: 0 } }).endMinute);
  $("move-target").textContent = `${fixtureLabel(f)}（現在：${p ? `${index.courts.get(p.courtId)?.name}コート ${formatMinute(p.startMinute)}` : "未配置"}）`;
  const courtSel = $("move-court");
  courtSel.replaceChildren(...index.courtOrder.map(cid => option(cid, `${index.courts.get(cid).name}コート`, p && p.courtId === cid)));
  const timeSel = $("move-time");
  const options = [];
  for (let m = grid.start; m + duration <= grid.end + 120; m += SLOT_MINUTES) {
    options.push(option(String(m), `${formatMinute(m)}〜${formatMinute(m + duration)}`, p && p.startMinute === m));
  }
  timeSel.replaceChildren(...options);
  $("move-errors").replaceChildren();
  $("move-dialog").dataset.id = id;
  $("move-dialog").showModal();
}

async function submitMove(event) {
  const dialog = $("move-dialog");
  if (event.submitter && event.submitter.value === "cancel") return;
  event.preventDefault();
  const id = dialog.dataset.id;
  const target = { courtId: $("move-court").value, startMinute: Number($("move-time").value) };
  $("move-errors").replaceChildren();
  const ok = await runOp(
    { type: "move", ids: [id], target },
    { title: "この変更を実行してよいですか？", success: `「${fixtureLabel(index.fixtures.get(id))}」のコート・時間を変更しました。`, errorBox: $("move-errors") },
  );
  if (ok) dialog.close();
}

/** 確認の画面。okLabel で実行のボタンの文言を変えられる（既定は「このまま実行」） */
function confirmWarnings(title, warnings, okLabel = "このまま実行") {
  return new Promise(resolve => {
    const dialog = $("confirm-dialog");
    $("confirm-title").textContent = title;
    $("confirm-ok").textContent = okLabel;
    $("confirm-list").replaceChildren(...warnings.map(w => el("li", null, w)));
    dialog.returnValue = "";
    dialog.addEventListener("close", () => resolve(dialog.returnValue === "ok"), { once: true });
    dialog.showModal();
  });
}

// ---------------------------------------------------------------------------
// 取り込み
// ---------------------------------------------------------------------------
function loadSchema() {
  if (!schemaPromise) {
    schemaPromise = fetch(SCHEMA_URL, { cache: "no-store" }).then(res => {
      if (!res.ok) throw new Error("連携Schemaを読み込めません。");
      return res.json();
    });
  }
  return schemaPromise;
}

async function onFileChosen() {
  const file = $("json-file").files?.[0];
  $("import-result").hidden = true;
  pendingImport = null;
  if (!file) return;
  if (file.size > MAX_FILE_BYTES) {
    toast("ファイルが大きすぎます（5MBまで）。", true);
    return;
  }
  try {
    const data = JSON.parse(await file.text());
    const schemaErrors = validateAgainstSchema(data, await loadSchema());
    const semantic = schemaErrors.length ? { errors: [], warnings: [] } : validateSemantics(data);
    const errors = [...schemaErrors, ...semantic.errors];
    const t = data.tournament || {};
    const fixtures = Array.isArray(data.fixtures) ? data.fixtures.length : 0;
    $("import-summary").textContent = `${t.name ?? "（名称なし）"}／${t.eventDate ?? "日付なし"}／対戦 ${fixtures} 件／コート ${Array.isArray(data.courts) ? data.courts.length : 0} 面`;
    $("import-errors").replaceChildren(...errors.slice(0, 50).map(msg => el("li", null, msg)));
    $("import-warnings").replaceChildren(...semantic.warnings.map(w => el("li", null, w.message || w.code)));
    $("import-warnings-title").textContent = `警告 ${semantic.warnings.length} 件（取り込みは可能）`;
    $("import-warnings-box").hidden = semantic.warnings.length === 0;

    let blockReason = errors.length ? "取り込みを止める問題があります。" : null;
    if (!blockReason && index && state && index.data.tournament.id === t.id && hasOperations(state)) {
      blockReason = "この大会はすでに開始・終了・配置変更などの運営実績があるため、再取り込みできません。";
    }
    if (blockReason) $("import-errors").prepend(el("li", null, blockReason));
    $("do-import").disabled = Boolean(blockReason);
    $("import-result").hidden = false;
    pendingImport = blockReason ? null : data;
  } catch (error) {
    toast(error instanceof SyntaxError ? "JSONとして読み取れません。" : error.message, true);
  }
}

async function doImport() {
  if (!pendingImport) return;
  const data = pendingImport;
  const next = initialState(data);
  next.importedAt = new Date().toISOString();
  next.log.push({ at: next.importedAt, op: "import", ids: [], detail: null, version: 0 });
  if (busy) return;
  setBusy(true);
  try {
    const saved = await store.saveImport(data, next);
    pendingImport = null;
    selected.clear();
    $("import-result").hidden = true;
    $("json-file").value = "";
    setData(data, saved.state);
    toast(store.kind === "gas" ? "取り込みました（共有先に保存）。" : "取り込みました。");
  } catch (error) {
    toast(error.message, true);
  } finally {
    setBusy(false);
  }
}

/** 大会データの読み込みの欄を、今の保存先に合わせる（大会設定のタブを開いたとき） */
function prepareImport() {
  // 共有のデータは画面から消さない（消すときは GAS の resetAllData。docs/13）
  $("danger-zone").hidden = !index || store.kind === "gas";
  $("import-note").textContent = store.kind === "gas"
    ? "シミュレーターが書き出した当日運用JSONを選びます。取り込むと、共有先（GAS）に保存され、合言葉を入れたほかの端末にも表示されます。"
    : "シミュレーターが書き出した当日運用JSONを選びます。ファイルはこの端末の中だけで読み込み、外部へ送信しません。";
}

async function clearData() {
  if (!index) return;
  const name = index.data.tournament.name;
  if (!window.confirm(`「${name}」の大会データと進行状態を、この端末から削除します。元に戻せません。削除しますか？`)) return;
  await store.clear(index.data.tournament.id);
  index = null;
  state = null;
  selected.clear();
  $("import-result").hidden = true;
  $("event-name").textContent = "本部 タイムテーブル";
  showEmpty();
  toast("削除しました。");
}

// ---------------------------------------------------------------------------
// イベント
// ---------------------------------------------------------------------------
function bindEvents() {
  $("grid").addEventListener("click", event => {
    const block = event.target.closest(".fx");
    if (!block) return;
    // 印刷の印：その対戦だけを選んで印刷する
    if (event.target.closest(".print-mark")) {
      selected = new Set([block.dataset.id]);
      lastClicked = block.dataset.id;
      refreshSelection();
      printUi.print([block.dataset.id]);
      return;
    }
    // 結果未入力の印：その対戦の結果を入れる
    if (event.target.closest(".result-missing")) {
      selected = new Set([block.dataset.id]);
      lastClicked = block.dataset.id;
      refreshSelection();
      resultsUi.open(block.dataset.id);
      return;
    }
    onBlockActivate(block.dataset.id, event);
  });
  $("grid").addEventListener("keydown", event => {
    const block = event.target.closest(".fx");
    if (block && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      onBlockActivate(block.dataset.id, event);
    }
  });
  document.addEventListener("keydown", event => {
    if (document.querySelector("dialog[open]")) return;
    if (view !== "timetable") return;
    const typing = ["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement?.tagName);
    if (event.key === "Escape" && selected.size) {
      selected.clear();
      refreshSelection();
    }
    if (!typing && index && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
      event.preventDefault();
      selected = new Set(orderedIds());
      refreshSelection();
    }
  });
  $("act-start").addEventListener("click", doStart);
  $("act-end").addEventListener("click", doEnd);
  $("act-undo").addEventListener("click", doUndo);
  // 下のツールバーのボタンの印（複数選択・選択解除には付けない）
  for (const [id, name] of [
    ["act-print", "print"],
    ["act-start", "play"],
    ["act-end", "flag"],
    ["act-undo", "undo"],
    ["act-order", "users"],
    ["act-result", "clipboardPen"],
    ["act-edit", "pencil"],
  ]) {
    $(id).classList.add("btn-icon");
    $(id).prepend(icon(name));
  }
  // 「対戦の編集」のメニューの印（コート・時間とチームの差し替えは、表の印と同じ形）
  const menuIcons = {
    move: "history",
    team: "swapTeam",
    swap: "swap",
    shift: "moveVertical",
  };
  for (const item of $("edit-menu").querySelectorAll("[data-act]")) item.prepend(icon(menuIcons[item.dataset.act]));
  $("act-edit").addEventListener("click", toggleEditMenu);
  $("edit-menu").addEventListener("click", event => {
    const item = event.target.closest("[data-act]");
    if (item && !item.disabled) runEditAction(item.dataset.act);
  });
  $("edit-menu").addEventListener("keydown", event => {
    const items = [...$("edit-menu").querySelectorAll("[data-act]:not(:disabled)")];
    const i = items.indexOf(document.activeElement);
    if (event.key === "Escape") {
      event.stopPropagation();
      closeEditMenu();
      $("act-edit").focus();
    } else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && items.length) {
      event.preventDefault();
      items[(i + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length].focus();
    }
  });
  // メニューの外を押したら閉じる
  document.addEventListener("pointerdown", event => {
    if (!event.target.closest(".menu-wrap")) closeEditMenu();
  });
  $("act-print").addEventListener("click", () => printUi.print([...selected]));
  $("act-order").addEventListener("click", () => {
    const [id] = [...selected];
    if (id) orderUi.open(id);
  });
  $("act-result").addEventListener("click", () => {
    const [id] = [...selected];
    if (id) resultsUi.open(id);
  });
  // ダブルクリック（ダブルタップ）でオーダーを開く。開始前で「本部決定」の枠が空いていれば、その枠の差し替えを開く（docs/11）
  $("grid").addEventListener("dblclick", event => {
    const block = event.target.closest(".fx");
    if (!block) return;
    const side = undecidedSide(block.dataset.id);
    if (side >= 0) teamsUi.open(block.dataset.id, side);
    else orderUi.open(block.dataset.id);
  });
  $("act-clear").addEventListener("click", () => { selected.clear(); refreshSelection(); });
  $("act-multi").addEventListener("click", () => {
    multiMode = !multiMode;
    $("act-multi").setAttribute("aria-pressed", multiMode ? "true" : "false");
    updateActions();
  });
  $("move-form").addEventListener("submit", submitMove);
  $("shift-form").addEventListener("submit", submitShift);
  $("unscheduled-list").addEventListener("click", event => {
    const btn = event.target.closest(".unsched-item");
    if (btn) onBlockActivate(btn.dataset.id, event);
  });
  $("json-file").addEventListener("change", onFileChosen);
  $("do-import").addEventListener("click", doImport);
  $("cancel-import").addEventListener("click", () => {
    pendingImport = null;
    $("import-result").hidden = true;
    $("json-file").value = "";
  });
  $("clear-data").addEventListener("click", clearData);
  $("store-label").addEventListener("click", openSettings);
  $("conn-form").addEventListener("submit", submitSettings);
  $("conn-test").addEventListener("click", testConnection);
  $("conn-backup").addEventListener("click", downloadBackup);
  for (const radio of document.querySelectorAll('input[name="conn-mode"]')) radio.addEventListener("change", syncSettingsForm);
}

// ---------------------------------------------------------------------------
// 保存先・接続設定
// ---------------------------------------------------------------------------
function bindStatus() {
  const pill = $("store-label");
  store.onStatus(status => {
    pill.textContent = status.text;
    pill.dataset.level = status.level;
  });
}

function openSettings() {
  const mode = settings.mode === "gas" ? "gas" : "local";
  document.querySelector(`input[name="conn-mode"][value="${mode}"]`).checked = true;
  $("conn-url").value = settings.url || "";
  $("conn-pass").value = settings.passphrase || "";
  $("conn-device").value = settings.device || "";
  $("conn-result").textContent = "";
  $("conn-result").className = "conn-result";
  syncSettingsForm();
  $("conn-dialog").showModal();
}

function syncSettingsForm() {
  const gas = document.querySelector('input[name="conn-mode"]:checked')?.value === "gas";
  $("conn-gas").hidden = !gas;
  for (const id of ["conn-url", "conn-pass"]) $(id).required = gas;
}

function readSettingsForm() {
  return {
    mode: document.querySelector('input[name="conn-mode"]:checked')?.value === "gas" ? "gas" : "local",
    url: $("conn-url").value.trim(),
    passphrase: $("conn-pass").value,
    device: $("conn-device").value.trim().slice(0, 20),
  };
}

function connResult(text, isError) {
  $("conn-result").textContent = text;
  $("conn-result").className = "conn-result" + (isError ? " error" : " ok");
}

async function testConnection() {
  const next = readSettingsForm();
  if (!/^https?:\/\//.test(next.url)) {
    connResult("GASのURL（https://script.google.com/… で終わりが /exec）を入れてください。", true);
    return;
  }
  connResult("確かめています…");
  try {
    const res = await callGas(next.url, { action: "state", passphrase: next.passphrase, sinceVersion: -1 });
    if (!res.ok) throw new Error(res.message || "接続できませんでした。");
    connResult(res.empty ? "接続できました。共有先にはまだ大会データがありません。" : "接続できました。共有先に大会データがあります。");
  } catch (error) {
    connResult(error.message, true);
  }
}

function submitSettings(event) {
  if (event.submitter && event.submitter.value === "cancel") return;
  event.preventDefault();
  const next = readSettingsForm();
  if (next.mode === "gas" && (!/^https?:\/\//.test(next.url) || !next.passphrase)) {
    connResult("GASのURLと合言葉を入れてください。", true);
    return;
  }
  saveSettings(next);
  location.reload();
}

/** 控え（大会データと進行状態）をこの端末にファイルで保存する。通信できないときの備え。 */
function downloadBackup() {
  if (!index) {
    connResult("控えにする大会データがありません。", true);
    return;
  }
  const d = new Date();
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}-${String(d.getHours()).padStart(2, "0")}${String(d.getMinutes()).padStart(2, "0")}`;
  const blob = new Blob([JSON.stringify({ savedAt: d.toISOString(), data: index.data, state }, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `hanemawashi-backup-${stamp}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  connResult("控えを保存しました（この端末のダウンロード先）。");
}

// ---------------------------------------------------------------------------
// 小物
// ---------------------------------------------------------------------------
function place(node, col, row) {
  node.style.gridColumn = String(col);
  node.style.gridRow = String(row);
}

/** 実際に試合をした時間。「12:03〜12:58（55分）」、進行中は「12:03〜」 */
function playedText(fs) {
  const start = fs.actualStart ? clockText(fs.actualStart) : "";
  if (!start) return "";
  if (fs.progress === PROGRESS.finished && fs.actualEnd) {
    const minutes = Math.round((new Date(fs.actualEnd) - new Date(fs.actualStart)) / 60000);
    return `${start}〜${clockText(fs.actualEnd)}${minutes >= 0 ? `（${minutes}分）` : ""}`;
  }
  return fs.progress === PROGRESS.inProgress ? `${start}〜` : "";
}

function clockText(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** 開始前の対戦で、「本部決定」のまま空いている最初の枠の番号（なければ -1） */
function undecidedSide(fixtureId) {
  const f = index && index.fixtures.get(fixtureId);
  if (!f) return -1;
  const fs = fixtureState(state, fixtureId);
  if (fs.progress !== PROGRESS.notStarted) return -1;
  return participantsOf(f, fs).findIndex(p => p.type === "undecided");
}

let toastTimer = null;
function toast(message, isError = false) {
  const box = $("toast");
  // 誤りは開いているダイアログの中に出す（外だと隠れるため）。成功の知らせは、閉じても見えるよう画面の側に出す
  const dialogs = document.querySelectorAll("dialog[open]");
  const host = isError && dialogs.length ? dialogs[dialogs.length - 1] : document.body;
  if (box.parentElement !== host) host.appendChild(box);
  box.textContent = message;
  box.classList.toggle("error", isError);
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.hidden = true; }, isError ? 9000 : 4000);
}


boot();
