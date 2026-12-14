# COS コアとの JSON 契約（herdr-cos が読むもの）

cos-herdr-app の CLI `herdr-cos` は、chief-of-staff の `cos` が `--json` で返す 1 つの JSON オブジェクトだけを使います。コアの内部モジュールは読みません。契約の正本は chief-of-staff の [`docs/orchestrator/cos-project-task-design.md`](https://github.com/k1kk1/chief-of-staff/blob/main/docs/orchestrator/cos-project-task-design.md) の 4 章「JSON 契約」（4.3 節 `task.json`）です。ここには herdr-cos が実際に頼っている部分だけを書きます。

## 呼ぶコマンド

| herdr-cos | 呼ぶコア | 期待する schema |
| --- | --- | --- |
| `setup` | `cos project list --json` → `cos start --global --print --json` → `cos hook status <agent>`（`installed=yes`・`mcp=yes`） 未登録・`--memory`・`AGENTS.md` がないときだけ `cos project new <slug> [--root] [--memory] --json` | `cos.project-list/1`・`cos.launch-plan/1`・`cos.project/1` |
| `project new <slug>` | `cos project new <slug> [--name] [--root \| --clone] [--memory] --json` | `cos.project/1` |
| `project open <slug>` | `cos project show <slug> --json`（止まったタブで起動したときは 稼働するまで繰り返す） | `cos.project/1` |
| `project resume <slug> [--new]` | `cos project show <slug> --json` → 停止中だけ `cos start --project <slug> [--resume] --print --json` → 起動後に `cos project show` を稼働するまで | `cos.project/1` → `cos.launch-plan/1` → `cos.project/1` |
| `task new [<task>]` | `cos task new <task> [--project] [--title] [--repo]… [--base] [--branch] [--no-worktree] [--brief] --json` → `cos project show <slug> --json` | `cos.task/1` → `cos.project/1` |
| `task open <task>` | `cos task show <task> [--project] --json` → `cos project show <slug> --json` | `cos.task/1` → `cos.project/1` |
| `task resume <task> [--role <役割>] [--new]` | `cos task show <task> [--project] --json` → `cos project show <slug> --json` → 対象ワーカー停止中だけ `cos task resume <task> --project --role <役割> [--new] --print --json` | `cos.task/1` → `cos.project/1` → `cos.launch-plan/1` |
| `task retry <task> [--session <sN> \| --role <役割>]` | `cos task show` → `cos project show` → `cos task resume <task> --project --role <役割> --agent [--model] [--effort] --retry-of --print --json` → （前のワーカーのペインを閉じる） → `cos task show` を止まるまで → `task resume` と同じ呼び出しに `--agent`・`--retry-of` を足す | `cos.task/1`・`cos.project/1`・`cos.launch-plan/1` |
| `task wait [<task>...]` | `<task>` がなければ `cos task list [--project] --json` → 各タスクの `cos task show <task> [--project] --json` を繰り返す | `cos.task-list/1` → `cos.task/1` |
| `task send-back <task> [--session <sN> \| --role <役割>]` | `cos task show` → ワーカー稼働中：`cos task update <task> --project [--status active] --note --json`（送れなければ `--status waiting` に戻す） 停止中：`task resume` と同じ呼び出しに `--prompt-file` を足し そのあと `cos task update --note` | `cos.task/1`・`cos.project/1`・`cos.launch-plan/1` |
| `task done <task>` | `cos task done <task> [--project] [--note] --json` | `cos.task/1` |
| `task done <task> --close` | `cos task show` → `cos project show` → （タブを閉じる） → `cos task show` を全セッションが止まるまで → `cos task done <task> --project [--note] --json` | `cos.task/1`・`cos.project/1` |
| `task clean <task>` | `cos task clean <task> [--project] [--keep-branch] [--force] --json` → `cos project show` → （確認 → タブを閉じる） → `cos task clean <task> --project … --yes --json` | `cos.clean-plan/1` → `cos.project/1` → `cos.clean-plan/1` |
| `task resumable` | `cos task list [--project] --json` | `cos.task-list/1` |
| `task tab-closed`（Mod の見張りだけが呼ぶ） | `cos task list --project --json` → `cos task show` → `cos task done <task> --project --closed-by tab --json` | `cos.task-list/1` → `cos.task/1` |
| `worker close` | `cos task show <task> --project --json` → `cos project show` → （ペインを閉じる） → `cos task show` を止まるまで | `cos.task/1`・`cos.project/1` |
| `worker start [--role <役割>]` | `cos task show <task> --project --json` → `cos project show <slug> --json` → `cos task start <task> --project --role <役割> --agent [--model] [--effort] [--parent] [--retry-of] [--prompt-file] --print --json` → 起動後に `cos task show` | `cos.task/1` → `cos.project/1` → `cos.launch-plan/1` → `cos.task/1` |
| `status` | `cos task list [--project] --json` → active・waiting の各タスクの `cos task show <task> --project --json` | `cos.task-list/1` → `cos.task/1` |
| `config check` | エージェントごとに `cos start --global --agent <a> --print --json` | `cos.launch-plan/1`（起動できる）か `cos.error/1` の `unsupported_agent`（起動できない） |

タブの中で起動するのは `cos start --project <slug> [--resume]`（オーケストレーター）と `cos task start <task> --project <slug> --role <役割> [--agent <a>] [--model] [--effort]`（既定の役割は `worker`、`routing.toml` の `[roles.<役割>]` があれば先頭の候補を付ける）、再開では `cos task resume <task> --project <slug> --role <役割>` です。`worker start` はタスクのタブのペイン分割（タブがなければ `tab.new`・スペースがなければ `space.new`）の中で `cos task start <task> --project <slug> --role <役割> --agent <a> [--parent <COS_SESSION>]` を起動します。ワーカーの新規起動・再開・再試行のいずれにも `--guide-file` や `--guide-file-on-new` は付けません（ワーカーへ COS の手順は注入せず、依頼本文のみを渡します）。オーケストレーターの `cos start` にも手順を付けず、`~/COS/AGENTS.md` の委任の節から `herdr-cos --skill --role orchestrator` で読みます。

## 読み方

- `schema` は `<名前>/<数字>`。名前ごとに対応する数字（いまはすべて 1）と違えば止まります（終了コード 1・`error.code: "schema"`）。
- `ok:false`・`cos.error/1`・終了コードが 0 以外のどれかなら失敗とし、Herdr App には何もしません。コアの `error.code`・`message`・`hint` と終了コード（2・3・4 など）をそのまま返します。
- プロジェクトは `reply.project` から `slug`・`workspace`（絶対パス）・`orchestrator.running`・`orchestrator.pid` を読みます。オーケストレーター稼働中のタブは `pid`（ロックを持つ `cos` のプロセス）を `hc get <端末> --json` の `pid`・`foreground.pid` と、`ps` で辿った親プロセスで突き合わせて決めます。
- タスクは `reply.task` から `id`・`scope`・`project`・`status`・`title`・`progress`・`report`・`sessions[]` を読みます。稼働中のタスクのタブは `sessions[]`（`running: true`）の `host_env.HC_TERMINAL_ID` を Herdr App のタブの端末一覧と突き合わせて決めます。
- `config check` は `cos.launch-plan/1` の中身を読みません。成功なら起動できる、`error.code: "unsupported_agent"` なら起動できないとします。それ以外の失敗（`cos` がない・設定がないなど）は、そのエラーを返して止まります。
- ワーカーの候補選び（`worker start`・`task retry`）はタスクの `sessions[]` から `id`・`role`・`agent`・`model`・`retry_of`・`report` を読みます。`differ_from` は同じ役割（`impl-2` のような番号付きを含む）のセッションの `agent`（別のセッションの `retry_of` に出ていて `report` がないものは除く）、`--retry-of` は `retry_of` をたどった連鎖の長さと使ったエージェントに使います。
- `worker start` と `status` はタスクの `sessions[]` から `id`・`role`・`agent`・`model`・`parent`・`running`・`interrupted`・`started_at`・`ended_at`・`host_env.HC_TERMINAL_ID` を読みます。同じ役割で `running: true` のセッションがあれば新しく起動しません（`--new` を除く）。ペインとの突き合わせは `host_env.HC_TERMINAL_ID` だけで行います。
- `worker start` は `cos.launch-plan/1` の中身を読みません。成功なら起動してよいとし、失敗ならタブ・ペインを作りません。`--new` の番号付きの役割は `sessions[].role` で使われていない番号から決めます。
- `project resume` は `cos.launch-plan/1` の `resume.conversation`・`record.agent` と、`warnings[]` の `conversation_missing` の `hint` を読みます。失敗ならタブもペインも作りません。`--new` は `--resume` を付けずに起動します。
- 止まったオーケストレーターのペインかどうかは、端末の起動時の argv（`start --project <slug>`）と `ps` で判断し、コアには聞きません。
- `task resume` は `cos.launch-plan/1` の `resume.from`・`resume.conversation`・`resume.status`・`resume.worktrees[].path`・`record.agent`・`record.role` を読みます。失敗ならタブもペインも作りません。ルールの除外（`rules`）と会話の再開はコアが起動の中で行い、連携層は argv に足しません。
- `status` は `cos.task-list/1` の `tasks[]` から `id`・`project`・`title`・`status`・`progress{done,total,note}`・`running_sessions`・`interrupted`・`closed_by` を読みます。`task resumable` は `updated_at` も読み、`running_sessions === 0` のタスクを並べ替えて返します。
- `task wait` は `cos.task/1` の `closed_by` と、タスクの `status`・`progress.note`・`report`、各セッションの `id`・`role`・`agent`・`running`・`interrupted`・`host_env.HC_TERMINAL_ID` を読み、Herdr App のペイン状態（`herdr-app ls` の `entry.status`。ウィンドウが読めないときは `hc get` の `status`）と合わせて返却を検知します。
- `task clean` は `cos.clean-plan/1` の `task`・`project`・`status`・`worktrees[]{path,dirty,unmerged_commits,content_merged,action}`・`branches[]{repo,branch,action}`・`blocked_by[]{kind,repo,session,role,status}` を読みます。`blocked_by` が空でないか、配列でなければ何もしません。消してよいかはコアが決め、`--yes` のときにコアがもう一度判定します。
- `task retry` は、`cos task resume` に前と違う `--agent` を渡すと、コアが新しい会話で起動し、`progress.note` と前の報告のパスを最初の指示に入れることに頼ります。
- `task resume`・`task retry`・`task send-back` は起動後に `cos task show` を最大 15 秒読み、新しく起動した対象役割の `running: true` セッションを結果の `session` に入れます（間に合わなければ `null`）。
- 見張りの `task tab-closed` は、閉じたタブの端末群に一致する全ワーカーセッションの `host_env.HC_TERMINAL_ID`・`started_at`・`running` を読み、コマンドで閉じた印がなく、稼働中の全セッションが止まり、対象の未印端末がすべて `reason: killed` のときに完了を記録します。
- 閉じるコマンドは `sessions[]` の `running` だけで止まったかを判断します。
- `setup` は `cos.project-list/1` の `projects[]` から `slug`・`workspace`・`memory_id` を読みます。`cos hook status` だけは JSON でなく文字列を見ます。

## herdr-cos の出力

`--json` のとき stdout に 1 つの JSON を出します。

| schema | 中身 |
| --- | --- |
| `herdr-cos.project/1` | `action` `project{slug,workspace}` `core{schema,created}` `space{id,name,folder,created}` `tab{id,name,created}` `orchestrator`（`started`・`resumed`・`running`・`running_elsewhere`・`running_unlocated`） `project resume` のときだけ `resume{conversation,agent}`（起動しなかったときは `null`）と `hint`（新しい会話になった理由・稼働中の `--new` の案内 なければ `null`） `steps[]`（実行した `herdr-app do`） |
| `herdr-cos.task/1` | `action`（`task new`・`task open`・`task resume`・`task retry`） `task{id,project,status,title}` `project` `core` `space` `tab` `worker`（`started`・`resumed`・`replaced`・`running`・`stopped`・`running_elsewhere`・`running_unlocated`） `task retry` のときだけ `retry{from,from_agent,agent,model,effort,skipped}` `task resume`・`task retry` のときだけ `resume{from,conversation,status,worktrees[],agent}`（対象ワーカー稼働中で起動しなかったときは `null`）と `session`・`hint`（稼働中の `--new` の案内） `steps[]` |
| `herdr-cos.worker/1` | `action` `task{id,project}` `role` `worker`（`started`・`running`） `choice{agent,model,effort,source,candidates,skipped}`（`source`：`flag`・`routing`・`retry`・`running`） `placement{method,tab,pane,terminal,name}`（`method`：`pane.split`・`tab.new`・`space.new`・`existing` 稼働中のペインが見つからなければ `null`） `session` `no_response`（起動したがエージェントがまだ状態を返していない ペインを読めなければ `null`） `steps[]` |
| `herdr-cos.status/1` | `project` `tasks[{id,project,title,status,progress,running_sessions,interrupted,closed_by,tab{id,name},sessions[{id,role,agent,parent,running,interrupted,started_at,ended_at,no_response,live{terminal,pane,name,state}}]}]` `host`（`herdr-app`・読めなければ `null`） |
| `herdr-cos.task-done/1` | `task{id,project,status}` `tab{id,name,space}` `close{closed:false,ask,step{command:"tab.close",args}}`（タブが見つからなければ `tab`・`close` は `null`） `--close` のときは `close{closed}`・`steps[]` |
| `herdr-cos.task-wait/1` | `timed_out` `tasks[{id,project,status,event,session{id,role,agent,terminal},note,report}]`（戻る理由になったもの `event`：`worker_idle`・`worker_blocked`・`worker_error`・`worker_stopped`・`worker_interrupted`・`waiting`・`tab_closed`・`finished`） `pending[{id,project,status}]` `host`（`herdr-app`・`hc`・`null`） |
| `herdr-cos.send-back/1` | `task{id,project,status}` `delivered`（`sent`・`resumed`） `session`（渡したワーカー） `note`（`events` に残した要点） `steps[]` |
| `herdr-cos.task-clean/1` | `state`（`planned`・`declined`・`cleaned`・`already_cleaned`） `task{id,project,status}` `tab` `plan{worktrees,branches}` `question`（確認の文 `planned`・`declined` のときだけ） `steps[]` |
| `herdr-cos.worker-close/1` | `task{id,project}` `session{id,role,agent}` `closed` `pane` `steps[]` |
| `herdr-cos.resumable/1` | `project` `tasks[{id,project,title,status,closed_by,interrupted,updated_at}]`（再開の候補の順） |
| `herdr-cos.tab-closed/1` | `recorded` `reason`（記録しなかった理由：`closed_by_command`・`no_task`・`session_running`・`not_closed_by_hand`） `task{id,project}` |
| `herdr-cos.routing/1` | `source`（routing.toml の絶対パス ないとき `null`） `roles{<役割>:{candidates[{alias,agent,model,effort}],differ_from}}` `fallback{max_chain}` |
| `herdr-cos.config-check/1` | `ok` `source` `problems[{where,message}]` `agents[{agent,known}]` 問題があれば `exit: 2` routing.toml がないときは `source: null`・`expected`・`hint` |
| `herdr-cos.setup/1` | `ok` `check_only` `repo` `steps[{name,state,detail,hint}]`（`name`：`cos`・`project`・`agent_config`・`herdr_app`・`mod_link`・`cli_link`・`herdr_app_check`・`routing`・`layout`・`watcher`・`rules`・`hooks` `state`：`ok`・`fixed`・`missing`・`conflict`・`failed`・`skipped`） `exit`（`conflict` 4・`failed` 1・`missing` 2） |
| `herdr-cos.error/1` | `error{code,message,hint}` `exit` `core`（コアのエラーをそのまま） `sessions[]`（`working`・`state_unknown`・`still_running`・`not_in_window` のとき） `steps[]`（失敗までに実行したもの） |
