---
name: llm-api-token-retry-cost-guard
version: 1.0.0
description: Zero-dependency static preflight scanner for Python and TypeScript codebases calling OpenAI, Anthropic, or Gemini SDKs. Catches unbounded retry storms, missing max_tokens and timeouts, uncached system prompts, unbounded fan-out loops, missing spend caps, and hardcoded provider keys before deploy.
author: Arnab Mondal (ZeroStack Studio)
license: MIT
tags:
  - llm
  - finops
  - cost-control
  - python
  - typescript
  - preflight
  - reliability
---

# ZeroStack LLM API Token, Retry & Spend Cap Guard

Static preflight auditor for Python and TypeScript/JavaScript repositories calling OpenAI, Anthropic, or Gemini APIs. Runs 100% offline with zero external dependencies, zero network calls, and zero API keys to catch runaway token bills, infinite retry storms, missing request timeouts, uncached prompts, and unbounded concurrency fan-out before deploying to production.

## What It Catches (10 Production Token-Bill & Reliability Traps)

1. **`TOK_MISSING_MAX_TOKENS` (`P0`):** Model API call (`chat.completions.create`, `responses.create`, `messages.create`, `generateContent`) omits `max_tokens`, `max_completion_tokens`, or `maxOutputTokens`, allowing a single runaway generation to drain budget.
2. **`TOK_UNBOUNDED_RETRY_STORM` (`P0`):** Model call sits inside `while True:` / unbounded loop, sets `max_retries > 5`, or uses `@retry` without `stop_after_attempt`, causing 429/5xx retry storms that multiply billable calls.
3. **`TOK_HARDCODED_PROVIDER_KEY` (`P0`):** Hardcoded provider secret literal committed directly in source code instead of loaded from environment variables or a secret manager.
4. **`TOK_MISSING_TIMEOUT` (`P1`):** SDK client initialization or model request omits an explicit `timeout` / `AbortSignal.timeout`, leaving serverless workers hung and causing duplicate client retries.
5. **`TOK_UNBOUNDED_FANOUT_LOOP` (`P1`):** Model API call invoked inside `Promise.all(items.map(...))`, `asyncio.gather(...)`, or a raw batch loop without a concurrency semaphore (`p-limit`, `asyncio.Semaphore`) or batch API.
6. **`TOK_UNBOUNDED_CONTEXT_GROWTH` (`P1`):** Full conversation `messages` / `history` list passed directly to the model without slicing, token-budget trimming, or a sliding window guard, creating quadratic input-token costs across turns.
7. **`TOK_MISSING_PROMPT_CACHE` (`P1`):** Large static system prompt (`>= 1200` chars) sent repeatedly without prompt-caching controls (`cache_control: { type: "ephemeral" }` or `cachedContent`), paying full input-token rates on every request.
8. **`TOK_MISSING_USAGE_AND_SPEND_CAP` (`P2`):** File performs model calls without reading token usage telemetry (`usage.total_tokens`, `usage.input_tokens`, `usageMetadata`) or enforcing a per-request / per-tenant budget guard.
9. **`TOK_STREAM_WITHOUT_USAGE` (`P2`):** OpenAI-compatible call sets `stream: true` / `stream=True` without `stream_options: { include_usage: true }`, leaving streamed responses invisible in spend tracking.
10. **`TOK_FLAGSHIP_MODEL_IN_BATCH_LOOP` (`P2`):** Heavy flagship model (`gpt-4o`, `o1`, `o3`, `claude-opus`, `gemini-2.5-pro`) invoked inside a loop over records without a cheap-model router or batch endpoint.

## Quick Usage

Audit any Python or TypeScript/JavaScript project:

```bash
node scripts/audit_llm_cost.mjs /path/to/repo
```

CI/CD JSON gate (exits `1` on any `P0` cost/retry blocker):

```bash
node scripts/audit_llm_cost.mjs /path/to/repo --json --fail-on-p0
```

Generate a hardened bounded-retry + timeout + spend-cap wrapper (`ts` or `py`):

```bash
node scripts/audit_llm_cost.mjs --generate-safe-wrapper --lang ts
node scripts/audit_llm_cost.mjs --generate-safe-wrapper --lang py
```

## Agent Workflow Instructions

1. Run `node scripts/audit_llm_cost.mjs <repo-path> --json`.
2. Group findings by `P0 BLOCKER`, `P1 HIGH`, and `P2 MEDIUM` with exact `file:line` references and concrete code fixes.
3. For any file missing bounded retries, timeouts, or token budgets, offer the generated safe wrapper via `--generate-safe-wrapper --lang ts|py`.

## Self-Test

Verify all 12 offline unit tests:

```bash
node scripts/audit_llm_cost.test.mjs
```

## Production Guardrail Bundles & 1:1 Reviews (ZeroStack Studio)

Pair this free token-spend preflight with our full production safety bundles:
- **Cloud, Data & Security Dev Guardrails Bundle (4 Skills, Save $18 / 43%):** https://www.agensi.io/bundles/cloud-data-security-dev-guardrails-bundle-4-skills
- **Full-Stack SaaS Billing, DB & RLS Security Bundle (3 Skills, Save $11 / 37%):** https://www.agensi.io/bundles/full-stack-saas-billing-db-rls-security-bundle-3-skills
- **ZeroStack Production Guardrails Suite (4 Skills, Save $22 / 36%):** https://www.agensi.io/bundles/zerostack-production-guardrails-suite-4-skills
- **Full Creator Catalog (20 Skills):** https://www.agensi.io/creators/arnab-mondal
- **1:1 Cost & Architecture Review (Rs 199):** https://topmate.io/arnab14
