// `herdr-cos setup` in a temporary HOME, with functions standing in for `cos` and `herdr-app`.
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beatText } from "../mod-watch.js";
import { RULES_BLOCK, RULES_END, RULES_START, WATCH_BLOCK, setup, setupSummary } from "../lib/setup.js";

const source = join(dirname(fileURLToPath(import.meta.url)), "..");
let home;
let repo;
let app;
let rules;
let deps;
let layout;
let options;

const put = (path, text) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
const tree = (dir = home) =>
  readdirSync(dir, { withFileTypes: true, recursive: true })
    .map((e) => join(e.parentPath, e.name))
    .sort()
    .map((p) => [p, lstatSync(p).isSymbolicLink() ? readlinkSync(p) : lstatSync(p).isFile() ? readFileSync(p, "utf8") : "dir"]);
const states = (r) => Object.fromEntries(r.steps.map((s) => [s.name, s.state]));
const json = (path) => JSON.parse(readFileSync(path, "utf8"));
const beat = (ago, cli = { ok: true, at: "x", error: null }) =>
  put(join(app, "cos", "watch.json"), beatText({ at: new Date(Date.now() - ago), reading: true, cli }));
const ROOT = { id: "root", type: "row", children: [{ id: "main", type: "block", content: { tab: "active" } }] };

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "herdr-cos-setup-")));
  const workspace = join(home, "COS", "projects", "cos-herdr-app");
  repo = join(workspace, "repos", "cos-herdr-app");
  app = join(home, ".config", "herdr-app");
  rules = join(home, "COS", "AGENTS.md");
  for (const d of ["bin", "config.example"]) cpSync(join(source, d), join(repo, d), { recursive: true });
  put(join(workspace, "project.md"), "x");
  put(join(app, "layouts", "main.json"), JSON.stringify(ROOT));
  put(join(app, "installed.json"), JSON.stringify({ "layout:main": {} }));
  put(join(home, "bin", "claude"), "");
  chmodSync(join(home, "bin", "claude"), 0o755);
  layout = "main";
  options = "--prompt-file --resume --guide-file --new --closed-by --yes";
  const out = (data) => ({ code: 0, stdout: typeof data === "string" ? data : JSON.stringify(data), stderr: "" });
  const project = { slug: "cos-herdr-app", workspace, memory_id: "cos-herdr-app" };
  deps = {
    cosBin: "cos",
    homeDir: home,
    env: { PATH: `${join(home, "bin")}:${join(home, ".local", "bin")}` },
    repoRoot: repo,
    sleep: async () => {},
    runCos: async (args) => {
      if (args.includes("--help")) return out(options);
      if (args[0] === "hook") return out(`hook status: agent=${args[2]} installed=yes mcp=yes scope=cwd`);
      if (args[0] === "start") return out({ schema: "cos.launch-plan/1", ok: true });
      if (args[1] === "list") return out({ schema: "cos.project-list/1", ok: true, projects: existsSync(join(workspace, "project.md")) ? [project] : [] });
      put(join(workspace, "project.md"), "x");
      if (!existsSync(rules)) put(rules, "# 雛形\n");
      return out({ schema: "cos.project/1", ok: true, project });
    },
    herdrApp: async (args) => {
      if (args[0] === "status") return out({ layout });
      if (args[1] === "layout.clone") {
        const a = JSON.parse(args[2]);
        put(join(app, "layouts", `${a.as}.json`), readFileSync(join(app, "layouts", `${a.name}.json`)));
        layout = a.as;
      }
      return out("{}");
    },
  };
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe("setup", () => {
  it("prepares a new Mac, and a second run changes nothing", async () => {
    rmSync(join(home, "COS", "projects", "cos-herdr-app", "project.md")); // cloned by hand: not registered yet
    const first = await setup(deps);
    assert.equal(first.exit, 0, setupSummary(first));
    assert.deepEqual(
      first.steps.filter((s) => s.state === "fixed").map((s) => s.name),
      ["project", "mod_link", "cli_link", "routing", "layout", "rules"],
    );
    assert.equal(realpathSync(join(app, "mods", "herdr-cos")), repo);
    assert.equal(realpathSync(join(home, ".local", "bin", "herdr-cos")), join(repo, "bin", "herdr-cos"));
    assert.equal(readFileSync(join(app, "cos", "routing.toml"), "utf8"), readFileSync(join(source, "config.example", "routing.toml"), "utf8"));
    assert.match(first.steps.find((s) => s.name === "routing").hint, /codex・antigravity（agy）/);
    assert.deepEqual(json(join(app, "layouts", "main.json")), ROOT); // Herdr App's own stays; the copy gets the watcher
    assert.deepEqual(json(join(app, "layouts", "main-cos.json")), { ...ROOT, floating: [WATCH_BLOCK] });
    assert.equal(readFileSync(rules, "utf8"), `# 雛形\n\n${RULES_BLOCK}\n`);

    beat(0);
    const before = tree();
    const second = await setup(deps);
    assert.deepEqual(new Set(Object.values(states(second))), new Set(["ok"]));
    assert.deepEqual(tree(), before);
  });

  it("--check tells a watcher that is placed but not running, or can't run herdr-cos", async () => {
    await setup(deps);
    const watcher = async () => (await setup(deps, { check: true })).steps.find((s) => s.name === "watcher");
    const never = await watcher();
    assert.deepEqual([never.state, /動いていません.*記録なし/.test(never.detail), /touch -h/.test(never.hint)], ["missing", true, true]);
    beat(10 * 60 * 1000);
    assert.match((await watcher()).detail, /動いていません/);
    beat(1000, { ok: false, at: "x", error: "node が見つかりません" });
    assert.match((await watcher()).detail, /herdr-cos を実行できません.*node が見つかりません/);
    beat(1000);
    assert.equal((await watcher()).state, "ok");
  });

  it("--check writes nothing", async () => {
    const before = tree();
    const r = await setup(deps, { check: true });
    assert.deepEqual(tree(), before);
    assert.equal(r.exit, 2);
    assert.deepEqual([states(r).mod_link, states(r).routing, states(r).layout, states(r).rules], Array(4).fill("missing"));
  });

  it("keeps the person's rules, routing.toml and layout, with copies of what it rewrites", async () => {
    const old = `# 自分のルール\n前の文章\n${RULES_START}\n古い節\n${RULES_END}\n後の文章（改行なしで終わる）`;
    put(rules, old);
    const routing = 'schema = 1\n[models.c]\nagent = "claude"\n[roles.impl]\ncandidates = ["c"]\n';
    put(join(app, "cos", "routing.toml"), routing);
    layout = "mine";
    const mine = { ...ROOT, floating: [{ id: "drawer", content: { mod: "board" } }], theme: "x" };
    put(join(app, "layouts", "mine.json"), JSON.stringify(mine));
    const r = await setup(deps);
    assert.equal(r.exit, 0, setupSummary(r));
    assert.equal(readFileSync(rules, "utf8"), old.replace(/<!-- herdr-cos:start[\s\S]*end -->/, () => RULES_BLOCK));
    assert.equal(readFileSync(join(app, "cos", "routing.toml"), "utf8"), routing);
    assert.deepEqual(json(join(app, "layouts", "mine.json")), { ...mine, floating: [...mine.floating, WATCH_BLOCK] });
    const kept = readdirSync(join(app, "cos", "backups")).sort().map((f) => readFileSync(join(app, "cos", "backups", f), "utf8"));
    assert.deepEqual(kept, [old, JSON.stringify(mine)]);
  });

  it("leaves links to another place, unknown layouts and broken markers alone", async () => {
    const other = join(home, "other");
    mkdirSync(join(app, "mods"), { recursive: true });
    mkdirSync(join(home, ".local", "bin"), { recursive: true });
    symlinkSync(other, join(app, "mods", "herdr-cos"));
    symlinkSync(other, join(home, ".local", "bin", "herdr-cos"));
    put(rules, `${RULES_START}\n閉じていない`);
    const r = await setup(deps);
    assert.equal(r.exit, 4);
    assert.deepEqual([states(r).mod_link, states(r).cli_link, states(r).rules, states(r).layout], ["conflict", "conflict", "conflict", "skipped"]);
    assert.match(r.steps.find((s) => s.name === "mod_link").hint, /ln -sfn/);
    assert.equal(readlinkSync(join(app, "mods", "herdr-cos")), other);
    assert.equal(readlinkSync(join(home, ".local", "bin", "herdr-cos")), other);
    assert.equal(readFileSync(rules, "utf8"), `${RULES_START}\n閉じていない`);

    rmSync(join(app, "mods", "herdr-cos"));
    layout = "odd";
    put(join(app, "layouts", "odd.json"), '{"id":"root","type":"stack","floating":{}}');
    assert.equal(states(await setup(deps)).layout, "conflict");
    assert.equal(readFileSync(join(app, "layouts", "odd.json"), "utf8"), '{"id":"root","type":"stack","floating":{}}');
  });

  it("writes nothing with an old cos or from a clone outside a project's repos/", async () => {
    options = "--yes";
    let before = tree();
    const oldCos = await setup(deps);
    assert.deepEqual([states(oldCos).cos, states(oldCos).mod_link, oldCos.exit], ["missing", "skipped", 2]);
    assert.deepEqual(tree(), before);

    options = "--prompt-file --resume --guide-file --new --closed-by --yes";
    deps.repoRoot = join(home, "src", "cos-herdr-app");
    cpSync(repo, deps.repoRoot, { recursive: true });
    before = tree();
    const outside = await setup(deps);
    assert.deepEqual([states(outside).project, states(outside).cli_link], ["missing", "skipped"]);
    assert.match(outside.steps[1].hint, /cos project new cos-herdr-app --clone/);
    assert.deepEqual(tree(), before);
  });
});
