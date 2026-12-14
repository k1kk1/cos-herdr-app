# AGENTS.md — cos-herdr-app 開発ルール

## このリポジトリの役割
- COS（chief-of-staff の `cos`）と Herdr App をつなぐ連携層で、CLI `bin/herdr-cos` と Mod（`main.js`・`mod-logic.js`・`mod-watch.js`・`mod.json`）と、オーケストレーター向けの手順（`skill/orchestrator.md`）を持つ。
- プロジェクト・タスク・ロック・記録の正本はコアの `cos` が持つ。ここではスペースとタブを探すか作り、その中で `cos` を起動するだけにし、コアの判断や状態をこちらへ複製しない。
- コアとは `cos … --json` が返す JSON だけでつながり、コアの内部モジュールやファイルを直接読まない。頼る項目を変えたら `docs/cos-json-contract.md` を同じ変更で更新する。契約の正本は chief-of-staff 側の仕様文書にある。
- COS 本体の変更は chief-of-staff、ほかの Herdr 用 Mod とプラグインは herdr-plugins で行う。

- 手順（`skill/`）には判断の仕方だけを書き、コマンドが守ること（二重起動・作業中は閉じないなど）を重ねて書かない。

## 開発と検証
- 変更後は `node --test tests` と `herdr-app check .` を通す。テストはコアと Herdr App を `tests/fakes.mjs` と `tests/stubs/` の置き換えで確かめ、本物の `cos` や本番の `~/.cos/`・Herdr App の状態を使わない。
- 未実施の検証（実機の Herdr App での確認など）は報告に明記する。
- 依存パッケージを増やさず、Node の標準機能で書く（`package.json` を持たない）。

## 変更の扱い
- 着手時に Git の差分を確認し、既存の変更を保護する。並列で変更するときは個別の worktree を使う。
- `git push`・force push・ブランチの削除・本番の設定（`~/.cos/`・`~/.config/herdr-app/`）の変更は、事前にオーナーの承認を得る。
- README の使い方・スペースとタブの決め方の表は、挙動を変えた同じ変更で今の仕様に書き換える。
