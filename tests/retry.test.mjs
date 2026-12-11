import { describe, it } from "node:test";
import { leadResumeEntry } from "../lib/routing.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { errorResult, humanSummary } from "../lib/herdr-cos.js";
import { taskRetry } from "../lib/retry.js";
import { makeFakes, projectReply, taskReply } from "./fakes.mjs";

const ROUTING = readFileSync(new URL("../config.example/routing.toml", import.meta.url), "utf8");
const lead = (extra = {}) => ({ id: "s1", role: "lead", agent: "claude", running: true, host_env: { HC_TERMINAL_ID: "tL" }, ...extra });

/** A core whose sessions run while their terminal is in the window; a new `cos task resume` pane is recorded as s<N>. */
function setup({ status = "blocked", tab = "t1", sessions = [lead()], siblings = [] } = {}) {
  const f = makeFakes({
    spaces: [{
      id: "sp1", name: "demo", folder: "/home/u/COS/projects/demo", machine: null,
      tabs: [
        { id: "tbO", name: "orchestrator", terminals: [{ terminal: "tO", pane: "pO", status: "working" }] },
        { id: "tbT", name: tab, terminals: [{ terminal: "tL", pane: "pL", status }, ...siblings] },
      ],
    }],
    // Like Herdr App: a tab goes with its last pane.
    onClose: () => f.state.spaces.forEach((s) => (s.tabs = s.tabs.filter((t) => t.terminals.length > 0))),
    core: (args) => {
      const key = args.slice(0, 2).join(" ");
      if (key === "project show") return projectReply("demo");
      if (key === "task resume") return { schema: "cos.launch-plan/1", ok: true, record: { agent: args[args.indexOf("--agent") + 1] }, resume: { from: "s1", conversation: false } };
      if (key !== "task show") return null;
      const terminals = f.state.spaces.flatMap((s) => s.tabs).flatMap((t) => t.terminals);
      const known = sessions.map((s) => ({ ...s, running: s.running && terminals.some((t) => t.terminal === s.host_env.HC_TERMINAL_ID) }));
      const started = terminals.filter((t) => t.argv?.includes("--retry-of")).map((t, i) => ({
        id: `s${sessions.length + 1 + i}`, role: "lead", agent: t.argv[t.argv.indexOf("--agent") + 1], running: true, host_env: { HC_TERMINAL_ID: t.terminal },
      }));
      return taskReply("t1", "demo", { status: "active", sessions: [...known, ...started] });
    },
  });
  const guides = f.deps.readFile;
  f.deps.readFile = async (p) => (p.endsWith("/routing.toml") ? ROUTING : guides(p));
  f.deps.env = { HC_TERMINAL_ID: "tO" };
  const did = () => f.calls.herdr.filter((c) => c[0] === "do").map((c) => [c[1], JSON.parse(c[2])]);
  return { ...f, did, tab: () => f.state.spaces[0].tabs.find((t) => t.id === "tbT") };
}

const failure = (p) => p.then(() => assert.fail("expected an error"), errorResult);

describe("task retry", () => {
  it("ends the blocked lead and starts the next candidate in the same (renamed) tab", async () => {
    const f = setup({ tab: "renamed" });
    f.deps.terminalInfo = async () => null;
    const out = await taskRetry(f.deps, "t1", { project: "demo" });
    assert.deepEqual([out.lead, out.session, out.retry.from, out.retry.agent, out.tab.id], ["replaced", "s2", "s1", "codex", "tbT"]);
    // Only the new lead is left: the old one and the shell that kept the tab are closed.
    const [only, ...rest] = f.tab().terminals;
    assert.equal(rest.length, 0);
    assert.deepEqual(only.argv, [
      "/bin/zsh", "-lic", '"$@"; exec "$0" -li', "/bin/zsh",
      "cos", "task", "resume", "t1", "--project", "demo", "--role", "lead", "--agent", "codex", "--retry-of", "s1",
      "--guide-file-on-new", leadResumeEntry(),
    ]); // no --guide-file: a retried lead gets only the entry line, and only in a new conversation
    assert.equal(readFileSync(leadResumeEntry(), "utf8"), "作業を始める前に `herdr-cos --skill --role lead` で手順と承認ルールを確認する。\n");
    assert.equal(f.state.paneNames[only.pane], "lead:codex");
    assert.match(humanSummary(out), /s1:claude → s2:codex/);
  });

  it("needs no extra shell beside a worker, and leaves an ended lead's pane", async () => {
    const f = setup({ siblings: [{ terminal: "tW", pane: "pW", status: "working" }] });
    await taskRetry(f.deps, "t1", { project: "demo" });
    assert.deepEqual(f.did().filter(([c]) => /split|close/.test(c)).map(([c, a]) => [c, a.pane]), [["pane.close", "pL"], ["pane.split", "pW"]]);

    const ended = setup({ status: null, sessions: [lead({ running: false })] });
    assert.equal((await taskRetry(ended.deps, "t1", { project: "demo" })).session, "s2");
    assert.deepEqual(ended.did().filter(([c]) => c === "pane.close"), []);
  });

  it("changes nothing while the lead works or when no candidate is left", async () => {
    const busy = setup({ status: "working" });
    assert.equal((await failure(taskRetry(busy.deps, "t1", { project: "demo" }))).error.code, "working");
    const last = setup({ sessions: [lead({ agent: "antigravity", model: "gemini-4-neon" })] });
    const err = await failure(taskRetry(last.deps, "t1", { project: "demo" }));
    assert.deepEqual([err.error.code, err.exit], ["no_candidate", 4]);
    assert.match(err.error.hint, /オーナーに知らせ/);
    assert.deepEqual([busy.did(), last.did()], [[], []]);
  });
});
