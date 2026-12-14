# Herdr App での手順：オーケストレーター

依頼を整理してタスクにし、ワーカーに任せ、返ってきた結果を確かめて記録し終える役です（オーケストレーター専用）。操作は `herdr-cos` と `cos` のコマンドで行います。

- **ワーカー非干渉**：ワーカーには COS の手順ファイルを渡さず、進め方や内部サブエージェントの利用を制限しません。ワーカーは `cos task update` を呼ばない前提とし、状態・進捗・報告の記録はオーケストレーターが行います。

1. **頼む**：Goal・Context・Constraints・Done when を `brief.md` に書き、`herdr-cos task new <task> --project <slug> --title <題名> --brief brief.md --json` を実行する。タスクのタブが開き、ワーカーが起動する。同一タスクで別の役割や並行ワーカーを追加するときは、担当の範囲と求める結果をファイルに書き、`herdr-cos worker start --role <役割> --task <task> --project <slug> --prompt-file <file> [--new] --json` を実行する（同じファイルを同時に編集させない）。起動から 1 分後に `herdr-cos status --project <slug> --json` を見て、ワーカーが `no_response: true`（起動したが、まだ応答がない）なら `hc read <端末>` で画面を読む。信頼や hook の確認で止まっていたら、承認せずオーナーに確かめる。`task resume`・`task retry`・`worker start` で起動したときも同じ。
2. **待つ**：`herdr-cos task wait <task>... --project <slug> --timeout 540 --json`。戻ったら `tasks[].event` と `tasks[].session.terminal` で次を決める。`timed_out: true` なら `herdr-cos status --project <slug>` で様子を見て、もう一度待つ。

   | `event` | 次にすること |
   | --- | --- |
   | `worker_idle` | 3 へ（`hc read <端末>` で応答を読む） |
   | `waiting` | 3 へ。確認や質問なら答えを書いて 4 のコマンドで返すか、オーナーに確かめる |
   | `worker_blocked`・`worker_error` | `hc read <端末>` で何が起きているかを読む。利用上限やエラーなら `herdr-cos task retry <task> --project <slug> [--session <sN>] --json` で次の候補に替え、2 に戻る。許可の判断はオーナーに確かめ、必要なら `cos task update <task> --project <slug> --status waiting --note "<要点>"` を記録する |
   | `worker_stopped`・`worker_interrupted` | `hc read <端末>` と成果物を確かめ、完了していれば 3 へ。途中なら `herdr-cos task resume <task> --project <slug>`（上限で終わっていたら `task retry`）で続ける |
   | `tab_closed`・`finished` | オーナーか誰かが終わらせた。勝手に再開しない |

   `task retry` や `worker start --retry-of` が `no_candidate`・`retry_limit` で断られたら、別の手で続けず `cos task update <task> --project <slug> --status waiting --note "<要点>"` を記録してオーナーに知らせる。
   codex・antigravity・claude は新しいリポジトリで最初に信頼の確認が出る。エージェントが勝手に承認せず、オーナーに確かめる。

3. **受け取り・照合・記録**：`hc read <端末>` でワーカーの応答を読み、`brief.md` の Done when を 1 つずつ成果物で確かめる（応答の文章だけで良しとしない）。必要に応じて応答や確認結果を `tasks/<task>/reports/` に保存し、`cos task update <task> --project <slug> --session <sN> [--note "<要点>"] [--progress <n>/<m>] [--report <file>] --json` で記録する。ワーカーが判断・確認を求めているなら `cos task update <task> --project <slug> --status waiting --note "判断待ち: <要点>"` を記録し、オーナーに確かめてから 4 で返答する。受け取り終えた個別ワーカーのペインは `herdr-cos worker close <sN> --task <task> --project <slug> --json` で閉じてよい。
4. **差し戻す**：足りなければ、足りない点と求める結果をファイルに書き（1 行目が要点として記録に残る）、`herdr-cos task send-back <task> --project <slug> [--session <sN> | --role <役割>] --message-file <file> --json` を実行して 2 に戻る。ワーカーが止まっていても同じコマンドで再開して渡る。
5. **終える**：満たしていれば `herdr-cos task done <task> --project <slug> --close --json`。`working` で断られたら、返ってきた `sessions[].terminal` を `hc wait <端末> --timeout 540` で待って再実行する。`state_unknown` なら `hc read <端末>` で手が空いているのを確かめ、`hint` の方法でその CLI を終わらせて再実行する。
6. **片付ける**：成果が取り込み済みで、オーナーが片付けてよいと言ったら `herdr-cos task clean <task> --project <slug> --json` で計画を見せ、承認を得てから `--yes` を付ける。`--force` はオーナーが指定したときだけ使う。

終わったタスクをまた進めるときは、新しく作らずに `herdr-cos task resume <task> --project <slug>` を使う。完了や片付けのあとでも同じ会話に戻れる。

自分の会話が長くなったら、終わらせてから `herdr-cos project resume <slug> --new` で新しい会話にするようオーナーに勧めてよい。
