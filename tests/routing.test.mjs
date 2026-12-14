// routing.toml: the limited TOML reader, config check, routing and the
// candidate choice for `worker start --role` (stage 4 of the Phase 2 design).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { main } from "../lib/cli.js";
import {
  TomlError,
  chooseAgent,
  chooseWorkerAgent,
  configCheck,
  parseToml,
  resolveRouting,
  routingCommand,
  routingPath,
  shapeProblems,
} from "../lib/routing.js";
import { errorReply, taskReply } from "./fakes.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const EXAMPLE = readFileSync(join(here, "..", "config.example", "routing.toml"), "utf8");
const HOME = "/home/u";
const ROUTING = `${HOME}/.config/herdr-app/cos/routing.toml`;

const SAMPLE = `
schema = 1
[models.claude]
agent = "claude"
[models.codex]
agent = "codex"
[models.gemini-4-neon]
agent = "antigravity"
model = "gemini-4-neon"

[roles.impl]
candidates = ["codex", "claude", "gemini-4-neon"]
[roles.review]
candidates = ["claude", "codex", "gemini-4-neon"]
differ_from = "impl"

[fallback]
max_chain = 3
`;

const routing = () => resolveRouting(parseToml(SAMPLE));

/** Deps with files in a map and a fake core answering `cos start --print`. */
function makeDeps({ files = {}, env = {}, core } = {}) {
  const calls = [];
  return {
    calls,
    deps: {
      homeDir: HOME,
      env,
      readFile: async (p) => (p in files ? files[p] : null),
      runCos: async (args) => {
        calls.push(args);
        const reply = core ? core(args) : null;
        if (!reply) return { code: 127, stdout: "", stderr: "cos: not found" };
        return { code: reply.ok === false ? reply.exit : 0, stdout: JSON.stringify(reply), stderr: "" };
      },
    },
  };
}

const launchPlan = { schema: "cos.launch-plan/1", ok: true, argv: ["x"] };
const coreKnowing = (known) => (args) => {
  const agent = args[args.indexOf("--agent") + 1];
  return known.includes(agent) ? launchPlan : errorReply("unsupported_agent", 2, `${agent} は非対応`);
};

function capture(argv, deps) {
  let out = "";
  let err = "";
  return main(argv, {
    deps,
    stdout: { write: (s) => (out += s) },
    stderr: { write: (s) => (err += s) },
  }).then((code) => ({ code, out, err }));
}

describe("parseToml", () => {
  it("reads tables, strings, integers, string arrays and comments", () => {
    const doc = parseToml(`schema = 1 # c
[models."a b"]
agent = "x\\"y"
[roles.r]
candidates = [
  "a", # first
  "b",
]
`);
    assert.equal(doc.schema, 1);
    assert.equal(doc.models["a b"].agent, 'x"y');
    assert.deepEqual(doc.roles.r.candidates, ["a", "b"]);
  });

  it("reads the sample in config.example without problems", () => {
    const doc = parseToml(EXAMPLE);
    assert.deepEqual(shapeProblems(doc), []);
    const r = resolveRouting(doc);
    assert.ok("worker" in r.roles);
    assert.ok(!("lead" in r.roles));
    assert.deepEqual(r.roles.impl.candidates.map((c) => c.agent), ["codex", "claude", "antigravity"]);
    assert.equal(r.roles.review.differ_from, "impl");
  });

  it("rejects what it does not read, with the line", () => {
    for (const [text, line] of [
      ["schema = 1\nx = true", 2],
      ["[[a]]", 1],
      ['a = "b" c', 1],
      ["[a]\n[a]", 2],
      ['a = "x"\na = "y"', 2],
      ["a = 1.5", 1],
    ]) {
      assert.throws(() => parseToml(text), (e) => e instanceof TomlError && e.line === line, text);
    }
  });
});

describe("shape problems", () => {
  it("finds a missing alias, a missing differ_from role and a bad max_chain", () => {
    const doc = parseToml(`schema = 1
[models.claude]
agent = "claude"
[roles.review]
candidates = ["claude", "gemini-5"]
differ_from = "impl"
[fallback]
max_chain = 0
`);
    const where = shapeProblems(doc).map((p) => p.where);
    assert.deepEqual(where, ["roles.review.candidates[1]", "roles.review.differ_from", "fallback.max_chain"]);
  });
});

describe("chooseAgent", () => {
  it("takes the candidates in order", () => {
    const c = chooseAgent({ routing: routing(), role: "impl", task: taskReply("t", "p").task });
    assert.equal(c.agent, "codex");
    assert.equal(c.source, "routing");
    assert.deepEqual(c.candidates, ["codex", "claude", "gemini-4-neon"]);
    assert.deepEqual(c.skipped, []);
  });

  it("uses the base role for a numbered role and resolves model", () => {
    const r = routing();
    r.roles.impl.candidates = [r.roles.impl.candidates[2]];
    const c = chooseAgent({ routing: r, role: "impl-2", task: null });
    assert.deepEqual([c.agent, c.model, c.alias], ["antigravity", "gemini-4-neon", "gemini-4-neon"]);
  });

  it("skips the agent the differ_from role used", () => {
    const task = taskReply("t", "p", { sessions: [{ id: "s2", role: "impl", agent: "claude" }] }).task;
    const c = chooseAgent({ routing: routing(), role: "review", task });
    assert.equal(c.agent, "codex");
    assert.deepEqual(c.skipped, [{ alias: "claude", agent: "claude", reason: "differ_from" }]);
    // No impl session yet: the first candidate.
    assert.equal(chooseAgent({ routing: routing(), role: "review", task: taskReply("t", "p").task }).agent, "claude");
  });

  it("differ_from does not count a session replaced before it reported anything", () => {
    const pick = (first) => {
      const sessions = [{ id: "s2", role: "impl", agent: "claude", ...first }, { id: "s3", role: "impl", agent: "codex", retry_of: "s2" }];
      return chooseAgent({ routing: routing(), role: "review", task: taskReply("t", "p", { sessions }).task }).agent;
    };
    assert.equal(pick({ report: null }), "claude");
    assert.equal(pick({ report: "reports/s2-impl-1.md" }), "antigravity");
  });

  it("--agent wins and needs no routing.toml", () => {
    const c = chooseAgent({ routing: null, role: "impl", agent: "pi", model: "m" });
    assert.deepEqual([c.agent, c.model, c.source], ["pi", "m", "flag"]);
  });

  it("without routing.toml asks for --agent (exit 2)", () => {
    assert.throws(
      () => chooseAgent({ routing: null, source: ROUTING, role: "impl" }),
      (e) => e.code === "no_routing" && e.exit === 2 && /--agent/.test(e.message) && /config\.example/.test(e.hint),
    );
  });

  it("an unknown role is exit 2", () => {
    assert.throws(() => chooseAgent({ routing: routing(), role: "deploy" }), (e) => e.code === "unknown_role" && e.exit === 2);
  });

  it("--retry-of takes the candidate after the failed session's agent", () => {
    const task = taskReply("t", "p", { sessions: [{ id: "s2", role: "impl", agent: "codex" }] }).task;
    const c = chooseAgent({ routing: routing(), role: "impl", task, retryOf: "s2" });
    assert.deepEqual([c.agent, c.source, c.retry_of, c.chain], ["claude", "retry", "s2", 1]);
  });

  it("--retry-of follows the chain, skips tried agents and differ_from, and takes the role from the session", () => {
    const task = taskReply("t", "p", {
      sessions: [
        { id: "s2", role: "impl", agent: "claude" },
        { id: "s3", role: "review", agent: "codex" },
      ],
    }).task;
    // review: claude is impl's agent, codex failed → gemini.
    const c = chooseAgent({ routing: routing(), role: null, task, retryOf: "s3" });
    assert.equal(c.role, "review");
    assert.equal(c.agent, "antigravity");
    assert.deepEqual(c.skipped.map((s) => s.reason), ["before_retry", "before_retry"]);
  });

  it("stops at max_chain and when no candidate is left", () => {
    const sessions = [
      { id: "s2", role: "impl", agent: "codex" },
      { id: "s3", role: "impl", agent: "claude", retry_of: "s2" },
      { id: "s4", role: "impl", agent: "antigravity", retry_of: "s3" },
    ];
    const task = taskReply("t", "p", { sessions }).task;
    assert.throws(() => chooseAgent({ routing: routing(), role: "impl", task, retryOf: "s4" }), (e) => e.code === "retry_limit" && e.exit === 4);
    const r = routing();
    r.fallback.max_chain = 10;
    assert.throws(() => chooseAgent({ routing: r, role: "impl", task, retryOf: "s4" }), (e) => e.code === "no_candidate");
  });

  it("an unknown --retry-of session is exit 2", () => {
    assert.throws(
      () => chooseAgent({ routing: routing(), role: "impl", task: taskReply("t", "p").task, retryOf: "s9" }),
      (e) => e.code === "not_found" && e.exit === 2,
    );
  });
});

describe("reading routing.toml from HERDR_APP_HOME", () => {
  it("routingPath follows HERDR_APP_HOME", () => {
    assert.equal(routingPath({}, HOME), ROUTING);
    assert.equal(routingPath({ HERDR_APP_HOME: "/x" }, HOME), "/x/cos/routing.toml");
  });

  it("chooseWorkerAgent reads the file; a file with an unknown alias is exit 2", async () => {
    const ok = makeDeps({ files: { [ROUTING]: SAMPLE } });
    assert.equal((await chooseWorkerAgent(ok.deps, { role: "impl" })).agent, "codex");
    const bad = makeDeps({ files: { [ROUTING]: SAMPLE.replace('"claude", "gemini-4-neon"]', '"claude", "gemini-5"]') } });
    await assert.rejects(chooseWorkerAgent(bad.deps, { role: "impl" }), (e) => e.code === "config" && e.exit === 2);
    const none = makeDeps();
    await assert.rejects(chooseWorkerAgent(none.deps, { role: "impl" }), (e) => e.code === "no_routing" && e.exit === 2);
    assert.equal((await chooseWorkerAgent(none.deps, { role: "impl", agent: "codex" })).source, "flag");
  });

  it("routing without the file is ok with source null", async () => {
    const r = await routingCommand(makeDeps().deps);
    assert.deepEqual([r.ok, r.source, r.roles], [true, null, {}]);
  });
});

describe("config check", () => {
  it("asks the core per agent and reports an agent it does not launch", async () => {
    const text = SAMPLE + '[models.hermes]\nagent = "hermes"\n';
    const { deps, calls } = makeDeps({ files: { [ROUTING]: text }, core: coreKnowing(["claude", "codex", "antigravity"]) });
    const r = await configCheck(deps);
    assert.equal(r.ok, false);
    assert.equal(r.exit, 2);
    assert.deepEqual(r.problems, [{ where: "models.hermes.agent", message: "エージェント hermes は cos が起動に対応していない" }]);
    assert.deepEqual(calls[0], ["start", "--global", "--agent", "claude", "--print", "--json"]);
    assert.deepEqual(r.agents.filter((a) => !a.known), [{ agent: "hermes", known: false }]);
  });

  it("fails when the core cannot answer", async () => {
    await assert.rejects(configCheck(makeDeps({ files: { [ROUTING]: SAMPLE } }).deps), (e) => e.code === "core_output");
  });
});

describe("CLI", () => {
  it("config check exits 2 for an unknown alias", async () => {
    const text = SAMPLE.replace('candidates = ["claude", "codex"', 'candidates = ["claude", "gemini-5"');
    const { deps } = makeDeps({ files: { [ROUTING]: text }, core: coreKnowing(["claude", "codex", "antigravity"]) });
    const res = await capture(["config", "check", "--json"], deps);
    assert.equal(res.code, 2);
    const out = JSON.parse(res.out);
    assert.equal(out.schema, "herdr-cos.config-check/1");
    assert.deepEqual(out.problems.map((p) => p.where), ["roles.review.candidates[1]"]);
    const human = await capture(["config", "check"], deps);
    assert.equal(human.code, 2);
    assert.match(human.err, /呼称 gemini-5 が \[models\] にない/);
  });

  it("routing --role prints the resolved candidates", async () => {
    const { deps } = makeDeps({ files: { [ROUTING]: SAMPLE } });
    const res = await capture(["routing", "--role", "review", "--json"], deps);
    assert.equal(res.code, 0, res.err);
    const out = JSON.parse(res.out);
    assert.equal(out.schema, "herdr-cos.routing/1");
    assert.deepEqual(Object.keys(out.roles), ["review"]);
    assert.deepEqual(out.roles.review.candidates[0], { alias: "claude", agent: "claude", model: null, effort: null });
    assert.equal(out.fallback.max_chain, 3);
  });

  it("--skill prints the orchestrator guide and delegation.md, and rejects worker/lead roles", async () => {
    const { deps } = makeDeps();
    deps.readFile = async (p) =>
      p.endsWith("delegation.md") ? "# 自分の決まり\n" : p.includes("/skill/") ? readFileSync(p, "utf8") : null;
    for (const argv of [["--skill"], ["--skill", "--role", "orchestrator"]]) {
      const res = await capture(argv, deps);
      assert.equal(res.code, 0, res.err);
      assert.ok(res.out.startsWith("# Herdr App での手順：オーケストレーター\n"), argv.join(" "));
      assert.ok(res.out.endsWith("\n\n# 自分の決まり\n"));
    }
    for (const role of ["lead", "worker", "review"]) {
      const res = await capture(["--skill", "--role", role], deps);
      assert.equal(res.code, 2, role);
    }
  });

  it("--skill takes no other arguments", async () => {
    const res = await capture(["--skill", "--json"], makeDeps().deps);
    assert.equal(res.code, 2);
  });
});
