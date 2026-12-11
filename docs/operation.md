# Herdr App での COS 利用

> **位置づけ**：Herdr App（`herdr-app`・`hc`）で `cos` を使うときの構成と手順

**Herdr App の画面操作は cos-herdr-app の連携層 `herdr-cos` が行い プロジェクト・タスク・起動・記録は chief-of-staff の `cos`（コア）が行う**

- 連携層はコアの `cos ... --json` と終了コードだけを使い コアの内部を import しない
- コアは Herdr App を知らず 問い合わせない
- 生きているセッションの状態（working・blocked など）は Herdr App が持ち タスクの状態と起動記録はコアの `task.json` が持つ
- コマンドの動作と JSON 契約の正本：chief-of-staff の [`cos project`・`cos task` 基本設計](https://github.com/k1kk1/chief-of-staff/blob/main/docs/orchestrator/cos-project-task-design.md) 連携層が頼る項目の控えは [cos-json-contract.md](cos-json-contract.md)
- 依頼ごとのコマンド・ルール・画面・フォルダの変化の図解：[cos と Herdr App 連携](guide.html)（仕様を更新したら同じ変更で更新する）

## 用語

| 用語 | 意味 |
| --- | --- |
| Herdr App | デスクトップアプリ `herdr-app` と端末を保持する `hc`（herdr-core）の組み合わせ |
| スペース | Herdr App の作業単位 |
| hc 端末 | `hc` が保持する端末 `t7` のような ID・親子関係・ラベルを持つ |
| リード | タスクのタブで最初に動くエージェント |
| ワーカー | リードがタスクのタブ内に起動するエージェント |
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
| タスク | スペース内のタブ | `herdr-app do tab.new {space, name, folder, argv}` | `cos task start <task> --role lead`（再開は `cos task resume <task> --role lead`） |
| ワーカー | タスクのタブ内の分割ペイン | `herdr-app do pane.split {pane: <呼び出し元のペイン>, direction: "right", argv}`（ペインは `HC_TERMINAL_ID` から `herdr-app ls` で引く） | `cos task start <task> --role <役割> --agent <a> --parent $COS_SESSION` |

- タブとペインの `argv` は常に `cos` コマンドにする（ロック・作業フォルダ・記録・ルールの除外をコアが担う）
- ペインの作業フォルダはコアが決める（`pane.split` に `folder` 引数がないため `cos task start` が移る）
- `pane.split` は argv をそのまま実行するので 連携層が `/bin/zsh -lic '"$@"; exec "$0" -li'` で包む（`tab.new` と同じ包み方 ログインシェルの PATH がないとフックが動かない） 向きの指定は実機では効かず Herdr App のレイアウトが決める
- リードもワーカーも hc の親子にはならないので `hc wait --children` は使えない 待ち合わせは `worker start --json` の `placement.terminal` を `hc wait <端末>` で端末ごとに待ち 戻ったら `herdr-cos status` で `running`・`live.state` を確かめる 起動から 1 分たっても `no_response: true`（起動したがまだ応答がない）なら `hc read <端末>` で画面を読む 信頼や hook の確認は自動で承認しない 連絡は端末を指定した `hc send` で行う
- 孫ワーカーの起動はタスクの依頼に書かれたときだけ行う

### 命名

| 対象 | 名前 | 例 |
| --- | --- | --- |
| スペース | プロジェクトの slug | `chief-of-staff` |
| オーケストレーターのタブ | `orchestrator` | `orchestrator` |
| タスクのタブ | タスク ID | `herdr-commands-20261209` |
| ペイン | `<役割>:<エージェント>` | `lead:claude`・`impl:codex` |
| hc 端末の名前 | 付けない（`a-z 0-9 - _` だけでコロンを使えないため） 代わりにラベル `cos.pane=<役割>:<エージェント>` を付ける（`herdr-app ls` に `pane.rename` の名前が出ないため `status` はラベルから読む） | `cos.pane=impl:codex` |

名前が重なったとき

- スペース：同じ名前で `folder` も同じなら既存を選ぶ `folder` が違えば `<slug>-2` から空いている番号を付けて作る
- タスク ID：`tasks/<task>/` が既にあればコアが終了コード 4 を返し 連携層は自動で番号を付けない
- タスクのタブ：同じスペースに同名タブがあれば既存を選ぶ
- ペイン：同じタブで同じ `<役割>:<エージェント>` が稼働中なら `<役割>-2:<エージェント>` の形で番号を付ける 終了済みのペインは残す
- 判定はコアのロックの pid とセッションの `host_env.HC_TERMINAL_ID`で行い 名前は表示用に限る
- 利用者が付け直した名前は上書きしない（作成時に 1 回だけ付ける）

## 連携層のコマンド

各コマンドは「コアを呼ぶ → Herdr App を操作する → 結果を JSON で返す」の順で動く

| コマンド | 呼ぶコア | Herdr App での操作 |
| --- | --- | --- |
| `herdr-cos setup` | `cos project list --json`・各コマンドの `--help`・`cos start --global --print --json`・`cos hook status` 未登録か `AGENTS.md` がないときだけ `cos project new --json` | `herdr-app check`・`status` 同梱のレイアウトのときだけ `layout.clone` |
| `herdr-cos project new <slug>` | `cos project new --json` | `project open` と同じ |
| `herdr-cos project open <slug>` | `cos project show --json` | スペースを `folder` で探し なければ作る 稼働中のオーケストレーターがいなければ 残っているタブの中（なければ新しいタブ）で `cos start --project <slug>` |
| `herdr-cos project resume <slug> [--new]` | `cos project show --json` → `cos start --project <slug> [--resume] --print --json` | 稼働中ならそのタブを選ぶだけ 止まっていれば残っているタブの `pane.split`（なければ `tab.new`）で `cos start --resume`（`--new` は `--resume` なし） 稼働を確かめて古いペインを `pane.close` |
| `herdr-cos task new <task>` | `cos task new --json` | `task open` と同じ |
| `herdr-cos task open <task>` | `cos task show --json` | プロジェクトのスペースにタブを作りリードを起動 同名タブ・稼働中のリードがあれば選ぶだけ |
| `herdr-cos task resume <task> [--new]` | `cos task show --json` → `cos task resume --role lead [--new] --print --json` | リードが稼働中ならそのタブを選ぶだけ 止まっていればタスクのタブ（あれば中のペインを分割 なければ `tab.new`）で `cos task resume <task> --role lead` |
| `herdr-cos task retry <task>` | `cos task show --json` → `cos task resume --role lead --agent <次> --retry-of <前> --print --json` | リードが作業中なら何もしない 残っているリードのペインを `pane.close` し 同じタブの `pane.split` で次の候補を起動 ペイン名は `lead:<エージェント>` |
| `herdr-cos task wait [<task>...]` | `cos task show --json` を繰り返す | `herdr-app ls` を読むだけ 確認待ち・リードの終了や中断・入力待ち・完了で戻る |
| `herdr-cos task send-back <task> --message-file <file>` | `cos task show --json` → `cos task update --status active --note` 止まっていれば `cos task resume --prompt-file` | 動いているリードの端末へ `hc send` 止まっていれば `task resume` と同じ |
| `herdr-cos worker close <sN>` | `cos task show --json` | そのワーカーのペインを `pane.close` 作業中なら閉じない リードは対象外 |
| `herdr-cos worker start --role <役割>` | `cos task show --json` → `cos task start --print --json` | 呼び出し元のペイン（`HC_TERMINAL_ID` から `herdr-app ls` で引く）を `pane.split` で分割し `cos task start --role <役割> --agent <a> --parent $COS_SESSION` を起動 ペイン名は `<役割>:<エージェント>` 同じ役割が稼働中ならそのペインを選ぶだけ（`--new` で `impl-2` などとして並べる） `--prompt-file`・`--retry-of` は `cos task start` へそのまま渡す 呼び出し元がタスクのタブでなければ何も開かない |
| `herdr-cos status` | `cos task list --json`・`cos task show --json` | `herdr-app ls` を読み セッションの `host_env` のペインと突き合わせる |
| `herdr-cos task done <task>` | `cos task done --json` | タスクのタブを示すだけ（閉じるかはオーナーに確認する 自動で閉じない） |
| `herdr-cos task done <task> --close` | `cos task show --json` → `cos task done --json` | 作業中のものがなければタスクのタブを `tab.close` し 全部止まってから完了を記録する |
| `herdr-cos task clean <task>` | `cos task clean --json` → `cos task clean --yes --json` | 計画で止まれば何もしない 確認 → タスクのタブを `tab.close` → コアが worktree と取り込み済みのブランチを消す |
| `herdr-cos routing`・`config check`・`--skill` | `config check` だけ `cos start --global --agent <a> --print --json` | なし（`routing.toml` と役割ごとの手順を読む） |


- コアが失敗したら連携層は何も開かない
- 連携層はコアの判断（ロック・競合・削除可否）を上書きしない
- 閉じるのはタスクのタブと 稼働中と記録されたセッションのペインだけ オーケストレーターのタブ・ほかのタスクのタブ・手で開いたタブには触れない
- 新しく起動するリードの最初の指示に役割の手順（`skill/`）と `delegation.md` を入れる 再開（`task resume`・send-back・`task retry`）には入れない 再開が新しい会話になるときだけ `herdr-cos --skill --role lead` を指す 1 行（`skill/lead-resume.md`）を `--guide-file-on-new` で渡す（同じ会話を続けるときはコアが足さない） ワーカーには何も足さない（`--guide-file` なし 担当の依頼だけ 手順は `herdr-cos --skill` で読める） オーケストレーターには入れず `~/COS/AGENTS.md` の委任の節から `herdr-cos --skill --role orchestrator` で読ませる
- Mod はコマンドパレットに操作を並べ 中では `herdr-cos` を呼ぶ
- オーケストレーターとリードも同じ `herdr-cos` を端末から呼ぶ（Herdr App の外では使えない）

## 一日の流れ

1. プロジェクトを開く：パレットまたは `herdr-cos project open <slug>` でスペースとタブ `orchestrator` が開く
2. タスクを作る：オーケストレーターが `herdr-cos task new <task> --brief brief.md` を実行し タブ `<task>` でリードが worktree で起動する
3. ワーカーが動く：リードが `herdr-cos worker start --role impl` などを実行し タブ内のペイン `impl:codex` でワーカーが動く ワーカーは `cos task update --progress`・`--report` で進み具合と返却を記録する
4. リードが報告する：受け取り終えたワーカーを `herdr-cos worker close <sN>` で閉じ 報告を書いて `cos task update --status waiting --report <パス>` を実行する
5. 待って確かめる：オーケストレーターが `herdr-cos task wait <task>` で待ち 戻ったら報告と `brief.md` の完了の条件を照らし合わせる 足りなければ `herdr-cos task send-back <task> --message-file <file>` でリードに戻し もう一度待つ
6. 完了する：`herdr-cos task done <task> --close` でタブを閉じて `done` を記録する
7. 片付ける：取り込みが済んだら `herdr-cos task clean <task>` で計画を確かめ 承認して worktree とブランチを消す
8. 再開する：`herdr-cos task resume <task>` で同じエージェントの直前の会話を続ける（中断・完了・片付けのあとのどれでも 会話 ID がないときと `--new` では 最初の依頼・前の報告・進み具合のメモを渡して新しい会話で始める） オーケストレーターは `herdr-cos project resume <slug>`

### 依頼と報告のファイル

| ファイル | 書く人 | 読む人 |
| --- | --- | --- |
| `brief.md` | オーケストレーター（`task new --brief`） 1 回だけ | リード（本文が最初の指示に入る） ワーカーには入れない（担当の依頼だけを渡す） |
| `briefs/<セッション>-<役割>.md` | セッションに渡した `--prompt-file` をコアが控える（再開・再試行で新しい依頼がなければ前の控えを写す） | ワーカー：新しく起動したときと新しい `--prompt-file` のときだけ本文が最初の指示に入り 再開・再試行ではパスだけ リード：新しい会話の再開で以前のリードの控えのパスだけ |
| `reports/<セッション>-<役割>-<回数>.md` | 書くたびに新しい番号で そのセッション自身 | リードの報告はオーケストレーター ワーカーの報告はリード |

- `task.json` の `report` はリードの最新の報告 ワーカーの報告は `sessions[].report` 過去の分は `events`
- 差し戻しは `herdr-cos task send-back` がリードの会話に送り 要点を `events` に残す（再開して渡したときは `briefs/` にも控えが残る）
- ワーカーが判断に困ったとき：報告に書いて `cos task update --note "判断待ち: …"` で止まり リードが `hc send` で答える（`--status waiting` はリードだけが使う）
- 連絡は端末を指定した `hc send` を使い コアは連絡を中継しない
- 会話の記憶は `cos schedule` の定期実行と hook で取り込まれ worktree は作業場所の配下なので同じ project scope に入る

## 手で閉じたとき

**見張りを置いていれば タスクのタブを手で閉じると完了になる それ以外の終わり方ではタスクの状態は変わらない**

- 完了になる：タスクのタブだけが消え スペースは残っている（作業中でも 確認は出さない `events` に `closed_by: tab`）
- 終了になる：リードの CLI だけが終わった・落ちた（`cos` が見届けて `session-end` と終了コードを記録する 「中断」とは出ず `task wait` は `lead_stopped` を返す）
- 中断になる：リードの CLI が `cos` ごと終わった・ペインだけ閉じた・スペースごと閉じた（最後のタブを閉じたときを含む）・Herdr App の終了・再起動・見張りが動いていない間に閉じた
- どれも `herdr-cos task resume` かダイアログの「タスクを再開する」で同じ会話に戻れる
- コマンドが閉じたタブは見張りが二重に記録しない

## 状態の分担

| 情報 | 持ち主 | 読み方 |
| --- | --- | --- |
| タスクの状態・進捗 | コア `task.json` | `cos task list\|show --json` |
| セッションの起動・終了・終了コード | コア `task.json` の `sessions[]` | 同上 |
| 稼働中か | コアのロックとホスト | `cos project show`・`cos task show` |
| working・idle・blocked・done・error | Herdr App（hc の状態） | `herdr-cos status` |
| どのタブ・ペインか | Herdr App | `herdr-cos status` が `host_env` で突き合わせる |

二重起動の防止

- オーケストレーター：コアの `project-<slug>.lock`（終了コード 3）
- タスクのリード：コアの `task-<slug>--<task>.lock`（終了コード 3）
- ワーカー：リードのロックはなく セッションのロック（`show` の `running`）を見て 同じ役割の稼働中ワーカーは連携層が重ねて作らない
- スペース・タブ：連携層が `folder`・タブ名・ロックの pid で既存を探してから作る

Herdr App を読めないとき `herdr-cos status` は `host: null` でコアの記録だけを返す

## 上限に達したときの切り替え

- 検知：`herdr-cos status` のペインの状態（`blocked`・`error`）と `running: false`・`hc read`
- 判断：オーケストレーターまたはリードが `routing.toml` の候補の順で次のエージェントを選ぶ（`herdr-cos routing --role <役割>` で順を確かめる）
- リード：オーケストレーターが `herdr-cos task retry <task>` で `[roles.lead]` の次の候補に替える（新しい会話になるので 依頼・以前のリードへの追加の依頼・前の報告のパスと進み具合のメモの 1 行目 手順の入口の 1 行が最初の指示に入る 本文は入らない 候補が尽きたら何も変えない）
- ワーカー：リードが `herdr-cos worker start --retry-of <s番号> --prompt-file <残りの指示>`（`routing.toml` で次の候補を選び コアが `retry_of` を記録し `show` が `retry_chain` を返す）
- 連鎖の上限は `routing.toml` の `[fallback] max_chain`（例 3） 自動の切り替えはしない
- 信頼の確認：codex・antigravity・claude は新しいリポジトリで最初に出る エージェントが勝手に承認せず オーナーに確かめる

## ルールとモデル定義の置き場所

**ホストに依存する委任の手順とモデルの選び方は Herdr App 側に ホストに依存しない判断の決まりは個別ルール `AGENTS.md` に COS 自身の処理の設定は `~/.cos/config.toml` に置く**

| 置き場所 | 置くもの |
| --- | --- |
| `${HERDR_APP_HOME:-~/.config/herdr-app}/cos/routing.toml` | モデルの呼称（`[models]`）・役割ごとの候補（`[roles]`）・切り替えの上限（`[fallback]`） 利用者が直接編集 |
| `${HERDR_APP_HOME:-~/.config/herdr-app}/cos/delegation.md` | 利用者が足す委任の決まり（任意 リードの手順と `herdr-cos --skill` の表示に続けて入る） |
| cos-herdr-app の `config.example/routing.toml` | 原本例 |
| cos-herdr-app の `skill/orchestrator.md`・`lead.md`・`worker.md` | 役割ごとの手順（`herdr-cos` がリードの起動時に最初の指示へ入れる ワーカーとオーケストレーターは `herdr-cos --skill` で読む） |
| `~/COS/AGENTS.md` の「Herdr App での委任」の節 | Herdr App で動くオーケストレーターは `herdr-cos --skill --role orchestrator` に従う旨 `herdr-cos setup` が目印の間だけを書く |
| 個別ルール `AGENTS.md` | 確認の粒度・依頼の整理の型・安全境界・範囲・返答の書き方 |
| `~/.cos/config.toml` | 学習・要約の実行役（`[functions.*]`）・ホストなしで起動するときの既定のエージェント（`[default]`・`[projects.<slug>]`・`[agents.<agent>]`） |

- 新しいリード（`task new`・`task open`）は `[roles.lead]` の先頭の候補で起動する なければ `config.toml` の既定 再開はコアが前のセッションのエージェントを使う
- Herdr App では `herdr-cos worker start` が `routing.toml` から選んで `--agent`・`--model`・`--effort` を必ず明示し `config.toml` の既定を上書きする `--agent` を付ければそれを使う `differ_from` の役割（例 review は impl）と同じエージェントの候補は飛ばす（`--retry-of` で置き換えられ報告を残していないセッションは数えない）
- hc のテンプレート（`~/.config/herdr-core/templates/`）は役割の定義に使わない（切り替えの順を持てないため）
- `routing.toml` の検査は `herdr-cos config check` 役割ごとの解決結果は `herdr-cos routing --json`

## タスクのセッションのルール（作業場所のルールを外す）

**`cos task start|resume` で起動したセッションは 作業フォルダより上にある作業場所の指示ファイルを読まない**

- 作業場所の `~/COS/AGENTS.md`・`~/COS/projects/<slug>/AGENTS.md` などはオーケストレーター用で タスクの worktree はその配下にあるため 外さないと混ざる
- 外すのはコア（`cos task start|resume`）で 連携層は何もしない 外したファイルと方法は `cos task start --print --json` の `rules` に出る
- claude：`--settings '{"claudeMdExcludes": [...]}'` pi：同梱の拡張を `-e` で渡す codex・antigravity：もともと読まないので何もしない
- リポジトリ自身の `AGENTS.md`（作業フォルダとその下）と利用者全体の設定（`~/.claude/CLAUDE.md` など）は外さない
- タスクのセッションにも当てたい決まりは作業場所に `AGENTS.task.md` を置く（最初の指示で読ませる）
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
- タスクのリード・ワーカーも 会話を続けるときの最初の指示は再開の事実・次の報告先・作り直した worktree・明示した新しい依頼だけ（進捗のメモ・前の依頼や報告の本文・決まりごとは送り直さない）

### 会話 ID

- コアは起動ごとに会話 ID を記録する（claude・pi は起動前に ID を決めて渡す codex は終了後にセッションログから照合する antigravity は記録しない）
- `cos task resume` は同じ役割の直前のセッションが同じエージェントで会話 ID を持っていれば その会話を続ける（claude `--resume`・pi `--session-id`・codex `codex resume`）
- 続けられないときと `--new` のときは新しい会話で起動し 最初の指示に役割・作業場所・次の報告先と 再開であること・前のセッション ID・依頼（`brief.md`）と前のセッションへの追加の依頼・前の報告のパス・`progress.note` の 1 行目を入れる 本文は入れない（ワーカーは自分の担当の依頼のパス 新しい `--prompt-file` があればその本文） オーケストレーターは通常の起動と同じ指示
- 完了・片付けのあとでも再開できる 片付け後はコアが同じ場所に worktree を作り直す（残っていたブランチか 大元の今の HEAD から） `abandoned` は再開できない
- 会話 ID があってもエージェントの保存先に会話がなければ 新しい会話で起動し `warnings[]` に `conversation_missing` を出す（端末にも 1 行）
- 再開したリードのペインは `lead:<エージェント>` と名付ける 止まったリードのペインは閉じない
- `herdr-cos task resume` の結果の `resume{from, conversation, status, worktrees, agent}` がどちらになったかを示す

## Orca との違い

| 操作 | Orca | Herdr App | 受け持ち |
| --- | --- | --- | --- |
| ワーカー起動 | `orca orchestration worker-start` | `herdr-cos worker start`（`pane.split`） | 起動の中身は `cos task start` 画面は連携層 |
| worktree 作成 | Orca が作る | Herdr App の New worktree（既定 `~/.herdr/worktrees`） | コアの `cos task new` |
| 依頼の受け渡し | `--spec`・`--spec-file` | `cos task start` の最初の指示 | リードは `brief.md` ワーカーは `--prompt-file` を `cos task start` が最初の指示に入れる |
| 返却 | `worker_done` | `hc send <親>` | `reports/` のファイルと `cos task update --report` |
| 待ち合わせ | Orca が親を起こす | `hc wait <端末>`（ワーカーは hc の子にならないので端末ごと） | タスクは `herdr-cos task wait` ワーカーは `placement.terminal` を `hc wait` で待ち `herdr-cos status` と報告で確かめる |
| 状態の確認 | `worker-show`・`worker-read` | `hc get`・`hc read` | `herdr-cos status` |
| 再開 | なし | なし | `herdr-cos project resume`・`task resume`（コアが会話 ID で続ける `--new` は新しい会話） |
| 完了と片付け | `worker_done`・worktree の削除 | なし | `herdr-cos task done --close`・`task clean` |
| 再試行 | `--retry-of` | なし | コアの `retry_of` 記録と `routing.toml` の候補 |
| 判断待ち | `gate-create` | なし | コアの `status: waiting` |
| 二重起動 | なし | なし（名前の一意性のみ） | コアのロック |

- Orca 用の連携層はなく Orca では利用者の補助（`~/COS/local/`）とルールで扱う
- Orca でも `cos task` を `--no-worktree` と記録だけで使える
- TUI の `herdr` は扱わない
