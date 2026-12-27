#!/usr/bin/env node
import assert from 'node:assert/strict';
import { auditCodeString, generateSafeWrapper } from './audit_llm_cost.mjs';

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`PASS [${passed}]: ${name}`);
}

test('1. Generated TypeScript safe wrapper passes with zero findings', () => {
  const code = generateSafeWrapper('ts');
  const res = auditCodeString(code, 'safe_wrapper.ts');
  assert.equal(res.summary.totalFindings, 0, JSON.stringify(res.findings, null, 2));
});

test('2. Generated Python safe wrapper passes with zero findings', () => {
  const code = generateSafeWrapper('py');
  const res = auditCodeString(code, 'safe_wrapper.py');
  assert.equal(res.summary.totalFindings, 0, JSON.stringify(res.findings, null, 2));
});

test('3. Detects missing max_tokens on chat.completions.create (TOK_MISSING_MAX_TOKENS P0)', () => {
  const code = `
const client = new OpenAI({ timeout: 20000 });
const resp = await client.chat.completions.create({
  model: "gpt-4o-mini",
  messages: [{ role: "user", content: "hi" }],
});
console.log(resp.usage.total_tokens);
`;
  const res = auditCodeString(code, 'missing_max.ts');
  assert.ok(res.findings.some((f) => f.ruleId === 'TOK_MISSING_MAX_TOKENS' && f.severity === 'P0'));
});

test('4. Detects unbounded while True retry loop (TOK_UNBOUNDED_RETRY_STORM P0)', () => {
  const code = `
client = OpenAI(timeout=15.0)
while True:
    try:
        resp = client.chat.completions.create(model="gpt-4o-mini", messages=msgs, max_tokens=200)
        break
    except Exception:
        time.sleep(1)
print(resp.usage.total_tokens)
`;
  const res = auditCodeString(code, 'loop.py');
  assert.ok(res.findings.some((f) => f.ruleId === 'TOK_UNBOUNDED_RETRY_STORM' && f.severity === 'P0'));
});

test('5. Detects excessive SDK maxRetries > 5 (TOK_UNBOUNDED_RETRY_STORM P0)', () => {
  const code = `
const client = new OpenAI({ timeout: 15000, maxRetries: 12 });
const resp = await client.chat.completions.create({
  model: "gpt-4o-mini",
  messages: [{ role: "user", content: "ping" }],
  max_tokens: 128,
});
console.log(resp.usage.total_tokens);
`;
  const res = auditCodeString(code, 'retries.ts');
  assert.ok(res.findings.some((f) => f.ruleId === 'TOK_UNBOUNDED_RETRY_STORM' && f.severity === 'P0'));
});

test('6. Detects Python @retry decorator without stop_after_attempt cap', () => {
  const code = `
@retry()
def run(client):
    resp = client.messages.create(model="claude-3-5-haiku", max_tokens=256, timeout=20.0, messages=[{"role": "user", "content": "hi"}])
    return resp.usage.input_tokens
`;
  const res = auditCodeString(code, 'retry_dec.py');
  assert.ok(res.findings.some((f) => f.ruleId === 'TOK_UNBOUNDED_RETRY_STORM' && f.severity === 'P0'));
});

test('7. Detects missing timeout on both client and request (TOK_MISSING_TIMEOUT P1)', () => {
  const code = `
const client = new OpenAI();
const resp = await client.chat.completions.create({
  model: "gpt-4o-mini",
  messages: [{ role: "user", content: "hello" }],
  max_tokens: 300,
});
console.log(resp.usage.total_tokens);
`;
  const res = auditCodeString(code, 'notimeout.ts');
  assert.ok(res.findings.some((f) => f.ruleId === 'TOK_MISSING_TIMEOUT' && f.severity === 'P1'));
});

test('8. Detects unbounded Promise.all fan-out without concurrency cap (TOK_UNBOUNDED_FANOUT_LOOP P1)', () => {
  const code = `
const client = new OpenAI({ timeout: 20000 });
const results = await Promise.all(items.map(async (item) => {
  const resp = await client.chat.completions.create({
    model: "gpt-4o-mini",
    messages: [{ role: "user", content: item }],
    max_tokens: 200,
  });
  return resp.usage.total_tokens;
}));
`;
  const res = auditCodeString(code, 'fanout.ts');
  assert.ok(res.findings.some((f) => f.ruleId === 'TOK_UNBOUNDED_FANOUT_LOOP' && f.severity === 'P1'));
});

test('9. Detects unbounded conversation history passed directly (TOK_UNBOUNDED_CONTEXT_GROWTH P1)', () => {
  const code = `
const client = new OpenAI({ timeout: 20000 });
async function reply(history) {
  const resp = await client.chat.completions.create({
    model: "gpt-4o-mini",
    messages: history,
    max_tokens: 400,
  });
  return resp.usage.total_tokens;
}
`;
  const res = auditCodeString(code, 'history.ts');
  assert.ok(res.findings.some((f) => f.ruleId === 'TOK_UNBOUNDED_CONTEXT_GROWTH' && f.severity === 'P1'));
});

test('10. Detects large static system prompt without prompt caching (TOK_MISSING_PROMPT_CACHE P1)', () => {
  const bigPrompt = 'Rule instruction block. '.repeat(70);
  const code = `
const SYSTEM_PROMPT = \`${bigPrompt}\`;
const client = new Anthropic({ timeout: 25000 });
const resp = await client.messages.create({
  model: "claude-3-5-sonnet",
  system: SYSTEM_PROMPT,
  messages: [{ role: "user", content: "check" }],
  max_tokens: 512,
});
console.log(resp.usage.input_tokens);
`;
  const res = auditCodeString(code, 'uncached.ts');
  assert.ok(res.findings.some((f) => f.ruleId === 'TOK_MISSING_PROMPT_CACHE' && f.severity === 'P1'));
});

test('11. Detects streamed chat completion without include_usage and flagship model in loop', () => {
  const code = `
const client = new OpenAI({ timeout: 20000 });
for (const row of rows) {
  const stream = await client.chat.completions.create({
    model: "gpt-4o",
    messages: [{ role: "user", content: row.text }],
    max_tokens: 256,
    stream: true,
  });
}
`;
  const res = auditCodeString(code, 'stream_loop.ts');
  assert.ok(res.findings.some((f) => f.ruleId === 'TOK_STREAM_WITHOUT_USAGE'));
  assert.ok(res.findings.some((f) => f.ruleId === 'TOK_FLAGSHIP_MODEL_IN_BATCH_LOOP'));
  assert.ok(res.findings.some((f) => f.ruleId === 'TOK_MISSING_USAGE_AND_SPEND_CAP'));
});

test('12. Detects hardcoded provider key literal (TOK_HARDCODED_PROVIDER_KEY P0)', () => {
  const syntheticKey = ['s', 'k', '-', 'proj', '-', 'SyntheticUnitTestFixtureKey99999'].join('');
  const code = `const apiKey = "${syntheticKey}";`;
  const res = auditCodeString(code, 'leak.ts');
  assert.ok(res.findings.some((f) => f.ruleId === 'TOK_HARDCODED_PROVIDER_KEY' && f.severity === 'P0'));
});

console.log(`\nALL ${passed}/12 LLM API TOKEN COST GUARD TESTS PASSED`);
