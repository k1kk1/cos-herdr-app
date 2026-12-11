/**
 * routing.toml: model aliases, per-role candidates and the retry chain limit,
 * and choosing the agent for `worker start --role`.
 *
 * The file lives in `${HERDR_APP_HOME:-~/.config/herdr-app}/cos/routing.toml`
 * and is written by the user (config.example/routing.toml is the sample).
 * Node has no TOML reader, so this file reads only the shape routing.toml
 * uses: tables (`[a.b]`), strings, arrays of strings and integers.
 *
 * Reading, checking and choosing are pure functions over plain data so the
 * tests can cover candidate order, differ_from and retries without files.
 */
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { EXIT, HerdrCosError, callCore } from "./herdr-cos.js";

export const RESULT_SCHEMA_ROUTING = "herdr-cos.routing/1";
export const RESULT_SCHEMA_CONFIG_CHECK = "herdr-cos.config-check/1";

export const ROUTING_SCHEMA_VERSION = 1;
export const DEFAULT_MAX_CHAIN = 3;

/** Copy hint shown when routing.toml is missing. */
export function copyHint(path) {
  const example = fileURLToPath(new URL("../config.example/routing.toml", import.meta.url));
  return `原本例を写して編集してください: mkdir -p "${join(path, "..")}" && cp "${example}" "${path}"`;
}

// ---------------------------------------------------------------------------
// Where the files are
// ---------------------------------------------------------------------------

/** `${HERDR_APP_HOME:-~/.config/herdr-app}` */
export function herdrAppHome(env, homeDir) {
  return env?.HERDR_APP_HOME ? env.HERDR_APP_HOME : join(homeDir, ".config", "herdr-app");
}

export function routingPath(env, homeDir) {
  return join(herdrAppHome(env, homeDir), "cos", "routing.toml");
}

export function delegationPath(env, homeDir) {
  return join(herdrAppHome(env, homeDir), "cos", "delegation.md");
}

// ---------------------------------------------------------------------------
// The limited TOML reader
// ---------------------------------------------------------------------------

export class TomlError extends Error {
  /** @param {number} line 1-based */
  constructor(line, message) {
    super(`${line} 行目: ${message}`);
    this.line = line;
  }
}

const BARE_KEY = /^[A-Za-z0-9_-]+$/;

/** Splits `a.b."c d"` into keys. */
function parseKeyPath(text, line) {
  const keys = [];
  let rest = text.trim();
  while (rest.length > 0) {
    let key;
    if (rest[0] === '"') {
      const m = /^"((?:[^"\\]|\\.)*)"/.exec(rest);
      if (!m) throw new TomlError(line, `キーの引用符が閉じていません: ${text}`);
      key = unescape(m[1], line);
      rest = rest.slice(m[0].length).trim();
    } else {
      const m = /^[^.\s]+/.exec(rest);
      key = m ? m[0] : "";
      if (!BARE_KEY.test(key)) throw new TomlError(line, `キーに使えない文字があります: ${text}`);
      rest = rest.slice(key.length).trim();
    }
    keys.push(key);
    if (rest.length === 0) break;
    if (rest[0] !== ".") throw new TomlError(line, `キーを解釈できません: ${text}`);
    rest = rest.slice(1).trim();
    if (rest.length === 0) throw new TomlError(line, `キーが . で終わっています: ${text}`);
  }
  if (keys.length === 0) throw new TomlError(line, "キーがありません");
  return keys;
}

function unescape(body, line) {
  return body.replace(/\\(u[0-9A-Fa-f]{4}|.)/g, (_, c) => {
    if (c[0] === "u") return String.fromCharCode(Number.parseInt(c.slice(1), 16));
    const map = { n: "\n", t: "\t", r: "\r", '"': '"', "\\": "\\" };
    if (!(c in map)) throw new TomlError(line, `使えないエスケープです: \\${c}`);
    return map[c];
  });
}

/**
 * Reads one value from the start of `text`. Returns `{ value, rest }`.
 * Strings ("…" only), integers and arrays of those.
 */
function parseValue(text, line) {
  const s = text.trimStart();
  if (s[0] === '"') {
    const m = /^"((?:[^"\\\n]|\\.)*)"/.exec(s);
    if (!m) throw new TomlError(line, "文字列の引用符が閉じていません");
    return { value: unescape(m[1], line), rest: s.slice(m[0].length) };
  }
  if (s[0] === "[") {
    const out = [];
    let rest = s.slice(1);
    for (;;) {
      rest = stripSpaceAndComments(rest);
      if (rest[0] === "]") return { value: out, rest: rest.slice(1) };
      if (rest.length === 0) throw new TomlError(line, "配列の ] がありません");
      const item = parseValue(rest, line);
      if (Array.isArray(item.value)) throw new TomlError(line, "入れ子の配列は使えません");
      out.push(item.value);
      rest = stripSpaceAndComments(item.rest);
      if (rest[0] === ",") rest = rest.slice(1);
      else if (rest[0] !== "]") throw new TomlError(line, "配列の要素は , で区切ってください");
    }
  }
  const m = /^[+-]?\d+(?![\w.])/.exec(s);
  if (m) return { value: Number.parseInt(m[0], 10), rest: s.slice(m[0].length) };
  throw new TomlError(line, `値を解釈できません（文字列・整数・文字列の配列だけ使えます）: ${s.split("\n")[0]}`);
}

function stripSpaceAndComments(text) {
  let rest = text;
  for (;;) {
    const before = rest;
    rest = rest.replace(/^\s+/, "");
    if (rest[0] === "#") rest = rest.replace(/^#[^\n]*/, "");
    if (rest === before) return rest;
  }
}

/**
 * Parses the subset of TOML routing.toml uses. Throws TomlError with the line.
 * @param {string} text
 * @returns {Record<string, any>}
 */
export function parseToml(text) {
  const root = Object.create(null);
  let table = root;
  const defined = new Set();
  const src = String(text).replace(/\r\n/g, "\n");
  let pos = 0;
  const lineAt = (i) => src.slice(0, i).split("\n").length;

  while (pos < src.length) {
    const end = src.indexOf("\n", pos);
    const raw = src.slice(pos, end === -1 ? src.length : end);
    const line = lineAt(pos);
    const trimmed = raw.trim();
    if (trimmed === "" || trimmed.startsWith("#")) {
      pos = end === -1 ? src.length : end + 1;
      continue;
    }
    if (trimmed.startsWith("[")) {
      if (trimmed.startsWith("[[")) throw new TomlError(line, "表の配列 [[…]] は使えません");
      const m = /^\[([^\]]*)\]\s*(#.*)?$/.exec(trimmed);
      if (!m) throw new TomlError(line, `表の見出しを解釈できません: ${trimmed}`);
      const keys = parseKeyPath(m[1], line);
      const name = keys.join("\u0000");
      if (defined.has(name)) throw new TomlError(line, `表 [${keys.join(".")}] が 2 回あります`);
      defined.add(name);
      table = root;
      for (const k of keys) {
        if (!(k in table)) table[k] = Object.create(null);
        else if (typeof table[k] !== "object" || Array.isArray(table[k])) {
          throw new TomlError(line, `${k} は表ではありません`);
        }
        table = table[k];
      }
      pos = end === -1 ? src.length : end + 1;
      continue;
    }
    const eq = raw.indexOf("=");
    if (eq === -1) throw new TomlError(line, `key = value の形ではありません: ${trimmed}`);
    const keys = parseKeyPath(raw.slice(0, eq), line);
    const { value, rest } = parseValue(src.slice(pos + eq + 1), line);
    // `rest` is the source after the value; what is left of its line must be a comment.
    const consumed = src.length - rest.length;
    const lineEnd = src.indexOf("\n", consumed);
    const tail = src.slice(consumed, lineEnd === -1 ? src.length : lineEnd).trim();
    if (tail && !tail.startsWith("#")) throw new TomlError(lineAt(consumed), `値の後ろに余分な文字があります: ${tail}`);
    let target = table;
    for (const k of keys.slice(0, -1)) {
      if (!(k in target)) target[k] = Object.create(null);
      target = target[k];
    }
    const last = keys[keys.length - 1];
    if (last in target) throw new TomlError(line, `キー ${keys.join(".")} が 2 回あります`);
    target[last] = value;
    pos = lineEnd === -1 ? src.length : lineEnd + 1;
  }
  return root;
}

// ---------------------------------------------------------------------------
// Checking and resolving
// ---------------------------------------------------------------------------

const isTable = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const NAME = /^[a-z0-9][a-z0-9_-]*$/;

/**
 * The shape problems of a parsed routing.toml (no agent check; that asks the core).
 * @returns {{ where: string, message: string }[]}
 */
export function shapeProblems(doc) {
  const problems = [];
  const add = (where, message) => problems.push({ where, message });

  for (const key of Object.keys(doc)) {
    if (!["schema", "models", "roles", "fallback"].includes(key)) add(key, `知らない項目 ${key} があります`);
  }
  if (doc.schema !== ROUTING_SCHEMA_VERSION) {
    add("schema", `schema = ${ROUTING_SCHEMA_VERSION} が必要です（いま: ${doc.schema === undefined ? "なし" : JSON.stringify(doc.schema)}）`);
  }

  const models = doc.models ?? {};
  if (!isTable(models)) add("models", "[models.<呼称>] の表にしてください");
  else {
    for (const [alias, m] of Object.entries(models)) {
      const where = `models.${alias}`;
      if (!NAME.test(alias)) add(where, `呼称 ${alias} は英小文字・数字・-・_ で書いてください`);
      if (!isTable(m)) {
        add(where, "agent などを持つ表にしてください");
        continue;
      }
      for (const key of Object.keys(m)) {
        if (!["agent", "model", "effort"].includes(key)) add(`${where}.${key}`, `知らない項目 ${key} があります`);
        else if (typeof m[key] !== "string" || m[key] === "") add(`${where}.${key}`, `${key} は空でない文字列にしてください`);
      }
      if (!("agent" in m)) add(`${where}.agent`, "agent がありません");
    }
  }

  const roles = doc.roles ?? {};
  if (!isTable(roles)) add("roles", "[roles.<役割>] の表にしてください");
  else {
    for (const [role, r] of Object.entries(roles)) {
      const where = `roles.${role}`;
      if (!/^[a-z][a-z0-9-]{0,31}$/.test(role)) add(where, `役割名 ${role} は [a-z][a-z0-9-]{0,31} にしてください`);
      if (!isTable(r)) {
        add(where, "candidates を持つ表にしてください");
        continue;
      }
      for (const key of Object.keys(r)) {
        if (!["candidates", "differ_from"].includes(key)) add(`${where}.${key}`, `知らない項目 ${key} があります`);
      }
      const c = r.candidates;
      if (!Array.isArray(c) || c.length === 0) add(`${where}.candidates`, "candidates は 1 つ以上の呼称の配列にしてください");
      else {
        c.forEach((alias, i) => {
          if (typeof alias !== "string") add(`${where}.candidates[${i}]`, "呼称は文字列にしてください");
          else if (!isTable(models) || !(alias in models)) add(`${where}.candidates[${i}]`, `呼称 ${alias} が [models] にない`);
        });
        const seen = new Set();
        c.forEach((alias, i) => {
          if (seen.has(alias)) add(`${where}.candidates[${i}]`, `呼称 ${alias} が 2 回あります`);
          seen.add(alias);
        });
      }
      if ("differ_from" in r) {
        if (typeof r.differ_from !== "string") add(`${where}.differ_from`, "differ_from は役割名の文字列にしてください");
        else if (r.differ_from === role) add(`${where}.differ_from`, "differ_from に自分の役割は書けません");
        else if (!(r.differ_from in roles)) add(`${where}.differ_from`, `役割 ${r.differ_from} が [roles] にない`);
      }
    }
  }

  const fallback = doc.fallback ?? {};
  if (!isTable(fallback)) add("fallback", "[fallback] の表にしてください");
  else {
    for (const key of Object.keys(fallback)) {
      if (key !== "max_chain") add(`fallback.${key}`, `知らない項目 ${key} があります`);
    }
    if ("max_chain" in fallback && (!Number.isInteger(fallback.max_chain) || fallback.max_chain < 1)) {
      add("fallback.max_chain", "max_chain は 1 以上の整数にしてください");
    }
  }
  return problems;
}

/** Resolves a checked document into `herdr-cos.routing/1`'s `roles` and `fallback`. */
export function resolveRouting(doc) {
  const models = doc.models ?? {};
  const roles = {};
  for (const [role, r] of Object.entries(doc.roles ?? {})) {
    roles[role] = {
      candidates: r.candidates.map((alias) => ({
        alias,
        agent: models[alias].agent,
        model: models[alias].model ?? null,
        effort: models[alias].effort ?? null,
      })),
      differ_from: r.differ_from ?? null,
    };
  }
  return { roles, fallback: { max_chain: doc.fallback?.max_chain ?? DEFAULT_MAX_CHAIN } };
}

/**
 * Reads, parses and checks routing.toml.
 * @returns {Promise<{ source: string, exists: boolean, doc: any, problems: {where:string,message:string}[] }>}
 */
export async function readRouting(deps) {
  const source = routingPath(deps.env ?? {}, deps.homeDir);
  const text = await deps.readFile(source);
  if (text === null) return { source, exists: false, doc: null, problems: [] };
  let doc;
  try {
    doc = parseToml(text);
  } catch (err) {
    if (!(err instanceof TomlError)) throw err;
    return { source, exists: true, doc: null, problems: [{ where: `line ${err.line}`, message: err.message }] };
  }
  return { source, exists: true, doc, problems: shapeProblems(doc) };
}

/**
 * Loads the resolved routing, or null when routing.toml does not exist.
 * A file with problems is a usage error (2) pointing at `config check`.
 */
export async function loadRouting(deps) {
  const read = await readRouting(deps);
  if (!read.exists) return { source: read.source, routing: null };
  if (read.problems.length > 0) {
    const first = read.problems[0];
    throw new HerdrCosError("config", `routing.toml に誤りがあります（${first.where}: ${first.message}）`, {
      exit: EXIT.usage,
      hint: "herdr-cos config check で全部の問題を確かめてください",
    });
  }
  return { source: read.source, routing: resolveRouting(read.doc) };
}

// ---------------------------------------------------------------------------
// Commands: routing, config check, --skill
// ---------------------------------------------------------------------------

/** `herdr-cos routing [--role <役割>]` */
export async function routingCommand(deps, opts = {}) {
  const { source, routing } = await loadRouting(deps);
  if (!routing) {
    if (opts.role) {
      throw new HerdrCosError("no_routing", `routing.toml がありません: ${source}`, {
        exit: EXIT.usage,
        hint: copyHint(source),
      });
    }
    return { schema: RESULT_SCHEMA_ROUTING, ok: true, source: null, roles: {}, fallback: { max_chain: DEFAULT_MAX_CHAIN } };
  }
  let roles = routing.roles;
  if (opts.role) {
    const name = routingRoleOf(routing, opts.role);
    if (!name) throw unknownRole(opts.role, routing);
    roles = { [name]: routing.roles[name] };
  }
  return { schema: RESULT_SCHEMA_ROUTING, ok: true, source, roles, fallback: routing.fallback };
}

/**
 * Asks the core whether it can launch `agent`: `cos start --global --agent <a> --print --json`.
 * `--print` starts and records nothing.
 */
export async function coreKnowsAgent(deps, agent) {
  try {
    await callCore(deps, ["start", "--global", "--agent", agent, "--print"], "cos.launch-plan");
    return true;
  } catch (err) {
    if (err instanceof HerdrCosError && err.code === "unsupported_agent") return false;
    throw err;
  }
}

/** `herdr-cos config check` */
export async function configCheck(deps) {
  const read = await readRouting(deps);
  if (!read.exists) {
    return {
      schema: RESULT_SCHEMA_CONFIG_CHECK,
      ok: true,
      source: null,
      expected: read.source,
      problems: [],
      agents: [],
      hint: copyHint(read.source),
    };
  }
  const problems = [...read.problems];
  const agents = [];
  const models = read.doc && isTable(read.doc.models) ? read.doc.models : {};
  const byAgent = new Map();
  for (const [alias, m] of Object.entries(models)) {
    if (isTable(m) && typeof m.agent === "string" && m.agent) {
      if (!byAgent.has(m.agent)) byAgent.set(m.agent, []);
      byAgent.get(m.agent).push(alias);
    }
  }
  for (const [agent, aliases] of byAgent) {
    const known = await coreKnowsAgent(deps, agent);
    agents.push({ agent, known });
    if (!known) {
      for (const alias of aliases) {
        problems.push({ where: `models.${alias}.agent`, message: `エージェント ${agent} は cos が起動に対応していない` });
      }
    }
  }
  const ok = problems.length === 0;
  const result = { schema: RESULT_SCHEMA_CONFIG_CHECK, ok, source: read.source, problems, agents };
  if (!ok) result.exit = EXIT.usage;
  return result;
}

/** The procedure a role gets: the orchestrator's, the lead's, and one for every other role. */
export function guidePath(role) {
  const name = role === "orchestrator" || role === "lead" ? role : "worker";
  return fileURLToPath(new URL(`../skill/${name}.md`, import.meta.url));
}

/**
 * The role's procedure, then the user's delegation.md when it has text: the lead's first prompt
 * (--guide-file) and what `herdr-cos --skill` shows. A worker's first prompt gets none: it is its assignment only.
 */
export async function guideFiles(deps, role) {
  const guide = guidePath(role);
  if (typeof deps.readFile !== "function" || (await deps.readFile(guide)) === null) {
    throw new HerdrCosError("io", `手順のファイルがありません: ${guide}`);
  }
  const extra = delegationPath(deps.env, deps.homeDir);
  return (await deps.readFile(extra))?.trim() ? [guide, extra] : [guide];
}

/**
 * The one line a resumed lead gets when it starts a new conversation (--new, a retry, a lost conversation):
 * where the procedure and the approval rules are. A continued conversation gets nothing (the core decides).
 */
export function leadResumeEntry() {
  return fileURLToPath(new URL("../skill/lead-resume.md", import.meta.url));
}

/** `herdr-cos --skill [--role <役割>]`: what `guideFiles` adds. Without --role, the caller's (COS_ROLE), else the orchestrator's. */
export async function skillText(deps, role) {
  const files = await guideFiles(deps, role ?? (deps.env?.COS_ROLE || "orchestrator"));
  const texts = await Promise.all(files.map((f) => deps.readFile(f)));
  return `${texts.map((t) => t.trimEnd()).join("\n\n")}\n`;
}

// ---------------------------------------------------------------------------
// Choosing the agent for `worker start --role`
// ---------------------------------------------------------------------------

/** Role names made with --new carry a number (`impl-2`); routing is per base role. */
export function baseRole(role) {
  return String(role).replace(/-\d+$/, "");
}

/** The routing role for `role`: the exact name, else its base name. */
export function routingRoleOf(routing, role) {
  if (role in routing.roles) return role;
  const base = baseRole(role);
  return base in routing.roles ? base : null;
}

function unknownRole(role, routing) {
  return new HerdrCosError("unknown_role", `役割 ${role} が routing.toml の [roles] にありません`, {
    exit: EXIT.usage,
    hint: `--agent で指定するか [roles.${baseRole(role)}] を足してください（いまある役割: ${Object.keys(routing.roles).join(", ") || "なし"}）`,
  });
}

function sessionsOf(task) {
  return Array.isArray(task?.sessions) ? task.sessions : [];
}

/**
 * Agents that worked as `role` (or its numbered copies). The core does not record
 * whether a session got past a trust prompt or a usage limit, so one that was
 * replaced (`retry_of` names it) without leaving a report counts as not started.
 */
function agentsOfRole(task, role) {
  const out = new Set();
  const replaced = new Set(sessionsOf(task).map((s) => s?.retry_of));
  for (const s of sessionsOf(task)) {
    if (replaced.has(s?.id) && !s.report) continue;
    if (typeof s?.role === "string" && baseRole(s.role) === role && typeof s.agent === "string") out.add(s.agent);
  }
  return out;
}

/** The retry chain ending at `id`, newest first (follows `retry_of`). */
export function retryChain(task, id) {
  const byId = new Map(sessionsOf(task).map((s) => [s?.id, s]));
  const chain = [];
  let current = byId.get(id);
  while (current && !chain.includes(current)) {
    chain.push(current);
    current = typeof current.retry_of === "string" ? byId.get(current.retry_of) : undefined;
  }
  return chain;
}

/**
 * Picks the agent for `worker start`.
 *
 * - `--agent` wins (source "flag"); routing.toml is not needed.
 * - Otherwise the role's candidates from the top (source "routing"), skipping
 *   ones whose agent worked as the `differ_from` role (agentsOfRole).
 * - With `retryOf` (source "retry"): candidates after the failed session's
 *   one, skipping every agent already tried in its retry chain. A chain that
 *   reached `max_chain` stops with `retry_limit` (4).
 *
 * @param {{ routing: { roles: any, fallback: { max_chain: number } } | null, source?: string|null,
 *   role: string|null, task?: any, agent?: string, model?: string, effort?: string, retryOf?: string }} input
 * @returns {{ role: string, agent: string, model: string|null, effort: string|null, source: string,
 *   alias: string|null, candidates: string[], skipped: {alias:string, agent:string, reason:string}[],
 *   retry_of: string|null, chain: number }}
 */
export function chooseAgent(input) {
  const { routing, task } = input;
  let role = input.role ?? null;
  let failed = null;
  if (input.retryOf) {
    failed = sessionsOf(task).find((s) => s?.id === input.retryOf) ?? null;
    if (!failed) {
      throw new HerdrCosError("not_found", `--retry-of のセッション ${input.retryOf} がタスクにありません`, {
        exit: EXIT.usage,
        hint: "cos task show でセッション ID を確かめてください",
      });
    }
    if (!role) role = failed.role;
    else if (baseRole(role) !== baseRole(failed.role ?? "")) {
      throw new HerdrCosError("usage", `--role ${role} と --retry-of ${input.retryOf} の役割 ${failed.role} が違います`, {
        exit: EXIT.usage,
      });
    }
  }
  if (!role) throw new HerdrCosError("usage", "--role が必要です", { exit: EXIT.usage });

  if (input.agent) {
    return {
      role,
      agent: input.agent,
      model: input.model ?? null,
      effort: input.effort ?? null,
      source: "flag",
      alias: null,
      candidates: [],
      skipped: [],
      retry_of: input.retryOf ?? null,
      chain: failed ? retryChain(task, failed.id).length : 0,
    };
  }
  if (!routing) {
    const source = input.source ?? "routing.toml";
    throw new HerdrCosError("no_routing", `routing.toml がないので --agent でエージェントを指定してください（${source}）`, {
      exit: EXIT.usage,
      hint: `--agent <claude|codex|pi|antigravity> を付けるか、${copyHint(source)}`,
    });
  }

  const name = routingRoleOf(routing, role);
  if (!name) throw unknownRole(role, routing);
  const entry = routing.roles[name];
  const candidates = entry.candidates;
  const avoid = entry.differ_from ? agentsOfRole(task, entry.differ_from) : new Set();
  const skipped = [];

  let start = 0;
  let tried = new Set();
  let chainLength = 0;
  if (failed) {
    const chain = retryChain(task, failed.id);
    chainLength = chain.length;
    if (chainLength >= routing.fallback.max_chain) {
      throw new HerdrCosError(
        "retry_limit",
        `再試行の連鎖が上限 ${routing.fallback.max_chain} に達しました（${chain.map((s) => `${s.id}:${s.agent}`).reverse().join(" → ")}）`,
        { exit: EXIT.conflict, hint: "これ以上は自動で切り替えず、親へ知らせてください" },
      );
    }
    tried = new Set(chain.map((s) => s.agent).filter((a) => typeof a === "string"));
    const at = candidates.findIndex(
      (c) => c.agent === failed.agent && (failed.model == null || c.model == null || c.model === failed.model),
    );
    if (at !== -1) start = at + 1;
    for (const c of candidates.slice(0, start)) skipped.push({ alias: c.alias, agent: c.agent, reason: "before_retry" });
  }

  for (const c of candidates.slice(start)) {
    if (tried.has(c.agent)) {
      skipped.push({ alias: c.alias, agent: c.agent, reason: "retry" });
      continue;
    }
    if (avoid.has(c.agent)) {
      skipped.push({ alias: c.alias, agent: c.agent, reason: "differ_from" });
      continue;
    }
    return {
      role,
      agent: c.agent,
      model: c.model,
      effort: c.effort,
      source: failed ? "retry" : "routing",
      alias: c.alias,
      candidates: candidates.map((x) => x.alias),
      skipped,
      retry_of: failed ? failed.id : null,
      chain: chainLength,
    };
  }
  throw new HerdrCosError("no_candidate", `役割 ${role} に使える候補が残っていません`, {
    exit: EXIT.conflict,
    hint: `飛ばした候補: ${skipped.map((s) => `${s.alias}（${s.reason}）`).join("・")} --agent で明示するか routing.toml の候補を足してください`,
  });
}

/**
 * chooseAgent with routing.toml read from disk. Used by `worker start`.
 * routing.toml is read only when `--agent` is absent.
 */
export async function chooseWorkerAgent(deps, { role, task, agent, model, effort, retryOf }) {
  if (agent) return chooseAgent({ routing: null, role, task, agent, model, effort, retryOf });
  const { source, routing } = await loadRouting(deps);
  return chooseAgent({ routing, source, role, task, retryOf });
}

/** The first candidate of [roles.lead] for a new lead, or null (the core's default) without routing.toml or that role. */
export async function leadChoice(deps) {
  const { routing } = await loadRouting(deps);
  return routing?.roles.lead?.candidates[0] ?? null;
}

// ---------------------------------------------------------------------------
// Human output
// ---------------------------------------------------------------------------

export function routingSummary(result) {
  if (!result.source) return "routing.toml がありません（worker start には --agent が必要です）";
  const lines = [`${result.source}`];
  for (const [role, r] of Object.entries(result.roles)) {
    const list = r.candidates
      .map((c) => `${c.alias}=${c.agent}${c.model ? `/${c.model}` : ""}${c.effort ? `(${c.effort})` : ""}`)
      .join(" → ");
    lines.push(`  ${role}: ${list}${r.differ_from ? `  [${r.differ_from} と別]` : ""}`);
  }
  lines.push(`  再試行の連鎖の上限: ${result.fallback.max_chain}`);
  return lines.join("\n");
}

export function configCheckSummary(result) {
  if (!result.source) return `routing.toml がありません: ${result.expected}\n  ${result.hint}`;
  if (result.ok) return `${result.source}: 問題なし（エージェント: ${result.agents.map((a) => a.agent).join(", ")}）`;
  return [`${result.source}: 問題が ${result.problems.length} 件あります`, ...result.problems.map((p) => `  ${p.where}: ${p.message}`)].join("\n");
}
