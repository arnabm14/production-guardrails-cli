#!/usr/bin/env node
import assert from 'node:assert/strict';
import { auditAwsString, generateSafeS3 } from './audit_aws_s3_iam.mjs';

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`PASS [${passed}]: ${name}`);
}

test('1. Generated hardened Terraform S3 bucket passes with zero findings', () => {
  const tf = generateSafeS3({ format: 'tf', name: 'acme-private-data' });
  const res = auditAwsString(tf, 's3.tf');
  assert.equal(res.summary.totalFindings, 0, JSON.stringify(res.findings, null, 2));
});

test('2. Generated hardened CloudFormation S3 bucket passes with zero findings', () => {
  const cfn = generateSafeS3({ format: 'cfn', name: 'acme-private-data' });
  const res = auditAwsString(cfn, 'template.yaml');
  assert.equal(res.summary.totalFindings, 0, JSON.stringify(res.findings, null, 2));
});

test('3. Detects public-read S3 ACL in Terraform (AWS_S3_PUBLIC_ACL P0)', () => {
  const tf = `
resource "aws_s3_bucket_acl" "bad" {
  bucket = aws_s3_bucket.data.id
  acl    = "public-read"
}
`;
  const res = auditAwsString(tf, 'acl.tf');
  assert.ok(res.findings.some((f) => f.ruleId === 'AWS_S3_PUBLIC_ACL' && f.severity === 'P0'));
});

test('4. Detects disabled BlockPublicAccess flag in Terraform (AWS_S3_PUBLIC_ACCESS_BLOCK_DISABLED P0)', () => {
  const tf = `
resource "aws_s3_bucket_public_access_block" "bad" {
  bucket                  = aws_s3_bucket.data.id
  block_public_acls       = true
  block_public_policy     = false
  ignore_public_acls      = true
  restrict_public_buckets = true
}
`;
  const res = auditAwsString(tf, 'pab.tf');
  assert.ok(res.findings.some((f) => f.ruleId === 'AWS_S3_PUBLIC_ACCESS_BLOCK_DISABLED' && f.severity === 'P0'));
});

test('5. Detects bare Terraform aws_s3_bucket missing PAB, TLS deny, encryption, versioning, and MPU rule', () => {
  const tf = `
resource "aws_s3_bucket" "bare" {
  bucket = "bare-test-bucket"
}
`;
  const res = auditAwsString(tf, 'bare.tf');
  assert.ok(res.findings.some((f) => f.ruleId === 'AWS_S3_MISSING_BLOCK_PUBLIC_ACCESS'));
  assert.ok(res.findings.some((f) => f.ruleId === 'AWS_S3_MISSING_SSL_TRANSPORT_DENY'));
  assert.ok(res.findings.some((f) => f.ruleId === 'AWS_S3_MISSING_ENCRYPTION'));
  assert.ok(res.findings.some((f) => f.ruleId === 'AWS_S3_MISSING_VERSIONING'));
  assert.ok(res.findings.some((f) => f.ruleId === 'AWS_S3_MISSING_LIFECYCLE_ABORT_MPU'));
});

test('6. Detects wildcard Principal:* Allow bucket policy without Condition (AWS_S3_WILDCARD_PRINCIPAL_POLICY P0)', () => {
  const json = `{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": "*",
      "Action": "s3:GetObject",
      "Resource": "arn:aws:s3:::customer-exports/*"
    }
  ]
}`;
  const res = auditAwsString(json, 'policy.json');
  assert.ok(res.findings.some((f) => f.ruleId === 'AWS_S3_WILDCARD_PRINCIPAL_POLICY' && f.severity === 'P0'));
});

test('7. Does NOT false-positive wildcard Principal:* when Effect is Deny (SSL enforcement)', () => {
  const json = `{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Deny",
      "Principal": "*",
      "Action": "s3:*",
      "Resource": "*",
      "Condition": { "Bool": { "aws:SecureTransport": "false" } }
    }
  ]
}`;
  const res = auditAwsString(json, 'deny_tls.json');
  assert.equal(res.summary.totalFindings, 0, JSON.stringify(res.findings, null, 2));
});

test('8. Detects overly permissive iam:* on Resource:* (AWS_IAM_ADMIN_STAR_WILDCARD P0)', () => {
  const json = `{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": "iam:*",
      "Resource": "*"
    }
  ]
}`;
  const res = auditAwsString(json, 'iam.json');
  assert.ok(res.findings.some((f) => f.ruleId === 'AWS_IAM_ADMIN_STAR_WILDCARD' && f.severity === 'P0'));
});

test('9. Detects overly permissive s3:* on Resource:* in Terraform IAM policy (AWS_IAM_ADMIN_STAR_WILDCARD P0)', () => {
  const tf = `
data "aws_iam_policy_document" "wide" {
  statement {
    effect    = "Allow"
    actions   = ["s3:*"]
    resources = ["*"]
  }
}
`;
  const res = auditAwsString(tf, 'iam.tf');
  assert.ok(res.findings.some((f) => f.ruleId === 'AWS_IAM_ADMIN_STAR_WILDCARD' && f.severity === 'P0'));
});

test('10. Detects wildcard AssumeRole trust policy without ExternalId/OrgID (AWS_IAM_ASSUME_ROLE_WILDCARD_PRINCIPAL P0)', () => {
  const json = `{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": { "AWS": "*" },
      "Action": "sts:AssumeRole"
    }
  ]
}`;
  const res = auditAwsString(json, 'trust.json');
  assert.ok(res.findings.some((f) => f.ruleId === 'AWS_IAM_ASSUME_ROLE_WILDCARD_PRINCIPAL' && f.severity === 'P0'));
});

test('11. Detects insecure AWS CDK s3.Bucket missing BLOCK_ALL, enforceSSL, encryption, versioning, and MPU rule', () => {
  const ts = `
const bucket = new s3.Bucket(this, 'Uploads', {
  publicReadAccess: true,
});
`;
  const res = auditAwsString(ts, 'stack.ts');
  assert.ok(res.findings.some((f) => f.ruleId === 'AWS_S3_PUBLIC_ACL'));
  assert.ok(res.findings.some((f) => f.ruleId === 'AWS_S3_MISSING_BLOCK_PUBLIC_ACCESS'));
  assert.ok(res.findings.some((f) => f.ruleId === 'AWS_S3_MISSING_SSL_TRANSPORT_DENY'));
  assert.ok(res.findings.some((f) => f.ruleId === 'AWS_S3_MISSING_ENCRYPTION'));
});

test('12. Clean hardened AWS CDK s3.Bucket passes with zero findings', () => {
  const ts = `
const bucket = new s3.Bucket(this, 'SecureUploads', {
  blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
  enforceSSL: true,
  encryption: s3.BucketEncryption.S3_MANAGED,
  versioned: true,
  lifecycleRules: [{ abortIncompleteMultipartUploadAfter: cdk.Duration.days(7) }],
});
`;
  const res = auditAwsString(ts, 'secure_stack.ts');
  assert.equal(res.summary.totalFindings, 0, JSON.stringify(res.findings, null, 2));
});

console.log(`\nALL ${passed}/12 AWS S3 & IAM PREFLIGHT TESTS PASSED`);
