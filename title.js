// 入口ページのタブの名前。開発用の公開先だけ頭に印を付ける（hq/config.js の TITLE_PREFIX。本番用には書かない。docs/11）
import { pageTitle } from "./hq/ui.js";

document.title = pageTitle(document.title);
