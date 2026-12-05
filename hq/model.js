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

export function initialState(data) {
  return {
    tournamentId: data.tournament.id,
    version: 0,
    importedAt: null,
    fixtures: {},
    log: [],
  };
}

export function fixtureState(state, fixtureId) {
  return state.fixtures[fixtureId] || { progress: PROGRESS.notStarted };
}

/** 運営実績（開始・終了・配置変更）が1件でもあるか。再取り込みの可否判定に使う。 */
export function hasOperations(state) {
  return Object.values(state.fixtures).some(fs => fs.progress !== PROGRESS.notStarted || fs.override);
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

export function fixedTeamIds(fixture) {
  return list(fixture.participants).filter(p => p.type === "team" && p.teamId).map(p => p.teamId);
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
    for (const t of fixedTeamIds(f)) busyTeams.set(t, f);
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
      errors.push(`コート${courtName}は「${fixtureLabel(busyCourts.get(p.courtId))}」が進行中のため、「${label}」を開始できません。`);
    } else if (plannedCourts.has(p.courtId)) {
      errors.push(`コート${courtName}で「${fixtureLabel(plannedCourts.get(p.courtId))}」と「${label}」を同時に開始しようとしています。`);
    }
    plannedCourts.set(p.courtId, f);
    for (const t of fixedTeamIds(f)) {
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
  const teams = new Set(fixedTeamIds(f));
  for (const other of index.fixtures.values()) {
    if (other.id === id) continue;
    const ofs = fixtureState(state, other.id);
    if (ofs.progress === PROGRESS.finished) continue;
    const op = effectivePlacement(other, ofs);
    if (!op || !overlaps(op, moved)) continue;
    if (op.courtId === moved.courtId) {
      errors.push(`移動先のコート${index.courts.get(op.courtId)?.name ?? op.courtId}は「${fixtureLabel(other)}」と時間が重なります。`);
    }
    for (const t of fixedTeamIds(other)) {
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
      errors.push(`${verb}「${fixtureLabel(f)}」がコート${courtName(p.courtId)}で「${fixtureLabel(other)}」と時間が重なります。`);
    }
    const teams = new Set(fixedTeamIds(f));
    for (const t of fixedTeamIds(other)) {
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

export const ESTIMATE_MIN_OFFSET = 5;
const ESTIMATE_MAX_OFFSET = 240;

/**
 * 見込み時刻（docs/11 2026-12-05 決定）。予定は変えずに、コートの進み具合から開始の見込みを出す。
 * ずれ＝同じコートで実際に始まった対戦のうち予定が最も遅いものの「実際の開始−予定の開始」。
 * 対象はその対戦より予定が後の開始前の対戦。ずれが5分未満、または4時間を超える（日付違いの記録など）ときは null。
 * 戻り値：{ startMinute（5分単位に丸め）, offsetMinutes（負＝早い、正＝遅れ）}
 */
export function estimatedStart(index, state, fixtureId) {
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
  if (Math.abs(offset) < ESTIMATE_MIN_OFFSET || Math.abs(offset) > ESTIMATE_MAX_OFFSET) return null;
  return { startMinute: Math.round((p.startMinute + offset) / 5) * 5, offsetMinutes: offset };
}

/** 操作の種類（端末からGASへ送る操作。docs/13） */
export const OP_TYPES = ["start", "end", "undo", "move", "swap", "shift"];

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
    default:
      return { ok: false, errors: ["不明な操作です。"], warnings: [] };
  }
}
