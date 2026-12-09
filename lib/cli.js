/**
 * Command line for herdr-cos: argument parsing, finding `cos` and `herdr-app`,
 * and printing. The work itself is in ./herdr-cos.js.
 */
import { execFile } from "node:child_process";
import { accessSync, constants, realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { parseArgs } from "node:util";
import {
  EXIT,
  HerdrCosError,
  errorResult,
  humanSummary,
  projectNew,
  projectOpen,
  taskNew,
  taskOpen,
  taskResume,
} from "./herdr-cos.js";
import {
  RESULT_SCHEMA_CONFIG_CHECK,
  RESULT_SCHEMA_ROUTING,
  configCheck,
  configCheckSummary,
  routingCommand,
  routingSummary,
  skillText,
} from "./routing.js";
import { RESULT_SCHEMA_STATUS, status, statusSummary } from "./status.js";
import { RESULT_SCHEMA_DONE, RESULT_SCHEMA_WORKER, taskDone, workerStart, workerSummary } from "./worker.js";

export const USAGE = `herdr-cos — COS のプロジェクトとタスクを Herdr App のスペース・タブで開く

使い方:
  herdr-cos project new <slug> [--name <名前>] [--root <path> | --clone <url>] [--memory] [--json]
  herdr-cos project open <slug> [--json]
  herdr-cos task new [<task>] [--project <slug>] [--title <題名>] [--repo <name>]...
                     [--base <ref>] [--branch <name>] [--no-worktree] [--brief <file>] [--json]
  herdr-cos task open <task> [--project <slug>] [--json]
  herdr-cos task resume <task> [--project <slug>] [--json]
  herdr-cos task done <task> [--project <slug>] [--note <文>] [--json]
  herdr-cos worker start --role <役割> [--task <task>] [--project <slug>]
                         [--agent <a> [--model <m>] [--effort <e>]] [--prompt-file <file>]
                         [--new] [--retry-of <sN>] [--json]
  herdr-cos status [--project <slug>] [--json]
  herdr-cos routing [--role <役割>] [--json]
  herdr-cos config check [--json]
  herdr-cos --skill

  project new|open  cos project new|show を呼び、スペース（folder = 作業場所）と
                    タブ orchestrator（cos start --project <slug>）を用意する
  task new|open     cos task new|show を呼び、プロジェクトのスペースにタブ <task> を開いて
                    cos task start <task> --role lead を起動する
                    既存のスペース・タブ・稼働中のリードがあれば選ぶだけ
  task resume       リードが稼働中ならそのタブを選ぶだけ。止まっていれば cos task resume <task> --role lead を
                    タスクのタブ（あれば中のペインを分割、なければ tab.new）で起動する
                    同じエージェントの直前のセッションに会話 ID があればコアがその会話を続ける
  task done         cos task done を呼び、タスクのタブを示す（タブは閉じない。閉じるかはオーナーに確認する）
  worker start      呼び出し元のペイン（HC_TERMINAL_ID から herdr-app ls で引く）を分割し、cos task start <task> --role <役割>
                    --parent $COS_SESSION を起動してペインに「役割:エージェント」の名前を付ける
                    エージェントは --agent、なければ routing.toml の候補から選ぶ
                    同じ役割のワーカーが稼働中なら新しく作らずそのペインを選ぶ（--new で番号付きの
                    役割 impl-2 などとして新しく起動）
                    --prompt-file は最初の指示に足す内容、--retry-of <sN> は止まったセッションの
                    次の候補を選び、どちらも cos task start へそのまま渡す（--role を省くと sN の役割）
                    呼び出し元のペインがタスクのタブになければ何も開かない（終了コード 2）
                    --task・--project を省くと COS_TASK・COS_PROJECT を使う
  status            進行中のタスクの進み具合とセッション（役割・エージェント・稼働）を
                    Herdr App のタブ・ペインと突き合わせて一覧にする
  routing           routing.toml の役割ごとの候補を agent・model・effort まで解決して出す
  config check      routing.toml の形・知らないエージェント・ない呼称や役割の参照を調べる
                    （問題があれば終了コード 2）
  --skill           委任の手順（skill/SKILL.md）と利用者の delegation.md を出す

  --json            結果を 1 つの JSON（herdr-cos.project/1・herdr-cos.task/1・herdr-cos.task-done/1・
                    herdr-cos.worker/1・herdr-cos.status/1・herdr-cos.routing/1・
                    herdr-cos.config-check/1・herdr-cos.error/1）で出す

環境変数:
  HERDR_COS_CORE       cos の実行ファイル（既定: PATH の cos、なければ ~/.local/bin/cos）
  HERDR_COS_HERDR_APP  herdr-app の実行ファイル（既定: PATH の herdr-app、なければ ~/.local/bin/herdr-app）
  HERDR_COS_HC         hc の実行ファイル（稼働中のオーケストレーターのタブを探すのに使う）
  HERDR_APP_HOME       Herdr App のホーム（既定: ~/.config/herdr-app） routing.toml と delegation.md は
                       その下の cos/ に置く

終了コード: 0 成功・1 実行時の失敗・2 引数の誤り・3/4 はコアの終了コードをそのまま返す
`;

function isExecutable(p) {
  try {
    accessSync(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Finds a program: the env override, then PATH, then ~/.local/bin (the GUI
 * PATH of a Mod may lack it).
 */
export function resolveBin(name, override, env = process.env, homeDir = homedir()) {
  if (override) return override;
  for (const dir of String(env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    const p = join(dir, name);
    if (isExecutable(p)) return p;
  }
  const fallback = join(homeDir, ".local", "bin", name);
  if (isExecutable(fallback)) return fallback;
  return name;
}

function runProgram(bin, args, timeout) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err && typeof err.code !== "number") {
        reject(err);
        return;
      }
      resolve({ code: err ? err.code : 0, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

/** A file's text, or null when it does not exist. */
async function readTextOrNull(path) {
  try {
    return await readFile(path, "utf8");
  } catch (err) {
    if (err?.code === "ENOENT" || err?.code === "ENOTDIR") return null;
    throw err;
  }
}

function sameFolder(a, b) {
  if (a === b) return true;
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
}

/** Deps for the real machine. */
export function realDeps(env = process.env) {
  const homeDir = homedir();
  const cosBin = resolveBin("cos", env.HERDR_COS_CORE, env, homeDir);
  const herdrBin = resolveBin("herdr-app", env.HERDR_COS_HERDR_APP, env, homeDir);
  const hcBin = resolveBin("hc", env.HERDR_COS_HC, env, homeDir);
  return {
    cosBin,
    homeDir,
    env,
    sameFolder,
    readFile: readTextOrNull,
    runCos: (args) => runProgram(cosBin, args, 10 * 60 * 1000),
    herdrApp: (args) => runProgram(herdrBin, args, 60 * 1000),
    terminalInfo: async (address) => {
      const res = await runProgram(hcBin, ["get", address, "--json"], 4 * 1000);
      if (res.code !== 0) return null;
      const data = JSON.parse(res.stdout);
      return { pid: data?.pid ?? null, foregroundPid: data?.foreground?.pid ?? null, labels: data?.labels ?? {} };
    },
    hcLabel: async (address, label) => {
      const res = await runProgram(hcBin, ["label", address, label], 4 * 1000);
      if (res.code !== 0) throw new Error(String(res.stderr).trim() || `hc label の終了コード ${res.code}`);
    },
    processAncestors: async (pid) => {
      const chain = [];
      let current = pid;
      for (let i = 0; i < 32; i++) {
        const res = await runProgram("/bin/ps", ["-o", "ppid=", "-p", String(current)], 2 * 1000);
        const parent = Number.parseInt(String(res.stdout).trim(), 10);
        if (res.code !== 0 || !Number.isInteger(parent) || parent <= 1) break;
        chain.push(parent);
        current = parent;
      }
      return chain;
    },
    now: () => new Date(),
  };
}

const OPTIONS = {
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
  skill: { type: "boolean" },
  role: { type: "string" },
  name: { type: "string" },
  root: { type: "string" },
  clone: { type: "string" },
  memory: { type: "boolean" },
  project: { type: "string" },
  global: { type: "boolean" },
  title: { type: "string" },
  repo: { type: "string", multiple: true },
  base: { type: "string" },
  branch: { type: "string" },
  "no-worktree": { type: "boolean" },
  brief: { type: "string" },
  task: { type: "string" },
  agent: { type: "string" },
  model: { type: "string" },
  effort: { type: "string" },
  note: { type: "string" },
  "prompt-file": { type: "string" },
  new: { type: "boolean" },
  "retry-of": { type: "string" },
};

const ALLOWED = {
  "project new": ["name", "root", "clone", "memory"],
  "project open": [],
  "task new": ["project", "global", "title", "repo", "base", "branch", "no-worktree", "brief"],
  "task open": ["project", "global"],
  "task resume": ["project", "global"],
  "task done": ["project", "global", "note"],
  "worker start": ["task", "project", "role", "agent", "model", "effort", "prompt-file", "new", "retry-of"],
  status: ["project"],
  routing: ["role"],
  "config check": [],
};

/** Commands without a target name. */
const NO_TARGET = new Set(["routing", "config check", "worker start", "status"]);
/** Commands of one word. */
const SINGLE = new Set(["routing", "status"]);

function usageError(message) {
  return new HerdrCosError("usage", message, { exit: EXIT.usage, hint: "herdr-cos --help" });
}

/**
 * Parses argv into `{ command, target, opts, json, help }`. Throws usage errors.
 * @param {string[]} argv
 */
export function parseCli(argv) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
  } catch (err) {
    throw usageError(String(err?.message ?? err));
  }
  const { values, positionals } = parsed;
  const json = Boolean(values.json);
  if (values.skill) {
    const extra = [...positionals, ...Object.keys(values).filter((k) => k !== "skill").map((k) => `--${k}`)];
    if (extra.length > 0) throw usageError(`--skill はほかの引数と使えません: ${extra.join(" ")}`);
    return { help: false, json: false, skill: true };
  }
  if (values.help || positionals.length === 0) return { help: true, json };

  let command;
  let target;
  let rest;
  if (SINGLE.has(positionals[0])) {
    command = positionals[0];
    rest = positionals.slice(1);
  } else {
    const [group, verb, t, ...more] = positionals;
    command = `${group} ${verb ?? ""}`.trim();
    target = NO_TARGET.has(command) ? undefined : t;
    rest = NO_TARGET.has(command) ? positionals.slice(2) : more;
  }
  if (!(command in ALLOWED)) throw usageError(`不明なコマンドです: ${command}`);
  if (rest.length > 0) throw usageError(`余分な引数があります: ${rest.join(" ")}`);

  for (const key of Object.keys(values)) {
    if (key === "json" || key === "help") continue;
    if (!ALLOWED[command].includes(key)) throw usageError(`${command} に --${key} は使えません`);
  }
  if (values.global) {
    throw usageError("全体用タスク（--global）は Herdr App のタブに対応していません");
  }
  if (values.root && values.clone) throw usageError("--root と --clone は同時に使えません");
  if (command !== "task new" && !NO_TARGET.has(command) && !target) throw usageError(`${command} には名前が必要です`);
  if (command === "task new" && !target && !values.title) {
    throw usageError("task new にはタスク ID か --title が必要です");
  }
  // Names become folder, space and tab names; the core checks them fully.
  if (command === "worker start" && !values.role && !values["retry-of"]) {
    throw usageError("worker start には --role（または --retry-of）が必要です");
  }
  if (values.model && !values.agent) throw usageError("--model は --agent と一緒に使ってください");
  if (values.effort && !values.agent) throw usageError("--effort は --agent と一緒に使ってください");
  for (const v of [target, values.project, values.role, values.task, values.agent]) {
    if (typeof v === "string" && (v.startsWith("-") || /[\s/]/.test(v))) {
      throw usageError(`名前に使えない文字があります: ${v}`);
    }
  }

  return {
    help: false,
    json,
    command,
    target: target ?? null,
    opts: {
      name: values.name,
      root: values.root,
      clone: values.clone,
      memory: values.memory,
      project: values.project,
      title: values.title,
      repo: values.repo,
      base: values.base,
      branch: values.branch,
      noWorktree: values["no-worktree"],
      brief: values.brief,
      role: values.role,
      task: values.task,
      agent: values.agent,
      model: values.model,
      effort: values.effort,
      note: values.note,
      promptFile: values["prompt-file"],
      new: values.new,
      retryOf: values["retry-of"],
    },
  };
}

function summarize(result) {
  if (result.schema === RESULT_SCHEMA_ROUTING) return routingSummary(result);
  if (result.schema === RESULT_SCHEMA_CONFIG_CHECK) return configCheckSummary(result);
  if (result.schema === RESULT_SCHEMA_STATUS) return statusSummary(result);
  if (result.schema === RESULT_SCHEMA_WORKER || result.schema === RESULT_SCHEMA_DONE) return workerSummary(result);
  return humanSummary(result);
}

/** Runs one parsed command. */
export async function dispatch(deps, cli) {
  switch (cli.command) {
    case "project new":
      return projectNew(deps, cli.target, cli.opts);
    case "project open":
      return projectOpen(deps, cli.target);
    case "task new":
      return taskNew(deps, cli.target, cli.opts);
    case "task open":
      return taskOpen(deps, cli.target, cli.opts);
    case "task resume":
      return taskResume(deps, cli.target, cli.opts);
    case "task done":
      return taskDone(deps, cli.target, cli.opts);
    case "worker start":
      return workerStart(deps, cli.opts);
    case "status":
      return status(deps, cli.opts);
    case "routing":
      return routingCommand(deps, { role: cli.opts.role });
    case "config check":
      return configCheck(deps);
    default:
      throw usageError(`不明なコマンドです: ${cli.command}`);
  }
}

/**
 * Entry point. Returns the exit code; writes to the given streams.
 * @param {string[]} argv
 * @param {{ deps?: any, stdout?: { write: (s: string) => void }, stderr?: { write: (s: string) => void } }} [io]
 */
export async function main(argv, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  let json = argv.includes("--json");
  let result;
  try {
    const cli = parseCli(argv);
    json = cli.json;
    if (cli.help) {
      stdout.write(USAGE);
      return EXIT.ok;
    }
    if (cli.skill) {
      stdout.write(await skillText(io.deps ?? realDeps()));
      return EXIT.ok;
    }
    result = await dispatch(io.deps ?? realDeps(), cli);
  } catch (err) {
    result = errorResult(err);
  }
  if (json) {
    stdout.write(JSON.stringify(result) + "\n");
  } else if (result.ok) {
    stdout.write(summarize(result) + "\n");
  } else {
    stderr.write(summarize(result) + "\n");
  }
  return result.ok ? EXIT.ok : result.exit;
}
