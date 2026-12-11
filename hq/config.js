// 公開先ごとの設定。

// GitHub Pages に置くときは、その公開先につなぐ GAS のウェブアプリURL（…/exec）を入れる。
// 空なら、接続設定の画面で各端末が URL を入力する。
// 合言葉はここに書かない（公開ページから誰でも読めるため）。
// export const DEFAULT_GAS_URL = "";
export const DEFAULT_GAS_URL = "https://script.google.com/macros/s/AKfycbygjoOVJWzt_Hoxkn_v0BEMfkrhtZsb-AsjLq6z98YziUKj581rvfBQsDhv-jtnHf0PpA/exec";

// 開発用の公開先だけ、タブの名前の頭に付ける印（本番用の config.js には書かない）
export const TITLE_PREFIX = "【開発】";

// オーダー提出画面の「資料」のタブに出すPDF（Googleドライブの「リンクを知っている全員」の共有リンク）。
// title は画面に出す名前、url は共有リンク。url が空のものは「準備中」と出す。1件もなければタブを出さない。
export const DOCUMENTS = [
  {
    title: "競技規則",
    url: "https://drive.google.com/file/d/1nH-SC6o3RnPdWwUDxsMH3YuhRlCvdQ6f/view?usp=drive_link",
  },
  {
    title: "タイムテーブル・組合せ表",
    url: "",
  },
];
