// 本部タイムテーブルの状態管理（DOMに依存しない純粋な関数）。
// 操作単位はチーム対戦（docs/11 2026-12-04 決定）。
// 予定（JSONの配置）と実績（開始・終了時刻）、本部による配置変更を分けて持つ。

export const SLOT_MINUTES = 20;

export const PROGRESS = {
  notStarted: "notStarted",
  inProgress: "inProgress",
  finished: "finished",
};

export const PROGRESS_LABEL = {
  notStarted: "開始前",
  inProgress: "進行中",
  finished: "終了",
};

function list(value) {
  return Array.isArray(value) ? value : [];
}

/** JSONから参照用の索引を作る。 */
export function buildIndex(data) {
  const byId = rows => new Map(list(rows).map(row => [row.id, row]));
  return {
    data,
    fixtures: byId(data.fixtures),
    teams: byId(data.teams),
    leagues: byId(data.leagues),
    divisions: byId(data.divisions),
    stages: byId(data.stages),
    titles: byId(data.titles),
    courts: byId(data.courts),
    courtOrder: list(data.courts).map(court => court.id),
    divisionOrder: list(data.divisions).map(division => division.id),
  };
}

// 部の色（本部・参加者の画面で共通）。ユーザー指定の色相を、テーマに合わせて彩度を抑えた色
export const DIVISION_COLOR_BY_NAME = {
  "1部": "#f2a65a",
  "2部": "#5b8def",
  "3部": "#5fb98a",
  "4部": "#a98bdc",
};
export const DIVISION_COLORS = [
  "#5b8def",
  "#5fb98a",
  "#f2a65a",
  "#a98bdc",
  "#e8857a",
  "#7f8fd6",
  "#b59a86",
  "#e58bb0",
];

/** 部の色。名前が「1部」などに一致すればその色、ほかは部の並び順で色を回す */
export function divisionColor(index, divisionId) {
  const name = index.divisions.get(divisionId)?.name;
  if (name && DIVISION_COLOR_BY_NAME[name]) return DIVISION_COLOR_BY_NAME[name];
  const i = index.divisionOrder.indexOf(divisionId);
  return DIVISION_COLORS[(i < 0 ? 0 : i) % DIVISION_COLORS.length];
}

/** 部のIDを部の名前の昇順で（数字は数として比べる：1部→2部→10部）。画面で部を並べるときに使う */
export function sortedDivisionIds(index) {
  const name = id => index.divisions.get(id)?.name || "";
  return [...index.divisionOrder].sort((a, b) => name(a).localeCompare(name(b), "ja", { numeric: true }));
}

/** チームの部とリーグ（「1部 Aリーグ」）。リーグはJSONの配置枠から引く */
export function teamTag(index, team) {
  if (!team) return "";
  const division = index.divisions.get(team.divisionId)?.name || "";
  const slot = list(index.data.placementSlots).find(s => s.teamId === team.id);
  const league = slot ? index.leagues.get(slot.leagueId)?.name || "" : "";
  return [division, league].filter(Boolean).join(" ");
}

export function initialState(data) {
  return {
    tournamentId: data.tournament.id,
    version: 0,
    importedAt: null,
    fixtures: {},
    orders: {},
    orderSettings: null,
    players: {},
    resultSettings: null,
    rankDecisions: {},
    rankConfirmed: {},
    log: [],
  };
}

export function fixtureState(state, fixtureId) {
  return state.fixtures[fixtureId] || { progress: PROGRESS.notStarted };
}

/** 運営実績（開始・終了・配置変更・チームの差し替え・オーダー・選手の変更・印刷・結果・順位の判断）が1件でもあるか。再取り込みの可否判定に使う。 */
export function hasOperations(state) {
  if (Object.keys(state.rankDecisions || {}).length) return true;
  if (Object.keys(state.rankConfirmed || {}).length) return true;
  if (Object.values(state.orders || {}).some(byTeam => Object.keys(byTeam || {}).length)) return true;
  if (Object.keys(state.players || {}).length) return true;
  return Object.values(state.fixtures).some(fs => fs.progress !== PROGRESS.notStarted || fs.override || fs.teams || fs.print || fs.result);
}

export function fixtureLabel(fixture) {
  if (!fixture) return "（不明な対戦）";
  // displayName は「1部Aリーグ 1」のように番号を含む
  return fixture.displayName || fixture.displayNumber || "（名称なし）";
}

/** JSON上の配置。1コート連続配置でない場合は multiCourt を立てる。 */
export function basePlacement(fixture) {
  const assigned = list(fixture.matches).filter(m => m.courtId !== null && Number.isInteger(m.startMinute));
  if (!assigned.length) return null;
  const courts = [...new Set(assigned.map(m => m.courtId))];
  const start = Math.min(...assigned.map(m => m.startMinute));
  const end = Math.max(...assigned.map(m => m.endMinute));
  return { courtId: courts[0], startMinute: start, endMinute: end, multiCourt: courts.length > 1 };
}

/** 本部の配置変更を反映した配置。 */
export function effectivePlacement(fixture, fs) {
  const base = basePlacement(fixture);
  if (fs && fs.override) {
    const duration = base ? base.endMinute - base.startMinute : expectedDuration(fixture);
    return {
      courtId: fs.override.courtId,
      startMinute: fs.override.startMinute,
      endMinute: fs.override.startMinute + duration,
      multiCourt: false,
      moved: true,
    };
  }
  return base ? { ...base, moved: false } : null;
}

function expectedDuration(fixture) {
  const rules = fixture.simulationRules;
  if (rules && rules.matchCount && rules.minutesPerMatch) return rules.matchCount * rules.minutesPerMatch;
  return list(fixture.matches).length * SLOT_MINUTES || SLOT_MINUTES * 3;
}

export function participantLabel(index, participant) {
  if (!participant) return "—";
  switch (participant.type) {
    case "team":
      return index.teams.get(participant.teamId)?.name ?? "（不明なチーム）";
    case "leagueRank":
      return `${index.leagues.get(participant.leagueId)?.name ?? "リーグ"} ${participant.rank}位`;
    case "fixtureOutcome": {
      const ref = index.fixtures.get(participant.fixtureId);
      const which = participant.outcome === "loser" ? "敗者" : "勝者";
      return `${ref ? ref.displayNumber || ref.displayName : "対戦"}の${which}`;
    }
    case "undecided":
      return "本部決定";
    default:
      return "—";
  }
}

/** 本部の差し替え（fs.teams：枠の番号 → チームID）を反映した出場枠 */
export function participantsOf(fixture, fs) {
  const parts = list(fixture && fixture.participants);
  const teams = fs && fs.teams;
  if (!teams) return parts;
  return parts.map((p, i) => (teams[i] ? { type: "team", teamId: teams[i] } : p));
}

/** 確定しているチームのID。fs を渡すと本部の差し替えを反映する */
export function fixedTeamIds(fixture, fs) {
  return participantsOf(fixture, fs).filter(p => p.type === "team" && p.teamId).map(p => p.teamId);
}

function teamsOf(state, fixture) {
  return fixedTeamIds(fixture, fixtureState(state, fixture.id));
}

function overlaps(a, b) {
  return a.startMinute < b.endMinute && b.startMinute < a.endMinute;
}

function clone(state) {
  return JSON.parse(JSON.stringify(state));
}

function commit(state, op, ids, detail, now) {
  const next = state;
  next.version += 1;
  next.log.push({ at: now, op, ids, detail: detail || null, version: next.version });
  if (next.log.length > 2000) next.log.splice(0, next.log.length - 2000);
  return next;
}

/**
 * 試合開始（複数可）。
 * - 開始前のものだけ。
 * - 物理コートが進行中の対戦と重なる場合は開始不可（エラー）。
 * - 確定チームが別の進行中対戦に出ている、前提対戦が未終了の場合は警告（force で続行）。
 */
export function applyStart(index, state, ids, now, options = {}) {
  const errors = [];
  const warnings = [];
  const selected = ids.map(id => index.fixtures.get(id)).filter(Boolean);
  const selectedIds = new Set(selected.map(f => f.id));
  const busyCourts = new Map();
  const busyTeams = new Map();
  for (const [id, fs] of Object.entries(state.fixtures)) {
    if (fs.progress !== PROGRESS.inProgress || selectedIds.has(id)) continue;
    const f = index.fixtures.get(id);
    if (!f) continue;
    const p = effectivePlacement(f, fs);
    if (p) busyCourts.set(p.courtId, f);
    for (const t of fixedTeamIds(f, fs)) busyTeams.set(t, f);
  }
  const plannedCourts = new Map();
  const plannedTeams = new Map();
  for (const f of selected) {
    const fs = fixtureState(state, f.id);
    const label = fixtureLabel(f);
    if (fs.progress !== PROGRESS.notStarted) {
      errors.push(`「${label}」は${PROGRESS_LABEL[fs.progress]}のため開始できません。`);
      continue;
    }
    const p = effectivePlacement(f, fs);
    if (!p) {
      errors.push(`「${label}」はコートが未配置のため開始できません。`);
      continue;
    }
    const courtName = index.courts.get(p.courtId)?.name ?? p.courtId;
    if (busyCourts.has(p.courtId)) {
      errors.push(`${courtName}コートは「${fixtureLabel(busyCourts.get(p.courtId))}」が進行中のため、「${label}」を開始できません。`);
    } else if (plannedCourts.has(p.courtId)) {
      errors.push(`${courtName}コートで「${fixtureLabel(plannedCourts.get(p.courtId))}」と「${label}」を同時に開始しようとしています。`);
    }
    plannedCourts.set(p.courtId, f);
    for (const t of fixedTeamIds(f, fs)) {
      const teamName = index.teams.get(t)?.name ?? t;
      const other = busyTeams.get(t) || plannedTeams.get(t);
      if (other) warnings.push(`「${teamName}」は「${fixtureLabel(other)}」にも出場しています（「${label}」）。`);
      plannedTeams.set(t, f);
    }
    for (const dep of list(f.dependsOnFixtureIds)) {
      if (fixtureState(state, dep).progress !== PROGRESS.finished) {
        warnings.push(`「${label}」の前提対戦「${fixtureLabel(index.fixtures.get(dep))}」が終了していません。`);
      }
    }
    // オーダー未提出は警告（docs/04。開始は妨げない）。オーダーの設定を保存した大会だけ（使っていない大会で毎回出さない）
    if (state.orderSettings) {
      for (const t of fixedTeamIds(f, fs)) {
        const byTeam = state.orders && state.orders[f.id];
        if (!(byTeam && byTeam[t])) warnings.push(`「${label}」の${index.teams.get(t)?.name ?? t}のオーダーが未提出です。`);
      }
    }
  }
  if (!selected.length) errors.push("対戦が選択されていません。");
  if (errors.length) return { ok: false, errors, warnings };
  if (warnings.length && !options.force) return { ok: false, needsConfirm: true, errors, warnings };
  const next = clone(state);
  for (const f of selected) {
    next.fixtures[f.id] = { ...fixtureState(next, f.id), progress: PROGRESS.inProgress, actualStart: now };
  }
  return { ok: true, state: commit(next, "start", selected.map(f => f.id), warnings.length ? { warnings } : null, now), warnings };
}

/** 終了（複数可）。進行中のものだけ。結果の保存とは独立。 */
export function applyEnd(index, state, ids, now) {
  const errors = [];
  const selected = ids.map(id => index.fixtures.get(id)).filter(Boolean);
  for (const f of selected) {
    const fs = fixtureState(state, f.id);
    if (fs.progress !== PROGRESS.inProgress) {
      errors.push(`「${fixtureLabel(f)}」は${PROGRESS_LABEL[fs.progress]}のため終了にできません。`);
    }
  }
  if (!selected.length) errors.push("対戦が選択されていません。");
  if (errors.length) return { ok: false, errors, warnings: [] };
  const next = clone(state);
  for (const f of selected) {
    next.fixtures[f.id] = { ...fixtureState(next, f.id), progress: PROGRESS.finished, actualEnd: now };
  }
  return { ok: true, state: commit(next, "end", selected.map(f => f.id), null, now), warnings: [] };
}

/** 取消（1件）。進行中→開始前、終了→進行中 に1段階戻す。 */
export function applyUndo(index, state, id, now) {
  const f = index.fixtures.get(id);
  if (!f) return { ok: false, errors: ["対戦が見つかりません。"], warnings: [] };
  const fs = fixtureState(state, id);
  const next = clone(state);
  if (fs.progress === PROGRESS.inProgress) {
    // 戻した先でコートが別の進行中対戦と重なることはない（開始前に戻すだけ）
    const { actualStart, ...rest } = fs;
    next.fixtures[id] = { ...rest, progress: PROGRESS.notStarted };
    return { ok: true, state: commit(next, "undoStart", [id], { actualStart }, now), warnings: [] };
  }
  if (fs.progress === PROGRESS.finished) {
    const p = effectivePlacement(f, fs);
    const clash = p && Object.entries(state.fixtures).find(([otherId, ofs]) => {
      if (otherId === id || ofs.progress !== PROGRESS.inProgress) return false;
      const op = effectivePlacement(index.fixtures.get(otherId), ofs);
      return op && op.courtId === p.courtId;
    });
    if (clash) {
      return { ok: false, errors: [`同じコートで「${fixtureLabel(index.fixtures.get(clash[0]))}」が進行中のため、「${fixtureLabel(f)}」を進行中に戻せません。`], warnings: [] };
    }
    const { actualEnd, ...rest } = fs;
    next.fixtures[id] = { ...rest, progress: PROGRESS.inProgress };
    return { ok: true, state: commit(next, "undoEnd", [id], { actualEnd }, now), warnings: [] };
  }
  return { ok: false, errors: [`「${fixtureLabel(f)}」は開始前のため取り消す操作がありません。`], warnings: [] };
}

/**
 * コート・時間の変更（1件、開始前のみ）。対象の対戦だけを動かし、他の対戦は自動で動かさない。
 * - 移動先で、終了していない他の対戦と物理コートの時間が重なる場合は不可。
 * - 確定チームの時間重複は警告（force で続行）。
 */
export function applyMove(index, state, id, target, now, options = {}) {
  const f = index.fixtures.get(id);
  if (!f) return { ok: false, errors: ["対戦が見つかりません。"], warnings: [] };
  const label = fixtureLabel(f);
  const fs = fixtureState(state, id);
  if (fs.progress !== PROGRESS.notStarted) {
    return { ok: false, errors: [`「${label}」は${PROGRESS_LABEL[fs.progress]}のためコート・時間を変更できません。`], warnings: [] };
  }
  if (!index.courts.has(target.courtId)) return { ok: false, errors: ["移動先のコートが正しくありません。"], warnings: [] };
  if (!Number.isInteger(target.startMinute) || target.startMinute < 0 || target.startMinute > 2880) {
    return { ok: false, errors: ["移動先の時刻が正しくありません。"], warnings: [] };
  }
  const moved = effectivePlacement(f, { override: { courtId: target.courtId, startMinute: target.startMinute } });
  const errors = [];
  const warnings = [];
  const teams = new Set(fixedTeamIds(f, fs));
  for (const other of index.fixtures.values()) {
    if (other.id === id) continue;
    const ofs = fixtureState(state, other.id);
    if (ofs.progress === PROGRESS.finished) continue;
    const op = effectivePlacement(other, ofs);
    if (!op || !overlaps(op, moved)) continue;
    if (op.courtId === moved.courtId) {
      errors.push(`移動先の${index.courts.get(op.courtId)?.name ?? op.courtId}コートは「${fixtureLabel(other)}」と時間が重なります。`);
    }
    for (const t of fixedTeamIds(other, ofs)) {
      if (teams.has(t)) warnings.push(`「${index.teams.get(t)?.name ?? t}」が「${fixtureLabel(other)}」と時間重複します。`);
    }
  }
  if (errors.length) return { ok: false, errors, warnings };
  if (warnings.length && !options.force) return { ok: false, needsConfirm: true, errors, warnings };
  const base = basePlacement(f);
  const next = clone(state);
  const nfs = { ...fixtureState(next, id) };
  const from = effectivePlacement(f, fs);
  if (base && !base.multiCourt && base.courtId === target.courtId && base.startMinute === target.startMinute) {
    delete nfs.override;
  } else {
    nfs.override = { courtId: target.courtId, startMinute: target.startMinute };
  }
  next.fixtures[id] = nfs;
  return {
    ok: true,
    state: commit(next, "move", [id], { from: from && { courtId: from.courtId, startMinute: from.startMinute }, to: target }, now),
    warnings,
  };
}

/** 配置を本部の変更として持たせる。JSONの配置と同じなら変更を消す。 */
function withPlacement(fixture, fs, target) {
  const base = basePlacement(fixture);
  const nfs = { ...fs };
  if (base && !base.multiCourt && base.courtId === target.courtId && base.startMinute === target.startMinute) {
    delete nfs.override;
  } else {
    nfs.override = { courtId: target.courtId, startMinute: target.startMinute };
  }
  return nfs;
}

/**
 * 複数の対戦を同時に新しい配置へ動かしたときの検証。
 * moves: [{ fixture, placement }]（placement は動かした後の配置）
 * - 動かす対戦どうし、および終了していない他の対戦と、物理コートの時間が重なる場合はエラー。
 * - 確定チームの時間重複は警告。
 * verb は文頭の言い回し（例：「入れ替えると」）。
 */
function checkPlacements(index, state, moves, verb) {
  const errors = [];
  const warnings = [];
  const movingIds = new Set(moves.map(m => m.fixture.id));
  const courtName = id => index.courts.get(id)?.name ?? id;
  const teamName = id => index.teams.get(id)?.name ?? id;
  const compare = (f, p, other, op) => {
    if (!overlaps(p, op)) return;
    if (p.courtId === op.courtId) {
      errors.push(`${verb}「${fixtureLabel(f)}」が${courtName(p.courtId)}コートで「${fixtureLabel(other)}」と時間が重なります。`);
    }
    const teams = new Set(teamsOf(state, f));
    for (const t of teamsOf(state, other)) {
      if (teams.has(t)) warnings.push(`「${teamName(t)}」が「${fixtureLabel(f)}」と「${fixtureLabel(other)}」で時間重複します。`);
    }
  };
  // 動かす対戦どうし
  for (let i = 0; i < moves.length; i++) {
    for (let j = i + 1; j < moves.length; j++) {
      compare(moves[i].fixture, moves[i].placement, moves[j].fixture, moves[j].placement);
    }
  }
  // 動かさない対戦
  for (const { fixture, placement } of moves) {
    for (const other of index.fixtures.values()) {
      if (movingIds.has(other.id)) continue;
      const ofs = fixtureState(state, other.id);
      if (ofs.progress === PROGRESS.finished) continue;
      const op = effectivePlacement(other, ofs);
      if (op) compare(fixture, placement, other, op);
    }
  }
  return { errors, warnings };
}

/** 複数対戦の配置変更の前提（開始前・配置済み・1コート）を確かめ、今の配置を返す。 */
function currentPlacements(state, fixtures, action) {
  const errors = [];
  const placements = fixtures.map(f => {
    const label = fixtureLabel(f);
    const fs = fixtureState(state, f.id);
    const p = effectivePlacement(f, fs);
    if (fs.progress !== PROGRESS.notStarted) {
      errors.push(`「${label}」は${PROGRESS_LABEL[fs.progress]}のため${action}できません。`);
    } else if (!p) {
      errors.push(`「${label}」はコートが未配置のため${action}できません。`);
    } else if (p.multiCourt) {
      errors.push(`「${label}」は複数のコートにまたがるため${action}できません。`);
    }
    return p;
  });
  return { errors, placements };
}

function commitPlacements(state, fixtures, targets, op, detail, warnings, now, options) {
  if (warnings.length && !options.force) return { ok: false, needsConfirm: true, errors: [], warnings };
  const next = clone(state);
  fixtures.forEach((f, i) => {
    next.fixtures[f.id] = withPlacement(f, fixtureState(next, f.id), targets[i]);
  });
  if (warnings.length) detail.warnings = warnings;
  return { ok: true, state: commit(next, op, fixtures.map(f => f.id), detail, now), warnings };
}

/**
 * 入れ替え（2件、どちらも開始前）。2件のコートと開始時刻を交換し、他の対戦は自動で動かさない
 * （docs/11 2026-12-05 決定）。
 * - 複数コートにまたがる対戦、未配置の対戦は不可。
 * - 所要時間が違う場合などで、入れ替え後に終了していない他の対戦と物理コートの時間が重なる場合は不可。
 * - 確定チームの時間重複は警告（force で続行）。
 */
export function applySwap(index, state, ids, now, options = {}) {
  const fixtures = ids.map(id => index.fixtures.get(id)).filter(Boolean);
  if (fixtures.length !== 2 || fixtures[0].id === fixtures[1].id) {
    return { ok: false, errors: ["入れ替えは対戦を2件選んで行います。"], warnings: [] };
  }
  const { errors: preErrors, placements: from } = currentPlacements(state, fixtures, "入れ替え");
  if (preErrors.length) return { ok: false, errors: preErrors, warnings: [] };
  const targets = [
    { courtId: from[1].courtId, startMinute: from[1].startMinute },
    { courtId: from[0].courtId, startMinute: from[0].startMinute },
  ];
  const moves = fixtures.map((f, i) => ({ fixture: f, placement: effectivePlacement(f, { override: targets[i] }) }));
  const { errors, warnings } = checkPlacements(index, state, moves, "入れ替えると");
  if (errors.length) return { ok: false, errors, warnings };
  const detail = { from: from.map(p => ({ courtId: p.courtId, startMinute: p.startMinute })) };
  return commitPlacements(state, fixtures, targets, "swap", detail, warnings, now, options);
}

/**
 * まとめて時間をずらす（複数可、すべて開始前）。コートは変えず、開始時刻を deltaMinutes だけ動かす
 * （docs/04「複数選択で時間移動」）。選んだ対戦だけを動かし、他の対戦は自動で動かさない。
 * - 動かした後に、終了していない他の対戦と物理コートの時間が重なる場合は不可。
 * - 確定チームの時間重複は警告（force で続行）。
 */
export function applyShift(index, state, ids, deltaMinutes, now, options = {}) {
  const fixtures = [...new Set(ids)].map(id => index.fixtures.get(id)).filter(Boolean);
  if (!fixtures.length) return { ok: false, errors: ["対戦が選択されていません。"], warnings: [] };
  if (!Number.isInteger(deltaMinutes) || deltaMinutes === 0) {
    return { ok: false, errors: ["ずらす時間が正しくありません。"], warnings: [] };
  }
  const { errors: preErrors, placements: from } = currentPlacements(state, fixtures, "時間を変更");
  if (preErrors.length) return { ok: false, errors: preErrors, warnings: [] };
  const targets = from.map(p => ({ courtId: p.courtId, startMinute: p.startMinute + deltaMinutes }));
  if (targets.some(t => t.startMinute < 0 || t.startMinute > 2880)) {
    return { ok: false, errors: ["ずらした後の時刻が一日の範囲を超えます。"], warnings: [] };
  }
  const moves = fixtures.map((f, i) => ({ fixture: f, placement: effectivePlacement(f, { override: targets[i] }) }));
  const { errors, warnings } = checkPlacements(index, state, moves, "ずらすと");
  if (errors.length) return { ok: false, errors, warnings };
  return commitPlacements(state, fixtures, targets, "shift", { deltaMinutes }, warnings, now, options);
}

/** 開催日0時からの分数（端末の時刻で計算）。開催日と違う日なら日をまたいだ分も含む。 */
function minuteOfEventDay(index, iso) {
  const eventDate = index.data.tournament && index.data.tournament.eventDate;
  const at = new Date(iso);
  if (!eventDate || Number.isNaN(at.getTime())) return null;
  const [y, m, d] = String(eventDate).split("-").map(Number);
  const dayStart = new Date(y, m - 1, d, 0, 0, 0, 0);
  return Math.round((at - dayStart) / 60000);
}

// 見込みを出す最小のずれ。本部（タイムテーブルの説明）は5分、参加者の画面は30分（docs/11）
export const ESTIMATE_MIN_OFFSET = 5;
export const ESTIMATE_MIN_OFFSET_PUBLIC = 30;
const ESTIMATE_MAX_OFFSET = 240;

/**
 * 見込み時刻（docs/11 2026-12-05 決定）。予定は変えずに、コートの進み具合から開始の見込みを出す。
 * ずれ＝同じコートで実際に始まった対戦のうち予定が最も遅いものの「実際の開始−予定の開始」。
 * 対象はその対戦より予定が後の開始前の対戦。ずれが minOffset 分未満、または4時間を超える（日付違いの記録など）ときは null。
 * 戻り値：{ startMinute（5分単位に丸め）, offsetMinutes（負＝早い、正＝遅れ）}
 */
export function estimatedStart(index, state, fixtureId, minOffset = ESTIMATE_MIN_OFFSET) {
  const f = index.fixtures.get(fixtureId);
  if (!f) return null;
  const fs = fixtureState(state, fixtureId);
  if (fs.progress !== PROGRESS.notStarted) return null;
  const p = effectivePlacement(f, fs);
  if (!p) return null;
  let ref = null;
  for (const other of index.fixtures.values()) {
    if (other.id === fixtureId) continue;
    const ofs = fixtureState(state, other.id);
    if (ofs.progress === PROGRESS.notStarted || !ofs.actualStart) continue;
    const op = effectivePlacement(other, ofs);
    if (!op || op.courtId !== p.courtId || op.startMinute >= p.startMinute) continue;
    if (!ref || op.startMinute > ref.placement.startMinute) ref = { placement: op, fs: ofs };
  }
  if (!ref) return null;
  const actual = minuteOfEventDay(index, ref.fs.actualStart);
  if (actual === null) return null;
  const offset = actual - ref.placement.startMinute;
  if (Math.abs(offset) < minOffset || Math.abs(offset) > ESTIMATE_MAX_OFFSET) return null;
  return { startMinute: Math.round((p.startMinute + offset) / 5) * 5, offsetMinutes: offset };
}

// ---------------------------------------------------------------------------
// オーダー（docs/05、docs/11 2026-12-05 決定）
// ---------------------------------------------------------------------------

export const GENDER_RULE = {
  any: "any",
  male: "male",
  female: "female",
  mixed: "mixed",
};

export const GENDER_RULE_LABEL = {
  any: "条件なし",
  male: "男子",
  female: "女子",
  mixed: "混合",
};

export const ORDER_STATUS = {
  web: "web",
  proxy: "proxy",
  paper: "paper",
};

export const ORDER_STATUS_LABEL = {
  none: "未提出",
  web: "Web提出",
  proxy: "代理入力",
  paper: "紙受領（未入力）",
};

/** 大会データから作るオーダー設定の初期値。大会ごとに本部の設定で変える。 */
export function defaultOrderSettings(data) {
  const base = data && data.rules && data.rules.base;
  const count = base && Number.isInteger(base.matchCount) && base.matchCount > 0 ? base.matchCount : 3;
  return {
    matches: Array.from({ length: count }, (_, i) => ({ name: `D${i + 1}`, gender: GENDER_RULE.any })),
    // 段階（オープン戦など）・対戦ごとに試合の決め方を変える場合（なければ matches を使う）
    stageMatches: {},
    fixtureMatches: {},
    seniorMaleAsFemaleAge: null,
    maxMatchesPerPlayer: 2,
    maxMultiMatchPlayers: 1,
    deadline: { type: "none", minutesBefore: 30, time: null },
    accessCode: false,
  };
}

/** 試合の名前と性別の条件（「D1（混合）」、条件なしは名前だけ） */
export function matchLabel(m) {
  return m.gender === GENDER_RULE.any ? m.name : `${m.name}（${GENDER_RULE_LABEL[m.gender]}）`;
}

export function orderSettingsOf(index, state) {
  return (state && state.orderSettings) || defaultOrderSettings(index.data);
}

/**
 * その対戦の試合の決め方（名前と性別の条件の並び）。対戦ごとの指定 → 段階ごとの指定 → 大会の基本 の順に使う。
 * オープン戦など、混合でない対戦や試合数の違う対戦に対応するため（docs/11 2026-12-05）。
 */
export function orderMatchesFor(index, state, fixtureId) {
  const settings = orderSettingsOf(index, state);
  const f = index.fixtures.get(fixtureId);
  const byFixture = settings.fixtureMatches && settings.fixtureMatches[fixtureId];
  if (Array.isArray(byFixture) && byFixture.length) return byFixture;
  const byStage = f && settings.stageMatches && settings.stageMatches[f.stageId];
  if (Array.isArray(byStage) && byStage.length) return byStage;
  return settings.matches;
}

function checkMatchList(matches, where, errors) {
  if (!Array.isArray(matches) || !matches.length || matches.length > 9) {
    errors.push(`${where}の試合の数は1〜9にしてください。`);
    return;
  }
  matches.forEach((m, i) => {
    if (!m || typeof m.name !== "string" || !m.name.trim()) errors.push(`${where}の${i + 1}試合目の名前を入れてください。`);
    if (!m || !GENDER_RULE[m.gender]) errors.push(`${where}の${i + 1}試合目の性別の条件が正しくありません。`);
  });
}

/** 設定の形を確かめる。正しくなければエラーの文の配列を返す。 */
export function checkOrderSettings(settings) {
  const errors = [];
  if (!settings) return ["設定がありません。"];
  checkMatchList(settings.matches, "基本", errors);
  for (const [key, label] of [["stageMatches", "段階"], ["fixtureMatches", "対戦"]]) {
    const map = settings[key];
    if (map === undefined) continue;
    if (!map || typeof map !== "object" || Array.isArray(map)) {
      errors.push(`${label}ごとの試合の指定が正しくありません。`);
      continue;
    }
    for (const [id, matches] of Object.entries(map)) checkMatchList(matches, `${label}「${id}」`, errors);
  }
  const age = settings.seniorMaleAsFemaleAge;
  if (age !== null && !(Number.isInteger(age) && age > 0 && age < 130)) errors.push("女性の枠に入れる男性の年齢が正しくありません。");
  if (!(Number.isInteger(settings.maxMatchesPerPlayer) && settings.maxMatchesPerPlayer >= 1)) errors.push("1人が出られる試合数は1以上にしてください。");
  if (!(Number.isInteger(settings.maxMultiMatchPlayers) && settings.maxMultiMatchPlayers >= 0)) errors.push("2試合以上に出てよい人数は0以上にしてください。");
  const d = settings.deadline || {};
  if (["none", "beforeStart", "fixed"].indexOf(d.type) < 0) errors.push("提出期限の種類が正しくありません。");
  if (d.type === "beforeStart" && !(Number.isInteger(d.minutesBefore) && d.minutesBefore >= 0 && d.minutesBefore <= 600)) {
    errors.push("提出期限（開始の何分前）が正しくありません。");
  }
  if (d.type === "fixed" && !(Number.isInteger(d.time) && d.time >= 0 && d.time < 2880)) errors.push("提出期限の時刻が正しくありません。");
  return errors;
}

/** 全選手（大会データに本部の追加・変更を重ねたもの。欠場した選手も含む） */
export function allPlayers(index, state) {
  const changes = (state && state.players) || {};
  const out = list(index.data.players).map(p => changes[p.id] || p);
  const known = new Set(out.map(p => p.id));
  for (const p of Object.values(changes)) if (!known.has(p.id)) out.push(p);
  return out;
}

/** 選手1人（欠場した選手も含む。オーダーの名前の表示に使う） */
export function playerOf(index, state, playerId) {
  const changed = state && state.players && state.players[playerId];
  return changed || list(index.data.players).find(p => p.id === playerId) || null;
}

/** チームの登録選手（欠場した選手は除く）。登録順 */
export function teamPlayers(index, state, teamId) {
  return allPlayers(index, state)
    .filter(p => p.teamId === teamId && !p.removed)
    .sort((a, b) => (a.registrationOrder || 0) - (b.registrationOrder || 0));
}

function canPlayMale(p) {
  return p.gender === "male";
}

/** N歳以上の男性は、男性の枠にも女性の枠にも入れる（docs/11） */
function canPlayFemale(p, settings) {
  if (p.gender === "female") return true;
  if (p.gender !== "male") return false;
  if (p.asFemale === true) return true; // 参加者向けのデータ（publicData）には年齢がない
  const age = settings.seniorMaleAsFemaleAge;
  return age !== null && age !== undefined && Number.isInteger(p.age) && p.age >= age;
}

/**
 * 参加者の画面に渡す大会データ。選手の年齢と運営向けの項目を外し、女性の枠に入れるか（asFemale）だけを残す。
 * state を渡すと本部の選手の追加・変更を重ねる（欠場した選手は removed を付けて残す。提出済みオーダーの名前の表示用）。
 */
export function publicData(data, settings, state) {
  const keep = [
    "schemaVersion",
    "divisions",
    "leagues",
    "titles",
    "stages",
    "courts",
    "teams",
    "placementSlots",
    "rules",
    "fixtures",
  ];
  const out = {};
  for (const k of keep) if (data[k] !== undefined) out[k] = data[k];
  const t = data.tournament || {};
  out.tournament = { id: t.id, name: t.name, eventDate: t.eventDate, startMinute: t.startMinute };
  out.players = allPlayers(buildIndex(data), state).map(p => {
    const q = { id: p.id, teamId: p.teamId, name: p.name, registrationOrder: p.registrationOrder };
    if (p.gender) q.gender = p.gender;
    if (p.removed) q.removed = true;
    if (canPlayFemale(p, settings) && p.gender === "male") q.asFemale = true;
    return q;
  });
  return out;
}

/** 1試合の2人が性別の条件に合うか。合わなければ理由の文を返す。 */
function genderProblem(rule, a, b, settings) {
  if (rule === GENDER_RULE.any) return null;
  const missing = [a, b].filter(p => p.gender !== "male" && p.gender !== "female");
  if (missing.length) return `${missing.map(p => p.name).join("・")}の性別が登録されていません`;
  const seniorNote = settings.seniorMaleAsFemaleAge !== null && settings.seniorMaleAsFemaleAge !== undefined ? `${settings.seniorMaleAsFemaleAge}歳以上の男性は女性の枠にも入れます` : "";
  if (rule === GENDER_RULE.male) return canPlayMale(a) && canPlayMale(b) ? null : "男子の試合です";
  if (rule === GENDER_RULE.female) return canPlayFemale(a, settings) && canPlayFemale(b, settings) ? null : `女子の試合です${seniorNote ? `（${seniorNote}）` : ""}`;
  const ok = (canPlayMale(a) && canPlayFemale(b, settings)) || (canPlayMale(b) && canPlayFemale(a, settings));
  return ok ? null : `混合の試合です（男性1人と女性1人${seniorNote ? `。${seniorNote}` : ""}）`;
}

/**
 * オーダーの中身を確かめる。pairs は試合ごとの選手IDの組 [[id, id], ...]。
 * errors：形の誤り（どの場合も保存しない）、rules：大会の決まりに合わない点（参加者は不可、本部は確認のうえ可）。
 */
export function validateOrder(index, state, fixtureId, teamId, pairs) {
  const settings = orderSettingsOf(index, state);
  const matches = orderMatchesFor(index, state, fixtureId);
  const errors = [];
  const rules = [];
  const players = new Map(teamPlayers(index, state, teamId).map(p => [p.id, p]));
  if (!Array.isArray(pairs) || pairs.length !== matches.length) {
    return { errors: [`${matches.length}試合分の選手を選んでください。`], rules };
  }
  const count = new Map();
  pairs.forEach((pair, i) => {
    const name = matches[i].name;
    if (!Array.isArray(pair) || pair.length !== 2 || !pair[0] || !pair[1]) {
      errors.push(`${name}の選手を2人選んでください。`);
      return;
    }
    if (pair[0] === pair[1]) {
      errors.push(`${name}で同じ選手が2回選ばれています。`);
      return;
    }
    const ps = pair.map(id => players.get(id));
    if (ps.some(p => !p)) {
      errors.push(`${name}にこのチームの登録選手ではない人が入っています。`);
      return;
    }
    const problem = genderProblem(matches[i].gender, ps[0], ps[1], settings);
    if (problem) rules.push(`${name}：${problem}。`);
    pair.forEach(id => count.set(id, (count.get(id) || 0) + 1));
  });
  if (errors.length) return { errors, rules };
  for (const [id, n] of count) {
    if (n > settings.maxMatchesPerPlayer) rules.push(`${players.get(id).name}が${n}試合に入っています（1人${settings.maxMatchesPerPlayer}試合まで）。`);
  }
  const multi = [...count].filter(([, n]) => n >= 2).map(([id]) => players.get(id).name);
  if (multi.length > settings.maxMultiMatchPlayers) {
    rules.push(settings.maxMultiMatchPlayers === 0
      ? `同じ選手が2試合以上に出ることはできません（${multi.join("・")}）。`
      : `2試合以上に出られるのは${settings.maxMultiMatchPlayers}人までです（${multi.join("・")}）。`);
  }
  return { errors, rules };
}

export function orderOf(state, fixtureId, teamId) {
  const byTeam = state.orders && state.orders[fixtureId];
  return (byTeam && byTeam[teamId]) || null;
}

/** 提出期限（開催日0時からの分）。期限なし・開始未定なら null。 */
export function orderDeadlineMinute(index, state, fixtureId) {
  const d = orderSettingsOf(index, state).deadline || { type: "none" };
  if (d.type === "fixed") return d.time;
  if (d.type !== "beforeStart") return null;
  const f = index.fixtures.get(fixtureId);
  const p = f && effectivePlacement(f, fixtureState(state, fixtureId));
  return p ? p.startMinute - d.minutesBefore : null;
}

function orderTarget(index, state, fixtureId, teamId) {
  const f = index.fixtures.get(fixtureId);
  if (!f) return { error: "対戦が見つかりません。" };
  const team = index.teams.get(teamId);
  if (!team || teamsOf(state, f).indexOf(teamId) < 0) return { error: `「${fixtureLabel(f)}」に出場するチームではありません。` };
  return { fixture: f, team };
}

function putOrder(state, fixtureId, teamId, order) {
  const next = clone(state);
  if (!next.orders) next.orders = {};
  if (!next.orders[fixtureId]) next.orders[fixtureId] = {};
  if (order) next.orders[fixtureId][teamId] = order;
  else {
    delete next.orders[fixtureId][teamId];
    if (!Object.keys(next.orders[fixtureId]).length) delete next.orders[fixtureId];
  }
  return next;
}

/**
 * 参加者の提出（1対戦につき自チーム1回だけ。再提出・上書きはできない）。
 * 決まりに合わない場合・期限後・開始後は受け付けない。
 */
export function applyOrderSubmit(index, state, op, now) {
  const { fixture, team, error } = orderTarget(index, state, op.fixtureId, op.teamId);
  if (error) return { ok: false, errors: [error], warnings: [] };
  const label = fixtureLabel(fixture);
  const current = orderOf(state, fixture.id, team.id);
  if (current) {
    const how = current.status === ORDER_STATUS.paper ? "紙で受け取り済み" : "提出済み";
    return { ok: false, errors: [`「${label}」の${team.name}のオーダーは${how}です。直す場合は本部に申し出てください。`], warnings: [] };
  }
  if (fixtureState(state, fixture.id).progress !== PROGRESS.notStarted) {
    return { ok: false, errors: [`「${label}」は開始しているため、提出できません。本部に申し出てください。`], warnings: [] };
  }
  const deadline = orderDeadlineMinute(index, state, fixture.id);
  const nowMinute = minuteOfEventDay(index, now);
  if (deadline !== null && nowMinute !== null && nowMinute > deadline) {
    return { ok: false, errors: [`「${label}」の提出期限を過ぎています。本部に申し出てください。`], warnings: [] };
  }
  const { errors, rules } = validateOrder(index, state, fixture.id, team.id, op.pairs);
  if (errors.length || rules.length) return { ok: false, errors: [...errors, ...rules], warnings: [] };
  const order = { status: ORDER_STATUS.web, pairs: op.pairs.map(p => [String(p[0]), String(p[1])]), at: now };
  const next = putOrder(state, fixture.id, team.id, order);
  return { ok: true, state: commit(next, "orderSubmit", [fixture.id], { teamId: team.id, pairs: order.pairs }, now), warnings: [] };
}

/**
 * 本部の代理入力・修正（期限後・開始後も可）。大会の決まりに合わない点は警告（force で保存）。
 * 前の中身は履歴（log の detail.before）に残す。
 */
export function applyOrderSet(index, state, op, now, options = {}) {
  const { fixture, team, error } = orderTarget(index, state, op.fixtureId, op.teamId);
  if (error) return { ok: false, errors: [error], warnings: [] };
  const { errors, rules } = validateOrder(index, state, fixture.id, team.id, op.pairs);
  if (errors.length) return { ok: false, errors, warnings: rules };
  if (rules.length && !options.force) return { ok: false, needsConfirm: true, errors: [], warnings: rules };
  const before = orderOf(state, fixture.id, team.id);
  const order = { status: ORDER_STATUS.proxy, pairs: op.pairs.map(p => [String(p[0]), String(p[1])]), at: now };
  if (before && before.status === ORDER_STATUS.web) order.webAt = before.at;
  const next = putOrder(state, fixture.id, team.id, order);
  const detail = { teamId: team.id, pairs: order.pairs, before: before || null };
  if (rules.length) detail.warnings = rules;
  return { ok: true, state: commit(next, "orderSet", [fixture.id], detail, now), warnings: rules };
}

/** 紙のオーダーを受け取った（中身はまだ入れない）。提出済みの場合は不可。 */
export function applyOrderPaper(index, state, op, now) {
  const { fixture, team, error } = orderTarget(index, state, op.fixtureId, op.teamId);
  if (error) return { ok: false, errors: [error], warnings: [] };
  if (orderOf(state, fixture.id, team.id)) {
    return { ok: false, errors: [`「${fixtureLabel(fixture)}」の${team.name}のオーダーはすでにあります。`], warnings: [] };
  }
  const next = putOrder(state, fixture.id, team.id, { status: ORDER_STATUS.paper, pairs: null, at: now });
  return { ok: true, state: commit(next, "orderPaper", [fixture.id], { teamId: team.id }, now), warnings: [] };
}

/** 本部によるオーダーの取り消し（未提出に戻す）。中身は履歴に残す。 */
export function applyOrderClear(index, state, op, now) {
  const { fixture, team, error } = orderTarget(index, state, op.fixtureId, op.teamId);
  if (error) return { ok: false, errors: [error], warnings: [] };
  const before = orderOf(state, fixture.id, team.id);
  if (!before) return { ok: false, errors: [`「${fixtureLabel(fixture)}」の${team.name}のオーダーはありません。`], warnings: [] };
  const next = putOrder(state, fixture.id, team.id, null);
  return { ok: true, state: commit(next, "orderClear", [fixture.id], { teamId: team.id, before }, now), warnings: [] };
}

export function applyOrderSettings(index, state, op, now) {
  const settings = op.settings;
  const errors = checkOrderSettings(settings);
  if (errors.length) return { ok: false, errors, warnings: [] };
  const next = clone(state);
  next.orderSettings = JSON.parse(JSON.stringify(settings));
  return { ok: true, state: commit(next, "orderSettings", [], null, now), warnings: [] };
}

// ---------------------------------------------------------------------------
// 選手の追加・変更（docs/05：IDと履歴を保持、提出済みオーダーに影響する場合は警告）
// ---------------------------------------------------------------------------

export const GENDER_LABEL = {
  male: "男性",
  female: "女性",
};

/** 終了していない対戦のオーダーのうち、その選手が入っているもの（[{ fixture, teamId }]） */
export function ordersWithPlayer(index, state, playerId) {
  const found = [];
  for (const [fixtureId, byTeam] of Object.entries(state.orders || {})) {
    if (fixtureState(state, fixtureId).progress === PROGRESS.finished) continue;
    for (const [teamId, order] of Object.entries(byTeam || {})) {
      if (order && Array.isArray(order.pairs) && order.pairs.some(pair => pair.indexOf(playerId) >= 0)) {
        found.push({ fixture: index.fixtures.get(fixtureId), teamId });
      }
    }
  }
  return found;
}

/**
 * 選手の追加・変更・欠場（本部のみ。欠場は removed の印で、データは消さない）。op.player：{ id?（なければ追加）, teamId, name, gender, age, removed }
 * - チームの移動はしない（別のチームに出るときは、そのチームに追加する）。
 * - 終了していない対戦のオーダーに入っている選手の性別・年齢を変える、欠場する場合は警告（force で保存）。
 * - 前の内容は履歴（log の detail.before）に残す。
 */
export function applyPlayerSet(index, state, op, now, options = {}) {
  const src = op && op.player;
  if (!src || typeof src !== "object") return { ok: false, errors: ["選手の内容がありません。"], warnings: [] };
  const errors = [];
  const name = typeof src.name === "string" ? src.name.trim() : "";
  if (!name) errors.push("名前を入れてください。");
  else if (name.length > 40) errors.push("名前は40文字までにしてください。");
  const gender = src.gender === "male" || src.gender === "female" ? src.gender : null;
  if (src.gender && !gender) errors.push("性別が正しくありません。");
  const age = src.age === null || src.age === undefined || src.age === "" ? null : Number(src.age);
  if (age !== null && !(Number.isInteger(age) && age > 0 && age < 130)) errors.push("年齢が正しくありません。");
  const before = src.id ? playerOf(index, state, String(src.id)) : null;
  if (src.id && !before) errors.push("選手が見つかりません。");
  const teamId = before ? before.teamId : String(src.teamId || "");
  const team = index.teams.get(teamId);
  if (!team) errors.push("チームが見つかりません。");
  else if (before && src.teamId && String(src.teamId) !== before.teamId) errors.push("選手のチームは変えられません。別のチームに出る場合は、そのチームに追加してください。");
  if (errors.length) return { ok: false, errors, warnings: [] };

  let id = before && before.id;
  if (!id) {
    const used = new Set(allPlayers(index, state).map(p => p.id));
    id = `hq-player-${state.version + 1}`;
    for (let n = 2; used.has(id); n++) id = `hq-player-${state.version + 1}-${n}`;
  }
  const after = {
    id,
    teamId,
    name,
    registrationOrder: before ? before.registrationOrder : Math.max(0, ...teamPlayers(index, state, teamId).map(p => p.registrationOrder || 0)) + 1,
  };
  if (gender) after.gender = gender;
  if (age !== null) after.age = age;
  if (src.removed) after.removed = true;
  if (!before || before.added) after.added = true;

  const warnings = [];
  if (before) {
    const affects = before.gender !== after.gender || (before.age ?? null) !== (after.age ?? null) || (after.removed && !before.removed);
    const used = affects ? ordersWithPlayer(index, state, id) : [];
    if (used.length) {
      const where = used.map(u => `「${fixtureLabel(u.fixture)}」`).join("・");
      warnings.push(after.removed && !before.removed
        ? `${before.name}は提出済みのオーダー（${where}）に入っています。欠場しても、そのオーダーは変わりません。必要ならオーダーを直してください。`
        : `${before.name}は提出済みのオーダー（${where}）に入っています。性別・年齢を変えると、そのオーダーが大会の決まりに合わなくなることがあります。`);
    }
  }
  if (warnings.length && !options.force) return { ok: false, needsConfirm: true, errors: [], warnings };
  const next = clone(state);
  if (!next.players) next.players = {};
  next.players[id] = after;
  const detail = { teamId, playerId: id, before: before || null, after };
  if (warnings.length) detail.warnings = warnings;
  return { ok: true, state: commit(next, "playerSet", [], detail, now), warnings, playerId: id };
}

// ---------------------------------------------------------------------------
// チームの差し替え（docs/05・07：旧オーダーを無効にして履歴を残す）
// ---------------------------------------------------------------------------

/**
 * 対戦の出場枠のチームを差し替える（1件、開始前のみ）。op：{ fixtureId, side（枠の番号）, teamId, reason }
 * - 「本部決定」「Aリーグ2位」などの未確定の枠にチームを入れるのにも使う。
 * - 前のチームのオーダーは無効にして、対戦の履歴（fs.teamHistory）に残す。
 * - 差し替えはいつも確認のうえで行う（警告の1行目は差し替えの内容。オーダーが無効になる、時間が重なる場合はその旨も出す）。
 */
export function applyTeamSet(index, state, op, now, options = {}) {
  const f = index.fixtures.get(String(op && op.fixtureId));
  if (!f) return { ok: false, errors: ["対戦が見つかりません。"], warnings: [] };
  const label = fixtureLabel(f);
  const fs = fixtureState(state, f.id);
  if (fs.progress !== PROGRESS.notStarted) {
    return { ok: false, errors: [`「${label}」は${PROGRESS_LABEL[fs.progress]}のためチームを差し替えられません。`], warnings: [] };
  }
  const parts = participantsOf(f, fs);
  const side = Number(op.side);
  if (!Number.isInteger(side) || side < 0 || side >= parts.length) return { ok: false, errors: ["差し替える枠が正しくありません。"], warnings: [] };
  if (op.revert) return revertTeamSlot(index, state, f, fs, parts, side, op, now, options);
  const team = index.teams.get(String(op.teamId || ""));
  if (!team) return { ok: false, errors: ["差し替え先のチームが見つかりません。"], warnings: [] };
  const reason = typeof op.reason === "string" ? op.reason.trim().slice(0, 100) : "";
  const current = parts[side];
  const fromTeamId = current.type === "team" ? current.teamId : null;
  if (fromTeamId === team.id) return { ok: false, errors: [`この枠はすでに「${team.name}」です。`], warnings: [] };
  if (parts.some((p, i) => i !== side && p.type === "team" && p.teamId === team.id)) {
    return { ok: false, errors: [`「${team.name}」はこの対戦の相手側に入っています。`], warnings: [] };
  }
  // 確認画面の1行目に、何を何に差し替えるかを出す
  const warnings = [`「${label}」の「${participantLabel(index, current)}」を「${team.name}」に差し替えます。`];
  const voided = fromTeamId ? orderOf(state, f.id, fromTeamId) : null;
  if (voided) {
    warnings.push(`${index.teams.get(fromTeamId)?.name ?? fromTeamId}のオーダー（${ORDER_STATUS_LABEL[voided.status]}）は無効になります。内容は履歴に残ります。`);
  }
  const p = effectivePlacement(f, fs);
  if (p) {
    for (const other of index.fixtures.values()) {
      if (other.id === f.id) continue;
      const ofs = fixtureState(state, other.id);
      if (ofs.progress === PROGRESS.finished) continue;
      const op2 = effectivePlacement(other, ofs);
      if (op2 && overlaps(p, op2) && fixedTeamIds(other, ofs).indexOf(team.id) >= 0) {
        warnings.push(`「${team.name}」が「${fixtureLabel(other)}」と時間重複します。`);
      }
    }
  }
  if (!options.force) return { ok: false, needsConfirm: true, errors: [], warnings };

  const next = voided ? putOrder(state, f.id, fromTeamId, null) : clone(state);
  const nfs = { ...fixtureState(next, f.id) };
  const teams = { ...(nfs.teams || {}) };
  const original = list(f.participants)[side];
  if (original && original.type === "team" && original.teamId === team.id) delete teams[side];
  else teams[side] = team.id;
  if (Object.keys(teams).length) nfs.teams = teams;
  else delete nfs.teams;
  const entry = { at: now, side, from: fromTeamId, fromLabel: participantLabel(index, current), to: team.id, reason };
  if (voided) entry.voidedOrder = voided;
  nfs.teamHistory = [...list(nfs.teamHistory), entry];
  next.fixtures[f.id] = nfs;
  const detail = { side, from: fromTeamId, to: team.id, reason };
  if (voided) detail.voidedOrder = voided;
  if (warnings.length > 1) detail.warnings = warnings.slice(1);
  return { ok: true, state: commit(next, "teamSet", [f.id], detail, now), warnings, voidedTeamId: voided ? fromTeamId : null, voidedOrders: voided ? [{ fixtureId: f.id, teamId: fromTeamId }] : [] };
}

/** 本部が差し替えた枠か（順位・結果から自動で入ったチームは差し替えではない） */
export function isTeamReplaced(fs, side) {
  const cur = fs && fs.teams && fs.teams[side];
  return Boolean(cur) && cur !== (fs.autoTeams && fs.autoTeams[side]);
}

/**
 * 本部が差し替えた枠を、JSONの元の枠に戻す（op.revert。docs/11）。
 * - 「本部決定」の枠は未定に、「Aリーグ1位」などの枠は順位・結果から自動で決まるチーム（決まらなければ未定）に、チームの枠は元のチームに戻す。
 * - 外れるチームのオーダーは、差し替えと同じく無効にして対戦の履歴に残す。
 */
function revertTeamSlot(index, state, f, fs, parts, side, op, now, options) {
  const label = fixtureLabel(f);
  if (!isTeamReplaced(fs, side)) return { ok: false, errors: ["この枠は本部が差し替えていないので、元に戻すものがありません。"], warnings: [] };
  const original = list(f.participants)[side];
  const isSlot = original && (original.type === "leagueRank" || original.type === "fixtureOutcome");
  const toTeamId = original && original.type === "team" ? original.teamId : isSlot ? resolveSlot(index, state, original) : null;
  if (toTeamId && parts.some((p, i) => i !== side && p.type === "team" && p.teamId === toTeamId)) {
    return { ok: false, errors: [`戻すと「${index.teams.get(toTeamId)?.name ?? toTeamId}」が相手側と同じになるため、元に戻せません。`], warnings: [] };
  }
  const reason = typeof op.reason === "string" ? op.reason.trim().slice(0, 100) : "";
  const current = parts[side];
  const fromTeamId = current.teamId;
  const toText = toTeamId ? `「${index.teams.get(toTeamId)?.name ?? toTeamId}」` : `未定（${participantLabel(index, original)}）`;
  const warnings = [`「${label}」の「${participantLabel(index, current)}」を外し、${toText}に戻します。`];
  const voided = toTeamId === fromTeamId ? null : orderOf(state, f.id, fromTeamId);
  if (voided) {
    warnings.push(`${index.teams.get(fromTeamId)?.name ?? fromTeamId}のオーダー（${ORDER_STATUS_LABEL[voided.status]}）は無効になります。内容は履歴に残ります。`);
  }
  if (!options.force) return { ok: false, needsConfirm: true, errors: [], warnings };

  const next = voided ? putOrder(state, f.id, fromTeamId, null) : clone(state);
  const nfs = { ...fixtureState(next, f.id) };
  const teams = { ...(nfs.teams || {}) };
  const autos = { ...(nfs.autoTeams || {}) };
  if (isSlot && toTeamId) {
    teams[side] = toTeamId;
    autos[side] = toTeamId;
  } else {
    delete teams[side];
    delete autos[side];
  }
  if (Object.keys(teams).length) nfs.teams = teams;
  else delete nfs.teams;
  if (Object.keys(autos).length) nfs.autoTeams = autos;
  else delete nfs.autoTeams;
  const entry = { at: now, side, from: fromTeamId, fromLabel: participantLabel(index, current), to: toTeamId, reason, revert: true };
  if (voided) entry.voidedOrder = voided;
  nfs.teamHistory = [...list(nfs.teamHistory), entry];
  next.fixtures[f.id] = nfs;
  const detail = { side, from: fromTeamId, to: toTeamId, reason, revert: true };
  if (voided) detail.voidedOrder = voided;
  return { ok: true, state: commit(next, "teamSet", [f.id], detail, now), warnings, voidedTeamId: voided ? fromTeamId : null, voidedOrders: voided ? [{ fixtureId: f.id, teamId: fromTeamId }] : [] };
}

/** 参加者の端末から送れる操作 */
// ---------------------------------------------------------------------------
// 審判用紙の印刷（docs/06）
// 印刷した時点のチーム・コート・オーダー（提出の時刻だけ。中身は持たない）を fs.print に控え、
// 今と比べて「印刷済み／追加提出あり／再印刷待ち」を決める。物理的な印刷は本部が確かめて記録する。
// ---------------------------------------------------------------------------

export const PRINT_STATUS = {
  notReady: "notReady", // オーダーがそろっていない（印刷はできる。名前は空欄）
  ready: "ready", // 両チームのオーダーがそろって印刷待ち
  printed: "printed", // 印刷済み（手書きで補ったものを含む）
  added: "added", // 印刷後に、未提出だった側のオーダーが入った
  reprint: "reprint", // 印刷後に、オーダーの中身・チーム・コートが変わった
};

export const PRINT_STATUS_LABEL = {
  notReady: "オーダー待ち",
  ready: "印刷待ち",
  printed: "印刷済み",
  added: "追加提出あり",
  reprint: "再印刷待ち",
};

const PRINT_HOW = ["printed", "handwritten"];

/** オーダーの中身が入っているか（紙受領だけで中身がないものは入っていない扱い） */
function orderFilled(state, fixtureId, teamId) {
  const o = orderOf(state, fixtureId, teamId);
  return Boolean(o && Array.isArray(o.pairs));
}

/** 印刷の比べ方に使う今の状態（チーム、コート、各チームのオーダーの時刻） */
function printSnapshot(index, state, fixture) {
  const fs = fixtureState(state, fixture.id);
  const p = effectivePlacement(fixture, fs);
  const teams = participantsOf(fixture, fs).slice(0, 2).map(x => (x.type === "team" && x.teamId ? x.teamId : null));
  const orders = {};
  for (const t of teams) {
    if (!t) continue;
    const o = orderOf(state, fixture.id, t);
    orders[t] = o && Array.isArray(o.pairs) ? o.at : null;
  }
  return { courtId: p ? p.courtId : null, teams, orders };
}

/**
 * 審判用紙の状態。{ status, reasons }。reasons は再印刷・追加提出の理由の文。
 */
export function printStatus(index, state, fixtureId) {
  const f = index.fixtures.get(fixtureId);
  if (!f) return { status: PRINT_STATUS.notReady, reasons: [] };
  const fs = fixtureState(state, fixtureId);
  const now = printSnapshot(index, state, f);
  const teamName = id => (id && index.teams.get(id)?.name) || "未定の枠";
  if (!fs.print) {
    const ready = now.teams.length === 2 && now.teams.every(t => t && orderFilled(state, fixtureId, t));
    return { status: ready ? PRINT_STATUS.ready : PRINT_STATUS.notReady, reasons: [] };
  }
  const before = fs.print;
  const changed = [];
  const added = [];
  const beforeTeams = list(before.teams);
  if (now.teams.join("|") !== beforeTeams.join("|")) changed.push("印刷後にチームが差し替わりました。");
  else {
    for (const t of now.teams) {
      if (!t) continue;
      const was = before.orders ? before.orders[t] ?? null : null;
      const is = now.orders[t] ?? null;
      if (was === is) continue;
      if (was === null) added.push(`印刷後に${teamName(t)}のオーダーが入りました。`);
      else if (is === null) changed.push(`印刷後に${teamName(t)}のオーダーが取り消されました。`);
      else changed.push(`印刷後に${teamName(t)}のオーダーが直されました。`);
    }
  }
  if ((before.courtId ?? null) !== now.courtId) changed.push("印刷後にコートが変わりました。");
  if (changed.length) return { status: PRINT_STATUS.reprint, reasons: [...changed, ...added] };
  if (added.length) return { status: PRINT_STATUS.added, reasons: added };
  return { status: PRINT_STATUS.printed, reasons: [] };
}

/**
 * 印刷した・手書きで補った、の記録（複数可）。op: { ids, how: "printed" | "handwritten" }
 * 今のチーム・コート・オーダーの時刻を控える。印刷の回数は how=printed のときだけ数える。
 */
export function applyPrintMark(index, state, ids, how, now) {
  if (!ids.length) return { ok: false, errors: ["対戦を選んでください。"], warnings: [] };
  if (PRINT_HOW.indexOf(how) < 0) return { ok: false, errors: ["記録の種類が正しくありません。"], warnings: [] };
  const errors = [];
  for (const id of ids) if (!index.fixtures.has(id)) errors.push(`対戦が見つかりません（${id}）。`);
  if (errors.length) return { ok: false, errors, warnings: [] };
  const next = clone(state);
  const before = {};
  for (const id of ids) {
    const f = index.fixtures.get(id);
    const fs = fixtureState(next, id);
    before[id] = printStatus(index, state, id).status;
    next.fixtures[id] = {
      ...fs,
      print: {
        ...printSnapshot(index, state, f),
        at: now,
        how,
        count: ((fs.print && fs.print.count) || 0) + (how === "printed" ? 1 : 0),
      },
    };
  }
  return { ok: true, state: commit(next, "printMark", ids, { how, before }, now), warnings: [] };
}

/** 印刷済みの記録を取り消す（印刷し損ねた場合など）。op: { ids } */
export function applyPrintClear(index, state, ids, now) {
  if (!ids.length) return { ok: false, errors: ["対戦を選んでください。"], warnings: [] };
  const errors = [];
  for (const id of ids) {
    const f = index.fixtures.get(id);
    if (!f) errors.push(`対戦が見つかりません（${id}）。`);
    else if (!fixtureState(state, id).print) errors.push(`「${fixtureLabel(f)}」は印刷の記録がありません。`);
  }
  if (errors.length) return { ok: false, errors, warnings: [] };
  const next = clone(state);
  const before = {};
  for (const id of ids) {
    const fs = { ...fixtureState(next, id) };
    before[id] = fs.print;
    delete fs.print;
    next.fixtures[id] = fs;
  }
  return { ok: true, state: commit(next, "printClear", ids, { before }, now), warnings: [] };
}

// ---------------------------------------------------------------------------
// 結果・順位（docs/07）。結果は対戦の状態（fixtures[id].result）に持つ。終了の操作とは独立（docs/04）
// ---------------------------------------------------------------------------

/** マッチの結果の種類。通常／途中棄権（入れた点数＋勝者）／不戦勝（点数なし＋勝者）／未実施（打ち切りなど。勝者なし） */
export const MATCH_STATUS = {
  played: "played",
  retired: "retired",
  walkover: "walkover",
  notPlayed: "notPlayed",
};

export const MATCH_STATUS_LABEL = {
  played: "通常",
  retired: "途中棄権",
  walkover: "不戦勝",
  notPlayed: "未実施",
};

/** 順位の基準（docs/07 の用語）。大きいほうが上 */
export const RANK_CRITERIA = {
  teamWins: "チーム勝利数",
  teamDiff: "チーム勝敗差",
  teamRate: "チーム勝率",
  matchesWon: "取得マッチ数",
  matchDiff: "得失マッチ差",
  matchRate: "取得マッチ率",
  gamesWon: "取得ゲーム数",
  gameDiff: "得失ゲーム差",
  gameRate: "取得ゲーム率",
  pointDiff: "得失点差",
  pointRate: "取得ポイント率",
};

/**
 * 順位の基準の計算式（結果の設定に出す。teamStats の数え方と合わせる）。
 * 数えるのは、同じリーグの結果が入った対戦だけ
 */
export const RANK_CRITERIA_FORMULA = {
  teamWins: "勝った対戦の数",
  teamDiff: "勝った対戦の数 − 負けた対戦の数",
  teamRate: "勝った対戦の数 ÷ 結果が入った対戦の数（引き分けも分母に入る）",
  matchesWon: "取ったマッチの数",
  matchDiff: "取ったマッチの数 − 取られたマッチの数",
  matchRate: "取ったマッチの数 ÷（取ったマッチ＋取られたマッチ）",
  gamesWon: "取ったゲームの数",
  gameDiff: "取ったゲームの数 − 取られたゲームの数",
  gameRate: "取ったゲームの数 ÷（取ったゲーム＋取られたゲーム）",
  pointDiff: "取った点 − 取られた点",
  pointRate: "取った点 ÷（取った点＋取られた点）",
};

/** 計算式に共通する数え方（結果の設定に出す） */
export const RANK_COUNTING_NOTE = [
  "マッチ：不戦勝・途中棄権は勝った側の1マッチに数え、未実施は数えません。",
  "ゲーム：不戦勝はゲームなし。途中棄権は終わったゲームだけ数え、途中のゲームは数えません。",
  "点：入れた点数をすべて足します（途中棄権の途中のゲームの点も入ります）。",
  "分母が0のとき（まだ結果がないなど）は0として比べます。",
];

/** 結果の設定の初期値（12/13大会：3ゲーム・15点・21点で打ち切り。順位は勝利数→マッチ率→ゲーム率→ポイント率。docs/11） */
export function defaultResultSettings() {
  return {
    games: 3,
    points: 15,
    cap: 21,
    criteria: [
      "teamWins",
      "matchRate",
      "gameRate",
      "pointRate",
    ],
    // 勝敗が決まったら残りのマッチを行わない段階の種類（docs/11。12/13大会は決勝・順位決定戦だけ）
    stopWhenDecided: [
      "final",
      "knockout",
    ],
  };
}

/** 結果の設定で選べる段階の種類（打ち切り） */
export const STOP_STAGE_KINDS = ["league", "final", "knockout", "open"];

export function resultSettingsOf(index, state) {
  // 打ち切りの設定がない前の保存は、初期値で補う
  return { ...defaultResultSettings(), ...((state && state.resultSettings) || {}) };
}

/** 設定の形を確かめる。正しくなければエラーの文の配列を返す */
export function checkResultSettings(settings) {
  const errors = [];
  if (!settings) return ["設定がありません。"];
  const { games, points, cap, criteria } = settings;
  if (!(Number.isInteger(games) && games >= 1 && games <= 9 && games % 2 === 1)) errors.push("ゲーム数は1〜9の奇数にしてください。");
  if (!(Number.isInteger(points) && points >= 1 && points <= 99)) errors.push("1ゲームの点数は1〜99にしてください。");
  if (!(Number.isInteger(cap) && cap >= points && cap <= 99)) errors.push("打ち切りの点数は、1ゲームの点数以上99以下にしてください。");
  if (!Array.isArray(criteria) || !criteria.length) errors.push("順位の基準を1つ以上選んでください。");
  else {
    if (criteria.some(c => !RANK_CRITERIA[c])) errors.push("順位の基準が正しくありません。");
    if (new Set(criteria).size !== criteria.length) errors.push("順位の基準が重なっています。");
  }
  const stop = settings.stopWhenDecided;
  if (stop !== undefined && !(Array.isArray(stop) && stop.every(k => STOP_STAGE_KINDS.includes(k)))) errors.push("打ち切りの段階が正しくありません。");
  return errors;
}

export function applyResultSettings(index, state, op, now) {
  const errors = checkResultSettings(op.settings);
  if (errors.length) return { ok: false, errors, warnings: [] };
  const next = clone(state);
  const s = op.settings;
  const stop = Array.isArray(s.stopWhenDecided) ? [...new Set(s.stopWhenDecided)] : defaultResultSettings().stopWhenDecided;
  next.resultSettings = { games: s.games, points: s.points, cap: s.cap, criteria: s.criteria.slice(), stopWhenDecided: stop };
  return { ok: true, state: commit(next, "resultSettings", [], null, now), warnings: [] };
}

/** 勝敗が決まったら残りのマッチを行わない対戦か（結果の設定の段階の種類で決める） */
export function stopsWhenDecided(index, state, fixtureId) {
  const f = index.fixtures.get(fixtureId);
  const kind = f ? index.stages.get(f.stageId)?.kind : null;
  return Boolean(kind) && resultSettingsOf(index, state).stopWhenDecided.includes(kind);
}

/** 終わったゲームとして正しい点数か。正しければ null、正しくなければ理由の文 */
export function gameProblem(a, b, rules) {
  const w = Math.max(a, b);
  const l = Math.min(a, b);
  const { points, cap } = rules;
  if (w === l) return `${a}－${b}は同点です。`;
  if (cap === points) return w === points ? null : `${a}－${b}は${points}点のゲームになっていません。`;
  if (w === points && l <= points - 2) return null;
  if (w === cap && l === cap - 1) return null;
  if (w > points && w <= cap && w - l === 2) return null;
  if (w < points) return `${a}－${b}はまだ${points}点に届いていません。`;
  return `${a}－${b}は点数がルール（${points}点、${points - 1}オールからは2点差、${cap}点で打ち切り）に合いません。`;
}

/**
 * 1マッチの勝敗と、取ったゲーム・点数を数える。
 * { winner: 0|1|null, games: [左, 右], points: [左, 右], problems: [文] }
 */
export function matchOutcome(m, rules) {
  const out = { winner: null, games: [0, 0], points: [0, 0], problems: [] };
  if (!m) return out;
  const need = Math.ceil(rules.games / 2);
  const games = list(m.games);
  games.forEach((g, i) => {
    const [a, b] = g;
    out.points[0] += a;
    out.points[1] += b;
    const problem = gameProblem(a, b, rules);
    if (problem && m.status === MATCH_STATUS.played) out.problems.push(`${i + 1}ゲーム目：${problem}`);
    // 途中棄権の最後のゲームは途中の点数なので、勝ち負けに数えない
    const unfinished = m.status === MATCH_STATUS.retired && i === games.length - 1 && problem;
    if (a !== b && !unfinished) out.games[a > b ? 0 : 1] += 1;
  });
  if (m.status === MATCH_STATUS.played) {
    if (games.length > rules.games) out.problems.push(`ゲームが${rules.games}ゲームより多く入っています。`);
    // 勝負が決まったあとのゲームは、点数の入れ間違い
    const won = [0, 0];
    games.forEach((g, i) => {
      if (won[0] >= need || won[1] >= need) out.problems.push(`${i + 1}ゲーム目：勝負が決まったあとのゲームです。`);
      if (g[0] !== g[1]) won[g[0] > g[1] ? 0 : 1] += 1;
    });
    if (out.games[0] >= need && out.games[0] > out.games[1]) out.winner = 0;
    else if (out.games[1] >= need && out.games[1] > out.games[0]) out.winner = 1;
    else out.problems.push(`勝負が決まっていません（${need}ゲーム先取）。`);
  } else if (m.status === MATCH_STATUS.retired || m.status === MATCH_STATUS.walkover) {
    out.winner = m.winner === 0 || m.winner === 1 ? m.winner : null;
  }
  return out;
}

/** 対戦の結果のまとめ。結果がなければ null。winner は勝ったチームの側（0|1）、引き分けは null */
export function fixtureResult(index, state, fixtureId) {
  const fs = fixtureState(state, fixtureId);
  if (!fs.result) return null;
  const rules = resultSettingsOf(index, state);
  const matches = list(fs.result.matches).map(m => matchOutcome(m, rules));
  const sum = key => [0, 1].map(i => matches.reduce((n, m) => n + m[key][i], 0));
  const matchWins = [0, 1].map(i => matches.filter(m => m.winner === i).length);
  return {
    teams: list(fs.result.teams),
    matches,
    matchWins,
    games: sum("games"),
    points: sum("points"),
    winner: matchWins[0] > matchWins[1] ? 0 : matchWins[1] > matchWins[0] ? 1 : null,
    problems: matches.flatMap((m, i) => m.problems.map(p => `${i + 1}試合目 ${p}`)),
  };
}

const MAX_POINT = 99;

/** 送られた結果の形を整える。形が正しくなければ errors に足す */
function normalizeResultMatches(raw, count, rules, errors) {
  if (!Array.isArray(raw) || raw.length !== count) {
    errors.push(`試合の数が合いません（${count}試合）。`);
    return [];
  }
  return raw.map((m, i) => {
    const where = `${i + 1}試合目`;
    const status = m && MATCH_STATUS[m.status] ? m.status : null;
    if (!status) {
      errors.push(`${where}の結果の種類が正しくありません。`);
      return { status: MATCH_STATUS.notPlayed, games: [] };
    }
    const games = Array.isArray(m.games) ? m.games : [];
    const ok = games.every(g => Array.isArray(g) && g.length === 2 && g.every(v => Number.isInteger(v) && v >= 0 && v <= MAX_POINT));
    if (!ok) errors.push(`${where}の点数は0〜${MAX_POINT}の整数で入れてください。`);
    if (games.length > rules.games) errors.push(`${where}のゲームが${rules.games}ゲームより多く入っています。`);
    if ((status === MATCH_STATUS.walkover || status === MATCH_STATUS.notPlayed) && games.length) {
      errors.push(`${where}は${MATCH_STATUS_LABEL[status]}なので、点数は入れません。`);
    }
    if (status === MATCH_STATUS.played && !games.length) errors.push(`${where}の点数を入れてください。試合を行わなかった場合は「未実施」に変更してください。`);
    const out = { status, games: ok ? games.map(g => [g[0], g[1]]) : [] };
    if (status === MATCH_STATUS.retired || status === MATCH_STATUS.walkover) {
      if (m.winner !== 0 && m.winner !== 1) errors.push(`${where}の勝ったペアを選んでください。`);
      else out.winner = m.winner;
    }
    return out;
  });
}

/**
 * 結果の保存・修正（本部）。op: { fixtureId, matches: [{ status, games: [[左, 右], …], winner? }] }
 * 点数がルールに合わない・勝負が決まらない・開始前などは警告（force で保存）。前の結果は履歴に残す。
 * 開始・終了の状態は変えない（docs/07）。
 */
export function applyResultSet(index, state, op, now, options = {}) {
  const f = index.fixtures.get(String(op.fixtureId || ""));
  if (!f) return { ok: false, errors: ["対戦が見つかりません。"], warnings: [] };
  const fs = fixtureState(state, f.id);
  const label = fixtureLabel(f);
  const teams = participantsOf(f, fs).slice(0, 2).map(p => (p.type === "team" && p.teamId ? p.teamId : null));
  if (teams.length !== 2 || teams.some(t => !t)) return { ok: false, errors: [`「${label}」は出場チームが決まっていないため、結果を入れられません。`], warnings: [] };
  const rules = resultSettingsOf(index, state);
  const errors = [];
  const matches = normalizeResultMatches(op.matches, orderMatchesFor(index, state, f.id).length, rules, errors);
  if (errors.length) return { ok: false, errors, warnings: [] };
  const warnings = [];
  if (fs.progress === PROGRESS.notStarted) warnings.push(`「${label}」はまだ開始していません。`);
  const outcomes = matches.map(m => matchOutcome(m, rules));
  outcomes.forEach((o, i) => o.problems.forEach(p => warnings.push(`${i + 1}試合目 ${p}`)));
  if (matches.every(m => m.status === MATCH_STATUS.notPlayed)) warnings.push("すべての試合が未実施です。");
  const wins = [0, 1].map(i => outcomes.filter(o => o.winner === i).length);
  if (wins[0] === wins[1] && !warnings.length) warnings.push(`勝ったマッチの数が同じです（${wins[0]}－${wins[1]}）。引き分けとして保存します。`);
  const next = clone(state);
  const before = fs.result || null;
  next.fixtures[f.id] = { ...fixtureState(next, f.id), result: { teams, matches, at: now } };
  // 勝者・敗者の枠（「準決勝1の勝者」など）に反映する
  const adv = advanceSlots(index, state, next, now);
  warnings.push(...adv.warnings);
  if (warnings.length && !options.force) return { ok: false, needsConfirm: true, errors: [], warnings };
  const detail = { before, score: `${wins[0]}－${wins[1]}` };
  if (adv.changes.length) detail.changes = adv.changes;
  if (warnings.length) detail.warnings = warnings;
  return { ok: true, state: commit(next, "resultSet", [f.id, ...new Set(adv.changes.map(c => c.fixtureId))], detail, now), warnings, changes: adv.changes, voidedOrders: adv.voidedOrders };
}

/** 結果の取り消し（入れ間違いなど）。前の結果は履歴に残す */
export function applyResultClear(index, state, op, now, options = {}) {
  const f = index.fixtures.get(String(op.fixtureId || ""));
  if (!f) return { ok: false, errors: ["対戦が見つかりません。"], warnings: [] };
  const fs = fixtureState(state, f.id);
  if (!fs.result) return { ok: false, errors: [`「${fixtureLabel(f)}」は結果がありません。`], warnings: [] };
  const next = clone(state);
  const changed = { ...fixtureState(next, f.id) };
  delete changed.result;
  next.fixtures[f.id] = changed;
  const adv = advanceSlots(index, state, next, now);
  if (adv.warnings.length && !options.force) return { ok: false, needsConfirm: true, errors: [], warnings: adv.warnings };
  const detail = { before: fs.result };
  if (adv.changes.length) detail.changes = adv.changes;
  if (adv.warnings.length) detail.warnings = adv.warnings;
  return { ok: true, state: commit(next, "resultClear", [f.id, ...new Set(adv.changes.map(c => c.fixtureId))], detail, now), warnings: adv.warnings, changes: adv.changes, voidedOrders: adv.voidedOrders };
}

/** リーグのチーム（配置枠の順。空き枠は除く） */
export function leagueTeams(index, leagueId) {
  return list(index.data.placementSlots)
    .filter(s => s.leagueId === leagueId && s.teamId)
    .sort((a, b) => a.position - b.position)
    .map(s => s.teamId);
}

/** リーグ戦の対戦（予選リーグなど、段階の種類が league のもの） */
export function leagueFixtures(index, leagueId) {
  return [...index.fixtures.values()].filter(f => f.leagueId === leagueId && index.stages.get(f.stageId)?.kind === "league");
}

/** 率（分母0は0とみなす） */
function rate(n, d) {
  return { n, d: d || 1, rate: true };
}

/** チームごとの成績。teamIds の中のチームどうしの対戦だけを数える */
export function teamStats(index, state, teamIds, fixtures) {
  const inSet = new Set(teamIds);
  const raw = new Map(teamIds.map(id => [id, { played: 0, wins: 0, losses: 0, draws: 0, matches: [0, 0], games: [0, 0], points: [0, 0] }]));
  for (const f of fixtures) {
    const r = fixtureResult(index, state, f.id);
    if (!r || r.teams.length !== 2 || !r.teams.every(t => inSet.has(t))) continue;
    r.teams.forEach((t, i) => {
      const s = raw.get(t);
      const o = 1 - i;
      s.played += 1;
      if (r.winner === i) s.wins += 1;
      else if (r.winner === o) s.losses += 1;
      else s.draws += 1;
      s.matches[0] += r.matchWins[i];
      s.matches[1] += r.matchWins[o];
      s.games[0] += r.games[i];
      s.games[1] += r.games[o];
      s.points[0] += r.points[i];
      s.points[1] += r.points[o];
    });
  }
  const out = new Map();
  for (const [id, s] of raw) {
    out.set(id, {
      ...s,
      value: {
        teamWins: s.wins,
        teamDiff: s.wins - s.losses,
        teamRate: rate(s.wins, s.played),
        matchesWon: s.matches[0],
        matchDiff: s.matches[0] - s.matches[1],
        matchRate: rate(s.matches[0], s.matches[0] + s.matches[1]),
        gamesWon: s.games[0],
        gameDiff: s.games[0] - s.games[1],
        gameRate: rate(s.games[0], s.games[0] + s.games[1]),
        pointDiff: s.points[0] - s.points[1],
        pointRate: rate(s.points[0], s.points[0] + s.points[1]),
      },
    });
  }
  return out;
}

/** 基準1つで比べる（a が上なら負）。率は分数のまま掛け合わせて比べる（小数の誤差で同率を見落とさないように） */
function compareValue(a, b) {
  if (a && a.rate) return b.n * a.d - a.n * b.d;
  return b - a;
}

function compareStats(a, b, criteria) {
  for (const c of criteria) {
    const d = compareValue(a.value[c], b.value[c]);
    if (d) return d;
  }
  return 0;
}

/**
 * 同率のチームの並べ方（docs/07・docs/11）：2チームは直接対戦、3チーム以上は同率のチームどうしで数え直す。
 * 返り値は順位の順の組の配列。1チームの組は順位が決まったもの、2チーム以上の組は決まらなかったもの（本部が決める）。
 * reasons には、順位が決まったチームの決め手を入れる（表に小さく出す）：
 * 基準のキー（1つ目の基準より後で差がついたとき）・"headToHead"（直接対戦）・"subgroup"（同率どうしで数え直し）。
 * 1つ目の基準で差がついたチームは入れない。
 */
function rankGroups(index, state, teamIds, fixtures, criteria, order, reasons = new Map(), nested = false) {
  const stats = teamStats(index, state, teamIds, fixtures);
  const sorted = teamIds.slice().sort((a, b) => compareStats(stats.get(a), stats.get(b), criteria) || order.indexOf(a) - order.indexOf(b));
  const groups = [];
  for (const t of sorted) {
    const last = groups[groups.length - 1];
    if (last && !compareStats(stats.get(last[0]), stats.get(t), criteria)) last.push(t);
    else groups.push([t]);
  }
  // 隣の組と、どの基準で初めて差がついたか（0 なら1つ目の基準）
  const splitAt = (x, y) => criteria.findIndex(c => compareValue(stats.get(x).value[c], stats.get(y).value[c]));
  const out = [];
  groups.forEach((g, i) => {
    if (g.length === 1) {
      const near = [groups[i - 1], groups[i + 1]].filter(Boolean).map(n => splitAt(g[0], n[0]));
      const at = near.length ? Math.max(...near) : -1;
      if (nested) reasons.set(g[0], "subgroup");
      else if (at > 0) reasons.set(g[0], criteria[at]);
      out.push(g);
    } else if (g.length === 2) {
      const pair = headToHead(index, state, g, fixtures, order);
      if (pair.length === 2) g.forEach(t => reasons.set(t, "headToHead"));
      out.push(...pair);
    } else if (g.length < teamIds.length) {
      out.push(...rankGroups(index, state, g, fixtures, criteria, order, reasons, true));
    } else {
      out.push(g);
    }
  });
  return out;
}

/** 2チームの直接対戦の勝ち数で並べる。同じなら決まらない */
function headToHead(index, state, pair, fixtures, order) {
  const stats = teamStats(index, state, pair, fixtures);
  const [a, b] = pair;
  const d = stats.get(b).wins - stats.get(a).wins;
  if (d < 0) return [[a], [b]];
  if (d > 0) return [[b], [a]];
  return [pair.slice().sort((x, y) => order.indexOf(x) - order.indexOf(y))];
}

function teamSetKey(teamIds) {
  return teamIds.slice().sort().join("|");
}

/**
 * リーグの順位表。
 * { teams（配置の順）, rows: Map(teamId → { stats, rank, tie, manual, reason }), unresolved: [[teamId…]…], played, total, complete }
 * rank は競技順位方式（同順位があれば次は飛ぶ：1,2,2,4）。tie は本部の判断が要る同率、manual は本部が決めた順位。
 * reason は順位の決め手（基準のキー・"headToHead"・"subgroup"・"manual"。1つ目の基準で決まったときは null）
 */
export function leagueStandings(index, state, leagueId) {
  const teams = leagueTeams(index, leagueId);
  const fixtures = leagueFixtures(index, leagueId);
  const criteria = resultSettingsOf(index, state).criteria;
  const stats = teamStats(index, state, teams, fixtures);
  const decisions = (state.rankDecisions && state.rankDecisions[leagueId]) || {};
  const groups = [];
  const unresolved = [];
  const reasons = new Map();
  for (const g of rankGroups(index, state, teams, fixtures, criteria, teams, reasons)) {
    if (g.length === 1) {
      groups.push({ teams: g });
      continue;
    }
    const d = decisions[teamSetKey(g)];
    if (!d) {
      unresolved.push(g);
      groups.push({ teams: g, tie: true });
      continue;
    }
    // 本部が決めた順位（同順位も可）で分ける
    const byRank = new Map();
    for (const t of g) {
      const r = d.ranks[t];
      if (!byRank.has(r)) byRank.set(r, []);
      byRank.get(r).push(t);
    }
    [...byRank.keys()].sort((x, y) => x - y).forEach(r => groups.push({ teams: byRank.get(r), manual: true }));
  }
  const rows = new Map();
  let place = 1;
  for (const g of groups) {
    for (const t of g.teams) {
      const reason = g.manual ? "manual" : g.teams.length === 1 ? reasons.get(t) || null : null;
      rows.set(t, { stats: stats.get(t), rank: place, tie: Boolean(g.tie), manual: Boolean(g.manual), reason });
    }
    place += g.teams.length;
  }
  const decided = fixtures.filter(f => fixtureState(state, f.id).result).length;
  return { teams, fixtures, rows, unresolved, played: decided, total: fixtures.length, complete: fixtures.length > 0 && decided === fixtures.length };
}

/**
 * 同率で決まらないチームの順位を本部が決める（ジャンケンなど。docs/07）。
 * op: { leagueId, teams: [teamId…], ranks: { teamId: 1〜 } | null（取り消し） }。同順位も可（競技順位方式：1,1,3）
 */
export function applyRankSet(index, state, op, now) {
  const leagueId = String(op.leagueId || "");
  const league = index.leagues.get(leagueId);
  if (!league) return { ok: false, errors: ["リーグが見つかりません。"], warnings: [] };
  const inLeague = new Set(leagueTeams(index, leagueId));
  const teams = Array.isArray(op.teams) ? op.teams.map(String) : [];
  if (teams.length < 2 || new Set(teams).size !== teams.length || teams.some(t => !inLeague.has(t))) {
    return { ok: false, errors: ["順位を決めるチームが正しくありません。"], warnings: [] };
  }
  const key = teamSetKey(teams);
  const next = clone(state);
  if (!next.rankDecisions) next.rankDecisions = {};
  const byLeague = { ...(next.rankDecisions[leagueId] || {}) };
  const before = byLeague[key] || null;
  if (op.ranks === null) {
    if (!before) return { ok: false, errors: ["取り消す順位がありません。"], warnings: [] };
    delete byLeague[key];
  } else {
    const ranks = {};
    for (const t of teams) {
      const r = op.ranks && op.ranks[t];
      if (!Number.isInteger(r) || r < 1 || r > teams.length) return { ok: false, errors: ["順位は1から順に選んでください。"], warnings: [] };
      ranks[t] = r;
    }
    // 競技順位方式：順位 r のチームより上のチームはちょうど r−1 チーム
    for (const t of teams) {
      const above = teams.filter(x => ranks[x] < ranks[t]).length;
      if (above !== ranks[t] - 1) return { ok: false, errors: ["順位の付け方が正しくありません（同順位のあとは人数分飛ばします。例：1・1・3）。"], warnings: [] };
    }
    byLeague[key] = { teams: teams.slice(), ranks, at: now };
  }
  if (Object.keys(byLeague).length) next.rankDecisions[leagueId] = byLeague;
  else delete next.rankDecisions[leagueId];
  return { ok: true, state: commit(next, "rankSet", [], { leagueId, teams, ranks: op.ranks === null ? null : byLeague[key].ranks, before }, now), warnings: [] };
}

// ---------------------------------------------------------------------------
// 順位の確定と、決勝・順位決定戦の枠への反映（docs/07・docs/11）
// 順位は本部が「確定」したときの形で残す（state.rankConfirmed[leagueId] = { ranks, at, played, total }）。
// 決まった順位だけを確定できる（ranks に入るのは確定したチームだけ。例：1位だけ確定 → { A: 1 }）。
// 確定のあとに結果が変わっても、確定した順位は変えない（画面で「確定のあとに変わった」と出す）。
// 「Aリーグ1位」「準決勝1の勝者」の枠には、確定した順位・入った結果からチームを入れる（fs.teams と fs.autoTeams）。
// ---------------------------------------------------------------------------

/** 確定した順位でその順位のチーム（同じ順位が2チーム以上ならまだ決まらない） */
function confirmedRankTeam(state, leagueId, rank) {
  const c = state.rankConfirmed && state.rankConfirmed[leagueId];
  if (!c) return null;
  const hit = Object.keys(c.ranks).filter(t => c.ranks[t] === rank);
  return hit.length === 1 ? hit[0] : null;
}

/** 対戦の勝者・敗者（結果がない、引き分けならまだ決まらない） */
function outcomeTeam(index, state, fixtureId, outcome) {
  const r = fixtureResult(index, state, fixtureId);
  if (!r || r.winner === null || r.teams.length !== 2) return null;
  return r.teams[outcome === "loser" ? 1 - r.winner : r.winner] || null;
}

/** 「Aリーグ1位」「Nの勝者」の枠に、今入るはずのチーム（決まらなければ null） */
export function resolveSlot(index, state, participant) {
  if (!participant) return null;
  if (participant.type === "leagueRank") return confirmedRankTeam(state, participant.leagueId, participant.rank);
  if (participant.type === "fixtureOutcome") return outcomeTeam(index, state, participant.fixtureId, participant.outcome);
  return null;
}

/**
 * 確定した順位・結果を、後の対戦の枠に入れる（next を書き換える）。prev は操作の前の状態。
 * - 本部が差し替えた枠（fs.teams と fs.autoTeams が違う）は変えない。
 * - 開始した対戦は変えない。
 * - 入っていたチームが変わるときは、そのチームのオーダーを無効にして対戦の履歴に残す。
 * 警告は、操作で入るはずのチームが変わった枠だけに出す（同じ警告をくり返さない）。
 */
function advanceSlots(index, prev, next, now) {
  const changes = [];
  const warnings = [];
  const voidedOrders = [];
  const name = id => (id ? index.teams.get(id)?.name ?? id : "未確定");
  for (const f of index.fixtures.values()) {
    list(f.participants).forEach((p, side) => {
      if (!p || (p.type !== "leagueRank" && p.type !== "fixtureOutcome")) return;
      const fs = fixtureState(next, f.id);
      const cur = (fs.teams && fs.teams[side]) || null;
      const auto = (fs.autoTeams && fs.autoTeams[side]) || null;
      const want = resolveSlot(index, next, p);
      if (want === cur) return;
      const changed = want !== resolveSlot(index, prev, p);
      const label = fixtureLabel(f);
      const slot = participantLabel(index, p);
      if (cur !== auto) {
        if (changed) warnings.push(`「${label}」の「${slot}」は本部が差し替えた枠なので、${name(want)}にはしません（今は${name(cur)}）。`);
        return;
      }
      if (fs.progress !== PROGRESS.notStarted) {
        if (changed) warnings.push(`「${label}」は${PROGRESS_LABEL[fs.progress]}なので、「${slot}」を${name(want)}にはしません（今は${name(cur)}）。`);
        return;
      }
      const nfs = { ...fs };
      const teams = { ...(nfs.teams || {}) };
      const autos = { ...(nfs.autoTeams || {}) };
      if (want) {
        teams[side] = want;
        autos[side] = want;
      } else {
        delete teams[side];
        delete autos[side];
      }
      if (Object.keys(teams).length) nfs.teams = teams;
      else delete nfs.teams;
      if (Object.keys(autos).length) nfs.autoTeams = autos;
      else delete nfs.autoTeams;
      if (cur) {
        const order = orderOf(next, f.id, cur);
        const entry = { at: now, side, from: cur, fromLabel: name(cur), to: want, reason: "順位・結果から自動で変更", auto: true };
        let text = `「${label}」の「${slot}」が${name(cur)}から${name(want)}に変わります。`;
        if (order) {
          entry.voidedOrder = order;
          delete next.orders[f.id][cur];
          if (!Object.keys(next.orders[f.id]).length) delete next.orders[f.id];
          voidedOrders.push({ fixtureId: f.id, teamId: cur });
          text += `${name(cur)}のオーダー（${ORDER_STATUS_LABEL[order.status]}）は無効になり、内容は履歴に残ります。`;
        }
        nfs.teamHistory = [...list(nfs.teamHistory), entry];
        warnings.push(text);
      }
      next.fixtures[f.id] = nfs;
      changes.push({ fixtureId: f.id, side, from: cur, to: want });
    });
  }
  return { changes, warnings, voidedOrders };
}

/** 確定した順位と今の順位を比べる。{ confirmed（確定の内容 or null）, stale（確定のあとに順位が変わった） } */
export function rankConfirmation(index, state, leagueId, standings) {
  const confirmed = (state.rankConfirmed && state.rankConfirmed[leagueId]) || null;
  if (!confirmed) return { confirmed: null, stale: false, positions: [], all: false };
  const s = standings || leagueStandings(index, state, leagueId);
  const positions = [...new Set(Object.values(confirmed.ranks))].sort((a, b) => a - b);
  // 確定した順位ごとに、今の順位表でも同じチームか
  const stale = positions.some(r => {
    const now = teamsAtRank(s, r);
    const was = Object.keys(confirmed.ranks).filter(t => confirmed.ranks[t] === r);
    return !now || now.length !== was.length || !now.every(t => was.includes(t));
  });
  const all = s.teams.every(t => confirmed.ranks[t] !== undefined);
  return { confirmed, stale, positions, all };
}

/** 今の順位表でその順位にいるチーム（いない、または同率で決まっていなければ null） */
function teamsAtRank(s, rank) {
  const teams = s.teams.filter(t => s.rows.get(t).rank === rank);
  if (!teams.length || teams.some(t => s.rows.get(t).tie)) return null;
  return teams;
}

/**
 * 順位の確定・確定の取り消し（本部）。op: { leagueId, confirm: true | false, positions?: [順位…] }
 * - positions は確定する順位（例：[1]）。前に確定した順位も含めて送る（入っていない順位は確定を外す）。省くと全部の順位。
 * - 全対戦が終わっていなくても確定できる（結果のない対戦があれば警告）。
 * - 選んだ順位に同率で決まらないチームがあれば確定できない（先に「順位を決める」で決める）。
 * - 確定すると「Aリーグ1位」などの枠にチームが入る。取り消すと、自動で入れたチームを外す。
 */
export function applyRankConfirm(index, state, op, now, options = {}) {
  const leagueId = String(op.leagueId || "");
  const league = index.leagues.get(leagueId);
  if (!league) return { ok: false, errors: ["リーグが見つかりません。"], warnings: [] };
  const before = (state.rankConfirmed && state.rankConfirmed[leagueId]) || null;
  const next = clone(state);
  if (!next.rankConfirmed) next.rankConfirmed = {};
  const warnings = [];
  let detail;
  if (op.confirm === false) {
    if (!before) return { ok: false, errors: [`${league.name}の順位は確定していません。`], warnings: [] };
    delete next.rankConfirmed[leagueId];
    detail = { leagueId, confirm: false, before };
  } else {
    const s = leagueStandings(index, state, leagueId);
    if (!s.total) return { ok: false, errors: [`${league.name}には対戦がありません。`], warnings: [] };
    const available = [...new Set(s.teams.map(t => s.rows.get(t).rank))].sort((a, b) => a - b);
    const positions = op.positions === undefined ? available : [...new Set(list(op.positions).map(Number))].sort((a, b) => a - b);
    if (!positions.length) return { ok: false, errors: ["確定する順位を選んでください。"], warnings: [] };
    const ranks = {};
    const tied = [];
    for (const r of positions) {
      if (!available.includes(r)) return { ok: false, errors: [`${league.name}に${r}位のチームはいません。`], warnings: [] };
      const teams = teamsAtRank(s, r);
      if (!teams) tied.push(r);
      else for (const t of teams) ranks[t] = r;
    }
    if (tied.length) {
      const names = s.teams.filter(t => tied.includes(s.rows.get(t).rank)).map(t => index.teams.get(t)?.name ?? t);
      return { ok: false, errors: [`${tied.map(r => `${r}位`).join("・")}は同率で順位が決まらないチームがあります（${names.join("・")}）。先に「順位を決める」で決めてください。`], warnings: [] };
    }
    const same = (a, b) => Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(t => a[t] === b[t]);
    if (before && same(before.ranks, ranks)) {
      return { ok: false, errors: [`${league.name}はこの順位ですでに確定しています。`], warnings: [] };
    }
    const missing = s.fixtures.filter(f => !fixtureState(state, f.id).result);
    if (missing.length) {
      const running = missing.filter(f => fixtureState(state, f.id).progress === PROGRESS.inProgress).length;
      const which = positions.length < available.length ? `${positions.map(r => `${r}位`).join("・")}を` : "順位を";
      warnings.push(`結果が入っていない対戦が${missing.length}件あります${running ? `（うち進行中${running}件）` : ""}。今の結果で${which}確定します。`);
    }
    next.rankConfirmed[leagueId] = { ranks, at: now, played: s.played, total: s.total };
    detail = { leagueId, confirm: true, ranks, before };
  }
  if (!Object.keys(next.rankConfirmed).length) delete next.rankConfirmed;
  const adv = advanceSlots(index, state, next, now);
  warnings.push(...adv.warnings);
  if (warnings.length && !options.force) return { ok: false, needsConfirm: true, errors: [], warnings };
  if (adv.changes.length) detail.changes = adv.changes;
  if (warnings.length) detail.warnings = warnings;
  return { ok: true, state: commit(next, "rankConfirm", [...new Set(adv.changes.map(c => c.fixtureId))], detail, now), warnings, changes: adv.changes, voidedOrders: adv.voidedOrders };
}

export const PUBLIC_OP_TYPES = ["orderSubmit"];

/** 操作の種類（端末からGASへ送る操作。docs/13） */
export const OP_TYPES = [
  "start",
  "end",
  "undo",
  "move",
  "swap",
  "shift",
  "orderSubmit",
  "orderSet",
  "orderPaper",
  "orderClear",
  "orderSettings",
  "playerSet",
  "teamSet",
  "printMark",
  "printClear",
  "resultSet",
  "resultClear",
  "resultSettings",
  "rankSet",
  "rankConfirm",
];

/**
 * 操作を1つ適用する。画面（事前の判定）とGAS（保存前の判定）で同じものを使う。
 * op: { type, ids, target?, deltaMinutes? }、options: { force }
 */
export function applyOp(index, state, op, now, options = {}) {
  const ids = Array.isArray(op && op.ids) ? op.ids.map(String) : [];
  switch (op && op.type) {
    case "start":
      return applyStart(index, state, ids, now, options);
    case "end":
      return applyEnd(index, state, ids, now);
    case "undo":
      return applyUndo(index, state, ids[0], now);
    case "move":
      return applyMove(index, state, ids[0], op.target || {}, now, options);
    case "swap":
      return applySwap(index, state, ids, now, options);
    case "shift":
      return applyShift(index, state, ids, Number(op.deltaMinutes), now, options);
    case "orderSubmit":
      return applyOrderSubmit(index, state, op, now);
    case "orderSet":
      return applyOrderSet(index, state, op, now, options);
    case "orderPaper":
      return applyOrderPaper(index, state, op, now);
    case "orderClear":
      return applyOrderClear(index, state, op, now);
    case "orderSettings":
      return applyOrderSettings(index, state, op, now);
    case "playerSet":
      return applyPlayerSet(index, state, op, now, options);
    case "teamSet":
      return applyTeamSet(index, state, op, now, options);
    case "printMark":
      return applyPrintMark(index, state, ids, String(op.how || ""), now);
    case "printClear":
      return applyPrintClear(index, state, ids, now);
    case "resultSet":
      return applyResultSet(index, state, op, now, options);
    case "resultClear":
      return applyResultClear(index, state, op, now, options);
    case "resultSettings":
      return applyResultSettings(index, state, op, now);
    case "rankSet":
      return applyRankSet(index, state, op, now);
    case "rankConfirm":
      return applyRankConfirm(index, state, op, now, options);
    default:
      return { ok: false, errors: ["不明な操作です。"], warnings: [] };
  }
}
