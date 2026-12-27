# ZeroStack AWS S3 & IAM Public Bucket Preflight Guard

Zero-dependency offline preflight auditor for Terraform (`.tf`), CloudFormation/SAM (`.yaml`/`.yml`/`.json`), and AWS CDK (`.ts`/`.py`) repositories (Node.js 18+). Catches public S3 ACLs, wildcard `Principal: "*"` bucket policies, missing or disabled `BlockPublicAccess`, overly permissive `iam:*` / `s3:*` wildcards, missing SSL transport deny, encryption, versioning, and orphaned multipart upload rules before deployment.

## Zero External Dependencies
- Pure Node.js standard library (`fs`, `path`, `assert`).
- Zero network calls, zero AWS credentials, and zero environment variable reads.
- Runs cleanly in GitHub Actions, GitLab CI, and local pre-commit hooks.

## Commands

```bash
# Audit infrastructure repo
node scripts/audit_aws_s3_iam.mjs ./infra

# Machine-readable JSON with strict P0 CI gate
node scripts/audit_aws_s3_iam.mjs ./infra --json --fail-on-p0

# Generate hardened private S3 bucket baseline
node scripts/audit_aws_s3_iam.mjs --generate-safe-s3 --format tf --name prod-data-bucket
node scripts/audit_aws_s3_iam.mjs --generate-safe-s3 --format cfn --name prod-data-bucket

# Run all 12 offline unit tests
node scripts/audit_aws_s3_iam.test.mjs
```

## More Offline Guardrails
- Interactive Browser-Local Dry-Run Playground: https://upidrop-store.pages.dev/playground
- Full MIT CLI Suite: https://github.com/arnabm14/production-guardrails-cli
