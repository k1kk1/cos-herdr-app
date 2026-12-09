# cos-herdr-app

COS（chief-of-staff の `cos`）と Herdr App をつなぐリポジトリです。COS のプロジェクトを Herdr App のスペース、タスクをタブとして開く連携層です。CLI `bin/herdr-cos`（Node）と、それを呼ぶ Mod でできています。プロジェクト・タスク・ロック・記録はコアの `cos` が持ち、ここではスペースとタブを探すか作り、その中で `cos` を起動するだけです。コアとの JSON 契約は [docs/cos-json-contract.md](docs/cos-json-contract.md) にあります。Herdr App での運用（画面との対応・命名・状態の分担・ルールの置き場所）は [docs/operation.md](docs/operation.md)、依頼ごとの動きの図解は [docs/guide.html](docs/guide.html) にあります。

動かすには chief-of-staff の `cos`（`cos project`・`cos task` を持つ版）と Herdr App（`herdr-app`）が必要です。COS 本体の仕様と開発は chief-of-staff、ほかの Herdr 用 Mod とプラグインは herdr-plugins にあります。

## 使い方

```sh
herdr-cos project open <slug>                 # スペース <slug> とタブ orchestrator（cos start --project <slug>）
herdr-cos project new <slug> [--root <path> | --clone <url>] [--name <名前>] [--memory]
herdr-cos task open <task> [--project <slug>] # タブ <task> で cos task start <task> --role lead
herdr-cos task new [<task>] --project <slug> [--title <題名>] [--repo <name>]... [--base <ref>] [--brief <file>]
herdr-cos task resume <task> [--project <slug>]  # 止まったリードを cos task resume で再開（稼働中なら選ぶだけ）
herdr-cos task done <task> [--project <slug>] [--note <文>]   # cos task done。タブは閉じずに示すだけ
herdr-cos worker start --role <役割> [--task <task>] [--project <slug>] [--agent <a> [--model <m>] [--effort <e>]]
                       [--prompt-file <file>] [--new] [--retry-of <sN>]
herdr-cos status [--project <slug>]           # タスクの進み具合とセッションをタブ・ペインと突き合わせて一覧
herdr-cos routing [--role <役割>]             # routing.toml の役割ごとの候補（agent・model・effort）
herdr-cos config check                        # routing.toml を検査（問題があれば終了コード 2）
herdr-cos --skill                             # 委任の手順 skill/SKILL.md と利用者の delegation.md
```

`--json` を付けると結果を 1 つの JSON で出します。オーケストレーターやリードは端末からこの CLI を使い、オーナーはコマンドパレットの「COS: プロジェクト・タスクを開く／作る…」から開くダイアログで 4 つの操作を選びます。

`cos` と `herdr-app` は PATH から探し、見つからなければ `~/.local/bin` を見ます。`HERDR_COS_CORE`・`HERDR_COS_HERDR_APP`・`HERDR_COS_HC` で差し替えられます。

## スペースとタブの決め方

| 場面 | 動き |
| --- | --- |
| プロジェクトのスペース | `folder` が作業場所 `~/COS/projects/<slug>` のローカルのスペースを選ぶ。名前を付け直したスペースもそのまま使い、名前は変えない |
| スペースがない | `space.new`（名前は slug。同じ名前のスペースが別の folder にあれば `<slug>-2` から空いている番号） |
| オーケストレーター稼働中 | 作らずに、コアのロックの pid を持つ端末（`hc get` の pid とその親プロセスで照合）があるタブを選ぶ。タブ名では判断しないので、停止した `orchestrator` と稼働中の `orchestrator-2` が並んでいても後者を選ぶ。見つからなければスペースだけ選び、タブは選ばない |
| オーケストレーター停止中 | タブ `orchestrator` を開く。停止した同名タブがあれば残して `orchestrator-2` から番号を付ける |
| リード稼働中 | コアの `lead.pid` を持つ端末のタブを（名前を変えたタブでも）選ぶ。見つからなければスペースだけ選び、同名のタブは選ばず新しくも作らない |
| リード停止中でタスク名のタブがある（`task open`） | そのタブを選ぶだけ |
| タブがない（`task open`） | `tab.new {space, name: <task>, folder, argv: cos task start … --role lead}` |
| `task resume` でリード稼働中 | `task open` と同じく、そのタブを選ぶだけ（コアは呼ばない） |
| `task resume` でリード停止中 | 先に `cos task resume <task> --role lead --print --json` でコアに確かめる。タスク名のタブがあればそれを選び、中のペインを `pane.split` で分割して `cos task resume <task> --project <slug> --role lead` を起動する。タブがなければ `tab.new` で同じ argv を起動する |
| タスク ID がすでにある | コアが終了コード 4 を返し、何も開かない（番号は付けない） |
| コアが失敗 | Herdr App には何もしない。コアの終了コードを返す |

pid の照合は全端末へ同時に `hc get` を送り、全体で 5 秒を上限にします。全体用タスク（`--global`）は扱いません。

`task resume` で会話を続けるかはコアが決めます。同じ役割の直前のセッションが同じエージェントで会話 ID を持っていればその会話を続け（claude `--resume`・pi `--session-id`・codex `codex resume`）、なければ進み具合のメモと `report.md` を最初の指示に入れて新しく起動します。会話 ID があってもエージェントの保存先に会話がなければ、新しい会話で起動して `warnings[]` に `conversation_missing` を出します。結果の `resume{from, conversation, agent}` にどちらになったかが出ます。

タスクのセッション（リード・ワーカー）は、作業フォルダより上にある作業場所の `AGENTS.md` などを読まずに起動します。外すのはコアの `cos task start|resume` で、連携層は何もしません（claude は `claudeMdExcludes`、pi は同梱の拡張、codex・antigravity は元から読まない）。タスクのセッションにも当てたい決まりは作業場所の `AGENTS.task.md` に置きます。

まだ作っていないもの：`--focus`（画面を切り替えずに開く）、止まったタブのシェルへ `hc send` で入れ直す動き、`herdr-cos setup`、`task clean` の連携。

## ワーカーのペインと状態の一覧

| 場面 | 動き |
| --- | --- |
| `worker start` の対象 | `--task`・`--project`、なければ `COS_TASK`・`COS_PROJECT`。親のセッションは `COS_SESSION`（同じタスクのときだけ `--parent` に渡す） |
| 分割するペイン | 呼び出し元のペイン（フォーカスに頼らない）。Herdr App のペインの環境には `HERDR_PANE_ID` がなく `HC_TERMINAL_ID` があるので、`herdr-app ls` の端末からペインとタブを引く（`HERDR_PANE_ID` があればそれを使う）。どちらもないときは `herdr_unavailable` で止める |
| 呼び出し元のペインがタスクのタブにない | タスク名のタブ（またはそのタスクのセッションのペインがあるタブ）でなければ `not_task_tab`（2）で止め、何も開かない（オーケストレーターのタブを分割しない） |
| 同じ役割のセッションが稼働中 | 新しく作らず、記録の `host_env` のペインがあるタブを `tab.select`・`pane.focus` で選ぶ |
| `--new` | 同じ役割が稼働中でも、番号付きの役割（`impl-2` から、タスクで使っていない番号）で新しく起動する。候補は `impl` の定義を使う |
| `--prompt-file <file>` | 最初の指示に足す内容。絶対パスにして `cos task start --prompt-file` へそのまま渡す |
| `--retry-of <sN>` | `routing.toml` で `sN` の次の候補を選び、`cos task start --retry-of <sN>` へそのまま渡す。`--role` を省くと `sN` の役割 |
| 起動の前 | `cos task start … --print --json` でコアに確かめ、失敗ならペインを作らずコアの終了コードを返す |
| 起動 | `pane.split {pane, direction: "right", argv}`。argv は `cos task start <task> --project <slug> --role <役割> --agent <a> [--model] [--effort] [--parent]` を `/bin/zsh -lic` で包んだもの（`tab.new` と同じ包み方。向きは実機では効かない） |
| ペインの名前 | `pane.rename` で `<役割>:<エージェント>`。同じタブに同名があれば `<役割>-2:<エージェント>`。`herdr-app ls` には `pane.rename` の名前が出ない（`name` は hc の端末名で、コロンを使えない）ので、同じ名前を端末のラベル `cos.pane` にも付け、`status` と名前の重なりの判定はそこから読む。`task resume` で起動したリードのペインも `lead:<エージェント>` と名付ける（止まった旧リードのペインは閉じない） |
| セッション ID | 最大 5 秒 `cos task show` を読み、新しいセッションを結果の `session` に入れる（間に合わなければ `null`） |
| `status` | `cos task list` の planned・active・waiting のタスク（legacy を除く）と、active・waiting の `cos task show` のセッションを、`host_env` の `HERDR_PANE_ID`（なければ `HC_TERMINAL_ID`）で `herdr-app ls` のペインと突き合わせる。Herdr App を読めなければ `host: null` でコアの記録だけ |
| `task done` | `cos task done` を呼び、リードのペインのタブ（なければタスク名のタブ）を示す。タブは閉じず、閉じるかはオーナーに確認する（結果の `close.step` が `tab.close`） |

## ワーカーのエージェントの決め方（routing.toml）

利用者の定義は `${HERDR_APP_HOME:-~/.config/herdr-app}/cos/routing.toml` に置きます。原本例は [config.example/routing.toml](config.example/routing.toml) で、写してから値を自分の端末に合わせます。読めるのは表・文字列・文字列の配列・整数だけです（外部パッケージを使わない限った読み込み）。

| 場面 | 動き |
| --- | --- |
| `--agent` を付けた | それを使う（`routing.toml` は読まない） |
| `--agent` なし | `[roles.<役割>]` の `candidates` を先頭から使う。`impl-2` のような番号付きの役割は `impl` の定義を使う |
| `differ_from` がある | そのタスクで `differ_from` の役割（番号付きを含む）のセッションが使ったエージェントの候補を飛ばす |
| `--retry-of <sN>` | 止まったセッション `sN` のエージェントより後ろの候補から、同じ再試行の連鎖（`retry_of` をたどる）で使っていないエージェントを選ぶ。役割を省くと `sN` の役割 |
| 連鎖が `[fallback] max_chain` に達した | `retry_limit`（4）で止まる |
| 候補が残っていない | `no_candidate`（4）で止まる |
| `routing.toml` がない | `--agent` を求めて `no_routing`（2）。`herdr-cos routing` は `source: null` の空の結果を返す |
| 知らない役割・ない呼称の参照など誤りがある | `unknown_role`・`config`（2）。全部の問題は `herdr-cos config check` で見る |

`config check` は、エージェントを `cos` が起動できるかを `cos start --global --agent <a> --print --json` でコアに 1 つずつ問い合わせます。コアに聞けないとき（`cos` がない・`config.toml` がないなど）は `claude`・`codex`・`pi`・`antigravity` の固定の一覧で判断し、結果の `agents[].checked_by` に `fixed_list` と出します。

## セットアップ

このリポジトリは `git clone` で手で取らず、`cos project new` で COS のプロジェクトとして clone と登録を同時に行います。手で clone すると COS Memory に登録されないまま Mod のリンク先になります。

1. 前提を確かめる。chief-of-staff の `cos` が入っていて、`cos --help` のコマンド一覧に `project` と `task` が出ること（出なければ chief-of-staff を更新する）。

   ```sh
   cos --help
   ```

2. clone と登録を `cos project new` で行う。作業場所 `~/COS/projects/cos-herdr-app/` を作り、`repos/cos-herdr-app` へ clone してルートにし、`--memory` で `~/.cos/memory.toml` に `[[projects]]` を追記します。

   ```sh
   cos project new cos-herdr-app --clone git@github.com:k1kk1/cos-herdr-app.git --memory
   ```

   すでに手で clone してある場合は、`~/COS/projects/cos-herdr-app/repos/cos-herdr-app` に置いたうえで `cos project new cos-herdr-app --root ~/COS/projects/cos-herdr-app/repos/cos-herdr-app --memory` で登録します。

3. Mod と CLI をリンクする。リンク先は手順 2 で clone したパスです。Mod は `mods/herdr-cos/bin/herdr-cos` を node で実行するので、Mod の名前は `herdr-cos` にしてください。

   ```sh
   ln -s ~/COS/projects/cos-herdr-app/repos/cos-herdr-app ~/.config/herdr-app/mods/herdr-cos
   ln -s ~/COS/projects/cos-herdr-app/repos/cos-herdr-app/bin/herdr-cos ~/.local/bin/herdr-cos   # 端末から使う場合
   ```

4. Mod を検査する。

   ```sh
   herdr-app check ~/.config/herdr-app/mods/herdr-cos
   ```

5. `cos status` を実行し、一覧に `cos-herdr-app` が出て、末尾の「足りないもの」が「なし」であることを確かめる。

   ```sh
   cos status
   ```

6. 使うエージェントごとに通常セッションの入口フックと cos-memory MCP の状態を確かめる（`<agent>` は `claude`・`codex`・`pi`）。未設定なら `cos hook install <agent>` で入れます。

   ```sh
   cos hook status <agent>
   ```

## 開発

```sh
node --test tests
herdr-app check .
```

テストはコアと Herdr App を置き換えて確かめます。`tests/fakes.mjs` が関数として、`tests/stubs/cos`・`tests/stubs/herdr-app` が実行ファイルとして代わりを務めます。
