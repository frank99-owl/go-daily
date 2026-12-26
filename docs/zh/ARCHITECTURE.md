# 技术架构与核心模块 (ARCHITECTURE)

本文件描述了 go-daily 的内部结构，反映了 `lib/` 目录的”九域分域”重构以及根目录 `proxy.ts`（Next.js 16 应用级代理）的请求处理逻辑。

## 概述

- **边缘与路由：** 页面流量经根目录 `proxy.ts` 做会话刷新、登录重定向与语言协商（`/{locale}/...`）。`app/api/` 路由不走该全局代理，自行校验（Cookie、Stripe 签名、同源/CSRF 及 JSON 请求体处理，含按需使用的 `parseMutationBody()` 等）。
- **模块化核心：** 业务逻辑位于 `lib/<domain>/`（棋盘、教练、题库、存储、Stripe 等），共享契约来自 `types/schemas.ts`。
- **本文范围：** 请求生命周期、领域划分与安全相关边界。

## 1. 全局请求生命周期 (`proxy.ts`)

所有用户侧请求都会经过根目录 `proxy.ts`（Next.js 16 应用级代理）。它在单次传递中处理四个关键任务：

1.  **Manifest 特殊处理**：拦截 PWA Manifest 请求并返回对应的版本。
2.  **豁免路径放行**：允许特定路径（静态资源、API Webhook 等）跳过全部代理逻辑。
3.  **身份刷新与认证重定向 (Auth Refresh & Redirect)**：利用 `@supabase/ssr` 在每次导航时刷新 Session Cookie，确保服务端组件 (RSC) 始终持有最新的用户状态。已加前缀路径（如 `/en/account` 等）在此进行守卫——未登录用户访问 `/account` 会被重定向至 `/login?next=...`，已登录用户访问 `/login` 会被重定向至 `/account`。
4.  **国际化协商 (Locale Negotiation)**：对于未加前缀的路径，处理 308 (永久) 重定向矩阵，确保所有路径都带有语言前缀 (`/{zh|en|ja|ko}/...`)。

**Next.js 16 范围**：全局面请求逻辑在根目录 `proxy.ts`（导出 `proxy` + `config.matcher`；Node.js 运行时）。`config.matcher` 排除 `/api/*` 与 `/auth/*`，因此 API 与 Supabase 授权回调在各自路由内完成校验（会话、Stripe 签名、同源/请求体验证等）。语言协商与 Cookie 刷新主要针对**页面**导航，而非上述前缀路径。

### 需要了解的渲染约束

**`notFound()` 需要一个未被缓冲的段。** HTTP 状态码在首次 flush 时就已提交，因此若调用 `notFound()` 的段上方存在 `loading.tsx`，404 会退化成 soft 200。所以 `app/[locale]/` 刻意不放 `loading.tsx`；需要加载态的段（`today`、`result`、`review`、`stats`、`puzzles`、`account`、`onboarding`）各自通过共享的 `PageSkeleton` 声明。优先级最低的兜底路由 `app/[locale]/[...rest]/page.tsx` 为 `force-dynamic` 并调用 `notFound()`，从而以真实 404 渲染本地化的 `not-found.tsx` 边界。

**`notFound()` 抛出时页面自身的 metadata 会被丢弃**，因此 404 的标题来自 `app/[locale]/not-found.tsx`。该边界是服务端组件（正文在 `NotFoundContent.tsx`），并从 `proxy.ts` 注入的 `x-locale` 请求头解析语言——not-found 边界拿不到路由参数。

**标题模板定义在 `app/[locale]/layout.tsx`**，为 `"%s — go-daily"`。metadata 字符串本身不能再带该后缀，否则会渲染两次。首页是例外：模板不作用于与定义它的 layout 处于同一段的 page，因此 `metadata.home.title` 是完整标题。

## 2. 核心领域模块 (`lib/`)

### `lib/env.ts` (环境变量校验)

集中式 Zod 环境变量校验器。每个领域（Coach、Stripe、Supabase、Reveal）都有独立的 Schema 和惰性单例访问器（`getCoachEnv()`、`getStripeEnv()` 等）。缺失的变量会在首次使用时抛出清晰的启动级错误，而非在路由深处产生静默 500。浏览器端 `client.ts` 与 `lib/supabase/middleware.ts`（会话刷新辅助）保留各自的 inline 校验，因为 `lib/env.ts` 仅限服务端使用。

### `lib/auth/` & `lib/supabase/`

- **双客户端策略**：针对浏览器环境使用 `client.ts`，针对 App Router 的异步服务端组件使用 `server.ts`。
- **特权服务层**：`service.ts` 使用 `service_role` 密钥绕过 RLS（行级安全），用于 Stripe Webhook 或 Cron 邮件等后台任务。

### `lib/storage/` (持久化引擎)

系统采用三态同步模型：

1.  **`anon`（仅 LocalStorage）** 游客的学习记录仅保存在当前浏览器，提交的着法仍由服务端判定。
2.  **`logged-in-online`（LocalStorage + IndexedDB 队列 + Supabase）** `syncStorage.ts` 先在本机保存，再写入按账号隔离的 IndexedDB 队列。上传成功后只移除本批已确认的记录。
3.  **`logged-in-offline`（LocalStorage + IndexedDB 队列）** 离线队列可跨刷新保留。恢复联网时只推送待上传记录，显式同步还会拉取云端历史。IndexedDB 不可用时，未上传的重试记录只在当前标签页保留。

本机学习历史仍由同一浏览器共享。旧队列没有账号标识，保留但不自动上传。Pro 复习页按个人档案时区处理已同步的作答。

### `lib/coach/` (AI 智能)

- **提示词工程**：集中在 `coachPrompt.ts`，各题共用同一套教练契约（以解析与分支信息为准、人设语气、按语言的文风段落）。
- **质量准入**：`coachEligibility.ts` 负责把题目分为 `blocked`、`thin`、`explained`、`coach-ready`，并显式返回 `hasVariationSupport`。`coachBasicEligibleIds.json`、`coachReadyIds.json`、`variationGroups.json` 分别承载基础准入、完整 Coach 批准和变例组；`getCoachAccess()` 叠加运行时质量校验。有四语言解析但缺少 `solutionSequence` / `wrongBranches` 的题目只属于解释充分，不等同于完整 AI 教练题。
- **配额与时间窗**：`coachQuota.ts` 提供按用户时区格式化日期与自然月 / 计费锚定月窗口（`formatDateInTimeZone`、`getNaturalMonthWindow`、`getBillingAnchoredMonthWindow`）。各档位的条数上限定义在 `lib/entitlements.ts`（并受 `getCoachState` 等消费）。
- **使用量计数**：登录与访客教练消息次数持久化在 Postgres；并发下通过 RPC（`try_increment_coach_usage`、`try_increment_guest_coach_usage`）原子自增，避免读改写竞态。
- **路由辅助**：`coachRouteHelpers.ts` 提供身份解析、配额校验、用量扣费/退还、上游错误分类。
- **流式处理**：`coachStreamHandler.ts` 负责 SSE 响应构建、历史裁剪、上游流式转发及错误恢复。 `CoachDialogue` 按账号或访客、题目、语言和导师分别保存完整问答。`coachRequest.ts` 在 8 KiB 内保留最近几轮完整对话和当前问题。只有在尚未输出可见内容时才能切换备用模型。
- **分析埋点**：`coachAnalytics.ts` 将教练请求完成与失败事件上报 PostHog。

### `lib/i18n/` (全球化呈现)

- **路径优先**：我们倾向于用 URL 而非 Cookie 携带语言，使搜索引擎能抓取完整的本地化站点面：当前 `sitemap.xml` 中约在 **12,000+** 条各语言 URL（静态页、题集筛选、题目详情 × 四种语言），并随 `content/data/puzzleIndex.json` 增长。
- **零飘移校验**：`scripts/validateMessages.ts` 确保 `zh`, `en`, `ja`, `ko` 之间的翻译 Key 在构建时永远保持对齐。

### `lib/board/` (棋盘逻辑)

- **核心引擎**：落子、规则判定（气、提子、打劫）以及棋盘渲染，由四个模块实现：`board.ts`、`goRules.ts`、`judge.ts`、`sgf.ts`。
- **SGF 解析**：支持完整的 SGF（Smart Game Format）导入/导出，用于棋谱记录和题目定义。

### `lib/puzzle/` (题目引擎)

- **SRS 与加载**：间隔重复（`srs.ts`、`reviewSrs.ts`）、每日选题、题集、揭示令牌、快照与状态工具等 — `lib/puzzle/` 下八个实现模块（测试位于 `tests/lib/puzzle/`）。
- **内容字段**：题目契约来自 `types/schemas.ts`。`correct` 与 `solutionNote` 支撑基础解题和结果页；`solutionSequence` 与 `wrongBranches` 支撑教练主线、错手反驳和后续变化题整理。

### `lib/entitlements.ts` 与 `lib/entitlementsServer.ts`（档位）

- **档位矩阵**：`entitlements.ts` 定义访客/免费/Pro 的教练条数、设备数、广告与同步策略，供客户端安全读取。
- **服务端合并**：`entitlementsServer.ts` 在服务端解析最终方案（Stripe + `manual_grants`，`resolveViewerPlan`），供 API 与 Server Components 使用。

### `lib/stripe/` (支付)

- **服务端 SDK 封装**：`server.ts` 封装 Stripe Node SDK，负责客户端初始化、价格 ID 解析和方案推断。
- **事件存储**：`stripeEventStore.ts` 基于 `stripe_events` 表实现幂等事件认领与过期检测。
- **Webhook 分析**：`stripeWebhookAnalytics.ts` 将订阅生命周期事件（试用、付款、取消）上报 PostHog。
- **Webhook 邮件**：`stripeWebhookEmail.ts` 通过 Resend 发送事务性邮件（订阅生效、扣款失败）。
- **Webhook 工具**：`stripeWebhookHelpers.ts` 包含共享工具函数（ID 提取、时间戳转换、周期结束计算）。

### `lib/posthog/` (数据分析)

- **服务端追踪**：从服务端进行 PostHog 事件追踪，使用类型化的事件定义确保分析一致性。
- **隐私保护**：事件在离开服务端前通过 `beforeSend` 钩子过滤，剥离敏感用户数据。

## 3. 数据流：练习记录的生命周期

1. 在 `PuzzleBoard` 选点，确认后才向 `/api/puzzle/attempt` 提交。棋盘、判题和教练统一使用 `lib/board/position.ts` 的 `checkMove`。
2. 服务端为合法落子判题并签发绑定题号和坐标的十分钟凭证。`/api/puzzle/reveal` 验签后返回正解。命中审核通过的错招时可附带第一手应对。
3. 答题记录优先保存在本地。存储受限时，游客可在刷新前用内存中的记录复盘。导出备份不含临时凭证。
4. 已登录用户通过 `syncStorage` 将记录写入 IndexedDB 队列，再同步至 Supabase。同步数据不含临时凭证，去重键仍为 `puzzleId-solvedAtMs`。
5. `ResultBoard` 在内存里保存试下和正解演示。悔棋、对照不改变原答题记录和复习安排。需要时才加载教练。

## 4. 法律与合规域 (Legal & Compliance)

法律要求被视为**内容资产 (Content Assets)** 而非硬编码逻辑，这使得我们能够根据不同管辖区的要求进行快速调整。

- **唯一事实源**: `app/[locale]/legal/_content.ts` 集中管理所有多语言法律文本。
- **动态公示**: 系统架构支持根据用户的当前语言环境及统一支柱结构渲染组件。
- **区域集成**: 特定地区的合规要求（如日本的特商法或韩国的 PIPA）已作为统一内容块集成于三大支柱之中。

- **数据驻留策略**: 文档明确记录了数据流向新加坡 (Supabase) 和美国 (Vercel)，以满足跨境披露法律（如 PIPA/GDPR）的要求。

## 5. 安全与基础设施

- RLS 按归属限制用户数据。客户端无权访问 `stripe_checkout_attempts`、`stripe_events`、`guest_coach_usage` 等内部表。列检查之外还需单独核对权限和策略。
- **隐私脱敏**：AI 对话不会发送到分析平台。PostHog 只接收白名单属性的显式事件；客户端错误报告在 `/api/report-error` 写入日志前由 `lib/redact.ts` 脱敏。
- **Unicode 规范化**：提示词防护会在模式匹配前进行 NFKC 规范化，并折叠常见 Cyrillic/Greek 同形字符。
- **路由层安全**：`proxy.ts` 刷新 Supabase 会话 Cookie，并守卫带语言前缀的**页面**（如 `/account`、`/login`）。`/api/*` 不在 proxy 的 matcher 内，Stripe、教练、管理与题目等路由自行校验会话、令牌或签名。
- **速率限制**：`lib/rateLimit.ts` — 同时设置 `UPSTASH_REDIS_REST_URL` 与 `UPSTASH_REDIS_REST_TOKEN` 时使用 `UpstashRateLimiter`；非生产环境否则使用 `MemoryRateLimiter`。当 **`NODE_ENV === "production"`** 且缺少 Upstash 变量时，`createRateLimiter()` 返回**桩**，其 `isLimited()` **首次被调用时抛出**（非模块加载时，便于构建期采集页面数据；有流量后须配置 Redis）。`MemoryRateLimiter` 对键数量设上限（5 万），超出时淘汰最早插入的键，并定期清理空闲键。

---

**相关文档**:

- [API 路由参考](API_REFERENCE.md) — 完整路由目录，含请求/响应 Schema。
- [数据库 Schema](DATABASE_SCHEMA.md) — Supabase 表定义、索引与 RLS 策略。
