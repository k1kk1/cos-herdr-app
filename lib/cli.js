/**
 * Command line for herdr-cos: argument parsing, finding `cos` and `herdr-app`,
 * and printing. The work itself is in ./herdr-cos.js.
 */
import { execFile } from "node:child_process";
import { accessSync, constants, realpathSync } from "node:fs";
import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import {
  RESULT_SCHEMA_CLEAN,
  RESULT_SCHEMA_TAB_CLOSED,
  RESULT_SCHEMA_WORKER_CLOSE,
  closeSummary,
  tabClosed,
  taskClean,
  taskDoneClose,
  workerClose,
} from "./close.js";
import {
  EXIT,
  HerdrCosError,
  errorResult,
  humanSummary,
  taskNew,
  taskOpen,
  taskResume,
} from "./herdr-cos.js";
import {
  RESULT_SCHEMA_CONFIG_CHECK,
  RESULT_SCHEMA_ROUTING,
  configCheck,
  configCheckSummary,
  herdrAppHome,
  routingCommand,
  routingSummary,
  skillText,
} from "./routing.js";
import {
  RESULT_SCHEMA_RESUMABLE,
  RESULT_SCHEMA_STATUS,
  resumable,
  resumableSummary,
  status,
  statusSummary,
} from "./status.js";
import { projectNew, projectOpen, projectResume } from "./project.js";
import { taskRetry } from "./retry.js";
import { RESULT_SCHEMA_SEND_BACK, sendBackSummary, taskSendBack } from "./send-back.js";
import { RESULT_SCHEMA_SETUP, setup, setupSummary } from "./setup.js";
import { RESULT_SCHEMA_WAIT, taskWait, waitSummary } from "./wait.js";
import { RESULT_SCHEMA_DONE, RESULT_SCHEMA_WORKER, taskDone, workerStart, workerSummary } from "./worker.js";

export const USAGE = `herdr-cos — COS のプロジェクトとタスクを Herdr App のスペース・タブで開く

使い方:
  herdr-cos setup [--check] [--memory] [--json]
  herdr-cos project new <slug> [--name <名前>] [--root <path> | --clone <url>] [--memory] [--json]
  herdr-cos project open <slug> [--json]
  herdr-cos project resume <slug> [--new] [--json]
  herdr-cos task new [<task>] [--project <slug>] [--title <題名>] [--repo <name>]...
                     [--base <ref>] [--branch <name>] [--no-worktree] [--brief <file>] [--role <役割>] [--json]
  herdr-cos task open <task> [--project <slug>] [--role <役割>] [--json]
  herdr-cos task resume <task> [--project <slug>] [--role <役割>] [--new] [--json]
  herdr-cos task retry <task> [--session <sN> | --role <役割>] [--project <slug>] [--json]
  herdr-cos task wait [<task>...] [--project <slug>] [--timeout <秒>] [--json]
  herdr-cos task send-back <task> --message-file <file> [--note <要点>]
                           [--session <sN> | --role <役割>] [--project <slug>] [--json]
  herdr-cos task done <task> [--project <slug>] [--note <文>] [--close] [--json]
  herdr-cos task clean <task> [--project <slug>] [--yes] [--keep-branch] [--force] [--json]
  herdr-cos task resumable [--project <slug>] [--json]
  herdr-cos worker start [--role <役割>] [--task <task>] [--project <slug>]
                         [--agent <a> [--model <m>] [--effort <e>]] [--prompt-file <file>]
                         [--new] [--retry-of <sN>] [--json]
  herdr-cos worker close <sN> | --role <役割> [--task <task>] [--project <slug>] [--json]
  herdr-cos status [--project <slug>] [--json]
  herdr-cos routing [--role <役割>] [--json]
  herdr-cos config check [--json]
  herdr-cos --skill [--role orchestrator]

  setup             この Mac で使えるようにする：cos と登録を確かめ、Mod と CLI のリンク・routing.toml・
                    手で閉じたタブの見張り（レイアウト）・~/COS/AGENTS.md の「Herdr App での委任」の節をそろえる
                    既にあるものと別の場所を指すリンクは変えない。何度実行してもよい
                    --check は何も変えずに結果だけを出す。--memory は COS Memory への登録も行う
  project new|open  cos project new|show を呼び、スペース（folder = 作業場所）と
                    タブ orchestrator（cos start --project <slug>）を用意する
                    止まったオーケストレーターのタブがあれば、その中で新しい会話を起動する
  project resume    オーケストレーターが稼働中ならそのタブを選ぶだけ。止まっていれば残っているタブ（なければ新しいタブ）で
                    cos start --resume を起動し、直前の会話を続ける。--new は新しい会話で始める
                    止まった古いペインは閉じる（自分で開いたペインと、プログラムが動いているペインは残す）
  task new|open     cos task new|show を呼び、プロジェクトのスペースにタブ <task> を開いて
                    cos task start <task> --role worker（--role 指定時はその役割）を起動する
                    エージェントは routing.toml の [roles.<役割>] の先頭。既存のスペース・タブ・稼働中ワーカーがあれば選ぶだけ
  task resume       ワーカーが稼働中ならそのタブを選ぶだけ。止まっていれば cos task resume <task> --role <役割> を
                    タスクのタブ（あれば中のペインを分割、なければ tab.new）で起動する
                    同じエージェントの直前のセッションに会話 ID があればコアがその会話を続ける
                    完了・片付け後のタスクも active に戻して再開する（片付け後は worktree を作り直す）
                    --new は会話を引き継がず、依頼・前の報告・進み具合のメモを渡して新しい会話で始める
  task retry        上限などで止まったワーカーを終わらせ、routing.toml のその役割の次の候補を同じタブで起動する
                    進み具合のメモと前の報告のパスを引き継ぐ。作業中・候補切れなら何も変えない（終了コード 4）
  task wait         タスクのどれかがワーカーのターン完了（idle/done）・入力待ち（blocked）・エラー（error）・
                    終了や中断・確認待ち（waiting）・完了になるまで待ち、どれが何になったかを返す
                    既にそうならすぐ戻る。--timeout で時間切れは timed_out。<task> を省くと active・waiting すべて
  task send-back    足りない点をワーカーに戻す。動いているワーカーには本文だけを端末へ送り、止まっていれば再開して渡す
                    タスクを active に戻し、要点（--note、なければファイルの 1 行目）を events に残す
  task done         cos task done を呼び、タスクのタブを示す（タブは閉じない。閉じるかはオーナーに確認する）
                    --close は作業中のものがなければタブを閉じ、全部止まってから完了を記録する
  task clean        完了したタスクの片付け。計画を示して確認し、タブを閉じてから cos task clean --yes で
                    worktree と取り込み済みのブランチを消す（--yes で確認を省く。片付けられなければ何もしない）
                    端末でないところや --json で --yes がなければ計画と確認の文だけを返す
  task resumable    再開できるタスクの一覧（手で閉じて完了になったものが先頭）
  worker start      タスクのタブ（なければ tab.new / space.new）で cos task start <task> --role <役割>（既定 worker）
                    を起動し、ペインに「役割:エージェント」の名前を付ける。オーケストレーターのタブからも実行できる
                    エージェントは --agent、なければ routing.toml の候補から選ぶ
                    同じ役割のワーカーが稼働中なら新しく作らずそのペインを選ぶ（--new で番号付きの
                    役割 impl-2 などとして新しく起動）
                    --prompt-file は最初の指示に足す内容、--retry-of <sN> は止まったセッションの
                    次の候補を選び、どちらも cos task start へそのまま渡す（--role を省くと sN の役割）
                    --task・--project を省くと COS_TASK・COS_PROJECT を使う
  worker close      結果を受け取り終えたワーカーのペインを閉じる（作業中なら閉じない）
  status            進行中のタスクの進み具合とセッション（役割・エージェント・稼働）を
                    Herdr App のタブ・ペインと突き合わせて一覧にする
  routing           routing.toml の役割ごとの候補を agent・model・effort まで解決して出す
  config check      routing.toml の形・知らないエージェント・ない呼称や役割の参照を調べる
                    （問題があれば終了コード 2）
  --skill           オーケストレーターの手順（skill/orchestrator.md）と利用者の delegation.md を出す
                    ワーカーには手順を注入しない

  --json            結果を 1 つの JSON（herdr-cos.project/1・herdr-cos.task/1・herdr-cos.task-done/1・
                    herdr-cos.task-wait/1・herdr-cos.send-back/1・herdr-cos.task-clean/1・herdr-cos.resumable/1・
                    herdr-cos.worker/1・herdr-cos.worker-close/1・herdr-cos.status/1・herdr-cos.routing/1・
                    herdr-cos.config-check/1・herdr-cos.setup/1・herdr-cos.error/1）で出す

環境変数:
  HERDR_COS_CORE       cos の実行ファイル（既定: PATH の cos、なければ ~/.local/bin/cos）
  HERDR_COS_HERDR_APP  herdr-app の実行ファイル（既定: PATH の herdr-app、なければ ~/.local/bin/herdr-app）
  HERDR_COS_HC         hc の実行ファイル（稼働中のオーケストレーターのタブ探し・端末状態の参照に使う）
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

/**
 * Marks for terminals a command is closing (one empty file each, named after the
 * hc address, which is never reused), read by `task tab-closed`. Only the
 * record's reason depends on them, so failures are ignored.
 */
function closingMarks(env, homeDir) {
  const dir = join(herdrAppHome(env, homeDir), "cos", "closing");
  const fileOf = (t) => join(dir, encodeURIComponent(t));
  const each = (terminals, fn) => Promise.all(terminals.map((t) => fn(t).catch(() => {})));
  return {
    markClosing: async (terminals) => {
      try {
        await mkdir(dir, { recursive: true });
        const old = Date.now() - 24 * 60 * 60 * 1000;
        await each(await readdir(dir), async (f) => {
          if ((await stat(join(dir, f))).mtimeMs < old) await rm(join(dir, f));
        });
      } catch {}
      await each(terminals, (t) => writeFile(fileOf(t), ""));
    },
    unmarkClosing: (terminals) => each(terminals, (t) => rm(fileOf(t), { force: true })),
    wasClosing: async (t) => (await readTextOrNull(fileOf(t))) !== null,
  };
}

/** Asks on the terminal; only "y" or "yes" approves. */
async function askTerminal(question) {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return /^y(es)?$/i.test((await rl.question(`${question}\n実行しますか？ [y/N] `)).trim());
  } catch {
    return false; // ctrl+c or a closed input
  } finally {
    rl.close();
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
    repoRoot: fileURLToPath(new URL("..", import.meta.url)),
    sameFolder,
    readFile: readTextOrNull,
    runCos: (args) => runProgram(cosBin, args, 10 * 60 * 1000),
    herdrApp: (args) => runProgram(herdrBin, args, 60 * 1000),
    terminalInfo: async (address) => {
      const res = await runProgram(hcBin, ["get", address, "--json"], 4 * 1000);
      if (res.code !== 0) return null;
      const data = JSON.parse(res.stdout);
      return {
        pid: data?.pid ?? null,
        foregroundPid: data?.foreground?.pid ?? null,
        labels: data?.labels ?? {},
        argv: data?.argv ?? null,
        reason: data?.reason ?? null,
        status: typeof data?.status === "string" ? data.status : null,
      };
    },
    hcLabel: async (address, label) => {
      const res = await runProgram(hcBin, ["label", address, label], 4 * 1000);
      if (res.code !== 0) throw new Error(String(res.stderr).trim() || `hc label の終了コード ${res.code}`);
    },
    // hc holds a send for up to a minute while a person is typing there.
    hcSend: async (address, text) => {
      const res = await runProgram(hcBin, ["send", address, text], 90 * 1000);
      if (res.code !== 0) throw new Error(String(res.stderr).trim() || `hc send の終了コード ${res.code}`);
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
    ownPid: process.pid,
    processes: async () => {
      const res = await runProgram("/bin/ps", ["-axwwo", "pid=,ppid=,command="], 4 * 1000);
      return [...res.stdout.matchAll(/^\s*(\d+)\s+(\d+)\s+(.*)$/gm)].map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), command: m[3] }));
    },
    now: () => new Date(),
    ...closingMarks(env, homeDir),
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
  timeout: { type: "string" },
  "message-file": { type: "string" },
  check: { type: "boolean" },
  close: { type: "boolean" },
  yes: { type: "boolean" },
  force: { type: "boolean" },
  "keep-branch": { type: "boolean" },
  terminal: { type: "string", multiple: true },
  session: { type: "string" },
};

const ALLOWED = {
  "project new": ["name", "root", "clone", "memory"],
  "project open": [],
  "project resume": ["new"],
  "task new": ["project", "global", "title", "repo", "base", "branch", "no-worktree", "brief", "role"],
  "task open": ["project", "global", "role"],
  "task resume": ["project", "global", "new", "role"],
  "task retry": ["project", "global", "session", "role"],
  "task done": ["project", "global", "note", "close"],
  "task send-back": ["project", "global", "message-file", "note", "session", "role"],
  "task wait": ["project", "global", "timeout"],
  "task clean": ["project", "global", "yes", "force", "keep-branch"],
  "task resumable": ["project"],
  // Run by the Mod's watcher, so it is not in the usage text.
  "task tab-closed": ["project", "terminal"],
  "worker close": ["task", "project", "role"],
  "worker start": ["task", "project", "role", "agent", "model", "effort", "prompt-file", "new", "retry-of"],
  status: ["project"],
  setup: ["check", "memory"],
  routing: ["role"],
  "config check": [],
};

/** Commands without a target name. */
const NO_TARGET = new Set(["setup", "routing", "config check", "worker start", "status", "task resumable", "task tab-closed"]);
/** Commands whose target may be left out. */
const OPTIONAL_TARGET = new Set(["task new", "task wait", "worker close"]);
/** Commands of one word. */
const SINGLE = new Set(["setup", "routing", "status"]);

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
    const extra = [...positionals, ...Object.keys(values).filter((k) => k !== "skill" && k !== "role").map((k) => `--${k}`)];
    if (extra.length > 0) throw usageError(`--skill と使えるのは --role だけです: ${extra.join(" ")}`);
    return { help: false, json: false, skill: true, role: values.role };
  }
  if (values.help || positionals.length === 0) return { help: true, json };

  let command;
  let target;
  let rest;
  let targets = [];
  if (SINGLE.has(positionals[0])) {
    command = positionals[0];
    rest = positionals.slice(1);
  } else {
    const [group, verb, t, ...more] = positionals;
    command = `${group} ${verb ?? ""}`.trim();
    target = NO_TARGET.has(command) ? undefined : t;
    rest = NO_TARGET.has(command) ? positionals.slice(2) : more;
    if (command === "task wait") {
      targets = positionals.slice(2);
      rest = [];
    }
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
  if (!OPTIONAL_TARGET.has(command) && !NO_TARGET.has(command) && !target) throw usageError(`${command} には名前が必要です`);
  if (command === "task new" && !target && !values.title) {
    throw usageError("task new にはタスク ID か --title が必要です");
  }
  if (values.session && values.role) {
    throw usageError("--session と --role は同時に使えません");
  }
  if (command === "worker close" && Boolean(target) === Boolean(values.role)) {
    throw usageError("worker close にはセッション ID か --role のどちらか一方が必要です");
  }
  if (command === "task send-back" && !values["message-file"]) throw usageError("task send-back には --message-file が必要です");
  if (command === "task tab-closed" && !(values.project && values.terminal)) {
    throw usageError("task tab-closed には --project と --terminal が必要です");
  }
  if (values.timeout !== undefined && !/^\d{1,7}$/.test(values.timeout)) throw usageError("--timeout は秒数（0 以上の整数）で指定してください");
  if (values.model && !values.agent) throw usageError("--model は --agent と一緒に使ってください");
  if (values.effort && !values.agent) throw usageError("--effort は --agent と一緒に使ってください");
  for (const v of [target, ...targets, values.project, values.role, values.task, values.agent, values.session]) {
    if (typeof v === "string" && (v.startsWith("-") || /[\s/]/.test(v))) {
      throw usageError(`名前に使えない文字があります: ${v}`);
    }
  }

  return {
    help: false,
    json,
    command,
    target: target ?? null,
    targets,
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
      session: values.session,
      task: values.task,
      agent: values.agent,
      model: values.model,
      effort: values.effort,
      note: values.note,
      promptFile: values["prompt-file"],
      new: values.new,
      retryOf: values["retry-of"],
      timeout: values.timeout === undefined ? undefined : Number(values.timeout),
      close: values.close,
      messageFile: values["message-file"],
      check: values.check,
      yes: values.yes,
      force: values.force,
      keepBranch: values["keep-branch"],
      terminal: values.terminal,
    },
  };
}

function summarize(result) {
  if (result.schema === RESULT_SCHEMA_ROUTING) return routingSummary(result);
  if (result.schema === RESULT_SCHEMA_CONFIG_CHECK) return configCheckSummary(result);
  if (result.schema === RESULT_SCHEMA_STATUS) return statusSummary(result);
  if (result.schema === RESULT_SCHEMA_WORKER || result.schema === RESULT_SCHEMA_DONE) return workerSummary(result);
  if (result.schema === RESULT_SCHEMA_SEND_BACK) return sendBackSummary(result);
  if (result.schema === RESULT_SCHEMA_SETUP) return setupSummary(result);
  if (result.schema === RESULT_SCHEMA_WAIT) return waitSummary(result);
  if (result.schema === RESULT_SCHEMA_RESUMABLE) return resumableSummary(result);
  if ([RESULT_SCHEMA_CLEAN, RESULT_SCHEMA_WORKER_CLOSE, RESULT_SCHEMA_TAB_CLOSED].includes(result.schema)) return closeSummary(result);
  return humanSummary(result);
}

/** Runs one parsed command. */
export async function dispatch(deps, cli) {
  switch (cli.command) {
    case "project new":
      return projectNew(deps, cli.target, cli.opts);
    case "project open":
      return projectOpen(deps, cli.target);
    case "project resume":
      return projectResume(deps, cli.target, cli.opts);
    case "task new":
      return taskNew(deps, cli.target, cli.opts);
    case "task open":
      return taskOpen(deps, cli.target, cli.opts);
    case "task resume":
      return taskResume(deps, cli.target, cli.opts);
    case "task retry":
      return taskRetry(deps, cli.target, cli.opts);
    case "task done":
      return cli.opts.close ? taskDoneClose(deps, cli.target, cli.opts) : taskDone(deps, cli.target, cli.opts);
    case "task send-back":
      return taskSendBack(deps, cli.target, cli.opts);
    case "task wait":
      return taskWait(deps, cli.targets, cli.opts);
    case "task clean":
      return taskClean(deps, cli.target, cli.opts);
    case "task resumable":
      return resumable(deps, cli.opts);
    case "task tab-closed":
      return tabClosed(deps, cli.opts);
    case "worker close":
      return workerClose(deps, cli.target, cli.opts);
    case "worker start":
      return workerStart(deps, cli.opts);
    case "status":
      return status(deps, cli.opts);
    case "setup":
      return setup(deps, cli.opts);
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
      stdout.write(await skillText(io.deps ?? realDeps(), cli.role));
      return EXIT.ok;
    }
    const deps = io.deps ?? realDeps();
    if (!io.deps && !json && process.stdin.isTTY && process.stderr.isTTY) deps.confirm = askTerminal;
    result = await dispatch(deps, cli);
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
