/**
 * Pure logic for the herdr-cos Mod dialog: the operations, turning the
 * form into `herdr-cos` arguments, finding node, running the CLI and reading
 * its JSON. The Mod holds no COS logic of its own; everything goes through
 * bin/herdr-cos.
 */

export const MOD_NAME = "herdr-cos";

export const OPERATIONS = [
  { key: "1", id: "project-open", label: "プロジェクトを開く", group: "project", verb: "open" },
  { key: "2", id: "project-new", label: "プロジェクトを作る", group: "project", verb: "new" },
  { key: "3", id: "project-resume", label: "オーケストレーターを再開する", group: "project", verb: "resume" },
  { key: "4", id: "task-open", label: "タスクを開く", group: "task", verb: "open" },
  { key: "5", id: "task-new", label: "タスクを作る", group: "task", verb: "new" },
  { key: "6", id: "task-resume", label: "タスクを再開する", group: "task", verb: "resume" },
  { key: "7", id: "task-clean", label: "タスクを片付ける", group: "task", verb: "clean" },
];

/** The two ways to resume, for the operations that have them; `fresh` adds `--new`. */
export const RESUME_MODES = [
  { fresh: false, label: "続きから" },
  { fresh: true, label: "新しい会話で" },
];
export const hasResumeMode = (opId) => OPERATIONS.find((o) => o.id === opId)?.verb === "resume";

/** Field labels per operation; `name` is the slug or the task ID. */
export function fieldsFor(opId) {
  switch (opId) {
    case "project-open":
    case "project-new":
    case "project-resume":
      return { name: "プロジェクト（slug）", project: null, title: null };
    case "task-open":
    case "task-resume":
    case "task-clean":
      return { name: "タスク ID", project: "プロジェクト（slug）", title: null };
    case "task-new":
      return { name: "タスク ID（省略時はタイトルから）", project: "プロジェクト（slug）", title: "タイトル" };
    default:
      return { name: null, project: null, title: null };
  }
}

const trim = (v) => (typeof v === "string" ? v.trim() : "");

/**
 * Builds the CLI arguments from the dialog fields.
 * @param {string} opId
 * @param {{ name?: string, project?: string, title?: string, fresh?: boolean }} fields
 * @returns {{ ok: true, args: string[] } | { ok: false, error: string }}
 */
export function buildCliArgs(opId, fields) {
  const op = OPERATIONS.find((o) => o.id === opId);
  if (!op) return { ok: false, error: "操作を選んでください" };
  const name = trim(fields?.name);
  const project = trim(fields?.project);
  const title = trim(fields?.title);
  for (const v of [name, project]) {
    if (v && (v.startsWith("-") || /[\s/]/.test(v))) {
      return { ok: false, error: `名前に空白・/・先頭の - は使えません: ${v}` };
    }
  }
  const args = [op.group, op.verb];
  if (op.group === "project") {
    if (!name) return { ok: false, error: "プロジェクトの slug を入力してください" };
    args.push(name);
  } else {
    if (!project) return { ok: false, error: "プロジェクトの slug を入力してください" };
    if (op.verb !== "new" && !name) return { ok: false, error: "タスク ID を入力してください" };
    if (op.verb === "new" && !name && !title) return { ok: false, error: "タスク ID かタイトルを入力してください" };
    if (name) args.push(name);
    args.push("--project", project);
    if (op.verb === "new" && title) args.push("--title", title);
  }
  if (fields?.fresh && hasResumeMode(opId)) args.push("--new");
  args.push("--json");
  return { ok: true, args };
}

/** Arguments that list what "タスクを再開する" offers. */
export const RESUMABLE_ARGS = ["task", "resumable", "--json"];

/** Rows for the resume list: the project's tasks (all when none is typed), in the CLI's order. */
export function resumableRows(result, project) {
  const want = trim(project);
  return (Array.isArray(result?.tasks) ? result.tasks : [])
    .filter((t) => !want || t.project === want)
    .map((t) => ({
      id: t.id,
      project: t.project,
      title: t.title && t.title !== t.id ? t.title : null,
      note:
        t.closed_by === "tab"
          ? "手で閉じて完了"
          : t.status === "cleaned"
            ? "片付け済み"
            : t.status === "done"
              ? "完了"
              : t.interrupted
                ? "中断"
                : "停止中",
    }));
}

/**
 * The approval a result asks for: `task clean` without --yes changes nothing and
 * returns its question. `args` runs the same command approved.
 */
export function approvalOf(result, args) {
  if (result?.schema !== "herdr-cos.task-clean/1" || result.state !== "planned") return null;
  return { question: String(result.question ?? ""), args: [...args.filter((a) => a !== "--json"), "--yes", "--json"] };
}

/**
 * The project slug a space belongs to, from its folder `…/COS/projects/<slug>[/…]`.
 * @param {string|null|undefined} folder
 */
export function guessProjectSlug(folder) {
  if (typeof folder !== "string") return null;
  const m = /\/COS\/projects\/([^/]+)(?:\/|$)/.exec(folder);
  return m ? m[1] : null;
}

/**
 * Node programs to try, in order: PATH, then the usual install places (the
 * macOS GUI PATH often lacks mise/Homebrew). See findNode for any other place.
 * @param {string} homeDir
 * @param {string[]} scriptArgs bin path and its arguments
 */
export function nodeCandidates(homeDir, scriptArgs) {
  const h = String(homeDir ?? "").replace(/\/+$/, "");
  const list = [{ command: "node", args: [...scriptArgs] }];
  if (h) {
    list.push({ command: `${h}/.local/share/mise/installs/node/latest/bin/node`, args: [...scriptArgs] });
    list.push({ command: `${h}/.local/share/mise/shims/node`, args: [...scriptArgs] });
  }
  list.push({ command: "/opt/homebrew/bin/node", args: [...scriptArgs] });
  list.push({ command: "/usr/local/bin/node", args: [...scriptArgs] });
  if (h) {
    list.push({ command: `${h}/.volta/bin/node`, args: [...scriptArgs] });
    list.push({ command: `${h}/.asdf/shims/node`, args: [...scriptArgs] });
  }
  return list;
}

/**
 * Where the person's own shell finds node, or null. Interactive (-i), since
 * version managers are often set up in .zshrc, which a plain login shell skips.
 * Only the marked line is read: .zshrc may print things of its own.
 */
async function findNode(exec) {
  try {
    const res = await exec("/bin/zsh", ["-lic", 'printf "\\nherdr-cos-node=%s\\n" "$(whence -p node)"'], { timeout: 20000 });
    return /^herdr-cos-node=(\/.+)$/m.exec(String(res.stdout ?? ""))?.[1] ?? null;
  } catch {
    return null;
  }
}

/**
 * Runs bin/herdr-cos with the first node that starts, and reads its JSON.
 * @param {{ exec: (cmd: string, args: string[], opts?: any) => Promise<{code: number, stdout: string, stderr: string}>,
 *   homeDir: string, binPath: string, args: string[], timeout?: number }} input
 * @returns {Promise<{ ok: true, result: any } | { ok: false, error: string, result: any }>}
 */
export async function runCli({ exec, homeDir, binPath, args, timeout = 600000 }) {
  let lastError = "node が見つかりません";
  const script = [binPath, ...args];
  const candidates = nodeCandidates(homeDir, script);
  for (let i = 0; i <= candidates.length; i++) {
    let c = candidates[i];
    if (!c) {
      const command = await findNode(exec);
      if (!command) return { ok: false, error: "node が見つかりません", result: null };
      c = { command, args: script };
    }
    let res;
    try {
      res = await exec(c.command, c.args, { timeout });
    } catch (err) {
      lastError = String(err?.message ?? err);
      continue;
    }
    let result = null;
    try {
      result = JSON.parse(String(res.stdout ?? "").trim());
    } catch {}
    if (result && result.ok === true) return { ok: true, result };
    if (result && result.ok === false) {
      const hint = result.error?.hint ? `\n${result.error.hint}` : "";
      return { ok: false, error: `${result.error?.message ?? "失敗しました"}${hint}`, result };
    }
    return {
      ok: false,
      error: String(res.stderr ?? "").trim().slice(-400) || `herdr-cos が終了コード ${res.code} で終わりました`,
      result: null,
    };
  }
  return { ok: false, error: lastError, result: null };
}

const WORKER = {
  started: "ワーカーを起動しました",
  resumed: "ワーカーを再開しました",
  replaced: "ワーカーを次の候補に替えました",
  running: "ワーカーは稼働中です",
  stopped: "既存のタブを選びました（ワーカーは停止中）",
  running_elsewhere: "ワーカーは別の場所で稼働中です",
  running_unlocated: "ワーカーは稼働中です（タブは特定できませんでした）",
};
const ORCH = {
  started: "オーケストレーターを新しい会話で起動しました",
  resumed: "オーケストレーターを前の会話の続きから起動しました",
  running: "オーケストレーターは稼働中です",
  running_elsewhere: "オーケストレーターは別の場所で稼働中です",
  running_unlocated: "オーケストレーターは稼働中です（タブは特定できませんでした）",
};

/** Title and body for the success toast. */
export function successNotice(result) {
  if (result.schema === "herdr-cos.task-clean/1") {
    return {
      title: `タスク ${result.task.id}`,
      body: result.state === "already_cleaned" ? "片付け済みです" : "片付けました",
    };
  }
  const where = [
    result.space ? `スペース ${result.space.name}${result.space.created ? "（新規）" : ""}` : null,
    result.tab ? `タブ ${result.tab.name}${result.tab.created ? "（新規）" : ""}` : null,
  ]
    .filter(Boolean)
    .join(" / ");
  if (result.schema === "herdr-cos.task/1") {
    return { title: `タスク ${result.task.id}`, body: [where, WORKER[result.worker] ?? result.worker, result.hint].filter(Boolean).join("\n") };
  }
  return {
    title: `プロジェクト ${result.project.slug}`,
    body: [where, ORCH[result.orchestrator] ?? result.orchestrator, result.hint].filter(Boolean).join("\n"),
  };
}
