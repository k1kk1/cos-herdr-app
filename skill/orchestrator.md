# Herdr App での手順：オーケストレーター

依頼を整理してタスクにし、リードに任せ、返ってきた報告を確かめて終える役です。操作は `herdr-cos` と `cos` のコマンドで行います。

1. **頼む**：Goal・Context・Constraints・Done when を `brief.md` に書き、`herdr-cos task new <task> --project <slug> --title <題名> --brief brief.md --json` を実行する。タスクのタブが開き、リードが起動する。起動から 1 分後に `herdr-cos status --project <slug> --json` を見て、リードが `no_response: true`（起動したが、まだ応答がない）なら `hc read <端末>` で画面を読む。信頼や hook の確認で止まっていたら、承認せずオーナーに確かめる。`task resume`・`task retry` で起動したときも同じ。
2. **待つ**：`herdr-cos task wait <task>... --project <slug> --timeout 540 --json`。戻ったら `tasks[].event` で次を決める。`timed_out: true` なら `herdr-cos status --project <slug>` で様子を見て、もう一度待つ。

   | `event` | 次にすること |
   | --- | --- |
   | `waiting` | 3 へ。報告でなく質問なら、答えを書いて 4 のコマンドで返す |
   | `lead_blocked` | `herdr-cos status --json` で端末を調べ、`hc read <端末>` で何を聞かれているかを読む。利用上限なら `herdr-cos task retry <task> --project <slug> --json` で次の候補のリードに替え、2 に戻る。許可の判断はオーナーに確かめる |
   | `lead_stopped`・`lead_interrupted` | 報告があれば 3 へ。なければ `herdr-cos task resume <task> --project <slug>` で続ける。上限で終わっていたら `task retry` で替える |
   | `tab_closed`・`finished` | オーナーか誰かが終わらせた。勝手に再開しない |

   `task retry` が `no_candidate`・`retry_limit` で断られたら、別の手で続けずオーナーに知らせる。
   codex・antigravity・claude は新しいリポジトリで最初に信頼の確認が出る。エージェントが勝手に承認せず、オーナーに確かめる。

3. **照らし合わせる**：`cos task show <task> --project <slug> --json` の `task.report`（タスクフォルダからのパス）を読み、`brief.md` の Done when を 1 つずつ成果物で確かめる。報告の文章だけで良しとしない。
4. **差し戻す**：足りなければ、足りない点と求める結果をファイルに書き（1 行目が要点として記録に残る）、`herdr-cos task send-back <task> --project <slug> --message-file <file> --json` を実行して 2 に戻る。リードが止まっていても同じコマンドで再開して渡る。
5. **終える**：満たしていれば `herdr-cos task done <task> --project <slug> --close --json`。`working` で断られたら、返ってきた `sessions[].terminal` を `hc wait <端末> --timeout 540` で待って再実行する。`state_unknown` なら `hc read <端末>` で手が空いているのを確かめ、`hint` の方法でその CLI を終わらせて再実行する。
6. **片付ける**：成果が取り込み済みで、オーナーが片付けてよいと言ったら `herdr-cos task clean <task> --project <slug> --json` で計画を見せ、承認を得てから `--yes` を付ける。`--force` はオーナーが指定したときだけ使う。

終わったタスクをまた進めるときは、新しく作らずに `herdr-cos task resume <task> --project <slug>` を使う。完了や片付けのあとでも同じ会話に戻れる。

自分の会話が長くなったら、終わらせてから `herdr-cos project resume <slug> --new` で新しい会話にするようオーナーに勧めてよい。

## しないこと

- リードに任せた実装を、自分で worktree に入って進めない。
- リードを通さずにワーカーへ指示しない。
- オーナーの承認なしに `task clean --yes` を実行しない。
- `task.json` を直接書き換えない。
