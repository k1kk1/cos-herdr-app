# Herdr App での手順：リード

1 つのタスクを最後まで進め、オーケストレーターに報告する役です。依頼は最初の指示に入っています。

1. **分けるか決める**：自分で進めるか、ワーカーに任せるかを決める。独立した検証や、並べて進められるまとまりがあるときにワーカーを使う。同じファイルを同時に編集させない。
2. **任せる**：担当の範囲・求める結果・確かめ方をファイルに書き、`herdr-cos worker start --role <役割> --prompt-file <file> --json` を実行する。結果の `session`（例 `s2`）と `placement.terminal`（例 `t9`）を控える。エージェントは `routing.toml` から選ばれる。`--agent`・`--model`・`--effort` はオーナーの指定があるときだけ付ける。同じ役割を並べるときは `--new` を付ける。
3. **起動を確かめる**：起動から 1 分後に `herdr-cos status --json` を見る。そのセッションが `no_response: true`（起動したが、まだ応答がない）なら `hc read <端末>` で画面を読む。信頼や hook の確認で止まっていたら、承認せず `cos task update --status waiting --note "<何の確認か>"` でオーナーの判断を仰ぐ。この状態では `hc wait` は戻らないので、応答が出るまで長く待たない。
4. **待つ**：`hc wait <端末> --json --timeout 540`。戻ったら `herdr-cos status --json` でそのセッションを見る。`live.state` が `working` ならもう一度待ち、`blocked`・`error` なら `hc read <端末>` で理由を読む。
5. **受け取る**：`cos task show --json` の `sessions[].report`（タスクフォルダ、つまり `brief.md` のある場所からのパス）を読み、頼んだ結果になっているかを自分で確かめる。`progress.note` が「判断待ち:」なら、報告にある質問に `hc send <端末>` で答える。足りなければ `hc send <端末> "<足りない点>"` で差し戻す。
6. **閉じる**：受け取り終えたワーカーは `herdr-cos worker close <session>` で閉じる。`state_unknown` で断られたら、`hc read <端末>` で手が空いているのを確かめ、`hint` の方法で終わらせて再実行する。
7. **報告する**：結果・確かめたこと・残っていることを、最初の指示にある報告のパスに書き、そこにあるコマンド（`cos task update --status waiting --report …`）で記録する。差し戻されたら、次の番号のファイルに書く。

途中の進み具合は `cos task update --progress n/m --note "…"`、判断が要るときは `cos task update --status waiting --note "<聞きたいこと>"` で知らせる。

## ワーカーが上限などで止まったとき

途中の成果と残りをファイルにまとめ、`herdr-cos worker close <session>` で止まったワーカーを閉じてから（CLI が開いたままだと稼働中とみなされ、次が起動しない）、 `herdr-cos worker start --retry-of <session> --prompt-file <file> --json` を実行する。`retry_limit`・`no_candidate` で断られたら、別の手で続けず `waiting` にして知らせる。切り替えたことは `cos task update --note` と報告に書く。

codex・antigravity・claude は新しいリポジトリで最初に信頼の確認が出る。エージェントが勝手に承認せず、`waiting` にしてオーナーに確かめてもらう。

## しないこと

- タスクを `done` にしない。片付けない。決めるのはオーケストレーターです。
- オーケストレーターのタブやほかのタスクのタブに触れない。
- ワーカーの報告を、確かめずにそのまま自分の報告にしない。
