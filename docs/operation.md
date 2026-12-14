# Herdr App での COS 利用

> **位置づけ**：Herdr App（`herdr-app`・`hc`）で `cos` を使うときの構成と手順

**Herdr App の画面操作は cos-herdr-app の連携層 `herdr-cos` が行い プロジェクト・タスク・起動・記録は chief-of-staff の `cos`（コア）が行う**

- 連携層はコアの `cos ... --json` と終了コードだけを使い コアの内部を import しない
- コアは Herdr App を知らず 問い合わせない
- 生きているセッションの状態（working・idle・done・blocked・error など）は Herdr App（`hc`）が持ち タスクの状態と起動記録はコアの `task.json` が持つ
- オーケストレーターとワーカーの 2 層モデル：ワーカーには COS の手順を注入せず、オーケストレーターが依頼の送信・完了待ち・返却の確認・`cos task` 記録を担う
- コマンドの動作と JSON 契約の正本：chief-of-staff の [`cos project`・`cos task` 基本設計](https://github.com/k1kk1/chief-of-staff/blob/main/docs/orchestrator/cos-project-task-design.md) 連携層が頼る項目の控えは [cos-json-contract.md](cos-json-contract.md)
- 依頼ごとのコマンド・ルール・画面・フォルダの変化の図解：[cos と Herdr App 連携](guide.html)（仕様を更新したら同じ変更で更新する）

## 用語

| 用語 | 意味 |
| --- | --- |
| Herdr App | デスクトップアプリ `herdr-app` と端末を保持する `hc`（herdr-core）の組み合わせ |
| スペース | Herdr App の作業単位 |
| hc 端末 | `hc` が保持する端末 `t7` のような ID・親子関係・ラベルを持つ |
| オーケストレーター | プロジェクトのスペースで依頼を整理し、タスクの作成・ワーカーへの委任・結果回収・`cos task` 記録を行うエージェント |
| ワーカー | タスクのタブ内で作業するエージェント（既定の役割は `worker`。複数起動する場合もすべて対等なワーカーとして扱う） |
| 連携層 | cos-herdr-app の CLI `herdr-cos` と Mod（Mod 名も `herdr-cos`） |

## セットアップ

**clone と COS への登録は `cos project new` 残りは `herdr-cos setup` を 1 回** 確かめる項目と変えないものは [README のセットアップの詳細](../README.md#セットアップの詳細)

1. 前提：chief-of-staff の `cos`・Herdr App・Node が入っていて Herdr App を開いている
2. `cos project new cos-herdr-app --clone https://github.com/k1kk1/cos-herdr-app.git --memory`
3. `~/COS/projects/cos-herdr-app/repos/cos-herdr-app/bin/herdr-cos setup`
4. `→` で示された手順（`cos hook install <agent>` など）を行い もう一度 `herdr-cos setup`

- そろうもの：Mod と CLI のリンク・`routing.toml`・手で閉じたタブの見張り・`~/COS/AGENTS.md` の「Herdr App での委任」の節
- `herdr-cos setup --check`：何も変えずに確かめる 見張りは置いてあるかに加えて 動いているか・`herdr-cos` を実行できるかも見る

## 画面との対応

| COS | Herdr App | 作り方 | 中で動くもの |
| --- | --- | --- | --- |
| プロジェクト | スペース（`folder` = `~/COS/projects/<slug>`） | `herdr-app do space.new` | — |
| オーケストレーター | スペースの先頭タブ | `space.new` の `tab`・`argv` 止まったあとは同じタブの `pane.split` | `cos start --project <slug>`（続きからは `--resume`） |
| タスク（初回ワーカー） | スペース内のタブ | `herdr-app do tab.new {space, name, folder, argv}` | `cos task start <task> --role worker`（再開は `cos task resume <task> --role <役割>`） |
| 追加ワーカー | タスクのタブ内の分割ペイン（タブが無ければ `tab.new`） | `herdr-app do pane.split {pane: <タスクのタブのペイン>, direction: "right", argv}` | `cos task start <task> --role <役割> --agent <a> [--prompt-file <file>]` |

- タブとペインの `argv` は常に `cos` コマンドにする（ロック・作業フォルダ・記録・ルールの除外をコアが担う）
- ペインの作業フォルダはコアが決める（`pane.split` に `folder` 引数がないため `cos task start` が移る）
- `pane.split` は argv をそのまま実行するので 連携層が `/bin/zsh -lic '"$@"; exec "$0" -li'` で包む（`tab.new` と同じ包み方 ログインシェルの PATH がないとフックが動かない） 向きの指定は実機では効かず Herdr App のレイアウトが決める
- ワーカーは hc の親子にはならないので `hc wait --children` は使えない 待ち合わせは `herdr-cos task wait` を使い 戻ったら `hc read <端末>` で応答を読み `herdr-cos status` と成果物で確かめる 起動から 1 分たっても `no_response: true`（起動したがまだ応答がない）なら `hc read <端末>` で画面を読む 信頼や hook の確認は自動で承認しない 連絡は `herdr-cos task send-back` または端末を指定した `hc send` で行う

### 命名

| 対象 | 名前 | 例 |
| --- | --- | --- |
| スペース | プロジェクトの slug | `chief-of-staff` |
| オーケストレーターのタブ | `orchestrator` | `orchestrator` |
| タスクのタブ | タスク ID | `herdr-commands-20261209` |
| ペイン | `<役割>:<エージェント>` | `worker:claude`・`impl:codex`・`review:claude` |
| hc 端末の名前 | 付けない（`a-z 0-9 - _` だけでコロンを使えないため） 代わりにラベル `cos.pane=<役割>:<エージェント>` を付ける（`herdr-app ls` に `pane.rename` の名前が出ないため `status` はラベルから読む） | `cos.pane=impl:codex` |

名前が重なったとき

- スペース：同じ名前で `folder` も同じなら既存を選ぶ `folder` が違えば `<slug>-2` から空いている番号を付けて作る
- タスク ID：`tasks/<task>/` が既にあればコアが終了コード 4 を返し 連携層は自動で番号を付けない
- タスクのタブ：同じスペースに同名タブがあれば既存を選ぶ
- ペイン：同じタブで同じ `<役割>:<エージェント>` が稼働中なら `<役割>-2:<エージェント>` の形で番号を付ける 終了済みのペインは残す
- 判定はオーケストレーターのロック pid とセッションの `host_env.HC_TERMINAL_ID` で行い 名前は表示用に限る
- 利用者が付け直した名前は上書きしない（作成時に 1 回だけ付ける）

## 連携層のコマンド

各コマンドは「コアを呼ぶ → Herdr App を操作する → 結果を JSON で返す」の順で動く

| コマンド | 呼ぶコア | Herdr App での操作 |
| --- | --- | --- |
| `herdr-cos setup` | `cos project list --json`・`cos start --global --print --json`・`cos hook status` 未登録か `AGENTS.md` がないときだけ `cos project new --json` | `herdr-app check`・`status` 同梱のレイアウトのときだけ `layout.clone` |
| `herdr-cos project new <slug>` | `cos project new --json` | `project open` と同じ |
| `herdr-cos project open <slug>` | `cos project show --json` | スペースを `folder` で探し なければ作る 稼働中のオーケストレーターがいなければ 残っているタブの中（なければ新しいタブ）で `cos start --project <slug>` |
| `herdr-cos project resume <slug> [--new]` | `cos project show --json` → `cos start --project <slug> [--resume] --print --json` | 稼働中ならそのタブを選ぶだけ 止まっていれば残っているタブの `pane.split`（なければ `tab.new`）で `cos start --resume`（`--new` は `--resume` なし） 稼働を確かめて古いペインを `pane.close` |
| `herdr-cos task new <task>` | `cos task new --json` | `task open` と同じ |
| `herdr-cos task open <task>` | `cos task show --json` | プロジェクトのスペースにタブを作りワーカーを起動 同名タブ・稼働中のワーカーがあれば選ぶだけ |
| `herdr-cos task resume <task> [--role <役割>] [--new]` | `cos task show --json` → `cos task resume --role <役割> [--new] --print --json` | 対象ワーカーが稼働中ならそのタブを選ぶだけ 止まっていればタスクのタブ（あれば中のペインを分割 なければ `tab.new`）で `cos task resume <task> --role <役割>` |
| `herdr-cos task retry <task> [--session <sN> \| --role <役割>]` | `cos task show --json` → `cos task resume --role <役割> --agent <次> --retry-of <前> --print --json` | 対象ワーカーが作業中なら何もしない 残っているペインを `pane.close` し 同じタブの `pane.split` で次の候補を起動 ペイン名は `<役割>:<エージェント>` |
| `herdr-cos task wait [<task>...]` | `cos task show --json` を繰り返す | `herdr-app ls`（読めなければ `hc get`）を読むだけ ワーカーのターン完了（`idle`・`done`）・入力待ち（`blocked`）・エラー（`error`）・終了や中断・確認待ち・完了で戻る |
| `herdr-cos task send-back <task> --message-file <file>` | `cos task show --json` → `cos task update --status active --note` 止まっていれば `cos task resume --prompt-file` | 動いているワーカーの端末へ純粋な本文だけを `hc send` 止まっていれば `task resume` と同じ |
| `herdr-cos worker start [--role <役割>]` | `cos task show --json` → `cos project show --json` → `cos task start --print --json` | タスクのタブ内を `pane.split` で分割（タブが無ければ `tab.new` / `space.new`）し `cos task start --role <役割> --agent <a>` を起動 ペイン名は `<役割>:<エージェント>` オーケストレーターのタブからも実行できる 同じ役割が稼働中ならそのペインを選ぶだけ（`--new` で `impl-2` などとして並べる） |
| `herdr-cos worker close <sN> \| --role <役割>` | `cos task show --json` | そのワーカーのペインを `pane.close` 作業中なら閉じない |
| `herdr-cos status` | `cos task list --json`・`cos task show --json` | `herdr-app ls` を読み セッションの `host_env` のペインと突き合わせる |
| `herdr-cos task done <task>` | `cos task done --json` | タスクのタブを示すだけ（閉じるかはオーナーに確認する 自動で閉じない） |
| `herdr-cos task done <task> --close` | `cos task show --json` → `cos task done --json` | 作業中のものがなければタスクのタブを `tab.close` し 全セッションが止まってから完了を記録する |
| `herdr-cos task clean <task>` | `cos task clean --json` → `cos task clean --yes --json` | 計画で止まれば何もしない 確認 → タスクのタブを `tab.close` → コアが worktree と取り込み済みのブランチを消す |
| `herdr-cos routing`・`config check`・`--skill` | `config check` だけ `cos start --global --agent <a> --print --json` | なし（`routing.toml` とオーケストレーターの手順を読む） |

- コアが失敗したら連携層は何も開かない
- 連携層はコアの判断（ロック・競合・削除可否）を上書きしない
- 閉じるのはタスクのタブと 稼働中と記録されたセッションのペインだけ オーケストレーターのタブ・ほかのタスクのタブ・手で開いたタブには触れない
- ワーカーの起動・再開・再試行には `--guide-file` や `--guide-file-on-new` を付けない（COS 非干渉）。オーケストレーターには `~/COS/AGENTS.md` の委任の節から `herdr-cos --skill --role orchestrator` で手順を読ませる
- Mod はコマンドパレットに操作を並べ 中では `herdr-cos` を呼ぶ
- オーケストレーターも同じ `herdr-cos` を端末から呼ぶ（Herdr App の外では使えない）

## 一日の流れ

1. プロジェクトを開く：パレットまたは `herdr-cos project open <slug>` でスペースとタブ `orchestrator` が開く
2. タスクを作る：オーケストレーターが `herdr-cos task new <task> --brief brief.md` を実行し タブ `<task>` でワーカーが worktree で起動する（追加の役割が必要ならオーケストレーターが `herdr-cos worker start --role review --task <task> --project <slug> --prompt-file <file>` を実行し 同じタスクのタブにペインを並べる）
3. 待って受け取る：オーケストレーターが `herdr-cos task wait <task>` で待ち `worker_idle` などで戻ったら `hc read <端末>` で応答を読み `brief.md` の完了条件を成果物で照らし合わせる
4. 記録・差し戻し：必要に応じて応答や確認結果を `reports/` に保存して `cos task update --session <sN> --note … --report …` で記録する 足りなければ `herdr-cos task send-back <task> --message-file <file>` でワーカーに戻し もう一度待つ 個別に終わったワーカーは `herdr-cos worker close <sN>` で閉じられる
5. 完了する：`herdr-cos task done <task> --close` でタブを閉じて `done` を記録する
6. 片付ける：取り込みが済んだら `herdr-cos task clean <task>` で計画を確かめ 承認して worktree とブランチを消す
7. 再開する：`herdr-cos task resume <task>` で同じエージェントの直前の会話を続ける（中断・完了・片付けのあとのどれでも 会話 ID がないときと `--new` では 作業フォルダ・これまでの依頼のパス・前の報告のパス・進み具合のメモを渡して新しい会話で始める） オーケストレーターは `herdr-cos project resume <slug>`

### 依頼と報告のファイル

| ファイル | 書く人 | 読む人 |
| --- | --- | --- |
| `brief.md` | オーケストレーター（`task new --brief`） 1 回だけ | ワーカー（`--prompt-file` がない初回起動で本文が最初の指示に入る） |
| `briefs/<セッション>-<役割>.md` | セッションに渡した `--prompt-file` をコアが控える（再開・再試行で新しい依頼がなければ前の控えを写す） | そのワーカー（新規・追加依頼では本文、新しい会話での再開・再試行ではパス） |
| `reports/<セッション>-<役割>-<回数>.md` | 必要に応じてオーケストレーターが保存（ワーカーには強制しない） | オーケストレーター・オーナー |

- `cos task update --report` は役割にかかわらずタスクの `report`（最新の報告）を更新し、`--session` 指定時はそのセッションの `sessions[].report` にも記録する
- 差し戻しは `herdr-cos task send-back` が純粋な差し戻し本文だけをワーカーの会話に送り 要点を `events` に残す（再開して渡したときは `briefs/` にも控えが残る）
- ワーカーが判断や確認を求めて止まったとき：オーケストレーターが `hc read <端末>` で読み、`cos task update --status waiting --note "判断待ち: …"` を記録してオーナーに確かめる
- 会話の記憶は `cos schedule` の定期実行と hook で取り込まれ worktree は作業場所の配下なので同じ project scope に入る

## 手で閉じたとき

**見張りを置いていれば タスクのタブを手で閉じ 稼働中のワーカーが残らなければ完了になる それ以外の終わり方ではタスクの状態は変わらない**

- 完了になる：タスクのタブだけが消え スペースは残っていて 稼働中のワーカーセッションが残らない（作業中でも 確認は出さない `events` に `closed_by: tab`）
- 完了にならない（記録しない）：別タブにそのタスクの稼働中ワーカーが残っている（`session_running`）
- 終了になる：ワーカーの CLI だけが終わった・落ちた（`cos` が見届けて `session-end` と終了コードを記録する 「中断」とは出ず `task wait` は `worker_stopped` を返す）
- 中断になる：ワーカーの CLI が `cos` ごと終わった・ペインだけ閉じた・スペースごと閉じた（最後のタブを閉じたときを含む）・Herdr App の終了・再起動・見張りが動いていない間に閉じた
- どれも `herdr-cos task resume` かダイアログの「タスクを再開する」で同じ会話に戻れる
- コマンドが閉じたタブは見張りが二重に記録しない

## 状態の分担

| 情報 | 持ち主 | 読み方 |
| --- | --- | --- |
| タスクの状態・進捗 | コア `task.json` | `cos task list\|show --json` |
| セッションの起動・終了・終了コード | コア `task.json` の `sessions[]` | 同上 |
| 稼働中か | コアのロック（`project-<slug>.lock`・`task-<slug>--<task>.s<N>.lock`） | `cos project show`・`cos task show`・`cos task list`（`running_sessions`） |
| working・idle・done・blocked・error | Herdr App（`hc` の状態） | `herdr-cos status`・`herdr-cos task wait` |
| どのタブ・ペインか | Herdr App | `herdr-cos status` が `host_env` で突き合わせる |

二重起動の防止

- オーケストレーター：コアの `project-<slug>.lock`（終了コード 3）
- ワーカー：コアはタスク単位の排他ロックを持たず、セッションごとのロック（`s<N>.lock`）で稼働を判定する。連携層は同じ役割の稼働中ワーカーを重ねて作らない（`--new` で番号付き並列起動を明示したときを除く）
- スペース・タブ：連携層が `folder`・タブ名・ロックの pid（オーケストレーター）や `host_env.HC_TERMINAL_ID`（ワーカー）で既存を探してから作る

Herdr App を読めないとき `herdr-cos status` は `host: null` でコアの記録だけを返す。`herdr-cos task wait` は `hc get` で端末状態を補完する。

## 上限に達したときの切り替え

- 検知：`herdr-cos task wait` の `worker_blocked`・`worker_error`・`worker_stopped` や `herdr-cos status`・`hc read`
- 判断：オーケストレーターが `routing.toml` の候補の順で次のエージェントを選ぶ（`herdr-cos routing --role <役割>` で順を確かめる）
- 切り替え：オーケストレーターが `herdr-cos task retry <task> [--session <sN> | --role <役割>]` で `[roles.<役割>]` の次の候補に替える（新しい会話になるので 作業フォルダ・これまでの依頼のパス・前の報告のパス・進み具合のメモの 1 行目が最初の指示に入る 候補が尽きたら何も変えない）。新規ペインで別役割を再試行するときは `herdr-cos worker start --retry-of <sN> --prompt-file <残りの指示>` も使える
- 連鎖の上限は `routing.toml` の `[fallback] max_chain`（例 3） 自動の切り替えはしない
- 信頼の確認：codex・antigravity・claude は新しいリポジトリで最初に出る エージェントが勝手に承認せず オーナーに確かめる

## ルールとモデル定義の置き場所

**ホストに依存する委任の手順とモデルの選び方は Herdr App 側に ホストに依存しない判断の決まりは個別ルール `AGENTS.md` に COS 自身の処理の設定は `~/.cos/config.toml` に置く**

| 置き場所 | 置くもの |
| --- | --- |
| `${HERDR_APP_HOME:-~/.config/herdr-app}/cos/routing.toml` | モデルの呼称（`[models]`）・役割ごとの候補（`[roles]`）・切り替えの上限（`[fallback]`） 利用者が直接編集 |
| `${HERDR_APP_HOME:-~/.config/herdr-app}/cos/delegation.md` | 利用者が足す委任の決まり（任意 `herdr-cos --skill` の表示に続けて入る） |
| cos-herdr-app の `config.example/routing.toml` | 原本例 |
| cos-herdr-app の `skill/orchestrator.md` | オーケストレーター専用の手順（`herdr-cos --skill --role orchestrator` で読む。ワーカーには渡さない） |
| `~/COS/AGENTS.md` の「Herdr App での委任」の節 | Herdr App で動くオーケストレーターは `herdr-cos --skill --role orchestrator` に従う旨 `herdr-cos setup` が目印の間だけを書く |
| 個別ルール `AGENTS.md` | 確認の粒度・依頼の整理の型・安全境界・範囲・返答の書き方 |
| `~/.cos/config.toml` | 学習・要約の実行役（`[functions.*]`）・ホストなしで起動するときの既定のエージェント（`[default]`・`[projects.<slug>]`・`[agents.<agent>]`） |

- 新しいワーカー（`task new`・`task open`）は `[roles.<役割>]`（既定 `[roles.worker]`）の先頭の候補で起動する なければ `config.toml` の既定 再開はコアが同じ役割の前のセッションのエージェントを使う
- Herdr App では `herdr-cos worker start` が `routing.toml` から選んで `--agent`・`--model`・`--effort` を必ず明示し `config.toml` の既定を上書きする `--agent` を付ければそれを使う `differ_from` の役割（例 review は impl）と同じエージェントの候補は飛ばす（`--retry-of` で置き換えられ報告を残していないセッションは数えない）
- hc のテンプレート（`~/.config/herdr-core/templates/`）は役割の定義に使わない（切り替えの順を持てないため）
- `routing.toml` の検査は `herdr-cos config check` 役割ごとの解決結果は `herdr-cos routing --json`

## タスクのセッションのルール（作業場所のルールを外す）

**`cos task start|resume` で起動したセッションは 作業フォルダより上にある作業場所の指示ファイルを読まない**

- 作業場所の `~/COS/AGENTS.md`・`~/COS/projects/<slug>/AGENTS.md` などはオーケストレーター用で タスクの worktree はその配下にあるため 外さないと混ざる
- 外すのはコア（`cos task start|resume`）で 連携層は何もしない 外したファイルと方法は `cos task start --print --json` の `rules` に出る
- claude：`--settings '{"claudeMdExcludes": [...]}'` pi：同梱の拡張を `-e` で渡す codex・antigravity：もともと読まないので何もしない
- リポジトリ自身の `AGENTS.md`（作業フォルダとその下）と利用者全体の設定（`~/.claude/CLAUDE.md` など）は外さない
- オーケストレーター（`cos start`）は対象外で 作業場所のルールを読む

## 起動し直し

| | 同じ会話で | 新しい会話で |
| --- | --- | --- |
| オーケストレーター | `herdr-cos project resume <slug>` | `herdr-cos project resume <slug> --new` |
| タスク | `herdr-cos task resume <task>` | `herdr-cos task resume <task> --new` |

- オーケストレーターもタスクも 動いていればそのタブを選ぶだけ `--new` でも止めず 先に終わらせるよう伝える
- オーケストレーターは止まったタブの中で起動し直し タブを増やさない 閉じるのは `herdr-cos` が起動してシェルだけになったペインで 利用者が開いたペインとプログラムが動いているペインは残す
- `herdr-cos project open` も止まったタブを使い 新しい会話で開く
- オーケストレーターの会話は範囲（全体・プロジェクト）ごとに直前のものを続ける 続けるときの最初の指示は再開の事実だけ（手順は入れない）
- タスクのワーカーも 会話を続けるときの最初の指示は再開の事実・作り直した worktree・明示した新しい依頼だけ（COS の定型文は送り直さない）

### 会話 ID

- コアは起動ごとに会話 ID を記録する（claude・pi は起動前に ID を決めて渡す codex は終了後にセッションログから照合する antigravity は記録しない）
- `cos task resume` は同じ役割の直前のセッションが同じエージェントで会話 ID を持っていれば その会話を続ける（claude `--resume`・pi `--session-id`・codex `codex resume`）
- 続けられないときと `--new` のときは新しい会話で起動し 最初の指示に作業フォルダ・worktree 一覧・再開の旨・前の報告のパス・`progress.note` の 1 行目・これまでの依頼のパス・新しい `--prompt-file` の本文を入れる（COS の定型文は入れない） オーケストレーターは通常の起動と同じ指示
- 完了・片付けのあとでも再開できる 片付け後はコアが同じ場所に worktree を作り直す（残っていたブランチか 大元の今の HEAD から） `abandoned` は再開できない
- 会話 ID があってもエージェントの保存先に会話がなければ 新しい会話で起動し `warnings[]` に `conversation_missing` を出す（端末にも 1 行）
- 再開したワーカーのペインは `<役割>:<エージェント>` と名付ける 止まったワーカーのペインは閉じない
- `herdr-cos task resume` の結果の `resume{from, conversation, status, worktrees, agent}` がどちらになったかを示す

## Orca との違い

| 操作 | Orca（cos-orca） | Herdr App（cos-herdr-app） | 受け持ち |
| --- | --- | --- | --- |
| ワーカー起動 | `orca agent launch --surface chat` ＋ `cos task start --attach` | `herdr-cos task new` / `herdr-cos worker start` | 起動の中身は `cos task start` 画面は連携層 |
| worktree 作成 | `cos task new`（Orca の自動作成は使わない） | `herdr-cos task new`（内部で `cos task new`） | コアの `cos task new` |
| 依頼の受け渡し | `cos task start --attach` が返す最小 `prompt` を `orca agent send` | `cos task start` の最初の指示（`brief.md` / `--prompt-file`） | 依頼本文中心の最小構成（COS 手順非注入） |
| 返却の回収 | `orca agent wait` → `orca agent read` → `cos task update` | `herdr-cos task wait` → `hc read <端末>` → `cos task update` | オーケストレーターが回収・記録 |
| 状態の確認 | `orca agent show`・`cos task show` | `herdr-cos status`（`herdr-app ls`・`hc get`・`cos task show`） | 連携層＋コア |
| 再開 | `cos task resume --attach` | `herdr-cos project resume`・`task resume`（コアが会話 ID で続ける `--new` は新しい会話） | コア＋連携層 |
| 完了と片付け | `cos task release` → `[済] ` リネーム → `cos task done`・`clean` | `herdr-cos task done --close`・`task clean` | コア＋連携層 |
| 再試行 | `cos task start --retry-of`（`routing.toml` の候補） | `herdr-cos task retry`・`worker start --retry-of` | コアの `retry_of` 記録と `routing.toml` |
| 判断待ち | オーケストレーターが `cos task update --status waiting` | オーケストレーターが `cos task update --status waiting` | コアの `status: waiting` |
| 二重起動 | オーケストレーターのロック / `--attach` | オーケストレーターのロック・セッション単位ロック | コアのロック |

- TUI の `herdr` は扱わない
