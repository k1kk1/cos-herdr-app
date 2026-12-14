// COS dialog for Herdr App: open or make a COS project (space + orchestrator
// tab) or task (tab + worker), resume one or clean one up. Every operation runs
// bin/herdr-cos; this view only collects the names and shows the outcome.
//
// With props { role: "watch" } the same Mod is the watcher instead: a floating
// block that draws nothing and records a task as done when its tab is closed by
// hand (see mod-watch.js and the README for how to place it).

import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import {
  appHome,
  checking,
  closeOverlay,
  exec,
  focused,
  home,
  machines,
  notify,
  panes,
  props,
  readTextFile,
  spaces,
  theme,
  writeTextFile,
} from "herdr";
import {
  MOD_NAME,
  OPERATIONS,
  RESUMABLE_ARGS,
  RESUME_MODES,
  approvalOf,
  buildCliArgs,
  fieldsFor,
  guessProjectSlug,
  hasResumeMode,
  resumableRows,
  runCli,
  successNotice,
} from "./mod-logic.js";
import {
  BEAT_MS,
  SETTLE_MS,
  TRY_ARGS,
  TRY_MS,
  WATCH_FILE,
  WATCH_MS,
  beatText,
  closedTabs,
  readTabs,
  tabClosedArgs,
} from "./mod-watch.js";

const LAST_OP_KEY = "herdr-cos.lastOp";
const FIELD_ORDER = ["name", "project", "title"];
/** The 続きから／新しい会話で choice, as a stop of the Tab key after the fields. */
const MODE = "mode";

function cli(args) {
  const binPath = `${appHome().replace(/\/+$/, "")}/mods/${MOD_NAME}/bin/herdr-cos`;
  return runCli({ exec, homeDir: home(), binPath, args });
}

const live = () => ({ spaces: spaces(), panes: panes(), machines: machines() });

export default class Cos extends View {
  init(initial, cx) {
    this.watching = (initial ?? props())?.role === "watch";
    this.tabs = null;
    this.cli = null; // how the watcher's last herdr-cos went
    this.beatAt = -Infinity;
    this.triedAt = -Infinity;
    if (!this.watching) this.initDialog(cx);
    // Not from render: Herdr App does not render while its window is hidden, but timers run.
    else if (!checking()) cx.timer.every(WATCH_MS, (cx) => this.watch(cx));
  }

  render(cx) {
    return this.watching ? div() : this.renderDialog(cx);
  }

  /** Compares the window's spaces, tabs and panes with the last reading. */
  watch(cx) {
    const now = live();
    const before = this.tabs;
    this.tabs = readTabs(now, before);
    for (const tab of closedTabs(before, now)) {
      const alone = new Map([[tab.id, tab]]);
      cx.timer.after(SETTLE_MS, (cx) => {
        if (closedTabs(alone, live()).length === 0) return; // the whole space went, or the layout did
        cx.spawn(async () => {
          const res = await this.runWatched(tabClosedArgs(tab));
          if (!res.ok) {
            notify({ title: `タブ ${tab.name}`, body: `完了を記録できませんでした\n${res.error}`, level: "warning" });
          } else if (res.result.recorded) {
            notify({
              title: `タスク ${res.result.task.id}`,
              body: "タブを閉じたので完了と記録しました（COS のダイアログから再開できます）",
              level: "info",
              timeout: 6000,
            });
          }
        });
      });
    }
    const at = Date.now();
    if (at - this.triedAt >= TRY_MS) {
      this.triedAt = at;
      cx.spawn(() => this.runWatched(TRY_ARGS));
    }
    if (at - this.beatAt >= BEAT_MS) {
      this.beatAt = at;
      cx.spawn(() => this.beat());
    }
  }

  /** Runs herdr-cos for the watcher and leaves how it went where `herdr-cos setup` looks. */
  async runWatched(args) {
    const res = await cli(args);
    this.cli = { ok: res.ok, at: new Date().toISOString(), error: res.ok ? null : res.error };
    await this.beat();
    return res;
  }

  async beat() {
    const path = `${appHome().replace(/\/+$/, "")}/${WATCH_FILE}`;
    try {
      await writeTextFile(path, beatText({ at: new Date(), reading: this.tabs !== null, cli: this.cli }), await readTextFile(path));
    } catch {} // another copy wrote first, or there is no cos/ yet: the next beat tries again
  }

  initDialog(cx) {
    this.handle = cx.focus_handle();
    this.approval = null;
    this.resumable = null;
    this.busy = false;
    this.error = null;
    this.opIndex = 0;
    this.fresh = false;
    this.inputs = {
      name: InputState.new({ placeholder: "" }),
      project: InputState.new({ placeholder: "" }),
      title: InputState.new({ placeholder: "" }),
    };
    for (const key of FIELD_ORDER) {
      this.inputs[key].on("submit", (_e, cx) => this.submit(cx));
      this.inputs[key].on("change", (_e, cx) => {
        if (this.error) {
          this.error = null;
          cx.notify();
        }
      });
    }

    // The shown space's project, if it is a COS project folder.
    const f = focused();
    const space = (spaces() ?? []).find((s) => s.id === f?.space) ?? null;
    const slug = guessProjectSlug(space?.folder) ?? guessProjectSlug(f?.cwd);
    if (slug) this.inputs.project.set_value(slug);

    if (checking()) return;
    this.loadResumable(cx);
    try {
      const last = localStorage.getItem(LAST_OP_KEY);
      const i = OPERATIONS.findIndex((o) => o.id === last);
      if (i >= 0) this.opIndex = i;
    } catch {}
    this.focusField("name");
    cx.timer.after(200, () => {
      if (!checking()) this.focusField("name");
    });
  }

  loadResumable(cx) {
    cx.spawn(async (cx) => {
      const res = await cli(RESUMABLE_ARGS);
      this.resumable = res.ok ? res.result : { tasks: [] };
      cx.notify();
    });
  }

  op() {
    return OPERATIONS[this.opIndex];
  }

  visibleFields() {
    const labels = fieldsFor(this.op().id);
    return FIELD_ORDER.filter((k) => labels[k]);
  }

  /** Where the Tab key stops, in order. */
  stops() {
    return hasResumeMode(this.op().id) ? [...this.visibleFields(), MODE] : this.visibleFields();
  }

  focusField(key) {
    this.focusedField = key;
    if (key === MODE) this.handle.focus(); // keys come to the dialog
    else this.inputs[key]?.focus();
  }

  setFresh(fresh, cx) {
    this.fresh = fresh;
    this.focusField(MODE);
    cx.notify();
  }

  selectOp(index, cx) {
    this.opIndex = (index + OPERATIONS.length) % OPERATIONS.length;
    this.error = null;
    this.fresh = false;
    if (!this.stops().includes(this.focusedField)) this.focusField("name");
    cx.notify();
  }

  close() {
    const id = props()?.overlay;
    if (id && !checking()) closeOverlay(id);
  }

  submit(cx) {
    if (checking() || this.busy) return;
    const op = this.op();
    const built = buildCliArgs(op.id, {
      name: this.inputs.name.value(),
      project: this.inputs.project.value(),
      title: this.inputs.title.value(),
      fresh: this.fresh,
    });
    if (!built.ok) {
      this.error = built.error;
      cx.notify();
      return;
    }
    try {
      localStorage.setItem(LAST_OP_KEY, op.id);
    } catch {}
    this.execute(built.args, cx);
  }

  approve(cx) {
    if (checking() || this.busy || !this.approval) return;
    const { args } = this.approval;
    this.approval = null;
    this.execute(args, cx);
  }

  cancelApproval(cx) {
    this.approval = null;
    this.focusField("name");
    cx.notify();
  }

  execute(args, cx) {
    this.busy = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      const res = await cli(args);
      this.busy = false;
      const approval = res.ok ? approvalOf(res.result, args) : null;
      if (approval) {
        this.approval = approval;
        this.handle.focus(); // the fields are gone; keys come to the dialog
        cx.notify();
        return;
      }
      if (res.ok) {
        const n = successNotice(res.result);
        try {
          notify({ title: n.title, body: n.body, level: "success", timeout: 4000 });
        } catch {}
        this.close();
        return;
      }
      this.error = res.error;
      cx.notify();
    });
  }

  renderApproval(t) {
    const button = (id, label, bg, fg, onClick) =>
      h_flex()
        .id(id)
        .h(30)
        .px(14)
        .items_center()
        .rounded(6)
        .border_1()
        .border_color(t.input)
        .bg(bg)
        .text_color(fg)
        .cursor_pointer()
        .hover((s) => s.opacity(0.88))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click(onClick)
        .child(label);
    return v_flex()
      .id("herdr-cos-approval")
      .track_focus(this.handle)
      .size_full()
      .min_h(0)
      .p(14)
      .gap(12)
      .bg(t.popover)
      .text_size(12.5)
      .on_key_down((e, cx) => {
        // Not Enter: a second press of the one that asked must not approve.
        const k = String(e.key ?? "").toLowerCase();
        if (k === "y") this.approve(cx);
        else if (k === "n" || k === "escape") this.cancelApproval(cx);
        else return;
        cx.stop_propagation();
      })
      .child(div().text_size(13).font_semibold().text_color(t.foreground).child("片付けの確認"))
      .child(
        v_flex()
          .id("herdr-cos-approval-text")
          .flex_1()
          .min_h(0)
          .gap(4)
          .overflow_y_scrollbar()
          .text_color(t.foreground)
          .children(this.approval.question.split("\n").map((line) => div().child(line))),
      )
      .child(
        h_flex()
          .justify_end()
          .gap(8)
          .child(button("herdr-cos-no", "やめる（n）", t.raised, t.foreground, (_e, cx) => this.cancelApproval(cx)))
          .child(button("herdr-cos-yes", "片付ける（y）", t.solid, t.solid_foreground, (_e, cx) => this.approve(cx))),
      );
  }

  renderMode(t) {
    return h_flex()
      .flex_none()
      .gap(6)
      .children(
        RESUME_MODES.map((m) => {
          const selected = m.fresh === this.fresh;
          return h_flex()
            .id(`herdr-cos-mode-${m.fresh ? "new" : "continue"}`)
            .flex_1()
            .h(28)
            .items_center()
            .justify_center()
            .rounded(6)
            .border_1()
            .border_color(selected && this.focusedField === MODE ? t.accent : t.input)
            .text_size(12)
            .text_color(selected ? t.foreground : t.muted)
            .cursor_pointer()
            .when(selected, (el) => el.bg(t.selected))
            .when(!selected, (el) => el.hover((s) => s.bg(t.hover)))
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => this.setFresh(m.fresh, cx))
            .child(m.label);
        }),
      );
  }

  renderResumable(t) {
    const rows = resumableRows(this.resumable, this.inputs.project.value());
    const text = (s) => div().text_size(11).text_color(t.dim).child(s);
    return v_flex()
      .id("herdr-cos-resumable")
      .flex_1()
      .min_h(0)
      .gap(2)
      .overflow_y_scrollbar()
      .when(rows.length === 0, (el) => el.child(text(this.resumable ? "再開できるタスクはありません" : "読み込み中…")))
      .children(
        rows.map((r) =>
          h_flex()
            .id(`herdr-cos-resume-${r.project}-${r.id}`)
            .h(26)
            .flex_none()
            .px(9)
            .gap(8)
            .rounded(6)
            .items_center()
            .justify_between()
            .cursor_pointer()
            .hover((s) => s.bg(t.hover))
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => {
              this.inputs.name.set_value(r.id);
              this.inputs.project.set_value(r.project);
              this.focusField("name");
              cx.notify();
            })
            .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(r.title ? `${r.id} — ${r.title}` : r.id))
            .child(text(r.note)),
        ),
      );
  }

  renderDialog(_cx) {
    const t = theme();
    if (this.approval) return this.renderApproval(t);
    const op = this.op();
    const labels = fieldsFor(op.id);
    const stop = (_e, cx) => cx.stop_propagation();

    const field = (key) =>
      v_flex()
        .gap(3)
        .child(div().text_size(11).text_color(t.muted).child(labels[key]))
        .child(
          h_flex()
            .h(30)
            .px(8)
            .items_center()
            .rounded(6)
            .border_1()
            .border_color(this.focusedField === key ? t.accent : t.input)
            .bg(t.background)
            .on_mouse_down("left", (_e, cx) => {
              this.focusField(key);
              cx.notify();
            })
            .child(Input.new(this.inputs[key]).flex_1().h_full().text_size(12.5).text_color(t.foreground)),
        );

    return v_flex()
      .id("herdr-cos-dialog")
      .track_focus(this.handle)
      .size_full()
      .min_w(0)
      .min_h(0)
      .p(12)
      .gap(10)
      .bg(t.popover)
      .overflow_hidden()
      .on_key_down((e, cx) => {
        const k = String(e.key ?? "").toLowerCase();
        if (k === "escape") {
          this.close();
        } else if (k === "up") {
          this.selectOp(this.opIndex - 1, cx);
        } else if (k === "down") {
          this.selectOp(this.opIndex + 1, cx);
        } else if (k === "tab") {
          const fields = this.stops();
          const i = fields.indexOf(this.focusedField);
          const step = e.modifiers?.shift ? -1 : 1;
          this.focusField(fields[(i + step + fields.length) % fields.length]);
          cx.notify();
        } else if (this.focusedField === MODE && (k === "left" || k === "right" || k === "space")) {
          this.setFresh(!this.fresh, cx);
        } else if (this.focusedField === MODE && k === "enter") {
          this.submit(cx);
        } else {
          return;
        }
        cx.stop_propagation();
      })
      .child(
        h_flex()
          .items_center()
          .justify_between()
          .pb(6)
          .border_b_1()
          .border_color(t.border)
          .child(div().text_size(13).font_semibold().text_color(t.foreground).child("COS"))
          .child(
            div()
              .id("herdr-cos-close")
              .px(5)
              .py(1)
              .rounded(4)
              .text_size(10.5)
              .text_color(t.dim)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_mouse_down("left", stop)
              .on_click(() => this.close())
              .child("Esc"),
          ),
      )
      .child(
        v_flex()
          .gap(2)
          .children(
            OPERATIONS.map((o, i) => {
              const selected = i === this.opIndex;
              return h_flex()
                .id(`herdr-cos-op-${o.id}`)
                .h(28)
                .px(9)
                .gap(8)
                .rounded(6)
                .items_center()
                .justify_between()
                .cursor_pointer()
                .when(selected, (el) => el.bg(t.selected))
                .when(!selected, (el) => el.hover((s) => s.bg(t.hover)))
                .on_mouse_down("left", stop)
                .on_click((_e, cx) => this.selectOp(i, cx))
                .child(div().text_size(12.5).font_medium().text_color(t.foreground).child(o.label))
                .child(
                  div()
                    .text_size(10.5)
                    .text_color(t.dim)
                    .child(`herdr-cos ${o.group} ${o.verb}`),
                );
            }),
          ),
      )
      .children(this.visibleFields().map((k) => field(k)))
      .when(hasResumeMode(op.id), (el) => el.child(this.renderMode(t)))
      .when(Boolean(this.error), (el) =>
        el.child(
          div()
            .px(8)
            .py(6)
            .rounded(6)
            .bg(t.raised)
            .border_1()
            .border_color(t.border)
            .text_size(11.5)
            .text_color(t.foreground)
            .child(this.error ?? ""),
        ),
      )
      .child(op.id === "task-resume" ? this.renderResumable(t) : div().flex_1())
      .child(
        h_flex()
          .items_center()
          .justify_between()
          .pt(4)
          .border_t_1()
          .border_color(t.border)
          .text_size(10.5)
          .text_color(t.dim)
          .child(this.busy ? "実行中…" : hasResumeMode(op.id) ? "↑↓ 操作 · Tab 欄の移動 · ←→ 会話の選択 · Enter 実行" : "↑↓ 操作 · Tab 欄の移動 · Enter 実行")
          .child(
            h_flex()
              .gap(4)
              .items_center()
              .child(svg("mods/workspace-chrome/folder.svg").size(11).text_color(t.dim))
              .child("Esc 閉じる"),
          ),
      );
  }
}
