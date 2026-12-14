import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { tabClosed, taskClean, taskDoneClose, workerClose } from "../lib/close.js";
import { errorResult } from "../lib/herdr-cos.js";
import { taskSendBack } from "../lib/send-back.js";
import { resumable, status, statusSummary } from "../lib/status.js";
import { taskWait, waitSummary } from "../lib/wait.js";
import { approvalOf, buildCliArgs, resumableRows } from "../mod-logic.js";
import { closedTabs, readTabs, tabClosedArgs } from "../mod-watch.js";
import { errorReply, makeFakes, projectReply, taskReply } from "./fakes.mjs";

const session = (id, role, terminal, extra = {}) => ({ id, role, agent: "claude", running: true, host_env: { HC_TERMINAL_ID: terminal }, ...extra });
const pane = (terminal, st = "idle") => ({ terminal, pane: `p-${terminal}`, name: null, status: st });

/** The project's space: orchestrator, task t1 (worker + impl + shell), another task, a tab opened by hand. */
const window = (w1 = "idle", w2 = "idle") => [
  {
    id: "sp1",
    name: "demo",
    folder: "/home/u/COS/projects/demo",
    machine: null,
    tabs: [
      { id: "tbO", name: "orchestrator", terminals: [pane("tO", "working")] },
      { id: "tb1", name: "t1", terminals: [pane("t1", w1), pane("t2", w2), pane("tS", null)] },
      { id: "tb2", name: "t2", terminals: [pane("t2W", "working")] },
      { id: "tbH", name: "notes", terminals: [pane("tH", null)] },
    ],
  },
];

const plan = (extra = {}) => ({
  schema: "cos.clean-plan/1",
  ok: true,
  executed: false,
  task: "t1",
  project: "demo",
  status: "done",
  worktrees: [{ repo: "demo", path: "tasks/t1/worktrees/demo", branch: "task/t1", dirty: false, unmerged_commits: 0, action: "remove" }],
  branches: [{ repo: "demo", branch: "task/t1", action: "delete" }],
  blocked_by: [],
  ...extra,
});

/** A core holding task t1; sessions stop running when their terminal leaves the window. */
function setup({ spaces = window(), task = {}, clean = plan(), sticky = false, reasons = {} } = {}) {
  const state = { status: "active", sessions: [session("s1", "worker", "t1"), session("s2", "impl", "t2")], ...task };
  const f = makeFakes({
    spaces,
    core: (args) => {
      const key = args.slice(0, 2).join(" ");
      const shown = f.state.spaces.flatMap((s) => s.tabs).flatMap((t) => t.terminals).map((t) => t.terminal);
      const sessions = state.sessions.map((s) => ({ ...s, running: s.running && (sticky || shown.includes(s.host_env.HC_TERMINAL_ID)) }));
      if (key === "project show") return projectReply("demo");
      if (key === "task show") return taskReply("t1", "demo", { ...state, sessions });
      if (key === "task list") {
        return {
          schema: "cos.task-list/1",
          ok: true,
          tasks: [{ id: "t1", project: "demo", status: state.status, running_sessions: sessions.filter((s) => s.running).length, interrupted: false }],
        };
      }
      if (key === "task done") {
        state.status = "done";
        return taskReply("t1", "demo", { ...state, sessions });
      }
      if (key === "task clean") return args.includes("--yes") ? (clean.afterYes ?? { ...clean, executed: true, status: "cleaned" }) : clean;
      return null;
    },
  });
  f.deps.terminalInfo = async (t) => ({ pid: null, foregroundPid: null, labels: {}, argv: null, reason: reasons[t] ?? "killed" });
  f.deps.env = { HC_TERMINAL_ID: "tO" };
  const did = () => f.calls.herdr.filter((c) => c[0] === "do").map((c) => [c[1], JSON.parse(c[2])]);
  const core = (verb) => f.calls.cos.filter((c) => c[1] === verb);
  return { ...f, did, core, tabs: () => f.state.spaces[0].tabs.map((t) => t.id) };
}

const failure = async (p) => {
  try {
    await p;
  } catch (e) {
    return errorResult(e);
  }
  assert.fail("expected an error");
};

describe("task done --close", () => {
  it("closes only the task's tab, then records done", async () => {
    const f = setup();
    const out = await taskDoneClose(f.deps, "t1", { project: "demo" });
    assert.deepEqual(f.did(), [["tab.close", { id: "tb1", confirmed: true }]]);
    assert.deepEqual(f.tabs(), ["tbO", "tb2", "tbH"]);
    assert.equal(out.task.status, "done");
  });

  it("closes and records nothing while any worker is working", async () => {
    for (const [spaces, id] of [[window("working"), "s1"], [window("idle", "working"), "s2"]]) {
      const f = setup({ spaces });
      const err = await failure(taskDoneClose(f.deps, "t1", { project: "demo" }));
      assert.deepEqual([err.error.code, err.exit, err.sessions.map((s) => s.id)], ["working", 4, [id]]);
      assert.deepEqual([f.did(), f.core("done")], [[], []]);
    }
  });

  it("does not close a running session that reports no state, and says how to go on", async () => {
    const f = setup({ spaces: window(null) });
    const err = await failure(taskDoneClose(f.deps, "t1", { project: "demo" }));
    assert.deepEqual([err.error.code, err.exit, err.sessions.map((s) => [s.id, s.terminal])], ["state_unknown", 4, [["s1", "t1"]]]);
    assert.match(err.error.hint, /hc read t1.*\/exit/);
    const g = setup({ spaces: window("idle", null) });
    assert.equal((await failure(workerClose(g.deps, "s2", { task: "t1", project: "demo" }))).error.code, "state_unknown");
    assert.deepEqual([f.did(), g.did(), f.core("done")], [[], [], []]);
    // Its CLI has ended: what is left is a shell, which never reports a state.
    const ended = setup({ spaces: window(null), task: { sessions: [session("s1", "worker", "t1", { running: false })] } });
    assert.equal((await taskDoneClose(ended.deps, "t1", { project: "demo" })).close.closed, true);
  });

  it("goes on without a tab, and reports a session that does not stop", async () => {
    const spaces = window();
    spaces[0].tabs = spaces[0].tabs.filter((t) => t.id !== "tb1");
    const gone = setup({ spaces });
    assert.equal((await taskDoneClose(gone.deps, "t1", { project: "demo" })).close.closed, false);
    const stuck = setup({ sticky: true });
    const err = await failure(taskDoneClose(stuck.deps, "t1", { project: "demo" }));
    assert.equal(err.error.code, "still_running");
    assert.deepEqual(stuck.core("done"), []);
  });

  it("never takes an orchestrator's tab for a task of that name", async () => {
    const f = setup({ task: { id: "orchestrator", sessions: [] } });
    await taskDoneClose(f.deps, "orchestrator", { project: "demo" });
    assert.deepEqual(f.did(), []);
  });
});

describe("worker close", () => {
  const opts = { task: "t1", project: "demo" };
  it("closes any worker's pane (including role=worker), but not a working one", async () => {
    const f = setup();
    assert.equal((await workerClose(f.deps, null, { ...opts, role: "impl" })).closed, true);
    assert.deepEqual(f.did(), [["pane.close", { pane: "p-t2" }]]);

    const primary = setup();
    assert.equal((await workerClose(primary.deps, "s1", opts)).closed, true);
    assert.deepEqual(primary.did(), [["pane.close", { pane: "p-t1" }]]);

    const busy = setup({ spaces: window("idle", "working") });
    assert.equal((await failure(workerClose(busy.deps, "s2", opts))).error.code, "working");
    assert.deepEqual(busy.did(), []);
  });
});

describe("task clean", () => {
  const idle = { task: { status: "done", sessions: [] } };

  it("closes and deletes nothing without approval", async () => {
    const f = setup(idle);
    const asked = await taskClean(f.deps, "t1", { project: "demo" });
    assert.equal(asked.state, "planned");
    assert.match(asked.question, /worktree とブランチを消し、タブを閉じます/);
    f.deps.confirm = async () => false;
    assert.equal((await taskClean(f.deps, "t1", { project: "demo" })).state, "declined");
    assert.deepEqual([f.did(), f.core("clean").filter((c) => c.includes("--yes"))], [[], []]);

    const built = buildCliArgs("task-clean", { name: "t1", project: "demo" });
    assert.equal(built.args.includes("--yes"), false);
    assert.deepEqual(approvalOf(asked, built.args).args, ["task", "clean", "t1", "--project", "demo", "--yes", "--json"]);
  });

  it("says when unmerged commits are already in by content (a squash merge)", async () => {
    const squashed = plan();
    squashed.worktrees = [{ ...squashed.worktrees[0], unmerged_commits: 2, content_merged: true }];
    const f = setup({ ...idle, clean: squashed });
    const asked = await taskClean(f.deps, "t1", { project: "demo" });
    assert.match(asked.question, /未マージのコミット 2 件・内容は取り込み済み/);
  });

  it("does nothing when the core's plan is blocked, even with --yes", async () => {
    const f = setup({ ...idle, clean: plan({ blocked_by: [{ kind: "unmerged", repo: "demo" }] }) });
    const err = await failure(taskClean(f.deps, "t1", { project: "demo", yes: true }));
    assert.deepEqual([err.error.code, err.exit], ["blocked", 4]);
    assert.match(err.error.message, /demo に未マージのコミットがあります/);
    assert.deepEqual([f.calls.herdr, f.core("clean").length], [[], 1]);
  });

  it("closes the tab before the core deletes, and shows a core failure after that", async () => {
    const f = setup(idle);
    f.deps.confirm = async () => {
      assert.deepEqual(f.did(), []);
      return true;
    };
    assert.equal((await taskClean(f.deps, "t1", { project: "demo" })).state, "cleaned");
    assert.deepEqual(f.tabs(), ["tbO", "tb2", "tbH"]);

    const g = setup({ ...idle, clean: { ...plan(), afterYes: errorReply("dirty", 4, "未コミットの変更") } });
    const err = await failure(taskClean(g.deps, "t1", { project: "demo", yes: true }));
    assert.deepEqual([err.exit, err.steps.map((s) => s.command)], [4, ["tab.close"]]);
    assert.match(err.error.message, /^タブは閉じましたが.*未コミットの変更/);
  });

  it("refuses to close the pane it runs in", async () => {
    const f = setup(idle);
    f.deps.env = { HC_TERMINAL_ID: "tS" };
    assert.equal((await failure(taskClean(f.deps, "t1", { project: "demo", yes: true }))).error.code, "own_pane");
    assert.deepEqual(f.did(), []);
  });
});

describe("a tab closed by hand", () => {
  const machines = [{ name: null, layout: "ready" }];
  const live = (spaces) => ({
    spaces,
    machines,
    panes: spaces.flatMap((s) => s.tabs).flatMap((t) => t.terminals.map((x) => ({ ...x, tab: t.id }))),
  });
  const without = (id) => window().map((s) => ({ ...s, tabs: s.tabs.filter((t) => t.id !== id) }));
  const opts = { project: "demo", terminal: ["t1", "t2", "tS"] };

  it("is seen when only the tab goes, and recorded as done", async () => {
    const before = readTabs(live(window()));
    const [tab, ...more] = closedTabs(before, live(without("tb1")));
    assert.equal(more.length, 0);
    assert.deepEqual(tabClosedArgs(tab).slice(0, 4), ["task", "tab-closed", "--project", "demo"]);
    assert.deepEqual(tab.terminals, opts.terminal);

    const f = setup({ spaces: without("tb1") });
    assert.equal((await tabClosed(f.deps, opts)).recorded, true);
    assert.deepEqual(f.core("done"), [["task", "done", "t1", "--project", "demo", "--closed-by", "tab", "--json"]]);
    assert.equal((await tabClosed(f.deps, opts)).recorded, false);
    assert.equal(f.core("done").length, 1);
  });

  it("is seen while another registered machine can't be reached", () => {
    const machines = [{ name: null, layout: "ready" }, { name: "mini", layout: "unavailable" }];
    const before = readTabs({ ...live(window()), machines });
    assert.deepEqual(closedTabs(before, { ...live(without("tb1")), machines }).map((t) => t.id), ["tb1"]);
    assert.deepEqual(closedTabs(before, { ...live([]), machines }), []);
  });

  it("is not a space closed as a whole, a closed pane, or an unreadable or lost core", async () => {
    const before = readTabs(live(window()));
    assert.deepEqual(closedTabs(before, live([])), []);
    const fewer = window();
    fewer[0].tabs[1].terminals.pop();
    assert.deepEqual(closedTabs(before, live(fewer)), []);
    assert.deepEqual(closedTabs(before, { ...live(without("tb1")), machines: [{ name: null, layout: "unavailable" }] }), []);
    const f = setup({ spaces: without("tb1"), reasons: { t1: "holder_lost" } });
    assert.equal((await tabClosed(f.deps, opts)).reason, "not_closed_by_hand");
    assert.deepEqual(f.core("done"), []);
  });

  it("requires all task workers to have stopped and unmarked terminals to be killed", async () => {
    // One worker's pane was closed by hand, then the remaining worker's shell ended by itself.
    const exited = setup({ spaces: without("tb1"), reasons: { t1: "exited", t2: "killed" } });
    assert.equal((await tabClosed(exited.deps, opts)).reason, "not_closed_by_hand");
    // Another worker of the same task is still running in another tab: do not mark done.
    const stillRunning = setup({
      spaces: window(),
      task: { sessions: [session("s1", "worker", "t1", { running: true }), session("s2", "impl", "t2", { running: true })] },
    });
    assert.equal((await tabClosed(stillRunning.deps, { project: "demo", terminal: ["t2"] })).reason, "session_running");
    assert.deepEqual([exited.core("done"), stillRunning.core("done")], [[], []]);
    // A worker moved out of the task's tab does not hide that the tab was closed.
    const moved = without("tb1");
    moved[0].tabs[0].terminals.push(pane("t2"));
    assert.deepEqual(closedTabs(readTabs(live(window())), live(moved)).map((t) => t.terminals), [["t1", "tS"]]);
  });

  it("is still recorded after worker close", async () => {
    const f = setup();
    const before = readTabs(live(f.state.spaces));
    await workerClose(f.deps, "s2", { task: "t1", project: "demo" });
    const then = readTabs(live(f.state.spaces), before);
    f.state.spaces[0].tabs = f.state.spaces[0].tabs.filter((t) => t.id !== "tb1");
    const [tab] = closedTabs(then, live(f.state.spaces));
    assert.equal((await tabClosed(f.deps, { project: "demo", terminal: tab.terminals })).recorded, true);
  });

  it("is not recorded a second time when a command closed it", async () => {
    const f = setup();
    let watcher;
    const herdrApp = f.deps.herdrApp;
    f.deps.herdrApp = async (args) => {
      const res = await herdrApp(args);
      if (args[1] === "tab.close") watcher = await tabClosed(f.deps, opts); // before the command records done
      return res;
    };
    await taskDoneClose(f.deps, "t1", { project: "demo" });
    assert.equal(watcher.reason, "closed_by_command");
    assert.deepEqual(f.core("done"), [["task", "done", "t1", "--project", "demo", "--json"]]);
  });

  it("shows in status and comes first among the tasks to resume", async () => {
    const tasks = [
      { id: "a", project: "demo", status: "done", running_sessions: 0, interrupted: false, updated_at: "2026-12-10T12:00:00+09:00" },
      { id: "b", project: "demo", status: "active", running_sessions: 0, interrupted: true, updated_at: "2026-12-10T11:00:00+09:00" },
      { id: "c", project: "demo", status: "done", closed_by: "tab", running_sessions: 0, interrupted: false, updated_at: "2026-12-10T10:00:00+09:00" },
      { id: "d", project: "demo", status: "active", running_sessions: 1, interrupted: false },
    ];
    const f = makeFakes({
      spaces: [],
      core: (args) => (args[1] === "list" ? { schema: "cos.task-list/1", ok: true, tasks } : taskReply(args[2], "demo", { status: "active" })),
    });
    const text = statusSummary(await status(f.deps, {}));
    assert.match(text, /demo\/b \[active\].*中断（再開できます）/);
    assert.match(text, /demo\/c \[done\].*手で閉じて完了/);
    assert.doesNotMatch(text, /demo\/a/);
    const rows = resumableRows(await resumable(f.deps, {}), "demo");
    assert.deepEqual(rows.map((r) => [r.id, r.note]), [["c", "手で閉じて完了"], ["b", "中断"], ["a", "完了"]]);
  });
});

describe("task wait", () => {
  const run = async (replies, spaces = window("working"), { terminalInfo } = {}) => {
    let i = 0;
    let at = 0;
    const f = makeFakes({
      spaces: spaces ?? [],
      core: (args) =>
        args[1] === "show" ? { ...taskReply("t1", "demo", replies[Math.min(i++, replies.length - 1)]), closed_by: replies[Math.min(i, replies.length) - 1].closed_by } : null,
    });
    if (spaces === null) f.deps.herdrApp = async () => ({ code: 1, stdout: "", stderr: "no window" });
    if (terminalInfo) f.deps.terminalInfo = terminalInfo;
    f.deps.clock = () => at;
    f.deps.sleep = async (ms) => {
      at += ms;
    };
    const out = await taskWait(f.deps, ["t1"], { project: "demo", timeout: 60 });
    assert.equal(f.calls.herdr.some((c) => c[0] === "do"), false);
    return { out, event: out.tasks[0]?.event ?? null, session: out.tasks[0]?.session ?? null, polls: i };
  };
  const working = { status: "active", sessions: [session("s1", "worker", "t1")] };
  const stopped = (extra) => ({ status: "active", sessions: [session("s1", "worker", "t1", { running: false, ...extra })] });

  it("returns when a worker becomes idle/done, blocked, error, stopped, interrupted or waiting", async () => {
    for (const [reply, event] of [
      [{ ...working, status: "waiting" }, "waiting"],
      [stopped({ ended_at: "x" }), "worker_stopped"],
      [stopped({ interrupted: true }), "worker_interrupted"],
    ]) {
      const now = await run([reply]);
      assert.deepEqual([now.event, now.polls], [event, 1]);
      assert.equal((await run([working, working, reply])).event, event);
    }
    for (const [paneState, event] of [
      ["idle", "worker_idle"],
      ["done", "worker_idle"],
      ["blocked", "worker_blocked"],
      ["error", "worker_error"],
    ]) {
      const res = await run([working], window(paneState));
      assert.equal(res.event, event);
      assert.deepEqual(res.session, { id: "s1", role: "worker", agent: "claude", terminal: "t1" });
    }
    const idleOut = await run([working], window("idle"));
    assert.match(waitSummary(idleOut.out), /ワーカーのターンが終わりました（s1 worker:claude・端末 t1）/);
  });

  it("falls back to hc get status when Herdr App window is unavailable", async () => {
    const res = await run([working], null, {
      terminalInfo: async (t) => (t === "t1" ? { pid: 100, foregroundPid: null, labels: {}, status: "idle" } : null),
    });
    assert.equal(res.event, "worker_idle");
    assert.equal(res.out.host, "hc");
    assert.equal(res.session.terminal, "t1");
  });

  it("reports a tab closed by hand as that, not as the interruption seen first", async () => {
    const { event } = await run([working, stopped({ interrupted: true }), { ...stopped({ interrupted: true }), status: "done", closed_by: "tab" }]);
    assert.equal(event, "tab_closed");
  });

  it("says so when time runs out", async () => {
    const { out } = await run([working]);
    assert.deepEqual([out.timed_out, out.tasks, out.pending.map((t) => t.id)], [true, [], ["t1"]]);
  });
});

describe("task send-back", () => {
  const MESSAGE = "# テストが足りない\n\n境界値も確かめる\n";
  /** A core whose task keeps its status; the worker runs unless stopped, and again once a pane or tab started it. */
  const core = (over = {}) => {
    const state = { status: "waiting", running: true, note: "報告済み", extraSessions: [], ...over };
    const f = makeFakes({
      spaces: window("working"),
      core: (args) => {
        const key = args.slice(0, 2).join(" ");
        const value = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
        if (key === "project show") return projectReply("demo");
        if (key === "task resume") return { schema: "cos.launch-plan/1", ok: true, resume: { from: "s1", conversation: true }, record: { role: "worker", agent: "claude" } };
        if (key === "task update") {
          state.status = value("--status") ?? state.status;
          state.note = value("--note") ?? state.note;
        }
        const started = f.calls.herdr.some((c) => c[1] === "pane.split");
        if (started) state.status = "active";
        const sessions = [
          session("s1", "worker", "t1", { running: state.running }),
          ...state.extraSessions,
          ...(started ? [session("s3", "worker", "tN")] : []),
        ];
        return taskReply("t1", "demo", { status: state.status, progress: { note: state.note }, sessions });
      },
    });
    f.sent = [];
    f.deps.hcSend = async (...a) => f.sent.push([...a, state.status]);
    f.deps.readMessage = async () => MESSAGE;
    f.deps.cwd = "/work";
    return { ...f, task: state };
  };
  const opts = { project: "demo", messageFile: "back.md" };

  it("makes the task active, keeps the point and sends ONLY pure message text (no COS boilerplate) to the running worker", async () => {
    const f = core();
    const out = await taskSendBack(f.deps, "t1", opts);
    assert.deepEqual([out.delivered, out.session, f.task.note], ["sent", "s1", "差し戻し: テストが足りない"]);
    const [[terminal, text, status]] = f.sent;
    assert.deepEqual([terminal, status], ["t1", "active"]);
    assert.equal(text, MESSAGE.trim());
    assert.doesNotMatch(text, /cos task update/);
    assert.equal((await taskWait(f.deps, ["t1"], { project: "demo", timeout: 0 })).timed_out, true);
  });

  it("requires --session or --role when multiple workers are running, and sends to the chosen one", async () => {
    const f = core({ extraSessions: [session("s2", "review", "t2", { running: true })] });
    assert.equal((await failure(taskSendBack(f.deps, "t1", opts))).error.code, "usage");
    const out = await taskSendBack(f.deps, "t1", { ...opts, role: "review" });
    assert.deepEqual([out.delivered, out.session, f.sent[0][0]], ["sent", "s2", "t2"]);
  });

  it("resumes a stopped worker with the message and no --guide-file or --guide-file-on-new", async () => {
    const f = core({ running: false });
    const out = await taskSendBack(f.deps, "t1", { ...opts, note: "境界値" });
    assert.deepEqual([out.delivered, out.session, f.sent, f.task.note], ["resumed", "s3", [], "差し戻し: 境界値"]);
    const { argv } = JSON.parse(f.calls.herdr.find((c) => c[1] === "pane.split")[2]);
    assert.equal(argv[argv.indexOf("--prompt-file") + 1], "/work/back.md");
    assert.ok(!argv.includes("--guide-file"), "no --guide-file");
    assert.ok(!argv.includes("--guide-file-on-new"), "no --guide-file-on-new");
  });

  it("puts the task back to waiting when the message cannot be sent", async () => {
    const f = core();
    f.deps.hcSend = async () => {
      throw new Error("blocked");
    };
    assert.equal((await failure(taskSendBack(f.deps, "t1", opts))).error.code, "send_failed");
    assert.deepEqual([f.task.status, f.task.note], ["waiting", "報告済み"]);
  });
});
