# Herdr App での委任の手順（herdr-cos）

この手順は、Herdr App のタブで動く cos のオーケストレーターとタスクのリードが、ワーカーを起動して結果を受け取るためのものです。確認の粒度や安全境界などの判断の決まりは個別ルールに従います。

## ワーカーを起動する

```sh
herdr-cos worker start --role <役割> [--prompt-file <file>] [--new] --json
```

- エージェントとモデルは覚えなくてよい。`--agent` を省くと `routing.toml` の役割の候補を先頭から選ぶ。候補は `herdr-cos routing --json` で確かめられる。
- `differ_from` のある役割（例 `review` は `impl` と別）は、そのタスクで `differ_from` の役割が使ったエージェントを飛ばす。
- 同じ役割のワーカーが稼働中なら、新しく作らずそのペインを選ぶ。並べたいときだけ `--new`（役割名に番号が付く）。
- `--agent`・`--model`・`--effort` は、オーナーが指定したときだけ付ける。
- タスクと親のセッションは環境変数 `COS_TASK`・`COS_PROJECT`・`COS_SESSION` から決まる。
- 孫ワーカーは依頼にあるときだけ起動する。

## 連絡と待ち合わせ

- ワーカーは結果をファイルに書き、そのパスを `hc send <親の端末>` で返す。
- 親は `hc wait --children any` で子の終了か `blocked` を待つ。
- 進捗は `cos task update --progress n/m --note "…"`、結果は `cos task update --report report.md`、判断待ちは `cos task update --status waiting --note "…"`。

## 上限などで止まったとき

1. `herdr-cos status` と `cos task show` で、そのワーカーのセッション（`s<N>`）が止まったことを確かめる。動いているかもしれないうちは次を起動しない。
2. 途中の成果と残りを、次のワーカーへの指示ファイルにまとめる。
3. `herdr-cos worker start --role <役割> --retry-of <sN> --prompt-file <file>` で次の候補を起動する。次の候補は、止まったセッションのエージェントより後ろの候補から、同じ連鎖でまだ使っていないものが選ばれる。
4. 連鎖が `routing.toml` の `[fallback] max_chain` に達する（`retry_limit`）か、候補が残っていない（`no_candidate`）ときは、自動で続けず親（オーケストレーターならオーナー）へ知らせる。
5. どのエージェントからどれへ切り替えたかを `cos task update --note` と結果の報告に書く。

## 設定を確かめる

- `herdr-cos config check`：`routing.toml` の形・cos が起動できないエージェント・ない呼称や役割の参照を調べる（問題があれば終了コード 2）。
- `routing.toml` がないときは `worker start` に `--agent` が要る。原本例は cos-herdr-app の `config.example/routing.toml`。
