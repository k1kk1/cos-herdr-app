/**
 * Workers inside a task's tab (`worker start`) and finishing a task (`task done`).
 *
 * `worker start` splits the caller's pane (HERDR_PANE_ID, else the pane of
 * HC_TERMINAL_ID) with `pane.split` and runs `cos task start <task> --role
 * <役割> …` in the new pane, wrapped in a login shell like `tab.new` does
 * (stage 0: a bare argv misses the login PATH). The pane is named
 * `<役割>:<エージェント>` with `pane.rename` and the terminal gets the same
 * name as the `cos.pane` label (see namePane).
 * The core records the session itself when `cos task start` runs in the pane.
 */
import {
  EXIT,
  HerdrCosError,
  callCore,
  guideArgs,
  listSpaces,
  loginShellArgv,
  namePane,
  paneNameOf,
  runHerdr,
  taskOf,
} from "./herdr-cos.js";
import { isAbsolute, resolve } from "node:path";
import { baseRole, chooseWorkerAgent, guideFiles } from "./routing.js";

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

/** The pane a session ran in, from the `host_env` the core recorded (pane ID first, then hc terminal). */
export function findSessionPane(panes, session) {
  const env = session?.host_env && typeof session.host_env === "object" ? session.host_env : {};
  if (typeof env.HERDR_PANE_ID === "string") {
    const hit = panes.find((p) => p.entry.pane === env.HERDR_PANE_ID);
    if (hit) return hit;
  }
  if (typeof env.HC_TERMINAL_ID === "string") {
    const hit = panes.find((p) => p.entry.terminal === env.HC_TERMINAL_ID);
    if (hit) return hit;
  }
  return null;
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

/** The `cos task start` argv for a worker (without --print/--json). */
export function workerArgv(cosBin, { task, project, role, choice, parent, retryOf, promptFile, guides }) {
  const argv = [cosBin, "task", "start", task, "--project", project, "--role", role, "--agent", choice.agent];
  if (choice.model) argv.push("--model", choice.model);
  if (choice.effort) argv.push("--effort", choice.effort);
  if (parent) argv.push("--parent", parent);
  if (retryOf) argv.push("--retry-of", retryOf);
  if (promptFile) argv.push("--prompt-file", promptFile);
  return [...argv, ...guideArgs(guides)];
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
 * Whether the caller's pane sits in the task's tab: the tab named after the
 * task, or a tab holding a pane of one of the task's sessions (a renamed tab).
 */
export function isTaskTab(panes, caller, task) {
  if (!caller) return false;
  if (caller.tab?.name === task.id) return true;
  return sessionsOf(task).some((s) => findSessionPane(panes, s)?.tab?.id === caller.tab?.id);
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
 * `herdr-cos worker start --role <役割> [--task <task>] [--project <slug>] [--agent <a> [--model] [--effort]]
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
  if (!opts.role && !opts.retryOf) throw new HerdrCosError("usage", "--role か --retry-of が必要です", { exit: EXIT.usage });
  // Herdr App's panes carry HC_TERMINAL_ID (not HERDR_PANE_ID); the pane is looked up in `herdr-app ls`.
  const callerTerminal = env.HC_TERMINAL_ID ?? null;
  if (!env.HERDR_PANE_ID && !callerTerminal) {
    throw new HerdrCosError("herdr_unavailable", "HERDR_PANE_ID も HC_TERMINAL_ID もないので分割するペインが分かりません", {
      hint: `Herdr App のタスクのタブから実行するか、端末で cos task start ${taskId} --project ${project} --role ${opts.role ?? "<役割>"} を使ってください`,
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
  // With --retry-of and no --role, the stopped session's role (chooseAgent checks the rest).
  let role = opts.role ?? retried?.role ?? null;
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

  // Only the task's own tab is split (never the orchestrator's).
  const spaces = await listSpaces(deps);
  const panes = panesOf(spaces);
  const caller = env.HERDR_PANE_ID
    ? panes.find((p) => p.entry.pane === env.HERDR_PANE_ID) ?? null
    : panes.find((p) => p.entry.terminal === callerTerminal) ?? null;
  if (!isTaskTab(panes, caller, shown)) {
    throw new HerdrCosError(
      "not_task_tab",
      `呼び出し元のペインがタスク ${shown.id} のタブにありません（${caller ? `タブ ${caller.tab.name ?? caller.tab.id}` : "ペインが見つかりません"}）`,
      {
        exit: EXIT.usage,
        hint: `タスクのタブのリードから実行するか、先に herdr-cos task open ${shown.id} --project ${project} でタブを開いてください`,
      },
    );
  }

  const argv = workerArgv(deps.cosBin, {
    task: shown.id,
    project,
    role,
    choice,
    parent,
    retryOf: opts.retryOf,
    promptFile,
    guides: await guideFiles(deps, role),
  });
  // The core checks the agent, role, parent, retry and prompt file before any pane exists.
  await callCore(deps, [...argv.slice(1), "--print"], "cos.launch-plan");
  const taken = await Promise.all(caller.tab.terminals.map((t) => paneNameOf(deps, t)));
  const name = workerPaneName(role, choice.agent, taken);
  const before = new Set(sessionsOf(shown).map((s) => s?.id));

  const steps = [];
  const splitArgs = { pane: caller.entry.pane, direction: "right", argv: loginShellArgv(argv, deps.loginShell) };
  const split = await runHerdr(deps, "pane.split", splitArgs);
  steps.push({ command: "pane.split", args: splitArgs, reply: split });
  const pane = typeof split.pane === "string" ? split.pane : null;
  const terminal = typeof split.terminal === "string" ? split.terminal : null;
  steps.push(...(await namePane(deps, { pane, terminal, name })));

  const session = await waitForSession(deps, { taskId: shown.id, project, role, pane, terminal, before });
  const now = panesOf(await listSpaces(deps).catch(() => [])).find((p) => terminal && p.entry.terminal === terminal);
  return {
    ...base,
    worker: "started",
    choice: choiceOut(choice),
    placement: { method: "pane.split", tab: caller?.tab.id ?? null, pane, terminal, name },
    session,
    no_response: now ? noResponse(now.entry) : null,
    steps,
  };
}

/** Reads `cos task show` until a new session of `role` appears (up to SESSION_WAIT_MS). */
async function waitForSession(deps, { taskId, project, role, pane, terminal, before }) {
  const limit = Number.isFinite(deps.sessionWaitMs) ? deps.sessionWaitMs : SESSION_WAIT_MS;
  const pause = deps.sleep ?? sleep;
  const end = Date.now() + limit;
  for (;;) {
    try {
      const task = taskOf(await callCore(deps, ["task", "show", taskId, "--project", project], "cos.task"));
      const fresh = sessionsOf(task).filter((s) => s && !before.has(s.id) && s.role === role);
      const own = fresh.find(
        (s) => (pane && s.host_env?.HERDR_PANE_ID === pane) || (terminal && s.host_env?.HC_TERMINAL_ID === terminal),
      );
      const found = own ?? fresh[fresh.length - 1];
      if (found) return found.id;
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
    const lead = [...sessionsOf(task)].reverse().find((s) => s?.role === "lead");
    const hit = lead ? findSessionPane(panes, lead) : null;
    const named = panes.find((p) => p.tab?.name === task.id);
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
