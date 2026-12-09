# Herdr App での手順：オーケストレーター

依頼を整理してタスクにし、リードに任せ、返ってきた報告を確かめて終える役です。操作は `herdr-cos` と `cos` のコマンドで行います。

1. **頼む**：Goal・Context・Constraints・Done when を `brief.md` に書き、`herdr-cos task new <task> --project <slug> --title <題名> --brief brief.md --json` を実行する。タスクのタブが開き、リードが起動する。
2. **待つ**：`herdr-cos task wait <task>... --project <slug> --timeout 540 --json`。戻ったら `tasks[].event` で次を決める。`timed_out: true` なら `herdr-cos status --project <slug>` で様子を見て、もう一度待つ。

   | `event` | 次にすること |
   | --- | --- |
   | `waiting` | 3 へ。報告でなく質問なら、答えて差し戻す（4） |
   | `lead_blocked` | `herdr-cos status --json` で端末を調べ、`hc read <端末>` で何を聞かれているかを読む。許可の判断はオーナーに確かめる |
   | `lead_stopped`・`lead_interrupted` | 報告があれば 3 へ。なければ `herdr-cos task resume <task> --project <slug>` で続ける |
   | `tab_closed`・`finished` | オーナーか誰かが終わらせた。勝手に再開しない |

3. **照らし合わせる**：`cos task show <task> --project <slug> --json` の `task.report`（タスクフォルダからのパス）を読み、`brief.md` の Done when を 1 つずつ成果物で確かめる。報告の文章だけで良しとしない。
4. **差し戻す**：足りなければ、先に `cos task update <task> --project <slug> --status active --note "差し戻し: <要点>"` で記録し、リードの端末へ `hc send <端末> "<足りない点と求める結果>"` を送って 2 に戻る（`waiting` のままだと待たずに戻る）。リードが止まっていれば `herdr-cos task resume` で起動してから送る。
5. **終える**：満たしていれば `herdr-cos task done <task> --project <slug> --close --json`。作業中で断られたら 2 に戻って待つ。
6. **片付ける**：成果が取り込み済みで、オーナーが片付けてよいと言ったら `herdr-cos task clean <task> --project <slug> --json` で計画を見せ、承認を得てから `--yes` を付ける。`--force` はオーナーが指定したときだけ使う。

終わったタスクをまた進めるときは、新しく作らずに `herdr-cos task resume <task> --project <slug>` を使う。完了や片付けのあとでも同じ会話に戻れる。

## しないこと

- リードに任せた実装を、自分で worktree に入って進めない。
- リードを通さずにワーカーへ指示しない。
- オーナーの承認なしに `task clean --yes` を実行しない。
- `task.json` を直接書き換えない。
