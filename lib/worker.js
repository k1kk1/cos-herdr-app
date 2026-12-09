/**
 * Workers inside a task's tab (`worker start`) and finishing a task (`task done`).
 *
 * `worker start` splits the caller's pane (HERDR_PANE_ID) with `pane.split`
 * and runs `cos task start <task> --role <役割> …` in the new pane, wrapped in
 * a login shell like `tab.new` does (stage 0: a bare argv misses the login
 * PATH). The pane is named `<役割>:<エージェント>` with `pane.rename`; hc
 * terminal names cannot hold a colon, so the name lives on the pane only.
 * The core records the session itself when `cos task start` runs in the pane.
 */
import {
  EXIT,
  HerdrCosError,
  callCore,
  listSpaces,
  runHerdr,
  taskOf,
} from "./herdr-cos.js";
import { chooseWorkerAgent } from "./routing.js";

export const RESULT_SCHEMA_WORKER = "herdr-cos.worker/1";
export const RESULT_SCHEMA_DONE = "herdr-cos.task-done/1";

/** How long `worker start` waits for the core to record the new session. */
export const SESSION_WAIT_MS = 5000;
const SESSION_POLL_MS = 500;

/** The login shell wrap `tab.new` uses: run argv, then stay as a shell. */
export const LOGIN_SHELL = "/bin/zsh";
export function loginShellArgv(argv, shell = LOGIN_SHELL) {
  return [shell, "-lic", '"$@"; exec "$0" -li', shell, ...argv];
}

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

/** `<役割>:<エージェント>`, else `<役割>-2:<エージェント>`, … not used by a pane of the tab. */
export function workerPaneName(role, agent, taken) {
  const used = new Set([...taken].filter((n) => typeof n === "string"));
  for (let i = 1; ; i++) {
    const name = i === 1 ? `${role}:${agent}` : `${role}-${i}:${agent}`;
    if (!used.has(name)) return name;
  }
}

/** The `cos task start` argv for a worker (without --print/--json). */
export function workerArgv(cosBin, { task, project, role, choice, parent }) {
  const argv = [cosBin, "task", "start", task, "--project", project, "--role", role, "--agent", choice.agent];
  if (choice.model) argv.push("--model", choice.model);
  if (choice.effort) argv.push("--effort", choice.effort);
  if (parent) argv.push("--parent", parent);
  return argv;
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
 * `herdr-cos worker start --role <役割> [--task <task>] [--project <slug>] [--agent <a> [--model] [--effort]]`
 * @param {{ task?: string, project?: string, role?: string, agent?: string, model?: string, effort?: string }} opts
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
  if (!opts.role) throw new HerdrCosError("usage", "--role が必要です", { exit: EXIT.usage });
  const callerPane = env.HERDR_PANE_ID;
  if (!callerPane) {
    throw new HerdrCosError("herdr_unavailable", "HERDR_PANE_ID がないので分割するペインが分かりません", {
      hint: `Herdr App のタスクのタブから実行するか、端末で cos task start ${taskId} --project ${project} --role ${opts.role} を使ってください`,
    });
  }
  // The caller's session is the parent only when it belongs to this task.
  const parent = env.COS_SESSION && env.COS_TASK === taskId && (!env.COS_PROJECT || env.COS_PROJECT === project)
    ? env.COS_SESSION
    : null;

  const shown = taskOf(await callCore(deps, ["task", "show", taskId, "--project", project], "cos.task"));
  const role = opts.role;
  const base = {
    schema: RESULT_SCHEMA_WORKER,
    ok: true,
    action: "worker start",
    task: { id: shown.id, project: shown.project ?? project },
    role,
  };

  const running = sessionsOf(shown).find((s) => s?.role === role && s.running === true) ?? null;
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
        ? { method: "existing", tab: hit.tab.id, pane: hit.entry.pane ?? null, terminal: hit.entry.terminal ?? null, name: hit.entry.name ?? null }
        : null,
      session: running.id,
      steps,
    };
  }

  const choice = await chooseWorkerAgent(deps, {
    role,
    task: shown,
    agent: opts.agent,
    model: opts.model,
    effort: opts.effort,
  });
  const argv = workerArgv(deps.cosBin, { task: shown.id, project, role, choice, parent });
  // The core checks the agent, role and parent before any pane exists.
  await callCore(deps, [...argv.slice(1), "--print"], "cos.launch-plan");

  const spaces = await listSpaces(deps);
  const panes = panesOf(spaces);
  const caller = panes.find((p) => p.entry.pane === callerPane) ?? null;
  const name = workerPaneName(role, choice.agent, caller ? caller.tab.terminals.map((t) => t?.name) : []);
  const before = new Set(sessionsOf(shown).map((s) => s?.id));

  const steps = [];
  const splitArgs = { pane: callerPane, direction: "right", argv: loginShellArgv(argv, deps.loginShell) };
  const split = await runHerdr(deps, "pane.split", splitArgs);
  steps.push({ command: "pane.split", args: splitArgs, reply: split });
  const pane = typeof split.pane === "string" ? split.pane : null;
  const terminal = typeof split.terminal === "string" ? split.terminal : null;
  if (pane) {
    const renameArgs = { pane, name };
    try {
      steps.push({ command: "pane.rename", args: renameArgs, reply: await runHerdr(deps, "pane.rename", renameArgs) });
    } catch (err) {
      // The worker already runs; a missing name is not worth failing for.
      steps.push({ command: "pane.rename", args: renameArgs, error: String(err?.message ?? err) });
    }
  }

  const session = await waitForSession(deps, { taskId: shown.id, project, role, pane, terminal, before });
  return {
    ...base,
    worker: "started",
    choice: choiceOut(choice),
    placement: { method: "pane.split", tab: caller?.tab.id ?? null, pane, terminal, name },
    session,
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
    if (!result.tab) return `${head}（タスクのタブは見つかりません）`;
    return `${head}\n  タブ ${result.tab.name ?? result.tab.id} は開いたままです。閉じるならオーナーに確認してから: herdr-app do tab.close '${JSON.stringify(result.close.step.args)}'`;
  }
  const p = result.placement;
  if (result.worker === "running") {
    return `${result.task.id}: ${result.role} は稼働中です（${result.session}${p ? `・ペイン ${p.name ?? p.pane}` : "・ペインは見つかりません"}）`;
  }
  return `${result.task.id}: ${p.name} を起動しました（ペイン ${p.pane ?? "?"}・セッション ${result.session ?? "未確認"}）`;
}
