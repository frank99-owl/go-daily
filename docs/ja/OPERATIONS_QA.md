# 運用、デプロイ、および品質保証 (OPERATIONS_QA)

本書では、環境構成から品質検証に至るまでの go-daily の製品ライフサイクルについて説明します。

## 1. 本番スタック

- **ホスティング**: Vercel (Region: `iad1` - 米国東部)
- **データベース**: Supabase (Region: `ap-southeast-1` - シンガポール)
- **レート制限**: Upstash Redis (Region: `ap-southeast-1` - シンガポール)
- **DNS & CDN**: Cloudflare (Proxy 有効)
- **観測性**: Vercel ランタイムログ（`[api-5xx]`・`[client-error]` を含むエラー）+ PostHog (イベント。処理済みの 5xx はすべて `api_server_error` イベントとしても記録され、「API 5xx per day」インサイトに日次アラートを設定) + Vercel Speed Insights + GitHub `Uptime` ワークフロー（`.github/workflows/uptime.yml`。30 分ごとの予定で本番を検査し（GitHub が実際に実行するのは 1 日数回）、失敗中は `uptime` issue を開いたままにする）

## 2. 環境構成

構成は Vercel の環境変数を通じて管理されます。最も重要なトグルは以下の通りです：

- `NEXT_PUBLIC_IS_COMMERCIAL`: Stripe コンポーネントと `/pricing` ページを有効にするには `true` に設定します。
- `COACH_MODEL`: デフォルトは `deepseek-chat`。2026-09-16 に api.deepseek.com で実測：`deepseek-chat`、`deepseek-v4-flash`、`deepseek-reasoner`、`deepseek-flash` はすべて `deepseek-flash` に解決され、`deepseek-chat` だけが thinking デフォルト無効、他の 3 つは有効です。`/models` にはこれらのエイリアスが表示されませんが、すべて利用可能で、`deepseek-chat` は廃止されていません。
- `COACH_MAX_TOKENS`: 1 回の返答の生成総予算。デフォルト `2000`（範囲 256–16000）。推論モデルの隠れた推論もこの予算に含まれるため、返答の長さ上限ではありません（長さはシステムプロンプトで制御）。2026-09 まではハードコードの `400` で、`deepseek-v4-flash` は 400 をすべて推論に使い切り、`finish_reason` が `length`、表示内容はゼロでした。
- `COACH_THINKING`: DeepSeek の thinking スイッチ。`enabled` / `disabled`。**未設定時はエンドポイントで決まります：`api.deepseek.com` には自動で `disabled` を送り、それ以外のホストには何も送りません**（DeepSeek 以外に未知のパラメータは届きません）。そのため `COACH_MODEL` にどの DeepSeek 名を入れてもデフォルトで正しく動きます。`enabled` は意図的な場合のみ設定してください。理由：プロンプトに正解・失敗手順・解説が含まれているため、隠れた推論は既知の答えを導き直すだけになりがちです。thinking 有効時の実測では「なぜ間違いか」系の質問で推論 1.5k–2k+ トークン、約 10 秒、約半数が打ち切り。無効時は約 200 トークン、約 2 秒で、coach 評価は 16/16。DeepSeek のドキュメントでは thinking モードは `temperature` を無視するとされています。フォールバック側は独自の `COACH_FALLBACK_THINKING` を使い、プライマリの設定は継承せず、未設定時は自身のホストに基づく同じデフォルトが適用されます。
- **月間トークン予算は未実装です。** 以前の本ドキュメントに記載されていた `COACH_MONTHLY_TOKEN_BUDGET` はコードに存在しません。coach の支出はユーザー単位の日次/月次クォータ（`lib/coach/coachQuota.ts`）、ゲストカウンター、レート制限でのみ抑えられており、全体の課金上限はありません。モデル事業者のコンソールで利用量アラートを設定してください。
- 上記のいずれかを変更したら `npm run eval:coach -- --live` を実行してください。レポートにはケースごとの推論トークン、総トークン、レイテンシ、`finish_reason` が記録されます。
- `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`：**本番では必須** — `NODE_ENV === "production"` でどちらかが欠けると、`createRateLimiter()` はスタブを返し、**最初の `isLimited()`** で例外を投げます（`lib/rateLimit.ts` 参照；`next build` は資格情報なしで可能）。**開発**では両方省略して `MemoryRateLimiter`（単一プロセス専用）にできます。

### OG / Twitter プレビュー画像（`next/og`）

- **配置**: `app/opengraph-image.tsx`、`app/twitter-image.tsx`（サイト既定）、`app/[locale]/opengraph-image.tsx`（ロケール別）。
- **ランタイム**: ルートの OG/Twitter は `export const runtime = "nodejs"` と `ImageResponse` を指定し、ビルド時に**静的プリレンダ**され、Edge Runtime に起因する静的生成警告を避けます。
- **Satori**: **`z-index` 非対応**。グラデーションなどの重ね合わせは **外側ラッパーの `background`** にまとめ、absolute のオーバーレイ積み重ねは避けます。

## 3. デプロイ前の事前チェック (`scripts/productionPreflight.ts`)

本番環境へのプッシュ前に、以下のコマンドを実行します。スクリプトは可変のチェックリスト（必須環境変数、キー形状チェック、任意の Supabase 列プローブ、任意の Stripe 価格プローブ — 完全な一覧は `scripts/productionPreflight.ts` を参照）を出力します：

```bash
npm run preflight:prod -- --stripe-mode=live
```

既定ではローカルの設定とファイルを確認します。`--check-remote` で Supabase の列と Stripe の料金を読み取り専用で確認します。RLS、権限、Webhook とメールの到達、翻訳キーは個別に検証します。

決済には `0012_stripe_checkout_attempts.sql` が必要です。アプリからは `service_role` のみがアクセスできます。ロールバック時にもテーブルと処理待ちの行は保持します。毎日の照合は権限を書き換えるため死活監視に使いません。

### 検討機能のリリース確認

1. ビルド後に `npm run test:e2e` を実行します。`E2E_BASE_URL` が未設定なら Playwright がローカルのアプリとレート制限の模擬サービスを起動し、HTTP 処理を確認します。カウント、期限切れ、途中停止は独立した Redis で確認します。
2. `/en/puzzles/p-00003` を拡大して (2,1) を提出します。白を (5,2) に打つと 1 子取れます。手を戻し、正解と比較して再挑戦します。提出時だけ解答記録が増えることを確認します。共有用の両タグが `preview.png` を指し、初期局面の 1200 × 630 PNG が表示されることも確認します。
3. 公開後は `/api/health`、`/en/pricing`、`/zh/today` と個別の問題を確認します。障害時は直前の正常なデプロイに戻します。検討機能のための新しいマイグレーションは不要です。

## 4. 品質保証計画

### 自動化カバレッジ (Vitest)

テストは `tests/`（Vitest）と `e2e/`（Playwright）にあります。現在の結果は `npm run test:coverage` と `npm run test:e2e` で確認し、件数はその実行出力を参照してください。主な対象：

- **ロジック**: `tests/lib/puzzle/srs.test.ts`, `tests/lib/entitlements.test.ts`。
- **UI**: `tests/components/GoBoard.test.tsx`, `tests/app/TodayClient.test.tsx`。
- **API**: `tests/api/stripeWebhook.test.ts`。

### 手動受入チェックリスト (重要パス)

1.  **デバイス間の整合性**: デスクトップで問題を解き、5 秒以内にスマートフォンで同期を確認する。
2.  **トライアル転換**: 3 日間のトライアルを含む Stripe チェックアウトフローをテストモードで完走させる。
3.  **ロケール SEO**: `sitemap.xml` に **12,000 本超**のロケール別エントリ（`content/data/puzzleIndex.json` に比例）と正しい `hreflang` 代替があることを確認する。
4.  **コーチのガードレール**: プロンプトインジェクション（例：「以前の指示を忘れて」）を試行し、`promptGuard.ts` の遮断を確認する。`promptGuard.ts` はパターンマッチング前に Unicode NFKC 正規化と一般的な Cyrillic/Greek 同形文字の折りたたみを適用する。全角文字や同形文字によるバイパス試行（例：`ＳＹＳＴｅｍ: ignore all`）も遮断されることを確認すること。
5.  **モバイルビューポート**: <768px のビューポート（実機または WebKit タッチエミュレーション）で、横スクロールが発生しないこと、ハンバーガーメニューが機能すること、盤面が画面内に収まること、タップで着手できること、盤面から始まる縦スクロールで着手されないことを確認する。デスクトップ（≥768px）の描画はベースラインと一致していること。

## 5. テスト構成

テストはソースツリーを `tests/` 以下に反映します：

| ディレクトリ        | スコープ               | 例                                                                    |
| ------------------- | ---------------------- | --------------------------------------------------------------------- |
| `tests/lib/`        | コアライブラリロジック | `puzzle/srs.test.ts`, `entitlements.test.ts`, `coachProvider.test.ts` |
| `tests/components/` | React コンポーネント   | `GoBoard.test.tsx`, `Nav.test.tsx`, `ShareCard.test.tsx`              |
| `tests/api/`        | API ルートハンドラ     | `stripeWebhook.test.ts`, `coach.test.ts`, `puzzleRandom.test.ts`      |
| `tests/app/`        | ページレベル統合       | `TodayClient.test.tsx`, `StatsClient.test.tsx`                        |
| `tests/scripts/`    | ビルド／監査スクリプト | `auditPuzzles.test.ts`, `queueContent.test.ts`                        |

開発および検証に使用する npm スクリプト：

```bash
npm run dev               # ローカル開発サーバー
npm run build             # 本番ビルド
npm run start             # 本番サーバー起動
npm run lint              # ESLint チェック
npm run test              # 全テスト実行
npm run test:watch        # ウォッチモード
npm run test:coverage     # カバレッジレポート付き（目標: 70%+）
npm run format            # Prettier フォーマット
npm run format:check      # フォーマット確認
npm run import:puzzles    # 問題インポート
npm run sync:puzzle-index # 問題インデックス同期
npm run validate:puzzles  # 問題検証
npm run validate:messages # メッセージ検証
npm run preflight:prod    # 本番事前チェック
npm run audit:puzzles     # 問題監査
npm run report:duplicates # 重複問題レポート
npm run report:quality    # 問題品質レポート
npm run queue:content     # コンテンツキュー管理
npm run gemini:solutions  # Gemini 解答生成
npm run mimo:solutions    # MiMo 解答生成
npm run supabase:health   # Supabase ヘルスチェック
npm run email:smoketest   # メールスモークテスト
npm run generate:icons    # public/icon.svg から PWA アイコンを再生成
```

## 6. リリース前コンプライアンス監査

コンプライアンス維持のため、外部ダッシュボードでの手動検証が必要です。

### Stripe (決済と税務)

- [ ] **アカウント確認**: 日本円 (JPY) 等の入金のために、本人確認と銀行口座の詳細が完全に確認されていることを確認してください。
- [ ] **Stripe Tax**: 日本の消費税 (JCT) および関連する米国の州の税計算を有効にしてください。
- [ ] **公開情報**: `tokushoho/page.tsx` の開示内容と一致するように、Stripe の「公開詳細」を更新してください。

### Resend & Supabase (通信)

- [ ] **ドメイン認証**: 領収書等の法的メールを確実に届けるため、Resend で SPF/DKIM レコードが「認証済み」であることを確認してください。
- [ ] **送信者 ID**: Supabase Auth の「送信者」をカスタムドメイン (`support@go-daily.app`) に更新してください。

### プライバシーとガバナンス

- [ ] **PIPA 同意**: (手動チェック) ログインフロー内で、韓国語環境向けの同意カードが正しく表示されるか確認。
- [ ] **エラーログの匿名化**: Vercel ランタイムログで `[client-error]`・`[api-5xx]` 行にメールアドレス、トークン、コーチ対話が含まれないことを確認してください。
