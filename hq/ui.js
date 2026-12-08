// 本部の画面で共通に使う小さな部品（要素・印・ボタン・選択肢・名前の並べ替え）。
// 画面の決まりや保存の処理は持たない。
// config.js は公開先ごとに違う（本番用には TITLE_PREFIX がない）ので、名前を決め打ちせずにまとめて読む
import * as config from "./config.js";

/** タブの名前。開発用の公開先だけ頭に印（config.js の TITLE_PREFIX）を付ける */
export function pageTitle(text) {
  return `${config.TITLE_PREFIX || ""}${text}`;
}

/** 名前の比べ方（日本語の並び。「2部」と「10部」は数として比べる） */
export function compareNames(a, b) {
  return String(a).localeCompare(String(b), "ja", { numeric: true });
}

export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

/** ボタン。iconName を渡すと頭に印を付ける */
export function button(text, className, onClick, iconName) {
  const b = el("button", className, text);
  if (iconName) {
    b.classList.add("btn-icon");
    b.prepend(icon(iconName));
  }
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
}

const GENDER_ORDER = { male: 0, female: 1 };

/** 選手の並び：男性 → 女性 → 性別未登録。同じ性別の中は登録順（docs/11） */
export function comparePlayers(a, b) {
  return (GENDER_ORDER[a.gender] ?? 2) - (GENDER_ORDER[b.gender] ?? 2)
    || (a.registrationOrder || 0) - (b.registrationOrder || 0);
}

export function option(value, label, isSelected) {
  const o = document.createElement("option");
  o.value = value;
  o.textContent = label;
  if (isSelected) o.selected = true;
  return o;
}

// 印（線で描く 24×24 の形。Lucide に合わせた形が多い）
const ICON_PATHS = {
  play: ["M7 5l12 7-12 7z"],
  history: ["M3 12a9 9 0 1 0 2.64-6.36L3 8", "M3 3v5h5", "M12 7v5l3 2"],
  // プリンター。印刷済み・要確認は右下を空けて、チェック・「！」を入れる
  print: [
    "M7 9V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v4",
    "M7 17H5a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-2",
    "M7 14h10v5a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2z",
    "M17 12h.01",
  ],
  clipboardPen: ["M9 4h6v3H9z", "M15 5h2a2 2 0 0 1 2 2v4", "M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4", "M18.4 13.6l2 2L15 21h-2v-2z"],
  swapTeam: ["M4 8h13", "M14 5l3 3-3 3", "M20 16H7", "M10 13l-3 3 3 3"],
  plus: ["M12 5v14", "M5 12h14"],
  check: ["M5 12l5 5L20 7"],
  // 右下の記号のまわりは、プリンターの線を記号から線の太さ1本ぶん以上離す
  printCheck: [
    "M7 9V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v4",
    "M7 17H5a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h14a2 2 0 0 1 1.73 1",
    "M12 14H7v5a2 2 0 0 0 2 2h1.5",
    "M17 12h.01",
    "M14.5 19l3 3 5.5-6.5",
  ],
  printAlert: [
    "M7 9V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v4",
    "M7 17H5a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h14a2 2 0 0 1 1.73 1",
    "M12 14H7v5a2 2 0 0 0 2 2h1.5",
    "M17 12h.01",
    "M20.5 14.5v5.8",
    "M20.5 22.9h.01",
  ],
  paper: ["M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z", "M14 3v5h5", "M9 13h6", "M9 17h4"],
  // 斜線の入った人（選手の欠場）
  userOff: [
    "M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8",
    "M4 21a8 8 0 0 1 16 0",
    "M3 3l18 18",
  ],
  undo: ["M9 14L4 9l5-5", "M4 9h10a6 6 0 0 1 0 12h-3"],
  // 下のツールバーの印（Lucide の形）
  flag: [
    "M4 22V4",
    "M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z",
  ],
  users: [
    "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2",
    "M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0",
    "M22 21v-2a4 4 0 0 0-3-3.87",
    "M16 3.13a4 4 0 0 1 0 7.75",
  ],
  swap: [
    "M8 3L4 7l4 4",
    "M4 7h16",
    "M16 21l4-4-4-4",
    "M20 17H4",
  ],
  moveVertical: [
    "M12 2v20",
    "M8 18l4 4 4-4",
    "M8 6l4-4 4 4",
  ],
  pencil: [
    "M12 20h9",
    "M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z",
  ],
  // 紙飛行機（オーダーの送信）
  send: [
    "M22 2L11 13",
    "M22 2l-7 20-4-9-9-4z",
  ],
};

export function icon(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "ic");
  svg.setAttribute("aria-hidden", "true");
  for (const d of ICON_PATHS[name] || []) {
    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
  }
  return svg;
}
