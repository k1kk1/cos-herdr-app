import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { errorResult } from "../lib/herdr-cos.js";
import { projectOpen, projectResume } from "../lib/project.js";
import { WS, makeFakes, projectReply } from "./fakes.mjs";

const START = ["/bin/zsh", "-lic", '"$@"; exec "$0" -li', "/bin/zsh", "cos", "start", "--project", "cos"];

/**
 * A project space whose tab has: t1, where the orchestrator ended; t2, a person's shell;
 * t3, where it ended too but a program runs now. `orchestrator` starts when a pane or tab is made.
 */
function setup({ name = "orchestrator", terminals = ["t1", "t2", "t3"], starts = true, conversation = true, running = false, processes } = {}) {
  let up = running;
  const f = makeFakes({
    spaces: [{ id: "sp1", name: "cos", folder: `${WS}/cos`, machine: null, tabs: name ? [{ id: "tb1", name, terminals: terminals.map((t) => ({ terminal: t, pane: `p-${t}` })) }] : [] }],
    core: (args) => {
      if (args[0] === "project") return projectReply("cos", { orchestrator: { running: up, pid: up ? 100 : null } });
      return {
        schema: "cos.launch-plan/1",
        ok: true,
        record: { agent: "claude" },
        resume: args.includes("--resume") ? { from: "x", conversation } : null,
        warnings: conversation ? [] : [{ code: "conversation_missing", hint: "ない" }],
      };
    },
  });
  const argvOf = { t1: START, t2: ["/bin/zsh", "-li"], t3: START };
  const pidOf = { t1: 100, t2: 200, t3: 300 };
  f.deps.terminalInfo = async (t) => ({ pid: pidOf[t] ?? null, argv: argvOf[t] ?? START, labels: {} });
  f.deps.processes = async () =>
    processes ?? [
      { pid: 100, ppid: 1, command: "/bin/zsh -li" },
      { pid: 200, ppid: 1, command: "/bin/zsh -li" },
      { pid: 300, ppid: 1, command: "/bin/zsh -li" },
      { pid: 301, ppid: 300, command: "vim" },
    ];
  const herdrApp = f.deps.herdrApp;
  f.deps.herdrApp = async (args) => {
    if (starts && ["pane.split", "tab.new", "space.new"].includes(args[1])) up = true;
    return herdrApp(args);
  };
  const tabs = () => f.state.spaces[0].tabs;
  return { ...f, tabs };
}
const commands = (out) => out.steps.map((s) => s.command);
const startOf = (out) => {
  const { argv } = out.steps.find((s) => s.args.argv).args;
  return argv.slice(argv.indexOf("cos")).filter((w) => !w.endsWith(".md") && w !== "--prompt-file");
};

describe("project resume", () => {
  it("continues in the stopped tab and closes only the pane the orchestrator left", async () => {
    const f = setup();
    const out = await projectResume(f.deps, "cos");
    assert.deepEqual(commands(out), ["space.select", "tab.select", "pane.split", "pane.close"]);
    assert.deepEqual(startOf(out), ["cos", "start", "--project", "cos", "--resume"]);
    assert.equal(out.steps[2].args.pane, "p-t1");
    assert.equal(out.steps[3].args.pane, "p-t1");
    assert.equal(out.orchestrator, "resumed");
    assert.equal(f.tabs().length, 1);
    assert.deepEqual(f.tabs()[0].terminals.slice(0, 2).map((t) => t.terminal), ["t2", "t3"]);
  });

  it("--new and project open start a new conversation in the same tab, also a renamed one", async () => {
    for (const run of [(f) => projectResume(f.deps, "cos", { new: true }), (f) => projectOpen(f.deps, "cos")]) {
      const f = setup({ name: "renamed", terminals: ["t1"] });
      const out = await run(f);
      assert.deepEqual(startOf(out), ["cos", "start", "--project", "cos"]);
      assert.equal(out.orchestrator, "started");
      assert.deepEqual(f.tabs().map((t) => [t.name, t.terminals.length]), [["renamed", 1]]);
    }
  });

  it("makes the tab when there is none and says when the conversation is missing", async () => {
    const f = setup({ name: null, conversation: false });
    const out = await projectResume(f.deps, "cos");
    assert.deepEqual(commands(out), ["space.select", "tab.new"]);
    assert.deepEqual([out.orchestrator, out.resume.conversation, out.hint], ["started", false, "ない"]);
  });

  it("only selects a running orchestrator, and --new says to end it first", async () => {
    const f = setup({ running: true });
    const out = await projectResume(f.deps, "cos", { new: true });
    assert.deepEqual(commands(out), ["space.select", "tab.select"]);
    assert.equal(out.orchestrator, "running");
    assert.match(out.hint, /終わらせてから/);
  });

  it("does not start a second one while the first is still launching", async () => {
    const f = setup({ terminals: ["t1"], processes: [{ pid: 100, ppid: 1, command: START.join(" ") }] });
    assert.deepEqual(commands(await projectOpen(f.deps, "cos")), ["space.select", "tab.select"]);
  });

  it("keeps the old pane when the start cannot be confirmed", async () => {
    const f = setup({ terminals: ["t1"], starts: false });
    const err = await projectResume(f.deps, "cos").then(() => assert.fail("expected a failure"), errorResult);
    assert.equal(err.error.code, "not_started");
    assert.equal(f.tabs()[0].terminals[0].terminal, "t1");
  });

  it("closes the pane the command was typed in last", async () => {
    const f = setup({
      terminals: ["t1"],
      processes: [
        { pid: 100, ppid: 1, command: "/bin/zsh -li" },
        { pid: 150, ppid: 100, command: "node herdr-cos" },
      ],
    });
    Object.assign(f.deps, { ownPid: 150, env: { HC_TERMINAL_ID: "t1" } });
    assert.equal(commands(await projectResume(f.deps, "cos")).at(-1), "pane.close");
  });
});
