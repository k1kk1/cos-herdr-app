# cos-herdr-app

AI エージェントに頼んだ仕事を、[Herdr App](https://herdr.dev) の画面で進めるための連携ツールです。[chief-of-staff](https://github.com/k1kk1/chief-of-staff) の `cos` が管理するプロジェクトを Herdr App のスペース、タスクをタブ、手伝うエージェントをタブの中のペインとして開きます。

- プロジェクトを開くと、依頼を受けて割り振るエージェント（オーケストレーター）が起動します。
- オーケストレーターがタスクを作ると、新しいタブでそのタスクの担当（リード）が起動し、必要に応じてワーカーを増やします。
- 止まったエージェントは、前の会話の続きからでも、新しい会話でも起動し直せます。

端末で使う CLI `herdr-cos` と、コマンドパレットから開くダイアログ（Herdr App の Mod）が入っています。

## 必要なもの

- [Herdr App](https://herdr.dev)（`herdr-app` と `hc`）を入れた Mac
- [chief-of-staff](https://github.com/k1kk1/chief-of-staff) の `cos`（`~/.cos/config.toml` と `~/.cos/memory.toml` まで設定したもの）
- `cos` が起動できるエージェントの CLI を 1 つ以上：Claude Code・Codex・Pi・Antigravity
- Node.js と Git

## 導入

Herdr App を開いた状態で、次の 2 つを実行します。

```sh
cos project new cos-herdr-app --clone https://github.com/k1kk1/cos-herdr-app.git --memory
~/COS/projects/cos-herdr-app/repos/cos-herdr-app/bin/herdr-cos setup
```

1 つ目が clone と COS への登録、2 つ目が残りの準備です。`setup` は足りないものだけを作り、残ったことを `→` の手順で示します。そろったら `herdr-cos project open <slug>` でプロジェクトを開けます。`setup` が確かめるものと変えないものは[セットアップの詳細](#セットアップの詳細)にあります。

## 文書

- [docs/guide.html](docs/guide.html)：依頼ごとの動きの図解（clone してブラウザで開く）
- [docs/operation.md](docs/operation.md)：画面との対応・命名・状態の分担・ルールの置き場所
- [docs/cos-json-contract.md](docs/cos-json-contract.md)：`cos` との JSON 契約

プロジェクト・タスク・ロック・記録は `cos` が持ち、このリポジトリはスペースとタブを探すか作って、その中で `cos` を起動します。

## 使い方

```sh
herdr-cos setup [--check] [--memory]          # この Mac で使えるようにする（何度実行してもよい）
herdr-cos project open <slug>                 # スペース <slug> とタブ orchestrator（cos start --project <slug>）
herdr-cos project resume <slug> [--new]         # 止まったオーケストレーターを前の会話の続きから（--new は新しい会話で）起動
herdr-cos project new <slug> [--root <path> | --clone <url>] [--name <名前>] [--memory]
herdr-cos task open <task> [--project <slug>] # タブ <task> で cos task start <task> --role lead
herdr-cos task new [<task>] --project <slug> [--title <題名>] [--repo <name>]... [--base <ref>] [--brief <file>]
herdr-cos task resume <task> [--project <slug>] [--new]  # 止まったリードを続きから（--new は新しい会話で）再開。完了・片付け後も同じ
herdr-cos task retry <task> [--project <slug>]   # 上限などで止まったリードを [roles.lead] の次の候補に替える
herdr-cos task wait [<task>...] [--project <slug>] [--timeout <秒>]   # 確認待ち・リードの終了や中断・入力待ちになるまで待つ
herdr-cos task send-back <task> --message-file <file> [--note <要点>] [--project <slug>]   # 足りない点をリードに戻す
herdr-cos task done <task> [--project <slug>] [--note <文>]   # cos task done。タブは閉じずに示すだけ
herdr-cos task done <task> --close            # 作業中のものがなければタブを閉じてから完了を記録
herdr-cos task clean <task> [--project <slug>] [--yes] [--keep-branch] [--force]   # 確認してタブを閉じ、worktree と取り込み済みブランチを消す
herdr-cos task resumable [--project <slug>]   # 再開できるタスクの一覧（手で閉じて完了になったものが先頭）
herdr-cos worker start --role <役割> [--task <task>] [--project <slug>] [--agent <a> [--model <m>] [--effort <e>]]
                       [--prompt-file <file>] [--new] [--retry-of <sN>]
herdr-cos worker close <sN> | --role <役割> [--task <task>] [--project <slug>]   # 結果を受け取り終えたワーカーのペインを閉じる
herdr-cos status [--project <slug>]           # タスクの進み具合とセッションをタブ・ペインと突き合わせて一覧
herdr-cos routing [--role <役割>]             # routing.toml の役割ごとの候補（agent・model・effort）
herdr-cos config check                        # routing.toml を検査（問題があれば終了コード 2）
herdr-cos --skill [--role <役割>]             # 役割ごとの手順（skill/）と利用者の delegation.md
```

`--json` を付けると結果を 1 つの JSON で出します。オーケストレーターやリードは端末からこの CLI を使い、オーナーはコマンドパレットの「COS: プロジェクト・タスクを開く／作る／再開する／片付ける…」から開くダイアログで 7 つの操作（プロジェクトを開く・作る、オーケストレーターを再開する、タスクを開く・作る・再開する・片付ける）を選びます。2 つの再開では「続きから」か「新しい会話で」を選びます（クリックか、Tab で移って ←→）。タスクの再開では、再開できるタスクが一覧に出ます。片付けでは、消すものと閉じるタブを示して確認します（`y` か「片付ける」で実行）。

`cos` と `herdr-app` は PATH から探し、見つからなければ `~/.local/bin` を見ます。`HERDR_COS_CORE`・`HERDR_COS_HERDR_APP`・`HERDR_COS_HC` で差し替えられます。

## スペースとタブの決め方

| 場面 | 動き |
| --- | --- |
| プロジェクトのスペース | `folder` が作業場所 `~/COS/projects/<slug>` のローカルのスペースを選ぶ。名前を付け直したスペースもそのまま使い、名前は変えない |
| スペースがない | `space.new`（名前は slug。同じ名前のスペースが別の folder にあれば `<slug>-2` から空いている番号） |
| オーケストレーター稼働中 | 作らずに、コアのロックの pid を持つ端末（`hc get` の pid とその親プロセスで照合）があるタブを選ぶ。タブ名では判断しない。見つからなければスペースだけ選び、タブは選ばない |
| オーケストレーター停止中 | 残っているタブ（前にオーケストレーターを起動したペインのあるタブ。なければ名前が `orchestrator` のタブ）の中で `pane.split` して起動する。古いシェルには何も打ち込まないので、入力途中の文字と混ざらない。稼働を最大 15 秒確かめてから、止まった古いペインを閉じる。確かめられなければ古いペインを残して `not_started`（4）。タブがなければ `orchestrator` を作る |
| 閉じる古いペイン | `herdr-cos` がオーケストレーターを起動した端末で、いまはシェルだけのもの。利用者が開いたペインと、プログラムが動いているペインは閉じない |
| `project open`・`project resume --new` | 新しい会話で起動する（`cos start`） |
| `project resume` | 先に `cos start --resume --print --json` でコアに確かめ、前の会話の続きから起動する。会話がなければ新しい会話になり、理由を `hint` に出す |
| `resume --new` で稼働中 | 止めずにそのタブを選び、先に終わらせるよう `hint` で伝える（リードも同じ） |
| リード稼働中 | コアの `lead.pid` を持つ端末のタブを（名前を変えたタブでも）選ぶ。見つからなければスペースだけ選び、同名のタブは選ばず新しくも作らない |
| リード停止中でタスク名のタブがある（`task open`） | そのタブを選ぶだけ |
| タブがない（`task open`） | `tab.new {space, name: <task>, folder, argv: cos task start … --role lead}` |
| `task resume` でリード稼働中 | `task open` と同じく、そのタブを選ぶだけ（コアは呼ばない） |
| `task resume` でリード停止中 | 先に `cos task resume <task> --role lead --print --json` でコアに確かめる。タスク名のタブがあればそれを選び、中のペインを `pane.split` で分割して `cos task resume <task> --project <slug> --role lead` を起動する。タブがなければ `tab.new` で同じ argv を起動する |
| `task retry` | リードが `working` なら何もしない（`working` 4。状態が分からなければ `state_unknown` 4）。次の候補を選び、コアに `--print` で確かめてから、残っているリードのペインを閉じ、止まるのを最大 10 秒待つ。同じタブの中で `pane.split` し、`cos task resume <task> --role lead --agent <次> --retry-of <前>` をログインシェルを通して起動して `lead:<エージェント>` と名付ける。タブにリードのペインしかなければ、閉じてもタブが残るように、起動まで仮のシェルを置く。既に終わっているリードのペインは閉じない |
| タスク ID がすでにある | コアが終了コード 4 を返し、何も開かない（番号は付けない） |
| コアが失敗 | Herdr App には何もしない。コアの終了コードを返す |

pid の照合は全端末へ同時に `hc get` を送り、全体で 5 秒を上限にします。全体用タスク（`--global`）は扱いません。

### 起動し直し

| | 同じ会話で | 新しい会話で |
| --- | --- | --- |
| オーケストレーター | `herdr-cos project resume <slug>` | `herdr-cos project resume <slug> --new` |
| タスク | `herdr-cos task resume <task>` | `herdr-cos task resume <task> --new` |

`task resume` で会話を続けるかはコアが決めます。同じ役割の直前のセッションが同じエージェントで会話 ID を持っていればその会話を続け（claude `--resume`・pi `--session-id`・codex `codex resume`）、なければ最初の依頼・前の報告・進み具合のメモを最初の指示に入れて新しい会話で起動します。`--new` を付けると、会話があっても同じエージェントの新しい会話で始めます。完了（`done`）・片付け（`cleaned`）のあとでも `active` に戻して再開し、片付け後はコアが同じ場所に worktree を作り直します。会話 ID があってもエージェントの保存先に会話がなければ、新しい会話で起動して `warnings[]` に `conversation_missing` を出します。結果の `resume{from, conversation, status, worktrees, agent}` に、どちらになったかと作り直す worktree が出ます。

タスクのセッション（リード・ワーカー）は、作業フォルダより上にある作業場所の `AGENTS.md` などを読まずに起動します。外すのはコアの `cos task start|resume` で、連携層は何もしません（claude は `claudeMdExcludes`、pi は同梱の拡張、codex・antigravity は元から読まない）。タスクのセッションにも当てたい決まりは作業場所の `AGENTS.task.md` に置きます。

## 最初の指示に入れる手順

`herdr-cos` が新しく起動するリード（`task new`・`task open`）には、役割の手順 [skill/lead.md](skill/lead.md) の本文を最初の指示に入れます。リードの再開（`task resume`・止まったリードへの `task send-back`・`task retry`）には手順を足さず、コアの短い再開の指示と、明示した `--prompt-file`（差し戻しの本文など）だけを渡します。再開が新しい会話になるとき（`--new`・`task retry` でエージェントが替わる・会話が見つからない）だけ、「作業を始める前に `herdr-cos --skill --role lead` で手順と承認ルールを確認する。」の 1 行（[skill/lead-resume.md](skill/lead-resume.md)）が末尾に入ります。`cos task resume --guide-file-on-new` で渡し、新しい会話かどうかは実際に起動するときにコアが決めるので、同じ会話を続けるときは入りません。利用者の `${HERDR_APP_HOME:-~/.config/herdr-app}/cos/delegation.md` があれば、そのあとに続けます。ワーカー（`worker start`、`--retry-of` を含む）の最初の指示はコアが作る担当の依頼中心の短いもので、`herdr-cos` は何も足しません（`--guide-file` を付けません）。手順 [skill/worker.md](skill/worker.md) は `herdr-cos --skill`（ワーカーの端末では `COS_ROLE` から役割が決まる）で読めます。渡すのは `cos task start|resume --guide-file` で、`herdr-cos` を通さない起動（Orca・素の端末）には入りません。

オーケストレーター（`cos start --project <slug>`）の新規起動・再開には手順を入れません。最初の指示はコアが作る役割・担当範囲・今回の状態だけで、[skill/orchestrator.md](skill/orchestrator.md) は `~/COS/AGENTS.md` の「Herdr App での委任」の節（`setup` が置く）に従って、必要なときに `herdr-cos --skill --role orchestrator` で読みます。`herdr-cos --skill --role <役割>` はどの役割の手順も `delegation.md` 付きで表示します（`--role` を省くと `COS_ROLE`、なければオーケストレーター）。

手順に書くのは、完了の条件との照合・差し戻し・ワーカーを使うかのような判断だけです。二重起動、作業中は閉じない、未マージのブランチは消さない、タスクのタブ以外を分割しない、といったことはコマンドが守ります。

## 待つ・閉じる・片付ける

| 場面 | 動き |
| --- | --- |
| `task wait` | 3 秒ごとに `cos task show` とペインの状態を読み、どれかのタスクが次のどれかになったら戻る：`waiting`（確認待ち）・`lead_stopped`（リードが終わった）・`lead_interrupted`（リードが中断した）・`lead_blocked`（リードが入力待ち、hc の `blocked`）・`tab_closed`（タブが手で閉じられて完了）・`finished`（それ以外の完了・中止・片付け済み）。既にそうならすぐ戻る。時間切れは `timed_out: true`（終了コード 0）。`<task>` を省くと、呼んだ時点で `active`・`waiting` のタスクすべて。待っている間に起きた中断は、手で閉じた記録が間に合うよう 15 秒続いてから返す |
| `task send-back` | リードが動いていれば、タスクを `active` に戻して要点を `events` に残してから、リードの端末へ `hc send` で送る（送れなければ `waiting` に戻して `send_failed`（1））。止まっていれば `cos task resume --prompt-file` で再開して渡し、新しいセッションが記録されるのを最大 15 秒待つ。戻ったときには `active` なので、続けて `task wait` で待てる。要点は `--note`、なければファイルの 1 行目 |
| 閉じる対象 | プロジェクトのスペースにあるタスクのタブ（タブ名がタスク ID か、中の端末がこのタスクの `cos task start\|resume` で起動したもの）と、コアが稼働中とするセッションのペインだけ。`orchestrator` という名前のタブと、オーケストレーターのロックの pid がある端末のタブは、どの場合も対象にしない |
| 対象の中に `working` のペインがある | 何も閉じず、何も記録せずに `working`（4）で止め、`sessions[]` にどれかを返す |
| 稼働中のセッションのペインが状態を出していない | 作業中かもしれないので、何も閉じずに `state_unknown`（4）で止め、`sessions[]` と、手が空いているのを確かめて CLI を終わらせる方法（`hint`）を返す。CLI が終わってシェルだけになっていれば閉じる |
| 実行しているペイン自身が対象 | `own_pane`（2）で止める（閉じると自分も終わるため） |
| `task done --close` | タブを閉じ、全セッションのロックが外れるのを最大 10 秒待ってから `cos task done`。外れなければ記録せずに `still_running`（4）。稼働中のセッションのペインがこの画面になければ、何も閉じずに `not_in_window`（4）。タブがなければ記録だけする。worktree とブランチは残す |
| `worker close` | そのセッションのペインを閉じる。リードは対象外（2）。終わったワーカーが残したシェルは、タスクのタブにあるときだけ閉じる。ペインがもうなければ `closed: false`（0） |
| `task clean` | `cos task clean --json` の計画に `blocked_by` があれば理由を出して `blocked`（4）。なければ確認し、タブを閉じてから `cos task clean --yes`。端末では `[y/N]` を尋ね、端末でないところと `--json` では `--yes` がなければ計画と確認の文だけを返す（`state: "planned"`）。タブを閉じたあとでコアが失敗したら、そのエラーと閉じたタブ（`steps`）を返す |
| スペースの最後のタブを閉じる | Herdr App がスペースも閉じる |

### 手で閉じたタブ

Mod の見張り（`herdr-cos setup` がレイアウトに置く）は、タスクのタブが手で閉じられたら完了と記録します（`cos task done --closed-by tab`）。確認は出さず、作業中でも記録し、通知だけを出します。`status` には「手で閉じて完了」と出て、`task resume` かダイアログの「タスクを再開する」で同じ会話に戻れます。

| 起きたこと | 記録 |
| --- | --- |
| タスクのタブだけが消え、スペースは残っている | 完了（`closed_by: tab`） |
| `task done --close`・`task clean`・`worker close` が閉じた | 見張りは何も記録しない（閉じる前に端末ごとの印を `${HERDR_APP_HOME:-~/.config/herdr-app}/cos/closing/` に置く。1 日で消える） |
| リードの CLI だけが終わった・落ちた（`cos` は残っている） | 見張りは記録しない。`cos` が終了（`session-end` と終了コード）を記録し、タスクの状態は変わらない。中断とは出ず、`task wait` は `lead_stopped` を返す |
| リードの CLI が `cos` ごと終わった・ペインだけ閉じた（タブは残っている） | 記録しない（中断） |
| スペースごと消えた（最後のタブを閉じたときを含む）・Herdr App の終了・再起動・hc の停止・見張りが動いていない間 | 記録しない（中断） |

見張りは、1 秒ごとにタブの一覧を前の一覧と比べ（ウィンドウが隠れていても動く）、2 秒後にもスペースが残っているかを確かめてから `herdr-cos task tab-closed` を呼びます。判定に使うのは、そのタスクのいちばん新しいリードの端末（`task.json` の `host_env.HC_TERMINAL_ID`）だけです。それが消えたタブの中にあり、閉じられて終わっていて（`hc get` の `reason: killed`）、コマンドが閉じた印がないときに完了とします。タブ名とワーカーの端末は見ません。ほかに登録したマシンがつながらなくても、この Mac のタブは判定します。

見張りは 30 秒ごとに `${HERDR_APP_HOME:-~/.config/herdr-app}/cos/watch.json` へ、最後に動いた時刻（`at`）・タブの一覧を読めているか（`reading`）・`herdr-cos` を実行できたか（`cli`。起動時と 30 分ごとに読み取りだけのコマンドで試す）を残します。`herdr-cos setup --check` はこれを見て、置いてあるのに動いていない見張りを知らせます。

Mod は node を、PATH、mise・Homebrew・Volta・asdf の決まった場所、`.zshrc` まで読んだシェル（`zsh -lic`）の順に探します。

## ワーカーのペインと状態の一覧

| 場面 | 動き |
| --- | --- |
| `worker start` の対象 | `--task`・`--project`、なければ `COS_TASK`・`COS_PROJECT`。親のセッションは `COS_SESSION`（同じタスクのときだけ `--parent` に渡す） |
| 分割するペイン | 呼び出し元のペイン（フォーカスに頼らない）。ペインの環境変数 `HC_TERMINAL_ID` の端末を `herdr-app ls` で引き、ペインとタブを決める。`HC_TERMINAL_ID` がないときは `herdr_unavailable` で止める |
| 呼び出し元のペインがタスクのタブにない | タスク名のタブ（またはそのタスクのセッションのペインがあるタブ）でなければ `not_task_tab`（2）で止め、何も開かない（オーケストレーターのタブを分割しない） |
| 同じ役割のセッションが稼働中 | 新しく作らず、記録の `host_env` のペインがあるタブを `tab.select`・`pane.focus` で選ぶ |
| `--new` | 同じ役割が稼働中でも、番号付きの役割（`impl-2` から、タスクで使っていない番号）で新しく起動する。候補は `impl` の定義を使う |
| `--prompt-file <file>` | ワーカーの担当の依頼。コアが最初の指示に入れ、`briefs/<セッション>-<役割>.md` に控える。絶対パスにして `cos task start --prompt-file` へそのまま渡す |
| `--retry-of <sN>` | `routing.toml` で `sN` の次の候補を選び、`cos task start --retry-of <sN>` へそのまま渡す。`--role` を省くと `sN` の役割 |
| 起動の前 | `cos task start … --print --json` でコアに確かめ、失敗ならペインを作らずコアの終了コードを返す |
| 起動 | `pane.split {pane, direction: "right", argv}`。argv は `cos task start <task> --project <slug> --role <役割> --agent <a> [--model] [--effort] [--parent]` を `/bin/zsh -lic` で包んだもの（`tab.new` と同じ包み方。向きは実機では効かない） |
| ペインの名前 | `pane.rename` で `<役割>:<エージェント>`。同じタブに同名があれば `<役割>-2:<エージェント>`。`herdr-app ls` には `pane.rename` の名前が出ない（`name` は hc の端末名で、コロンを使えない）ので、同じ名前を端末のラベル `cos.pane` にも付け、`status` と名前の重なりの判定はそこから読む。`task resume` で起動したリードのペインも `lead:<エージェント>` と名付ける（止まった旧リードのペインは閉じない） |
| セッション ID | 最大 5 秒 `cos task show` を読み、新しいセッションを結果の `session` に入れる（間に合わなければ `null`） |
| `status` | `cos task list` の planned・active・waiting のタスクと、active・waiting の `cos task show` のセッションを、`host_env` の `HC_TERMINAL_ID` で `herdr-app ls` のペインと突き合わせる。Herdr App を読めなければ `host: null` でコアの記録だけ。リードが中断していれば「中断（再開できます）」、手で閉じて完了になったタスクは片付けるまで「手で閉じて完了」と出す |
| `task done` | `cos task done` を呼び、リードのペインのタブ（なければタスク名のタブ）を示す。タブは閉じず、閉じるかはオーナーに確認する（結果の `close.step` が `tab.close`）。閉じるところまで任せるなら `--close` |

## エージェントの決め方（routing.toml）

利用者の定義は `${HERDR_APP_HOME:-~/.config/herdr-app}/cos/routing.toml` に置きます。原本例は [config.example/routing.toml](config.example/routing.toml) で、写してから値を自分の端末に合わせます。読めるのは表・文字列・文字列の配列・整数だけです（外部パッケージを使わない限った読み込み）。

新しいリード（`task new`・`task open`）は `[roles.lead]` の先頭の候補で起動します。`routing.toml` か `[roles.lead]` がなければ `cos` の既定のエージェントです。再開（`task resume`）のエージェントはコアが前のセッションから決めます。`task retry` は、止まったリードに下の表の `--retry-of` と同じ決め方を当てて次の候補を選びます。候補が残っていない・上限に達したときは、前のリードを残したまま止まります。別のエージェントは会話を続けられないので、コアが進み具合のメモと前の報告を最初の指示に入れます。ワーカー（`worker start`）は次のとおりです。

| 場面 | 動き |
| --- | --- |
| `--agent` を付けた | それを使う（`routing.toml` は読まない） |
| `--agent` なし | `[roles.<役割>]` の `candidates` を先頭から使う。`impl-2` のような番号付きの役割は `impl` の定義を使う |
| `differ_from` がある | そのタスクで `differ_from` の役割（番号付きを含む）のセッションが使ったエージェントの候補を飛ばす。`--retry-of` で置き換えられ、報告を残していないセッション（信頼の確認や上限で始められなかったもの）は数えない |
| `--retry-of <sN>` | 止まったセッション `sN` のエージェントより後ろの候補から、同じ再試行の連鎖（`retry_of` をたどる）で使っていないエージェントを選ぶ。役割を省くと `sN` の役割 |
| 連鎖が `[fallback] max_chain` に達した | `retry_limit`（4）で止まる |
| 候補が残っていない | `no_candidate`（4）で止まる |
| `routing.toml` がない | `--agent` を求めて `no_routing`（2）。`herdr-cos routing` は `source: null` の空の結果を返す |
| 知らない役割・ない呼称の参照など誤りがある | `unknown_role`・`config`（2）。全部の問題は `herdr-cos config check` で見る |

`config check` は、エージェントを `cos` が起動できるかを `cos start --global --agent <a> --print --json` でコアに 1 つずつ問い合わせます。コアに聞けないとき（`cos` がない・`config.toml` がないなど）は、そのエラーを返して止まります。

## セットアップの詳細

`herdr-cos setup` は何度実行しても構いません。更新（`git pull`）のあとにも実行すると、ルールの節が最新になります。

| 確かめること | 足りないとき | 変えないもの |
| --- | --- | --- |
| `cos` が動くか | 示すだけ。ここで止まり、以降は何も書かない | — |
| このリポジトリが COS のプロジェクトの `repos/` にあり、登録済みか | `repos/` にあって未登録なら `cos project new <slug> --root …`（`--memory` を付けたときだけ COS Memory にも登録）。ほかの場所にあれば示すだけで、以降は何も書かない | clone の場所 |
| 既定のエージェント（`cos start --global --print`） | 示すだけ | `~/.cos/config.toml` |
| Mod のリンク `~/.config/herdr-app/mods/herdr-cos` と CLI のリンク `~/.local/bin/herdr-cos` | 作る | 別の場所を指すリンクと、リンクでないもの（付け替えのコマンドを示す） |
| Mod の検査（`herdr-app check`） | 失敗の内容を示す | — |
| `~/.config/herdr-app/cos/routing.toml` | [config.example/routing.toml](config.example/routing.toml) を写す。候補にあるエージェントの CLI がこの Mac になければ知らせる | 既にあるファイル |
| 手で閉じたタブの見張り（表示中のレイアウト） | いちばん外側の `floating` に、何も描かないブロックを 1 つ足す。同梱のレイアウト（`main` など）は起動のたびに戻るので、写し `<名前>-cos` を作って切り替え、そこに足す | 形が想定と違うレイアウト（足す内容を示す） |
| 見張りの動き（Herdr App が開いているとき） | 動いていない・`herdr-cos` を実行できないなら、最後の時刻か理由と、読み直し方（`touch -h`）を示すだけ | — |
| `~/COS/AGENTS.md` の「Herdr App での委任」の節 | 目印 `<!-- herdr-cos:start -->`〜`<!-- herdr-cos:end -->` の間だけを書く。ファイルがなければ `cos` に雛形を作らせてから足す | 目印の外の文章。目印が 1 組でなければ何も書かない |
| 記憶の入口（`cos hook status`。CLI が入っている claude・codex・pi） | `cos hook install <agent>` を示すだけ | 個人設定 |

- `herdr-cos setup --check` は何も変えずに結果だけを出します。
- 書き換える前のレイアウトと `AGENTS.md` は `~/.config/herdr-app/cos/backups/` に控えます。
- 終了コード：0 そろっている・2 足りないものがある・4 別の場所を指すリンクなど人が決めるもの・1 実行時の失敗。
- `HERDR_APP_HOME`・`COS_WORKSPACE` を設定していれば、その場所を使います。
- レイアウトを別のものに切り替えて使うときは、切り替えてから `setup` をもう一度実行します。写しのレイアウトには Herdr App の更新が入らないので、元に戻すなら `herdr-app do layout.switch '{"name":"main"}'` を実行します（見張りは止まり、手で閉じたタブは中断になります）。

委任の節を `~/COS/AGENTS.md` に置くのは、全体用のオーケストレーターはこれを作業場所の `AGENTS.md` として、プロジェクト用は製品ルール `AGENTS.project.md` が示す共通の個別ルール（`../../AGENTS.md`）として読むためです。`cos start` の最初の指示はこの節を読む指示を含みません。リードとワーカーには読み込まれません。

## 開発

```sh
node --test tests
herdr-app check .
```

テストはコアと Herdr App を置き換えて確かめます。`tests/fakes.mjs` が関数として、`tests/stubs/cos`・`tests/stubs/herdr-app` が実行ファイルとして代わりを務めます。

## ライセンス

[MIT](LICENSE)
