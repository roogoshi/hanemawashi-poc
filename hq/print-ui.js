// 審判用紙の印刷（docs/06・docs/11）：操作バーの「印刷」と、表の下の「印刷の状況」。
// 印刷はブラウザの印刷を使う。印刷のあとに本部が「印刷できた」を押して記録する（自動では記録しない）。
import {
  PRINT_STATUS,
  PRINT_STATUS_LABEL,
  PROGRESS,
  effectivePlacement,
  fixtureLabel,
  fixtureState,
  printStatus,
} from "./model.js";
import { buildPrintPages, fitPrintText } from "./print.js";

/** 主催者のロゴ（スコアシートの左上）。大会ごとに差し替えるときは、このファイルを置き換える */
const PRINT_LOGO_URL = "./print-logo.png";

/** 審判用紙の印：印刷待ち・オーダー待ちはプリンター、印刷済みはチェック、印刷後に対応が要るもの（追加提出・再印刷待ち）は「！」 */
export function printIconName(status) {
  if (status === PRINT_STATUS.printed) return "printCheck";
  if (status === PRINT_STATUS.added || status === PRINT_STATUS.reprint) return "printAlert";
  return "print";
}

/**
 * ctx: { getIndex, getState, runOp, el, icon, formatMinute, confirm(title, lines, okLabel), toast, select(id) }
 * 戻り値：{ render(), print(ids), mark(fixtureId) }
 */
export function createPrintUi(ctx) {
  const $ = id => document.getElementById(id);
  const { el, icon } = ctx;

  $("print-show-all").addEventListener("change", render);
  $("print-all-ready").addEventListener("click", () => print(readyIds()));

  /** 開始時刻・コートの順 */
  function sortIds(ids) {
    const index = ctx.getIndex();
    const state = ctx.getState();
    const key = id => {
      const f = index.fixtures.get(id);
      const p = f && effectivePlacement(f, fixtureState(state, id));
      return p ? p.startMinute * 100 + Math.max(0, index.courtOrder.indexOf(p.courtId)) : 1e9;
    };
    return [...ids].sort((a, b) => key(a) - key(b));
  }

  function readyIds() {
    const index = ctx.getIndex();
    const state = ctx.getState();
    return sortIds([...index.fixtures.keys()].filter(id =>
      fixtureState(state, id).progress === PROGRESS.notStarted && printStatus(index, state, id).status === PRINT_STATUS.ready));
  }

  /** 選んだ対戦の審判用紙を印刷し、印刷できたかを聞いて記録する */
  async function print(ids) {
    const index = ctx.getIndex();
    const state = ctx.getState();
    if (!index || !ids.length) return;
    const sorted = sortIds(ids);
    const lacking = sorted.filter(id => printStatus(index, state, id).status === PRINT_STATUS.notReady);
    if (lacking.length) {
      const ok = await ctx.confirm("オーダーがそろっていない対戦があります", [
        ...lacking.map(id => `「${fixtureLabel(index.fixtures.get(id))}」`),
        "オーダーのない側は、選手名を空欄のまま印刷します（手書きで補ってください）。",
      ], "空欄のまま印刷する");
      if (!ok) return;
    }
    const root = $("print-root");
    root.replaceChildren(buildPrintPages(index, state, sorted, { logoUrl: PRINT_LOGO_URL }));
    await waitImages(root);
    // 長い名前・チーム名は、画面の外で大きさを測って枠に収める
    if (document.fonts && document.fonts.ready) await document.fonts.ready;
    root.classList.add("measure");
    fitPrintText(root);
    root.classList.remove("measure");
    await new Promise(resolve => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      window.addEventListener("afterprint", finish, { once: true });
      window.print();
      // afterprint が来ない端末（一部の iPad など）向け
      setTimeout(finish, 800);
    });
    root.replaceChildren();
    const names = sorted.map(id => `「${fixtureLabel(index.fixtures.get(id))}」`);
    const printed = await ctx.confirm("審判用紙を印刷できましたか？", [
      ...names,
      "プリンターから出てきたら「印刷できた」を押してください。印刷済みとして記録します。",
    ], "印刷できた");
    if (!printed) {
      ctx.toast("印刷済みにはしていません。");
      return;
    }
    await ctx.runOp({ type: "printMark", ids: sorted, how: "printed" }, {
      title: "印刷済みにしてよいですか？",
      success: `${sorted.length}件を印刷済みにしました。`,
    });
  }

  /** 手書きで補った（追加提出・コート変更などを、印刷し直さずに用紙へ書いた） */
  async function handwritten(id) {
    const index = ctx.getIndex();
    const label = fixtureLabel(index.fixtures.get(id));
    await ctx.runOp({ type: "printMark", ids: [id], how: "handwritten" }, {
      title: "手書きで補ったことにしてよいですか？",
      ask: [`「${label}」の審判用紙に、変わったところを手で書き込んだものとして記録します。`],
      success: `「${label}」を印刷済み（手書きで補った）にしました。`,
    });
  }

  async function clear(id) {
    const index = ctx.getIndex();
    const label = fixtureLabel(index.fixtures.get(id));
    await ctx.runOp({ type: "printClear", ids: [id] }, {
      title: "印刷の記録を取り消してよいですか？",
      ask: [`「${label}」を印刷待ちに戻します。印刷し損ねた場合などに使います。`],
      success: `「${label}」の印刷の記録を取り消しました。`,
    });
  }

  function render() {
    const index = ctx.getIndex();
    const state = ctx.getState();
    if (!index) return;
    const showAll = $("print-show-all").checked;
    const counts = { ready: 0, added: 0, reprint: 0 };
    const rows = [];
    for (const f of index.fixtures.values()) {
      const fs = fixtureState(state, f.id);
      const s = printStatus(index, state, f.id);
      // 対応が要るもの：開始前の印刷待ちと、終了前の追加提出・再印刷待ち
      const needsAction = s.status === PRINT_STATUS.ready
        ? fs.progress === PROGRESS.notStarted
        : (s.status === PRINT_STATUS.added || s.status === PRINT_STATUS.reprint) && fs.progress !== PROGRESS.finished;
      if (needsAction) counts[s.status]++;
      if (showAll || needsAction) rows.push({ f, fs, s, p: effectivePlacement(f, fs) });
    }
    rows.sort((a, b) => (a.p ? a.p.startMinute : 1e9) - (b.p ? b.p.startMinute : 1e9));
    const parts = [];
    if (counts.ready) parts.push(`印刷待ち ${counts.ready}件`);
    if (counts.added) parts.push(`追加提出 ${counts.added}件`);
    if (counts.reprint) parts.push(`再印刷待ち ${counts.reprint}件`);
    $("print-count").textContent = parts.length ? parts.join("・") : "対応の要るものなし";
    $("print-all-ready").disabled = !counts.ready;
    $("print-all-ready").textContent = counts.ready ? `印刷待ち ${counts.ready}件をまとめて印刷` : "印刷待ちをまとめて印刷";

    const list = $("print-list");
    list.replaceChildren();
    for (const { f, fs, s, p } of rows) {
      const li = el("li", `print-row ${s.status}`);
      const pick = el("button", "print-pick");
      pick.type = "button";
      pick.title = "タイムテーブルで選ぶ";
      const when = p ? `${ctx.formatMinute(p.startMinute)} ${index.courts.get(p.courtId)?.name ?? ""}コート` : "未配置";
      pick.appendChild(el("span", "order-when", when));
      pick.appendChild(el("span", "order-name", fixtureLabel(f)));
      pick.addEventListener("click", () => ctx.select(f.id));
      li.appendChild(pick);
      const st = el("span", `print-state ${s.status}`);
      st.append(icon(printIconName(s.status)), PRINT_STATUS_LABEL[s.status]);
      if (fs.print && fs.print.how === "handwritten" && s.status === PRINT_STATUS.printed) st.append("（手書き）");
      li.appendChild(st);
      if (s.reasons.length) li.appendChild(el("span", "print-reasons", s.reasons.join(" ")));
      if (fs.progress !== PROGRESS.notStarted) li.appendChild(el("span", "order-progress", fs.progress === PROGRESS.inProgress ? "進行中" : "終了"));
      const buttons = el("span", "print-buttons");
      buttons.appendChild(button(s.status === PRINT_STATUS.ready || s.status === PRINT_STATUS.notReady ? "印刷" : "印刷し直す", "btn-outline btn-small btn-icon", () => print([f.id]), "print"));
      if (s.status === PRINT_STATUS.added || s.status === PRINT_STATUS.reprint) {
        buttons.appendChild(button("手書きで補った", "btn-text small", () => handwritten(f.id)));
      }
      if (fs.print) buttons.appendChild(button("記録を取り消す", "btn-text small", () => clear(f.id)));
      li.appendChild(buttons);
      list.appendChild(li);
    }
    if (!rows.length) list.appendChild(el("li", "hint", showAll ? "対戦がありません。" : "印刷の要る対戦はありません。"));
  }

  function button(text, className, onClick, iconName) {
    const b = el("button", className, text);
    if (iconName) b.prepend(icon(iconName));
    b.type = "button";
    b.addEventListener("click", onClick);
    return b;
  }

  /** ロゴの画像を読み込んでから印刷する（読み込めなくても待ちすぎない） */
  function waitImages(root) {
    const imgs = [...root.querySelectorAll("img")].filter(img => !img.complete);
    if (!imgs.length) return Promise.resolve();
    return Promise.race([
      Promise.all(imgs.map(img => new Promise(r => {
        img.addEventListener("load", r, { once: true });
        img.addEventListener("error", r, { once: true });
      }))),
      new Promise(r => setTimeout(r, 1500)),
    ]);
  }

  return { render, print };
}
