/**
 * Workers inside a task's tab (`worker start`) and finishing a task (`task done`).
 *
 * In the 2-layer model (orchestrator -> workers), `worker start` can be run from
 * the orchestrator's tab or any terminal: it finds the task's tab in the
 * project's space (never an orchestrator tab) and splits a pane there — or
 * creates the task's tab / project space when none exists yet — and runs
 * `cos task start <task> --role <役割> …` wrapped in a login shell when split.
 * The pane is named `<役割>:<エージェント>` with `pane.rename` and the terminal
 * gets the same name as the `cos.pane` label (see namePane).
 * No --guide-file is passed: workers receive only their assignment.
 */
import {
  EXIT,
  HerdrCosError,
  callCore,
  findProjectSpace,
  isOrchestratorTabName,
  listSpaces,
  locateOrchestratorTab,
  loginShellArgv,
  namePane,
  normalizeFolder,
  orchestratorRunning,
  paneNameOf,
  projectOf,
  runHerdr,
  taskOf,
  uniqueName,
} from "./herdr-cos.js";
import { isAbsolute, resolve } from "node:path";
import { baseRole, chooseWorkerAgent } from "./routing.js";

export const RESULT_SCHEMA_WORKER = "herdr-cos.worker/1";
export const RESULT_SCHEMA_DONE = "herdr-cos.task-done/1";

/** How long `worker start` waits for the core to record the new session. */
export const SESSION_WAIT_MS = 5000;
const SESSION_POLL_MS = 500;

function sessionsOf(task) {
  return Array.isArray(task?.sessions) ? task.sessions : [];
}

/** Every pane of the window as `{ space, tab, entry }`, entry being a tab's `terminals[]` item. */
export function panesOf(spaces) {
  const out = [];
  for (const space of Array.isArray(spaces) ? spaces : []) {
    for (const tab of Array.isArray(space?.tabs) ? space.tabs : []) {
      for (const entry of Array.isArray(tab?.terminals) ? tab.terminals : []) {
        if (entry && typeof entry === "object") out.push({ space, tab, entry });
      }
    }
  }
  return out;
}

/** The pane a session ran in, from the terminal the core recorded in `host_env`. */
export function findSessionPane(panes, session) {
  const terminal = session?.host_env?.HC_TERMINAL_ID;
  return (terminal && panes.find((p) => p.entry.terminal === terminal)) || null;
}

/**
 * Started, but its agent has reported no state yet: still starting, or stopped
 * on a question before it starts (folder trust, hook review). Only the screen tells which.
 */
export const noResponse = (entry) => Boolean(entry) && typeof entry.status !== "string";

/** `<役割>:<エージェント>`, else `<役割>-2:<エージェント>`, … not used by a pane of the tab. */
export function workerPaneName(role, agent, taken) {
  const used = new Set([...taken].filter((n) => typeof n === "string"));
  for (let i = 1; ; i++) {
    const name = i === 1 ? `${role}:${agent}` : `${role}-${i}:${agent}`;
    if (!used.has(name)) return name;
  }
}

/** The `cos task start` argv for a worker (without --print/--json): no --guide-file, its first prompt is its assignment. */
export function workerArgv(cosBin, { task, project, role, choice, parent, retryOf, promptFile }) {
  const argv = [cosBin, "task", "start", task, "--project", project, "--role", role, "--agent", choice.agent];
  if (choice.model) argv.push("--model", choice.model);
  if (choice.effort) argv.push("--effort", choice.effort);
  if (parent) argv.push("--parent", parent);
  if (retryOf) argv.push("--retry-of", retryOf);
  if (promptFile) argv.push("--prompt-file", promptFile);
  return argv;
}

/** `--new`: the next numbered role (`impl-2`, `impl-3`, …) no session of the task has used. */
export function numberedRole(role, task) {
  const used = new Set(sessionsOf(task).map((s) => s?.role));
  for (let i = 2; ; i++) {
    const name = `${baseRole(role)}-${i}`;
    if (!used.has(name)) return name;
  }
}

/**
 * Whether a pane sits in the task's tab: the tab named after the task, or a tab
 * holding a pane of one of the task's sessions (a renamed tab).
 */
export function isTaskTab(panes, caller, task) {
  if (!caller) return false;
  if (caller.tab?.name === task.id) return true;
  return sessionsOf(task).some((s) => findSessionPane(panes, s)?.tab?.id === caller.tab?.id);
}

/** First pane ID of a tab, or null. */
function firstPaneOf(tab) {
  const t = (Array.isArray(tab?.terminals) ? tab.terminals : []).find((x) => typeof x?.pane === "string");
  return t ? t.pane : null;
}

/** Finds an existing task tab in `space` (never an orchestrator tab). */
function findExistingTaskTab(space, panes, task, orchestratorTabId) {
  if (!space) return null;
  const allowed = (tab) => tab && !isOrchestratorTabName(tab.name) && tab.id !== orchestratorTabId;
  // Prefer a tab holding a session of this task (running first, newest first).
  const ordered = [
    ...sessionsOf(task).filter((s) => s?.running === true).reverse(),
    ...sessionsOf(task).filter((s) => s?.running !== true).reverse(),
  ];
  for (const s of ordered) {
    const hit = findSessionPane(panes, s);
    if (hit && hit.space.id === space.id && allowed(hit.tab)) return hit.tab;
  }
  return (Array.isArray(space.tabs) ? space.tabs : []).find((t) => allowed(t) && t.name === task.id) ?? null;
}

function choiceOut(choice) {
  return {
    agent: choice.agent,
    model: choice.model,
    effort: choice.effort,
    source: choice.source,
    candidates: choice.candidates,
    skipped: choice.skipped,
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * `herdr-cos worker start [--role <役割>] [--task <task>] [--project <slug>] [--agent <a> [--model] [--effort]]
 *   [--prompt-file <file>] [--new] [--retry-of <sN>]`
 * @param {{ task?: string, project?: string, role?: string, agent?: string, model?: string, effort?: string,
 *   promptFile?: string, new?: boolean, retryOf?: string }} opts
 */
export async function workerStart(deps, opts = {}) {
  const env = deps.env ?? {};
  const taskId = opts.task ?? env.COS_TASK;
  const project = opts.project ?? env.COS_PROJECT;
  if (!taskId || !project) {
    throw new HerdrCosError("usage", "--task と --project を指定してください（COS_TASK・COS_PROJECT もありません）", {
      exit: EXIT.usage,
    });
  }
  // The caller's session is the parent only when it belongs to this task.
  const parent = env.COS_SESSION && env.COS_TASK === taskId && (!env.COS_PROJECT || env.COS_PROJECT === project)
    ? env.COS_SESSION
    : null;

  const promptFile = opts.promptFile
    ? isAbsolute(opts.promptFile) ? opts.promptFile : resolve(deps.cwd ?? process.cwd(), opts.promptFile)
    : null;

  const shown = taskOf(await callCore(deps, ["task", "show", taskId, "--project", project], "cos.task"));
  const retried = opts.retryOf ? sessionsOf(shown).find((s) => s?.id === opts.retryOf) ?? null : null;
  // With --retry-of and no --role, inherit the stopped session's role; otherwise default to "worker".
  let role = opts.role ?? (opts.retryOf ? (retried?.role ?? null) : "worker");
  const base = {
    schema: RESULT_SCHEMA_WORKER,
    ok: true,
    action: "worker start",
    task: { id: shown.id, project: shown.project ?? project },
    role,
  };

  const running = opts.new || !role ? null : sessionsOf(shown).find((s) => s?.role === role && s.running === true) ?? null;
  if (running) {
    const spaces = await listSpaces(deps).catch(() => null);
    const hit = spaces ? findSessionPane(panesOf(spaces), running) : null;
    const steps = [];
    if (hit) {
      for (const [command, args] of [
        ["tab.select", { id: hit.tab.id }],
        ["pane.focus", { pane: hit.entry.pane }],
      ]) {
        steps.push({ command, args, reply: await runHerdr(deps, command, args) });
      }
    }
    return {
      ...base,
      worker: "running",
      choice: { agent: running.agent ?? null, model: running.model ?? null, effort: null, source: "running", candidates: [], skipped: [] },
      placement: hit
        ? { method: "existing", tab: hit.tab.id, pane: hit.entry.pane ?? null, terminal: hit.entry.terminal ?? null, name: await paneNameOf(deps, hit.entry) }
        : null,
      session: running.id,
      no_response: hit ? noResponse(hit.entry) : null,
      steps,
    };
  }

  const choice = await chooseWorkerAgent(deps, {
    role,
    task: shown,
    agent: opts.agent,
    model: opts.model,
    effort: opts.effort,
    retryOf: opts.retryOf,
  });
  role = choice.role;
  if (opts.new) role = numberedRole(role, shown);
  base.role = role;

  const projectRec = projectOf(await callCore(deps, ["project", "show", project], "cos.project"));
  const workspace = normalizeFolder(projectRec.workspace, deps.homeDir);
  const spaces = await listSpaces(deps);
  const panes = panesOf(spaces);
  const space = findProjectSpace(spaces, workspace, projectRec.slug, {
    homeDir: deps.homeDir,
    sameFolder: deps.sameFolder,
  });
  const orchestratorTabId = space && orchestratorRunning(projectRec)
    ? await locateOrchestratorTab(deps, space, projectRec.orchestrator?.pid)
    : null;

  // Prefer splitting the caller's pane only when the caller itself sits in the task's tab (never the orchestrator's).
  const caller = env.HC_TERMINAL_ID ? (panes.find((p) => p.entry.terminal === env.HC_TERMINAL_ID) ?? null) : null;
  const callerInTaskTab =
    caller &&
    isTaskTab(panes, caller, shown) &&
    !isOrchestratorTabName(caller.tab?.name) &&
    caller.tab?.id !== orchestratorTabId;
  const existingTab = callerInTaskTab ? caller.tab : findExistingTaskTab(space, panes, shown, orchestratorTabId);
  const targetPane = callerInTaskTab ? caller.entry.pane : firstPaneOf(existingTab);

  const argv = workerArgv(deps.cosBin, {
    task: shown.id,
    project,
    role,
    choice,
    parent,
    retryOf: opts.retryOf,
    promptFile,
  });
  // The core checks the agent, role, parent, retry and prompt file before any tab or pane exists.
  await callCore(deps, [...argv.slice(1), "--print"], "cos.launch-plan");

  const before = new Set(sessionsOf(shown).map((s) => s?.id));
  const steps = [];
  let method;
  let tabId = null;
  let pane = null;
  let terminal = null;
  let name;

  if (existingTab && targetPane) {
    const taken = await Promise.all((existingTab.terminals ?? []).map((t) => paneNameOf(deps, t)));
    name = workerPaneName(role, choice.agent, taken);
    const splitArgs = { pane: targetPane, direction: "right", argv: loginShellArgv(argv, deps.loginShell) };
    const split = await runHerdr(deps, "pane.split", splitArgs);
    steps.push({ command: "pane.split", args: splitArgs, reply: split });
    method = "pane.split";
    tabId = existingTab.id ?? null;
    pane = typeof split.pane === "string" ? split.pane : null;
    terminal = typeof split.terminal === "string" ? split.terminal : null;
  } else if (space) {
    name = workerPaneName(role, choice.agent, []);
    const tabArgs = { space: space.id, name: shown.id, folder: workspace, argv };
    const made = await runHerdr(deps, "tab.new", tabArgs);
    steps.push({ command: "tab.new", args: tabArgs, reply: made });
    method = "tab.new";
    tabId = typeof made.tab === "string" ? made.tab : null;
    pane = typeof made.pane === "string" ? made.pane : null;
    terminal = typeof made.terminal === "string" ? made.terminal : null;
  } else {
    name = workerPaneName(role, choice.agent, []);
    const spaceName = uniqueName(projectRec.slug, spaces.map((s) => s?.name));
    const spaceArgs = { name: spaceName, folder: workspace, tab: shown.id, argv };
    const made = await runHerdr(deps, "space.new", spaceArgs);
    steps.push({ command: "space.new", args: spaceArgs, reply: made });
    method = "space.new";
    tabId = typeof made.tab === "string" ? made.tab : null;
    pane = typeof made.pane === "string" ? made.pane : null;
    terminal = typeof made.terminal === "string" ? made.terminal : null;
  }

  steps.push(...(await namePane(deps, { pane, terminal, name })));

  const session = await waitForSession(deps, { taskId: shown.id, project, role, terminal, before });
  const now = panesOf(await listSpaces(deps).catch(() => [])).find((p) => terminal && p.entry.terminal === terminal);
  return {
    ...base,
    worker: "started",
    choice: choiceOut(choice),
    placement: { method, tab: tabId ?? now?.tab?.id ?? null, pane, terminal, name },
    session,
    no_response: now ? noResponse(now.entry) : null,
    steps,
  };
}

/** Reads `cos task show` until a new session of `role` appears (up to SESSION_WAIT_MS). */
async function waitForSession(deps, { taskId, project, role, terminal, before }) {
  const limit = Number.isFinite(deps.sessionWaitMs) ? deps.sessionWaitMs : SESSION_WAIT_MS;
  const pause = deps.sleep ?? sleep;
  const end = Date.now() + limit;
  for (;;) {
    try {
      const task = taskOf(await callCore(deps, ["task", "show", taskId, "--project", project], "cos.task"));
      const fresh = sessionsOf(task).filter((s) => s && !before.has(s.id) && s.role === role);
      const own = fresh.find((s) => terminal && s.host_env?.HC_TERMINAL_ID === terminal);
      if (own) return own.id;
    } catch {
      // The worker is already running; the session ID is only a convenience.
    }
    if (Date.now() >= end) return null;
    await pause(SESSION_POLL_MS);
  }
}

/**
 * `herdr-cos task done <task> [--project <slug>] [--note <文>]`
 * Marks the task done in the core and points at its tab. The tab is never
 * closed here: the result carries the `tab.close` step for the owner to approve.
 */
export async function taskDone(deps, taskId, opts = {}) {
  const args = ["task", "done", taskId];
  if (opts.project) args.push("--project", opts.project);
  if (opts.note) args.push("--note", opts.note);
  const task = taskOf(await callCore(deps, args, "cos.task"));
  let tab = null;
  try {
    const panes = panesOf(await listSpaces(deps));
    const hit = [...sessionsOf(task)].reverse().map((s) => findSessionPane(panes, s)).find(Boolean) ?? null;
    const named = panes.find((p) => !isOrchestratorTabName(p.tab?.name) && p.tab?.name === task.id);
    const found = hit ?? named;
    if (found) tab = { id: found.tab.id, name: found.tab.name ?? null, space: found.space.id };
  } catch {
    tab = null;
  }
  return {
    schema: RESULT_SCHEMA_DONE,
    ok: true,
    action: "task done",
    task: { id: task.id, project: task.project ?? opts.project ?? null, status: task.status ?? null },
    tab,
    close: tab
      ? {
          closed: false,
          ask: "タブを閉じるかオーナーに確認してください（自動では閉じません）",
          step: { command: "tab.close", args: { id: tab.id } },
        }
      : null,
  };
}

export function workerSummary(result) {
  if (result.schema === RESULT_SCHEMA_DONE) {
    const head = `${result.task.id}: 完了にしました`;
    if (result.steps) return `${head}（${result.close.closed ? "タブを閉じました" : "閉じるタブはありません"}）`;
    if (!result.tab) return `${head}（タスクのタブは見つかりません）`;
    return `${head}\n  タブ ${result.tab.name ?? result.tab.id} は開いたままです。閉じるならオーナーに確認してから: herdr-app do tab.close '${JSON.stringify(result.close.step.args)}'`;
  }
  const p = result.placement;
  const quiet = result.no_response ? `\n  まだ応答がありません。起動から 1 分たっても同じなら画面を確かめてください: hc read ${p?.terminal ?? "<端末>"}` : "";
  if (result.worker === "running") {
    return `${result.task.id}: ${result.role} は稼働中です（${result.session}${p ? `・ペイン ${p.name ?? p.pane}` : "・ペインは見つかりません"}）${quiet}`;
  }
  return `${result.task.id}: ${p.name} を起動しました（ペイン ${p.pane ?? "?"}・セッション ${result.session ?? "未確認"}）${quiet}`;
}
