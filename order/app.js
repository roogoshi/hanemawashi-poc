// 参加者のオーダー提出画面（docs/03・docs/05・docs/11）。
// GAS の publicState（合言葉なし）を読み、submitOrder で提出する。提出済みの中身は GAS から返らないので、
// 提出した端末に控えを残して表示し、GASの記録と符号で照らし合わせて違うときだけ知らせる。
import {
  ESTIMATE_MIN_OFFSET_PUBLIC,
  GENDER_RULE,
  GENDER_RULE_LABEL,
  ORDER_STATUS,
  PROGRESS,
  PROGRESS_LABEL,
  buildIndex,
  divisionColor,
  effectivePlacement,
  estimatedStart,
  fixedTeamIds,
  fixtureState,
  orderDeadlineMinute,
  orderMatchesFor,
  orderOf,
  orderSettingsOf,
  participantLabel,
  participantsOf,
  teamPlayers,
  teamTag as teamTagOf,
  validateOrder,
} from "../hq/model.js";
import { DEFAULT_GAS_URL } from "../hq/config.js";
import { GasError, callGas } from "../hq/store.js";

const KEY_PREFIX = "hanemawashi:v1:order";
const KEY_PUBLIC = `${KEY_PREFIX}:public`;
const RETRY = 2;
const REUSE_REQUEST_MS = 2 * 60 * 1000;

const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);
const gasUrl = resolveGasUrl();

let payload = null; // { version, tournamentId, importedAt, data, state, loadedAt }
let index = null;
let teamId = null;
let activeTab = "fixtures";
let editing = null; // { fixtureId, matches }
let pending = null; // 届いたか分からない送信 { key, pairsJson, requestId, at }
let sending = false;

boot();

function boot() {
  $("retry").addEventListener("click", () => load());
  $("refresh").addEventListener("click", () => load());
  $("change-team").addEventListener("click", () => showTeamSelect());
  $("division-filter").addEventListener("change", renderTeamList);
  $("team-search").addEventListener("input", renderTeamList);
  $("tab-fixtures").addEventListener("click", () => switchTab("fixtures"));
  $("tab-players").addEventListener("click", () => switchTab("players"));
  $("order-cancel").addEventListener("click", () => $("order-dialog").close());
  $("order-back").addEventListener("click", () => showOrderStep("edit"));
  $("order-next").addEventListener("click", toConfirm);
  $("order-send").addEventListener("click", sendOrder);
  $("order-dialog").addEventListener("close", () => {
    editing = null;
  });
  // 画面に戻ってきたときに読み直す（参加者は手動更新が基本。docs/11）
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && payload && Date.now() - payload.loadedAt > 60 * 1000) load({ quiet: true });
  });
  const cached = readJson(KEY_PUBLIC);
  if (cached && cached.data && cached.gasUrl === gasUrl) {
    setPayload(cached);
    route();
  }
  load({ quiet: Boolean(cached) });
}

/** GAS の URL。手元の確認用に ?gas= で偽GAS（127.0.0.1）か GAS の URL だけを受け付ける。 */
function resolveGasUrl() {
  const given = params.get("gas");
  if (given && (/^http:\/\/127\.0\.0\.1:\d+\/exec$/.test(given) || /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(given))) {
    return given;
  }
  return DEFAULT_GAS_URL;
}

// ---------------------------------------------------------------------------
// 読み込み
// ---------------------------------------------------------------------------
async function load({ quiet = false } = {}) {
  if (!gasUrl) {
    showLoadError("この画面の接続先が設定されていません。本部にお知らせください。");
    return;
  }
  if (!quiet) $("loading").hidden = Boolean(payload);
  $("refresh").disabled = true;
  try {
    const res = await callGas(gasUrl, { action: "publicState" });
    if (!res.ok) throw new GasError(res.message || "読み込めませんでした。");
    if (res.empty) {
      showLoadError("大会データがまだありません。しばらくしてから読み込み直してください。");
      return;
    }
    const next = { gasUrl, version: res.version, tournamentId: res.tournamentId, importedAt: res.importedAt, data: res.data, state: res.state, loadedAt: Date.now() };
    setPayload(next);
    writeJson(KEY_PUBLIC, next);
    $("load-error").hidden = true;
    route();
  } catch (error) {
    if (payload) {
      toast(`${error.message}\n${timeText(payload.loadedAt)}時点の内容を表示しています。`, true);
    } else {
      showLoadError(error.message);
    }
  } finally {
    $("loading").hidden = true;
    $("refresh").disabled = false;
  }
}

function setPayload(next) {
  payload = next;
  index = buildIndex(next.data);
  $("event-name").textContent = next.data.tournament && next.data.tournament.name ? next.data.tournament.name : "";
  document.title = `オーダー提出 ${$("event-name").textContent}`.trim();
}

function showLoadError(message) {
  $("loading").hidden = true;
  $("load-error-text").textContent = message;
  $("load-error").hidden = false;
}

/** 選んだチーム：URL の ?team=（チーム専用URL）→ ブラウザの記憶 の順 */
function route() {
  const fromUrl = params.get("team");
  const saved = localStorage.getItem(teamKey());
  const candidate = (fromUrl && index.teams.has(fromUrl) && fromUrl) || (saved && index.teams.has(saved) && saved) || null;
  if (candidate) {
    teamId = candidate;
    localStorage.setItem(teamKey(), teamId);
    showTeamView();
  } else {
    showTeamSelect();
  }
}

function teamKey() {
  return `${KEY_PREFIX}:team:${payload.tournamentId}`;
}

// ---------------------------------------------------------------------------
// チームの選択
// ---------------------------------------------------------------------------
function showTeamSelect() {
  $("team-view").hidden = true;
  $("team-bar").hidden = true;
  $("team-select").hidden = false;
  const select = $("division-filter");
  const current = select.value;
  select.replaceChildren(new Option("すべて", ""));
  for (const d of index.data.divisions || []) select.appendChild(new Option(d.name, d.id));
  select.value = [...select.options].some(o => o.value === current) ? current : "";
  renderTeamList();
}

function renderTeamList() {
  const division = $("division-filter").value;
  const query = $("team-search").value.trim().toLowerCase();
  const teams = (index.data.teams || []).filter(t => (!division || t.divisionId === division) && (!query || t.name.toLowerCase().includes(query)));
  const list = $("team-list");
  list.replaceChildren();
  for (const t of teams) {
    const li = document.createElement("li");
    const btn = el("button", "team-item");
    btn.type = "button";
    btn.appendChild(el("span", null, t.name));
    btn.appendChild(el("span", "tag", teamTag(t)));
    btn.addEventListener("click", () => {
      teamId = t.id;
      localStorage.setItem(teamKey(), teamId);
      showTeamView();
      window.scrollTo(0, 0);
    });
    li.appendChild(btn);
    list.appendChild(li);
  }
  $("team-empty").hidden = teams.length > 0;
}

/** 部とリーグ（同名のチームを見分けるため。docs/05） */
function teamTag(team) {
  return teamTagOf(index, team);
}

// ---------------------------------------------------------------------------
// 選んだチームの画面
// ---------------------------------------------------------------------------
function showTeamView() {
  const team = index.teams.get(teamId);
  $("team-select").hidden = true;
  $("team-view").hidden = false;
  $("team-bar").hidden = false;
  $("team-name").textContent = team.name;
  const tag = $("team-tag"); // 部の色の点と「1部 Aリーグ」（色だけに頼らない。docs/03）
  tag.textContent = teamTag(team);
  tag.style.setProperty("--div-color", divisionColor(index, team.divisionId));
  tag.hidden = !tag.textContent;
  $("loaded-at").textContent = payload.loadedAt ? `${timeText(payload.loadedAt)}時点` : "";
  switchTab(activeTab);
}

function switchTab(tab) {
  activeTab = tab;
  for (const name of ["fixtures", "players"]) {
    $(`tab-${name}`).setAttribute("aria-selected", String(name === tab));
    $(`panel-${name}`).hidden = name !== tab;
  }
  if (tab === "fixtures") renderFixtures();
  else renderPlayers();
}

function teamFixtures() {
  const out = [];
  for (const f of index.fixtures.values()) {
    // 本部がチームを差し替えた対戦は、差し替え後のチームで見る
    const fs = fixtureState(payload.state, f.id);
    if (fixedTeamIds(f, fs).indexOf(teamId) < 0) continue;
    out.push({ f, p: effectivePlacement(f, fs) });
  }
  return out.sort((a, b) => (a.p ? a.p.startMinute : 1e9) - (b.p ? b.p.startMinute : 1e9));
}

/**
 * これから出すもの（未提出・開始前）を上に、提出済み・開始済みのものを下にまとめる。
 * 上は予定の時刻順、下は新しいもの（予定の遅いもの）が上（docs/11）。
 */
function renderFixtures() {
  const list = $("fixture-list");
  const doneList = $("fixture-done-list");
  list.replaceChildren();
  doneList.replaceChildren();
  const rows = teamFixtures();
  let todo = 0;
  const done = [];
  for (const { f, p } of rows) {
    const pendingOrder = !orderOf(payload.state, f.id, teamId) && fixtureState(payload.state, f.id).progress === PROGRESS.notStarted;
    if (pendingOrder) {
      list.appendChild(renderFixture(f, p));
      todo++;
    } else {
      done.push({ f, p });
    }
  }
  done.sort((a, b) => (b.p ? b.p.startMinute : -1) - (a.p ? a.p.startMinute : -1));
  for (const { f, p } of done) doneList.appendChild(renderFixture(f, p));
  $("fixture-empty").hidden = rows.length > 0;
  $("fixture-todo-empty").hidden = !rows.length || todo > 0;
  $("fixture-done").hidden = doneList.children.length === 0;
}

function renderFixture(f, p) {
  const fs = fixtureState(payload.state, f.id);
  const li = el("li", `fixture ${fs.progress}`);
  const head = el("div", "fixture-head");
  head.appendChild(el("span", "fixture-title", fixtureTitle(f)));
  if (fs.progress !== PROGRESS.notStarted) head.appendChild(el("span", "fixture-state", PROGRESS_LABEL[fs.progress]));
  li.appendChild(head);

  const when = el("div", "fixture-when");
  if (p) {
    when.appendChild(document.createTextNode(whenText(p)));
    const est = estimatedStart(index, payload.state, f.id, ESTIMATE_MIN_OFFSET_PUBLIC);
    if (est) when.appendChild(el("span", "estimate", `見込み ${minuteText(est.startMinute)}ごろ`));
  } else {
    when.textContent = "時刻・コートは本部が決めます";
  }
  li.appendChild(when);

  li.appendChild(el("div", "fixture-vs", `対 ${opponentLabel(f)}`));
  li.appendChild(renderOrderBox(f, fs));
  return li;
}

function renderOrderBox(f, fs) {
  const box = el("div", "order-box");
  const order = orderOf(payload.state, f.id, teamId);
  const key = copyKey(f.id);
  const copies = readCopies();
  const copy = copies[key];
  const status = el("div", "order-status");
  box.appendChild(status);

  if (!order) {
    // 本部が取り消した場合は控えも消す
    if (copy) {
      delete copies[key];
      writeCopies(copies);
    }
    // 開始後は本部が把握している前提で、締め切りのような言い方はしない。
    // 出せるときはボタンだけ、出せないときはボタンを出さず理由だけ（docs/11）
    if (fs.progress !== PROGRESS.notStarted) {
      status.appendChild(el("span", "label", "オーダーの記録はありません"));
      return box;
    }
    const deadline = orderDeadlineMinute(index, payload.state, f.id);
    if (deadline !== null && nowMinute() > deadline) {
      status.appendChild(el("span", "label none", `提出期限（${minuteText(deadline)}）を過ぎました。本部に申し出てください。`));
    } else {
      if (deadline !== null) status.appendChild(el("span", "label", `提出期限 ${minuteText(deadline)}`));
      const btn = el("button", "btn-primary btn-small order-submit", "オーダーを出す");
      btn.type = "button";
      btn.addEventListener("click", () => openOrder(f.id));
      status.appendChild(btn);
    }
    return box;
  }

  if (order.status === ORDER_STATUS.paper) {
    status.appendChild(el("span", "label", `紙で受け取り済み（${isoTimeText(order.at)}）`));
    return box;
  }
  const label = order.status === ORDER_STATUS.proxy ? "本部で入力済み" : "提出済み";
  const statusText = `${label}（${isoTimeText(order.at)}）`;
  if (copy && !copy.sig && order.sig) {
    // 再送の返事で符号が来なかった場合は、最初に読んだ符号を控えにする
    copy.sig = order.sig;
    copies[key] = copy;
    writeCopies(copies);
  }
  if (copy && copy.pairs) {
    // 中身はたたんでおき、押すと開く（一覧を短くするため）
    const details = el("details", "order-details");
    const summary = el("summary", "order-summary");
    summary.appendChild(el("span", "label", statusText));
    summary.appendChild(el("span", "order-open", "内容"));
    details.appendChild(summary);
    details.appendChild(renderCopy(f.id, copy.pairs));
    status.replaceWith(details);
    if (order.sig && copy.sig !== order.sig) {
      box.appendChild(el("p", "order-note", "本部の記録と内容が違います。最新の内容は本部で確認できます。"));
    }
  } else {
    status.appendChild(el("span", "label", statusText));
    box.appendChild(el("p", "order-note", "内容はこの端末にありません。本部で確認できます。"));
  }
  return box;
}

function renderCopy(fixtureId, pairs) {
  const matches = orderMatchesFor(index, payload.state, fixtureId);
  return fillPairList(el("ol", "order-copy"), matches, pairs);
}

function renderPlayers() {
  const list = $("player-list");
  list.replaceChildren();
  for (const p of teamPlayers(index, payload.state, teamId)) {
    const li = document.createElement("li");
    li.appendChild(el("span", null, p.name));
    li.appendChild(genderBadges(p));
    list.appendChild(li);
  }
}

// ---------------------------------------------------------------------------
// オーダーの入力・確認・送信
// ---------------------------------------------------------------------------
function openOrder(fixtureId) {
  const f = index.fixtures.get(fixtureId);
  const matches = orderMatchesFor(index, payload.state, fixtureId);
  editing = { fixtureId, matches };
  $("order-title").textContent = `オーダー：${fixtureTitle(f)}`;
  // 「VS」は相手と一組にして、折り返すときは「自チーム」／「VS 相手」の2段にする
  const opp = el("span", "opp-group");
  opp.append(el("span", "vs", "VS"), el("span", "opp", opponentLabel(f)));
  $("order-vs").replaceChildren(el("span", "own", index.teams.get(teamId).name), opp);
  const placement = effectivePlacement(f, fixtureState(payload.state, f.id));
  $("order-when").textContent = placement ? whenText(placement) : "";
  $("order-when").hidden = !placement;
  $("order-hints").textContent = ruleHints(matches);
  const wrap = $("order-matches");
  wrap.replaceChildren();
  const players = teamPlayers(index, payload.state, teamId);
  matches.forEach((m, i) => {
    const box = el("div", "order-match");
    const label = el("div", "match-label", m.name);
    if (m.gender !== GENDER_RULE.any) label.appendChild(el("span", "match-rule", GENDER_RULE_LABEL[m.gender]));
    box.appendChild(label);
    for (let k = 0; k < 2; k++) {
      const select = document.createElement("select");
      select.dataset.match = String(i);
      select.dataset.slot = String(k);
      select.setAttribute("aria-label", `${m.name}の${k + 1}人目`);
      select.appendChild(new Option(`${k + 1}人目を選ぶ`, ""));
      // 狭い画面に収めるため、名前と「女性枠も可」だけ（男・女は登録選手のタブで見られる）
      for (const p of players) select.appendChild(new Option(p.asFemale ? `${p.name}（女性枠も可）` : p.name, p.id));
      select.addEventListener("change", () => updateMessages(false));
      box.appendChild(select);
    }
    wrap.appendChild(box);
  });
  showOrderStep("edit");
  $("order-messages").replaceChildren();
  $("order-dialog").showModal();
}

function ruleHints(matches) {
  const s = orderSettingsOf(index, payload.state);
  const lines = [];
  if (matches.some(m => m.gender !== GENDER_RULE.any) && s.seniorMaleAsFemaleAge) {
    lines.push(`${s.seniorMaleAsFemaleAge}歳以上の男性は、女性の枠にも入れます。`);
  }
  if (s.maxMultiMatchPlayers === 0) lines.push("同じ選手は1試合だけ出られます。");
  else lines.push(`${s.maxMatchesPerPlayer}試合に出られるのは${s.maxMultiMatchPlayers}人までです。`);
  return lines.join("\n");
}

function currentPairs() {
  const pairs = editing.matches.map(() => ["", ""]);
  for (const select of $("order-matches").querySelectorAll("select")) {
    pairs[Number(select.dataset.match)][Number(select.dataset.slot)] = select.value;
  }
  return pairs;
}

/** 入力中の判定。決まりに合わない点はすぐ出し、選び残しは「確認へ」を押したときだけ出す。 */
function updateMessages(showIncomplete) {
  const pairs = currentPairs();
  const { errors, rules } = validateOrder(index, payload.state, editing.fixtureId, teamId, pairs);
  const incomplete = pairs.some(pair => !pair[0] || !pair[1]);
  const shown = showIncomplete || !incomplete ? [...errors, ...rules] : rules.concat(errors.filter(e => !/選んで/.test(e)));
  setMessages(shown);
  return { pairs, ok: errors.length === 0 && rules.length === 0 };
}

function setMessages(lines) {
  const list = $("order-messages");
  list.replaceChildren(...lines.map(text => el("li", null, text)));
}

function toConfirm() {
  const { pairs, ok } = updateMessages(true);
  if (!ok) return;
  const list = $("confirm-list");
  list.replaceChildren();
  fillPairList(list, editing.matches, pairs);
  showOrderStep("confirm");
}

function showOrderStep(step) {
  const confirm = step === "confirm";
  $("order-edit").hidden = confirm;
  $("order-confirm").hidden = !confirm;
  $("order-back").hidden = !confirm;
  $("order-cancel").hidden = confirm;
  $("order-next").hidden = confirm;
  $("order-send").hidden = !confirm;
  if (!confirm) $("order-messages").replaceChildren();
}

async function sendOrder() {
  if (sending || !editing) return;
  const fixtureId = editing.fixtureId;
  const pairs = currentPairs();
  const key = copyKey(fixtureId);
  const pairsJson = JSON.stringify(pairs);
  // 届いたか分からなかった送信と同じ内容なら、同じ送信IDで送り直す（二重に保存されない）
  const requestId = pending && pending.key === key && pending.pairsJson === pairsJson && Date.now() - pending.at < REUSE_REQUEST_MS
    ? pending.requestId
    : newRequestId();
  pending = { key, pairsJson, requestId, at: Date.now() };
  sending = true;
  $("order-send").disabled = true;
  $("order-send").textContent = "送信中…";
  setMessages([]);
  try {
    const res = await submitWithRetry({ action: "submitOrder", requestId, device: "参加者", op: { fixtureId, teamId, pairs } });
    if (!res.ok) {
      setMessages(res.errors && res.errors.length ? res.errors : [res.message || "送信できませんでした。"]);
      pending = null;
      return;
    }
    const copies = readCopies();
    copies[key] = { pairs: res.pairs || pairs, sig: res.sig || null, at: res.at || null };
    writeCopies(copies);
    pending = null;
    $("order-dialog").close();
    toast("オーダーを受け付けました。");
    await load({ quiet: true });
  } catch (error) {
    if (error instanceof GasError && error.network) {
      setMessages([`${error.message}`, "届いたかどうか分かりません。もう一度「送信する」を押すか、閉じて「最新にする」で提出済みか確かめてください。"]);
    } else {
      setMessages([error.message || "送信できませんでした。"]);
      pending = null;
    }
  } finally {
    sending = false;
    $("order-send").disabled = false;
    $("order-send").textContent = "送信する";
  }
}

/** 混雑・通信の失敗は、同じ送信IDで2回まで送り直す */
async function submitWithRetry(body) {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await callGas(gasUrl, body);
      if (res.busy && attempt < RETRY) {
        await sleep(1000 + Math.random() * 2000);
        continue;
      }
      if (res.busy) return { ok: false, errors: ["混み合っていて送信できませんでした。少し待ってからもう一度押してください。"] };
      return res;
    } catch (error) {
      if (error instanceof GasError && error.network && attempt < RETRY) {
        await sleep(1000 + Math.random() * 2000);
        continue;
      }
      throw error;
    }
  }
}

// ---------------------------------------------------------------------------
// 控え（提出した端末だけが中身を持つ。docs/11）
// ---------------------------------------------------------------------------
function copyKey(fixtureId) {
  return `${fixtureId}|${teamId}`;
}

function copiesKey() {
  return `${KEY_PREFIX}:copies:${payload.tournamentId}`;
}

function readCopies() {
  return readJson(copiesKey()) || {};
}

function writeCopies(copies) {
  writeJson(copiesKey(), copies);
}

// ---------------------------------------------------------------------------
// 小物
// ---------------------------------------------------------------------------
function fixtureTitle(f) {
  if (f.displayName) return f.displayName;
  const division = index.divisions.get(f.divisionId)?.name || "";
  const league = f.leagueId ? index.leagues.get(f.leagueId)?.name || "" : "";
  const stage = index.stages.get(f.stageId)?.name || "";
  const number = f.displayNumber ? ` ${f.displayNumber}` : "";
  return `${division}${league || stage}${number}`.trim();
}

function opponentLabel(f) {
  const parts = participantsOf(f, fixtureState(payload.state, f.id));
  return participantLabel(index, parts.find(part => !(part.type === "team" && part.teamId === teamId)));
}

/** 「16:35〜　コート1」 */
function whenText(p) {
  return `${minuteText(p.startMinute)}〜　コート${index.courts.get(p.courtId)?.name ?? p.courtId}`;
}

/** 控え・確認の一覧（試合名と選手名の2列）。選手名は途中で折り返さず、長いときは「・」の後で次の行に送る */
function fillPairList(list, matches, pairs) {
  pairs.forEach((pair, i) => {
    const names = el("span", "pair-names");
    pair.forEach((id, k) => {
      if (k > 0) names.appendChild(document.createTextNode("・"));
      names.appendChild(el("span", "pair-name", playerName(id)));
    });
    const li = document.createElement("li");
    li.append(el("span", "match-name", matches[i] ? matches[i].name : `${i + 1}試合目`), names);
    list.appendChild(li);
  });
  return list;
}

function playerName(id) {
  const p = (index.data.players || []).find(x => x.id === id);
  return p ? p.name : "（不明な選手）";
}

/** 男・女の札（色だけに頼らず文字も入れる。docs/03）。女性の枠にも入れる男性は「女性枠も可」を男の前に置く */
function genderBadges(p) {
  const box = el("span", "badges");
  if (p.asFemale) box.appendChild(el("span", "badge outline", "女性枠も可"));
  if (p.gender === "male") box.appendChild(el("span", "badge male", "男"));
  else if (p.gender === "female") box.appendChild(el("span", "badge female", "女"));
  else box.appendChild(el("span", "badge outline", "性別未登録"));
  return box;
}

function minuteText(m) {
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
}

function timeText(ms) {
  const d = new Date(ms);
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function isoTimeText(iso) {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? "" : timeText(t);
}

/** 開催日0時からの分（端末の時刻） */
function nowMinute() {
  const date = index.data.tournament && index.data.tournament.eventDate;
  if (!date) return 0;
  const [y, m, d] = date.split("-").map(Number);
  return Math.floor((Date.now() - new Date(y, m - 1, d).getTime()) / 60000);
}

function newRequestId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function readJson(key) {
  try {
    const text = localStorage.getItem(key);
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

function writeJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 保存できなくても画面は使える（控えが残らないだけ）
  }
}

let toastTimer = null;
function toast(message, isError = false) {
  const t = $("toast");
  t.textContent = message;
  t.className = isError ? "toast error" : "toast";
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    t.hidden = true;
  }, isError ? 6000 : 3500);
}
