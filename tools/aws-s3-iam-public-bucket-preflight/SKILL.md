---
name: aws-s3-iam-public-bucket-preflight
version: 1.0.0
description: Zero-dependency static security preflight for Terraform, CloudFormation/SAM, and AWS CDK catching public S3 ACLs, wildcard Principal:* bucket policies, missing or disabled BlockPublicAccess, overly permissive iam:* / s3:* wildcards, missing SSL transport deny, encryption, versioning, and multipart lifecycle cleanup.
author: Arnab Mondal (ZeroStack Studio)
license: MIT
tags:
  - aws
  - s3
  - iam
  - terraform
  - cloudformation
  - cdk
  - cloud-security
---

# ZeroStack AWS S3 & IAM Public Bucket Preflight Guard

Audit Terraform (`.tf`), CloudFormation/SAM (`.yaml`/`.yml`/`.json`), and AWS CDK (`.ts`/`.py`) repositories offline with zero external dependencies, zero network calls, and zero AWS credentials to catch public S3 bucket leaks, wildcard IAM policies, missing BlockPublicAccess controls, and plaintext HTTP bucket access before `terraform apply` or `cdk deploy`.

## What It Catches (10 Production AWS S3 & IAM Security Rules)

1. **`AWS_S3_PUBLIC_ACL` (`P0`):** Sets `public-read`, `public-read-write`, `authenticated-read`, `PublicRead`, or `PublicReadWrite` ACL on an S3 bucket or object.
2. **`AWS_S3_WILDCARD_PRINCIPAL_POLICY` (`P0`):** Bucket policy grants `Effect: Allow` to `Principal: "*"` or `AWS: "*"` without a scoping `Condition` block, exposing objects to the public internet.
3. **`AWS_S3_PUBLIC_ACCESS_BLOCK_DISABLED` (`P0`):** Explicitly disables any of the four S3 Block Public Access flags (`block_public_acls`, `block_public_policy`, `ignore_public_acls`, `restrict_public_buckets` set to `false`).
4. **`AWS_S3_MISSING_BLOCK_PUBLIC_ACCESS` (`P0`):** Declares an `aws_s3_bucket`, `AWS::S3::Bucket`, or `new s3.Bucket(...)` without a matching `aws_s3_bucket_public_access_block` / `PublicAccessBlockConfiguration` / `BlockPublicAccess.BLOCK_ALL`.
5. **`AWS_IAM_ADMIN_STAR_WILDCARD` (`P0`):** IAM policy grants `Action: "*"`, `iam:*`, or `s3:*` against `Resource: "*"` with `Effect: Allow`, creating full-account escalation or bucket-wipeout blast radius.
6. **`AWS_IAM_ASSUME_ROLE_WILDCARD_PRINCIPAL` (`P0`):** Role trust policy (`assume_role_policy` / `AssumeRolePolicyDocument`) allows `Principal: "*"` / `AWS: "*"` without `ExternalId` or `aws:PrincipalOrgID`.
7. **`AWS_S3_MISSING_SSL_TRANSPORT_DENY` (`P1`):** S3 bucket omits `aws:SecureTransport: false` Deny policy (or CDK `enforceSSL: true`), permitting unencrypted HTTP traffic.
8. **`AWS_S3_MISSING_ENCRYPTION` (`P1`):** S3 bucket omits server-side encryption configuration (`aws_s3_bucket_server_side_encryption_configuration`, `BucketEncryption`, or CDK `encryption`).
9. **`AWS_S3_MISSING_VERSIONING` (`P2`):** S3 bucket lacks versioning (`aws_s3_bucket_versioning`, `VersioningConfiguration`, or CDK `versioned: true`), leaving no recovery path from accidental deletes or overwrites.
10. **`AWS_S3_MISSING_LIFECYCLE_ABORT_MPU` (`P2`):** S3 bucket lacks an `abort_incomplete_multipart_upload` / lifecycle cleanup rule, accumulating silent orphaned multipart storage charges.

## Quick Usage

Audit any Terraform, CloudFormation, or CDK repo:

```bash
node scripts/audit_aws_s3_iam.mjs /path/to/infra-repo
```

CI/CD JSON gate (exits `1` if any `P0` public-bucket or wildcard-IAM blocker exists):

```bash
node scripts/audit_aws_s3_iam.mjs /path/to/infra-repo --json --fail-on-p0
```

Generate a hardened private S3 bucket baseline (`tf` or `cfn`):

```bash
node scripts/audit_aws_s3_iam.mjs --generate-safe-s3 --format tf --name prod-assets-bucket
node scripts/audit_aws_s3_iam.mjs --generate-safe-s3 --format cfn --name prod-assets-bucket
```

## Agent Workflow Instructions

1. Run `node scripts/audit_aws_s3_iam.mjs <infra-path> --json`.
2. Present findings grouped by `P0 BLOCKER`, `P1 HIGH`, and `P2 MEDIUM` with exact `file:line` pointers and minimal-privilege Terraform/CloudFormation/CDK patches.
3. Offer `--generate-safe-s3 --format tf|cfn` when the user needs a locked-down private S3 bucket starter.

## Self-Test

Verify all 12 offline unit tests:

```bash
node scripts/audit_aws_s3_iam.test.mjs
```

## Production Guardrail Bundles & 1:1 Reviews (ZeroStack Studio)

Pair this free AWS S3 & IAM preflight with our full cloud, database, and billing guardrail bundles:
- **Cloud, Data & Security Dev Guardrails Bundle (4 Skills, Save $18 / 43%):** https://www.agensi.io/bundles/cloud-data-security-dev-guardrails-bundle-4-skills
- **Full-Stack SaaS Billing, DB & RLS Security Bundle (3 Skills, Save $11 / 37%):** https://www.agensi.io/bundles/full-stack-saas-billing-db-rls-security-bundle-3-skills
- **ZeroStack Production Guardrails Suite (4 Skills, Save $22 / 36%):** https://www.agensi.io/bundles/zerostack-production-guardrails-suite-4-skills
- **Full Creator Catalog (23 Skills):** https://www.agensi.io/creators/arnab-mondal
- **1:1 Cloud Security & Cost Review (Rs 199):** https://topmate.io/arnab14
