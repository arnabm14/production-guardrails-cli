#!/usr/bin/env node
/**
 * ZeroStack LLM API Token, Retry & Spend Cap Guard
 * Zero-dependency Node.js 18+ static preflight scanner for Python & TypeScript/JS codebases.
 * No network calls. No environment variable reads.
 */

import fs from 'fs';
import path from 'path';

const CODE_EXTENSIONS = new Set(['.py', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']);

const IGNORE_DIRS = new Set([
  'node_modules',
  '.git',
  '.next',
  'dist',
  'build',
  'coverage',
  '.venv',
  'venv',
  '__pycache__',
  '.mypy_cache',
  '.pytest_cache',
]);

// Patterns matching model completion/generation calls across OpenAI, Anthropic, and Gemini SDKs
const MODEL_CALL_RE = /\b(?:chat\.completions\.create|responses\.create|messages\.create|messages\.stream|completions\.create|generateContent|generate_content|generateContentStream|generate_content_stream)\s*\(/g;

// Provider client construction patterns
const CLIENT_INIT_RE = /\b(?:new\s+OpenAI|OpenAI|AsyncOpenAI|new\s+Anthropic|Anthropic|AsyncAnthropic)\s*\(/g;

// Dynamic regexes for provider key prefixes without literal secret strings in source
const SECRET_PATTERNS = [
  { label: 'OpenAI-style key', re: new RegExp(`["'](${['s', 'k'].join('')}-(?:proj-)?[A-Za-z0-9_-]{20,})["']`) },
  { label: 'Anthropic-style key', re: new RegExp(`["'](${['s', 'k'].join('')}-ant-[A-Za-z0-9_-]{16,})["']`) },
  { label: 'Google API key', re: new RegExp(`["'](${['A', 'I', 'z', 'a'].join('')}[0-9A-Za-z_-]{30,})["']`) },
];

const FLAGSHIP_MODEL_RE = /["'`](?:gpt-4o(?!-mini)|o1(?:-preview|-pro)?|o3(?:-pro)?|claude-3-opus[^"'`]*|claude-opus-[^"'`]*|gemini-2\.5-pro[^"'`]*)["'`]/i;

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) line++;
  }
  return line;
}

/**
 * Extract balanced argument text starting right at the opening '(' index.
 */
function extractCallSlice(text, openParenIdx, maxLen = 2500) {
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;
  let escaped = false;
  const endLimit = Math.min(text.length, openParenIdx + maxLen);

  for (let i = openParenIdx; i < endLimit; i++) {
    const ch = text[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (!inDouble && !inBacktick && ch === "'") inSingle = !inSingle;
    else if (!inSingle && !inBacktick && ch === '"') inDouble = !inDouble;
    else if (!inSingle && !inDouble && ch === '`') inBacktick = !inBacktick;
    else if (!inSingle && !inDouble && !inBacktick) {
      if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth === 0) return text.slice(openParenIdx, i + 1);
      }
    }
  }
  return text.slice(openParenIdx, endLimit);
}

function collectCodeFiles(targetPath) {
  const stat = fs.statSync(targetPath);
  if (stat.isFile()) return [targetPath];
  const results = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!IGNORE_DIRS.has(entry.name)) walk(path.join(dir, entry.name));
      } else if (CODE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
        results.push(path.join(dir, entry.name));
      }
    }
  }
  walk(targetPath);
  return results.sort();
}

export function auditCodeString(content, filePath = 'app.ts') {
  return auditCodeCollection([{ filePath, content }]);
}

export function auditCodeCollection(files) {
  const findings = [];
  let totalModelCalls = 0;

  for (const { filePath, content } of files) {
    const hasGlobalAck = /cost-guard-ack/i.test(content);

    // 3. Hardcoded provider API keys (always check even if no model call)
    for (const { label, re } of SECRET_PATTERNS) {
      const m = content.match(re);
      if (m && !/YOUR_|EXAMPLE|PLACEHOLDER|REDACTED/i.test(m[1])) {
        findings.push({
          ruleId: 'TOK_HARDCODED_PROVIDER_KEY',
          severity: 'P0',
          file: filePath,
          line: lineNumberAt(content, m.index),
          message: `Hardcoded ${label} detected in source code.`,
          fix: 'Move the provider API key to an environment variable or secret manager and rotate the exposed credential immediately.',
        });
      }
    }

    // Check file-level SDK client timeouts & max_retries
    let fileHasClientTimeout = false;
    CLIENT_INIT_RE.lastIndex = 0;
    let cm;
    while ((cm = CLIENT_INIT_RE.exec(content)) !== null) {
      const openIdx = cm.index + cm[0].length - 1;
      const slice = extractCallSlice(content, openIdx, 800);
      const lineNo = lineNumberAt(content, cm.index);

      if (/\b(?:timeout|requestTimeout|http_client)\s*[:=]/.test(slice)) {
        fileHasClientTimeout = true;
      }

      const retryMatch = slice.match(/\b(?:maxRetries|max_retries)\s*[:=]\s*([0-9]+)/);
      if (retryMatch && parseInt(retryMatch[1], 10) > 5) {
        findings.push({
          ruleId: 'TOK_UNBOUNDED_RETRY_STORM',
          severity: 'P0',
          file: filePath,
          line: lineNo,
          message: `SDK client configures excessive retry count (${retryMatch[0]}), amplifying 429/5xx billing storms.`,
          fix: 'Cap maxRetries / max_retries to <= 3 with exponential backoff and jitter.',
        });
      }
    }

    // Find all model calls in file
    const callMatches = [];
    MODEL_CALL_RE.lastIndex = 0;
    let m;
    while ((m = MODEL_CALL_RE.exec(content)) !== null) {
      const openIdx = m.index + m[0].length - 1;
      const callArgs = extractCallSlice(content, openIdx, 2500);
      callMatches.push({
        index: m.index,
        line: lineNumberAt(content, m.index),
        callee: m[0].replace(/\($/, ''),
        callArgs,
      });
    }

    if (callMatches.length === 0) continue;
    totalModelCalls += callMatches.length;

    // 2. Unbounded retry decorators / while True loops in file containing model calls
    const whileTrueMatch = content.match(/\bwhile\s*\(?\s*(?:true|True|1)\s*\)?\s*[:{]/);
    if (whileTrueMatch) {
      const afterLoop = content.slice(whileTrueMatch.index, whileTrueMatch.index + 1200);
      const hasCallInside = MODEL_CALL_RE.test(afterLoop);
      MODEL_CALL_RE.lastIndex = 0;
      const hasAttemptCap = /\b(?:max_?attempts|max_?retries|attempts\s*[<>]=?|retries\s*[<>]=?)/i.test(afterLoop);
      if (hasCallInside && !hasAttemptCap) {
        findings.push({
          ruleId: 'TOK_UNBOUNDED_RETRY_STORM',
          severity: 'P0',
          file: filePath,
          line: lineNumberAt(content, whileTrueMatch.index),
          message: 'Model API call appears inside a `while True` / `while (true)` loop without a hard retry counter.',
          fix: 'Replace infinite loops with a bounded retry count (max 3 attempts), exponential backoff with jitter, and circuit breaker.',
        });
      }
    }

    const retryDecoratorMatch = content.match(/@retry\s*(?:\(([^)]*)\))?/);
    if (retryDecoratorMatch) {
      const decArgs = retryDecoratorMatch[1] || '';
      if (!/stop_after_attempt|tries\s*=|max_tries\s*=/.test(decArgs)) {
        findings.push({
          ruleId: 'TOK_UNBOUNDED_RETRY_STORM',
          severity: 'P0',
          file: filePath,
          line: lineNumberAt(content, retryDecoratorMatch.index),
          message: 'Python `@retry` decorator wraps model calls without `stop_after_attempt(...)` or `tries=` cap.',
          fix: 'Set `@retry(stop=stop_after_attempt(3), wait=wait_random_exponential(min=1, max=20))`.',
        });
      }
    }

    // 5. Unbounded Promise.all / asyncio.gather fan-out
    const fanoutMatch = content.match(/\b(?:Promise\.all\s*\([\s\S]{0,180}?\.map\s*\(|asyncio\.gather\s*\(\s*\*\[)/);
    if (fanoutMatch) {
      const hasConcurrencyCap = /\b(?:pLimit|p-limit|Semaphore|BoundedSemaphore|chunk|batchSize|concurrency)\b/i.test(content);
      if (!hasConcurrencyCap) {
        findings.push({
          ruleId: 'TOK_UNBOUNDED_FANOUT_LOOP',
          severity: 'P1',
          file: filePath,
          line: lineNumberAt(content, fanoutMatch.index),
          message: 'Unbounded `Promise.all(...map)` or `asyncio.gather(*[...])` fan-out calls model endpoints without concurrency limiting.',
          fix: 'Wrap fan-out calls with `p-limit(5)` (TypeScript) or `asyncio.Semaphore(5)` (Python) to prevent rate-limit storms and retry spikes.',
        });
      }
    }

    // 7. Large static system prompt without prompt caching
    const sysPromptMatch = content.match(/(?:system|system_instruction|SYSTEM_PROMPT)\s*[:=]\s*(?:"""[\s\S]{1200,}?"""|'''[\s\S]{1200,}?'''|`[\s\S]{1200,}?`|"[^"]{1200,}"|'[^']{1200,}')/);
    if (sysPromptMatch) {
      const hasCache = /\b(?:cache_control|cachedContent|cached_content|prompt_cache_key)\b/.test(content);
      if (!hasCache) {
        findings.push({
          ruleId: 'TOK_MISSING_PROMPT_CACHE',
          severity: 'P1',
          file: filePath,
          line: lineNumberAt(content, sysPromptMatch.index),
          message: 'Large static system prompt (>= 1200 chars) sent without prompt caching (`cache_control` / `cachedContent`).',
          fix: 'Enable ephemeral prompt caching (Anthropic `cache_control: {"type": "ephemeral"}` or Gemini `cachedContent`) to cut repeat input costs up to 90%.',
        });
      }
    }

    // Per-call checks
    for (const call of callMatches) {
      const args = call.callArgs;
      const beforeCall = content.slice(Math.max(0, call.index - 450), call.index);

      // 1. Missing max_tokens / max_completion_tokens / maxOutputTokens
      const hasMaxTokens = /\b(?:max_tokens|max_completion_tokens|max_output_tokens|maxOutputTokens)\b/.test(args);
      if (!hasMaxTokens) {
        findings.push({
          ruleId: 'TOK_MISSING_MAX_TOKENS',
          severity: 'P0',
          file: filePath,
          line: call.line,
          message: `Call \`${call.callee}(...)\` omits \`max_tokens\` / \`max_completion_tokens\` / \`maxOutputTokens\`, risking unbounded output bills.`,
          fix: 'Set an explicit upper bound such as `max_tokens: 1024` (or `maxOutputTokens: 1024`) tuned to the endpoint output budget.',
        });
      }

      // 4. Missing timeout on both client and request
      const hasCallTimeout = /\b(?:timeout|signal|AbortSignal\.timeout|request_options)\b/.test(args) || /\bAbortController\b/.test(beforeCall);
      if (!fileHasClientTimeout && !hasCallTimeout) {
        findings.push({
          ruleId: 'TOK_MISSING_TIMEOUT',
          severity: 'P1',
          file: filePath,
          line: call.line,
          message: `Call \`${call.callee}(...)\` has no client-level or per-request timeout configured.`,
          fix: 'Pass `timeout: 30_000` / `timeout=30.0` (or `AbortSignal.timeout(30_000)`) so hung upstream calls fail fast instead of stalling workers.',
        });
      }

      // 6. Unbounded conversation history passed straight into messages/contents
      const rawHistoryMatch = args.match(/\b(?:messages|contents)\s*[:=]\s*(?:messages|history|conversation|chat_history|chatHistory)\b/);
      if (rawHistoryMatch) {
        const hasWindowGuard = /\.(?:slice|splice)\s*\(|\[-\d+:\]|\b(?:trimMessages|truncateHistory|slidingWindow|maxHistory|tokenBudget|countTokens|tiktoken)\b/i.test(content);
        if (!hasWindowGuard) {
          findings.push({
            ruleId: 'TOK_UNBOUNDED_CONTEXT_GROWTH',
            severity: 'P1',
            file: filePath,
            line: call.line,
            message: `Call \`${call.callee}(...)\` passes raw \`${rawHistoryMatch[0]}\` with no sliding window or token-budget trim.`,
            fix: 'Slice history to the last N turns (e.g., `history.slice(-12)` or `history[-12:]`) and enforce a max input-token budget before calling the API.',
          });
        }
      }

      // 9. Streaming without include_usage
      const isStream = /\bstream\s*[:=]\s*(?:true|True)\b/.test(args);
      if (isStream && /chat\.completions\.create/.test(call.callee) && !/include_usage\s*[:=]\s*(?:true|True)/.test(args)) {
        findings.push({
          ruleId: 'TOK_STREAM_WITHOUT_USAGE',
          severity: 'P2',
          file: filePath,
          line: call.line,
          message: 'Streamed `chat.completions.create` omits `stream_options: { include_usage: true }`, blinding token cost accounting.',
          fix: 'Add `stream_options: { include_usage: true }` so final chunk reports exact prompt and completion tokens.',
        });
      }

      // 10. Flagship model inside a batch loop
      const inLoop = /\b(?:for\s*\(|for\s+\w+\s+in\s+|\.map\s*\(|\.forEach\s*\()/.test(beforeCall);
      if (inLoop && FLAGSHIP_MODEL_RE.test(args) && !hasGlobalAck) {
        findings.push({
          ruleId: 'TOK_FLAGSHIP_MODEL_IN_BATCH_LOOP',
          severity: 'P2',
          file: filePath,
          line: call.line,
          message: `Flagship model (${args.match(FLAGSHIP_MODEL_RE)[0]}) invoked inside a loop over items without routing or batching.`,
          fix: 'Route bulk/classification items to a fast small model (`gpt-4o-mini`, `claude-haiku`, `gemini-2.5-flash`) or use the provider Batch API (50% discount).',
        });
      }
    }

    // 8. File-level usage telemetry & spend cap check
    const tracksUsage = /(?:\busage\??\.(?:total_tokens|input_tokens|prompt_tokens|output_tokens)\b|\busageMetadata\b|\btotalTokenCount\b|["'](?:total_tokens|input_tokens|prompt_tokens)["']|\b(?:recordUsage|trackSpend|budgetGuard|spendCap|maxSpendUsd)\b)/.test(content);
    if (!tracksUsage && !hasGlobalAck) {
      findings.push({
        ruleId: 'TOK_MISSING_USAGE_AND_SPEND_CAP',
        severity: 'P2',
        file: filePath,
        line: callMatches[0].line,
        message: 'File invokes model APIs without inspecting token `usage` / `usageMetadata` or enforcing a per-request / per-tenant spend cap.',
        fix: 'Log `response.usage` (or `usageMetadata`) and reject requests once per-user or daily USD budget thresholds are reached.',
      });
    }
  }

  const summary = {
    filesScanned: files.length,
    modelCallsFound: totalModelCalls,
    p0: findings.filter((f) => f.severity === 'P0').length,
    p1: findings.filter((f) => f.severity === 'P1').length,
    p2: findings.filter((f) => f.severity === 'P2').length,
    totalFindings: findings.length,
  };

  return { summary, findings };
}

export function generateSafeWrapper(lang = 'ts') {
  if (lang === 'py' || lang === 'python') {
    return `"""Hardened bounded-retry, timeout, and spend-cap wrapper for Python LLM SDK calls."""
import time
import random

def call_with_guard(
    client,
    *,
    model: str,
    messages: list,
    max_tokens: int = 1024,
    timeout_s: float = 30.0,
    max_attempts: int = 3,
    max_history_turns: int = 12,
    max_total_tokens_budget: int = 8000,
):
    bounded_messages = messages[-max_history_turns:]
    last_err = None
    for attempt in range(1, max_attempts + 1):
        try:
            resp = client.chat.completions.create(
                model=model,
                messages=bounded_messages,
                max_tokens=max_tokens,
                timeout=timeout_s,
            )
            used = getattr(getattr(resp, "usage", None), "total_tokens", 0) or 0
            if used > max_total_tokens_budget:
                raise RuntimeError(f"Token budget exceeded: {used} > {max_total_tokens_budget}")
            return resp
        except Exception as err:
            last_err = err
            if attempt == max_attempts:
                break
            backoff = min(20.0, (2 ** attempt) + random.uniform(0.1, 0.7))
            time.sleep(backoff)
    raise last_err
`;
  }

  return `// Hardened bounded-retry, timeout, and spend-cap wrapper for TypeScript LLM SDK calls.
export async function callWithGuard({
  client,
  model,
  messages,
  maxTokens = 1024,
  timeoutMs = 30_000,
  maxAttempts = 3,
  maxHistoryTurns = 12,
  maxTotalTokensBudget = 8000,
}) {
  const boundedMessages = messages.slice(-maxHistoryTurns);
  let lastErr;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const resp = await client.chat.completions.create(
        {
          model,
          messages: boundedMessages,
          max_tokens: maxTokens,
        },
        { signal: AbortSignal.timeout(timeoutMs) }
      );
      const totalTokens = resp?.usage?.total_tokens ?? 0;
      if (totalTokens > maxTotalTokensBudget) {
        throw new Error(\`Token budget exceeded: \${totalTokens} > \${maxTotalTokensBudget}\`);
      }
      return resp;
    } catch (err) {
      lastErr = err;
      if (attempt === maxAttempts) break;
      const backoffMs = Math.min(20_000, 1000 * 2 ** attempt + Math.floor(Math.random() * 500));
      await new Promise((r) => setTimeout(r, backoffMs));
    }
  }
  throw lastErr;
}
`;
}

function formatTextReport(result) {
  const { summary, findings } = result;
  const lines = [
    'ZeroStack LLM API Token, Retry & Spend Cap Guard',
    `Files: ${summary.filesScanned} | Model Calls: ${summary.modelCallsFound}`,
    `Findings: ${summary.totalFindings} (P0: ${summary.p0}, P1: ${summary.p1}, P2: ${summary.p2})`,
    '',
  ];
  if (findings.length === 0) {
    lines.push('PASS: Zero token-spend, retry-storm, or secret preflight issues found.');
    return lines.join('\n');
  }
  for (const f of findings) {
    lines.push(`[${f.severity}] ${f.ruleId} - ${f.file}:${f.line}`);
    lines.push(`  Issue: ${f.message}`);
    lines.push(`  Fix:   ${f.fix}`);
  }
  return lines.join('\n');
}

function runCli() {
  const args = process.argv.slice(2);
  if (args.includes('--generate-safe-wrapper')) {
    const idx = args.indexOf('--lang');
    const lang = idx >= 0 && args[idx + 1] ? args[idx + 1] : 'ts';
    process.stdout.write(generateSafeWrapper(lang));
    return;
  }

  const target = args.find((a) => !a.startsWith('-'));
  if (!target) {
    console.error('Usage: node scripts/audit_llm_cost.mjs <path> [--json] [--fail-on-p0] [--fail-on-p1]');
    console.error('   or: node scripts/audit_llm_cost.mjs --generate-safe-wrapper --lang ts|py');
    process.exit(2);
  }

  const files = collectCodeFiles(target).map((fp) => ({
    filePath: fp,
    content: fs.readFileSync(fp, 'utf8'),
  }));
  const result = auditCodeCollection(files);

  if (args.includes('--json')) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(formatTextReport(result));
  }

  if (args.includes('--fail-on-p0') && result.summary.p0 > 0) process.exit(1);
  if (args.includes('--fail-on-p1') && (result.summary.p0 > 0 || result.summary.p1 > 0)) process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) {
  runCli();
}
