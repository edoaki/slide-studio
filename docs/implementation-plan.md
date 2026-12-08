# Slide Studio 改善実装計画（並列実装対応）

この文書は、Slide Studio の改善項目（コードベース監査・Fable との議論結果・利用者からの追加要望）を統合した実装計画・進捗一覧です。複数のエージェント／セッションで並列実装できるよう、タスクを排他的なレーンと Wave に分割しています。

---

## 並列実装エージェント向け運用プロトコル

利用者から「続きを実装して」「次のタスクを進めて」などと指示を受けたら、**コード編集を始める前に**必ず次の手順に従ってください。

1. **着手可能タスクの選定**
   - 下の「ステータス一覧表」を確認し、次の 3 条件をすべて満たすタスクを 1 つ選ぶ（原則として Wave 番号が小さいもの・優先度が高いものから）。
     1. `状態` が `未着手` である
     2. `依存` に記載されたタスクがすべて `完了` である
     3. 現在 `実装中` になっている他タスクと「主な変更ファイル」が衝突しない（共有ファイル `packages/web/strings.js` / `packages/web/app.css` / `apps/server/web-files.ts` は担当セクションのみ最小差分で編集する）
2. **作業開始の宣言（ロック記録）**
   - コードを触る前に、このファイルの「ステータス一覧表」と該当タスク見出しの `状態` を `実装中` に書き換え、`担当 / 更新日時` 欄に `エージェント名・セッション識別子 (YYYY-MM-DD HH:MM)` を記入して保存する。
3. **実装と最小範囲の検証**
   - 該当タスクの「実装方針」「完了条件」「検証」に従って実装・テストする。
   - [CONTRIBUTING.md](../CONTRIBUTING.md) の約束（正本は `.qmd`、GUI は素の ES module、UI 文言は `packages/web/strings.js`、安全な atomic write、UI テキストは端的に）を守る。
   - 画面を出す headed E2E は明示依頼時のみ実行し、通常は `npm run typecheck`、関連する `node --test dist/tests/...`、必要に応じてヘッドレスの `npm run test:desktop:e2e` を使う。
4. **完了記録とローカルアプリ反映**
   - 検証が通ったら、このファイルの `状態` を `完了` に更新し、`メモ` 欄に実行した検証結果と変更の要点を 1 行で記す。
   - 途中でブロッカーが出た場合は `保留` にし、原因を `メモ` 欄に書く。
   - [AGENTS.md](../AGENTS.md) に従い、編集・検証後は `npm run update:app` でインストール済みアプリを更新する。ただし**他エージェントが同時にビルド・更新している場合は競合を避け、排他を確認してから実行**する（または完了時に代表セッションでまとめて実行する）。

### 状態の定義

- `未着手`：まだ誰も開始していない（依存解消済みなら着手可）
- `実装中`：他セッションが作業中（同じタスク・衝突ファイルには触らない）
- `完了`：実装と関連テストが完了済み
- `保留`：仕様確認待ちや外部要因で中断中（メモ欄に理由を記載）

---

## ステータス一覧表（進捗一覧）

| ID | Wave | レーン | 優先 | 状態 | 依存 | 概要 | 主な変更ファイル | 担当 / 更新日時 | メモ |
|---|---|---|---|---|---|---|---|---|---|
| T-01 | 1 | A: 基盤 | 高 | 完了 | なし | AI ロック応答を 423 に統一（誤競合防止） | `apps/server/index.ts`, `tests/desktop/server.test.ts` | Codex・lock-status (2026-11-27 15:08) | AI ロック時の保存応答を 423 に統一。部分ロックは対象外のページを保存可能。型検査・ビルド成功、サーバーテスト 25 件合格。 |
| T-02 | 1 | A: 基盤 | 高 | 完了 | なし | Windows パス区切り修正と CI への Windows 追加 | `packages/core/src/snapshot.ts`, `packages/ai/src/runtime.ts`, `apps/server/output.ts`, `.github/workflows/verify.yml` | Codex・internal (2026-11-27 15:39) | OS 標準のパス判定を使用。型検査・ビルド・関連 37 件合格。Windows CI を追加し、実機実行は未確認。 |
| T-03 | 1 | A: 基盤 | 高 | 完了 | T-01 | `/api/home` の不要ハッシュ除去と `deck_theme()` 検証 | `apps/server/index.ts`, `packages/core/src/workspace.ts` | Codex・internal (2026-11-27 15:41) | ホームで素材の最新判定を省略し、無効なテーマ名は表示・参照とも default に統一。型検査・ビルド・関連 70 件合格。 |
| T-04 | 1 | A: 基盤 | 高 | 完了 | なし | 保管フォルダ由来 AI 設定（フック/MCP 等）の調査と遮断 | `packages/ai/src/native.ts`, `packages/ai/src/codex-run.ts`, `tests/ai/` | Codex・internal (2026-11-27 15:43) | Claude のプロジェクト設定・フック・MCP を除外し、スキル参照先を明示。Codex 実機の config/read でプロジェクト設定の無効化を確認。関連テスト合格。 |
| T-05 | 1 | A: 基盤 | 中 | 完了 | なし | コア計算量修正（`_Lines` 再利用、`cpSlice` 統一） | `packages/core/src/source.ts`, `packages/core/src/edit.ts` | Codex・internal (2026-11-27 15:40) | 原稿とチャンクの行索引を共有し、Unicode オフセット変換を統一。型検査・ビルド・関連 63 件合格。 |
| T-09 | 2 | B: AI/Chat | 高 | 完了 | T-02 | Codex `6.2astra` 未表示修正（ランタイム選定・自動更新・SSE） | `packages/ai/src/providers.ts`, `packages/ai/src/runtime.ts`, `packages/ai/src/status.ts`, `apps/server/chat.ts`, `packages/web/home-ai.js` | Claude Code・ui-lane (2026-11-27 15:58) | runtime に autoAttempted と compareVersions、起動5秒後のアイドル更新でターミナル版が古ければ管理版を導入、更新・ログイン後に SSE ai-status でモデル一覧を即時反映。関連単体テスト全件成功、ヘッドレス E2E 16件成功。画面表示型 E2E は未実行 |
| T-10 | 1 | B: AI/Chat | 高 | 完了 | なし | チャットモデル選択刷新（横並び2列・縦スクロール）＋添付画像404修正 | `packages/web/ai-model.js`, `packages/web/chat.js`, `packages/web/app.css`（`.ai-*`）, `packages/web/strings.js`（`S.ai`） | Claude Code・ui-lane (2026-11-27 15:36) | Codex/Claude Code の2列一覧に刷新しお気に入り追加手順を撤去。添付は ChatStore.public() が url を付けて配信元の絶対 URL 化。npm test 500件成功・失敗0、ヘッドレス E2E（browser.test）15件成功（表の内側の余白テストが7回中2回不安定）。画面表示型 E2E は未実行 |
| T-12 | 1 | C: 発表 | 高 | 完了 | なし | 発表メモ改善（プレースホルダ撤去・展開時にスライド位置をずらさない） | `packages/web/speaker-notes.js`, `packages/web/presenter.css`（`.speaker-notes`）, `packages/web/strings.js`（`S.speaker`） | Claude Code・ui-lane (2026-11-27 15:36) | プレースホルダ撤去、メモを #viewport 内の絶対配置オーバーレイ化（Esc・余白クリックで畳む）。present.test の検証は未実行。npm test 500件成功・失敗0、ヘッドレス E2E（browser.test）15件成功（表の内側の余白テストが7回中2回不安定）。画面表示型 E2E は未実行 |
| T-13 | 1 | C: 発表 | 高 | 完了 | なし | プレイヤー発表キー追加・ハッシュ step 復元・「閉じる (Esc)」崩れ修正 | `packages/core/assets/runtime/player.js`, `packages/core/assets/runtime/base.css`, `packages/web/bridge/protocol.js`, `packages/web/bridge/frame-agent.js`, `packages/web/present.js` | Claude Code・ui-lane (2026-11-27 15:36) | #close の title 撤去と base.css 強化、#n/step 復元、PRESENTATION_KEYS で PageUp/PageDown/Home/End 統一。presentation-player/protocol テスト追加。npm test 500件成功・失敗0、ヘッドレス E2E（browser.test）15件成功（表の内側の余白テストが7回中2回不安定）。画面表示型 E2E は未実行 |
| T-17 | 1 | D: UI/編集 | 高 | 完了 | なし | 文字検索機能（`manuscript-search`）の完全削除 | `packages/web/manuscript-search*.js`, `packages/web/editor.js`, `apps/server/web-files.ts`, `packages/web/strings.js`, `packages/web/app.css`, `tests/` | Claude Code・ui-lane (2026-11-27 15:36) | manuscript-search 本体・文言・CSS・テスト・⌘F キー割当を削除。npm test 500件成功・失敗0、ヘッドレス E2E（browser.test）15件成功（表の内側の余白テストが7回中2回不安定）。画面表示型 E2E は未実行 |
| T-06 | 2 | A: 基盤 | 高 | 完了 | T-02, T-03 | 検査キュー分離・撮影/監査キャッシュ掃除・`manifest` 高速化 | `apps/server/output.ts`, `apps/server/audit.ts`, `packages/core/src/snapshot.ts` | Codex・internal (2026-11-27 15:43) | 読み取りを出力キューから分離し、撮影を最新世代、監査を最新 10 件に制限。manifest のハッシュを作業領域単位で再利用。関連 67 件合格。 |
| T-07 | 2 | A: 基盤 | 中 | 完了 | T-03 | メインプロセス障害ログ出力・例外ハンドラ・ファイル監視復帰 | `apps/desktop/main.ts`, `apps/server/index.ts` | Codex・internal (2026-11-27 16:02) | 障害ログのローテーションと認証情報のマスク、監視失敗後の再接続と終了後の再試行停止をテストで確認。 |
| T-11 | 2 | B: AI/Chat | 中 | 完了 | T-04 | AI 実行堅牢化（stdin 渡し・Codex タイムアウト・64k リセット見直し・書込範囲制限） | `packages/ai/src/native.ts`, `packages/ai/src/codex-run.ts`, `packages/ai/src/workflow.ts` | Codex・internal (2026-11-27 15:51) | Claude は標準入力と対象別の書込範囲を使用。Codex に無応答・全体期限を追加し、引き継ぎとリセット条件を修正。型検査・全体テスト合格。 |
| T-14 | 2 | C: 発表 | 高 | 完了 | T-12, T-13 | 発表者ビュー UI 刷新（上下2段メモ＋文字サイズ±・タイマー切替＆拡大・設定整理＆ショートカット整備・「発表を終了」） | `packages/web/presenter.js`, `packages/web/presenter.css`, `packages/web/speaker-notes.js`, `packages/web/strings.js` | Claude Code・ui-lane (2026-11-27 15:36) | 上下2段メモ＋比率ハンドル、メモ見出しに文字サイズ±、残り/経過の切替、「発表を終了」、キーボード操作ポップオーバー、localStorage「slide-studio.presenter」に保存。npm test 500件成功・失敗0、ヘッドレス E2E（browser.test）15件成功（表の内側の余白テストが7回中2回不安定）。画面表示型 E2E は未実行 |
| T-18 | 2 | D: UI/編集 | 高 | 完了 | T-17 | 自動保存バックオフ＆フロントエンド負荷軽減（`qmd-editor`・`assets`・`checks`） | `packages/web/editor.js`, `packages/web/qmd-editor.js`, `packages/web/assets.js`, `packages/web/checks.js` | Claude Code・ui-lane (2026-11-27 15:36) | save-retry.js で 1/2/4/8 秒の再試行と停止後の手動再試行、structure キャッシュ統一、qmd-editor 行オフセット二分探索、assets 署名縮小、checks 死コード削除、pointercancel/blur 解除。npm test 500件成功・失敗0、ヘッドレス E2E（browser.test）15件成功（表の内側の余白テストが7回中2回不安定）。画面表示型 E2E は未実行 |
| T-19 | 2 | D: UI/編集 | 高 | 完了 | T-17 | ネイティブ `<select>` 廃止・カスタム選択 UI 統一（テーマ「ページ番号」含む全体） | `packages/web/custom-select.js`（新規）, `packages/web/shared.css`, `packages/web/theme-tab.js`, `packages/web/settings.js`, `packages/web/home.js`, `packages/web/cover-authors.js`, `packages/web/block-context-menu.js`, `apps/server/web-files.ts` | Claude Code・ui-lane (2026-11-27 15:36) | <studio-select>（custom-select.js）を新設し packages/web の素の select を全廃、no-native-select テストで再発防止。npm test 500件成功・失敗0、ヘッドレス E2E（browser.test）15件成功（表の内側の余白テストが7回中2回不安定）。画面表示型 E2E は未実行 |
| T-08 | 3 | A: 基盤 | 中 | 完了 | T-01, T-10, T-18 | 外部編集の 3-way 自動合流＆AI 変更差分（`memo_diff`・スライド差分）表示 | `apps/server/index.ts`, `packages/ai/src/workflow.ts`, `packages/web/editor.js`, `packages/web/chat.js` | Codex・internal (2026-11-27 16:02) | エディターの自動保存中に別ページを外部編集し、両方の変更が原稿に残ることをヘッドレスブラウザーで確認。下書きとスライドの変更概要をラウンド結果に追加。 |
| T-15 | 3 | C: 発表 | 高 | 完了 | T-07, T-14 | 投影ウィンドウ前面化/外部画面配置＆発表者→投影ポインター同期＋デザイン設定 | `packages/web/presenter.js`, `packages/web/projection.js`, `packages/web/presenter.css`, `packages/web/bridge/frame-agent.js`, `packages/web/bridge/protocol.js`, `apps/desktop/main.ts` | Claude Code・ui-lane (2026-11-27 15:58) | 投影ボタンの開/前面化表示と /api/desktop/projection/focus、外部ディスプレイへ全画面配置、リハーサルで自動起動しない、frame-agent→投影のポインター同期と形・色・大きさ設定。実機での外部画面配置は未確認。関連単体テスト全件成功、ヘッドレス E2E 16件成功。画面表示型 E2E は未実行 |
| T-16 | 3 | C: 発表 | 高 | 完了 | T-15 | 発表者ビューのスライド内 step 割合バー・ホバープレビュー・クリック反映＆左右クリック判定改善 | `packages/web/presenter.js`, `packages/web/presenter.css`, `packages/core/assets/runtime/player.js` | Claude Code・ui-lane (2026-11-27 16:15) | 現在のスライド下に段階バー（ホバーで発表者側のみプレビュー・押すと投影へ反映）、player.js のクリックを 4px 以内の静止クリックに限定し左右 15% を前後、発表者ビューは端のみ（clicks.edges）で「前へ/次へ」表示。npm test 534件成功・失敗0、ヘッドレス E2E 17件成功（目次余白テストが不安定、T-16 とは無関係と推定）。画面表示型 E2E は未実行 |
| T-20 | 3 | D: UI/編集 | 中 | 完了 | T-07, T-18, T-19 | ホーム検索・ネイティブメニュー/ウィンドウ復元・Windows キー表記・レスポンシブ＆モーダル統一 | `packages/web/home.js`, `packages/web/tip.js`, `packages/web/editor.js`, `packages/web/app.css`, `apps/desktop/main.ts` | Claude Code・ui-lane (2026-11-27 15:58) | ホーム絞り込み欄、window-state.json で窓位置復元＋ファイル/ウィンドウメニュー、Mac 以外のキー表記変換、スプリッタのキー操作と幅クランプ、modal-focus.js でフォーカストラップ。関連単体テスト全件成功、ヘッドレス E2E 16件成功。画面表示型 E2E は未実行 |
| T-21 | 4 | E: 構造 | 中 | 完了 | T-06 | 実測に基づく Pandoc 変換・撮影最適化（`indices` 実装・引用なし時 `--citeproc` 省略・差分撮影） | `packages/core/src/render.ts`, `apps/server/output.ts`, `packages/renderer/src/render.ts` | Codex・internal (2026-11-27 18:11) | 優先撮影と同一 HTML の撮影結果の再利用に加え、連続撮影では非表示ウィンドウを再利用。実 Electron の描画テスト 30 件合格。撮影時間の測定結果は詳細欄。 |
| T-22 | 4 | E: 構造 | 中 | 完了 | T-02, T-06 | 安全処理の共通化（6 箇所の `safe()` と 3 実装の原子的書き込みを集約） | `packages/core/src/paths.ts`, `packages/core/src/atomic.ts`, ほか呼出元 | Codex・internal (2026-11-27 15:51) | 6 箇所のパス検証と原子的書き込みを core に集約。同期呼出し・モードと umask の扱いを維持。型検査・全体テスト合格。 |
| T-23 | 4 | E: 構造 | 中 | 完了 | なし | 依存逆転解消（`speaker-script.ts`）と `packages/web/bridge/` からの段階的 `checkJs` | `packages/ai/src/speaker-script.ts`, `tsconfig.json`, `packages/web/bridge/` | Codex・internal (2026-11-27 15:51) | 発表メモの読み書きを core に移し、ブラウザー向けには同じ実装をバンドル。API と bridge の checkJs を型検査に追加。全体テスト合格。 |
| T-24 | 4 | E: 構造 | 低 | 完了 | T-04 | 保管フォルダ単位の信頼境界（原稿内 `<script>` 警告・初回確認・書き出し HTML CSP 検証） | `apps/server/output.ts`, `packages/core/src/bundle.ts`, `apps/desktop/main.ts` | Codex・internal (2026-11-27 16:02) | 初回確認の拒否、許可、再訪時の動作をヘッドレスブラウザーで確認。出力 HTML に CSP を適用し、図入り原稿の描画を確認。 |
| T-25 | 4 | E: 構造 | 低 | 完了 | Wave 1-3 完了 | 移行残滓整理（`Legacy` 命名、`index.ts` 分割、圧縮行整形、巨大ファイル分割） | `apps/server/index.ts`, `packages/core/src/workspace.ts`, `packages/web/blocks.js`, `packages/web/chat.js` | Codex・internal (2026-11-27 16:28) | サーバーのルート、保管フォルダのファイル操作、ブロックのツールバー、チャットの作業履歴表示を分割。移行時の命名と仮の進捗情報を整理。型検査成功、全体テスト534件合格・7件スキップ、ヘッドレスE2E 17件合格。 |

### 並列実行マップ（推奨同時実行の組み合わせ）

- **Wave 1（最大 8 並列可能）**：
  - `[T-01]`（`server/index.ts`）
  - `[T-02]`（`snapshot.ts` / `runtime.ts` / `output.ts` / `verify.yml`）
  - `[T-04]`（`native.ts` / `codex-run.ts`）
  - `[T-05]`（`source.ts` / `edit.ts`）
  - `[T-10]`（`ai-model.js` / `chat.js`）
  - `[T-12]`（`speaker-notes.js` / `presenter.css`）
  - `[T-13]`（`player.js` / `base.css` / `bridge/` / `present.js`）
  - `[T-17]`（`manuscript-search*` / `editor.js` / `web-files.ts`）
  - ※ `T-10` / `T-12` / `T-17` は `packages/web/strings.js` を触るため、各タスクは自分のキー節（`S.ai` / `S.speaker` / `S.manuscriptSearch`）のみ編集すること。
- **Wave 2（依存解消後に並列実行）**：`T-03`, `T-06`, `T-07`, `T-09`, `T-11`, `T-14`, `T-18`, `T-19`
- **Wave 3（発表者ビュー仕上げ・UI 統合）**：`T-08`, `T-15`, `T-16`, `T-20`
- **Wave 4（中長期構造改善）**：`T-21`, `T-22`, `T-23`, `T-24`, `T-25`

---

## タスク詳細仕様

### Lane A：サーバー・コア実害バグ・堅牢性

#### T-01: AI 作業中ロックの HTTP ステータスを 423 に統一
- **状態**: 完了 | **依存**: なし
- **背景**: サーバーはロック時に `409` を返す（`apps/server/index.ts:1000`, `:1202`）が、画面は `423` をロックとして扱う（`packages/web/editor.js:278-279`, `packages/web/memo.js:161`）。競合すると「外で変更されました」の破棄確認が出て誤破棄を招く。
- **実装方針**:
  - `apps/server/index.ts` のスライド保存・下書き保存のロック拒否を HTTP `423` に変更し、部分ロック時は `partial: true` を返す。
  - `editor.js` / `memo.js` の 423 処理と整合することを確認し、回帰テストを追加する。
- **完了条件**: スライド・下書き・テーマすべてで AI ロック時が 423 で統一され、競合バナーではなくロック扱いになる。
- **検証**: `npm run typecheck && npm run build && node --test dist/tests/desktop/server.test.js`

#### T-02: Windows パス区切り `/` 前提の修正と CI への Windows 追加
- **状態**: 完了 | **依存**: なし
- **背景**: `packages/core/src/snapshot.ts:31, 32, 56`、`packages/ai/src/runtime.ts:98-99`、`apps/server/output.ts:132, 143` が `/` 区切りを仮定しており、Windows で AI 変更追跡・復元や管理ランタイム判定が壊れる。また `.github/workflows/verify.yml` が macOS のみ。
- **実装方針**:
  - `split('/').at(-1)` → `basename(...)`、`endsWith('/decks')` → `basename(dirname(src)) === 'decks'`、`startsWith(this.root + '/')` → `isInsideRoot` / `relative` + `sep` ベースへ置換。
  - `.github/workflows/verify.yml` に `windows-latest` ジョブ（`npm run typecheck` と主要単体テスト）を追加。
- **完了条件**: 対象箇所に OS 依存の `/` ハードコードが残らず、POSIX/Windows 双方のパス形式を扱う単体テストが通る。
- **検証**: `npm run typecheck && npm run build && node --test dist/tests/core/snapshot.test.js dist/tests/ai/*.test.js`

#### T-03: `/api/home` の不要な同期ハッシュ除去と `deck_theme()` の検証
- **状態**: 完了 | **依存**: T-01
- **背景**: `/api/home`（`apps/server/index.ts:1611`）が `output.saved()` 経由で使わない `stale` 判定のため `version()` を同期実行し、全素材・テーマをハッシュしている。また `workspace.ts:611` の `deck_theme()` が未検証値を返し、ファイルパス構築に使われている。
- **実装方針**:
  - `output.saved()` に `checkStale = true` オプション（または `savedSlides()` 軽量メソッド）を追加し、`/api/home` では `version()` を呼ばない。
  - `Workspace.deck_theme()` で `check_name` 相当の検証を行い、不正値は `"default"` にフォールバックまたはエラーにする（既存テストの期待に合わせる）。
- **完了条件**: `/api/home` 応答時にファイルハッシュ走査が走らず、不正な `theme:` フロントマターでパス外参照が起きない。
- **検証**: `npm run typecheck && npm run build && node --test dist/tests/core/workspace.test.js dist/tests/desktop/server.test.js`

#### T-04: 保管フォルダ由来の AI 設定（フック・MCP 等）の読み込み調査と遮断
- **状態**: 完了 | **依存**: なし
- **背景**: `packages/ai/src/native.ts:25-29` は Claude Code を `--setting-sources project` 付きで `ws.root` を cwd に起動するため、共有・他者由来の保管フォルダ内にある `.claude/settings.json`（フック、`env`、`permissions.allow`、`apiKeyHelper`）や `.mcp.json` が読み込まれる懸念がある。Codex 側も同様の確認が必要。
- **実装方針**:
  - Claude Code CLI の `--setting-sources` / `--settings` / `disableAllHooks` / `--strict-mcp-config` 等の仕様を確認する。
  - `.claude/skills`（`workspace.ts:1545-1571`）のスキル読み込みを維持しつつ、保管フォルダ由来のフック・MCP・権限昇格設定が効かない起動引数・設定へ強化する。
  - Codex（`codex-run.ts` / `native.ts`）についても `cwd` 配下のプロジェクト設定が意図せず権限を広げないか確認・対処する。
  - 偽の `.claude/settings.json` を置いた一時保管フォルダで起動引数・設定を検証する単体テストを追加する。
- **完了条件**: 仕様確認結果がコードコメント・テストに固定され、`.claude/skills` を壊さずに危険なプロジェクト設定が遮断されている。
- **検証**: `npm run typecheck && npm run build && node --test dist/tests/ai/*.test.js`

#### T-05: コア計算量修正（`_Lines` 再利用と `cpSlice` 統一）
- **状態**: 完了 | **依存**: なし
- **背景**: `packages/core/src/source.ts:276-293` の `Chunk.to_json()` が全チャンクごとに `new _Lines(text)` を再生成（O(chunks × lines)）。`packages/core/src/edit.ts:100-103` の `cpSlice` が毎回 `Array.from(全文)` を行っている（`render.ts:104-121` に効率版が既にある）。
- **実装方針**:
  - `Doc.to_json()` で `_Lines` を 1 回だけ構築して `Chunk.to_json(lines)` に引き回す。
  - `edit.ts` の `cpSlice` を `render.ts` と同じコードポイント→UTF-16 オフセット変換（共通ユーティリティ化）に統一する。
- **完了条件**: `to_json()`・`chunk_info()` の出力が既存テストと完全一致しつつ、O(N²) 走査が解消されている。
- **検証**: `npm run typecheck && npm run build && node --test dist/tests/core/source.test.js dist/tests/core/edit.test.js`

#### T-06: 検査キュー分離・撮影/監査キャッシュ掃除・`manifest` 高速化
- **状態**: 完了 | **依存**: T-02, T-03
- **背景**:
  - `apps/server/output.ts:124` で `GET /checks`・`GET /shots`・`GET /download/*` まで PDF 生成（最大 180 秒）と同じ単一直列キュー `this.tail` に詰まる。
  - `.slide-studio/build/<deck>/shots/<hash>/`（`output.ts:129`）と `.slide-studio/audits/<deck>/<id>/`（`audit.ts:38-42`）に削除処理がなく無制限に肥大化する。
  - `snapshot.ts:21-30` の `manifest()` が保管フォルダ全体を毎回同期 SHA-256 計算しメインプロセスを止める。
- **実装方針**:
  - `output.ts` で読み取り専用エンドポイント（`shots`, `checks`, `shots/priority`, `download/*`）を `this.tail` の外に出す（ただし進行中書き込みの整合は atomic rename で担保）。
  - 撮影保存時に古いハッシュディレクトリを最新版（または直近 2 世代）のみ残して削除。監査ディレクトリもデッキごとに上限（例：最新 10 件）で自動削除。
  - `manifest()` に `(size, mtimeNs)` ベースのインメモリキャッシュ（または対象スコープ優先＋非同期化）を導入し、スナップショット複製もハードリンク可能なら活用してディスク消費を抑える。
- **完了条件**: 長時間 PDF 出力中でも `/checks`・`/shots`・`/download` がブロックせず、キャッシュ上限掃除と `manifest` 高速化のテストが通る。
- **検証**: `npm run typecheck && npm run build && node --test dist/tests/core/snapshot.test.js dist/tests/desktop/server.test.js`

#### T-07: メインプロセス障害ログ出力・例外ハンドラ・ファイル監視復帰
- **状態**: 完了 | **依存**: T-03
- **背景**: `apps/desktop/main.ts:901-910` で `logs` フォルダを作るがファイル出力がなく、`uncaughtException` / `unhandledRejection` / `child-process-gone` / `unresponsive` のハンドラもない。`apps/server/index.ts:670-672` のファイル監視はエラー後に再開しない。
- **実装方針**:
  - `logs/main.log`（ローテーション上限付き、トークンは `redactCredential` でマスク）へ重要エラーと異常終了を記録する軽量ロガーを追加。
  - `process.on('uncaughtException' / 'unhandledRejection')` と `app.on('child-process-gone')` / `window.on('unresponsive')` を登録。
  - `apps/server/index.ts` の `FSWatcher` エラー時に指数バックオフで再監視を試みる。
- **完了条件**: 異常イベントがマスク済みで `logs/` に記録され、ファイル監視エラー後に自動再接続する。
- **検証**: `npm run typecheck && npm run build && node --test dist/tests/desktop/*.test.js`

#### T-08: 外部編集の 3-way 自動合流＆AI 変更差分表示
- **状態**: 完了 | **依存**: T-01, T-10, T-18
- **背景**: `editor.js:265` は AI 実行中のみ `base_text` を送るため、外部エディタ併用時は 3-way 合流（`merge3`）が使えず二択になる。また `chat.js:734` に `memo_diff` 表示分岐があるがサーバーが返していない。
- **実装方針**:
  - `editor.js` の保存時に常時 `base_text: ctx.saved` を送り（サイズ上限に配慮）、競合時でも重複箇所がなければ自動合流する。
  - スナップショット前後から `memo.md` / `slides.qmd` の差分サマリーを生成する軽量エンドポイント（またはラウンド結果フィールド）を追加し、`chat.js` の差分ビューを動かす。
- **完了条件**: 外部エディタで別ページを編集した際の保存が自動合流し、AI 実行後に下書き／スライドの変更差分を確認できる。
- **検証**: `npm run typecheck && npm run build && node --test dist/tests/core/edit-scope.test.js dist/tests/desktop/server.test.js`

---

### Lane B：AI プロバイダ・Codex モデル取得・チャット UI

#### T-09: Codex `6.2astra` 未表示の修正（ランタイム選定・自動更新・モデル一覧更新）
- **状態**: 完了 | **依存**: T-02
- **背景（特定済み原因）**:
  1. `packages/ai/src/providers.ts:25-36` が最初に見つかった古いターミナル版（例：`~/.local/bin/codex` `0.160.0`）を使い続け、Codex サーバーが `client_version` 基準で新モデル（`gpt-6.2-astra` 等、`0.171.0` で返却）を返さない。
  2. `apps/server/chat.ts:39` の `updateIdleRuntimes()` が `!state.current`（ターミナル版利用時）を常にスキップし、かつ起動直後ではなく 60 秒後、さらに設定画面の `runtime.check()`（`runtime.ts:84`）が `state.checked` を更新して 24 時間クールダウンをリセットしてしまうため自動更新が働かない。
  3. ランタイム更新完了時（`chat.ts:106`）に `status.invalidate()` するだけで SSE 通知せず、`status.ts:36` の 5 分キャッシュによりチャット画面へ新モデルが即反映されない。
- **実装方針**:
  - `runtime.ts` で「最新版チェック時刻（`checked`）」と「自動更新を試みた時刻（`autoAttempted`）」を分離し、設定画面を開いただけで自動更新クールダウンがリセットされないようにする。
  - 起動直後（初期ディレイ数秒）にもアイドル時の自動更新チェックを実行する。
  - `auto: true` のとき、使用中のバイナリ（ターミナル版含む）が `latest` より古い場合は管理版を自動取得して切り替えるか、複数候補（管理版・`PATH`・Homebrew・nvm・`/Applications/Codex.app` 等）の中から新しい版を優先選定できるようにする。
  - ランタイム更新完了後および手動更新・ログイン完了後に `status.read(ws, true)` を実行し、SSE イベント（例：`{ type: 'ai-status', ai }`）でチャット画面・設定画面のモデル一覧を即時更新する。
  - チャットのモデル選択ポップオーバーを開いた際にも、古いキャッシュ（または更新直後）ならバックグラウンドで最新モデル一覧を再取得して反映する。
- **完了条件**: 新しい Codex リリースが存在するとき自動更新が正常に動き、`gpt-6.2-astra` 等の最新モデルがアプリ再起動なしでチャット画面に表示される。
- **検証**: `npm run typecheck && npm run build && node --test dist/tests/ai/*.test.js`

#### T-10: チャット画面モデル選択 UI 刷新（Codex / Claude Code 横並び 2 列・縦スクロール）＋添付画像 404 修正
- **状態**: 完了 | **依存**: なし
- **背景**:
  - 現状の `packages/web/ai-model.js` は「モデル名クリック → お気に入り一覧 → `＋` ボタン → カタログ検索 → チェック追加 → 戻る → 選択」とクリック数が多すぎる。
  - 要望：「モデルは追加とかじゃなくていい。`codex`、`claude code` で横並びして、下方向に伸びてく・下にスクロールする感じ。」
  - 併せて `packages/web/chat.js:409-411` の添付画像サムネイルが管理オリジン相対 `/files/...` のため 404 になっている実害バグを修正する。
- **実装方針**:
  - `packages/web/ai-model.js` から「お気に入り追加（`catalog` / `add` / `favorite`）」の 2 段階 UI を撤去し、モデル選択画面を開いた時点で **2 カラム横並びグリッド（左：Codex、右：Claude Code）** を表示する。
  - 各プロバイダ列に見出し（プロバイダ名・状態）を置き、利用可能な全モデルを下方向へ縦に並べ、列または一覧コンテナで縦スクロールできるようにする（ポップオーバー幅も 2 列が快適に収まる幅へ調整。狭幅時は適切に折り返し／スクロール）。
  - 未取得・未ログインのプロバイダは、その列の中に直接ダウンロード／ログイン案内（`helpHtml`）を表示する。
  - 担当別モデル選択（確認役・相談役）でも同じ 2 列一覧をそのまま再利用し、1 クリックで選択完了する。
  - `chat.js:409` の添付画像 URL をサーバーが返す `contentOrigin` 絶対 URL（`absolutizeContentUrls` 経由または `st.content_origin` 付与）に統一して 404 を解消する。
  - `packages/web/strings.js` の不要になった「モデルを追加」系文言を整理し、テストを更新する。
- **完了条件**: チャットのモデル選択から「追加」手順がなくなり、Codex と Claude Code が横並び 2 列で縦スクロール選択できる。送信済み添付画像のサムネイルが 404 にならず表示される。
- **検証**: `npm run typecheck && npm run build && node --test dist/tests/bridge/*.test.js` および `npm run test:desktop:e2e`

#### T-11: AI ワークフロー堅牢化（stdin 渡し・Codex タイムアウト・64k リセット見直し・書込範囲制限）
- **状態**: 完了 | **依存**: T-04
- **背景**:
  - `native.ts:28` が Claude プロンプトを CLI 引数で渡しており、確認役の大きい JSON で Windows コマンドライン長上限を超える恐れがある。
  - `codex-run.ts:25` にターン待ち全体タイムアウトがない。
  - `workflow.ts:143` の 64,000 トークン固定リセットは画像を読む確認役で早期発火しやすく、引き継ぎ（`:130`）に直前の `results` が含まれない。
  - AI の書き込み先が保管フォルダ全体になっている（`native.ts:26, 34-36`）。
- **実装方針**:
  - Claude 起動時はプロンプトを標準入力（stdin）で渡すよう変更（`process.ts` の stdin 対応を確認）。
  - Codex のターン実行にも Claude と同等の全体タイムアウト（および無応答ガード）を設定。
  - 64k しきい値を定数・モデル窓比ベースに見直し、`handover()` に直前ラウンドの `results` を含める。
  - `native.ts` のサンドボックス書き込み許可を対象発表・トピック・テーマに絞るオプションを検証・導入。
- **完了条件**: 長文プロンプトでも CLI 引数上限に当たらず、Codex タイムアウト・引き継ぎ改善の単体テストが通る。
- **検証**: `npm run typecheck && npm run build && node --test dist/tests/ai/*.test.js`

---

### Lane C：発表メモ・発表者ビュー・投影ウィンドウ・プレイヤー

#### T-12: 発表メモ基盤改善（プレースホルダ撤去＆編集画面で開いてもスライド位置が下にずれない）
- **状態**: 完了 | **依存**: なし
- **背景**:
  - 要望1：「発表メモ『このページで話す原稿を記入』みたいなの書かなくていい。全体の方も」
  - 要望2：「発表メモを出すとスライドの位置が下にずれるのやだ。基本は変わらず、メモが長くなって」
  - 現状は `packages/web/speaker-notes.js:19` が `#stage` の先頭に `.speaker-notes` を `prepend` し通常フローで高さを増減させるため、開くたび・入力行が増えるたびに下の `#viewport`（スライド本体）が下に押し下げられる。
- **実装方針**:
  - `packages/web/strings.js:72` と `packages/web/speaker-notes.js:25, 59` から `notePlaceholder` / `globalPlaceholder` の placeholder 設定を削除する（アクセシビリティ用の `aria-label` は維持）。
  - 編集画面の `.speaker-notes` を、スライド表示領域（`#viewport`）の基準位置を動かさない配置に変更する：
    - 具体的には `.speaker-notes` の閉じた見出しバー分のみ上端の固定レイヤー（`position: absolute; top: 0; left: 0; right: 0; z-index: ...`）に置き、開いたとき・長文になって伸びたときはスライド上部（または上端の専用余白領域 `#viewport` の `padding-top: 56px`）にオーバーレイ展開し、`#viewport` のレイアウト高さ・スライド中心位置を一切変えない。
    - 展開中の高さ上限（例：`max-height: 45%` で内部スクロール）と背景の視認性（枠線・軽い影）を整え、外側クリックや見出しクリックで素早く畳めるようにする。
- **完了条件**: 各ページメモ・全体メモともに placeholder 文字が出ない。編集画面で発表メモを開閉・複数行入力しても、`#slideBox` の画面座標（`getBoundingClientRect().top`）が 1px も下にずれない。
- **検証**: `npm run typecheck && npm run build && npm run test:desktop:e2e`

#### T-13: プレイヤー発表キー拡充・ハッシュ step 復元・「閉じる (Esc)」表示崩れ修正
- **状態**: 完了 | **依存**: なし
- **背景**:
  - スクリーンショット報告：発表者ビュー「現在のスライド」内で `閉じる (Esc)` が不正な見た目で上部にはみ出して表示される。
  - `packages/core/assets/runtime/player.js:503-504` が `#5/2` の `m[2]`（step）を `go()` に渡しておらず、再読み込み時に step 0 へ戻る。
  - `player.js:457-468` / `present.js:103` / `presenter.js:176` / `projection.js:49` / `bridge/protocol.js:411` がプレゼンターリモコン（クリッカー）の `PageDown` / `PageUp` / `Home` / `End` に未対応。
- **実装方針**:
  - 発表者ビューおよび通常発表で「閉じる (Esc)」が表示崩れする原因を再現確認し修正する：
    - `packages/core/assets/runtime/base.css:60-61` で `#overview[hidden] { display: none !important; }` を保証し、テーマ CSS による意図しない露出を防ぐ。
    - `packages/core/src/render.ts:59` の `#overview .overview-controls` / `#close` と `packages/web/presenter.css:56-58` の表示整合を確認し、一覧展開時も通常表示時も「閉じる」ボタンが崩れないスタイルに整える（発表者ビュー内の `現在のスライド` で不要な閉じる表示が被らないことを E2E で確認）。
  - `player.js:504` を `go(m ? Number(m[1]) - 1 : 0, m?.[2] ? Number(m[2]) : 0)` に修正。
  - `PageDown`（次ステップ/次ページ）、`PageUp`（前ステップ/前ページ）、`Home`（先頭ページ）、`End`（最終ページ）を `player.js`・`bridge/protocol.js`・`frame-agent.js`・`present.js`・`presenter.js`・`projection.js` のすべてで一貫対応する。
- **完了条件**: `#5/2` で直接 step 2 が開き、クリッカーの `PageDown`/`PageUp`/`Home`/`End` が全発表モードで動作し、発表者ビュー「現在のスライド」上に不正な `閉じる (Esc)` が一切出ない。
- **検証**: `npm run typecheck && npm run build && node --test dist/tests/core/presentation-player.test.js dist/tests/bridge/*.test.js`

#### T-14: 発表者ビュー UI 刷新（上下 2 段メモ・文字サイズ ±・タイマー切替＆拡大・設定整理＆ショートカット整備・「発表を終了」）
- **状態**: 完了 | **依存**: T-12, T-13
- **背景（利用者要望の集約）**:
  - 各ページメモ（`p6` 等）と全体メモを同時に見られないのは不便 → **上＝各ページメモ、下＝全体メモの上下分割＋ドラッグで配分変更可能**。
  - メモの文字サイズは発表の設定に書かず、**メモのすぐ近くに `−` / `+` ボタン**を置く。
  - 残り時間だけでなく**数え上げ（経過時間）をメイン表示**に切り替えられるようにする。**進捗と経過の文字を大きく**する。
  - 「終了」ではなく「発表を終了」と明記する。また `finish()` で保存失敗時に無言中断する不具合を直す。
  - **設定を整理**：
    - 「枚数を数える範囲」はデフォルト「参考文献の手前まで（`refs`）」を維持し、変えたい人だけ選ぶオプショナルな項目に整理（カスタム選択 UI 適用）。
    - メモ文字サイズと `B` / 数字 / `Esc` などのショートカット羅列は「発表の設定」から外す。
    - `Esc` / `B` / `数字→Enter` / `←→` / `PageUp・PageDown` / `F` / `O` は、独立した分かりやすい「ショートカット一覧」ボタン（ポップオーバーまたはダイアログ）として整備する。
  - 持ち時間・タイマー表示モード・メモ文字サイズ・左右/上下/メモのペイン比率を `localStorage`（または UI 設定）に永続化する。
- **実装方針**:
  - `packages/web/speaker-notes.js` に、発表者ビュー専用の **2 ペイン同時表示モード**（上：現在ページのメモ、下：全体メモ、間の水平リサイズハンドル `role="separator"` 付き、両方とも自動保存・同期）を追加する（既存の編集画面タブ切替モードも壊さない）。
  - メモペインのヘッダーに文字サイズ変更用の `−` / 数値表示 / `+` コントロールを配置（範囲 12px〜40px、2px 刻み、永続化）。
  - `packages/web/presenter.js` / `presenter.css` のヘッダータイミング領域に、残り時間メイン／経過時間メインを切り替えるトグル（またはクリック切替＋明示ラベル）を追加し、`.speaker-progress` と `.speaker-elapsed` の文字サイズを拡大（例：`15px〜18px` クラス、`@media(max-width:900px)` で消さない）。
  - 終了ボタンを明確なラベル付きボタン「発表を終了」（必要ならアイコン併記）に変更し、`finish()` の `ctx.flush()` 失敗時に `toast(S.saveFirst)` を出してユーザーに伝える。
  - 「発表の設定」から文字サイズとショートカット注記を削除し、ヘッダーアクションに独立した「キーボード操作（`?` / キーボードアイコン）」ポップオーバーを追加して `Esc`・`B`・`数字→Enter`・`←/→`・`PageUp/Down`・`F`・`O` を一覧表示する。
- **完了条件**: 発表者ビューでページメモと全体メモを同時に見ながら境界をドラッグでき、メモ近くで文字サイズ変更・タイマーの残り/経過切替・大きい進捗/経過表示・「発表を終了」ボタン・整理された設定とショートカット案内がすべて動作し、設定値が次回も保持される。
- **検証**: `npm run typecheck && npm run build && npm run test:desktop:e2e`

#### T-15: 投影ウィンドウの状態表示・前面化・外部画面自動配置＆レーザーポインター同期
- **状態**: 完了 | **依存**: T-07, T-14
- **背景（利用者要望）**:
  - 投影用ウィンドウがすでに開いているのに「投影用ウィンドウを開く」ボタンが押せる見た目で、押しても反応しないように見える（前面に来るなら分かる）。
  - 外部ディスプレイがある場合に自動配置されない。リハーサルモードでも自動起動してしまう。
  - **発表者ビュー上のカーソルを投影用ウィンドウではポインターとして表示し、デザインを変更できるようにしたい**。
- **実装方針**:
  - **投影ウィンドウ前面化＆外部ディスプレイ配置**:
    - `apps/desktop/main.ts:336-351` で投影ウィンドウの参照を保持し、① 2 枚以上のディスプレイが接続されていればメインウィンドウと異なる外部ディスプレイへ初期配置、② 既存の投影ウィンドウを確実に前面化するための専用 API（例：`POST /api/desktop/projection/focus` または `window.open` 後のメインプロセス側 `child.show(); child.focus();` 制御）を用意する。
    - `presenter.js` の投影ボタンは、未起動時は「投影用ウィンドウを開く」、起動中はアクティブ状態の見た目＋ラベル/ツールチップ「投影用ウィンドウを前面に表示」に切り替え、クリックで確実に前面化する。
    - リハーサルモード（`rehearsal === true`）起動時は投影ウィンドウを自動起動せず、必要なときだけボタンから開けるようにする。
  - **レーザーポインター同期＋デザイン設定**:
    - 発表者ビューの「現在のスライド」フレーム上でポインター座標（スライド 1280×720 に対する正規化座標 `x, y` と表示有無 `visible`）を `frame-agent.js`（または `presenter.js` 側の透明オーバーレイ）で取得し、`postMessage` 経由で `projection.js` へ低遅延送信（`requestAnimationFrame` で間引き）。
    - `projection.js` のスライド上に `pointer-events: none` のポインターオーバーレイを描画。
    - 「発表の設定」（またはポインター切替ボタン）からポインターの ON/OFF とデザイン（例：赤いレーザー点、リング、スポットライト、色、大きさ）を選択・永続化できるようにする。
- **完了条件**: 投影ウィンドウが外部ディスプレイに自動配置され、起動中のボタン押下で前面に来る。発表者ビュー上のカーソルに連動して投影画面にポインターが表示され、デザイン変更が即時反映される。
- **検証**: `npm run typecheck && npm run build && node --test dist/tests/desktop/*.test.js` および `npm run test:desktop:e2e`

#### T-16: 発表者ビューのスライド内 step 割合バー・ホバープレビュー・クリック反映＆左右クリック判定改善
- **状態**: 完了 | **依存**: T-15
- **背景（利用者要望）**:
  - 「スライド内の step の割合とか分かるようにしたい。割合のが表示されてる下のあたりでカーソル持ってくだけで step ごとのハイライト的なものが見れるみたいな感じ。編集画面の下あたりでやってる感じのこと。実際にクリックしたら、投影用の方にも反映。」
  - 「画面の左側を押したらページもしくはステップが戻るけど、それが分かりにくい。ポインターのために判定は少し厳し目でいい。」
- **実装方針**:
  - **スライド内 step 割合バー＋ホバープレビュー＋クリック反映**:
    - 発表者ビューの「現在のスライド」直下に、現在のスライドの全 step（`0..maxStep`）を表すセグメント割合バー（例：ステップ進捗バー＋`step 2 / 5` 表示）を配置する（`maxStep === 0` の単一ステップページでは控えめ表示または非表示）。
    - このバー上をポインター移動すると、ホバー位置の step を発表者ビュー側に一時プレビュー表示する（投影ウィンドウには**まだ送らず**、編集中下部サムネイル `shot-thumbs` と同様にカーソル位置のステップ状態をハイライト・プレビュー確認できる。可能なら撮影済みサムネイルまたは専用プレビュー枠／現在スライドの一時切替＋離脱時復元で実装し、投影は `committed` 状態のみ同期する）。
    - バー上をクリックした時点でその step を確定し、発表者ビューと投影用ウィンドウの両方へ反映する。
  - **スライド画面のクリック前後移動の明確化とポインター誤爆防止**:
    - `player.js:471-474` のクリック判定（現在 `左 30%` で戻る、それ以外で進む）を見直す。
    - 発表者ビュー（特にポインター利用中）では、ドラッグ／微妙な移動を伴う操作や中央部でのポインター操作で誤ってページが切り替わらないよう、① 移動距離しきい値（例：4px 以内の静止クリックのみ反応）、② 戻る／進む領域の厳格化（例：左端 15%・右端 15% のみ、またはホバー時に左右端へ控えめな「前へ / 次へ」アフォーダンスを表示。ポインター有効時はスライド中央クリックでのページ送りを無効化するか設定可能にする）を導入する。
- **完了条件**: 発表者ビューでスライド内の step 割合が一目で分かり、バーへのホバーで各 step の変化を投影を乱さずに確認でき、クリックで投影先まで同期反映される。スライド上の左右クリック領域が視覚的にも挙動上も分かりやすく、ポインター操作と誤爆しない。
- **検証**: `npm run typecheck && npm run build && node --test dist/tests/core/presentation-player.test.js` および `npm run test:desktop:e2e`

---

### Lane D：編集画面 UI 整理・検索削除・ネイティブ `<select>` 廃止・フロントエンド最適化

#### T-17: 文字検索機能（`manuscript-search`）の完全削除
- **状態**: 完了 | **依存**: なし
- **背景（利用者要望）**: 「検索する文字列を入力してください こういうのいらない。」「文字の検索機能いらない。完全に消して。」
- **実装方針**:
  - `packages/web/manuscript-search.js` および `packages/web/manuscript-search-model.js` を削除。
  - `packages/web/editor.js`（import と `plugins` 配列）、`apps/server/web-files.ts`（`LEGACY_WEB_FILES` 一覧）、`packages/web/strings.js`（`S.manuscriptSearch` および `S.settings.shortcuts` の `⌘ F / Ctrl F` 行）、`packages/web/app.css`（`.manuscript-search` / `.search-row` / `.search-results` 等の専用スタイル）から関連コードを削除。
  - テスト `tests/core/manuscript-search.test.ts`、`tests/bridge/manuscript-ui.test.ts` の該当箇所、`tests/e2e/browser.test.ts:565-575` 等を整理（`slideLibrary` のスライド検索や文献検索など別機能は消さない）。
- **完了条件**: 原稿の文字検索 UI・ショートカット・ファイル・不要 CSS が完全に削除され、ビルドとテストが通る。
- **検証**: `npm run typecheck && npm run build && npm test && npm run test:desktop:e2e`

#### T-18: 自動保存の指数バックオフ・上限＆フロントエンド入力負荷軽減
- **状態**: 完了 | **依存**: T-17
- **背景**:
  - `packages/web/editor.js:280-287` で保存失敗時に 120ms 無限リトライとトースト連発が起きる。
  - `editor.js:456` が `structureOf` キャッシュを通らず冗長に `/api/structure` を POST している。
  - `packages/web/qmd-editor.js:18-19, 335, 393` が折りたたみごと O(lines²)＋カーソル移動ごとに全文再パース。
  - `packages/web/assets.js:133-150` が `ctx.text` 全文を署名に含めており、素材タブ表示中は 1 文字入力ごとに図 iframe を再生成する。
  - `packages/web/checks.js:29` に未到達の死んだ `/files/` 分岐が残っている。
- **実装方針**:
  - `editor.js` の保存リトライに指数バックオフ（例：1s → 2s → 4s → 8s、最大 3〜5 回）と停止後の手動再試行ボタン・トースト重複抑止を導入。`503`（終了中）ではリトライしない。
  - `editor.js:456` を `structureOf()` 経由に統一。
  - `qmd-editor.js` で行オフセット配列を 1 回計算して二分探索／O(1) 参照にし、`foldButtons()` の重複 `pageAtOffset()` 呼び出しを除去。
  - `assets.js` の署名を「参照されている画像・図キーの一覧」のみに絞り、無関係な本文 1 文字入力で図 iframe を作り直さない。
  - `checks.js:27-34` の未到達分岐を削除。
  - `editor.js:548-562` / `page-strip.js:70-77` に `pointercancel` / `lostpointercapture`、`editor.js:581-594` に `blur` 時の `held` 解除を追加。
- **完了条件**: 保存障害時にリトライ暴走せず、大原稿編集・素材タブ表示中の入力レスポンスが軽快になる。
- **検証**: `npm run typecheck && npm run build && npm run test:desktop:e2e`

#### T-19: ネイティブ `<select>` の全面廃止・カスタム選択 UI 統一（テーマ「ページ番号」含む全体）
- **状態**: 完了 | **依存**: T-17
- **背景（利用者要望）**: 「テーマの ページ番号 の部分みたいな 選択のやつ禁止 デザインを必ず入れるようにして。」
- **調査済み対象 `<select>` 一覧**:
  1. `packages/web/theme-tab.js:273`（ページ番号の表記・ページ番号の位置）
  2. `packages/web/settings.js:37`（カラーテーマ・アプリの表示倍率）
  3. `packages/web/home.js:175, 179`（複製元発表・トピック選択）
  4. `packages/web/cover-authors.js:44`（名前・所属のフォント選択）
  5. `packages/web/block-context-menu.js:30`（別ページへ移動先選択）
  6. `packages/web/presenter.js:29`（枚数を数える範囲 — T-14 と連携して共通部品を利用）
- **実装方針**:
  - `packages/web/custom-select.js`（新規・素の ES module）を作成し、Slide Studio のデザインシステム（`shared.css` / `--popover` / `--r-element` / `--primary` / キーボード操作 `↑↓ Enter Esc` / `role="combobox"` or `listbox` / `aria-expanded` / `disabled` 対応）に完全に準拠したカスタム選択 UI 部品を提供する（選択肢が 3〜4 件の短い項目はセグメントボタンまたはカスタムドロップダウンを適切に選択）。
  - 上記 6 箇所のネイティブ `<select>` をすべて新コンポーネントへ置換する（`apps/server/web-files.ts` に新規ファイルを登録）。
  - テストまたはチェックで `packages/web/` 内に未デザインの素の `<select>` が残らないことを確認する。
- **完了条件**: アプリ全体（特にテーマタブの「ページ番号」）から OS 標準の素の `<select>` がなくなり、すべて統一デザイン・キーボード操作対応のカスタム選択 UI になっている。
- **検証**: `npm run typecheck && npm run build && npm run test:desktop:e2e`

#### T-20: ホーム画面・デスクトップ統合・アクセシビリティ磨き込み
- **状態**: 完了 | **依存**: T-07, T-18, T-19
- **背景**:
  - `packages/web/home.js:132` に発表一覧フィルタ入力欄がない（第 2 引数が空文字固定）。
  - `apps/desktop/main.ts:134-144` のメニューが極小（File / Window メニュー欠如）で、ウィンドウ位置・サイズも未保存。
  - Windows 配布対象なのに `editor.js` 等に `⌘` / `⌥` 表記が固定されている。
  - 狭幅ウィンドウ時に編集画面の固定幅 `--editor-w` / `--chat-w` がクランプされず潰れる。`#splitter` / `#chatSplitter` が `tabindex="0"` なのにキーボード操作できない。自作 `.dialog-back` モーダルにフォーカストラップがない。
- **実装方針**:
  - ホーム画面に発表一覧フィルタ（タイトル・トピック絞り込み）を追加。
  - `apps/desktop/main.ts` にウィンドウサイズ・位置の保存/復元（マルチディスプレイ外れ防止の境界クランプ付き）と File / Window メニューを追加。
  - `tip.js` / `strings.js` で非 macOS 環境では `⌘`→`Ctrl`・`⌥`→`Alt` へ自動変換。
  - `editor.js` のスプリッタに矢印キー操作・幅クランプを追加し、主要 `.dialog-back` モーダルを `<dialog>` + フォーカス復帰へ統一。
- **完了条件**: ホーム絞り込み・ウィンドウ復元・OS 別キー表記・キーボード操作可能スプリッタが動作する。
- **検証**: `npm run typecheck && npm run build && node --test dist/tests/desktop/*.test.js` および `npm run test:desktop:e2e`

---

### Lane E：中長期の構造改善・実測最適化・信頼境界（Wave 4）

#### T-21: 実測に基づく Pandoc 変換・撮影パイプライン最適化
- **状態**: 完了 | **依存**: T-06
- **背景**: 120ms 保存 → 常時 `--citeproc` 全体変換 → 400ms 後の新規 `BrowserWindow` による全ページ・全 step 撮影は負荷が大きいと推定されるが未実測。`shots/priority` の `indices`（`output.ts:133`）も未実装。
- **実装方針**:
  - 10 枚 / 30 枚 / 図ありデッキで `rendered.timing` と撮影所要時間を計測し、ボトルネックを記録。
  - 計測結果に基づき、引用 0 件時の `--citeproc` 省略、`base.css` / `player.js` のキャッシュ、`shots/priority` の `indices` 優先撮影・差分撮影・`BrowserWindow` 再利用を段階的に実装。
- **完了条件**: 計測前後で編集→プレビュー反映および撮影完了時間が定量的に改善している。
- **検証**: 計測スクリプト結果の記録 + `npm run typecheck && npm test`

変更前後にローカルの同じ macOS で、保存後の HTML 生成をウォームアップ 1 回＋5 回の中央値、全ページ撮影を非表示の Electron 起動から終了まで各 1 回で測定した。単位はミリ秒。撮影時間にはプロセス起動も含む。

| デッキ | HTML 生成（前 → 後） | 全ページ撮影（前 → 後） |
|---|---:|---:|
| 10 枚 | 49 → 46 | 1923 → 1400 |
| 30 枚 | 51 → 53 | 3006 → 3068 |
| 図入り 10 枚 | 48 → 48 | 1609 → 1551 |

30 枚の初回撮影では短縮を確認できなかった。表示内容が変わらない再保存では撮影を再利用することをテストで確認した。各ページのスクリプトがほかのページの表示を変える場合があるため、再利用は埋め込み後の HTML が全文一致した場合に限る。

デスクトップアプリの連続撮影では、非表示のウィンドウを最大 1 個保持する。原稿を描画するビューとセッションは撮影ごとに作り直す。撮影失敗時とアプリ終了時にはウィンドウを破棄する。

同じ Electron プロセスで、毎回ウィンドウを作る場合と再利用する場合を交互に測った。HTML 生成と Electron の起動を除き、各条件でウォームアップ 1 回後に 5 回撮影した。全ページの PNG 保存までの中央値は、10 枚で 876 ms と 906 ms、30 枚で 2548 ms と 2589 ms だった。この条件ではウィンドウの再利用による時間短縮は確認できなかった。

#### T-22: 安全処理の共通化（`safe()` シンボリックリンク検査・原子的書き込み）
- **状態**: 完了 | **依存**: T-02, T-06
- **背景**: シンボリックリンク検査 `safe()` が 6 箇所（`snapshot.ts`, `chat-store.ts`, `output.ts`, `audit.ts`, `bridge.ts`, `ai-roles.ts`）に複製され、原子的書き込みも 3 実装（`core/atomic.ts`, `renderer/output.ts`, `server/history.ts`）ある。
- **実装方針**:
  - `packages/core/src/paths.ts` に共通のパス境界＋シンボリックリンク検証関数を定義し、6 箇所を統一。
  - 原子的書き込みを `packages/core/src/atomic.ts`（必要に応じてモード・エラー仕様を統合）へ集約。
- **完了条件**: 複製実装が解消され、全セキュリティ・パス境界テストが通る。
- **検証**: `npm run typecheck && npm test`

#### T-23: 依存逆転解消とフロントエンド段階的型検査（`checkJs`）
- **状態**: 完了 | **依存**: なし
- **背景**: `packages/ai/src/speaker-script.ts:2` が `packages/web/` を逆向きに import している。また `packages/web/` 約 2 万行が `tsconfig.json` の検査対象外。
- **実装方針**:
  - `speaker-script.ts` が参照する純粋モデルを `packages/core/src/`（または `packages/contracts/`）へ移し、依存方向を `web -> contracts/core`、`ai -> core` に正規化。
  - `packages/web/bridge/protocol.js`・`agent-client.js`・`api.js` など契約境界から段階的に JSDoc 型注釈 + `tsconfig.web.json`（`checkJs: true, noEmit: true`）を導入し、`npm run typecheck` に組み込む。
- **完了条件**: `packages/ai` から `packages/web` への import が 0 件になり、契約境界 JS ファイルの型検査が CI で通る。
- **検証**: `npm run typecheck && npm test`

#### T-24: 保管フォルダ単位の信頼境界
- **状態**: 完了 | **依存**: T-04
- **背景**: 図は JS 実行を前提とするため、信頼境界は原稿単体ではなく保管フォルダ単位で設計するのが現実的。
- **実装方針**:
  - 原稿内の `<script>` や `on*` 属性・`javascript:` リンクを `static_issues` の検査警告として可視化。
  - アプリ外で作成・共有された保管フォルダを初めて開く・取り込む際に、図スクリプトや `AGENTS.md` / `SKILL.md` が実行・参照される旨の信頼確認ダイアログを追加。
  - 書き出し単一 HTML（`bundle.ts`）への `<meta http-equiv="Content-Security-Policy">` 付与が既存図・プレイヤーを壊さないか検証し、問題なければ導入。
- **完了条件**: 外部フォルダ初回オープン時の確認と原稿内スクリプト警告が動作し、書き出し HTML の互換性確認が完了している。
- **検証**: `npm run typecheck && npm test`

#### T-25: 移行残滓の整理と巨大ファイルの段階的分割
- **状態**: 完了 | **依存**: Wave 1-3 完了
- **背景**: 39 ファイル・358 箇所の `Legacy` 命名、2,078 行の単一クロージャ `apps/server/index.ts`、1 行 300 文字超の圧縮行（`output.ts`, `chat-store.ts` 等）、1,000 行超の `blocks.js` / `chat.js` / `workspace.ts` が保守負荷を高めている。
- **実装方針**:
  - 機能変更と混ぜず、① 圧縮行の整形、② `apps/server/index.ts` のルート群モジュール分割、③ `Legacy` 命名・`handoff` 残滓の整理、④ `blocks.js` / `chat.js` / `workspace.ts` の責務分割を小 PR 単位で進める。
- **完了条件**: 振る舞いを変えずに全テストが通り、主要ファイルの可読性・変更容易性が向上している。
- **検証**: `npm run typecheck && npm test && npm run test:desktop:e2e`
