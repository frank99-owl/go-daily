# 发布 Runbook

**更新日期**: 2026-12-15
**适用范围**: go-daily 生产发布窗口、热修复发布、发布后 24 小时观察

本 runbook 只定义操作顺序和验收口径；推送代码、部署生产、创建 GitHub release、公开公告或外部用户触达仍需 Frank 单独批准。

## 1. 发布前冻结

1. 确认当前分支和 diff：`git status --short`、`git diff --stat`。
2. 确认没有真实密钥、邮箱正文、私密日志进入 diff。
3. 内容变更需确认 `content/data/contentReviewBatches.json` 状态和 `coachReadyIds.json` 一致。
4. Stripe / Supabase / Vercel / DeepSeek 相关变更需写清回滚点。

## 2. 本地验证命令

按顺序运行：

```bash
npm run format:check
npm run lint
npm run validate:puzzles
npm run validate:messages
npm run validate:context
npx tsc --noEmit
npm run typecheck:scripts
npm audit --omit=dev --audit-level=high
npm run test:coverage
npm run build
npm run test:e2e
```

生产发布窗口前再运行：

```bash
npm run preflight:prod -- --check-remote --stripe-mode=live
npm run email:smoketest -- --check-remote
npm run supabase:health
```

若改动只涉及文档，可只跑 `format:check`；若涉及内容、权益、支付、同步或 Coach，必须跑完整命令。

邮件命令仅查询域名与 DNS。真实发信和实际扣款需单独批准。浏览器回归测试默认使用本地构建和模拟服务，切勿将整套测试直接指向生产环境。

### 数据库迁移

部署不会自动执行 `supabase/migrations/`，生产库迁移是手动的。2026-09 发现 0008、0009 从未应用到生产库：`/api/profile/training-level` 从 5 月到 10 月一直返回 500，设备表也没有收紧为只读。每次新增迁移：

1. 迁移先于依赖它的代码上线：加表、加列先执行迁移，再部署读写它们的代码；删列反过来，先上线不再使用它的代码。
2. 用 Supabase MCP `apply_migration`（会写入迁移记录）或 SQL Editor 执行迁移原文。
3. 运行 `npm run preflight:prod -- --check-remote`，确认表和列与 `scripts/supabaseSchema.ts` 一致；这份清单由 `tests/scripts/supabaseSchema.test.ts` 与迁移文件对齐。
4. 策略（RLS policy）和函数权限不在上一步的检查范围内，用 SQL 查 `pg_policy`，或看 Supabase security advisor。

## 3. 生产烟测

发布后按以下顺序检查：

1. `/api/health` 返回 200。
2. `/en/pricing`、`/zh/today`、`/en/puzzles/p-00003` 返回 200。确认题目的 Open Graph 和 Twitter 预览都指向同一题的 `preview.png`，图片只显示初始棋形。按[复盘验收步骤](OPERATIONS_QA.md)检查提交、提子、悔棋和重做。使用独立的游客会话，避免影响个人记录。
3. 登录后 `/api/auth/device` 正常登记设备。
4. 免费 / Pro / 手动授予账号的权益显示符合预期。
5. Coach ready 题可打开 SSE；非 ready 题显示能力边界，不开放完整 Coach。
6. Stripe Checkout test/live smoke 只在批准的发布窗口执行。
7. `/admin` Operations Snapshot 检查：
   - `coachReadyApprovedCount` 与本次发布的 `content/data/coachReadyIds.json` 条目数一致。候选题数是另一个指标。
   - `Past due expired = 0` 或已有跟进记录
   - `Webhook failures = 0`
   - `Attempt rows, 7d` 和 `Devices seen, 7d` 没有异常归零

## 4. 回滚方式

发布前记录当前生产部署及 Git 提交。复盘和限流更新沿用原有数据库结构和 Redis 计数键。若需要回滚，保留迁移 `0012` 的表、存量结账记录和原有限流窗口。回滚后再次验证健康检查、提交与看答案，再检查计费错误指标。

| 场景                    | 首选回滚                                                              | 注意事项                                |
| ----------------------- | --------------------------------------------------------------------- | --------------------------------------- |
| 页面 / API 运行错误     | Vercel 回滚到上一个稳定 Production deployment                         | 回滚后重新检查 `/api/health` 与关键页面 |
| Stripe Webhook 写错订阅 | 暂停相关 webhook 或回滚代码，再用 Supabase 审计受影响 `subscriptions` | 不手改大批数据；先导出受影响 user_id    |
| Supabase migration 问题 | 停止继续部署，按 migration 反向 SQL 小步恢复                          | RLS、索引、约束变更必须逐条确认         |
| Coach 上游异常          | 临时关闭或降级 Coach 配置，保留静态解析                               | 确认配额回滚逻辑没有重复退费            |
| 内容批次错误            | 回滚内容 JSON 与 `coachReadyIds.json` / `contentReviewBatches.json`   | 不改 attempt dedup key                  |

## 5. 关键监控

- `/admin` Operations Snapshot：内容分层、Coach 使用、Stripe `past_due`、Webhook、同步写入。
- PostHog：activation、result viewed、coach opened/completed/error、subscription events。
- Vercel 运行日志：`[api-5xx]`（API 主动返回的 5xx）、`[client-error]`（客户端报错）及未捕获的服务端异常。
- Supabase：Auth、Postgres、RLS error、API latency。
- Stripe：Checkout、invoice events、webhook delivery、failed payments。
- Vercel：deployment health、function errors、build logs、edge/network incident。

## 6. 外部状态页

- [Vercel Status](https://vercel.statuspage.io/)
- [Supabase Status](https://status.supabase.com/)
- [Stripe Status](https://status.stripe.com/)
- [Resend Status](https://resend-status.com/)
- [DeepSeek Status](https://status.deepseek.com/)
- [Upstash Status](https://upstash.instatus.com/)
- [PostHog Status](https://www.posthogstatus.com/us)

## 7. 发布后观察

发布后 24 小时内至少检查两次：

1. `/admin` Operations Snapshot。
2. Stripe webhook delivery 和 invoice failure。
3. Vercel 运行日志中的 `[api-5xx]` 与 `[client-error]`。
4. PostHog Coach error rate 和 activation funnel。
5. Supabase `attempts` / `user_devices` 是否持续写入。

若任一核心路径异常，先记录具体时间、deployment、错误范围，再决定回滚或热修。
