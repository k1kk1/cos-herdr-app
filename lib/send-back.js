/**
 * `herdr-cos task send-back <task> --message-file <file> [--note <要点>] [--session <sN> | --role <役割>]`:
 * returns feedback to a task's worker. A running worker gets the pure message in
 * its terminal (no COS boilerplate); a stopped one is resumed with it. The task is
 * active again before this returns, so `task wait` waits for the next turn.
 */
import { readFile } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { EXIT, HerdrCosError, callCore, taskOf, taskResume } from "./herdr-cos.js";

export const RESULT_SCHEMA_SEND_BACK = "herdr-cos.send-back/1";

const MAX_MESSAGE = 100_000;
const NOTE_LENGTH = 200;

/** The note kept in events: --note, else the message's first line of text. */
export function noteOf(message, note) {
  const line = note ?? message.split("\n").map((l) => l.replace(/^[#\s>*-]+/, "").trim()).find(Boolean) ?? "";
  const text = [...line].length > NOTE_LENGTH ? `${[...line].slice(0, NOTE_LENGTH).join("")}…` : line;
  return `差し戻し: ${text}`;
}

const usage = (message, hint) => new HerdrCosError("usage", message, { exit: EXIT.usage, hint });

/** Selects the target session for send-back or retry (equal worker sessions, no lead privilege). */
export function selectTargetSession(task, opts = {}, actionLabel = "対象") {
  const sessions = Array.isArray(task.sessions) ? task.sessions : [];
  if (opts.session) {
    const hit = sessions.find((s) => s?.id === opts.session);
    if (!hit) {
      throw new HerdrCosError("not_found", `タスク ${task.id} にセッション ${opts.session} がありません`, {
        exit: EXIT.usage,
        hint: `cos task show ${task.id} --project ${task.project} でセッション ID を確かめてください`,
      });
    }
    return hit;
  }
  if (opts.role) {
    const byRole = sessions.filter((s) => s?.role === opts.role);
    if (byRole.length === 0) {
      throw usage(`タスク ${task.id} に役割 ${opts.role} のワーカーがありません`, `herdr-cos worker start --role ${opts.role} --task ${task.id} --project ${task.project}`);
    }
    return byRole.find((s) => s.running === true) ?? byRole.at(-1);
  }
  if (sessions.length === 0) {
    throw usage(`タスク ${task.id} のワーカーはまだ起動していません`, `herdr-cos task open ${task.id} --project ${task.project}`);
  }
  const running = sessions.filter((s) => s?.running === true);
  if (running.length === 1) return running[0];
  if (running.length > 1) {
    const names = running.map((s) => `${s.id} (${s.role ?? "?"})`).join("・");
    throw usage(`複数のワーカーが稼働中です（${names}）。--session または --role で${actionLabel}を指定してください`);
  }
  return sessions.at(-1);
}

/** @param {{ project?: string, messageFile: string, note?: string, session?: string, role?: string }} opts */
export async function taskSendBack(deps, taskId, opts) {
  const file = isAbsolute(opts.messageFile) ? opts.messageFile : resolve(deps.cwd ?? process.cwd(), opts.messageFile);
  let message;
  try {
    message = (await (deps.readMessage ?? ((p) => readFile(p, "utf8")))(file)).trim();
  } catch (err) {
    throw usage(`--message-file を読めません: ${err.message}`);
  }
  if (!message || message.length > MAX_MESSAGE) throw usage(`--message-file は 1〜${MAX_MESSAGE} 文字にしてください`);
  const task = taskOf(await callCore(deps, ["task", "show", taskId, ...(opts.project ? ["--project", opts.project] : [])], "cos.task"));
  if (!task.project) throw usage("全体用タスク（--global）は Herdr App のタブに対応していません");
  const target = selectTargetSession(task, opts, "差し戻し先");
  const note = noteOf(message, opts.note);
  const update = (...args) => callCore(deps, ["task", "update", task.id, "--project", task.project, ...args], "cos.task");
  const out = (delivered, session, steps = []) => ({
    schema: RESULT_SCHEMA_SEND_BACK,
    ok: true,
    action: "task send-back",
    task: { id: task.id, project: task.project, status: "active" },
    delivered,
    session,
    note,
    steps,
  });

  if (target.running !== true) {
    // `cos task resume` makes it active and puts the file into the first prompt (kept in briefs/).
    const opened = await taskResume(deps, task.id, { project: task.project, role: target.role ?? "worker", promptFile: file });
    if (opened.worker !== "resumed" || !opened.session) {
      const err = new HerdrCosError("not_resumed", `${task.id} のワーカーの再開を確かめられません（差し戻しは記録していません）`, {
        exit: EXIT.conflict,
        hint: "タスクのタブを見て、ワーカーが動いていればもう一度 send-back を実行してください",
      });
      err.steps = opened.steps;
      throw err;
    }
    await update("--note", note);
    return out("resumed", opened.session, opened.steps);
  }

  const terminal = target.host_env?.HC_TERMINAL_ID;
  if (!terminal) {
    throw new HerdrCosError("not_in_window", `ワーカー ${target.id} は Herdr App の端末で動いていないため送れません`, { exit: EXIT.conflict });
  }
  if (terminal === deps.env?.HC_TERMINAL_ID) throw usage("自分自身の端末には差し戻せません");
  // Active first: the worker may respond before a later write would land.
  await update(...(task.status === "active" ? [] : ["--status", "active"]), "--note", note);
  try {
    // Pure message only: never inject COS update commands or boilerplate into the worker.
    await deps.hcSend(terminal, message);
  } catch (err) {
    const restored = task.status === "waiting" && (await update("--status", "waiting", "--note", task.progress?.note ?? "差し戻しを送れなかった").then(() => true, () => false));
    throw new HerdrCosError("send_failed", `ワーカー ${target.id}（端末 ${terminal}）へ送れたか確かめられません: ${err.message}${restored ? "（状態は waiting に戻しました）" : ""}`, {
      hint: `hc read ${terminal} で届いていないのを確かめてから再実行してください`,
    });
  }
  return out("sent", target.id);
}

export function sendBackSummary(r) {
  return `${r.task.id}: ${r.delivered === "sent" ? `ワーカー ${r.session} に差し戻しました` : `止まっていたワーカーを ${r.session} として再開し、差し戻しを渡しました`}\n  記録: ${r.note}`;
}
