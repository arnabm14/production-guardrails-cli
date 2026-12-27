import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { lintRepo } from './lint_gha_docker.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gha-docker-lint-test-'));

try {
  // Tests 1-11: Vulnerable repo triggers all 11 GitHub Actions & Dockerfile rules
  const bad = path.join(tmp, 'bad');
  fs.mkdirSync(path.join(bad, '.github', 'workflows'), { recursive: true });

  fs.writeFileSync(
    path.join(bad, '.github', 'workflows', 'ci.yml'),
    `name: CI
on:
  pull_request_target:
  push:
permissions: write-all
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          ref: \${{ github.event.pull_request.head.sha }}
      - name: Echo title
        run: echo "\${{ github.event.pull_request.title }}"
`
  );
  fs.writeFileSync(
    path.join(bad, '.github', 'workflows', 'no_perms.yml'),
    `name: Nightly
on: [workflow_dispatch]
jobs:
  run:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@b4ffde65f46336ab88eb53be808477a3936bae11
`
  );
  const fakeDockerKey = ['sk', 'live', '9876543210abcdef'].join('_');
  fs.writeFileSync(
    path.join(bad, 'Dockerfile'),
    `FROM node:latest
ENV STRIPE_SECRET_KEY=${fakeDockerKey}
ADD https://example.com/install.tar.gz /tmp/
RUN curl -fsSL https://example.com/setup.sh | sh
CMD ["node", "server.js"]
`
  );

  const badRes = lintRepo(bad);
  const rules = new Set(badRes.findings.map((f) => f.rule));
  assert.equal(badRes.summary.passed, false, 'Vulnerable repo must fail P0 gate');
  assert.ok(rules.has('GHA_BROAD_PERMISSIONS'), 'Test 1: GHA_BROAD_PERMISSIONS');
  assert.ok(rules.has('GHA_MISSING_PERMISSIONS'), 'Test 2: GHA_MISSING_PERMISSIONS');
  assert.ok(rules.has('GHA_PR_TARGET_INJECTION'), 'Test 3: GHA_PR_TARGET_INJECTION');
  assert.ok(rules.has('GHA_EXPRESSION_INJECTION'), 'Test 4: GHA_EXPRESSION_INJECTION');
  assert.ok(rules.has('GHA_UNPINNED_ACTION'), 'Test 5: GHA_UNPINNED_ACTION');
  assert.ok(rules.has('GHA_MISSING_TIMEOUT_MINUTES'), 'Test 6: GHA_MISSING_TIMEOUT_MINUTES');
  assert.ok(rules.has('GHA_MISSING_CONCURRENCY_CANCEL'), 'Test 7: GHA_MISSING_CONCURRENCY_CANCEL');
  assert.ok(rules.has('DOCKER_UNPINNED_LATEST_TAG'), 'Test 8: DOCKER_UNPINNED_LATEST_TAG');
  assert.ok(rules.has('DOCKER_HARDCODED_ENV_SECRET'), 'Test 9: DOCKER_HARDCODED_ENV_SECRET');
  assert.ok(rules.has('DOCKER_ADD_INSTEAD_OF_COPY'), 'Test 10: DOCKER_ADD_INSTEAD_OF_COPY');
  assert.ok(rules.has('DOCKER_CURL_PIPE_SH') && rules.has('DOCKER_RUNNING_AS_ROOT'), 'Test 11: DOCKER_CURL_PIPE_SH + DOCKER_RUNNING_AS_ROOT');
  console.log('TESTS 1-11 (All 11 GitHub Actions + Dockerfile detectors): PASS');

  // Test 12: Hardened multi-stage repo passes cleanly with 0 findings
  const good = path.join(tmp, 'good');
  fs.mkdirSync(path.join(good, '.github', 'workflows'), { recursive: true });
  fs.writeFileSync(
    path.join(good, '.github', 'workflows', 'ci.yml'),
    `name: CI
on: [push, pull_request]
permissions:
  contents: read
concurrency:
  group: ci-\${{ github.ref }}
  cancel-in-progress: true
jobs:
  test:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@b4ffde65f46336ab88eb53be808477a3936bae11 # v4.1.1
      - name: Safe print
        env:
          PR_TITLE: \${{ github.event.pull_request.title }}
        run: echo "$PR_TITLE"
`
  );
  fs.writeFileSync(
    path.join(good, 'Dockerfile'),
    `FROM node:22.14-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci

FROM node:22.14-alpine
WORKDIR /app
COPY --from=builder /app /app
USER node
CMD ["node", "server.js"]
`
  );

  const goodRes = lintRepo(good);
  assert.equal(goodRes.summary.passed, true, 'Hardened repo must pass');
  assert.equal(goodRes.findings.length, 0, `Expected 0 findings, got ${JSON.stringify(goodRes.findings)}`);
  console.log('TEST 12 (Hardened multi-stage repo = 0 findings): PASS');
  console.log('ALL 12/12 TESTS PASSED');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
