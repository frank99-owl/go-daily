# 运维、部署与质量保障 (OPERATIONS_QA)

本文件描述了 go-daily 从环境配置到质量验证的生产全生命周期。

发布窗口的逐步操作、回滚方式、关键监控和外部状态页见 [发布 Runbook](RELEASE_RUNBOOK.md)。

## 1. 生产环境技术栈

- **托管**: Vercel (Region: `iad1` - 美国东部)
- **数据库**: Supabase (Region: `ap-southeast-1` - 新加坡)
- **限流**: Upstash Redis (Region: `ap-southeast-1` - 新加坡)
- **DNS & CDN**: Cloudflare (开启 Proxy)
- **观测**: Vercel 运行日志（错误，含 `[api-5xx]`、`[client-error]` 日志行）+ PostHog (事件；每个已处理的 5xx 同时记为 `api_server_error` 事件，「API 5xx per day」insight 配有每日告警) + Vercel Speed Insights + GitHub `Uptime` workflow（`.github/workflows/uptime.yml`，按每 30 分钟的计划探测生产环境（GitHub 实际每天只执行几次），失败期间保持一个 `uptime` issue 打开）

## 2. 环境配置

配置通过 Vercel 环境变量管理。关键开关包括：

- `NEXT_PUBLIC_IS_COMMERCIAL`: 设为 `true` 以开启 Stripe 组件和 `/pricing` 页面。
- `COACH_MODEL`: 默认为 `deepseek-chat`。2026-09-16 对 api.deepseek.com 实测：`deepseek-chat`、`deepseek-v4-flash`、`deepseek-reasoner`、`deepseek-flash` 都解析为 `deepseek-flash`；其中 `deepseek-chat` 默认关闭 thinking，其余三个默认开启。`/models` 列表不列出这些别名，但它们均可用——`deepseek-chat` 并未退役。
- `COACH_MAX_TOKENS`: 单次回复的生成总预算，默认 `2000`（范围 256–16000）。推理模型的隐藏推理也计入这个预算，所以它不是回复长度上限——长度由系统提示词控制。2026-09 之前硬编码为 `400`：`deepseek-v4-flash` 会把 400 全部花在推理上，`finish_reason` 为 `length`，可见内容为零。
- `COACH_THINKING`: DeepSeek 的 thinking 开关，取值 `enabled` / `disabled`。**不设置时按端点决定：`api.deepseek.com` 自动发送 `disabled`，其他主机什么都不发送**（非 DeepSeek 端点不会收到未知参数），因此无论 `COACH_MODEL` 填哪个 DeepSeek 名称，默认都是正确配置。只有明确需要推理时才设为 `enabled`，原因：提示词已包含正解、错招分支和解析，隐藏推理主要在重复推导已知答案；实测开启时「为什么下错」类问题推理 1.5k–2k+ token、约 10 秒且约半数被截断，关闭后约 200 token、约 2 秒，coach 评测 16/16 通过。另外 DeepSeek 文档说明 thinking 模式不支持 `temperature`。备用端点使用独立的 `COACH_FALLBACK_THINKING`，不继承主端点设置，未设置时同样按其自身主机决定默认值。
- **月度 token 预算上限尚未实现。** 此前文档描述的 `COACH_MONTHLY_TOKEN_BUDGET` 在代码中并不存在。目前 coach 开销仅受用户级日/月配额（`lib/coach/coachQuota.ts`）、游客计数与速率限制约束，没有全局账单硬上限——请在模型服务商控制台设置用量告警。
- 修改以上任一项后运行 `npm run eval:coach -- --live`，报告会记录每个用例的推理 token、总 token、延迟和 `finish_reason`。
- `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`：**生产环境必填** — 当 `NODE_ENV === "production"` 且缺少任一时，`createRateLimiter()` 返回桩，**首次**调用 `isLimited()` 时抛出错误（见 `lib/rateLimit.ts`；`next build` 可不配凭证）。**开发环境**可两者都不配置以使用 `MemoryRateLimiter`（仅适合单进程）。

### OG / Twitter 预览图（`next/og`）

- **位置**：`app/opengraph-image.tsx`、`app/twitter-image.tsx`（全站默认），以及 `app/[locale]/opengraph-image.tsx`（按语言）。
- **运行时**：根级 OG/Twitter 使用 `export const runtime = "nodejs"` 配合 `ImageResponse`，以便在构建阶段**静态预渲染**，并避免 Edge Runtime 关于静态生成的告警。
- **Satori 限制**：渲染器**不支持** `z-index`；层次背景请叠在**最外层容器的 `background`** 上，勿用多层 absolute 叠加。

## 3. 部署预检与本地生产烟测 (`scripts/productionPreflight.ts`)

P2-C 已完成本地生产烟测首轮落地。默认预检必须只做 dry-run、mock、静态分析或可控 HTTP smoke，不部署、不真实发送邮件、不真实创建 Stripe 支付、不访问或修改外部系统。

本地发布前先运行：

```bash
npm run preflight:prod
```

在明确发布窗口并获得单独审批后，才运行会访问外部服务的 live 检查。脚本会输出可变的检查清单（必填环境变量、密钥形态校验、可选的 Supabase 列探测、可选的 Stripe 价格探测——完整项见 `scripts/productionPreflight.ts`）：

```bash
npm run preflight:prod -- --check-remote --stripe-mode=live
```

默认预检只检查本地配置和文件。`--check-remote` 只读核对 Supabase 表列和 Stripe 价格。RLS 策略、授权、Webhook 投递、邮件投递和翻译键需分别验证。

结账依赖 `0012_stripe_checkout_attempts.sql`，只有 `service_role` 可通过应用访问。回滚代码时保留表和待处理记录。每日对账会写入权益，不能作为探活接口。

`npm run email:smoketest` 默认同样是本地 dry-run：只检查 `RESEND_API_KEY` / `EMAIL_FROM` 是否存在以及 sender 形态，不查询 Resend、不发信。只有在单独审批后才使用：

```bash
npm run email:smoketest -- --check-remote
```

真实发送测试邮件必须额外显式传入 `--send-test=<address>`，不属于 P2-C 本地烟测范围。

为保证本地构建可重复，根布局不使用 `next/font/google` 的构建期字体下载；英文字体使用 system-first CSS 变量，CJK 字体仍通过运行时非阻塞 `<link>` 做可选增强。

### P2-D AI 安全、成本与隐私验证

P2-D 的验证必须保持本地、mock、静态分析或单元测试边界；不得发送真实 PostHog 事件，不得访问真实 DeepSeek/Stripe/Supabase/Resend 服务，不得输出 secrets。

```bash
npm run test -- tests/lib/promptGuard.test.ts tests/api/coach.test.ts tests/lib/posthog/eventTypes.test.ts tests/lib/posthog/server.test.ts
npm run test -- tests/lib/redact.test.ts tests/api/report-error.test.ts
npm run validate:messages
npm run lint
npx tsc --noEmit
```

审计重点：

- `promptGuard.ts`：覆盖普通注入、全角、同形字符、零宽字符、标点/空格拆分等红队样例。
- `/api/coach`：确认 promptGuard 拦截发生在题目查询、配额写入和模型调用之前；确认请求体、历史上下文、输出 token、超时、配额、限流和失败回滚均有边界。
- `lib/posthog/server.ts`：确认服务端 distinctId 哈希后发送，且敏感属性 key/value 会阻断事件。
- `lib/redact.ts`、`/api/report-error`、`lib/apiHeaders.ts`：确认客户端错误报告写入日志前会清理邮箱、URL query/hash 和 token；API 5xx 只记录状态码和错误码（`[api-5xx]`）。

### 复盘功能发布验收

1. 构建后执行 `npm run test:e2e`。未设置 `E2E_BASE_URL` 时，Playwright 启动本地应用和模拟限流服务。这组测试验证 HTTP 流程。计数、过期和提前终止需在隔离的 Redis 实例上验证。
2. 打开 `/en/puzzles/p-00003`，放大后提交 (2,1)。试下白棋 (5,2) 应提一子。悔棋、对照正解、重做原题，确认只有提交才增加记录。核对两种社交图片标签均指向 `preview.png`，图片为 1200 × 630 的初始棋形。
3. 部署后检查 `/api/health`、`/en/pricing`、`/zh/today` 和单题页。需要回滚时选择上一个健康部署。复盘功能不需要新迁移。

## 4. 质量保障计划

### 自动化覆盖 (Vitest)

测试文件位于 `tests/`（Vitest）与 `e2e/`（Playwright）。用 `npm run test:coverage` 和 `npm run test:e2e` 获取当前验证结果，测试数量以当次运行输出为准。主要覆盖：

- **逻辑**: `tests/lib/puzzle/srs.test.ts`, `tests/lib/entitlements.test.ts`。
- **UI**: `tests/components/GoBoard.test.tsx`, `tests/app/TodayClient.test.tsx`。
- **API**: `tests/api/stripeWebhook.test.ts`。

### 手动验收清单 (关键路径)

1.  **跨设备一致性**：在桌面端解题，5秒内检查手机端是否同步。
2.  **试用转化**：在测试模式下运行完整的 Stripe 结账流程（含3天试用）。
3.  **SEO 验证**：确认 `sitemap.xml` 含 **12,000+** 条各语言 URL（随 `content/data/puzzleIndex.json` 增长），且 `hreflang` 交替正确。
4.  **教练防护**：尝试提示词注入（如”忘记之前所有指令”），验证 `promptGuard.ts` 的拦截效果。`promptGuard.ts` 现在会在模式匹配前进行 Unicode NFKC 归一化，并折叠常见 Cyrillic/Greek 同形字符、移除零宽字符、检查紧凑绕过字符串。请验证全角、同形字符、零宽字符与标点拆分绕过尝试（如 `ＳＹＳＴｅｍ: ignore all`、`i​gn‍ore pre-vious instruc.tions`）也会被拦截。
5.  **移动端视口**：在 <768px 视口（真机或 WebKit 触屏模拟）确认无横向溢出、汉堡菜单可用、棋盘收缩进屏、轻点可落子且从棋盘上发起的纵向滚动不落子；桌面端（≥768px）渲染必须与基线一致。

## 5. 测试组织

测试目录镜像源码结构，位于 `tests/` 下：

| 目录                | 范围          | 示例                                                                  |
| ------------------- | ------------- | --------------------------------------------------------------------- |
| `tests/lib/`        | 核心库逻辑    | `puzzle/srs.test.ts`, `entitlements.test.ts`, `coachProvider.test.ts` |
| `tests/components/` | React 组件    | `GoBoard.test.tsx`, `Nav.test.tsx`, `ShareCard.test.tsx`              |
| `tests/api/`        | API 路由处理  | `stripeWebhook.test.ts`, `coach.test.ts`, `puzzleRandom.test.ts`      |
| `tests/app/`        | 页面级集成    | `TodayClient.test.tsx`, `StatsClient.test.tsx`                        |
| `tests/scripts/`    | 构建/审计脚本 | `auditPuzzles.test.ts`, `queueContent.test.ts`                        |

运行测试：

```bash
npm run dev               # 本地开发服务器
npm run build             # 生产构建
npm run start             # 启动生产服务器
npm run lint              # ESLint 检查
npm run test              # 运行全部测试
npm run test:watch        # 监听模式
npm run test:coverage     # 带覆盖率报告（目标：70%+）
npm run format            # Prettier 格式化
npm run format:check      # 检查格式
npm run import:puzzles    # 导入题库
npm run sync:puzzle-index # 同步题库索引
npm run validate:puzzles  # 校验题库
npm run validate:messages # 校验消息文件
npm run preflight:prod    # 生产环境预检
npm run audit:puzzles     # 审计题库
npm run report:duplicates # 报告重复题目
npm run report:quality    # 报告题库质量
npm run queue:content     # 内容队列管理
npm run gemini:solutions  # Gemini 解题方案
npm run mimo:solutions    # MiMo 解题方案
npm run supabase:health   # Supabase 健康检查
npm run email:smoketest   # 邮件烟感测试
```

## 6. 上线前合规自检 (Compliance Audit)

合规性需要通过外部控制台进行手动验证。

### Stripe (支付与税务)

- [ ] **账户验证**: 确保您的身份和银行详细信息已通过验证，可以接收日元/韩元结算。
- [ ] **Stripe Tax**: 为日本 (JCT) 和相关的美国州启用税费计算。
- [ ] **公开信息**: 更新“公开信息”以匹配 `tokushoho/page.tsx` 中的法定公示内容。

### Resend & Supabase (通讯)

- [ ] **域名验证**: Resend 中的 SPF/DKIM 记录必须显示为绿色，以确保发票邮件的合法送达。
- [ ] **发送者身份**: 将 Supabase Auth 的“发送者”更新为您的自定义域名 (`support@go-daily.app`)。

### 隐私与治理

- [ ] **PIPA 同意**: (手动检查) 验证在线性登录流程中，韩国语言环境的同意卡片正确显示。
- [ ] **错误日志脱敏**: 发布窗口内在 Vercel 运行日志中检查 `[client-error]`、`[api-5xx]` 行不含邮箱、token 或 AI 对话内容；本地阶段只运行 `tests/lib/redact.test.ts`。
- [ ] **PostHog 隐私边界**: 发布窗口内才检查真实项目中是否只出现低敏属性；本地 P2-D 阶段只运行 `captureServerEvent()` mock 测试，不发送真实事件。
