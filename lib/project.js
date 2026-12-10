/**
 * Opening a project's space and its orchestrator: `project new`, `project open` and `project resume [--new]`.
 *
 * A stopped orchestrator leaves a shell in its tab. It is started again in that same tab: a new pane beside the old
 * one (nothing is typed into the old shell, so a half-written line there cannot mix in), and once the orchestrator
 * runs, the old pane is closed. Only panes this layer started the orchestrator in are closed, and only while they
 * are a bare shell; panes a person opened and panes with a program in them stay.
 */
import { closeAll } from "./close.js";
import {
  EXIT,
  HerdrCosError,
  RESULT_SCHEMA_PROJECT,
  callCore,
  coreSummary,
  endFirst,
  executeSteps,
  findProjectSpace,
  isOrchestratorTabName,
  listSpaces,
  locateOrchestratorTab,
  normalizeFolder,
  orchestratorArgv,
  orchestratorRunning,
  planProjectOpen,
  projectOf,
} from "./herdr-cos.js";
import { guideFiles } from "./routing.js";

/** How long a started orchestrator may take to hold its lock (a login shell starts first). */
const START_WAIT_MS = 15000;

const terminalsOf = (tab) => (Array.isArray(tab?.terminals) ? tab.terminals : []);

/** Whether a terminal was started as this project's orchestrator (`… start --project <slug> …`). */
export function startsOrchestrator(argv, slug) {
  return Array.isArray(argv) && argv.some((w, i) => w === "start" && argv[i + 1] === "--project" && argv[i + 2] === slug);
}

/**
 * What a pane is to this project's orchestrator:
 * - `launching`: our wrapper shell still runs `cos start` (its lock may not be held yet)
 * - `stopped`: `cos start` ended and only the shell it became is left
 * - `other`: anything else (a person's pane, a program running, or nothing known about it)
 */
async function paneState(deps, entry, slug, processes) {
  const info = await Promise.resolve(deps.terminalInfo?.(entry.terminal)).catch(() => null);
  if (!startsOrchestrator(info?.argv, slug)) return "other";
  const shell = processes.find((p) => p.pid === info.pid);
  if (!shell) return "other";
  // The wrapper's command line holds the argv until it replaces itself with a plain login shell.
  if (`${shell.command} `.includes(` start --project ${slug} `)) return "launching";
  // This command itself may have been typed into the old shell.
  const children = processes.filter((p) => p.ppid === shell.pid);
  const own = ancestry(processes, deps.ownPid);
  return children.every((p) => own.has(p.pid)) ? "stopped" : "other";
}

function ancestry(processes, pid) {
  const parents = new Map(processes.map((p) => [p.pid, p.ppid]));
  const chain = new Set();
  for (let at = pid; Number.isInteger(at) && at > 1 && !chain.has(at); at = parents.get(at)) chain.add(at);
  return chain;
}

async function panesByState(deps, tab, slug) {
  const processes = await Promise.resolve(deps.processes?.()).catch(() => null);
  return Promise.all(
    terminalsOf(tab).map(async (entry) => ({ entry, state: await paneState(deps, entry, slug, processes ?? []) })),
  );
}

/**
 * The tab a stopped orchestrator is started again in: one with a pane it ran in
 * (also when the tab was renamed), else one named `orchestrator`; null when none.
 * @returns {Promise<{ tab: any, pane: string, launching: boolean } | null>}
 */
async function findStoppedTab(deps, space, slug) {
  const found = [];
  for (const tab of space?.tabs ?? []) {
    const panes = (await panesByState(deps, tab, slug)).filter((p) => typeof p.entry.pane === "string");
    const launching = panes.find((p) => p.state === "launching");
    const stopped = panes.find((p) => p.state === "stopped");
    const named = isOrchestratorTabName(tab.name);
    if (panes.length === 0 || !(launching || stopped || named)) continue;
    found.push({
      tab,
      pane: (launching ?? stopped ?? panes[0]).entry.pane,
      launching: Boolean(launching),
      rank: (launching ? 4 : 0) + (stopped ? 2 : 0) + (named ? 1 : 0),
    });
  }
  return found.sort((a, b) => b.rank - a.rank)[0] ?? null;
}

/** Closes the stopped panes of the tab except the new one; the pane this command runs in goes last. */
async function closeStopped(deps, tabId, slug, made) {
  const tab = (await listSpaces(deps)).flatMap((s) => s.tabs ?? []).find((t) => t.id === tabId);
  const old = (await panesByState(deps, tab, slug))
    .filter((p) => p.state === "stopped" && typeof p.entry.pane === "string" && p.entry.terminal !== made)
    .map((p) => p.entry);
  const own = (e) => e.terminal === deps.env?.HC_TERMINAL_ID;
  return closeAll(deps, [], [...old.filter((e) => !own(e)), ...old.filter(own)]);
}

async function waitRunning(deps, slug) {
  const end = Date.now() + (Number.isFinite(deps.sessionWaitMs) ? deps.sessionWaitMs : START_WAIT_MS);
  for (;;) {
    if (orchestratorRunning(projectOf(await callCore(deps, ["project", "show", slug], "cos.project")))) return true;
    if (Date.now() >= end) return false;
    await new Promise((r) => setTimeout(r, 500));
  }
}

/**
 * Opens (or selects) the project's space and its orchestrator tab, from a cos.project reply.
 * @param {{ resume?: boolean, fresh?: boolean }} [opts] resume: `project resume`; fresh: its `--new`
 */
export async function openProjectFrom(deps, reply, action, { resume = false, fresh = false } = {}) {
  const project = projectOf(reply);
  const { slug } = project;
  const spaces = await listSpaces(deps);
  const space = findProjectSpace(spaces, normalizeFolder(project.workspace, deps.homeDir), slug, {
    homeDir: deps.homeDir,
    sameFolder: deps.sameFolder,
  });
  const running = orchestratorRunning(project);
  const runningTabId = running ? await locateOrchestratorTab(deps, space, project.orchestrator?.pid) : null;
  const reuse = running ? null : await findStoppedTab(deps, space, slug);
  const guides = await guideFiles(deps, "orchestrator");
  const argv = orchestratorArgv(deps.cosBin, slug, guides, { resume: resume && !fresh });
  let launch = null;
  if (resume && !running && !reuse?.launching) {
    // The core checks the start (agent, settings) before any tab or pane exists.
    launch = await callCore(deps, [...argv.slice(1), "--print"], "cos.launch-plan");
  }
  const plan = planProjectOpen({
    project,
    argv,
    spaces,
    runningTabId,
    reuse,
    homeDir: deps.homeDir,
    sameFolder: deps.sameFolder,
  });
  const steps = await executeSteps(deps, plan);
  const continued = launch?.resume?.conversation === true;
  if (plan.orchestrator === "started" && (reuse || resume)) {
    try {
      if (!(await waitRunning(deps, slug))) {
        throw new HerdrCosError("not_started", `${slug} のオーケストレーターの起動を確かめられません`, {
          exit: EXIT.conflict,
          hint: "orchestrator のタブの表示を確かめ、動いていなければ再実行してください",
        });
      }
    } catch (err) {
      if (err instanceof HerdrCosError) err.steps = steps;
      throw err;
    }
    if (reuse) {
      const made = steps.find((s) => s.command === "pane.split")?.reply?.terminal;
      // The orchestrator runs already; a left-over shell is no failure.
      await closeStopped(deps, reuse.tab.id, slug, made).then((done) => steps.push(...done), () => {});
    }
    if (continued) plan.orchestrator = "resumed";
  }
  return {
    schema: RESULT_SCHEMA_PROJECT,
    ok: true,
    action,
    project: { slug, workspace: project.workspace },
    core: coreSummary(reply),
    space: plan.space,
    tab: plan.tab,
    orchestrator: plan.orchestrator,
    ...(resume
      ? {
          resume: launch ? { conversation: continued, agent: launch.record?.agent ?? null } : null,
          hint: launch
            ? (Array.isArray(launch.warnings) ? launch.warnings : []).find((w) => w?.code === "conversation_missing")?.hint ?? null
            : fresh
              ? endFirst("オーケストレーター")
              : null,
        }
      : {}),
    steps,
  };
}

export async function projectOpen(deps, slug) {
  const reply = await callCore(deps, ["project", "show", slug], "cos.project");
  return openProjectFrom(deps, reply, "project open");
}

/**
 * `project resume`: a running orchestrator is only selected; a stopped one is
 * started again in its tab, with its previous conversation or (`--new`) a new one.
 * @param {{ new?: boolean }} opts
 */
export async function projectResume(deps, slug, opts = {}) {
  const reply = await callCore(deps, ["project", "show", slug], "cos.project");
  return openProjectFrom(deps, reply, "project resume", { resume: true, fresh: opts.new === true });
}

/** @param {{ name?: string, root?: string, clone?: string, memory?: boolean }} opts */
export async function projectNew(deps, slug, opts = {}) {
  const args = ["project", "new", slug];
  if (opts.name) args.push("--name", opts.name);
  if (opts.root) args.push("--root", opts.root);
  if (opts.clone) args.push("--clone", opts.clone);
  if (opts.memory) args.push("--memory");
  const reply = await callCore(deps, args, "cos.project");
  return openProjectFrom(deps, reply, "project new");
}
