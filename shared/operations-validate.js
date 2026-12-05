// 当日運用JSON v1 の検証（Schema検証・意味検証）。取込プレビューと本部画面で共用する。
// DOMに依存しない純粋な関数だけを置く。

export function safeArray(value) {
  return Array.isArray(value) ? value : [];
}

export function objectArray(value) {
  return safeArray(value).filter(isObject);
}

export function formatMinute(value) {
  if (!Number.isInteger(value)) return "未設定";
  const h = String(Math.floor(value / 60)).padStart(2, "0");
  const m = String(value % 60).padStart(2, "0");
  const dayOffset = Math.floor(value / 1440);
  return `${dayOffset ? `+${dayOffset}日 ` : ""}${h}:${m}`;
}

export function validateAgainstSchema(data, rootSchema) {
  const errors = [];
  validateNode(data, rootSchema, "$", rootSchema, errors);
  return errors;
}

function validateNode(value, schema, path, root, errors) {
  if (!schema || errors.length >= 100) return;
  if (schema.$ref) {
    const target = resolveRef(root, schema.$ref);
    if (!target) { errors.push(`${path}: 未解決のSchema参照 ${schema.$ref}`); return; }
    validateNode(value, target, path, root, errors);
    return;
  }
  if (schema.type && !matchesType(value, schema.type)) {
    errors.push(`${path}: 型が ${displayType(schema.type)} と一致しません`);
    return;
  }
  if (Object.hasOwn(schema, "const") && !deepEqual(value, schema.const)) errors.push(`${path}: 固定値 ${JSON.stringify(schema.const)} が必要です`);
  if (schema.enum && !schema.enum.some(item => deepEqual(value, item))) errors.push(`${path}: 許可されていない値です`);

  for (const keyword of ["allOf", "anyOf", "oneOf"]) {
    if (!schema[keyword]) continue;
    const matches = schema[keyword].map(branch => {
      const branchErrors = [];
      validateNode(value, branch, path, root, branchErrors);
      return branchErrors.length === 0;
    });
    const valid = keyword === "allOf" ? matches.every(Boolean) : keyword === "anyOf" ? matches.some(Boolean) : matches.filter(Boolean).length === 1;
    if (!valid) errors.push(`${path}: ${keyword} 条件に一致しません`);
  }

  if (typeof value === "string") {
    if (schema.minLength !== undefined && [...value].length < schema.minLength) errors.push(`${path}: 文字数が不足しています`);
    if (schema.format === "uuid" && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) errors.push(`${path}: UUID形式ではありません`);
    if (schema.format === "date" && !isIsoDate(value)) errors.push(`${path}: YYYY-MM-DD形式の日付ではありません`);
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${path}: 最小値 ${schema.minimum} 未満です`);
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${path}: 最大値 ${schema.maximum} を超えています`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) errors.push(`${path}: 要素数が不足しています`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) errors.push(`${path}: 要素数が上限を超えています`);
    if (schema.uniqueItems && new Set(value.map(canonicalJson)).size !== value.length) errors.push(`${path}: 重複要素があります`);
    if (schema.items) value.forEach((item, index) => validateNode(item, schema.items, `${path}[${index}]`, root, errors));
  }
  if (isObject(value)) {
    for (const key of schema.required ?? []) if (!Object.hasOwn(value, key)) errors.push(`${path}.${key}: 必須項目です`);
    for (const [key, childSchema] of Object.entries(schema.properties ?? {})) {
      if (Object.hasOwn(value, key)) validateNode(value[key], childSchema, `${path}.${key}`, root, errors);
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) if (!Object.hasOwn(schema.properties ?? {}, key)) errors.push(`${path}.${key}: 未定義の項目です`);
    }
    const size = Object.keys(value).length;
    if (schema.minProperties !== undefined && size < schema.minProperties) errors.push(`${path}: 項目数が不足しています`);
  }
}

function matchesType(value, type) {
  const types = Array.isArray(type) ? type : [type];
  return types.some(item => item === "null" ? value === null
    : item === "array" ? Array.isArray(value)
      : item === "object" ? isObject(value)
        : item === "integer" ? Number.isInteger(value)
          : item === "number" ? typeof value === "number" && Number.isFinite(value)
            : typeof value === item);
}

function displayType(type) { return Array.isArray(type) ? type.join(" または ") : type; }
export function isObject(value) { return value !== null && typeof value === "object" && !Array.isArray(value); }
function resolveRef(root, reference) {
  if (reference === "#") return root;
  if (!reference.startsWith("#/")) return null;
  return reference.slice(2).split("/").map(part => part.replace(/~1/g, "/").replace(/~0/g, "~")).reduce((current, key) => current?.[key], root);
}
function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (isObject(value)) return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  return JSON.stringify(value);
}
function deepEqual(a, b) { return canonicalJson(a) === canonicalJson(b); }
function isIsoDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function validateSemantics(data) {
  const errors = [];
  const warnings = [];
  const collections = ["divisions", "leagues", "titles", "stages", "courts", "teams", "players", "placementSlots", "fixtures"];
  const maps = new Map();
  for (const name of collections) {
    const rows = safeArray(data[name]);
    const map = new Map();
    for (const row of rows) {
      if (map.has(row.id)) errors.push(`${name}: ID「${row.id}」が重複しています`);
      map.set(row.id, row);
    }
    maps.set(name, map);
  }
  const get = name => maps.get(name) ?? new Map();
  const ref = (ok, message) => { if (!ok) errors.push(message); };

  for (const division of safeArray(data.divisions)) {
    if (division.minimumTeamFixtures !== undefined && division.minimumTeamFixtures < 0) errors.push(`部「${division.name}」の最低保証が不正です`);
  }
  for (const league of safeArray(data.leagues)) {
    ref(get("divisions").has(league.divisionId), `リーグ「${league.name}」の部IDを参照できません`);
    ref(league.titleId === null || get("titles").has(league.titleId), `リーグ「${league.name}」の優勝区分IDを参照できません`);
  }
  for (const title of safeArray(data.titles)) ref(get("divisions").has(title.divisionId), `優勝区分「${title.name}」の部IDを参照できません`);
  for (const team of safeArray(data.teams)) ref(get("divisions").has(team.divisionId), `チーム「${team.name}」の部IDを参照できません`);
  for (const player of safeArray(data.players)) ref(get("teams").has(player.teamId), "選手の所属チームIDを参照できません");
  for (const slot of safeArray(data.placementSlots)) {
    const league = get("leagues").get(slot.leagueId);
    ref(Boolean(league), `配置枠「${slot.id}」のリーグIDを参照できません`);
    if (slot.teamId !== null) {
      const team = get("teams").get(slot.teamId);
      ref(Boolean(team), `配置枠「${slot.id}」のチームIDを参照できません`);
      if (league && team && league.divisionId !== team.divisionId) errors.push(`配置枠「${slot.id}」で部が一致しません`);
    }
  }

  const courtEvents = [];
  const teamEvents = new Map();
  const fixtures = safeArray(data.fixtures);
  for (const fixture of fixtures) {
    ref(get("divisions").has(fixture.divisionId), `対戦「${fixture.displayName}」の部IDを参照できません`);
    ref(get("stages").has(fixture.stageId), `対戦「${fixture.displayName}」のステージIDを参照できません`);
    ref(fixture.leagueId === null || get("leagues").has(fixture.leagueId), `対戦「${fixture.displayName}」のリーグIDを参照できません`);
    ref(fixture.titleId === null || get("titles").has(fixture.titleId), `対戦「${fixture.displayName}」の優勝区分IDを参照できません`);
    for (const participant of safeArray(fixture.participants)) {
      if (participant.type === "team") ref(get("teams").has(participant.teamId), `対戦「${fixture.displayName}」の出場チームIDを参照できません`);
      if (participant.type === "leagueRank") ref(get("leagues").has(participant.leagueId), `対戦「${fixture.displayName}」の順位枠リーグIDを参照できません`);
      if (participant.type === "fixtureOutcome") ref(get("fixtures").has(participant.fixtureId), `対戦「${fixture.displayName}」の勝敗参照IDを参照できません`);
    }
    for (const dependency of safeArray(fixture.dependsOnFixtureIds)) ref(get("fixtures").has(dependency), `対戦「${fixture.displayName}」の前提対戦IDを参照できません`);

    const matches = safeArray(fixture.matches);
    const numbers = matches.map(match => match.matchNumber);
    if (new Set(numbers).size !== numbers.length) errors.push(`対戦「${fixture.displayName}」でmatchNumberが重複しています`);
    const assigned = matches.filter(match => match.courtId !== null);
    const expectedStatus = assigned.length === 0 ? "unscheduled" : assigned.length === matches.length ? "scheduled" : "partiallyScheduled";
    if (fixture.status !== expectedStatus) errors.push(`対戦「${fixture.displayName}」の配置状態とマッチ配置が一致しません`);
    const expectedStart = assigned.length ? Math.min(...assigned.map(match => match.startMinute)) : null;
    const expectedEnd = assigned.length ? Math.max(...assigned.map(match => match.endMinute)) : null;
    if (fixture.startMinute !== expectedStart || fixture.endMinute !== expectedEnd) errors.push(`対戦「${fixture.displayName}」の開始・終了時刻がマッチ時刻と一致しません`);
    const expectedCourts = [...new Set(assigned.map(match => match.courtId))].sort();
    if (!deepEqual([...safeArray(fixture.courtIds)].sort(), expectedCourts)) errors.push(`対戦「${fixture.displayName}」のcourtIdsがマッチ配置と一致しません`);

    for (const match of matches) {
      if (match.courtId === null) continue;
      ref(get("courts").has(match.courtId), `対戦「${fixture.displayName}」のコートIDを参照できません`);
      courtEvents.push({ fixture, match });
    }
    const fixedTeams = safeArray(fixture.participants).filter(p => p.type === "team").map(p => p.teamId);
    for (const teamId of new Set(fixedTeams)) {
      const entries = teamEvents.get(teamId) ?? [];
      if (fixture.startMinute !== null && fixture.endMinute !== null) entries.push(fixture);
      teamEvents.set(teamId, entries);
    }
  }

  if (hasDependencyCycle(fixtures)) errors.push("前提対戦に循環参照があります");
  for (let i = 0; i < courtEvents.length; i++) {
    for (let j = i + 1; j < courtEvents.length; j++) {
      const a = courtEvents[i], b = courtEvents[j];
      if (a.fixture.id !== b.fixture.id && a.match.courtId === b.match.courtId && a.match.startMinute < b.match.endMinute && b.match.startMinute < a.match.endMinute) {
        warnings.push({ code: "COURT_OVERLAP", message: `コート「${get("courts").get(a.match.courtId)?.name ?? a.match.courtId}」で「${a.fixture.displayName}」と「${b.fixture.displayName}」の時間が重なっています。` });
      }
    }
  }
  for (const entries of teamEvents.values()) {
    for (let i = 0; i < entries.length; i++) for (let j = i + 1; j < entries.length; j++) {
      const a = entries[i], b = entries[j];
      if (a.id !== b.id && a.startMinute < b.endMinute && b.startMinute < a.endMinute) warnings.push({ code: "TEAM_OVERLAP", message: `確定チームが対戦「${a.displayName}」と「${b.displayName}」で時間重複しています。` });
    }
  }
  for (const fixture of fixtures) {
    if (fixture.status !== "scheduled") warnings.push({ code: "UNASSIGNED_MATCH", entityId: fixture.id, message: `対戦「${fixture.displayName}」に未配置のマッチがあります。` });
    if (safeArray(fixture.participants).some(p => p.type === "undecided")) warnings.push({ code: "UNDECIDED_PARTICIPANT", entityId: fixture.id, message: `対戦「${fixture.displayName}」に未確定の出場枠があります。` });
  }
  return { errors: [...new Set(errors)], warnings };
}

function hasDependencyCycle(fixtures) {
  const byId = new Map(fixtures.map(fixture => [fixture.id, fixture]));
  const state = new Map();
  function visit(id) {
    if (state.get(id) === 1) return true;
    if (state.get(id) === 2) return false;
    state.set(id, 1);
    for (const dependency of byId.get(id)?.dependsOnFixtureIds ?? []) if (byId.has(dependency) && visit(dependency)) return true;
    state.set(id, 2);
    return false;
  }
  return fixtures.some(fixture => visit(fixture.id));
}
