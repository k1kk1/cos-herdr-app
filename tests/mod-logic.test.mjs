import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { MOD_NAME, OPERATIONS, buildCliArgs, guessProjectSlug, runCli, successNotice } from "../mod-logic.js";

const here = dirname(fileURLToPath(import.meta.url));

describe("mod dialog", () => {
  it("lists the operations and one palette entry that opens the dialog", () => {
    assert.deepEqual(
      OPERATIONS.map((o) => `${o.group} ${o.verb}`),
      ["project open", "project new", "project resume", "task open", "task new", "task resume", "task clean"],
    );
    const mod = JSON.parse(readFileSync(join(here, "..", "mod.json"), "utf8"));
    assert.deepEqual(mod.palette.map((p) => [p.command, p.args]), [["mod.open", { name: MOD_NAME }]]);
  });

  it("builds CLI arguments and refuses missing or odd names", () => {
    assert.deepEqual(buildCliArgs("project-open", { name: " cos " }), {
      ok: true,
      args: ["project", "open", "cos", "--json"],
    });
    assert.deepEqual(buildCliArgs("task-new", { name: "", project: "cos", title: "Fix login" }), {
      ok: true,
      args: ["task", "new", "--project", "cos", "--title", "Fix login", "--json"],
    });
    assert.deepEqual(buildCliArgs("task-open", { name: "t-1", project: "cos", title: "ignored" }).args, [
      "task", "open", "t-1", "--project", "cos", "--json",
    ]);
    assert.deepEqual(buildCliArgs("project-resume", { name: "cos" }).args, ["project", "resume", "cos", "--json"]);
    assert.deepEqual(buildCliArgs("task-resume", { name: "t-1", project: "cos", fresh: true }).args, [
      "task", "resume", "t-1", "--project", "cos", "--new", "--json",
    ]);
    assert.equal(buildCliArgs("project-open", { name: "cos", fresh: true }).args.includes("--new"), false);
    assert.equal(buildCliArgs("project-new", { name: "" }).ok, false);
    assert.equal(buildCliArgs("task-open", { name: "t", project: "" }).ok, false);
    assert.equal(buildCliArgs("task-new", { project: "cos" }).ok, false);
    assert.equal(buildCliArgs("project-open", { name: "--json" }).ok, false);
    assert.equal(buildCliArgs("project-open", { name: "a b" }).ok, false);
  });

  it("guesses the project from a COS project folder", () => {
    assert.equal(guessProjectSlug("/Users/k/COS/projects/chief-of-staff"), "chief-of-staff");
    assert.equal(guessProjectSlug("/Users/k/COS/projects/cos/tasks/t/worktrees/cos"), "cos");
    assert.equal(guessProjectSlug("/Users/k/src/app"), null);
  });

  it("falls back to another node when bare node cannot start, and reads the JSON", async () => {
    const tried = [];
    const exec = async (cmd, args) => {
      tried.push(cmd);
      if (cmd === "node") throw new Error("cannot run node: No such file or directory");
      assert.deepEqual(args, ["/app/mods/herdr-cos/bin/herdr-cos", "project", "open", "cos", "--json"]);
      return { code: 0, stdout: JSON.stringify({ schema: "herdr-cos.project/1", ok: true }), stderr: "" };
    };
    const res = await runCli({
      exec,
      homeDir: "/Users/k/",
      binPath: "/app/mods/herdr-cos/bin/herdr-cos",
      args: ["project", "open", "cos", "--json"],
    });
    assert.equal(res.ok, true);
    assert.deepEqual(tried, ["node", "/Users/k/.local/share/mise/installs/node/latest/bin/node"]);
  });

  it("asks the interactive shell where node is when only .zshrc knows it", async () => {
    // MacBook, 2026-12-10: node was in ~/.n/bin, so no tab closed by hand was ever recorded.
    const exec = async (cmd, args) => {
      if (cmd === "/bin/zsh") {
        assert.equal(args[0], "-lic");
        return { code: 0, stdout: "こんにちは\n\nherdr-cos-node=/Users/k/.n/bin/node\n", stderr: "can't change option: zle" };
      }
      if (cmd !== "/Users/k/.n/bin/node") throw new Error(`cannot run ${cmd}`);
      assert.deepEqual(args, ["/b", "status"]);
      return { code: 0, stdout: '{"ok":true}', stderr: "" };
    };
    assert.equal((await runCli({ exec, homeDir: "/Users/k", binPath: "/b", args: ["status"] })).ok, true);
    const none = async (cmd) => {
      if (cmd !== "/bin/zsh") throw new Error("no");
      return { code: 0, stdout: "\nherdr-cos-node=\n", stderr: "" };
    };
    assert.equal((await runCli({ exec: none, homeDir: "/Users/k", binPath: "/b", args: [] })).error, "node が見つかりません");
  });

  it("shows the CLI's error message and hint", async () => {
    const exec = async () => ({
      code: 4,
      stdout: JSON.stringify({ ok: false, error: { message: "tasks/x already exists", hint: "別の ID" } }),
      stderr: "",
    });
    const res = await runCli({ exec, homeDir: "/h", binPath: "/b", args: [] });
    assert.deepEqual([res.ok, res.error], [false, "tasks/x already exists\n別の ID"]);
  });

  it("summarizes the outcome for the toast", () => {
    const n = successNotice({
      schema: "herdr-cos.task/1",
      task: { id: "t-1" },
      space: { name: "cos", created: false },
      tab: { name: "t-1", created: true },
      worker: "started",
    });
    assert.deepEqual(n, { title: "タスク t-1", body: "スペース cos / タブ t-1（新規）\nワーカーを起動しました" });
  });
});
