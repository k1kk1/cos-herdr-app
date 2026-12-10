/**
 * `herdr-cos task retry <task>`: replaces a lead that stopped (usage limit and the
 * like) with the next candidate of [roles.lead], in the same tab. The new lead is
 * started with `cos task resume --agent <next> --retry-of <old>`: another agent
 * cannot continue the conversation, so the core puts the progress note and the last
 * report into its first prompt.
 */
import { closeAll, guard, needProject, stillRunning, taskTabs, waitStopped } from "./close.js";
import { EXIT, HerdrCosError, LOGIN_SHELL, callCore, openTaskFrom, projectOf, resumeArgv, runHerdr, taskOf } from "./herdr-cos.js";
import { chooseWorkerAgent, guideFiles } from "./routing.js";
import { findSessionPane } from "./worker.js";

/** @param {{ project?: string }} opts */
export async function taskRetry(deps, taskId, opts = {}) {
  const show = (project) => callCore(deps, ["task", "show", taskId, ...(project ? ["--project", project] : [])], "cos.task");
  const task = taskOf(await show(opts.project));
  needProject(task.project);
  if (!["active", "waiting"].includes(task.status)) {
    throw new HerdrCosError("usage", `タスク ${task.id} は ${task.status} のためリードを替えません`, {
      exit: EXIT.usage,
      hint: `続けるなら herdr-cos task resume ${task.id} --project ${task.project}`,
    });
  }
  const lead = (Array.isArray(task.sessions) ? task.sessions : []).filter((s) => s?.role === "lead").at(-1);
  if (!lead) {
    throw new HerdrCosError("usage", `タスク ${task.id} のリードはまだ起動していません`, {
      exit: EXIT.usage,
      hint: `herdr-cos task open ${task.id} --project ${task.project}`,
    });
  }

  // Everything that can refuse comes before the old lead is closed.
  const project = projectOf(await callCore(deps, ["project", "show", task.project], "cos.project"));
  const { tabs, panes } = await taskTabs(deps, project, task.id);
  const hit = lead.running === true ? findSessionPane(panes, lead) : null;
  if (lead.running === true && !hit) {
    throw new HerdrCosError("not_in_window", `リード ${lead.id} は稼働中ですが、そのペインがこの画面にありません（何も変えていません）`, { exit: EXIT.conflict });
  }
  if (hit) guard(deps, [hit.entry], task);
  const choice = await nextLead(deps, task, lead);
  const retry = { of: lead.id, choice, tab: (hit?.tab ?? tabs[0])?.id ?? null };
  const argv = resumeArgv(deps.cosBin, task.id, task.project, await guideFiles(deps, "lead"), null, retry);
  await callCore(deps, [...argv.slice(1), "--print"], "cos.launch-plan");

  const steps = [];
  let holder = null;
  try {
    if (hit) {
      if (hit.tab.terminals.length === 1) {
        // Closing a tab's only pane closes the tab: a shell keeps it until the new lead is there.
        const args = { pane: hit.entry.pane, direction: "right", argv: [deps.loginShell ?? LOGIN_SHELL, "-li"] };
        holder = await runHerdr(deps, "pane.split", args);
        steps.push({ command: "pane.split", args, reply: holder });
      }
      steps.push(...(await closeAll(deps, [], [hit.entry])));
      // The new lead needs the lock the old one holds.
      const left = await waitStopped(deps, task.id, task.project, (s) => s.id === lead.id);
      if (left.length > 0) throw stillRunning(left, [], "次のリードは起動していません");
    }
    const opened = await openTaskFrom(deps, await show(task.project), "task retry", { resume: true, retry });
    steps.push(...opened.steps);
    if (opened.lead !== "resumed" || !opened.session) {
      throw new HerdrCosError("not_started", `${task.id} の次のリード（${choice.agent}）の起動を確かめられません`, {
        exit: EXIT.conflict,
        hint: "herdr-cos status とタスクのタブで確かめ、動いていなければ再実行してください",
      });
    }
    if (holder?.pane) {
      // The new lead runs already; a left-over shell is no failure.
      await closeAll(deps, [], [holder]).then((done) => steps.push(...done), () => {});
    }
    return {
      ...opened,
      lead: "replaced",
      retry: { from: lead.id, from_agent: lead.agent ?? null, agent: choice.agent, model: choice.model, effort: choice.effort, skipped: choice.skipped },
      steps,
    };
  } catch (err) {
    if (err instanceof HerdrCosError) err.steps = [...steps, ...(err.steps ?? [])];
    throw err;
  }
}

/** The candidate after the stopped lead's; when none is left, the owner decides. */
async function nextLead(deps, task, lead) {
  try {
    return await chooseWorkerAgent(deps, { role: "lead", task, retryOf: lead.id });
  } catch (err) {
    if (err instanceof HerdrCosError && ["no_candidate", "retry_limit", "no_routing", "unknown_role"].includes(err.code)) {
      if (err.code === "no_routing") err.message = "routing.toml がないので次のリードを選べません";
      err.hint = `何も変えていません。オーナーに知らせ、上限が戻ってから herdr-cos task resume ${task.id} --project ${task.project} で続けるか、routing.toml の [roles.lead]・[fallback] を見直してください`;
    }
    throw err;
  }
}
