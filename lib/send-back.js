/**
 * `herdr-cos task send-back <task> --message-file <file> [--note <要点>]`: returns
 * a task to its lead. A running lead gets the message in its terminal; a stopped
 * one is resumed with it. The task is active again before this returns, so
 * `task wait` waits for the next report.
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

/** @param {{ project?: string, messageFile: string, note?: string }} opts */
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
  const leads = (Array.isArray(task.sessions) ? task.sessions : []).filter((s) => s?.role === "lead");
  if (leads.length === 0) throw usage(`タスク ${task.id} のリードはまだ起動していません`, `herdr-cos task open ${task.id} --project ${task.project}`);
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

  const lead = leads.find((s) => s.running === true);
  if (!lead) {
    // `cos task resume` makes it active and puts the file into the first prompt (kept in briefs/).
    const opened = await taskResume(deps, task.id, { project: task.project, promptFile: file });
    if (opened.lead !== "resumed" || !opened.session) {
      const err = new HerdrCosError("not_resumed", `${task.id} のリードの再開を確かめられません（差し戻しは記録していません）`, {
        exit: EXIT.conflict,
        hint: "タスクのタブを見て、リードが動いていればもう一度 send-back を実行してください",
      });
      err.steps = opened.steps;
      throw err;
    }
    await update("--note", note);
    return out("resumed", opened.session, opened.steps);
  }

  const terminal = lead.host_env?.HC_TERMINAL_ID;
  if (!terminal) {
    throw new HerdrCosError("not_in_window", `リード ${lead.id} は Herdr App の端末で動いていないため送れません`, { exit: EXIT.conflict });
  }
  if (terminal === deps.env?.HC_TERMINAL_ID) throw usage("リード自身からは差し戻せません");
  // Active first: the lead may report again before a later write would land.
  await update(...(task.status === "active" ? [] : ["--status", "active"]), "--note", note);
  const text = `オーケストレーターからの差し戻し（タスク ${task.id}）。\n\n${message}\n\n直したら、次の番号の報告を書いて cos task update --status waiting --report <報告のパス> で知らせる。`;
  try {
    await deps.hcSend(terminal, text);
  } catch (err) {
    const restored = task.status === "waiting" && (await update("--status", "waiting", "--note", task.progress?.note ?? "差し戻しを送れなかった").then(() => true, () => false));
    throw new HerdrCosError("send_failed", `リード ${lead.id}（端末 ${terminal}）へ送れたか確かめられません: ${err.message}${restored ? "（状態は waiting に戻しました）" : ""}`, {
      hint: `hc read ${terminal} で届いていないのを確かめてから再実行してください`,
    });
  }
  return out("sent", lead.id);
}

export function sendBackSummary(r) {
  return `${r.task.id}: ${r.delivered === "sent" ? `リード ${r.session} に差し戻しました` : `止まっていたリードを ${r.session} として再開し、差し戻しを渡しました`}\n  記録: ${r.note}`;
}
