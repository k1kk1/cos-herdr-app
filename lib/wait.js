/**
 * `herdr-cos task wait`: returns when a task needs its orchestrator. Reads
 * `cos task show --json` and the window's pane states; changes nothing.
 */
import { EXIT, HerdrCosError, callCore, listSpaces, taskOf } from "./herdr-cos.js";
import { findSessionPane, panesOf } from "./worker.js";

export const RESULT_SCHEMA_WAIT = "herdr-cos.task-wait/1";

const POLL_MS = 3000;
/**
 * A lead that is interrupted while we wait may belong to a tab just closed by
 * hand, which the watcher records as done a few seconds later. Report the
 * interruption only when it lasts this long.
 */
const INTERRUPT_GRACE_MS = 15000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** What a task is stopped on, or null while it goes on. */
export function waitEvent(reply, panes) {
  const task = taskOf(reply);
  if (["done", "abandoned", "cleaned"].includes(task.status)) return reply.closed_by === "tab" ? "tab_closed" : "finished";
  if (task.status === "waiting") return "waiting";
  const lead = (Array.isArray(task.sessions) ? task.sessions : []).filter((s) => s?.role === "lead").at(-1);
  if (!lead) return null; // not started yet
  if (lead.running !== true) return lead.interrupted === true ? "lead_interrupted" : "lead_stopped";
  return panes && findSessionPane(panes, lead)?.entry.status === "blocked" ? "lead_blocked" : null;
}

/** @param {string[]} ids none: every active or waiting task (of --project) at the time of the call */
export async function taskWait(deps, ids = [], opts = {}) {
  const now = deps.clock ?? (() => Date.now());
  const projectArgs = opts.project ? ["--project", opts.project] : [];
  let targets = ids.map((id) => ({ id, args: projectArgs }));
  if (ids.length === 0) {
    const list = await callCore(deps, ["task", "list", ...projectArgs], "cos.task-list");
    targets = (list.tasks ?? [])
      .filter((t) => !t.legacy && t.project && ["active", "waiting"].includes(t.status))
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
      if (!(err instanceof HerdrCosError)) throw err; // without the window, the core's records still count
    }
    const seen = await Promise.all(
      targets.map(async ({ id, args }) => {
        const reply = await callCore(deps, ["task", "show", id, ...args], "cos.task");
        const task = taskOf(reply);
        return {
          id: task.id,
          project: task.project ?? null,
          status: task.status ?? null,
          event: waitEvent(reply, panes),
          note: task.progress?.note ?? null,
          report: task.report ?? null,
        };
      }),
    );
    const at = now();
    const ready = seen.filter((t) => {
      const key = `${t.project}/${t.id}`;
      if (t.event !== "lead_interrupted") since.delete(key);
      else if (!since.has(key)) since.set(key, first ? -Infinity : at);
      return t.event && (t.event !== "lead_interrupted" || at - since.get(key) >= INTERRUPT_GRACE_MS);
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
        host: panes ? "herdr-app" : null,
      };
    }
    await (deps.sleep ?? sleep)(Math.max(0, Math.min(POLL_MS, end - at)));
  }
}

const EVENT_TEXT = {
  waiting: "確認待ちです",
  lead_stopped: "リードが終わりました",
  lead_interrupted: "リードが中断しました（再開できます）",
  lead_blocked: "リードが入力待ちで止まっています",
  tab_closed: "タブが手で閉じられ、完了になりました",
  finished: "もう終わっています",
};

export function waitSummary(r) {
  const lines = r.tasks.map((t) => `${t.project ?? "全体"}/${t.id} [${t.status}] ${EVENT_TEXT[t.event]}${t.note ? ` — ${t.note}` : ""}`);
  if (r.timed_out) lines.push(`時間切れです（続いているタスク: ${r.pending.map((t) => t.id).join("・")}）`);
  return lines.join("\n");
}
