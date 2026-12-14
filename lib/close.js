/**
 * Closing a task's tab and panes: `task done --close`, `worker close`,
 * `task clean` (and the old worker in `task retry`), and recording a tab the person closed by hand (`task tab-closed`,
 * run by the Mod's watcher).
 *
 * Only two things are ever closed: the task's own tab (in its project's space,
 * named after the task or started with this task's `cos task start|resume`),
 * and the pane of a session the core lists as running. Every terminal is marked
 * before a command closes it, so the watcher does not take it for a tab closed
 * by hand.
 */
import {
  EXIT,
  HerdrCosError,
  callCore,
  findProjectSpace,
  isOrchestratorTabName,
  listSpaces,
  locateOrchestratorTab,
  normalizeFolder,
  orchestratorRunning,
  projectOf,
  runHerdr,
  taskOf,
} from "./herdr-cos.js";
import { RESULT_SCHEMA_DONE, findSessionPane, panesOf } from "./worker.js";

export const RESULT_SCHEMA_CLEAN = "herdr-cos.task-clean/1";
export const RESULT_SCHEMA_WORKER_CLOSE = "herdr-cos.worker-close/1";
export const RESULT_SCHEMA_TAB_CLOSED = "herdr-cos.tab-closed/1";

/** How long a closed session may take to let its lock go. */
export const STOP_WAIT_MS = 10000;
const STOP_POLL_MS = 500;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const sessionsOf = (task) => (Array.isArray(task?.sessions) ? task.sessions : []);
const terminalsOf = (tab) => (Array.isArray(tab?.terminals) ? tab.terminals : []);
const sessionName = (s) => `${s.id ? `${s.id} ` : ""}${s.role ?? "?"}${s.agent ? `:${s.agent}` : ""}`;

/** The last session of the task that ran in this terminal. */
function sessionOfTerminal(task, terminal) {
  return [...sessionsOf(task)].reverse().find((s) => terminal && s?.host_env?.HC_TERMINAL_ID === terminal) ?? null;
}

/** Whether a terminal was started as a worker of this task (`… task start|resume <task> --project <slug> …`). */
export function startsTask(argv, taskId, slug) {
  if (!Array.isArray(argv)) return false;
  return argv.some(
    (w, i) =>
      w === "task" &&
      (argv[i + 1] === "start" || argv[i + 1] === "resume") &&
      argv[i + 2] === taskId &&
      argv[i + 3] === "--project" &&
      argv[i + 4] === slug,
  );
}

/** The task's tabs in its project's space; never an orchestrator's. */
export async function taskTabs(deps, project, taskId) {
  const spaces = await listSpaces(deps);
  const space = findProjectSpace(spaces, normalizeFolder(project.workspace, deps.homeDir), project.slug, {
    homeDir: deps.homeDir,
    sameFolder: deps.sameFolder,
  });
  const info = async (t) => {
    try {
      return typeof t?.terminal === "string" ? await deps.terminalInfo?.(t.terminal) : null;
    } catch {
      return null;
    }
  };
  const orchestrator = orchestratorRunning(project)
    ? await locateOrchestratorTab(deps, space, project.orchestrator?.pid)
    : null;
  const tabs = [];
  for (const tab of space?.tabs ?? []) {
    if (isOrchestratorTabName(tab?.name) || tab.id === orchestrator) continue;
    const infos = tab.name === taskId ? [] : await Promise.all(terminalsOf(tab).map(info));
    if (tab.name === taskId || infos.some((i) => startsTask(i?.argv, taskId, project.slug))) tabs.push(tab);
  }
  // Panes on other machines are not this core's.
  const panes = panesOf(spaces.filter((s) => !s.machine)).filter(
    (p) => !isOrchestratorTabName(p.tab?.name) && p.tab.id !== orchestrator,
  );
  return { space, tabs, panes };
}

/**
 * Stops before anything is closed when a target is working, when a running
 * session there reports no state (it may be working), or when a target is the
 * pane this command runs in.
 */
export function guard(deps, entries, task) {
  const env = deps.env ?? {};
  const own = entries.find((e) => env.HC_TERMINAL_ID && e.terminal === env.HC_TERMINAL_ID);
  const running = sessionsOf(task).filter((s) => s.running === true);
  const all = entries.map((entry) => ({ tab: null, entry }));
  const refuse = (found, code, message, hint) => {
    const sessions = found.map((e) => {
      const s = running.find((x) => findSessionPane(all, x)?.entry === e) ?? sessionOfTerminal(task, e.terminal);
      return { id: s?.id ?? null, role: s?.role ?? null, agent: s?.agent ?? null, pane: e.pane ?? null, terminal: e.terminal ?? null };
    });
    const names = sessions.map((w) => `${w.role ? `${sessionName(w)} ` : ""}（端末 ${w.terminal}）`).join("・");
    const err = new HerdrCosError(code, `${message}: ${names}`, { exit: EXIT.conflict, hint: hint(sessions[0].terminal) });
    err.sessions = sessions;
    throw err;
  };
  const working = entries.filter((e) => e.status === "working");
  if (working.length > 0) refuse(working, "working", "作業中のため何も閉じていません", (t) => `hc wait ${t} で終わるのを待ってから再実行してください`);
  const unknown = entries.filter((e) => !e.status && running.some((s) => findSessionPane(all, s)?.entry === e));
  if (unknown.length > 0) {
    refuse(unknown, "state_unknown", "稼働中ですが、作業中かどうか分からないため何も閉じていません", (t) =>
      `hc read ${t} で手が空いているのを確かめ、その CLI を終わらせてから再実行してください（claude なら hc send ${t} /exit、codex・pi なら hc send ${t} /quit）`);
  }
  if (own) {
    throw new HerdrCosError("own_pane", "このコマンドを実行しているペイン自身が閉じる対象です（何も閉じていません）", {
      exit: EXIT.usage,
      hint: "オーケストレーターのタブなど、ほかのタブから実行してください",
    });
  }
}

/** Closes tabs, then single panes; their terminals are marked first. Returns the steps done. */
export async function closeAll(deps, tabs, entries) {
  const steps = [];
  // Closing a space's last tab also closes the space and would ask: the command has decided already.
  const todo = [
    ...tabs.map((t) => ({ command: "tab.close", args: { id: t.id, confirmed: true }, terminals: terminalsOf(t).map((x) => x.terminal) })),
    ...entries.map((e) => ({ command: "pane.close", args: { pane: e.pane }, terminals: [e.terminal] })),
  ];
  for (const { command, args, terminals } of todo) {
    const marks = terminals.filter((t) => typeof t === "string");
    await deps.markClosing?.(marks);
    try {
      steps.push({ command, args, reply: await runHerdr(deps, command, args) });
    } catch (err) {
      await deps.unmarkClosing?.(marks);
      if (err instanceof HerdrCosError) err.steps = steps;
      throw err;
    }
  }
  return steps;
}

const showTask = async (deps, id, project) =>
  taskOf(await callCore(deps, ["task", "show", id, ...(project ? ["--project", project] : [])], "cos.task"));

/** Reads `cos task show` until `pick(session)` matches no running session; returns those still running. */
export async function waitStopped(deps, id, project, pick = () => true) {
  const end = Date.now() + (Number.isFinite(deps.stopWaitMs) ? deps.stopWaitMs : STOP_WAIT_MS);
  for (;;) {
    const left = sessionsOf(await showTask(deps, id, project)).filter((s) => s.running === true && pick(s));
    if (left.length === 0 || Date.now() >= end) return left;
    await (deps.sleep ?? sleep)(STOP_POLL_MS);
  }
}

export function stillRunning(left, steps, consequence) {
  const err = new HerdrCosError("still_running", `閉じましたが止まらないセッションがあります: ${left.map(sessionName).join("・")}（${consequence}）`, {
    exit: EXIT.conflict,
    hint: "herdr-cos status で確かめ、止まってから再実行してください",
  });
  err.steps = steps;
  err.sessions = left.map((s) => ({ id: s.id, role: s.role ?? null, agent: s.agent ?? null }));
  return err;
}

export function needProject(project) {
  if (project) return;
  throw new HerdrCosError("unsupported", "全体用タスク（--global）は Herdr App のタブに対応していません", { exit: EXIT.usage });
}

/** A core failure after tabs were closed: the same error, saying what already happened. */
function afterClosing(err, steps) {
  if (err instanceof HerdrCosError) {
    err.steps = steps;
    if (steps.length > 0) err.message = `タブは閉じましたが、コアが失敗しました: ${err.message}`;
  }
  return err;
}

/**
 * `herdr-cos task done <task> --close`: closes the task's tab (workers and
 * left-over shells end with it), waits for the locks, then records `done`.
 */
export async function taskDoneClose(deps, taskId, opts = {}) {
  const task = await showTask(deps, taskId, opts.project);
  needProject(task.project);
  if (!["active", "waiting", "done"].includes(task.status)) {
    // The core would refuse this after the tab is gone.
    throw new HerdrCosError("usage", `タスク ${task.id} は ${task.status} のため完了にできません（何も閉じていません）`, { exit: EXIT.usage });
  }
  const project = projectOf(await callCore(deps, ["project", "show", task.project], "cos.project"));
  const { space, tabs, panes } = await taskTabs(deps, project, task.id);
  const inTabs = tabs.flatMap(terminalsOf);
  const outside = [];
  const unseen = [];
  for (const s of sessionsOf(task).filter((x) => x.running === true)) {
    const hit = findSessionPane(panes, s);
    if (!hit) unseen.push(s);
    else if (!inTabs.includes(hit.entry) && !outside.includes(hit.entry)) outside.push(hit.entry);
  }
  guard(deps, [...inTabs, ...outside], task);
  if (unseen.length > 0) {
    const err = new HerdrCosError("not_in_window", `稼働中のセッションのペインがこの画面にないため何も閉じていません: ${unseen.map(sessionName).join("・")}`, {
      exit: EXIT.conflict,
      hint: "そのセッションを終えてから再実行してください",
    });
    err.sessions = unseen.map((s) => ({ id: s.id, role: s.role ?? null, agent: s.agent ?? null }));
    throw err;
  }
  const steps = await closeAll(deps, tabs, outside);
  try {
    const left = await waitStopped(deps, task.id, task.project);
    if (left.length > 0) throw stillRunning(left, steps, "完了は記録していません");
    const args = ["task", "done", task.id, "--project", task.project, ...(opts.note ? ["--note", opts.note] : [])];
    const done = taskOf(await callCore(deps, args, "cos.task"));
    return {
      schema: RESULT_SCHEMA_DONE,
      ok: true,
      action: "task done",
      task: { id: done.id, project: done.project, status: done.status ?? null },
      tab: tabs[0] ? { id: tabs[0].id, name: tabs[0].name ?? null, space: space.id } : null,
      close: { closed: steps.length > 0 },
      steps,
    };
  } catch (err) {
    throw err.code === "still_running" ? err : afterClosing(err, steps);
  }
}

/**
 * `herdr-cos worker close <session> | --role <役割> [--task <task>] [--project <slug>]`:
 * closes the pane of a worker whose result has been received.
 */
export async function workerClose(deps, sessionId, opts = {}) {
  const env = deps.env ?? {};
  const taskId = opts.task ?? env.COS_TASK;
  const slug = opts.project ?? env.COS_PROJECT;
  if (!taskId || !slug) {
    throw new HerdrCosError("usage", "--task と --project を指定してください（COS_TASK・COS_PROJECT もありません）", { exit: EXIT.usage });
  }
  const task = await showTask(deps, taskId, slug);
  const all = sessionsOf(task);
  const named = sessionId ? all.filter((s) => s.id === sessionId) : all.filter((s) => s.role === opts.role);
  const session = named.find((s) => s.running === true) ?? named.at(-1);
  if (!session) {
    throw new HerdrCosError("not_found", `タスク ${task.id} に${sessionId ? `セッション ${sessionId}` : `役割 ${opts.role} のセッション`}がありません`, { exit: EXIT.usage });
  }
  const project = projectOf(await callCore(deps, ["project", "show", slug], "cos.project"));
  const { tabs, panes } = await taskTabs(deps, project, task.id);
  const hit = findSessionPane(panes, session);
  // An ended worker leaves a shell; it is ours only in the task's tab and while no later session used it.
  const ours =
    hit &&
    (session.running === true || tabs.some((t) => t.id === hit.tab.id)) &&
    (sessionOfTerminal(task, hit.entry.terminal)?.id ?? session.id) === session.id;
  const out = {
    schema: RESULT_SCHEMA_WORKER_CLOSE,
    ok: true,
    action: "worker close",
    task: { id: task.id, project: slug },
    session: { id: session.id, role: session.role, agent: session.agent ?? null },
  };
  if (!ours) {
    if (session.running === true) {
      throw new HerdrCosError("not_in_window", `${sessionName(session)} は稼働中ですが、そのペインがこの画面にありません`, { exit: EXIT.conflict });
    }
    return { ...out, closed: false, pane: null, steps: [] };
  }
  guard(deps, [hit.entry], task);
  const steps = await closeAll(deps, [], [hit.entry]);
  const left = await waitStopped(deps, task.id, slug, (s) => s.id === session.id);
  if (left.length > 0) throw stillRunning(left, steps, "ペインは閉じました");
  return { ...out, closed: true, pane: hit.entry.pane ?? null, steps };
}

function blockedText(b) {
  switch (b?.kind) {
    case "dirty":
      return `${b.repo} に未コミットの変更があります`;
    case "unmerged":
      return `${b.repo} に未マージのコミットがあります`;
    case "running":
      return `セッション ${sessionName({ id: b.session, role: b.role })} が稼働中です`;
    case "status":
      return `状態が ${b.status ?? "done 以外"} です（done だけ片付けられます）`;
    default:
      return String(b?.kind);
  }
}

/** What the person is asked to approve. */
export function cleanQuestion(plan, tabs) {
  const lines = [];
  for (const w of plan.worktrees ?? []) {
    if (w.action !== "remove") continue;
    const lost = w.unmerged_commits ? [`未マージのコミット ${w.unmerged_commits} 件${w.content_merged ? "・内容は取り込み済み" : ""}`] : [];
    lines.push(`- 消す worktree: ${w.path}${lost.length > 0 ? `（${lost.join("・")}）` : ""}`);
  }
  for (const b of plan.branches ?? []) {
    const what = { delete: "消すブランチ", create: "作るブランチ（どのブランチにもないコミットの退避）" }[b.action] ?? "残すブランチ";
    lines.push(`- ${what}: ${b.repo} ${b.branch}`);
  }
  for (const t of tabs) lines.push(`- 閉じるタブ: ${t.name ?? t.id}`);
  const what = [
    plan.status !== "cleaned" ? "worktree とブランチを消し" : null,
    tabs.length > 0 ? "タブを閉じます" : null,
  ].filter(Boolean);
  const head = what.length === 1 && plan.status !== "cleaned" ? "worktree とブランチを消します" : what.join("、");
  return [`${plan.task}: ${head}`, ...lines].join("\n");
}

/**
 * `herdr-cos task clean <task> [--yes] [--keep-branch] [--force]`: the core's
 * plan → approval (`deps.confirm`, or --yes) → close the tab → `cos task clean --yes`.
 * Without either way to approve, only the plan and the question come back.
 */
export async function taskClean(deps, taskId, opts = {}) {
  const flags = [...(opts.keepBranch ? ["--keep-branch"] : []), ...(opts.force ? ["--force"] : [])];
  const plan = await callCore(deps, ["task", "clean", taskId, ...(opts.project ? ["--project", opts.project] : []), ...flags], "cos.clean-plan");
  if (!Array.isArray(plan.blocked_by) || plan.blocked_by.length > 0) {
    throw new HerdrCosError("blocked", `片付けられません（何も変えていません）: ${(plan.blocked_by ?? []).map(blockedText).join("・")}`, {
      exit: EXIT.conflict,
      core: plan,
    });
  }
  needProject(plan.project);
  const project = projectOf(await callCore(deps, ["project", "show", plan.project], "cos.project"));
  const { space, tabs } = await taskTabs(deps, project, plan.task);
  const out = (state, extra = {}) => ({
    schema: RESULT_SCHEMA_CLEAN,
    ok: true,
    action: "task clean",
    state,
    task: { id: plan.task, project: plan.project, status: plan.status ?? null },
    tab: tabs[0] ? { id: tabs[0].id, name: tabs[0].name ?? null, space: space.id } : null,
    plan: { worktrees: plan.worktrees, branches: plan.branches },
    question: null,
    steps: [],
    ...extra,
  });
  if (plan.status === "cleaned" && tabs.length === 0) return out("already_cleaned");
  guard(deps, tabs.flatMap(terminalsOf), null);
  if (!opts.yes) {
    const question = cleanQuestion(plan, tabs);
    if (typeof deps.confirm !== "function") return out("planned", { question });
    if ((await deps.confirm(question)) !== true) return out("declined", { question });
  }
  // The tab goes first, so no shell is left standing in a deleted worktree.
  const steps = await closeAll(deps, tabs, []);
  try {
    const done = await callCore(deps, ["task", "clean", plan.task, "--project", plan.project, ...flags, "--yes"], "cos.clean-plan");
    return out("cleaned", {
      task: { id: plan.task, project: plan.project, status: done.status ?? null },
      plan: { worktrees: done.worktrees, branches: done.branches },
      steps,
    });
  } catch (err) {
    throw afterClosing(err, steps);
  }
}

/**
 * `herdr-cos task tab-closed --project <slug> --terminal <t>…`: the watcher saw a
 * tab with these terminals go while its space stayed. Records `done` (closed_by:
 * tab) when a person closed an open task's tab and no worker sessions of that
 * task remain running.
 */
export async function tabClosed(deps, opts = {}) {
  const terminals = opts.terminal ?? [];
  const out = (reason, task = null) => ({
    schema: RESULT_SCHEMA_TAB_CLOSED,
    ok: true,
    action: "task tab-closed",
    recorded: reason === null,
    reason,
    task,
  });
  const list = await callCore(deps, ["task", "list", "--project", opts.project], "cos.task-list");
  const open = (list.tasks ?? []).filter((t) => ["active", "waiting"].includes(t.status));
  let found = null;
  for (const item of open) {
    const task = await showTask(deps, item.id, opts.project);
    const matched = sessionsOf(task).filter((s) => terminals.includes(s?.host_env?.HC_TERMINAL_ID));
    if (matched.length === 0) continue;
    const latestAt = matched.reduce((max, s) => (String(s.started_at ?? "") > max ? String(s.started_at ?? "") : max), "");
    if (!found || latestAt > found.at) {
      found = { id: task.id, matched, at: latestAt };
    }
  }
  if (!found) return out("no_task");
  const task = { id: found.id, project: opts.project };
  const matchedTerminals = [...new Set(found.matched.map((s) => s.host_env.HC_TERMINAL_ID))];
  const marks = await Promise.all(matchedTerminals.map((t) => Promise.resolve(deps.wasClosing?.(t)).then(Boolean)));
  const unmarked = matchedTerminals.filter((_t, i) => !marks[i]);
  if (unmarked.length === 0) return out("closed_by_command", task);
  // Wait for all worker sessions of the task to stop; if another worker still runs elsewhere, keep the task open.
  if ((await waitStopped(deps, found.id, opts.project)).length > 0) return out("session_running", task);
  // "killed" is a closed pane or tab; a program that ended by itself, a stopped core or a restart say otherwise.
  const infos = await Promise.all(unmarked.map((t) => Promise.resolve(deps.terminalInfo?.(t)).catch(() => null)));
  if (!infos.every((info) => info?.reason === "killed")) return out("not_closed_by_hand", task);
  await callCore(deps, ["task", "done", found.id, "--project", opts.project, "--closed-by", "tab"], "cos.task");
  return out(null, task);
}

/** Lines for people. */
export function closeSummary(r) {
  if (r.schema === RESULT_SCHEMA_WORKER_CLOSE) {
    return r.closed
      ? `${r.task.id}: ${sessionName(r.session)} のペインを閉じました`
      : `${r.task.id}: ${sessionName(r.session)} のペインはもうありません（変更なし）`;
  }
  if (r.schema === RESULT_SCHEMA_TAB_CLOSED) {
    return r.recorded ? `${r.task.id}: タブが閉じられたので完了と記録しました` : `記録していません（${r.reason}）`;
  }
  if (r.state === "planned") return `${r.question}\nまだ何も変えていません。実行するには --yes を付けてください`;
  if (r.state === "declined") return `${r.task.id}: 中止しました（何も変えていません）`;
  if (r.state === "already_cleaned") return `${r.task.id}: 片付け済みです（変更なし）`;
  const kept = (r.plan.branches ?? []).filter((b) => b.action !== "delete").map((b) => `${b.repo} ${b.branch}`);
  return `${r.task.id}: 片付けました${r.steps.length > 0 ? "（タブも閉じました）" : ""}${kept.length > 0 ? `\n  残したブランチ: ${kept.join("・")}` : ""}`;
}
