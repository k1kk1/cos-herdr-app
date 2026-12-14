import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { errorResult, taskResume } from "../lib/herdr-cos.js";
import { parseCli } from "../lib/cli.js";
import { status, statusSummary } from "../lib/status.js";
import { taskDone, workerStart, workerSummary } from "../lib/worker.js";
import { errorReply, makeFakes, projectReply, taskReply } from "./fakes.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const ROUTING = readFileSync(join(here, "..", "config.example", "routing.toml"), "utf8");
const TASK_ENV = { COS_TASK: "t1", COS_PROJECT: "demo", COS_SESSION: "s1", HC_TERMINAL_ID: "t1" };

const window = () => [
  {
    id: "sp1",
    name: "demo",
    folder: "/home/u/COS/projects/demo",
    machine: null,
    tabs: [
      { id: "tbO", name: "orchestrator", terminals: [{ terminal: "tO", pane: "pO", name: null, status: "working" }] },
      { id: "tbT", name: "t1", terminals: [{ terminal: "t1", pane: "p1", name: null, status: "working" }] },
    ],
  },
];

const firstWorker = { id: "s1", role: "worker", agent: "claude", running: true, host_env: { HC_TERMINAL_ID: "t1" } };

/** A core whose `task show` gains the worker's session once `cos task start` ran in the new pane/tab. */
function workerCore(sessions, fakesRef) {
  return (args) => {
    const key = args.slice(0, 2).join(" ");
    if (key === "project show") return projectReply("demo");
    if (key === "task show") {
      const extra = [];
      const made = fakesRef.calls?.herdr.find((c) => ["pane.split", "tab.new", "space.new"].includes(c[1]));
      if (made) {
        const tabs = fakesRef.state.spaces[0]?.tabs ?? [];
        const taskTab = tabs.find((t) => t.name === "t1") ?? tabs.at(-1);
        const reply = taskTab?.terminals.at(-1);
        const startCall = fakesRef.calls?.cos.find((c) => c[1] === "start");
        const role = startCall ? startCall[startCall.indexOf("--role") + 1] : "impl";
        const agent = startCall ? startCall[startCall.indexOf("--agent") + 1] : "codex";
        if (reply) extra.push({ id: "s2", role, agent, running: true, host_env: { HC_TERMINAL_ID: reply.terminal } });
      }
      return taskReply("t1", "demo", { status: "active", sessions: [...sessions, ...extra] });
    }
    if (key === "task start") return { schema: "cos.launch-plan/1", ok: true, argv: [], record: { id: "s2" } };
    return null;
  };
}

function setup(sessions = [firstWorker], core, { spaces = window(), env = { ...TASK_ENV } } = {}) {
  const ref = {};
  const fakes = makeFakes({ spaces, core: core ?? workerCore(sessions, ref) });
  Object.assign(ref, fakes);
  fakes.deps.env = env;
  fakes.deps.readFile = async (p) => (p.endsWith("routing.toml") ? ROUTING : p.endsWith("/skill/orchestrator.md") ? "guide\n" : null);
  fakes.deps.sessionWaitMs = 0;
  return fakes;
}

describe("worker start", () => {
  it("from orchestrator tab: splits the task's tab (never the orchestrator's) with no --guide-file", async () => {
    const { deps, calls, state } = setup([firstWorker], null, { env: { HC_TERMINAL_ID: "tO" } });
    const out = await workerStart(deps, { task: "t1", project: "demo", role: "impl" });
    assert.equal(out.worker, "started");
    assert.equal(out.choice.agent, "codex");
    assert.equal(out.choice.source, "routing");
    assert.equal(out.placement.method, "pane.split");
    assert.equal(out.placement.tab, "tbT");
    assert.equal(out.placement.name, "impl:codex");
    assert.equal(out.session, "s2");

    const check = calls.cos.find((c) => c[1] === "start");
    assert.deepEqual(check, ["task", "start", "t1", "--project", "demo", "--role", "impl", "--agent", "codex", "--print", "--json"]);
    assert.ok(!check.includes("--guide-file"));
    assert.ok(!check.includes("--parent"));
    const split = calls.herdr.find((c) => c[1] === "pane.split");
    const args = JSON.parse(split[2]);
    assert.equal(args.pane, "p1"); // split in the task's tab, NOT pO (orchestrator)
    assert.deepEqual(args.argv.slice(0, 2), ["/bin/zsh", "-lic"]);
    assert.deepEqual(args.argv.slice(4), ["cos", "task", "start", "t1", "--project", "demo", "--role", "impl", "--agent", "codex"]);
    const made = state.spaces[0].tabs[1].terminals.at(-1);
    assert.equal(state.paneNames[made.pane], "impl:codex");
    assert.equal(state.labels[made.terminal]["cos.pane"], "impl:codex");
    assert.match(workerSummary(out), /impl:codex を起動しました/);
  });

  it("creates the task tab with tab.new when no task tab exists yet (even without HC_TERMINAL_ID)", async () => {
    const spaces = window();
    spaces[0].tabs = spaces[0].tabs.filter((t) => t.id !== "tbT");
    const { deps, calls, state } = setup([], null, { spaces, env: {} });
    const out = await workerStart(deps, { task: "t1", project: "demo" }); // defaults to --role worker
    assert.equal(out.worker, "started");
    assert.equal(out.role, "worker");
    assert.equal(out.choice.agent, "claude");
    assert.equal(out.placement.method, "tab.new");
    assert.equal(out.placement.name, "worker:claude");
    const tabNew = calls.herdr.find((c) => c[1] === "tab.new");
    assert.ok(tabNew);
    const args = JSON.parse(tabNew[2]);
    assert.equal(args.name, "t1");
    assert.deepEqual(args.argv, ["cos", "task", "start", "t1", "--project", "demo", "--role", "worker", "--agent", "claude"]);
    const made = state.spaces[0].tabs.find((t) => t.name === "t1").terminals[0];
    assert.equal(state.labels[made.terminal]["cos.pane"], "worker:claude");
  });

  it("from inside the task's tab: splits the caller's pane and records --parent", async () => {
    const { deps, calls } = setup();
    const out = await workerStart(deps, { role: "impl" });
    assert.equal(out.worker, "started");
    const check = calls.cos.find((c) => c[1] === "start");
    assert.deepEqual(check, ["task", "start", "t1", "--project", "demo", "--role", "impl", "--agent", "codex", "--parent", "s1", "--print", "--json"]);
  });

  it("selects the running worker of the same role instead of opening another pane", async () => {
    const impl = { id: "s2", role: "impl", agent: "codex", running: true, host_env: { HC_TERMINAL_ID: "tW" } };
    const spaces = window();
    spaces[0].tabs[1].terminals.push({ terminal: "tW", pane: "pW", name: "impl:codex" });
    const fakes = makeFakes({ spaces, core: { "task show": taskReply("t1", "demo", { status: "active", sessions: [firstWorker, impl] }) } });
    fakes.deps.env = { HC_TERMINAL_ID: "tO" };
    const out = await workerStart(fakes.deps, { task: "t1", project: "demo", role: "impl" });
    assert.equal(out.worker, "running");
    assert.equal(out.session, "s2");
    assert.equal(out.placement.pane, "pW");
    assert.deepEqual(out.steps.map((s) => s.command), ["tab.select", "pane.focus"]);
    assert.equal(fakes.calls.herdr.filter((c) => c[1] === "pane.split").length, 0);
    assert.equal(fakes.calls.cos.filter((c) => c[1] === "start").length, 0);
  });

  it("opens nothing when the core refuses the launch", async () => {
    const fakes = setup([firstWorker], (args) => {
      if (args[0] === "project") return projectReply("demo");
      if (args[1] === "show") return taskReply("t1", "demo", { status: "active", sessions: [firstWorker] });
      return errorReply("unsupported_agent", 2, "no such agent");
    });
    let err;
    await workerStart(fakes.deps, { role: "impl", agent: "nope" }).catch((e) => (err = errorResult(e)));
    assert.equal(err.error.code, "unsupported_agent");
    assert.equal(err.exit, 2);
    assert.equal(fakes.calls.herdr.filter((c) => c[0] === "do").length, 0);
  });
});

describe("worker start options", () => {
  it("--new starts a numbered role beside a running worker of the same role", async () => {
    const impl = { id: "s2", role: "impl", agent: "codex", running: true, host_env: { HC_TERMINAL_ID: "tW" } };
    const f = setup([firstWorker, impl]);
    const out = await workerStart(f.deps, { role: "impl", agent: "codex", new: true });
    assert.equal(out.worker, "started");
    assert.equal(out.role, "impl-2");
    assert.equal(out.placement.name, "impl-2:codex");
    const check = f.calls.cos.find((c) => c[1] === "start");
    assert.deepEqual(check.slice(5, 9), ["--role", "impl-2", "--agent", "codex"]);
  });

  it("--retry-of picks the next candidate and passes --retry-of and --prompt-file to the core", async () => {
    const failed = { id: "s2", role: "impl", agent: "codex", running: false, retry_of: null };
    const f = setup([firstWorker, failed]);
    f.deps.cwd = "/work";
    const out = await workerStart(f.deps, { retryOf: "s2", promptFile: "next.md" });
    assert.equal(out.role, "impl");
    assert.equal(out.choice.agent, "claude");
    assert.equal(out.choice.source, "retry");
    const check = f.calls.cos.find((c) => c[1] === "start");
    assert.deepEqual(check.slice(-6), ["--retry-of", "s2", "--prompt-file", "/work/next.md", "--print", "--json"]);
    const split = JSON.parse(f.calls.herdr.find((c) => c[1] === "pane.split")[2]);
    assert.deepEqual(split.argv.slice(-4), ["--retry-of", "s2", "--prompt-file", "/work/next.md"]);
    assert.ok(!check.includes("--guide-file") && !split.argv.includes("--guide-file"));
  });

  it("the command line accepts --new, --retry-of, --prompt-file and optional --role", () => {
    const cli = parseCli(["worker", "start", "--role", "impl", "--task", "t", "--project", "p", "--new", "--retry-of", "s2", "--prompt-file", "a.md", "--json"]);
    assert.deepEqual([cli.opts.new, cli.opts.retryOf, cli.opts.promptFile], [true, "s2", "a.md"]);
    assert.equal(parseCli(["worker", "start", "--retry-of", "s2"]).command, "worker start");
    assert.equal(parseCli(["worker", "start", "--task", "t", "--project", "p"]).command, "worker start");
  });
});

describe("status", () => {
  it("status reads the pane name from the terminal's cos.pane label when ls has none", async () => {
    const spaces = window();
    spaces[0].tabs[1].terminals.push({ terminal: "tW", pane: "pW", name: null, status: "working" });
    const impl = { id: "s2", role: "impl", agent: "codex", running: true, host_env: { HC_TERMINAL_ID: "tW" } };
    const f = makeFakes({
      spaces,
      core: {
        "task list": { schema: "cos.task-list/1", ok: true, tasks: [{ id: "t1", project: "demo", status: "active", running_sessions: 1, interrupted: false }] },
        "task show": taskReply("t1", "demo", { status: "active", sessions: [impl] }),
      },
    });
    await f.deps.hcLabel("tW", "cos.pane=impl:codex");
    const out = await status(f.deps, {});
    assert.equal(out.tasks[0].sessions[0].live.name, "impl:codex");
    assert.equal(out.tasks[0].running_sessions, 1);
    assert.equal(out.tasks[0].interrupted, false);
  });

  it("lists open tasks with progress and sessions matched to panes", async () => {
    const spaces = window();
    spaces[0].tabs[1].terminals.push({ terminal: "tW", pane: "pW", name: "impl:codex", status: "idle" });
    const impl = { id: "s2", role: "impl", agent: "codex", running: false, host_env: { HC_TERMINAL_ID: "tW" } };
    const fakes = makeFakes({
      spaces,
      core: {
        "task list": {
          schema: "cos.task-list/1",
          ok: true,
          tasks: [
            { id: "t1", project: "demo", status: "active", progress: { done: 2, total: 5, note: "実装中" }, running_sessions: 1, interrupted: false },
            { id: "finished", project: "demo", status: "done", running_sessions: 0, interrupted: false },
          ],
        },
        "task show": taskReply("t1", "demo", { status: "active", sessions: [firstWorker, impl] }),
      },
    });
    const out = await status(fakes.deps, { project: "demo" });
    assert.deepEqual(fakes.calls.cos[0], ["task", "list", "--project", "demo", "--json"]);
    assert.equal(out.host, "herdr-app");
    assert.equal(out.tasks.length, 1);
    const [t] = out.tasks;
    assert.deepEqual(t.progress, { done: 2, total: 5, note: "実装中" });
    assert.deepEqual(t.tab, { id: "tbT", name: "t1" });
    assert.equal(t.running_sessions, 1);
    assert.deepEqual(
      t.sessions.map((s) => [s.id, s.role, s.agent, s.running, s.live?.pane, s.live?.state]),
      [
        ["s1", "worker", "claude", true, "p1", "working"],
        ["s2", "impl", "codex", false, "pW", "idle"],
      ],
    );
    assert.match(statusSummary(out), /demo\/t1 \[active\] 2\/5 実装中 — タブ t1/);
  });

  it("tells a session that started but has not responded (codex on its trust question)", async () => {
    const spaces = window();
    spaces[0].tabs[1].terminals.push({ terminal: "tW", pane: "pW", name: "impl:codex", status: null });
    const impl = { id: "s2", role: "impl", agent: "codex", running: true, host_env: { HC_TERMINAL_ID: "tW" } };
    const fakes = makeFakes({
      spaces,
      core: {
        "task list": { schema: "cos.task-list/1", ok: true, tasks: [{ id: "t1", project: "demo", status: "active", running_sessions: 2, interrupted: false }] },
        "task show": taskReply("t1", "demo", { status: "active", sessions: [firstWorker, impl] }),
      },
    });
    const out = await status(fakes.deps, {});
    assert.deepEqual(out.tasks[0].sessions.map((s) => s.no_response), [false, true]);
    assert.match(statusSummary(out), /s2 impl:codex まだ応答なし（hc read tW）/);
  });
});

describe("task done", () => {
  it("marks the task done and leaves its tab open for the owner to decide", async () => {
    const fakes = makeFakes({
      spaces: window(),
      core: { "task done": taskReply("t1", "demo", { status: "done", sessions: [{ ...firstWorker, running: false }] }) },
    });
    const out = await taskDone(fakes.deps, "t1", { project: "demo" });
    assert.equal(out.task.status, "done");
    assert.equal(out.tab.id, "tbT");
    assert.equal(out.close.closed, false);
    assert.deepEqual(out.close.step, { command: "tab.close", args: { id: "tbT" } });
    assert.equal(fakes.calls.herdr.filter((c) => c[0] === "do").length, 0);
  });
});

describe("task resume", () => {
  const launch = { schema: "cos.launch-plan/1", ok: true, argv: [], resume: { from: "s1", conversation: true }, record: { id: "s2", role: "worker", agent: "claude" } };
  const stopped = { id: "s1", role: "worker", agent: "claude", running: false, conversation_id: "c1" };
  const core = (taskExtra) => ({
    "task show": taskReply("t1", "demo", { status: "active", sessions: [stopped], ...taskExtra }),
    "project show": projectReply("demo"),
    "task resume": launch,
  });

  it("makes the task tab with cos task resume when there is none, and splits a stopped tab (no --guide-file-on-new)", async () => {
    const spaces = window();
    spaces[0].tabs = [];
    const f = makeFakes({ spaces, core: core() });
    const first = await taskResume(f.deps, "t1", { project: "demo" });
    assert.equal(first.worker, "resumed");
    assert.deepEqual(first.resume, { from: "s1", conversation: true, status: null, worktrees: [], agent: "claude" });
    assert.deepEqual(f.calls.cos[2], ["task", "resume", "t1", "--project", "demo", "--role", "worker", "--print", "--json"]);
    const tabNew = f.calls.herdr.find((c) => c[1] === "tab.new");
    assert.deepEqual(JSON.parse(tabNew[2]).argv, ["cos", "task", "resume", "t1", "--project", "demo", "--role", "worker"]);

    // The tab now exists with a stopped worker: resume runs in a new pane of that tab.
    f.state.spaces[0].tabs[0].terminals[0].pane = "pOld";
    const second = await taskResume(f.deps, "t1", { project: "demo" });
    assert.equal(second.tab.created, false);
    assert.equal(second.worker, "resumed");
    const split = JSON.parse(f.calls.herdr.find((c) => c[1] === "pane.split")[2]);
    assert.equal(split.pane, "pOld");
    assert.deepEqual(split.argv.slice(4), ["cos", "task", "resume", "t1", "--project", "demo", "--role", "worker"]);
    assert.ok(!split.argv.includes("--guide-file") && !split.argv.includes("--guide-file-on-new"));
    assert.equal(f.creating().length, 1);
  });

  it("names the resumed worker's new pane worker:<agent> in both the split and the new tab", async () => {
    const spaces = window();
    spaces[0].tabs[1].terminals[0].name = null;
    const f = makeFakes({ spaces, core: core() });
    await taskResume(f.deps, "t1", { project: "demo" });
    const split = f.calls.herdr.find((c) => c[1] === "pane.split");
    assert.ok(split, "resumes beside the stopped worker");
    const made = f.state.spaces[0].tabs[1].terminals.at(-1);
    assert.equal(f.state.paneNames[made.pane], "worker:claude");
    assert.equal(f.state.labels[made.terminal]["cos.pane"], "worker:claude");
    assert.equal(f.state.paneNames.p1, undefined, "the stopped worker's pane keeps its name");

    const g = makeFakes({ spaces: [{ ...window()[0], tabs: [] }], core: core() });
    await taskResume(g.deps, "t1", { project: "demo" });
    const tab = g.state.spaces[0].tabs[0];
    assert.equal(g.state.labels[tab.terminals[0].terminal]["cos.pane"], "worker:claude");
  });

  it("only selects the tab while a worker runs", async () => {
    const active = { id: "s1", role: "worker", running: true, host_env: { HC_TERMINAL_ID: "t1" } };
    const f = makeFakes({ spaces: window(), core: core({ sessions: [active] }) });
    const out = await taskResume(f.deps, "t1", { project: "demo" });
    assert.equal(out.worker, "running");
    assert.equal(out.resume, null);
    assert.deepEqual(out.steps.map((s) => s.command), ["space.select", "tab.select"]);
    assert.equal(f.calls.cos.some((c) => c[1] === "resume"), false);
  });

  it("opens nothing when the core refuses the resume", async () => {
    const f = makeFakes({ spaces: window(), core: { ...core(), "task resume": errorReply("usage", 2, "abandoned task") } });
    let err;
    await taskResume(f.deps, "t1", { project: "demo" }).catch((e) => (err = errorResult(e)));
    assert.equal(err.exit, 2);
    assert.equal(f.calls.herdr.filter((c) => c[0] === "do").length, 0);
  });
});
