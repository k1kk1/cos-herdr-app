/**
 * `herdr-cos task wait`: returns when a task needs its orchestrator. Reads
 * `cos task show --json` and the window's pane states (or `hc get` when the
 * window is closed); changes nothing.
 *
 * Workers do not run `cos task update --status waiting`, so completion of a
 * worker turn is detected from its terminal status (`idle` / `done` ->
 * `worker_idle`, `blocked` -> `worker_blocked`, `error` -> `worker_error`) as
 * well as session exit/interruption and core task status (`waiting`, `done`).
 */
import { EXIT, HerdrCosError, callCore, listSpaces, taskOf } from "./herdr-cos.js";
import { findSessionPane, panesOf } from "./worker.js";

export const RESULT_SCHEMA_WAIT = "herdr-cos.task-wait/1";

const POLL_MS = 3000;
/**
 * A worker that is interrupted while we wait may belong to a tab just closed by
 * hand, which the watcher records as done a few seconds later. Report the
 * interruption only when it lasts this long.
 */
const INTERRUPT_GRACE_MS = 15000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function sessionInfo(session, terminal = null) {
  if (!session) return null;
  return {
    id: session.id,
    role: session.role ?? null,
    agent: session.agent ?? null,
    terminal: terminal ?? session.host_env?.HC_TERMINAL_ID ?? null,
  };
}

/**
 * What a task is stopped on, or null while its workers go on.
 * @param {any} reply `cos.task/1`
 * @param {any[]|null} panes from `panesOf(listSpaces)`
 * @param {Map<string, string|null>|null} [statuses] fallback `hc get` statuses when `panes` is null
 * @returns {{ event: string, session: { id: string, role: string|null, agent: string|null, terminal: string|null }|null }|null}
 */
export function waitEvent(reply, panes, statuses = null) {
  const task = taskOf(reply);
  const sessions = Array.isArray(task.sessions) ? task.sessions : [];
  const last = sessions.at(-1) ?? null;
  if (["done", "abandoned", "cleaned"].includes(task.status)) {
    return { event: reply.closed_by === "tab" ? "tab_closed" : "finished", session: null };
  }
  if (task.status === "waiting") {
    const running = sessions.filter((s) => s?.running === true);
    const focus = running.at(-1) ?? last;
    return { event: "waiting", session: sessionInfo(focus) };
  }
  if (sessions.length === 0) return null; // not started yet

  const running = sessions.filter((s) => s?.running === true);
  if (running.length > 0) {
    const live = running.map((s) => {
      const hit = panes ? findSessionPane(panes, s) : null;
      const terminal = hit?.entry?.terminal ?? s.host_env?.HC_TERMINAL_ID ?? null;
      const st = hit ? hit.entry.status : (terminal && statuses ? statuses.get(terminal) : null);
      return { s, terminal, status: typeof st === "string" ? st : null };
    });
    const byStatus = (wanted) => live.find((x) => wanted.includes(x.status));
    const err = byStatus(["error"]);
    if (err) return { event: "worker_error", session: sessionInfo(err.s, err.terminal) };
    const blocked = byStatus(["blocked"]);
    if (blocked) return { event: "worker_blocked", session: sessionInfo(blocked.s, blocked.terminal) };
    const idle = byStatus(["idle", "done"]);
    if (idle) return { event: "worker_idle", session: sessionInfo(idle.s, idle.terminal) };
    return null;
  }

  return {
    event: last.interrupted === true ? "worker_interrupted" : "worker_stopped",
    session: sessionInfo(last),
  };
}

/** Reads `hc get` statuses for running sessions when `herdr-app ls` is unavailable. */
async function fallbackStatuses(deps, replies) {
  if (typeof deps.terminalInfo !== "function") return null;
  const terminals = new Set();
  for (const reply of replies) {
    for (const s of taskOf(reply).sessions ?? []) {
      if (s?.running === true && typeof s.host_env?.HC_TERMINAL_ID === "string") {
        terminals.add(s.host_env.HC_TERMINAL_ID);
      }
    }
  }
  if (terminals.size === 0) return null;
  const entries = await Promise.all(
    [...terminals].map(async (t) => {
      try {
        const info = await deps.terminalInfo(t);
        return [t, typeof info?.status === "string" ? info.status : null];
      } catch {
        return [t, null];
      }
    }),
  );
  return new Map(entries);
}

/** @param {string[]} ids none: every active or waiting task (of --project) at the time of the call */
export async function taskWait(deps, ids = [], opts = {}) {
  const now = deps.clock ?? (() => Date.now());
  const projectArgs = opts.project ? ["--project", opts.project] : [];
  let targets = ids.map((id) => ({ id, args: projectArgs }));
  if (ids.length === 0) {
    const list = await callCore(deps, ["task", "list", ...projectArgs], "cos.task-list");
    targets = (list.tasks ?? [])
      .filter((t) => t.project && ["active", "waiting"].includes(t.status))
      .map((t) => ({ id: t.id, args: ["--project", t.project] }));
    if (targets.length === 0) throw new HerdrCosError("no_tasks", "待つタスク（active・waiting）がありません", { exit: EXIT.usage });
  }
  const end = opts.timeout === undefined ? Infinity : now() + opts.timeout * 1000;
  const since = new Map();
  for (let first = true; ; first = false) {
    let panes = null;
    try {
      panes = panesOf(await listSpaces(deps));
    } catch (err) {
      if (!(err instanceof HerdrCosError)) throw err; // without the window, hc get and the core's records still count
    }
    const replies = await Promise.all(
      targets.map(({ id, args }) => callCore(deps, ["task", "show", id, ...args], "cos.task")),
    );
    const statuses = panes ? null : await fallbackStatuses(deps, replies);
    const seen = replies.map((reply) => {
      const task = taskOf(reply);
      const hit = waitEvent(reply, panes, statuses);
      return {
        id: task.id,
        project: task.project ?? null,
        status: task.status ?? null,
        event: hit?.event ?? null,
        session: hit?.session ?? null,
        note: task.progress?.note ?? null,
        report: task.report ?? null,
      };
    });
    const at = now();
    const ready = seen.filter((t) => {
      const key = `${t.project}/${t.id}`;
      if (t.event !== "worker_interrupted") since.delete(key);
      else if (!since.has(key)) since.set(key, first ? -Infinity : at);
      return t.event && (t.event !== "worker_interrupted" || at - since.get(key) >= INTERRUPT_GRACE_MS);
    });
    const timedOut = ready.length === 0 && at >= end;
    if (ready.length > 0 || timedOut) {
      return {
        schema: RESULT_SCHEMA_WAIT,
        ok: true,
        action: "task wait",
        timed_out: timedOut,
        tasks: ready,
        pending: seen.filter((t) => !ready.includes(t)).map(({ id, project, status }) => ({ id, project, status })),
        host: panes ? "herdr-app" : statuses ? "hc" : null,
      };
    }
    await (deps.sleep ?? sleep)(Math.max(0, Math.min(POLL_MS, end - at)));
  }
}

const EVENT_TEXT = {
  waiting: "確認待ちです",
  worker_idle: "ワーカーのターンが終わりました",
  worker_stopped: "ワーカーが終わりました",
  worker_interrupted: "ワーカーが中断しました（再開できます）",
  worker_blocked: "ワーカーが入力待ちで止まっています",
  worker_error: "ワーカーでエラーが起きました",
  tab_closed: "タブが手で閉じられ、完了になりました",
  finished: "もう終わっています",
};

export function waitSummary(r) {
  const lines = r.tasks.map((t) => {
    const who = t.session
      ? `（${t.session.id} ${t.session.role ?? "?"}${t.session.agent ? `:${t.session.agent}` : ""}${t.session.terminal ? `・端末 ${t.session.terminal}` : ""}）`
      : "";
    return `${t.project ?? "全体"}/${t.id} [${t.status}] ${EVENT_TEXT[t.event]}${who}${t.note ? ` — ${t.note}` : ""}`;
  });
  if (r.timed_out) lines.push(`時間切れです（続いているタスク: ${r.pending.map((t) => t.id).join("・")}）`);
  return lines.join("\n");
}
