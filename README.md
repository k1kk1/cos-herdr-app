# cos-herdr-app

COS（chief-of-staff の `cos`）と Herdr App をつなぐリポジトリです。COS のプロジェクトを Herdr App のスペース、タスクをタブとして開く連携層です。CLI `bin/herdr-cos`（Node）と、それを呼ぶ Mod でできています。プロジェクト・タスク・ロック・記録はコアの `cos` が持ち、ここではスペースとタブを探すか作り、その中で `cos` を起動するだけです。コアとの JSON 契約は [docs/cos-json-contract.md](docs/cos-json-contract.md) にあります。Herdr App での運用（画面との対応・命名・状態の分担・ルールの置き場所）は [docs/operation.md](docs/operation.md)、依頼ごとの動きの図解は [docs/guide.html](docs/guide.html) にあります。

動かすには chief-of-staff の `cos`（`cos project`・`cos task` を持つ版）と Herdr App（`herdr-app`）が必要です。COS 本体の仕様と開発は chief-of-staff、ほかの Herdr 用 Mod とプラグインは herdr-plugins にあります。

## 使い方

```sh
herdr-cos project open <slug>                 # スペース <slug> とタブ orchestrator（cos start --project <slug>）
herdr-cos project new <slug> [--root <path> | --clone <url>] [--name <名前>] [--memory]
herdr-cos task open <task> [--project <slug>] # タブ <task> で cos task start <task> --role lead
herdr-cos task new [<task>] --project <slug> [--title <題名>] [--repo <name>]... [--base <ref>] [--brief <file>]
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
| リード停止中でタスク名のタブがある | そのタブを選ぶだけ |

pid の照合は全端末へ同時に `hc get` を送り、全体で 5 秒を上限にします。
| タブがない | `tab.new {space, name: <task>, folder, argv: cos task start … --role lead}` |
| タスク ID がすでにある | コアが終了コード 4 を返し、何も開かない（番号は付けない） |
| コアが失敗 | Herdr App には何もしない。コアの終了コードを返す |

全体用タスク（`--global`）は Phase 1 では扱いません。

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
