/**
 * `herdr-cos task retry <task> [--session <sN> | --role <役割>]`: replaces a
 * worker that stopped (usage limit and the like) with the next candidate of its
 * role in routing.toml, in the same tab. The new worker is started with
 * `cos task resume --role <role> --agent <next> --retry-of <old>`: another agent
 * cannot continue the conversation, so the core puts the progress note and the
 * last report path into its first prompt (with no COS guide injection).
 */
import { closeAll, guard, needProject, stillRunning, taskTabs, waitStopped } from "./close.js";
import { EXIT, HerdrCosError, LOGIN_SHELL, callCore, openTaskFrom, projectOf, resumeArgv, runHerdr, taskOf } from "./herdr-cos.js";
import { baseRole, chooseWorkerAgent } from "./routing.js";
import { selectTargetSession } from "./send-back.js";
import { findSessionPane } from "./worker.js";

/** @param {{ project?: string, session?: string, role?: string }} opts */
export async function taskRetry(deps, taskId, opts = {}) {
  const show = (project) => callCore(deps, ["task", "show", taskId, ...(project ? ["--project", project] : [])], "cos.task");
  const task = taskOf(await show(opts.project));
  needProject(task.project);
  if (!["active", "waiting"].includes(task.status)) {
    throw new HerdrCosError("usage", `タスク ${task.id} は ${task.status} のためワーカーを替えません`, {
      exit: EXIT.usage,
      hint: `続けるなら herdr-cos task resume ${task.id} --project ${task.project}`,
    });
  }
  const target = selectTargetSession(task, opts, "再試行するセッション");
  const role = target.role ?? "worker";

  // Everything that can refuse comes before the old worker is closed.
  const project = projectOf(await callCore(deps, ["project", "show", task.project], "cos.project"));
  const { tabs, panes } = await taskTabs(deps, project, task.id);
  const hit = target.running === true ? findSessionPane(panes, target) : null;
  if (target.running === true && !hit) {
    throw new HerdrCosError("not_in_window", `ワーカー ${target.id} は稼働中ですが、そのペインがこの画面にありません（何も変えていません）`, { exit: EXIT.conflict });
  }
  if (hit) guard(deps, [hit.entry], task);
  const choice = await nextWorker(deps, task, target, role);
  const retry = { of: target.id, choice, tab: (hit?.tab ?? tabs[0])?.id ?? null };
  const argv = resumeArgv(deps.cosBin, task.id, task.project, { role, retry });
  await callCore(deps, [...argv.slice(1), "--print"], "cos.launch-plan");

  const steps = [];
  let holder = null;
  try {
    if (hit) {
      if (hit.tab.terminals.length === 1) {
        // Closing a tab's only pane closes the tab: a shell keeps it until the new worker is there.
        const args = { pane: hit.entry.pane, direction: "right", argv: [deps.loginShell ?? LOGIN_SHELL, "-li"] };
        holder = await runHerdr(deps, "pane.split", args);
        steps.push({ command: "pane.split", args, reply: holder });
      }
      steps.push(...(await closeAll(deps, [], [hit.entry])));
      const left = await waitStopped(deps, task.id, task.project, (s) => s.id === target.id);
      if (left.length > 0) throw stillRunning(left, [], "次のワーカーは起動していません");
    }
    const opened = await openTaskFrom(deps, await show(task.project), "task retry", { resume: true, role, retry });
    steps.push(...opened.steps);
    if (opened.worker !== "resumed" || !opened.session) {
      throw new HerdrCosError("not_started", `${task.id} の次のワーカー（${choice.agent}）の起動を確かめられません`, {
        exit: EXIT.conflict,
        hint: "herdr-cos status とタスクのタブで確かめ、動いていなければ再実行してください",
      });
    }
    if (holder?.pane) {
      // The new worker runs already; a left-over shell is no failure.
      await closeAll(deps, [], [holder]).then((done) => steps.push(...done), () => {});
    }
    return {
      ...opened,
      worker: "replaced",
      retry: { from: target.id, from_agent: target.agent ?? null, agent: choice.agent, model: choice.model, effort: choice.effort, skipped: choice.skipped },
      steps,
    };
  } catch (err) {
    if (err instanceof HerdrCosError) err.steps = [...steps, ...(err.steps ?? [])];
    throw err;
  }
}

/** The candidate after the stopped worker's; when none is left, the owner decides. */
async function nextWorker(deps, task, target, role) {
  try {
    return await chooseWorkerAgent(deps, { role, task, retryOf: target.id });
  } catch (err) {
    if (err instanceof HerdrCosError && ["no_candidate", "retry_limit", "no_routing", "unknown_role"].includes(err.code)) {
      if (err.code === "no_routing") err.message = "routing.toml がないので次のワーカーを選べません";
      err.hint = `何も変えていません。オーナーに知らせ、上限が戻ってから herdr-cos task resume ${task.id} --project ${task.project} で続けるか、routing.toml の [roles.${baseRole(role)}]・[fallback] を見直してください`;
    }
    throw err;
  }
}
