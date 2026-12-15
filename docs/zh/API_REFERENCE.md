# API 路由参考手册

本文档按领域分类，列举 go-daily 中所有 API 路由。所有路由均为 `app/api/` 下的 Next.js Route Handler。

---

## 1. 教练 API (`app/api/coach/route.ts`)

基于 **OpenAI 兼容** HTTP API 的 AI 教练（默认 DeepSeek：`COACH_API_URL`、`DEEPSEEK_API_KEY`，见 `lib/env.ts`）。

### `POST /api/coach`

通过流式（SSE）返回助手回复片段。

**认证**：可选。已登录用户使用 Supabase 会话 Cookie；若客户端持有设备指纹，应附带 **`x-go-daily-device-id`**（基于权益的设备席位逻辑见 `getCoachState`）。访客须发送 **`x-go-daily-guest-device-id`**（配额更低）。

**请求体**（JSON，`CoachRequestSchema` 校验）：

**说明**：

- 落子是否正确**不由客户端传入**。服务端调用 `judgeMove(puzzle, userMove)`，结果写入系统提示词（`buildSystemPrompt`）。
- 历史消息受总字符预算 **6,000**（优先保留最新消息）限制，每条另截断至 **2,000**；在上述裁剪前最多保留最近 **6** 轮往返。
- `personaId` 可选，取值为 `tempest`、`deep-current`、`still-water`、`bedrock`、`clear-mirror` 之一（`CoachRequestSchema`）；省略时默认为 `still-water`。无法识别的值不会报错，而是按省略处理并回落到默认导师——导师只决定讲解语气，过期的 id 不值得让付费功能返回 400。导师均为虚构角色，id 不得以真实人物命名（见 `lib/coach/personas.ts` 顶部的合规说明）。

```typescript
{
  puzzleId: string;      // 最少 1 字符
  locale: "zh" | "en" | "ja" | "ko";
  userMove: { x: number; y: number };
  personaId?: string;    // 默认 still-water；未知值回落到默认
  history: Array<{       // 最少 1 条
    role: "user" | "assistant";
    content: string;
    ts: number;
  }>;
}
```

**成功响应**（`200`）：**Server-Sent Events**（`Content-Type: text/event-stream`）。正文为 SSE 的 `data:` 行，其中 JSON 可能为：

| 载荷                                 | 含义                                                                                                                                               |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{ "delta": "..." }`                 | 助手增量文本                                                                                                                                       |
| `{ "done": true, "usage": { ... } }` | 结束；`usage` 为本请求**已加计一次用量后**的快照                                                                                                   |
| `{ "error": "<code>" }`              | 流式中途失败；`<code>` 为 `upstream_error`、`timeout`、`rate_limit`、`auth_error`、`empty_reply`（模型结束时没有任何可见文字；该次调用会退还）之一 |

用量在模型开始流出 token **之前**已递增；客户端中途断开仍会扣减配额。

**JSON 错误响应**（未进入 SSE —— 在开始流之前返回）：

| 状态码          | 判定                    | 触发条件                                                                                                 |
| --------------- | ----------------------- | -------------------------------------------------------------------------------------------------------- |
| 400             | —                       | Content-Type / JSON / Schema 无效，或设备请求头超过 128 字符                                             |
| 400             | `unsafe_content`        | 历史消息触发提示词注入防护（`guardUserMessage`）                                                         |
| 400             | `message_too_long`      | 归一化后历史消息超过 2000 字符                                                                           |
| 401             | `login_required`        | 无会话且无 `x-go-daily-guest-device-id`                                                                  |
| 403             | `error: "forbidden"`    | 同源变异 / CSRF 校验失败（`parseMutationBody`）                                                          |
| 403             | `device_limit`          | 超出免费档设备限制（`getCoachState`）                                                                    |
| 403             | `coach_unavailable`     | 题目未开放教练（`getCoachAccess`）                                                                       |
| 404             | —                       | 未知 `puzzleId`                                                                                          |
| 413             | —                       | 请求体大于 **8 KB**（`MAX_BODY_BYTES`）                                                                  |
| 429             | `daily_limit_reached`   | 登录用户或访客的 **日**配额用尽，或（仅访客）**按 IP 的日**上限（`checkIpLimit`，`usage` 可能为 `null`） |
| 429             | `monthly_limit_reached` | **月**配额用尽                                                                                           |
| 429             | —                       | 通用 IP 限频（`rateLimiter`）                                                                            |
| 500             | —                       | 服务器缺少 `DEEPSEEK_API_KEY`                                                                            |
| 500             | `quota_write_failed`    | 使用量计数写入失败（DB/RPC 错误）                                                                        |
| 502 / 504 / 429 | —                       | 在返回 SSE **之前** 上游失败时的 JSON `{ "error": "..." }`（超时用 `504`）                               |

**防护**：

- `Content-Length` 上限 **8 KB**（`parseMutationBody`）与同源校验
- IP 限流（`createRateLimiter`：**生产环境**须配置 Upstash；**开发环境**可用进程内实现）
- 用户消息的提示注入检测（`guardUserMessage`）
- 输入清理（`sanitizeInput`）
- 教练准入：`coachBasicEligibleIds.json` 基础准入、`coachReadyIds.json` 完整 Coach 批准、`variationGroups.json` 变例组，再叠加 `checkCoachEligibility` / `getCoachAccess` 运行时质量校验
- 配额：`coach_usage` / `guest_coach_usage` 经 Postgres RPC 原子自增（见数据库文档）
- 访客设备用量写入 Supabase `guest_coach_usage` 仅经 `service_role`；**按 IP 的访客日上限**（`checkIpLimit`、`GUEST_IP_DAILY_LIMIT`，当前每 IP 每 UTC 日 **20** 次）在配置 Upstash 时走 **Redis**，否则为 `guestCoachUsage.ts` 进程内 `Map`。

教练和判题接口共用落子规则。非法落子返回 `400`，不会扣除教练额度或调用模型。

### `GET /api/coach`

获取当前调用方的教练用量摘要。

**认证**：可选。已登录用户可使用会话 Cookie，并可附带 `x-go-daily-device-id`。访客携带 `x-go-daily-guest-device-id` 可查询访客配额。两者皆无则 `401`。

**响应**（`200`）：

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

已登录用户的 `usage` 在权益中教练不可用时可为 `null`（`coach.available === false`）。访客在提供 `x-go-daily-guest-device-id` 时总会得到数值型访客配额对象。

**请求头**：与 POST 相同，可选 `x-go-daily-device-id` / `x-go-daily-guest-device-id`。

---

## 2. 题目 API

### `GET /{locale}/puzzles/{id}/preview.png`

按需生成 1200 × 630 PNG，仅展示初始棋形和英文题面。标题、描述及图片替代文本按页面语言显示。图片不含答案、答题记录或账号信息。未知题目返回 `404`。

### `POST /api/puzzle/attempt` (`app/api/puzzle/attempt/route.ts`)

校验用户的落子是否正确。

**认证**: 不需要（公开端点）。

**请求体** (JSON，由 `PuzzleAttemptRequestSchema` 校验):

```typescript
{
  puzzleId: string; // 1–120 字符
  userMove: {
    x: number;
    y: number;
  }
}
```

**响应** (`200`):

```json
{
  "puzzleId": "string",
  "userMove": { "x": 4, "y": 4 },
  "correct": true,
  "revealToken": "string"
}
```

棋盘左上角为 (1,1)。接口校验同源请求，按 IP 和题目限流。越界、已有棋子或自杀的落子返回 `400`。签名令牌绑定题目和本次落子，有效期为十分钟。

### `POST /api/puzzle/reveal` (`app/api/puzzle/reveal/route.ts`)

使用有效的揭示令牌查看完整正解。

**认证**: 不需要（令牌门控）。

**请求体**:

```typescript
{
  puzzleId: string;
  revealToken: string; // 来自 /api/puzzle/attempt 的签名令牌
}
```

响应包含 `correct`、`solutionNote` 和可选的 `solutionSequence`。仅当该题开放完整教练功能，且签名中的错手恰好命中已批准的变化时，才附带 `reply`。其中 `from` 是本次错手，`move` 是对方第一手应对。未绑定落子的旧令牌仍可查看正解。接口不返回其余变化和分支注释。

### `POST /api/puzzle/random` (`app/api/puzzle/random/route.ts`)

选择一题随机练习题，用于「今日题目」页内的随机练习入口。

**认证**: 不需要。

**请求体**:

```json
{
  "attemptedPuzzleIds": ["p-00001"],
  "level": "intermediate",
  "difficulty": 3,
  "tag": "tesuji"
}
```

所有字段均可选。`attemptedPuzzleIds` 优先避开已做题；`level` 按 onboarding 档位筛选，省略时为 `beginner`；`tag` 保持指定题型；`difficulty`（1–5）优先匹配精确难度，并约束在所选档位内。精确题池为空时，在同档位、同题型内回退。字段值无效时返回 `400`。

**响应** (`200`):

```json
{ "puzzleId": "string", "level": "intermediate" }
```

返回选中题目的 ID 与归一化档位。如果候选题全部已做，则允许在该候选池内重复练习；档位与题型组合没有候选时返回 `404`。客户端随后单独获取题目。

---

## 3. Stripe API (`app/api/stripe/`)

### `POST /api/stripe/checkout` (`checkout/route.ts`)

创建 Pro 订阅的 Stripe Checkout 会话。

**认证**: 需要。

**请求体**:

```typescript
{
  interval: "monthly" | "yearly";
}
```

**响应** (`200`): `{ "url": "https://checkout.stripe.com/..." }`

服务端选择价格，同价时复用未完成的会话。已有订阅仍可能扣款时返回 `409 already_subscribed`，结账尚待确认时返回 `409 checkout_pending`。限流服务异常时，结账和账单管理均返回 `503`。

### `POST /api/stripe/portal` (`portal/route.ts`)

创建 Stripe 客户门户会话，用于管理订阅。

**认证**: 需要。

**响应** (`200`): `{ "url": "https://billing.stripe.com/..." }`

### `POST /api/stripe/webhook` (`webhook/route.ts`)

按原始请求体验证 Stripe 签名。即使没有长度头也最多接收 1,000,000 字节。先在 `stripe_events` 登记再处理。已处理的重复事件返回 `200`，并发处理中返回 `503`。

`checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.paid`, `invoice.payment_failed`

从 Stripe 读取当前订阅，核对归属和价格后再授予 Pro。实付金额为正的 `invoice.paid` 可记录首次付款日期。`invoice.payment_failed` 保留 Stripe 返回的状态。处理成功后按用户退订偏好发送适用的通知。

### `GET /api/cron/stripe-reconcile`

Vercel 每日 03:00 UTC 调用此鉴权任务。每轮最多核对 40 条订阅和 40 个结账会话，补同步已完成的结账并清理已处理或过期的记录。成功返回 `synced`、`cleared`、`failed`。未授权返回 `401`，部分或全部失败返回 `503`。任务可能更新权益，不能用作健康检查。

---

## 4. 认证 API

### `GET /auth/callback` (`app/auth/callback/route.ts`)

Supabase OAuth/魔法链接回调。交换认证码获取会话，并重定向至对应语言路径。

### `POST /api/account/delete` (`app/api/account/delete/route.ts`)

删除已认证用户的账号及所有关联数据。

**认证**: 需要。

**响应** (`200`): `{ "ok": true }`

### `POST /api/auth/device` (`app/api/auth/device/route.ts`)

在解析 Stripe 订阅状态与 `manual_grants` 后，将已登录浏览器的设备登记或刷新到 `user_devices`。

**认证**：需要 Supabase 会话；同源 JSON 变异请求。

**请求体**：

```json
{ "deviceId": "client-generated-device-id" }
```

**响应** (`200`)：

```json
{
  "access": "allow-existing | allow-new",
  "deviceId": "string",
  "existingDeviceCount": 1
}
```

**错误**：`400` 设备 ID 无效（空或超过 128 字符）；`401` 未登录；`403 error: "forbidden"` 同源校验失败；`403 error: "device_limit"` 表示最终判定为 Free 且已占用设备席位；`429` IP 限频（在会话查询之前执行）；`500` 表示订阅、设备查询或写入失败。

### `POST /api/profile/training-level` (`app/api/profile/training-level/route.ts`)

将已登录用户在 Onboarding 中确定的难度档位写入 `profiles.training_level`，使“今日题目”在不同设备上都能按同一档位出题。

**认证**：需要 Supabase 会话；同源 JSON 变异请求。

**请求体**：

```json
{ "level": "beginner | intermediate | advanced" }
```

**响应** (`200`)：

```json
{ "ok": true, "level": "advanced" }
```

**错误**：`400` 档位无效；`401` 未登录；`403 error: "forbidden"` 同源校验失败；`429` IP 限频（在会话查询之前执行）；`500` 个人资料写入失败。

---

## 5. 邮件 API

### `GET|POST /email/unsubscribe` (`app/email/unsubscribe/route.ts`)

使用一次性令牌退订每日题目邮件。

**查询参数**: `token`（来自 `profiles.email_unsubscribe_token`）。

**行为**：`GET` 是邮件底部可见链接，写入 `profiles.email_opt_out = true` 后直接返回本地化确认页。`POST` 用于邮件客户端通过 `List-Unsubscribe` 与 `List-Unsubscribe-Post` header 发起的 RFC 8058 一键退订，写入 `profiles.email_opt_out = true` 后返回空响应。

### `GET /api/cron/daily-email` (`app/api/cron/daily-email/route.ts`)

Vercel Cron 处理器，发送每日题目提醒邮件。只发给近 30 天内活跃（登录过或有做题记录，见 `lib/email.ts` 的 `isRecentlyActive`）的订阅用户；其余用户计入响应里的 `inactive`，第二天再重新判断。

**认证**: 请求头 `Authorization: Bearer <CRON_SECRET>` 须与服务器环境变量 `CRON_SECRET` 一致（**切勿**在浏览器或前端打包产物中发送该令牌）。

---

## 6. 可观测性 API

### `POST /api/report-error` (`app/api/report-error/route.ts`)

客户端错误上报端点。接收来自浏览器 `error`/`unhandledrejection` 处理器的结构化错误报告。

**认证**: 不需要（公开，限流）。上报载荷可能含 **堆栈**与 URL，仅作自动化技术遥测；**勿**通过此端点提交最终用户的密钥或高敏感个人信息。

**请求体** (由 `ClientErrorReportSchema` 校验):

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

## 7. 健康检查 API

### `GET /api/health` (`app/api/health/route.ts`)

用于监控的轻量存活探测。

**认证**: 不需要。

**行为**: 若配置了 `NEXT_PUBLIC_SUPABASE_URL` 与 `NEXT_PUBLIC_SUPABASE_ANON_KEY`，则探测 `${SUPABASE_URL}/auth/v1/settings`（5 秒超时）。若未配置，则 `supabase` 标记为 `skipped`，仍返回 healthy。

**响应** (`200`): `{ "status": "healthy", "timestamp": ISO8601, "checks": { "supabase": "ok" | "error" | "skipped" } }`

**响应** (`503`): Supabase 探测失败时 `{ "status": "degraded", ... }`。

---

## 8. 管理 API (`app/api/admin/`)

仅供受信任运营人员通过站内 `/admin` 使用；依赖**仅服务端**环境变量。**切勿**在客户端代码、公开 issue 或前端可读取位置暴露 PIN、用户 ID 白名单或 Cron 密钥。

### `POST /api/admin/verify` (`verify/route.ts`)

在会话用户邮箱已列入 `ADMIN_EMAILS`（逗号分隔、不区分大小写）后校验 **PIN**。

**认证**: 需要 Supabase 会话；`user.email` 须在 `ADMIN_EMAILS` 中。

**同源**: 需要。

**请求体** (JSON): `{ "pin": string }` — 须与服务器配置的 `ADMIN_PIN` 一致（按机密运营凭证对待）。

**响应**: `200` `{ "ok": true }`；未登录 `401`；PIN 错误或邮箱不在白名单 `403`；未配置 `ADMIN_PIN` 时 `500`。

### 手动 Pro 授予 (`grants/route.ts`)

`GET` / `POST` / `DELETE` `/api/admin/grants` 与 PIN 校验**独立**：当前登录用户的 **`user.id`（UUID）** 须出现在 `ADMIN_USER_IDS`（逗号分隔的 Supabase Auth 用户 ID）中。这些路由**不**读取请求体中的 `ADMIN_PIN`。

### `GET /api/admin/grants`

列出 `manual_grants` 中的手动授予。

**认证**: 会话 `user.id` 须在 `ADMIN_USER_IDS` 中。

**响应** (`200`): `{ "grants": [{ "email", "expires_at", "granted_by", "created_at" }, ...] }`

### `POST /api/admin/grants`

按邮箱 upsert 手动授予（冲突键：`email`）。

**认证**: 会话 `user.id` 须在 `ADMIN_USER_IDS` 中。同源 POST。

**请求体**: `{ "email": string, "days": number /* 1–3650 */, "granted_by"?: string }`

**响应** (`200`): `{ "ok": true, "email", "expires_at" }`

### `DELETE /api/admin/grants`

移除一条手动授予。

**认证**: 会话 `user.id` 须在 `ADMIN_USER_IDS` 中。同源变更。

**请求体**: `{ "email": string }`

**响应** (`200`): `{ "ok": true }`

### `GET /api/admin/ops`

返回 `/admin` Operations Snapshot 的只读运营汇总：内容分层、Coach 近 30 天使用、Stripe 订阅状态与 `past_due` 宽限情况、最近 Stripe webhook 异常、近 7 天同步写入迹象。

**认证**: 会话 `user.id` 须在 `ADMIN_USER_IDS` 中。

**响应** (`200`): `{ "content", "coach", "stripe", "webhooks", "sync", "generatedAt" }`。响应不包含用户邮箱、原始消息正文、密钥或私密日志。

---

## 9. 横切关注点

### 限流

各写入端点使用 `createRateLimiter()`，行为如下：

- **`UPSTASH_REDIS_REST_URL` 与 `UPSTASH_REDIS_REST_TOKEN` 均已设置**：`UpstashRateLimiter`（Redis 后端，多实例）。
- **任一未设置**且 `NODE_ENV !== "production"`：`MemoryRateLimiter`（仅适合单进程）。
- **任一未设置**且 `NODE_ENV === "production"`：`createRateLimiter()` 返回**桩**，其 `isLimited()` **抛出错误**——生产必须配置 Upstash（见 `lib/rateLimit.ts`；非导入时抛错，`next build` 可无凭证完成）。

`MemoryRateLimiter` 对键数量上限为 50,000；超限时按插入顺序删除最旧键，并定期清理空闲键。默认：每键每 60 秒窗口内 10 次请求（可通过 `RATE_LIMIT_WINDOW_MS` / `RATE_LIMIT_MAX` 覆盖）。

判题和看答案各执行一次 Redis 脚本，先查 IP，再查该 IP 与题目组合。IP 超限时不更新单题计数。两个接口各有额度，内存限流遵循相同顺序。限流失败日志不记录原始键和服务商异常详情。

这些 key 里的 `${ip}` 是 `getClientIP`（`lib/clientIp.ts`）返回的访客地址。生产环境的链路是 访客 → Cloudflare → Vercel，而 Vercel 会用「连接到它的地址」覆盖 `x-forwarded-for`，所以在代理之后这个头里是 Cloudflare 的边缘节点。因此 `getClientIP` 只在连接地址属于 Cloudflare 公布的网段时才返回 `CF-Connecting-IP`；直接打到 Vercel 的请求无论在该头里写什么，都按它自己的连接地址计。2026-11 之前限流按边缘地址计：同一边缘节点后的访客共用一个桶，同一客户端的请求又被分散到多个桶里。

`getClientIP` 在没有转发头时回退为字符串 `"unknown"`。因此针对限频路由的测试必须为每个请求提供不同的 `x-forwarded-for`，否则整个测试文件会共用同一个桶——参见 `tests/api/coach.test.ts` 中的 `nextTestIp()`。

### 请求体解析

接受 JSON 的路由或共用 `parseMutationBody()`（统一的 Content-Type、Content-Length、CSRF、JSON 解析），或采用等价的同源校验与 JSON 解析。使用 `parseMutationBody()` 时**默认**请求体上限为 **2 KB**；`/api/coach` 为 **8 KB**；`/api/puzzle/reveal` 为 **3 KB**。`/api/stripe/checkout` 等路由使用各自实现，而非 `parseMutationBody()`。

### API 响应头

所有响应经过 `createApiResponse()`（来自 `lib/apiHeaders.ts`），设置标准化的安全头。

### 运行时

集成较重的处理器（Stripe、教练、cron、admin、题目写入等）设置 `export const runtime = "nodejs"` 以使用 Node API。`/api/health` 等轻量路由使用默认运行时。
