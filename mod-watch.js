/**
 * Pure logic for the Mod's watcher: which COS project tabs a person closed,
 * from the difference between two readings of the window.
 *
 * A tab counts as closed by hand only when its space stayed and this computer's
 * layout was readable before and after. A space that goes as a whole, the app
 * quitting or a lost core never does. Which task the tab belonged to, and
 * whether a command closed it, is decided by `herdr-cos task tab-closed`.
 */
import { guessProjectSlug } from "./mod-logic.js";

/** How often the window is read (in-memory data, no process starts). */
export const WATCH_MS = 1000;

/** A space being closed may lose its tabs one by one; wait this long, then look again. */
export const SETTLE_MS = 2000;

/**
 * One reading of the local COS project spaces, or null while the layout can't be trusted.
 * A tab keeps every terminal it was ever seen with (`previous`), since panes may go before their tab.
 * @param {{ spaces: any[], panes: any[], machines: any[] }} live
 * @param {Map<string, any>|null} previous
 */
export function readTabs({ spaces, panes, machines }, previous = null) {
  const local = (machines ?? []).find((m) => (m?.name ?? null) === null);
  if (local?.layout !== "ready") return null;
  const tabs = new Map();
  for (const space of spaces ?? []) {
    const project = space?.machine ? null : guessProjectSlug(space?.folder);
    if (!project) continue;
    for (const tab of space.tabs ?? []) {
      const terminals = new Set(previous?.get(tab.id)?.terminals ?? []);
      for (const p of panes ?? []) if (p?.tab === tab.id && typeof p.terminal === "string") terminals.add(p.terminal);
      tabs.set(tab.id, { id: tab.id, name: tab.name, space: space.id, project, terminals: [...terminals] });
    }
  }
  return tabs;
}

/** Tabs of `before` that are gone from `live` while their space is still there. */
export function closedTabs(before, live) {
  const now = readTabs(live);
  if (!before || !now) return [];
  const spaces = new Set((live.spaces ?? []).map((s) => s.id));
  const shown = new Set((live.panes ?? []).map((p) => p.terminal));
  return [...before.values()]
    .filter((t) => !now.has(t.id) && spaces.has(t.space))
    .map((t) => ({ ...t, terminals: t.terminals.filter((x) => !shown.has(x)) })) // a pane moved elsewhere is not closed
    .filter((t) => t.terminals.length > 0);
}

/** Where the watcher leaves its last sign of life, under Herdr App's home; `herdr-cos setup` reads it. */
export const WATCH_FILE = "cos/watch.json";
export const WATCH_SCHEMA = "herdr-cos.watch/1";
export const BEAT_MS = 30000;

/** How often the watcher tries herdr-cos, so a Mac where it can't start shows before a tab is closed. */
export const TRY_MS = 30 * 60 * 1000;
/** Reads only, and goes through node, herdr-cos and cos like recording a tab does. */
export const TRY_ARGS = ["task", "resumable", "--json"];

/** @param {{ at: Date, reading: boolean, cli: { ok: boolean, at: string, error: string|null }|null }} beat */
export function beatText({ at, reading, cli }) {
  return `${JSON.stringify({ schema: WATCH_SCHEMA, at: at.toISOString(), reading, cli })}\n`;
}

/** `herdr-cos` arguments that record a tab closed by hand. */
export function tabClosedArgs(tab) {
  return ["task", "tab-closed", "--project", tab.project, ...tab.terminals.flatMap((t) => ["--terminal", t]), "--json"];
}
