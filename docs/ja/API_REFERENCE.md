# APIルートリファレンス

本文書では、go-dailyの全APIルートをドメイン別にまとめています。すべてのルートは`app/api/`配下のNext.jsルートハンドラです。

---

## 1. コーチAPI（`app/api/coach/route.ts`）

**OpenAI 互換** HTTP API による AI コーチング（既定は DeepSeek：`COACH_API_URL`、`DEEPSEEK_API_KEY`。`lib/env.ts` 参照）。

### `POST /api/coach`

アシスタントの返信は **SSE（Server-Sent Events）** でストリーミングされます。

**認証**: 任意。ログインユーザーは Supabase セッション Cookie を使用。**端末フィンガープリントがあるクライアントは `x-go-daily-device-id` を送信**（権限ベースの端末席ロジック `getCoachState`）。ゲストは **`x-go-daily-guest-device-id` が必要**（より低いクォータ）。

**リクエストボディ**（JSON、`CoachRequestSchema`）:

**注**:

- **正解／不正解はリクエストに含めません**。サーバー側で `judgeMove(puzzle, userMove)` を実行し、結果はシステムプロンプト（`buildSystemPrompt`）に渡します。
- 履歴は合計 **6,000** 文字（新しいメッセージ優先）＋ メッセージごと最大 **2,000** 文字に制限。その前に最大 **6** 往復まで保持されます。
- `personaId` は任意で、`tempest`、`deep-current`、`still-water`、`bedrock`、`clear-mirror` のいずれか（`CoachRequestSchema`）。省略時は `still-water`。認識できない値でもリクエストは失敗せず、省略扱いとしてデフォルトにフォールバックします。メンターは解説の語り口を選ぶだけなので、古い id のために有料機能を 400 にする価値はありません。メンターはすべて架空のキャラクターであり、id に実在の人物名を使ってはいけません（`lib/coach/personas.ts` 冒頭のコンプライアンス注記を参照）。

```typescript
{
  puzzleId: string;      // min 1 char
  locale: "zh" | "en" | "ja" | "ko";
  userMove: { x: number; y: number };
  personaId?: string;    // デフォルトは still-water、未知の値はフォールバック
  history: Array<{       // min 1 entry
    role: "user" | "assistant";
    content: string;
    ts: number;
  }>;
}
```

**成功**（`200`）:`Content-Type: text/event-stream`。SSE の `data:` 行の JSON は次のとおりです。

| ペイロード                           | 意味                                                                                                                                                                             |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{ "delta": "..." }`                 | アシスタントの部分テキスト                                                                                                                                                       |
| `{ "done": true, "usage": { ... } }` | 終了。このリクエストで **1 回カウント済み後** のクォータ                                                                                                                         |
| `{ "error": "<code>" }`              | ストリーム途中失敗。`<code>` は `upstream_error` / `timeout` / `rate_limit` / `auth_error` / `empty_reply`（モデルが可視テキストなしで終了。その呼び出しは返還される）のいずれか |

モデル送信の前に利用回数が加算されます。切断してもその回は消費されます。

**JSON エラー**（SSE 開始前）:

| ステータス      | 条件                                                                                            |
| --------------- | ----------------------------------------------------------------------------------------------- |
| 400             | Content-Type／JSON／スキーマ不正、または端末ヘッダーが 128 文字超                               |
| 400             | `unsafe_content` … 履歴メッセージがプロンプトインジェクション防御に抵触（`guardUserMessage`）   |
| 400             | `message_too_long` … 正規化後の履歴メッセージが 2000 文字超                                     |
| 401             | `login_required` … セッションもゲストヘッダーも無い                                             |
| 403             | `forbidden` … 同一オリジン／CSRF（`parseMutationBody`）                                         |
| 403             | `device_limit` … `getCoachState` で端末制限                                                     |
| 403             | `coach_unavailable` … パズルがコーチ非対応（`getCoachAccess`）                                  |
| 404             | 未知の `puzzleId`                                                                               |
| 413             | ボディが **8 KB** 超（`MAX_BODY_BYTES`）                                                        |
| 429             | `daily_limit_reached` … **日次**または（ゲストのみ）**IP 日次**（`usage` が `null` の場合あり） |
| 429             | `monthly_limit_reached`                                                                         |
| 429             | 汎用 IP レート制限                                                                              |
| 500             | `DEEPSEEK_API_KEY` 未設定                                                                       |
| 500             | `quota_write_failed` … 使用量カウント書き込み失敗（DB/RPC エラー）                              |
| 502 / 504 / 429 | SSE に入る前のプロバイダ失敗で JSON `{ "error": "..." }`（タイムアウトは `504`）                |

**ガード**:

- ボディ **8 KB** 上限と同一オリジン（`parseMutationBody`）、IP レート制限（`createRateLimiter`：**本番**は Upstash 必須、**開発**のみインメモリ）、`guardUserMessage`、`sanitizeInput`、`coachBasicEligibleIds.json` / `coachReadyIds.json` / `variationGroups.json` に加え `checkCoachEligibility` / `getCoachAccess` による実行時チェック、クォータ（Postgres RPC による原子カウント — Database Schema 参照）。ゲストのデバイス別行は `service_role` のみ。**ゲスト IP 日次上限**（`checkIpLimit`、`GUEST_IP_DAILY_LIMIT`、現状 20/IP/UTC 日）は Upstash 設定時は Redis、未設定時は `guestCoachUsage.ts` のインメモリ `Map`。

コーチと解答判定では同じ着手ルールを使います。着手が違法な場合は `400` を返し、コーチの利用回数を消費せず、モデルも呼び出しません。

### `GET /api/coach`

呼び出し元のコーチ使用量サマリー。

**認証**: 任意。ログイン時は Cookie、`x-go-daily-device-id` 可。ゲストは `x-go-daily-guest-device-id`。どちらも無ければ `401`。

**レスポンス**（`200`）:

```json
{
  "usage": {
    "plan",
    "dailyLimit",
    "monthlyLimit",
    "dailyUsed",
    "monthlyUsed",
    "dailyRemaining",
    "monthlyRemaining",
    "timeZone",
    "monthWindowKind",
    "monthWindowStart",
    "monthWindowEnd",
    "billingAnchorDay"
  }
}
```

ログインユーザーで `coach.available === false` のとき `usage` は `null` になり得ます。ゲストはヘッダーがある場合常にオブジェクトです。

---

## 2. パズルAPI

### `GET /{locale}/puzzles/{id}/preview.png`

初期局面と英語の設問を示す 1200 × 630 の PNG を必要に応じて生成します。タイトル、説明、代替テキストはページの言語を使います。画像に正解や解答履歴、アカウント情報は含みません。問題がなければ `404` を返します。

### `POST /api/puzzle/attempt`（`app/api/puzzle/attempt/route.ts`）

ユーザーの着手をパズルの正解に対してバリデーションする。

**認証**: 不要（公開エンドポイント）。

**リクエストボディ**（JSON、`PuzzleAttemptRequestSchema`でバリデーション）:

```typescript
{
  puzzleId: string; // 1–120 chars
  userMove: {
    x: number;
    y: number;
  }
}
```

**レスポンス**（`200`）:

```json
{
  "puzzleId": "string",
  "userMove": { "x": 4, "y": 4 },
  "correct": true,
  "revealToken": "string"
}
```

盤の左上は (1,1) です。同一オリジンを確認し、IP と問題ごとに回数を制限します。盤外、着石済みの点、自殺手には `400` を返します。署名付きトークンは問題と着手に紐づき、10 分間有効です。

### `POST /api/puzzle/reveal`（`app/api/puzzle/reveal/route.ts`）

有効なリビールトークンを使用して、パズルの完全な解答を表示する。

**認証**: 不要（トークンによるゲート付き）。

**リクエストボディ**:

```typescript
{
  puzzleId: string;
  revealToken: string; // signed token from /api/puzzle/attempt
}
```

応答は `correct`、`solutionNote`、任意の `solutionSequence` を含みます。コーチ対応の問題で、署名された着手が承認済みの失敗図と一致した場合のみ、`reply` の `from` にその着手、`move` に相手の最初の応手を返します。着手を含まない旧トークンでも正解を確認できます。他の変化や注釈は返しません。

### `POST /api/puzzle/random`（`app/api/puzzle/random/route.ts`）

Today ページ内のランダム練習アクションで使うランダム練習問題を選択する。

**認証**: 不要。

**リクエストボディ**:

```json
{
  "attemptedPuzzleIds": ["p-00001"],
  "level": "intermediate",
  "difficulty": 3,
  "tag": "tesuji"
}
```

すべて任意。`attemptedPuzzleIds` は未挑戦の問題を優先する。`level` は onboarding の難度帯を指定し、省略時は `beginner`。`tag` は題型を維持する。`difficulty`（1–5）は指定帯内に制限して一致する難度を優先し、候補がなければ同じ帯・題型内で選ぶ。無効な値は `400`。

**レスポンス**（`200`）:

```json
{ "puzzleId": "string", "level": "intermediate" }
```

選択した問題 ID と正規化したレベルを返す。候補がすべて挑戦済みなら同じ候補内で再挑戦を許可する。指定帯・題型に候補がなければ `404`。クライアントはその後、問題を別途取得する。

---

## 3. Stripe API（`app/api/stripe/`）

### `POST /api/stripe/checkout`（`checkout/route.ts`）

Proプランのサブスクリプション向けStripe Checkoutセッションを作成する。

**認証**: 必須。

**リクエストボディ**:

```typescript
{
  interval: "monthly" | "yearly";
}
```

**レスポンス**（`200`）: `{ "url": "https://checkout.stripe.com/..." }`

サーバーが料金を選び、同じ料金の未完了セッションを再利用します。既存契約に請求の可能性がある場合は `409 already_subscribed`、決済確認中は `409 checkout_pending` を返します。レート制限サービスの障害時は決済と請求管理の両方で `503` を返します。

### `POST /api/stripe/portal`（`portal/route.ts`）

サブスクリプション管理用のStripe Customer Portalセッションを作成する。

**認証**: 必須。

**レスポンス**（`200`）: `{ "url": "https://billing.stripe.com/..." }`

### `POST /api/stripe/webhook`（`webhook/route.ts`）

生のリクエスト本文で Stripe 署名を検証します。長さのヘッダーがなくても上限は 1,000,000 バイトです。処理前に `stripe_events` に登録し、処理済みの重複は `200`、並行処理中は `503` を返します。

`checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`, `invoice.payment_failed`

Stripe から現在の契約を取得し、所有者と料金を確認して Pro を付与します。実際の支払額が正の `invoice.paid` で初回支払日を記録できます。`invoice.payment_failed` では Stripe の状態を維持します。処理後の通知は配信停止の設定に従います。

### `GET /api/cron/stripe-reconcile`

Vercel が毎日 03:00 UTC に認証付きで実行します。契約と決済セッションを各 40 件まで確認し、未反映の決済を同期して、処理済みまたは期限切れの予約を整理します。成功時は `synced`、`cleared`、`failed`、未認証時は `401`、一部または全体の失敗時は `503` を返します。権限が変わることがあるため死活監視には使いません。

---

## 4. 認証API

### `GET /auth/callback`（`app/auth/callback/route.ts`）

Supabase OAuth／マジックリンクコールバック。認証コードをセッションに交換し、適切なロケールプレフィックス付きページにリダイレクトする。

### `POST /api/account/delete`（`app/api/account/delete/route.ts`）

認証済みユーザーのアカウントと関連するすべてのデータを削除する。

**認証**: 必須。

**レスポンス**（`200`）: `{ "ok": true }`

### `POST /api/auth/device`（`app/api/auth/device/route.ts`）

Stripe の購読状態と `manual_grants` から実効プランを解決したうえで、ログイン中ブラウザの端末を `user_devices` に登録または更新する。

**認証**: Supabase セッション必須。同一オリジンの JSON 変更リクエスト。

**リクエストボディ**:

```json
{ "deviceId": "client-generated-device-id" }
```

**レスポンス**（`200`）:

```json
{
  "access": "allow-existing | allow-new",
  "deviceId": "string",
  "existingDeviceCount": 1
}
```

**エラー**: `400` 端末 ID 不正（空または 128 文字超）；`401` 未認証；`403 error: "forbidden"` 同一オリジンガード失敗；`403 error: "device_limit"` 実効プランが Free で既に端末席を使用中；`429` IP レート制限（セッション参照より前に判定）；`500` 購読・端末検索・upsert 失敗。

### `POST /api/profile/training-level`（`app/api/profile/training-level/route.ts`）

認証済みユーザーが Onboarding で確定した難易度帯を `profiles.training_level` に保存し、別端末でも「今日の問題」が同じレベル帯で出題されるようにする。

**認証**: Supabase セッション必須。同一オリジンの JSON 変更リクエスト。

**リクエストボディ**:

```json
{ "level": "beginner | intermediate | advanced" }
```

**レスポンス**（`200`）:

```json
{ "ok": true, "level": "advanced" }
```

**エラー**: `400` レベル不正；`401` 未認証；`403 error: "forbidden"` 同一オリジンガード失敗；`429` IP レート制限（セッション参照より前に判定）；`500` プロフィール upsert 失敗。

---

## 5. メールAPI

### `GET|POST /email/unsubscribe`（`app/email/unsubscribe/route.ts`）

ワンタイムトークンを使用して、毎日のパズルメールの配信を停止する。

**クエリパラメータ**: `token`（`profiles.email_unsubscribe_token`から取得）。

**挙動**: `GET` はメール本文下部の表示リンクで、`profiles.email_opt_out = true` を設定した後、ローカライズされた確認ページを返します。`POST` はメールクライアントが `List-Unsubscribe` / `List-Unsubscribe-Post` ヘッダーから実行する RFC 8058 のワンクリック配信停止で、`profiles.email_opt_out = true` を設定して空レスポンスを返します。

### `GET /api/cron/daily-email`（`app/api/cron/daily-email/route.ts`）

毎日のパズルリマインダーメール送信用のVercel Cronハンドラ。送信対象は過去 30 日以内にアクティブ（ログインまたは解答記録あり。`lib/email.ts` の `isRecentlyActive`）な購読ユーザーのみで、それ以外はレスポンスの `inactive` に計上され、翌日に再判定されます。

**認証**: `Authorization: Bearer <CRON_SECRET>` をサーバーの `CRON_SECRET` と一致させること（ブラウザやクライアントバンドルに埋め込まない）。

---

## 6. 可観測性API

### `POST /api/report-error`（`app/api/report-error/route.ts`）

クライアントサイドのエラー報告エンドポイント。ブラウザの`error`／`unhandledrejection`ハンドラからの構造化エラー報告を受け付ける。

**認証**: 不要（公開・レート制限あり）。ペイロードに**スタックトレース**や URL が含まれる場合がある — 自動テレメトリ専用とし、エンドユーザーの秘密や高感度の個人データを送らないこと。

**リクエストボディ**（`ClientErrorReportSchema`でバリデーション）:

```typescript
{
  message: string;
  stack?: string;
  url: string;
  timestamp: number;
  userAgent: string;
  locale?: "zh" | "en" | "ja" | "ko";
  puzzleId?: string;
}
```

---

## 7. ヘルスチェック API

### `GET /api/health` (`app/api/health/route.ts`)

監視向けの軽量ヘルスチェック。

**認証**: 不要。

**挙動**: `NEXT_PUBLIC_SUPABASE_URL` と `NEXT_PUBLIC_SUPABASE_ANON_KEY` が設定されていれば `${SUPABASE_URL}/auth/v1/settings` をプローブ（5秒タイムアウト）。未設定なら `supabase` は `skipped` となり healthy を返す。

**レスポンス**（`200`）: `{ "status": "healthy", "timestamp": ISO8601, "checks": { "supabase": "ok" | "error" | "skipped" } }`

**レスポンス**（`503`）: Supabase プローブ失敗時 `{ "status": "degraded", ... }`。

---

## 8. 管理 API (`app/api/admin/`)

アプリ内 `/admin` 向けの運用限定ルート。**サーバー専用**の環境変数に依存する。PIN、ユーザー ID 許可リスト、Cron シークレットをクライアントコード・公開チャネル・フロントのバンドルに含めないこと。

### `POST /api/admin/verify` (`verify/route.ts`)

ログイン中ユーザーのメールが `ADMIN_EMAILS`（カンマ区切り・大小文字無視）に含まれたうえで **PIN** を検証する。

**認証**: Supabase セッション必須。`user.email` が `ADMIN_EMAILS` に一致すること。

**同一オリジン**: 必須。

**リクエストボディ**（JSON）: `{ "pin": string }` — サーバー設定の `ADMIN_PIN` と一致（運用者秘密として扱う）。

**レスポンス**: `200` `{ "ok": true }`；未ログイン `401`；PIN 不一致・メール非許可 `403`；`ADMIN_PIN` 未設定 `500`。

### 手動 Pro 付与（`grants/route.ts`）

`GET` / `POST` / `DELETE` `/api/admin/grants` は PIN 検証とは**別**。**`user.id`（UUID）** が `ADMIN_USER_IDS`（カンマ区切りの Supabase auth ユーザー ID）に含まれる必要がある。これらのルートは `ADMIN_PIN` を読まない。

### `GET /api/admin/grants`

`manual_grants` を一覧する。

**認証**: セッション `user.id` が `ADMIN_USER_IDS` に含まれること。

**レスポンス**（`200`）: `{ "grants": [{ "email", "expires_at", "granted_by", "created_at" }, ...] }`

### `POST /api/admin/grants`

メールをキーに手動付与を upsert（`onConflict: email`）。

**認証**: セッション `user.id` が `ADMIN_USER_IDS` に含まれること。同一オリジン POST。

**リクエストボディ**: `{ "email": string, "days": number /* 1–3650 */, "granted_by"?: string }`

**レスポンス**（`200`）: `{ "ok": true, "email", "expires_at" }`

### `DELETE /api/admin/grants`

手動付与を削除する。

**認証**: セッション `user.id` が `ADMIN_USER_IDS` に含まれること。同一オリジンのミュテーション。

**リクエストボディ**: `{ "email": string }`

**レスポンス**（`200`）: `{ "ok": true }`

### `GET /api/admin/ops`

`/admin` の Operations Snapshot で使用される読み取り専用の運用サマリーを返します：コンテンツ層、過去30日間のコーチ使用状況、Stripeの購読状態および `past_due` の猶予状況、最近の Stripe webhook の問題、過去7日間の同期書き込みの兆候。

**認証**: セッション `user.id` が `ADMIN_USER_IDS` に含まれていること。

**レスポンス** (`200`): `{ "content", "coach", "stripe", "webhooks", "sync", "generatedAt" }`。レスポンスには、ユーザーのメールアドレス、生メッセージ本文、シークレット、プライベートログは含まれません。

---

## 9. 横断的な共通事項

### レート制限

書き込み系エンドポイントは`createRateLimiter()`を使い、挙動は次のとおりです。

- **`UPSTASH_REDIS_REST_URL` と `UPSTASH_REDIS_REST_TOKEN` の両方が設定されている**: `UpstashRateLimiter`（Redis、マルチインスタンス）。
- **どちらか欠け、`NODE_ENV !== "production"`**: `MemoryRateLimiter`（同一プロセス内のみ）。
- **どちらか欠け、`NODE_ENV === "production"`**: `createRateLimiter()` は**スタブ**を返し、`isLimited()` が**例外を投げる** — 本番では Upstash 必須（`lib/rateLimit.ts` 参照；インポート時ではなく、`next build` は Upstash なしで完了可）。

`MemoryRateLimiter` はキー数上限 50,000。超過時は挿入順で最古キーを削除し、定期的にアイドルキーを掃除。既定: キーあたり 60 秒ウィンドウで 10 リクエスト（`RATE_LIMIT_WINDOW_MS` / `RATE_LIMIT_MAX` で上書き可能）。

判定と解答表示ではそれぞれ 1 回の Redis スクリプトで、IP、次に IP と問題の組み合わせを確認します。IP の上限に達した場合、問題別のカウンターは変わりません。ルートごとに枠を分け、メモリでも同じ順序で確認します。エラー時にキーやサービスのエラー詳細はログに残しません。

これらのキーの `${ip}` は `getClientIP`（`lib/clientIp.ts`）が返す訪問者のアドレスです。本番は 訪問者 → Cloudflare → Vercel という経路で、Vercel は `x-forwarded-for` を「自分に接続してきたアドレス」で上書きするため、プロキシの背後ではこのヘッダーは Cloudflare のエッジを指します。そのため `getClientIP` は、接続元が Cloudflare の公開レンジ内にある場合に限って `CF-Connecting-IP` を返します。Vercel へ直接送られたリクエストは、このヘッダーに何を入れても自身の接続元アドレスで扱われます。2026-11 まではレート制限がエッジのアドレスをキーにしており、同じエッジの背後の訪問者が 1 つのバケットを共有し、1 クライアントのリクエストは複数のバケットに分散していました。

`getClientIP` は転送ヘッダーが無い場合に文字列 `"unknown"` を返します。レート制限付きルートのテストはリクエストごとに異なる `x-forwarded-for` を送る必要があります（`tests/api/coach.test.ts` の `nextTestIp()` を参照）。

### ボディパース

JSON を受け取るルートは、`parseMutationBody()`（共通の Content-Type / Content-Length / CSRF / JSON 処理）を使うか、同等の同一オリジン＋JSON 解析を行う。`parseMutationBody()` 使用時の既定上限は **2 KB**。`/api/coach` は **8 KB**、`/api/puzzle/reveal` は **3 KB**。`/api/stripe/checkout` などは `parseMutationBody()` ではなくルート固有の解析を使う。

### APIレスポンスヘッダー

すべてのレスポンスは`lib/apiHeaders.ts`の`createApiResponse()`を通過し、標準化されたセキュリティヘッダーが設定される。

### ランタイム

Stripe・コーチ・cron・admin・パズル書き込みなど統合の重いハンドラは `export const runtime = "nodejs"` を指定する。`/api/health` のような軽量ルートはデフォルトランタイムを使用する。
