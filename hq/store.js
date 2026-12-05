// 保存先。
// - LocalStore：この端末のブラウザ（localStorage）だけに保存する
// - GasStore：GAS（スプレッドシート）に保存し、合言葉を入れたほかの端末と共有する（docs/13）
// どちらも「操作」を受け取り、保存できたことを確認してから結果を返す（docs/04）。
import { applyOp, buildIndex } from "./model.js";
import { DEFAULT_GAS_URL } from "./config.js";

const PREFIX = "hanemawashi:v1:";
const SETTINGS_KEY = PREFIX + "connection";
const POLL_MS = 10000;
const REQUEST_TIMEOUT_MS = 30000;
const BUSY_RETRIES = 2;
const SAME_OP_REUSE_MS = 120000;

// ---------------------------------------------------------------------------
// 接続の設定（この端末に保存）
// ---------------------------------------------------------------------------
export function loadSettings(storage = globalThis.localStorage) {
  try {
    const saved = JSON.parse(storage.getItem(SETTINGS_KEY) || "null");
    if (saved && typeof saved === "object") return { mode: "local", url: DEFAULT_GAS_URL, passphrase: "", device: "", ...saved };
  } catch {
    // 読めない設定は捨てる
  }
  return { mode: "local", url: DEFAULT_GAS_URL, passphrase: "", device: "" };
}

export function saveSettings(settings, storage = globalThis.localStorage) {
  storage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

export function createStore(settings = loadSettings()) {
  if (settings.mode === "gas" && settings.url && settings.passphrase) return new GasStore(settings);
  return new LocalStore();
}

// ---------------------------------------------------------------------------
// この端末だけに保存
// ---------------------------------------------------------------------------
export class LocalStore {
  constructor(storage = globalThis.localStorage) {
    this.storage = storage;
    this.kind = "local";
    this.label = "この端末に保存";
  }

  async loadCurrent() {
    const id = this.storage.getItem(PREFIX + "current");
    if (!id) return null;
    const data = this.read("data:" + id);
    const state = this.read("state:" + id);
    if (!data || !state) return null;
    return { data, state };
  }

  async loadState(tournamentId) {
    return this.read("state:" + tournamentId);
  }

  /** 取り込み（新規・再取り込み）。呼び出し側で再取り込みの可否を判定してから呼ぶ。 */
  async saveImport(data, state) {
    this.write("data:" + data.tournament.id, data);
    this.write("state:" + data.tournament.id, state);
    this.storage.setItem(PREFIX + "current", data.tournament.id);
    return { state };
  }

  /** 操作を適用して保存する。戻り値は model と同じ形（ok, state, errors, warnings, needsConfirm）。 */
  async apply(op, { force = false } = {}) {
    const current = await this.loadCurrent();
    if (!current) return { ok: false, errors: ["大会データがありません。"], warnings: [] };
    const result = applyOp(buildIndex(current.data), current.state, op, new Date().toISOString(), { force });
    if (!result.ok) return result;
    this.write("state:" + current.data.tournament.id, result.state);
    return result;
  }

  async clear(tournamentId) {
    this.storage.removeItem(PREFIX + "data:" + tournamentId);
    this.storage.removeItem(PREFIX + "state:" + tournamentId);
    if (this.storage.getItem(PREFIX + "current") === tournamentId) this.storage.removeItem(PREFIX + "current");
  }

  /** 別タブでの変更を通知する（最新の状態を渡す）。 */
  onExternalChange(callback) {
    globalThis.addEventListener?.("storage", event => {
      if (event.key && event.key.startsWith(PREFIX + "state:")) {
        try {
          callback(JSON.parse(event.newValue || "null"));
        } catch {
          // 壊れた値は無視
        }
      }
    });
  }

  onStatus(callback) {
    callback({ level: "ok", text: this.label });
  }

  read(key) {
    const raw = this.storage.getItem(PREFIX + key);
    return raw ? JSON.parse(raw) : null;
  }

  write(key, value) {
    try {
      this.storage.setItem(PREFIX + key, JSON.stringify(value));
    } catch (error) {
      throw new Error("この端末に保存できませんでした（保存容量の不足など）。");
    }
  }
}

// ---------------------------------------------------------------------------
// GAS（共有）に保存
// ---------------------------------------------------------------------------
export class GasError extends Error {
  constructor(message, { auth = false, network = false, busy = false } = {}) {
    super(message);
    this.name = "GasError";
    this.auth = auth;
    this.network = network;
    // 混雑：GAS には届いたが、保存していない（送り直しても二重にならない）
    this.busy = busy;
  }
}

/** GAS を1回呼ぶ。通信の失敗は GasError（network）にする。 */
export async function callGas(url, body, { timeoutMs = REQUEST_TIMEOUT_MS, fetchImpl = globalThis.fetch } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      credentials: "omit",
      redirect: "follow",
      cache: "no-store",
      signal: controller.signal,
    });
    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new GasError("GASから正しい応答がありません。URLが正しいか、デプロイの設定を確認してください。", { network: true });
    }
    if (json && json.auth === false) throw new GasError(json.message || "合言葉が違います。", { auth: true });
    return json;
  } catch (error) {
    if (error instanceof GasError) throw error;
    const timeout = error && error.name === "AbortError";
    throw new GasError(timeout ? "GASの応答がありません（時間切れ）。" : "GASに接続できません。通信を確認してください。", { network: true });
  } finally {
    clearTimeout(timer);
  }
}

function newRequestId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export class GasStore {
  constructor({ url, passphrase, device }, { storage = globalThis.localStorage, fetchImpl, pollMs = POLL_MS, retryDelay = () => 1000 + Math.random() * 2000 } = {}) {
    this.kind = "gas";
    this.url = url;
    this.passphrase = passphrase;
    this.device = device || "";
    this.storage = storage;
    this.fetchImpl = fetchImpl;
    this.pollMs = pollMs;
    this.retryDelay = retryDelay;
    this.label = "共有";
    this.version = null;
    this.statusListeners = [];
    this.changeListeners = [];
    this.pending = 0;
    this.failures = 0;
    this.lastOkAt = null;
    this.lastFailed = null;
    this.timer = null;
  }

  call(body) {
    return callGas(this.url, { passphrase: this.passphrase, device: this.device, ...body }, { fetchImpl: this.fetchImpl });
  }

  /** 混雑・通信の失敗は、同じ送信IDのまま少し待って送り直す（PoC v6 と同じ）。 */
  async callWithRetry(body) {
    let lastError = null;
    for (let attempt = 0; attempt <= BUSY_RETRIES; attempt++) {
      if (attempt > 0) await sleep(this.retryDelay());
      try {
        const res = await this.call(body);
        if (res && res.busy) {
          lastError = new GasError("混み合っていて保存できませんでした。少し待ってからもう一度押してください。", { busy: true });
          continue;
        }
        return res;
      } catch (error) {
        if (!(error instanceof GasError) || !error.network) throw error;
        lastError = error;
      }
    }
    throw lastError;
  }

  // --- 状態の表示 ---
  onStatus(callback) {
    this.statusListeners.push(callback);
    callback(this.status());
  }

  status() {
    if (this.pending > 0) return { level: "busy", text: "共有：保存中…" };
    if (this.failures >= 2 || (this.failures >= 1 && !this.lastOkAt)) {
      const at = this.lastOkAt ? `${clock(this.lastOkAt)}の状態` : "未接続";
      return { level: "error", text: `共有：接続できません（${at}）` };
    }
    if (!this.lastOkAt) return { level: "busy", text: "共有：接続中…" };
    return { level: "ok", text: "共有：最新" };
  }

  emitStatus() {
    const s = this.status();
    this.statusListeners.forEach(cb => cb(s));
  }

  markOk() {
    this.failures = 0;
    this.lastOkAt = new Date();
    this.emitStatus();
  }

  markFail() {
    this.failures++;
    this.emitStatus();
  }

  async track(promise) {
    this.pending++;
    this.emitStatus();
    try {
      const result = await promise;
      this.markOk();
      return result;
    } catch (error) {
      // 操作・読み込みはすでに送り直したうえでの失敗なので、すぐ表示を変える
      if (error instanceof GasError && error.network) {
        this.failures = Math.max(this.failures + 1, 2);
        this.emitStatus();
      }
      throw error;
    } finally {
      this.pending--;
      this.emitStatus();
    }
  }

  // --- 大会データの控え（毎回大きなJSONを取り直さないため、端末に置く） ---
  readDataCache() {
    try {
      return JSON.parse(this.storage.getItem(PREFIX + "gas-data") || "null");
    } catch {
      return null;
    }
  }

  writeDataCache(tournamentId, importedAt, data) {
    try {
      this.storage.setItem(PREFIX + "gas-data", JSON.stringify({ url: this.url, tournamentId, importedAt, data }));
    } catch {
      // 容量不足なら控えなしで続ける（次回また取り直す）
    }
  }

  async loadCurrent() {
    const first = await this.track(this.callWithRetry({ action: "state" }));
    if (!first.ok) throw new GasError(first.message || "GASから状態を読み込めません。");
    if (first.empty) {
      this.version = first.version;
      return null;
    }
    const cache = this.readDataCache();
    let data = null;
    if (cache && cache.url === this.url && cache.tournamentId === first.tournamentId && cache.importedAt === first.importedAt) {
      data = cache.data;
    } else {
      const full = await this.track(this.callWithRetry({ action: "state", includeData: true }));
      if (!full.ok || !full.data) throw new GasError(full.message || "GASから大会データを読み込めません。");
      data = full.data;
      this.writeDataCache(full.tournamentId, full.importedAt, data);
      first.state = full.state;
      first.version = full.version;
    }
    this.version = first.version;
    return { data, state: first.state };
  }

  async loadState() {
    const res = await this.track(this.callWithRetry({ action: "state" }));
    if (!res.ok || res.empty) return null;
    this.version = res.version;
    return res.state;
  }

  async saveImport(data) {
    const res = await this.track(this.callWithRetry({ action: "import", data, requestId: newRequestId() }));
    if (!res.ok) throw new GasError(res.message || "取り込めませんでした。");
    this.version = res.version;
    this.writeDataCache(res.tournamentId, res.importedAt, data);
    return { state: res.state };
  }

  /**
   * 操作を送る。通信に失敗した同じ操作をすぐ押し直したときは、同じ送信IDを使う
   * （GASに届いていた場合に二重に反映しないため）。
   */
  async apply(op, { force = false } = {}) {
    const key = JSON.stringify({ op, force });
    const reuse = this.lastFailed && this.lastFailed.key === key && Date.now() - this.lastFailed.at < SAME_OP_REUSE_MS;
    const requestId = reuse ? this.lastFailed.requestId : newRequestId();
    try {
      const res = await this.track(this.callWithRetry({ action: "apply", op, force, requestId }));
      this.lastFailed = null;
      if (res.ok) this.version = res.version;
      if (!res.ok && !res.errors) return { ok: false, errors: [res.message || "保存できませんでした。"], warnings: [] };
      return res;
    } catch (error) {
      if (error instanceof GasError && error.network) this.lastFailed = { key, requestId, at: Date.now() };
      throw error;
    }
  }

  async clear() {
    // 共有のデータは消さない（この端末の控えだけ消す）
    this.storage.removeItem(PREFIX + "gas-data");
  }

  // --- 定期読み込み（画面が見えている間だけ） ---
  onExternalChange(callback) {
    this.changeListeners.push(callback);
    if (this.timer) return;
    this.timer = setInterval(() => this.poll(), this.pollMs);
    globalThis.document?.addEventListener("visibilitychange", () => {
      if (globalThis.document.visibilityState === "visible") this.poll();
    });
  }

  async poll() {
    if (globalThis.document?.visibilityState === "hidden") return;
    if (this.pending > 0 || this.polling) return;
    this.polling = true;
    try {
      const res = await this.call({ action: "state", sinceVersion: this.version });
      if (!res.ok) throw new GasError(res.message || "読み込めません。", { network: true });
      this.markOk();
      if (res.unchanged || res.empty) return;
      this.version = res.version;
      this.changeListeners.forEach(cb => cb(res.state));
    } catch (error) {
      // 1回の失敗では表示を変えない（約270回に1回の時間切れがあるため。docs/11）
      if (error instanceof GasError && error.network) this.markFail();
    } finally {
      this.polling = false;
    }
  }
}

function clock(date) {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}
