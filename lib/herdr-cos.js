/**
 * herdr-cos: the Herdr App side of COS projects and tasks.
 *
 * Every command runs in the same order: ask the core (`cos ... --json`), then
 * arrange Herdr App spaces and tabs (`herdr-app ls` / `herdr-app do`), then
 * print one JSON object. The core decides locks, conflicts and records; this
 * layer only finds or makes the space and tab and starts `cos` inside them.
 *
 * Planning functions are pure (plain data in, plain data out) so the tests can
 * check naming, collisions and idempotency without a running window.
 */

import { workerChoice } from "./routing.js";

export const RESULT_SCHEMA_PROJECT = "herdr-cos.project/1";
export const RESULT_SCHEMA_TASK = "herdr-cos.task/1";
export const RESULT_SCHEMA_ERROR = "herdr-cos.error/1";

export const ORCHESTRATOR_TAB = "orchestrator";

/** Core schemas this layer understands, by name → supported major version. */
export const SUPPORTED_CORE_SCHEMAS = {
  "cos.project": 1,
  "cos.project-list": 1,
  "cos.task": 1,
  "cos.task-list": 1,
  "cos.error": 1,
  "cos.launch-plan": 1,
  "cos.clean-plan": 1,
};

export const EXIT = { ok: 0, runtime: 1, usage: 2, locked: 3, conflict: 4 };

export class HerdrCosError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {{ exit?: number, hint?: string, core?: any }} [extra]
   */
  constructor(code, message, extra = {}) {
    super(message);
    this.code = code;
    this.exit = extra.exit ?? EXIT.runtime;
    this.hint = extra.hint ?? null;
    this.core = extra.core ?? null;
  }
}

// ---------------------------------------------------------------------------
// Core JSON contract
// ---------------------------------------------------------------------------

/**
 * Splits `"cos.task/1"` into `{ name: "cos.task", major: 1 }`.
 * @param {unknown} schema
 */
export function parseSchema(schema) {
  if (typeof schema !== "string") return null;
  const m = /^([a-z0-9][a-z0-9.-]*)\/(\d+)$/.exec(schema);
  if (!m) return null;
  return { name: m[1], major: Number(m[2]) };
}

/**
 * Reads one core `--json` reply. Returns the parsed object when it is the
 * expected schema with ok:true and exit 0; throws HerdrCosError otherwise
 * (carrying the core's exit code and error object when it sent one).
 * @param {{ code: number, stdout: string, stderr: string }} res
 * @param {string} expected e.g. "cos.project"
 * @param {string} label the command, for messages
 */
export function readCoreReply(res, expected, label) {
  const exitCode = typeof res?.code === "number" ? res.code : EXIT.runtime;
  let data = null;
  try {
    data = JSON.parse(String(res?.stdout ?? "").trim());
  } catch {
    data = null;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    const stderr = String(res?.stderr ?? "").trim();
    throw new HerdrCosError(
      "core_output",
      `${label} が JSON を返しませんでした（終了コード ${exitCode}）`,
      { exit: exitCode === 0 ? EXIT.runtime : exitCode, hint: stderr ? stderr.slice(-400) : null },
    );
  }

  const schema = parseSchema(data.schema);
  if (!schema || !(schema.name in SUPPORTED_CORE_SCHEMAS)) {
    throw new HerdrCosError("schema", `${label} の schema を解釈できません: ${String(data.schema)}`, {
      exit: EXIT.runtime,
    });
  }
  if (schema.major !== SUPPORTED_CORE_SCHEMAS[schema.name]) {
    throw new HerdrCosError(
      "schema",
      `${label} の schema ${data.schema} には対応していません（対応: ${schema.name}/${SUPPORTED_CORE_SCHEMAS[schema.name]}）`,
      { exit: EXIT.runtime, hint: "cos-herdr-app と chief-of-staff の版を揃えてください" },
    );
  }

  if (schema.name === "cos.error" || data.ok === false || exitCode !== 0) {
    const err = data.error && typeof data.error === "object" ? data.error : {};
    const exit = Number.isInteger(data.exit) && data.exit !== 0 ? data.exit : exitCode || EXIT.runtime;
    throw new HerdrCosError(
      typeof err.code === "string" ? err.code : "core_failed",
      typeof err.message === "string" && err.message ? err.message : `${label} が失敗しました`,
      { exit, hint: typeof err.hint === "string" ? err.hint : null, core: data },
    );
  }

  if (schema.name !== expected) {
    throw new HerdrCosError("schema", `${label} は ${expected} を返すはずが ${data.schema} でした`, {
      exit: EXIT.runtime,
    });
  }
  return data;
}

/** The project record inside a `cos.project/1` reply. */
export function projectOf(reply) {
  const p = reply?.project;
  if (!p || typeof p.slug !== "string" || !p.slug) {
    throw new HerdrCosError("core_output", "cos.project に slug がありません");
  }
  if (typeof p.workspace !== "string" || !p.workspace.startsWith("/")) {
    throw new HerdrCosError("core_output", `cos.project の workspace が絶対パスではありません: ${String(p.workspace)}`);
  }
  return p;
}

/** The task record inside a `cos.task/1` reply. */
export function taskOf(reply) {
  const t = reply?.task;
  if (!t || typeof t.id !== "string" || !t.id) {
    throw new HerdrCosError("core_output", "cos.task に id がありません");
  }
  return t;
}

/** Whether the core says the orchestrator of this project is running (its lock is held). */
export function orchestratorRunning(project) {
  return project?.orchestrator?.running === true;
}

/** Running sessions of a task (`cos.task/1` `sessions[]` with `running: true`). */
export function runningSessions(task) {
  return (Array.isArray(task?.sessions) ? task.sessions : []).filter((s) => s?.running === true);
}

/** Whether any session of the task is running. */
export function taskRunning(task) {
  return runningSessions(task).length > 0;
}

/**
 * The tab of `space` holding a running session of `task` (matched by recorded
 * `host_env.HC_TERMINAL_ID`). Returns null when none matches.
 * @param {any} space
 * @param {any} task
 * @param {{ role?: string|null }} [opts]
 */
export function locateTaskTab(space, task, { role = null } = {}) {
  if (!space) return null;
  const terminals = new Set(
    runningSessions(task)
      .filter((s) => !role || s.role === role)
      .map((s) => s?.host_env?.HC_TERMINAL_ID)
      .filter((t) => typeof t === "string" && t),
  );
  if (terminals.size === 0) return null;
  const tabs = Array.isArray(space.tabs) ? space.tabs : [];
  const hits = tabs.filter((tab) =>
    (Array.isArray(tab?.terminals) ? tab.terminals : []).some((t) => terminals.has(t?.terminal)),
  );
  if (hits.length === 0) return null;
  return (hits.find((t) => t?.name === task.id) ?? hits[0]).id;
}

// ---------------------------------------------------------------------------
// Naming (design 6.2 / 6.3)
// ---------------------------------------------------------------------------

/**
 * `base`, else `base-2`, `base-3`, … whichever no name in `taken` uses.
 * @param {string} base
 * @param {Iterable<string|null|undefined>} taken
 */
export function uniqueName(base, taken) {
  const used = new Set();
  for (const n of taken) if (typeof n === "string") used.add(n);
  if (!used.has(base)) return base;
  for (let i = 2; ; i++) {
    const candidate = `${base}-${i}`;
    if (!used.has(candidate)) return candidate;
  }
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

/**
 * Task ID from a title when the person gives none: `<short-ascii-name>-<YYYYMMDD>`.
 * Returns null when the title has no ASCII letters or digits to build a name from.
 * @param {string} title
 * @param {Date} date local date
 */
export function deriveTaskId(title, date) {
  const words = String(title ?? "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  if (words.length === 0) return null;
  let name = "";
  for (const w of words.slice(0, 4)) {
    const next = name ? `${name}-${w}` : w;
    if (next.length > 32) break;
    name = next;
  }
  if (!name) name = words[0].slice(0, 32);
  const stamp = `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}`;
  return `${name}-${stamp}`;
}

// ---------------------------------------------------------------------------
// Finding spaces and tabs in `herdr-app ls`
// ---------------------------------------------------------------------------

/** Normalizes a folder for comparison: absolute, no trailing slash. */
export function normalizeFolder(folder, homeDir = "") {
  if (typeof folder !== "string" || !folder) return null;
  let f = folder;
  if (homeDir && (f === "~" || f.startsWith("~/"))) f = homeDir.replace(/\/+$/, "") + f.slice(1);
  if (f.length > 1) f = f.replace(/\/+$/, "");
  return f;
}

function isLocal(space) {
  return space?.machine == null || space.machine === "";
}

/**
 * The space that belongs to a project folder: a local space whose folder is the
 * workspace. Among several, the one named after the slug wins, then the first.
 * The name alone never matches (design 6.3: decide by folder/ID, names are for display).
 * @param {any[]} spaces from `herdr-app ls`
 * @param {string} workspace
 * @param {string} slug
 * @param {{ homeDir?: string, sameFolder?: (a: string, b: string) => boolean }} [opts]
 */
export function findProjectSpace(spaces, workspace, slug, opts = {}) {
  const want = normalizeFolder(workspace, opts.homeDir);
  const same = opts.sameFolder ?? ((a, b) => a === b);
  const matches = (Array.isArray(spaces) ? spaces : []).filter(
    (s) => isLocal(s) && want && same(normalizeFolder(s.folder, opts.homeDir) ?? "", want),
  );
  if (matches.length === 0) return null;
  return matches.find((s) => s.name === slug) ?? matches[0];
}

/** A tab in a space by exact name. */
export function findTab(space, name) {
  return (Array.isArray(space?.tabs) ? space.tabs : []).find((t) => t?.name === name) ?? null;
}

function spaceNames(spaces) {
  return (Array.isArray(spaces) ? spaces : []).map((s) => s?.name);
}

function tabNames(space) {
  return (Array.isArray(space?.tabs) ? space.tabs : []).map((t) => t?.name);
}

// ---------------------------------------------------------------------------
// Plans
// ---------------------------------------------------------------------------

/** `orchestrator` or a numbered `orchestrator-N` this layer may have made. */
export function isOrchestratorTabName(name) {
  return typeof name === "string" && /^orchestrator(-\d+)?$/.test(name);
}

/** Upper bound for a whole pid lookup (hc get for every terminal, ps for the parents). */
export const LOCATE_TIMEOUT_MS = 5000;

/**
 * The tab of `space` whose terminal runs the process holding a core lock
 * (`pid` from cos.project `orchestrator`). A terminal
 * matches when its own pid or its foreground pid is the lock pid or one of its
 * ancestors. Tabs for which `prefer(name)` is true win a tie. All terminals are
 * asked at once and the whole lookup gives up after `deps.locateTimeoutMs`
 * (default LOCATE_TIMEOUT_MS), so a silent hc server costs one bounded wait.
 * Returns null when nothing matches or the host can't be asked (the caller then
 * claims no tab).
 * @param {{ terminalInfo?: (address: string) => Promise<{pid?: number|null, foregroundPid?: number|null}|null>,
 *   processAncestors?: (pid: number) => Promise<number[]>, locateTimeoutMs?: number }} deps
 * @param {(name: string) => boolean} [prefer]
 */
export async function locateTabByPid(deps, space, pid, prefer = () => false) {
  if (!space || !Number.isInteger(pid) || typeof deps.terminalInfo !== "function") return null;
  const limit = Number.isFinite(deps.locateTimeoutMs) ? deps.locateTimeoutMs : LOCATE_TIMEOUT_MS;
  let timer = null;
  const deadline = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), limit);
  });
  try {
    return await Promise.race([deadline, matchTab(deps, space, pid, prefer)]);
  } finally {
    clearTimeout(timer);
  }
}

async function matchTab(deps, space, pid, prefer) {
  const ancestors =
    typeof deps.processAncestors === "function"
      ? deps.processAncestors(pid).catch(() => [])
      : Promise.resolve([]);
  const entries = [];
  for (const tab of Array.isArray(space.tabs) ? space.tabs : []) {
    for (const term of Array.isArray(tab?.terminals) ? tab.terminals : []) {
      if (typeof term?.terminal === "string") entries.push({ tab, address: term.terminal });
    }
  }
  const [chain, infos] = await Promise.all([
    ancestors,
    Promise.all(entries.map((e) => Promise.resolve().then(() => deps.terminalInfo(e.address)).catch(() => null))),
  ]);
  const owners = new Set([pid, ...(Array.isArray(chain) ? chain : [])].filter(Number.isInteger));
  const hits = entries
    .filter((e, i) => infos[i] && (owners.has(infos[i].pid) || owners.has(infos[i].foregroundPid)))
    .map((e) => e.tab);
  if (hits.length === 0) return null;
  return (hits.find((t) => prefer(t?.name)) ?? hits[0]).id;
}

/** The orchestrator's tab by its lock pid (orchestrator-named tabs first). */
export function locateOrchestratorTab(deps, space, pid) {
  return locateTabByPid(deps, space, pid, isOrchestratorTabName);
}

/**
 * argv that starts the orchestrator inside a tab; `resume`: its previous conversation. No procedure is added to its
 * first prompt: the managed block in ~/COS/AGENTS.md points it to `herdr-cos --skill --role orchestrator`.
 */
export function orchestratorArgv(cosBin, slug, { resume = false } = {}) {
  return [cosBin, "start", "--project", slug, ...(resume ? ["--resume"] : [])];
}

/** `--agent` and what comes with it, from a routing.toml candidate. */
function choiceArgs(choice) {
  if (!choice) return [];
  return ["--agent", choice.agent, ...(choice.model ? ["--model", choice.model] : []), ...(choice.effort ? ["--effort", choice.effort] : [])];
}

/** argv that starts a task worker inside a tab. No --guide-file: workers receive only their assignment. */
export function workerStartArgv(cosBin, taskId, slug, choice = null, role = "worker") {
  return [cosBin, "task", "start", taskId, "--project", slug, "--role", role, ...choiceArgs(choice)];
}

/**
 * argv that resumes a task worker (the core picks the conversation to continue). `retry`: `{ of, choice }`, another
 * agent in its place; `fresh`: a new conversation. No --guide-file / --guide-file-on-new: workers receive no COS guides.
 */
export function resumeArgv(cosBin, taskId, slug, { role = "worker", promptFile = null, retry = null, fresh = false } = {}) {
  const replace = retry ? [...choiceArgs(retry.choice), "--retry-of", retry.of] : [];
  const prompt = promptFile ? ["--prompt-file", promptFile] : [];
  return [cosBin, "task", "resume", taskId, "--project", slug, "--role", role, ...(fresh ? ["--new"] : []), ...replace, ...prompt];
}

/**
 * The login shell wrap `tab.new` applies to its argv: run argv, then stay as
 * a shell. `pane.split` runs argv as it is (stage 0), so panes get it here.
 */
export const LOGIN_SHELL = "/bin/zsh";
export function loginShellArgv(argv, shell = LOGIN_SHELL) {
  return [shell, "-lic", '"$@"; exec "$0" -li', shell, ...argv];
}

/**
 * hc label that carries a pane's display name. `herdr-app ls` does not show
 * names given with `pane.rename` (its `name` is the hc terminal's, which
 * cannot hold a colon), so the name is also put on the terminal's labels.
 */
export const PANE_NAME_LABEL = "cos.pane";

/**
 * Names a pane `name` (`pane.rename`) and labels its terminal with the same
 * name. Never fails: the program already runs, so a missing name is only
 * recorded in the returned steps.
 */
export async function namePane(deps, { pane, terminal, name }) {
  const steps = [];
  if (pane) {
    const args = { pane, name };
    try {
      steps.push({ command: "pane.rename", args, reply: await runHerdr(deps, "pane.rename", args) });
    } catch (err) {
      steps.push({ command: "pane.rename", args, error: String(err?.message ?? err) });
    }
  }
  if (terminal && typeof deps.hcLabel === "function") {
    const args = { terminal, label: `${PANE_NAME_LABEL}=${name}` };
    try {
      await deps.hcLabel(terminal, args.label);
      steps.push({ command: "hc label", args });
    } catch (err) {
      steps.push({ command: "hc label", args, error: String(err?.message ?? err) });
    }
  }
  return steps;
}

/** A pane's display name: `herdr-app ls`'s name, else the terminal's PANE_NAME_LABEL. */
export async function paneNameOf(deps, entry) {
  if (typeof entry?.name === "string" && entry.name) return entry.name;
  if (typeof entry?.terminal !== "string" || typeof deps.terminalInfo !== "function") return null;
  try {
    const info = await deps.terminalInfo(entry.terminal);
    const label = info?.labels?.[PANE_NAME_LABEL];
    return typeof label === "string" && label ? label : null;
  } catch {
    return null;
  }
}

/** The first pane ID of a tab in `herdr-app ls`, or null. */
function firstPane(tab) {
  const t = (Array.isArray(tab?.terminals) ? tab.terminals : []).find((x) => typeof x?.pane === "string");
  return t ? t.pane : null;
}

/**
 * What `project open` does to the window.
 * `runningTabId` is the tab whose terminal holds the orchestrator's process
 * (found by `locateOrchestratorTab` from the core's lock pid); the tab name is
 * never trusted for this, since a stopped `orchestrator` tab can sit beside a
 * running `orchestrator-2`. `reuse` is the tab a stopped orchestrator left (project.js): it
 * is started in a new pane there; while it is still `launching`, the tab is only selected.
 * @param {{ project: any, spaces: any[], argv: string[], runningTabId?: string|null,
 *   reuse?: { tab: any, pane: string, launching: boolean }|null, homeDir?: string, sameFolder?: Function }} input
 * @returns {{ steps: {command: string, args: Record<string, unknown>}[], space: any, tab: any, orchestrator: string }}
 */
export function planProjectOpen({ project, spaces, argv, runningTabId = null, reuse = null, homeDir, sameFolder }) {
  const slug = project.slug;
  const workspace = normalizeFolder(project.workspace, homeDir);
  const running = orchestratorRunning(project);
  const space = findProjectSpace(spaces, workspace, slug, { homeDir, sameFolder });

  if (space) {
    const steps = [{ command: "space.select", args: { id: space.id } }];
    const spaceOut = { id: space.id, name: space.name, folder: workspace, created: false };
    if (running) {
      const runningTab = runningTabId
        ? (Array.isArray(space.tabs) ? space.tabs : []).find((t) => t?.id === runningTabId) ?? null
        : null;
      if (runningTab) {
        steps.push({ command: "tab.select", args: { id: runningTab.id } });
        return {
          steps,
          space: spaceOut,
          tab: { id: runningTab.id, name: runningTab.name, created: false },
          orchestrator: "running",
        };
      }
      // Running, but no tab in this space holds it: elsewhere (another host
      // or space) or not traceable. Select the space only and claim no tab.
      const hasOrchTab = (Array.isArray(space.tabs) ? space.tabs : []).some((t) => isOrchestratorTabName(t?.name));
      return { steps, space: spaceOut, tab: null, orchestrator: hasOrchTab ? "running_unlocated" : "running_elsewhere" };
    }
    if (reuse) {
      steps.push({ command: "tab.select", args: { id: reuse.tab.id } });
      if (!reuse.launching) steps.push({ command: "pane.split", args: { pane: reuse.pane, direction: "right", argv: loginShellArgv(argv) } });
      return {
        steps,
        space: spaceOut,
        tab: { id: reuse.tab.id, name: reuse.tab.name, created: false },
        orchestrator: reuse.launching ? "running" : "started",
      };
    }
    const name = uniqueName(ORCHESTRATOR_TAB, tabNames(space));
    steps.push({ command: "tab.new", args: { space: space.id, name, folder: workspace, argv } });
    return {
      steps,
      space: spaceOut,
      tab: { id: null, name, created: true },
      orchestrator: "started",
    };
  }

  const name = uniqueName(slug, spaceNames(spaces));
  if (running) {
    // The orchestrator runs somewhere else (another host); open the space with a shell only.
    return {
      steps: [{ command: "space.new", args: { name, folder: workspace } }],
      space: { id: null, name, folder: workspace, created: true },
      tab: null,
      orchestrator: "running_elsewhere",
    };
  }
  return {
    steps: [{ command: "space.new", args: { name, folder: workspace, tab: ORCHESTRATOR_TAB, argv } }],
    space: { id: null, name, folder: workspace, created: true },
    tab: { id: null, name: ORCHESTRATOR_TAB, created: true },
    orchestrator: "started",
  };
}

/**
 * What `task open` / `task resume` does to the window.
 * `runningTabId` is the tab holding a running session of the task (from
 * `locateTaskTab`). While the target worker runs, only that tab is selected; a
 * tab that merely carries the task's name may be a stopped one and is not
 * claimed. When stopped, a tab named after the task is selected (or split on
 * resume).
 */
export function planTaskOpen({
  task,
  project,
  spaces,
  cosBin,
  role = "worker",
  targetRunning = null,
  runningTabId = null,
  homeDir,
  sameFolder,
  resume = false,
  fresh = false,
  promptFile = null,
  choice = null,
  retry = null,
}) {
  const slug = project.slug;
  const workspace = normalizeFolder(project.workspace, homeDir);
  const running = targetRunning ?? taskRunning(task);
  const argv = resume
    ? resumeArgv(cosBin, task.id, slug, { role, promptFile, retry, fresh })
    : workerStartArgv(cosBin, task.id, slug, choice, role);
  const started = resume ? "resumed" : "started";
  const space = findProjectSpace(spaces, workspace, slug, { homeDir, sameFolder });

  if (space) {
    const steps = [{ command: "space.select", args: { id: space.id } }];
    const spaceOut = { id: space.id, name: space.name, folder: workspace, created: false };
    // `task retry` knows the worker's tab, also when it was renamed.
    const namedTab = (retry?.tab ? space.tabs?.find((t) => t?.id === retry.tab) : null) ?? findTab(space, task.id);
    if (running) {
      const runningTab = runningTabId
        ? (Array.isArray(space.tabs) ? space.tabs : []).find((t) => t?.id === runningTabId) ?? null
        : null;
      if (runningTab) {
        steps.push({ command: "tab.select", args: { id: runningTab.id } });
        return {
          steps,
          space: spaceOut,
          tab: { id: runningTab.id, name: runningTab.name, created: false },
          worker: "running",
        };
      }
      // A session is running but no terminal here holds it: never claim the
      // same-named tab (it may be a stopped one) and never start a duplicate.
      return { steps, space: spaceOut, tab: null, worker: namedTab ? "running_unlocated" : "running_elsewhere" };
    }
    if (namedTab) {
      steps.push({ command: "tab.select", args: { id: namedTab.id } });
      const pane = resume ? firstPane(namedTab) : null;
      if (pane) {
        // Resume inside the task's own tab: a new pane beside its stopped one.
        steps.push({ command: "pane.split", args: { pane, direction: "right", argv: loginShellArgv(argv) } });
      }
      return {
        steps,
        space: spaceOut,
        tab: { id: namedTab.id, name: namedTab.name, created: false },
        worker: pane ? started : "stopped",
      };
    }
    steps.push({ command: "tab.new", args: { space: space.id, name: task.id, folder: workspace, argv } });
    return {
      steps,
      space: spaceOut,
      tab: { id: null, name: task.id, created: true },
      worker: started,
    };
  }

  if (running) {
    return { steps: [], space: null, tab: null, worker: "running_elsewhere" };
  }
  const name = uniqueName(slug, spaceNames(spaces));
  return {
    steps: [{ command: "space.new", args: { name, folder: workspace, tab: task.id, argv } }],
    space: { id: null, name, folder: workspace, created: true },
    tab: { id: null, name: task.id, created: true },
    worker: started,
  };
}

// ---------------------------------------------------------------------------
// Running against the core and the window
// ---------------------------------------------------------------------------

/**
 * @typedef {{ code: number, stdout: string, stderr: string }} ExecResult
 * @typedef {{
 *   runCos: (args: string[]) => Promise<ExecResult>,
 *   herdrApp: (args: string[]) => Promise<ExecResult>,
 *   cosBin: string,
 *   homeDir?: string,
 *   sameFolder?: (a: string, b: string) => boolean,
 *   now?: () => Date,
 * }} Deps
 */

/** Reads the window's spaces (`herdr-app ls`). */
export async function listSpaces(deps) {
  let res;
  try {
    res = await deps.herdrApp(["ls"]);
  } catch (err) {
    throw new HerdrCosError("herdr_unavailable", `herdr-app を実行できません: ${String(err?.message ?? err)}`, {
      hint: "Herdr App の中（またはインストール済みの端末）で実行してください",
    });
  }
  let data = null;
  try {
    data = JSON.parse(String(res.stdout ?? "").trim());
  } catch {}
  if (res.code !== 0 || !data || !Array.isArray(data.spaces)) {
    throw new HerdrCosError(
      "herdr_unavailable",
      `herdr-app ls が失敗しました: ${String(data?.error ?? res.stderr ?? "").trim() || `終了コード ${res.code}`}`,
      { hint: "Herdr App のウィンドウが開いているか確かめてください" },
    );
  }
  return data.spaces;
}

/** Runs one `herdr-app do <command> <json>` and returns its parsed reply. */
export async function runHerdr(deps, command, args) {
  let res;
  try {
    res = await deps.herdrApp(["do", command, JSON.stringify(args)]);
  } catch (err) {
    throw new HerdrCosError("herdr_failed", `herdr-app do ${command} を実行できません: ${String(err?.message ?? err)}`);
  }
  let data = null;
  try {
    data = JSON.parse(String(res.stdout ?? "").trim());
  } catch {}
  if (res.code !== 0 || (data && typeof data === "object" && "error" in data)) {
    const msg = String(data?.error ?? res.stderr ?? "").trim() || `終了コード ${res.code}`;
    throw new HerdrCosError("herdr_failed", `herdr-app do ${command} が失敗しました: ${msg}`);
  }
  return data ?? {};
}

export async function executeSteps(deps, plan) {
  const done = [];
  for (const step of plan.steps) {
    try {
      const reply = await runHerdr(deps, step.command, step.args);
      done.push({ command: step.command, args: step.args, reply });
      if (step.command === "space.new" && plan.space) {
        if (typeof reply.space === "string") plan.space.id = reply.space;
        if (plan.tab && typeof reply.tab === "string") plan.tab.id = reply.tab;
      }
      if (step.command === "tab.new" && plan.tab && typeof reply.tab === "string") plan.tab.id = reply.tab;
    } catch (err) {
      if (err instanceof HerdrCosError) err.steps = done;
      throw err;
    }
  }
  return done;
}

/** Calls `cos <args> --json` and reads the reply as `expected`. */
export async function callCore(deps, args, expected) {
  const full = [...args, "--json"];
  let res;
  try {
    res = await deps.runCos(full);
  } catch (err) {
    throw new HerdrCosError("core_unavailable", `cos を実行できません: ${String(err?.message ?? err)}`, {
      hint: "chief-of-staff の cos をインストールするか HERDR_COS_CORE でパスを指定してください",
    });
  }
  return readCoreReply(res, expected, `cos ${args.slice(0, 2).join(" ")}`);
}

export function coreSummary(reply) {
  const out = { schema: reply.schema };
  if (typeof reply.created === "boolean") out.created = reply.created;
  return out;
}

/** Opens (or selects) the task's tab and starts or resumes its worker, from a cos.task reply. */
export async function openTaskFrom(deps, reply, action, { resume = false, fresh = false, role = null, promptFile = null, retry = null } = {}) {
  const task = taskOf(reply);
  if (task.scope === "global" || !task.project) {
    throw new HerdrCosError("unsupported", "全体用タスク（--global）は Herdr App のタブに対応していません", {
      exit: EXIT.usage,
      hint: "プロジェクトのタスクとして作るか cos task start を端末で使ってください",
    });
  }
  const sessions = Array.isArray(task.sessions) ? task.sessions : [];
  const targetRole = role ?? (resume
    ? (sessions.some((s) => s?.role === "worker") ? "worker" : (sessions.at(-1)?.role ?? "worker"))
    : "worker");
  const targetRunning = role
    ? runningSessions(task).some((s) => s.role === targetRole)
    : taskRunning(task);

  const projectReply = await callCore(deps, ["project", "show", task.project], "cos.project");
  const project = projectOf(projectReply);
  const spaces = await listSpaces(deps);
  let runningTabId = null;
  if (targetRunning) {
    const space = findProjectSpace(spaces, normalizeFolder(project.workspace, deps.homeDir), project.slug, {
      homeDir: deps.homeDir,
      sameFolder: deps.sameFolder,
    });
    runningTabId = locateTaskTab(space, task, { role });
  }
  let launch = null;
  if (resume && !targetRunning) {
    // The core checks the resume (status, agent, worktrees) before any tab or pane exists.
    launch = await callCore(
      deps,
      [...resumeArgv(deps.cosBin, task.id, project.slug, { role: targetRole, promptFile, retry, fresh }).slice(1), "--print"],
      "cos.launch-plan",
    );
  }
  const plan = planTaskOpen({
    task,
    role: targetRole,
    targetRunning,
    choice: resume || targetRunning ? null : await workerChoice(deps, targetRole),
    promptFile,
    project,
    spaces,
    runningTabId,
    resume,
    fresh,
    retry,
    cosBin: deps.cosBin,
    homeDir: deps.homeDir,
    sameFolder: deps.sameFolder,
  });
  const before = new Set(sessions.map((s) => s?.id));
  const steps = await executeSteps(deps, plan);
  let session = null;
  if (resume && plan.worker === "resumed") {
    steps.push(...(await nameResumedWorker(deps, steps, launch, targetRole)));
    const made = [...steps].reverse().find((s) => ["pane.split", "tab.new", "space.new"].includes(s.command));
    const terminal = typeof made?.reply?.terminal === "string" ? made.reply.terminal : null;
    session = await waitForWorker(deps, task.id, project.slug, targetRole, terminal, before);
  }
  return {
    schema: RESULT_SCHEMA_TASK,
    ok: true,
    action,
    task: { id: task.id, project: task.project, status: task.status ?? null, title: task.title ?? null },
    project: { slug: project.slug, workspace: project.workspace },
    core: coreSummary(reply),
    space: plan.space,
    tab: plan.tab,
    worker: plan.worker,
    ...(resume ? { resume: resumeOf(launch), session, hint: fresh && !launch ? endFirst("ワーカー") : null } : {}),
    steps,
  };
}

/** What `resume --new` says when the session still runs: it never ends one. */
export function endFirst(who) {
  return `${who}が動いているので、そのままにしました。新しい会話にするには、終わらせてから（claude なら /exit、codex・pi なら /quit）もう一度実行してください`;
}

/** How long a resumed worker may take to be recorded (a login shell starts first). */
const WORKER_WAIT_MS = 15000;

/** The resumed worker's session once the core records it, so a `task wait` right after sees it running; else null. */
async function waitForWorker(deps, taskId, slug, role, terminal, before) {
  const end = Date.now() + (Number.isFinite(deps.sessionWaitMs) ? deps.sessionWaitMs : WORKER_WAIT_MS);
  for (;;) {
    try {
      const task = taskOf(await callCore(deps, ["task", "show", taskId, "--project", slug], "cos.task"));
      const fresh = runningSessions(task).filter((s) => !before.has(s.id) && s.role === role);
      const hit = (terminal && fresh.find((s) => s.host_env?.HC_TERMINAL_ID === terminal)) || fresh.at(-1);
      if (hit) return hit.id;
    } catch {
      // The worker is already starting; only its ID is missing.
    }
    if (Date.now() >= end) return null;
    await new Promise((r) => setTimeout(r, 500));
  }
}

/**
 * Names the pane the resumed worker runs in `<role>:<agent>` (the stopped worker's
 * pane is left as it is). The pane comes from the `pane.split`/`tab.new`/
 * `space.new` reply, else from `herdr-app ls` by the reply's terminal.
 */
async function nameResumedWorker(deps, steps, launch, role) {
  const made = [...steps].reverse().find((s) => ["pane.split", "tab.new", "space.new"].includes(s.command));
  if (!made) return [];
  let pane = typeof made.reply?.pane === "string" ? made.reply.pane : null;
  const terminal = typeof made.reply?.terminal === "string" ? made.reply.terminal : null;
  if (!pane && terminal) {
    try {
      for (const space of await listSpaces(deps)) {
        for (const tab of space.tabs ?? []) {
          const hit = (tab.terminals ?? []).find((t) => t?.terminal === terminal);
          if (hit?.pane) pane = hit.pane;
        }
      }
    } catch {
      pane = null;
    }
  }
  const agent = typeof launch?.record?.agent === "string" ? launch.record.agent : "agent";
  const labelRole = typeof launch?.record?.role === "string" ? launch.record.role : role;
  return namePane(deps, { pane, terminal, name: `${labelRole}:${agent}` });
}

/** What the core said it will resume: the previous session and whether the conversation continues. */
function resumeOf(launch) {
  if (!launch) return null;
  const r = launch.resume && typeof launch.resume === "object" ? launch.resume : {};
  return {
    from: typeof r.from === "string" ? r.from : null,
    conversation: r.conversation === true,
    status: typeof r.status === "string" ? r.status : null,
    worktrees: Array.isArray(r.worktrees) ? r.worktrees.map((w) => w?.path ?? null) : [],
    agent: typeof launch.record?.agent === "string" ? launch.record.agent : null,
  };
}

function projectArgs(opts) {
  return opts.project ? ["--project", opts.project] : [];
}

/** @param {{ project?: string, role?: string }} opts */
export async function taskOpen(deps, taskId, opts = {}) {
  const reply = await callCore(deps, ["task", "show", taskId, ...projectArgs(opts)], "cos.task");
  return openTaskFrom(deps, reply, "task open", { role: opts.role ?? null });
}

/**
 * `task resume`: like `task open`, but the worker is started with `cos task resume`.
 * A running worker is only selected; a stopped task tab gets the resumed worker in a
 * new pane; without a tab, `tab.new` makes one.
 * @param {{ project?: string, role?: string, promptFile?: string, new?: boolean }} opts new: without the previous conversation
 */
export async function taskResume(deps, taskId, opts = {}) {
  const reply = await callCore(deps, ["task", "show", taskId, ...projectArgs(opts)], "cos.task");
  return openTaskFrom(deps, reply, "task resume", {
    resume: true,
    fresh: opts.new === true,
    role: opts.role ?? null,
    promptFile: opts.promptFile,
  });
}

/**
 * @param {string|null} taskId null: derive from the title (6.2)
 * @param {{ project?: string, title?: string, repo?: string[], base?: string, branch?: string,
 *   noWorktree?: boolean, brief?: string, role?: string }} opts
 */
export async function taskNew(deps, taskId, opts = {}) {
  let id = taskId;
  if (!id) {
    id = opts.title ? deriveTaskId(opts.title, (deps.now ?? (() => new Date()))()) : null;
    if (!id) {
      throw new HerdrCosError("usage", "タスク ID を指定してください（タイトルから英数字の名前を作れません）", {
        exit: EXIT.usage,
      });
    }
  }
  const args = ["task", "new", id, ...projectArgs(opts)];
  if (opts.title) args.push("--title", opts.title);
  for (const r of opts.repo ?? []) args.push("--repo", r);
  if (opts.base) args.push("--base", opts.base);
  if (opts.branch) args.push("--branch", opts.branch);
  if (opts.noWorktree) args.push("--no-worktree");
  if (opts.brief) args.push("--brief", opts.brief);
  const reply = await callCore(deps, args, "cos.task");
  return openTaskFrom(deps, reply, "task new", { role: opts.role ?? null });
}

/** The JSON printed for a failure. */
export function errorResult(err) {
  if (err instanceof HerdrCosError) {
    return {
      schema: RESULT_SCHEMA_ERROR,
      ok: false,
      error: { code: err.code, message: err.message, hint: err.hint },
      exit: err.exit,
      core: err.core ?? null,
      ...(err.sessions ? { sessions: err.sessions } : {}),
      steps: err.steps ?? [],
    };
  }
  return {
    schema: RESULT_SCHEMA_ERROR,
    ok: false,
    error: { code: "internal", message: String(err?.stack ?? err), hint: null },
    exit: EXIT.runtime,
    core: null,
    steps: [],
  };
}

const WORKER_TEXT = {
  started: "ワーカーを起動しました",
  resumed: "ワーカーを再開しました",
  replaced: "ワーカーを次の候補に替えました",
  running: "ワーカーは稼働中です（既存のタブを選びました）",
  running_unlocated: "ワーカーは稼働中ですが、そのタブを特定できませんでした（スペースだけ選びました）",
  stopped: "既存のタブを選びました（ワーカーは停止中）",
  running_elsewhere: "ワーカーは別の場所で稼働中です（タブは作っていません）",
};
const ORCH_TEXT = {
  started: "オーケストレーターを新しい会話で起動しました",
  resumed: "オーケストレーターを前の会話の続きから起動しました",
  running: "オーケストレーターは稼働中です（既存のタブを選びました）",
  running_elsewhere: "オーケストレーターは別の場所で稼働中です（タブは作っていません）",
  running_unlocated: "オーケストレーターは稼働中ですが、そのタブを特定できませんでした（スペースだけ選びました）",
};

/** One or two lines for people (without --json). */
export function humanSummary(result) {
  if (!result.ok) {
    const lines = [`herdr-cos: ${result.error.message}`];
    if (result.error.hint) lines.push(`  ${result.error.hint}`);
    return lines.join("\n");
  }
  const spaceText = result.space
    ? `スペース ${result.space.name}${result.space.created ? "（新規）" : ""}`
    : "スペースなし";
  const tabText = result.tab ? ` / タブ ${result.tab.name}${result.tab.created ? "（新規）" : ""}` : "";
  const hint = result.hint ? `\n  ${result.hint}` : "";
  if (result.schema === RESULT_SCHEMA_TASK) {
    const conv = result.retry ? `（${result.retry.from}:${result.retry.from_agent} → ${result.session}:${result.retry.agent}）` : result.resume ? `（${result.resume.conversation ? `${result.resume.from} の会話を続ける` : "新しい会話で再開"}${result.resume.worktrees.length > 0 ? "・worktree を作り直す" : ""}）` : "";
    return `${result.task.id}: ${spaceText}${tabText} — ${WORKER_TEXT[result.worker] ?? result.worker}${conv}${hint}`;
  }
  return `${result.project.slug}: ${spaceText}${tabText} — ${ORCH_TEXT[result.orchestrator] ?? result.orchestrator}${hint}`;
}
