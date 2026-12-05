// 審判用紙（docs/06）：既存の審判用紙（VBA_当日運営用/審判用紙_テンプレ.xls）の版面をHTMLで作り、ブラウザで印刷する。
// 1対戦につき、表紙1枚＋試合（マッチ）ごとのスコアシート1枚。A4横。版面の寸法は print.css。
// オーダーがない側・紙受領で中身がない側は、名前を空欄にする（手書きで補う）。
import {
  effectivePlacement,
  fixtureLabel,
  fixtureState,
  matchLabel,
  orderMatchesFor,
  orderOf,
  participantLabel,
  participantsOf,
  playerOf,
} from "./model.js";

/** スコアシートの得点のます目の数（上の段・下の段）。15点制・デュース上限21で足りる数（既存の用紙と同じ） */
const CELLS_TOP = 30;
const CELLS_BOTTOM = 37;
/** ゲーム数（スコアの枠の行数）。既存の用紙と同じ3ゲーム */
const GAMES = 3;

/**
 * 印刷するページを作る。
 * options: { logoUrl }（主催者のロゴ。なければ出さない）
 */
export function buildPrintPages(index, state, fixtureIds, options = {}) {
  const frag = document.createDocumentFragment();
  for (const id of fixtureIds) {
    const f = index.fixtures.get(id);
    if (!f) continue;
    const sheet = sheetData(index, state, f);
    frag.appendChild(coverPage(sheet));
    sheet.matches.forEach((m, i) => frag.appendChild(scorePage(sheet, m, i, options)));
  }
  return frag;
}

/** 1対戦ぶんの用紙に載せる値 */
function sheetData(index, state, f) {
  const fs = fixtureState(state, f.id);
  const p = effectivePlacement(f, fs);
  const sides = participantsOf(f, fs).slice(0, 2).map(part => {
    const teamId = part.type === "team" ? part.teamId : null;
    const order = teamId ? orderOf(state, f.id, teamId) : null;
    const pairs = order && Array.isArray(order.pairs) ? order.pairs : [];
    const name = id => (id ? playerOf(index, state, id)?.name ?? "" : "");
    return {
      team: teamId ? index.teams.get(teamId)?.name ?? "" : participantLabel(index, part),
      pairs: pairs.map(pair => [name(pair[0]), name(pair[1])]),
    };
  });
  while (sides.length < 2) sides.push({ team: "", pairs: [] });
  return {
    number: fixtureLabel(f),
    court: p ? index.courts.get(p.courtId)?.name ?? "" : "",
    sides,
    matches: orderMatchesFor(index, state, f.id),
  };
}

function coverPage(sheet) {
  const page = div("sheet cover");
  const court = div("cv-court");
  court.append("（ ", span("cv-court-no", sheet.court || "　"), " コート）");
  page.appendChild(court);
  page.appendChild(div("cv-no", sheet.number));
  const teams = div("cv-teams");
  teams.append(div("cv-team", sheet.sides[0].team), div("cv-dash", "－"), div("cv-team", sheet.sides[1].team));
  page.appendChild(teams);
  const rows = div("cv-rows");
  sheet.matches.forEach((m, i) => {
    const row = div("cv-row");
    row.appendChild(coverSide(matchName(m, i), sheet.sides[0].pairs[i]));
    row.appendChild(scoreBox("score-box"));
    row.appendChild(coverSide(matchName(m, i), sheet.sides[1].pairs[i]));
    rows.appendChild(row);
  });
  page.appendChild(rows);
  return page;
}

function coverSide(label, pair) {
  const side = div("cv-side");
  side.appendChild(div("cv-match", label));
  side.appendChild(div("cv-name", (pair && pair[0]) || ""));
  side.appendChild(div("cv-name", (pair && pair[1]) || ""));
  return side;
}

function scorePage(sheet, m, i, options) {
  const page = div("sheet score");
  const head = div("sc-head");
  const logo = div("sc-logo");
  if (options.logoUrl) {
    const img = document.createElement("img");
    img.src = options.logoUrl;
    img.alt = "";
    // 読み込めないときは枠だけにする（ロゴは大会ごとに差し替える想定）
    img.addEventListener("error", () => img.remove());
    logo.appendChild(img);
  }
  head.appendChild(logo);
  const title = div("sc-title");
  title.appendChild(div("sc-title-text", "スコアシート"));
  title.appendChild(div("sc-match", matchName(m, i)));
  head.appendChild(title);
  const meta = div("sc-meta");
  meta.appendChild(metaLine("試合番号：", sheet.number));
  meta.appendChild(metaLine("コート番号：", sheet.court));
  head.appendChild(meta);
  page.appendChild(head);

  const pairs = div("sc-pairs");
  pairs.appendChild(scorePair(sheet.sides[0], i));
  pairs.appendChild(scoreBox("score-box small"));
  pairs.appendChild(scorePair(sheet.sides[1], i));
  page.appendChild(pairs);

  const games = div("sc-games");
  for (let g = 0; g < GAMES; g++) games.appendChild(gameTable(sheet, i));
  page.appendChild(games);

  const sign = div("sc-sign");
  sign.append(signLine("主審署名："), signLine("勝者署名："));
  page.appendChild(sign);
  return page;
}

function scorePair(side, i) {
  const pair = side.pairs[i] || ["", ""];
  const box = div("sc-pair");
  const names = div("sc-pair-names");
  names.append(span("sc-pn", pair[0]), span("sc-dot", "・"), span("sc-pn", pair[1]));
  box.appendChild(names);
  box.appendChild(div("sc-pair-team", side.team));
  return box;
}

/** 1ゲームぶんの得点記入のます目（上の段：名前＋ます目、下の段：ます目＋合計） */
function gameTable(sheet, i) {
  const wrap = div("game");
  const [a, b] = sheet.sides;
  const pa = a.pairs[i] || ["", ""];
  const pb = b.pairs[i] || ["", ""];

  const top = document.createElement("table");
  top.className = "game-top";
  top.appendChild(colgroup(["g-name", "g-team", "g-mark", ...Array(CELLS_TOP).fill("g-cell")]));
  [[pa, a.team, false], [pb, b.team, true]].forEach(([pair, team, shaded]) => {
    for (let r = 0; r < 2; r++) {
      const tr = document.createElement("tr");
      if (shaded) tr.className = "shaded";
      if (r === 0 && !shaded) tr.classList.add("first");
      if (r === 0 && shaded) tr.classList.add("half");
      tr.appendChild(td("g-name", pair[r]));
      if (r === 0) {
        const t = td("g-team", team);
        t.rowSpan = 2;
        tr.appendChild(t);
      }
      tr.appendChild(td("g-mark", ""));
      for (let c = 0; c < CELLS_TOP; c++) tr.appendChild(td(c === 0 ? "g-cell g-start" : "g-cell", ""));
      top.appendChild(tr);
    }
  });
  wrap.appendChild(top);

  const bottom = document.createElement("table");
  bottom.className = "game-bottom";
  bottom.appendChild(colgroup([...Array(CELLS_BOTTOM).fill("g-cell"), "g-total"]));
  [false, true].forEach(shaded => {
    for (let r = 0; r < 2; r++) {
      const tr = document.createElement("tr");
      if (shaded) tr.className = "shaded";
      if (r === 0 && shaded) tr.classList.add("half");
      for (let c = 0; c < CELLS_BOTTOM; c++) tr.appendChild(td("g-cell", ""));
      if (r === 0) {
        const t = td("g-total", "");
        t.rowSpan = 2;
        tr.appendChild(t);
      }
      bottom.appendChild(tr);
    }
  });
  wrap.appendChild(bottom);
  return wrap;
}

/** スコアの枠（左右の空欄と、中央に「－」の3ゲームぶん） */
function scoreBox(className) {
  const box = div(className);
  box.appendChild(div("sb-side"));
  const mid = div("sb-mid");
  for (let g = 0; g < GAMES; g++) mid.appendChild(div("sb-game", "－"));
  box.appendChild(mid);
  box.appendChild(div("sb-side"));
  return box;
}

function matchName(m, i) {
  return m ? matchLabel(m) : `${i + 1}試合目`;
}

function metaLine(label, value) {
  const line = div("sc-meta-line");
  line.append(span("sc-meta-label", label), span("sc-meta-value", value || ""));
  return line;
}

function signLine(label) {
  const line = div("sc-sign-line");
  line.append(span("sc-sign-label", label), span("sc-sign-blank", ""));
  return line;
}

function colgroup(classes) {
  const cg = document.createElement("colgroup");
  for (const c of classes) {
    const col = document.createElement("col");
    col.className = c;
    cg.appendChild(col);
  }
  return cg;
}

function td(className, text) {
  const cell = document.createElement("td");
  cell.className = className;
  if (text) cell.textContent = text;
  return cell;
}

function div(className, text) {
  const node = document.createElement("div");
  node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

function span(className, text) {
  const node = document.createElement("span");
  node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}
