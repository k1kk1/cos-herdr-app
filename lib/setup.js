/**
 * `herdr-cos setup [--check] [--memory]`: makes this clone usable on this Mac.
 *
 * Every step first looks; only a missing thing is made, and only without
 * --check. What belongs to someone else (a link to another place, an existing
 * routing.toml, the person's own rules) is never changed. Files that are
 * rewritten (the shown layout, AGENTS.md) are copied to
 * `<Herdr App home>/cos/backups/` first. Until `cos` is new enough and this
 * clone is a registered COS project, nothing else is written.
 */
import { constants, promises as fs } from "node:fs";
import { delimiter, dirname, join, relative, sep } from "node:path";
import { EXIT, HerdrCosError, callCore } from "./herdr-cos.js";
import { BEAT_MS, WATCH_FILE, WATCH_SCHEMA } from "../mod-watch.js";
import { herdrAppHome, parseToml, routingPath, shapeProblems } from "./routing.js";

export const RESULT_SCHEMA_SETUP = "herdr-cos.setup/1";

const CLONE = "cos project new cos-herdr-app --clone https://github.com/k1kk1/cos-herdr-app.git --memory";

/** Options of the core this version passes or needs. */
const CORE_OPTIONS = [
  [["start"], "--prompt-file"],
  [["start"], "--resume"],
  [["task", "start"], "--guide-file"],
  [["task", "resume"], "--guide-file"],
  [["task", "resume"], "--new"],
  [["task", "done"], "--closed-by"],
  [["task", "clean"], "--yes"],
];

/** The program each agent runs as. */
const AGENT_PROGRAMS = { claude: "claude", codex: "codex", pi: "pi", antigravity: "agy" };
const HOOK_AGENTS = ["claude", "codex", "pi"];

export const WATCH_BLOCK = {
  id: "cos-watch",
  content: { mod: "herdr-cos", props: { role: "watch" } },
  edge: "bottom",
  align: "end",
};

export const RULES_START = "<!-- herdr-cos:start -->";
export const RULES_END = "<!-- herdr-cos:end -->";
export const RULES_BLOCK = `${RULES_START}
## Herdr App での委任
- Herdr App の端末（環境変数 HC_TERMINAL_ID がある）で動くオーケストレーターの委任は、\`herdr-cos --skill --role orchestrator\` の手順に従う（最初の指示に手順があれば読み直さない）。Orca の手順は、Orca で起動したときだけ使う。
${RULES_END}`;

/** How long to wait for the watcher's sign of life: a Mac that just woke up writes it at the next tick. */
const WATCH_WAIT_MS = 10000;

const ok = (detail, hint) => ({ state: "ok", detail, hint });
const fixed = (detail, hint) => ({ state: "fixed", detail, hint });
const missing = (detail, hint) => ({ state: "missing", detail, hint });
const conflict = (detail, hint) => ({ state: "conflict", detail, hint });
const failed = (detail, hint) => ({ state: "failed", detail, hint });

const quote = (p) => (/^[\w@%+=:,./-]+$/.test(p) ? p : `'${p.replaceAll("'", "'\\''")}'`);
const real = (p) => fs.realpath(p).catch(() => null);

async function readOrNull(path) {
  try {
    return await fs.readFile(path);
  } catch (err) {
    if (err?.code === "ENOENT") return null;
    throw err;
  }
}

/** Replaces a file's content in one rename, through a symlink to the real file, unless it changed since `before`. */
async function replaceFile(path, before, text) {
  const target = await fs.realpath(path);
  if (!before.equals(await fs.readFile(target))) throw new Error(`${path} が実行中に書き換えられました。もう一度実行してください`);
  const { mode } = await fs.stat(target);
  const staged = join(dirname(target), `.herdr-cos-${process.pid}.tmp`); // not *.json: Herdr App reads those in layouts/
  try {
    await fs.writeFile(staged, text, { mode: mode & 0o777, flag: "wx" });
    await fs.chmod(staged, mode & 0o777);
    await fs.rename(staged, target);
  } catch (err) {
    await fs.rm(staged, { force: true });
    throw err;
  }
}

async function backup(ctx, name, content) {
  const dir = join(ctx.appHome, "cos", "backups");
  await fs.mkdir(dir, { recursive: true });
  const stamp = ctx.now().toISOString().replace(/[-:]/g, "").replace(".", "");
  const path = join(dir, `${name}.${stamp}`);
  await fs.writeFile(path, content, { flag: "wx", mode: 0o600 });
  return path;
}

async function hasProgram(ctx, name) {
  for (const dir of [...String(ctx.env.PATH ?? "").split(delimiter).filter(Boolean), join(ctx.home, ".local", "bin")]) {
    try {
      await fs.access(join(dir, name), constants.X_OK);
      return true;
    } catch {}
  }
  return false;
}

// ---------------------------------------------------------------------------
// Steps: each returns { state, detail, hint }
// ---------------------------------------------------------------------------

async function checkCore(ctx) {
  const update = "chief-of-staff を更新してください（uv tool install で入れ直す。手順は chief-of-staff の README）";
  try {
    ctx.projects = (await callCore(ctx.deps, ["project", "list"], "cos.project-list")).projects ?? [];
  } catch (err) {
    return missing(err.message, update);
  }
  const lacking = [];
  for (const [command, option] of CORE_OPTIONS) {
    const res = await ctx.deps.runCos([...command, "--help"]);
    if (res.code !== 0 || !new RegExp(`${option}\\b`).test(res.stdout)) lacking.push(`cos ${command.join(" ")} ${option}`);
  }
  return lacking.length > 0 ? missing(`cos が古く、次がありません: ${lacking.join("・")}`, update) : ok(ctx.deps.cosBin);
}

/** `<workspace>/repos/<name>` of a registered project, or a place `cos project new --root` can register. */
async function checkProject(ctx) {
  for (const p of ctx.projects) {
    const repos = await real(join(p.workspace, "repos"));
    if (repos && dirname(ctx.repo) === repos) {
      ctx.project = p;
      const add = `cos project new ${p.slug} --memory`;
      if (p.memory_id || !ctx.memory) {
        return ok(p.slug, p.memory_id ? undefined : `COS Memory に未登録です。登録するなら: ${add}`);
      }
      if (!ctx.write) return missing(`${p.slug} は COS Memory に未登録`, add);
      await callCore(ctx.deps, ["project", "new", p.slug, "--memory"], "cos.project");
      return fixed(add);
    }
  }
  const workspace = await real(ctx.env.COS_WORKSPACE || join(ctx.home, "COS"));
  const place = workspace ? relative(join(workspace, "projects"), ctx.repo).split(sep) : [];
  if (place.length === 3 && place[0] !== ".." && place[1] === "repos") {
    const slug = place[0];
    const args = ["project", "new", slug, "--root", ctx.repo, ...(ctx.memory ? ["--memory"] : [])];
    const shown = `cos ${args.map(quote).join(" ")}`;
    if (!ctx.write) return missing(`${slug} は未登録`, shown);
    ctx.project = (await callCore(ctx.deps, args, "cos.project")).project;
    return fixed(shown);
  }
  return missing(`${ctx.repo} は COS のプロジェクトの repos/ の中にありません`, `${CLONE} のあと、そこにある bin/herdr-cos setup を実行してください`);
}

async function checkAgentConfig(ctx) {
  try {
    await callCore(ctx.deps, ["start", "--global", "--print"], "cos.launch-plan");
    return ok();
  } catch (err) {
    return missing(err.message, "~/.cos/config.toml に既定のエージェントを書いてください（例: [default] の agent = \"claude\"）");
  }
}

async function checkHerdrApp(ctx) {
  try {
    const res = await ctx.deps.herdrApp(["--version"]);
    if (res.code === 0) return ok(res.stdout.trim() || undefined);
  } catch {}
  return missing("herdr-app を実行できません", "Herdr App を入れて一度開いてから再実行してください");
}

async function link(ctx, path, target) {
  const stat = await fs.lstat(path).catch((err) => {
    if (err?.code === "ENOENT") return null;
    throw err;
  });
  if (!stat) {
    const command = `ln -s ${quote(target)} ${quote(path)}`;
    if (!ctx.write) return missing(`${path} がありません`, command);
    await fs.mkdir(dirname(path), { recursive: true });
    await fs.symlink(target, path);
    return fixed(`${path} → ${target}`);
  }
  if ((await real(path)) === target) return ok(path);
  if (!stat.isSymbolicLink()) {
    return conflict(`${path} はリンクではありません（変えていません）`, `中身を確かめて別の場所へ移してから: ln -s ${quote(target)} ${quote(path)}`);
  }
  return conflict(`${path} は別の場所を指しています: ${await fs.readlink(path)}（変えていません）`, `付け替えるなら: ln -sfn ${quote(target)} ${quote(path)}`);
}

async function checkCliLink(ctx) {
  const step = await link(ctx, join(ctx.home, ".local", "bin", "herdr-cos"), join(ctx.repo, "bin", "herdr-cos"));
  const onPath = String(ctx.env.PATH ?? "").split(delimiter).includes(join(ctx.home, ".local", "bin"));
  if (!onPath && !step.hint) step.hint = "~/.local/bin が PATH にありません。シェルの設定に足してください";
  return step;
}

async function checkMod(ctx) {
  const res = await ctx.deps.herdrApp(["check", ctx.modLink]);
  return res.code === 0 ? ok() : failed(`${res.stdout}${res.stderr}`.trim().slice(-400) || `終了コード ${res.code}`);
}

async function checkRouting(ctx) {
  const path = routingPath(ctx.env, ctx.home);
  const existing = await readOrNull(path);
  const text = existing ?? (await fs.readFile(join(ctx.repo, "config.example", "routing.toml")));
  let doc;
  try {
    doc = parseToml(text.toString("utf8"));
    const [problem] = shapeProblems(doc);
    if (problem) throw new Error(`${problem.where}: ${problem.message}`);
  } catch (err) {
    return conflict(`${path} に誤りがあります（変えていません）: ${err.message}`, "herdr-cos config check");
  }
  const used = new Set(Object.values(doc.roles ?? {}).flatMap((r) => r.candidates ?? []).map((c) => doc.models?.[c]?.agent));
  const absent = [];
  for (const agent of used) {
    const program = AGENT_PROGRAMS[agent];
    if (program && !(await hasProgram(ctx, program))) absent.push(agent === program ? agent : `${agent}（${program}）`);
  }
  const note = absent.length > 0
    ? `候補にあるエージェントの CLI がこの Mac にありません: ${absent.join("・")}。入れるか、${path} の candidates から外してください`
    : undefined;
  if (existing) return ok(path, note);
  if (!ctx.write) return missing(`${path} がありません`, note);
  await fs.mkdir(dirname(path), { recursive: true });
  await fs.writeFile(path, text, { flag: "wx" });
  return fixed(`${path}（config.example/routing.toml の写し）`, note);
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** Whether the watcher is anywhere in a layout. */
export function hasWatcher(node) {
  if (Array.isArray(node)) return node.some(hasWatcher);
  if (!isObject(node)) return false;
  if (node.mod === "herdr-cos" && node.props?.role === "watch") return true;
  return Object.values(node).some(hasWatcher);
}

/** The layout with the watcher added to its root, or null when its shape is not the one we know. */
export function withWatcher(layout) {
  if (!isObject(layout) || typeof layout.id !== "string" || !["row", "column"].includes(layout.type) || !Array.isArray(layout.children)) return null;
  const floating = layout.floating ?? [];
  if (!Array.isArray(floating) || !floating.every(isObject) || JSON.stringify(layout).includes(`"id":"${WATCH_BLOCK.id}"`)) return null;
  return { ...layout, floating: [...floating, WATCH_BLOCK] };
}

const parseJson = (text) => {
  try {
    return JSON.parse(String(text));
  } catch {
    return null;
  }
};

async function checkLayout(ctx) {
  const manual = `レイアウトのいちばん外側の "floating" に足してください: ${JSON.stringify(WATCH_BLOCK)}`;
  const res = await ctx.deps.herdrApp(["status"]).catch(() => null);
  const status = res?.code === 0 ? parseJson(res.stdout) : null;
  ctx.appOpen = status !== null;
  const saved = parseJson(await readOrNull(join(ctx.appHome, "shared.json")));
  let name = status?.layout ?? saved?.layout ?? "main";
  if (typeof name !== "string" || !/^[^/\\]+$/.test(name) || name.startsWith(".")) return conflict(`レイアウト名を解釈できません: ${name}`, manual);
  const fileOf = (n) => join(ctx.appHome, "layouts", `${n}.json`);
  let cloned = false;
  let content = await readOrNull(fileOf(name));
  if (!content) return missing(`${fileOf(name)} がありません`, "Herdr App を一度開いてから再実行してください");
  if (hasWatcher(parseJson(content))) return ok(name);

  // Herdr App restores its own layouts on every start, so the watcher goes into a copy.
  const installed = parseJson(await readOrNull(join(ctx.appHome, "installed.json")));
  if (name === "main" || `layout:${name}` in (installed ?? {})) {
    const copy = `${name}-cos`;
    if (await readOrNull(fileOf(copy))) {
      return missing(`表示中の ${name} は同梱のレイアウトで、見張りを置けません（写し ${copy} は既にあります）`, `写しに切り替えて再実行: herdr-app do layout.switch '{"name":"${copy}"}'`);
    }
    if (!ctx.write) return missing(`表示中の ${name} は同梱のレイアウト`, `setup は写し ${copy} を作って切り替え、そこに見張りを足します`);
    if (!status) return missing("Herdr App が開いていないので、同梱のレイアウトの写しを作れません", "Herdr App を開いてから再実行してください");
    if (withWatcher(parseJson(content)) === null) return conflict(`${name} の形が想定と違います（変えていません）`, manual);
    const made = await ctx.deps.herdrApp(["do", "layout.clone", JSON.stringify({ name, as: copy })]);
    const reply = parseJson(made.stdout);
    if (made.code !== 0 || reply?.error) return failed(`layout.clone: ${reply?.error ?? made.stderr}`.trim(), manual);
    cloned = true;
    for (let i = 0; i < 20 && !(content = await readOrNull(fileOf(copy))); i++) await new Promise((r) => setTimeout(r, 100));
    if (!content) return failed(`写し ${fileOf(copy)} ができません`, manual);
    name = copy;
  }
  const next = withWatcher(parseJson(content));
  if (!next) return conflict(`${fileOf(name)} の形が想定と違います（変えていません）`, manual);
  if (!ctx.write) return missing(`${name} に見張りがありません`, `setup が ${fileOf(name)} に足します`);
  const kept = await backup(ctx, `layout-${name}.json`, content);
  await replaceFile(fileOf(name), content, `${JSON.stringify(next, null, 2)}\n`);
  ctx.layoutChanged = true;
  return fixed(
    cloned
      ? `同梱のレイアウトを ${name} に写して切り替え、見張りを足しました`
      : `${name} に見張りを足しました（控え: ${kept}）`,
  );
}

/** Whether the watcher in the layout runs and can run herdr-cos, from what it last wrote. */
async function checkWatcher(ctx) {
  if (!ctx.appOpen) return ok("Herdr App が開いていないので、動いているかは確かめていません");
  if (ctx.layoutChanged) return ok("置いたばかりなので、動いているかは確かめていません", "1 分ほどあとに: herdr-cos setup --check");
  const path = join(ctx.appHome, WATCH_FILE);
  const reload = `Mod を読み直す: touch -h ${quote(ctx.modLink)}（それでも動かなければ、都合のよいときに Herdr App を開き直す）`;
  const pause = ctx.deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  let beat;
  let fresh;
  for (let waited = 0; ; waited += 500) {
    const read = parseJson(await readOrNull(path));
    beat = read?.schema === WATCH_SCHEMA ? read : null;
    fresh = beat !== null && ctx.now() - Date.parse(beat.at) <= BEAT_MS * 1.5;
    if ((fresh && beat.cli && beat.reading) || waited >= WATCH_WAIT_MS) break;
    await pause(500);
  }
  if (!fresh) return missing(`置いてありますが、動いていません（最後に動いた時刻: ${beat?.at ?? "記録なし"}）`, reload);
  if (beat.cli?.ok === false) return missing(`動いていますが、herdr-cos を実行できません（${beat.cli.at}）: ${beat.cli.error}`, `直したあとに、${reload}`);
  if (!beat.cli) return missing("動いていますが、herdr-cos を実行できるかはまだ分かりません", "少し待って再実行してください");
  if (!beat.reading) return missing("動いていますが、この Mac のタブの一覧を読めていません", "hc server status で端末のサーバーを確かめてください");
  return ok(`最後に動いた時刻: ${beat.at}`);
}

/**
 * AGENTS.md with the current block: replaced between the markers, or added at
 * the end. null when the markers are not one pair.
 */
export function withRules(text) {
  const starts = text.split(RULES_START).length - 1;
  const ends = text.split(RULES_END).length - 1;
  if (starts === 0 && ends === 0) {
    const gap = text === "" ? "" : text.endsWith("\n\n") ? "" : text.endsWith("\n") ? "\n" : "\n\n";
    return `${text}${gap}${RULES_BLOCK}\n`;
  }
  const from = text.indexOf(RULES_START);
  const to = text.indexOf(RULES_END);
  if (starts !== 1 || ends !== 1 || to < from) return null;
  return text.slice(0, from) + RULES_BLOCK + text.slice(to + RULES_END.length);
}

async function checkRules(ctx) {
  // <COS workspace>/projects/<slug>, as the core reports it
  const base = ctx.project ? dirname(dirname(ctx.project.workspace)) : ctx.env.COS_WORKSPACE || join(ctx.home, "COS");
  const path = join(base, "AGENTS.md");
  let content = await readOrNull(path);
  if (!content) {
    if (!ctx.write) return missing(`${path} がありません`, "setup が cos の雛形を作ってから「Herdr App での委任」の節を足します");
    await callCore(ctx.deps, ["project", "new", ctx.project.slug], "cos.project"); // places the template, changes nothing else
    content = await readOrNull(path);
    if (!content) return failed(`cos が ${path} の雛形を作りませんでした`);
  }
  const text = content.toString("utf8");
  const next = Buffer.from(text).equals(content) ? withRules(text) : null;
  if (next === null) {
    return conflict(`${path} の目印が 1 組になっていないか、UTF-8 ではありません（変えていません）`, `${RULES_START} と ${RULES_END} を 1 組にするか、両方消してから再実行してください`);
  }
  if (next === text) return ok(path);
  const had = text.includes(RULES_START);
  if (!ctx.write) return missing(`${path} の「Herdr App での委任」の節が${had ? "古い" : "ない"}`, "setup が節だけを書きます");
  const kept = await backup(ctx, "AGENTS.md", content);
  await replaceFile(path, content, next);
  return fixed(`${path} の「Herdr App での委任」の節を${had ? "更新しました" : "足しました"}（控え: ${kept}）`);
}

async function checkHooks(ctx) {
  const without = [];
  const checked = [];
  for (const agent of HOOK_AGENTS) {
    if (!(await hasProgram(ctx, AGENT_PROGRAMS[agent]))) continue;
    checked.push(agent);
    const res = await ctx.deps.runCos(["hook", "status", agent]);
    if (!/\binstalled=yes\b/.test(res.stdout) || !/\bmcp=yes\b/.test(res.stdout)) without.push(agent);
  }
  if (checked.length === 0) return missing("claude・codex・pi のどの CLI もありません", "使うエージェントの CLI を入れてください");
  if (without.length === 0) return ok(checked.join("・"));
  return missing(`記憶の入口が入っていません: ${without.join("・")}`, without.map((a) => `cos hook install ${a}`).join(" && "));
}

// ---------------------------------------------------------------------------

/**
 * @param {{ runCos: Function, herdrApp: Function, cosBin: string, env: any, homeDir: string, repoRoot: string, now?: () => Date }} deps
 * @param {{ check?: boolean, memory?: boolean }} opts
 */
export async function setup(deps, opts = {}) {
  const env = deps.env ?? {};
  const appHome = herdrAppHome(env, deps.homeDir);
  const ctx = {
    deps,
    env,
    home: deps.homeDir,
    appHome,
    modLink: join(appHome, "mods", "herdr-cos"),
    repo: await fs.realpath(deps.repoRoot),
    now: deps.now ?? (() => new Date()),
    memory: opts.memory === true,
    write: !opts.check,
    projects: [],
    project: null,
  };
  const steps = [];
  const good = (name) => ["ok", "fixed"].includes(steps.find((s) => s.name === name)?.state);
  const run = async (name, fn, needs = []) => {
    const lacking = needs.find((n) => !good(n));
    let step;
    if (lacking) {
      step = { state: "skipped", detail: `${STEP_TEXT[lacking]}が済んでいないため` };
    } else {
      try {
        step = await fn(ctx);
      } catch (err) {
        step = failed(String(err?.message ?? err), err instanceof HerdrCosError ? err.hint : undefined);
      }
    }
    steps.push({ name, state: step.state, detail: step.detail ?? null, hint: step.hint ?? null });
  };
  // --check looks at everything it can; a real run stops writing at the first gap the rest stands on.
  const base = opts.check ? [] : ["cos", "project"];
  await run("cos", checkCore);
  await run("project", checkProject, ["cos"]);
  await run("agent_config", checkAgentConfig, ["cos"]);
  await run("herdr_app", checkHerdrApp);
  await run("mod_link", (c) => link(c, c.modLink, c.repo), [...base, "herdr_app"]);
  await run("cli_link", checkCliLink, base);
  await run("herdr_app_check", checkMod, ["mod_link"]);
  await run("routing", checkRouting, base);
  await run("layout", checkLayout, opts.check ? ["herdr_app"] : ["herdr_app_check"]);
  await run("watcher", checkWatcher, ["layout"]);
  await run("rules", checkRules, base);
  await run("hooks", checkHooks, ["cos"]);

  const states = new Set(steps.map((s) => s.state));
  const exit = states.has("conflict") ? EXIT.conflict : states.has("failed") ? EXIT.runtime : states.has("missing") ? EXIT.usage : EXIT.ok;
  return {
    schema: RESULT_SCHEMA_SETUP,
    ok: exit === EXIT.ok,
    action: "setup",
    check_only: opts.check === true,
    repo: ctx.repo,
    steps,
    exit,
  };
}

const STEP_TEXT = {
  cos: "cos の版",
  project: "COS への登録",
  agent_config: "既定のエージェント",
  herdr_app: "Herdr App",
  mod_link: "Mod のリンク",
  cli_link: "CLI のリンク",
  herdr_app_check: "Mod の検査",
  routing: "routing.toml",
  layout: "手で閉じたタブの見張り",
  watcher: "見張りの動き",
  rules: "委任のルール",
  hooks: "記憶の入口",
};
const STATE_TEXT = { ok: "よし", fixed: "直した", missing: "不足", conflict: "要確認", failed: "失敗", skipped: "飛ばした" };

export function setupSummary(r) {
  const lines = r.steps.flatMap((s) => [
    `[${STATE_TEXT[s.state]}] ${STEP_TEXT[s.name]}${s.detail ? `: ${s.detail}` : ""}`,
    ...(s.hint ? [`    → ${s.hint}`] : []),
  ]);
  const changed = r.steps.filter((s) => s.state === "fixed").length;
  const left = r.steps.filter((s) => ["missing", "conflict", "failed"].includes(s.state)).length;
  const end =
    left === 0 ? "そろっています" : r.check_only ? `足りないものが ${left} 件あります（herdr-cos setup でそろえます）` : `残り ${left} 件。→ の手順のあとに再実行してください`;
  return [...lines, `${r.check_only ? "確かめただけで何も変えていません。" : changed > 0 ? `${changed} 件を直しました。` : "変更はありません。"}${end}`].join("\n");
}
