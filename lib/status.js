/**
 * `herdr-cos status`: the core's tasks, their progress and sessions, matched
 * against the panes of the window.
 *
 * The core is the source: `cos task list --json` for the tasks and their
 * progress, `cos task show --json` for the sessions (`running` comes from the
 * session locks). Each session is matched to a pane by the `host_env` the core
 * recorded (HERDR_PANE_ID, else HC_TERMINAL_ID). When the window can't be
 * read, `host` and every `live` are null and the core's records still come back.
 */
import { HerdrCosError, callCore, listSpaces, paneNameOf, taskOf } from "./herdr-cos.js";
import { findSessionPane, panesOf } from "./worker.js";

export const RESULT_SCHEMA_STATUS = "herdr-cos.status/1";

/** Tasks still in play; done/abandoned/cleaned are left out of the list. */
const OPEN = new Set(["planned", "active", "waiting"]);
/** Tasks whose sessions are read with `cos task show`. */
const LIVE = new Set(["active", "waiting"]);

async function liveOf(deps, hit) {
  if (!hit) return null;
  return {
    terminal: hit.entry.terminal ?? null,
    pane: hit.entry.pane ?? null,
    name: await paneNameOf(deps, hit.entry),
    state: typeof hit.entry.status === "string" ? hit.entry.status : null,
  };
}

/** @param {{ project?: string }} opts */
export async function status(deps, opts = {}) {
  const args = ["task", "list"];
  if (opts.project) args.push("--project", opts.project);
  const list = await callCore(deps, args, "cos.task-list");
  const items = (Array.isArray(list.tasks) ? list.tasks : []).filter(
    (t) => t && !t.legacy && typeof t.id === "string" && OPEN.has(t.status) && t.project,
  );

  let panes = null;
  try {
    panes = panesOf(await listSpaces(deps));
  } catch (err) {
    if (!(err instanceof HerdrCosError)) throw err;
  }

  const tasks = [];
  for (const item of items) {
    let sessions = [];
    if (LIVE.has(item.status)) {
      const shown = taskOf(await callCore(deps, ["task", "show", item.id, "--project", item.project], "cos.task"));
      sessions = Array.isArray(shown.sessions) ? shown.sessions : [];
    }
    const rows = await Promise.all(sessions.map(async (s) => {
      const hit = panes ? findSessionPane(panes, s) : null;
      return {
        id: s.id,
        role: s.role ?? null,
        agent: s.agent ?? null,
        parent: s.parent ?? null,
        running: s.running === true,
        ended_at: s.ended_at ?? null,
        live: await liveOf(deps, hit),
        tab: hit ? hit.tab.id : null,
      };
    }));
    const leadRow = [...rows].reverse().find((r) => r.role === "lead" && r.tab);
    const anyRow = rows.find((r) => r.tab);
    const tabId = leadRow?.tab ?? anyRow?.tab ?? null;
    let tab = null;
    if (panes) {
      const byId = tabId ? panes.find((p) => p.tab.id === tabId) : panes.find((p) => p.tab?.name === item.id);
      if (byId) tab = { id: byId.tab.id, name: byId.tab.name ?? null };
    }
    tasks.push({
      id: item.id,
      project: item.project,
      title: item.title ?? null,
      status: item.status,
      progress: item.progress ?? null,
      lead_running: item.lead_running === true,
      tab,
      sessions: rows.map(({ tab: _t, ...r }) => r),
    });
  }

  return {
    schema: RESULT_SCHEMA_STATUS,
    ok: true,
    action: "status",
    project: opts.project ?? null,
    tasks,
    host: panes ? "herdr-app" : null,
  };
}

function progressText(p) {
  if (!p) return "";
  const count = Number.isInteger(p.done) && Number.isInteger(p.total) ? `${p.done}/${p.total}` : "";
  return [count, p.note ?? ""].filter(Boolean).join(" ");
}

/** 1〜2 lines per task for people. */
export function statusSummary(result) {
  if (result.tasks.length === 0) return `進行中のタスクはありません${result.project ? `（${result.project}）` : ""}`;
  const lines = [];
  for (const t of result.tasks) {
    const progress = progressText(t.progress);
    const tab = t.tab ? `タブ ${t.tab.name ?? t.tab.id}` : "タブなし";
    lines.push(`${t.project}/${t.id} [${t.status}]${progress ? ` ${progress}` : ""} — ${tab}`);
    const shown = t.sessions.filter((s) => s.running || s.live);
    if (shown.length > 0) {
      const parts = shown.map((s) => {
        const mark = s.running ? "●" : "○";
        const state = s.live?.state ? ` ${s.live.state}` : s.live ? "" : " ペインなし";
        return `${mark} ${s.id} ${s.role}:${s.agent}${state}`;
      });
      lines.push(`  ${parts.join("  ")}`);
    }
  }
  if (!result.host) lines.push("（Herdr App を読めないのでコアの記録だけです）");
  return lines.join("\n");
}
