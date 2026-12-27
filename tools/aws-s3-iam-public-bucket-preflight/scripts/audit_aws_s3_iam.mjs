#!/usr/bin/env node
/**
 * ZeroStack AWS S3 & IAM Public Bucket Preflight Guard
 * Zero-dependency Node.js 18+ static security auditor for Terraform, CloudFormation, and AWS CDK.
 * No network calls. No environment variable reads.
 */

import fs from 'fs';
import path from 'path';

const INFRA_EXTS = new Set(['.tf', '.yaml', '.yml', '.json', '.ts', '.py', '.js']);

const IGNORE_DIRS = new Set([
  'node_modules',
  '.git',
  '.terraform',
  'dist',
  'build',
  'cdk.out',
  '.venv',
  'venv',
  '__pycache__',
]);

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) line++;
  }
  return line;
}

function collectInfraFiles(targetPath) {
  const stat = fs.statSync(targetPath);
  if (stat.isFile()) return [targetPath];
  const results = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!IGNORE_DIRS.has(entry.name)) walk(path.join(dir, entry.name));
      } else if (INFRA_EXTS.has(path.extname(entry.name).toLowerCase())) {
        results.push(path.join(dir, entry.name));
      }
    }
  }
  walk(targetPath);
  return results.sort();
}

export function auditAwsString(content, filePath = 'main.tf') {
  return auditAwsCollection([{ filePath, content }]);
}

export function auditAwsCollection(files) {
  const findings = [];
  const allJoined = files.map((f) => f.content).join('\n');

  const repoHasTfPab = /resource\s+"aws_s3_bucket_public_access_block"/i.test(allJoined);
  const repoHasTfEnc = /resource\s+"aws_s3_bucket_server_side_encryption_configuration"/i.test(allJoined);
  const repoHasTfVer = /resource\s+"aws_s3_bucket_versioning"/i.test(allJoined);
  const repoHasTfSslDeny = /aws:SecureTransport["']?\s*[:=\s\[]+["']?false/i.test(allJoined) && /Deny/i.test(allJoined);
  const repoHasTfMpu = /abort_incomplete_multipart_upload/i.test(allJoined);

  let s3BucketsScanned = 0;

  for (const { filePath, content } of files) {
    const ext = path.extname(filePath).toLowerCase();
    const hasAck = /s3-guard-ack/i.test(content);

    // 1. Public S3 ACLs (Terraform, CloudFormation, CDK)
    const publicAclRe = /(?:acl\s*=\s*["'](?:public-read|public-read-write|authenticated-read)["']|AccessControl\s*:\s*["']?(?:PublicRead|PublicReadWrite|AuthenticatedRead)["']?|publicReadAccess\s*:\s*true|public_read_access\s*=\s*True)/g;
    let m;
    while ((m = publicAclRe.exec(content)) !== null) {
      if (!hasAck) {
        findings.push({
          ruleId: 'AWS_S3_PUBLIC_ACL',
          severity: 'P0',
          file: filePath,
          line: lineNumberAt(content, m.index),
          message: `Public S3 ACL or public read access enabled (${m[0]}).`,
          fix: 'Remove public ACLs (`acl = "private"`, `publicReadAccess: false`) and serve public assets through CloudFront Origin Access Control (OAC).',
        });
      }
    }

    // 3. Explicit BlockPublicAccess flag disabled
    const disabledPabRe = /(?:block_public_acls|block_public_policy|ignore_public_acls|restrict_public_buckets|BlockPublicAcls|BlockPublicPolicy|IgnorePublicAcls|RestrictPublicBuckets)\s*[:=]\s*(?:false|False)\b/g;
    while ((m = disabledPabRe.exec(content)) !== null) {
      if (!hasAck) {
        findings.push({
          ruleId: 'AWS_S3_PUBLIC_ACCESS_BLOCK_DISABLED',
          severity: 'P0',
          file: filePath,
          line: lineNumberAt(content, m.index),
          message: `S3 Block Public Access guard explicitly disabled (${m[0]}).`,
          fix: 'Set all four Block Public Access settings (`block_public_acls`, `block_public_policy`, `ignore_public_acls`, `restrict_public_buckets`) to `true`.',
        });
      }
    }

    // 2. Wildcard Principal: "*" Allow in Bucket/Resource Policy without Condition
    const allowWildcardPrincipalRe = /(?:Effect["']?\s*[:=]\s*["']?Allow["']?[\s\S]{0,300}?Principal["']?\s*[:=]\s*(?:\{[\s\S]{0,80}?AWS["']?\s*[:=]\s*["']\*["'][\s\S]{0,40}?\}|["']\*["'])|Principal["']?\s*[:=]\s*(?:\{[\s\S]{0,80}?AWS["']?\s*[:=]\s*["']\*["'][\s\S]{0,40}?\}|["']\*["'])[\s\S]{0,300}?Effect["']?\s*[:=]\s*["']?Allow["']?)/g;
    while ((m = allowWildcardPrincipalRe.exec(content)) !== null) {
      const snippet = content.slice(m.index, m.index + m[0].length + 220);
      const isTrustPolicy = /AssumeRole/i.test(snippet);
      const hasCondition = /\bCondition\b|condition\s*\{/i.test(snippet);
      if (isTrustPolicy) {
        if (!hasCondition && !hasAck) {
          findings.push({
            ruleId: 'AWS_IAM_ASSUME_ROLE_WILDCARD_PRINCIPAL',
            severity: 'P0',
            file: filePath,
            line: lineNumberAt(content, m.index),
            message: 'IAM trust policy allows wildcard Principal (`*`) to AssumeRole without ExternalId or aws:PrincipalOrgID condition.',
            fix: 'Restrict Principal to an explicit AWS account/service ARN and add `sts:ExternalId` or `aws:PrincipalOrgID` conditions.',
          });
        }
      } else if (!hasCondition && !hasAck) {
        findings.push({
          ruleId: 'AWS_S3_WILDCARD_PRINCIPAL_POLICY',
          severity: 'P0',
          file: filePath,
          line: lineNumberAt(content, m.index),
          message: 'Bucket or resource policy grants `Effect: Allow` to wildcard `Principal: "*"` without a `Condition` block.',
          fix: 'Scope `Principal` to an explicit IAM role or CloudFront OAC service principal with `AWS:SourceArn` condition.',
        });
      }
    }

    // 5. Overly permissive IAM policy: Action "*" / "iam:*" / "s3:*" on Resource "*"
    const iamWildcardRe = /(?:Effect["']?\s*[:=]\s*["']?Allow["']?[\s\S]{0,360}?(?:Action|actions)["']?\s*[:=]\s*[\[\s"'\n-]*(?:\*|iam:\*|s3:\*)["'][\s\S]{0,240}?(?:Resource|resources)["']?\s*[:=]\s*[\[\s"'\n-]*\*["']|(?:Action|actions)["']?\s*[:=]\s*[\[\s"'\n-]*(?:\*|iam:\*|s3:\*)["'][\s\S]{0,240}?(?:Resource|resources)["']?\s*[:=]\s*[\[\s"'\n-]*\*["'])/g;
    while ((m = iamWildcardRe.exec(content)) !== null) {
      const ctxBefore = content.slice(Math.max(0, m.index - 120), m.index + m[0].length);
      const isDeny = /Effect["']?\s*[:=]\s*["']?Deny["']?/i.test(ctxBefore);
      if (!isDeny && !hasAck) {
        findings.push({
          ruleId: 'AWS_IAM_ADMIN_STAR_WILDCARD',
          severity: 'P0',
          file: filePath,
          line: lineNumberAt(content, m.index),
          message: 'Overly permissive IAM statement grants wildcard action (`*`, `iam:*`, or `s3:*`) on `Resource: "*"`.',
          fix: 'Replace wildcard actions with least-privilege verbs (`s3:GetObject`, `s3:PutObject`) scoped to exact bucket/prefix ARNs.',
        });
      }
    }

    // 4, 7, 8, 9, 10: Bucket-level posture checks (Terraform, CloudFormation, CDK)
    const bucketDefs = [];
    let bm;
    const tfBucketRe = /resource\s+"aws_s3_bucket"\s+"([^"]+)"/g;
    while ((bm = tfBucketRe.exec(content)) !== null) {
      bucketDefs.push({ kind: 'tf', name: bm[1], line: lineNumberAt(content, bm.index), index: bm.index });
    }
    const cfnBucketRe = /Type\s*:\s*["']?AWS::S3::Bucket(?![A-Za-z])["']?/g;
    while ((bm = cfnBucketRe.exec(content)) !== null) {
      bucketDefs.push({ kind: 'cfn', name: 'AWS::S3::Bucket', line: lineNumberAt(content, bm.index), index: bm.index });
    }
    const cdkBucketRe = /\b(?:new\s+s3\.Bucket|s3\.Bucket)\s*\(/g;
    while ((bm = cdkBucketRe.exec(content)) !== null) {
      bucketDefs.push({ kind: 'cdk', name: 's3.Bucket', line: lineNumberAt(content, bm.index), index: bm.index });
    }

    for (const b of bucketDefs) {
      s3BucketsScanned++;
      const localSlice = content.slice(b.index, b.index + 1600);

      if (b.kind === 'tf') {
        if (!repoHasTfPab && !hasAck) {
          findings.push({
            ruleId: 'AWS_S3_MISSING_BLOCK_PUBLIC_ACCESS',
            severity: 'P0',
            file: filePath,
            line: b.line,
            message: `Terraform bucket "${b.name}" has no matching \`aws_s3_bucket_public_access_block\` resource.`,
            fix: `Add \`resource "aws_s3_bucket_public_access_block" "${b.name}"\` with all four block flags set to \`true\`.`,
          });
        }
        if (!repoHasTfSslDeny && !hasAck) {
          findings.push({
            ruleId: 'AWS_S3_MISSING_SSL_TRANSPORT_DENY',
            severity: 'P1',
            file: filePath,
            line: b.line,
            message: `Terraform bucket "${b.name}" lacks an \`aws:SecureTransport: false\` Deny bucket policy.`,
            fix: 'Attach an `aws_s3_bucket_policy` denying all requests where `aws:SecureTransport` equals `"false"`.',
          });
        }
        if (!repoHasTfEnc && !hasAck) {
          findings.push({
            ruleId: 'AWS_S3_MISSING_ENCRYPTION',
            severity: 'P1',
            file: filePath,
            line: b.line,
            message: `Terraform bucket "${b.name}" lacks explicit \`aws_s3_bucket_server_side_encryption_configuration\`.`,
            fix: 'Add `aws_s3_bucket_server_side_encryption_configuration` with `aws:kms` (and `bucket_key_enabled = true`) or `AES256`.',
          });
        }
        if (!repoHasTfVer && !hasAck) {
          findings.push({
            ruleId: 'AWS_S3_MISSING_VERSIONING',
            severity: 'P2',
            file: filePath,
            line: b.line,
            message: `Terraform bucket "${b.name}" omits \`aws_s3_bucket_versioning\`.`,
            fix: 'Enable `aws_s3_bucket_versioning` (`status = "Enabled"`) to protect against accidental deletion and overwrites.',
          });
        }
        if (!repoHasTfMpu && !hasAck) {
          findings.push({
            ruleId: 'AWS_S3_MISSING_LIFECYCLE_ABORT_MPU',
            severity: 'P2',
            file: filePath,
            line: b.line,
            message: `Terraform bucket "${b.name}" omits an \`abort_incomplete_multipart_upload\` lifecycle rule.`,
            fix: 'Add `aws_s3_bucket_lifecycle_configuration` aborting incomplete multipart uploads after 7 days to stop orphaned storage charges.',
          });
        }
      } else if (b.kind === 'cfn') {
        if (!/PublicAccessBlockConfiguration/i.test(localSlice) && !hasAck) {
          findings.push({
            ruleId: 'AWS_S3_MISSING_BLOCK_PUBLIC_ACCESS',
            severity: 'P0',
            file: filePath,
            line: b.line,
            message: 'CloudFormation `AWS::S3::Bucket` omits `PublicAccessBlockConfiguration`.',
            fix: 'Add `PublicAccessBlockConfiguration` with all four flags set to `true`.',
          });
        }
        if (!/aws:SecureTransport/i.test(content) && !hasAck) {
          findings.push({
            ruleId: 'AWS_S3_MISSING_SSL_TRANSPORT_DENY',
            severity: 'P1',
            file: filePath,
            line: b.line,
            message: 'CloudFormation template lacks an `AWS::S3::BucketPolicy` denying `aws:SecureTransport: false`.',
            fix: 'Attach an `AWS::S3::BucketPolicy` with `Effect: Deny` when `Bool: { "aws:SecureTransport": false }`.',
          });
        }
        if (!/BucketEncryption/i.test(localSlice) && !hasAck) {
          findings.push({
            ruleId: 'AWS_S3_MISSING_ENCRYPTION',
            severity: 'P1',
            file: filePath,
            line: b.line,
            message: 'CloudFormation `AWS::S3::Bucket` omits `BucketEncryption`.',
            fix: 'Configure `BucketEncryption` using `aws:kms` or `AES256`.',
          });
        }
        if (!/VersioningConfiguration/i.test(localSlice) && !hasAck) {
          findings.push({
            ruleId: 'AWS_S3_MISSING_VERSIONING',
            severity: 'P2',
            file: filePath,
            line: b.line,
            message: 'CloudFormation `AWS::S3::Bucket` omits `VersioningConfiguration`.',
            fix: 'Add `VersioningConfiguration: { Status: Enabled }`.',
          });
        }
        if (!/AbortIncompleteMultipartUpload/i.test(localSlice) && !hasAck) {
          findings.push({
            ruleId: 'AWS_S3_MISSING_LIFECYCLE_ABORT_MPU',
            severity: 'P2',
            file: filePath,
            line: b.line,
            message: 'CloudFormation `AWS::S3::Bucket` omits `AbortIncompleteMultipartUpload` lifecycle cleanup.',
            fix: 'Add a `LifecycleConfiguration` rule with `AbortIncompleteMultipartUpload: { DaysAfterInitiation: 7 }`.',
          });
        }
      } else if (b.kind === 'cdk') {
        if (!/BlockPublicAccess\.BLOCK_ALL|blockPublicAccess/i.test(localSlice) && !hasAck) {
          findings.push({
            ruleId: 'AWS_S3_MISSING_BLOCK_PUBLIC_ACCESS',
            severity: 'P0',
            file: filePath,
            line: b.line,
            message: 'AWS CDK `s3.Bucket` omits `blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL`.',
            fix: 'Pass `blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL` to the `s3.Bucket` constructor.',
          });
        }
        if (!/enforceSSL\s*:\s*true|enforce_ssl\s*=\s*True/i.test(localSlice) && !hasAck) {
          findings.push({
            ruleId: 'AWS_S3_MISSING_SSL_TRANSPORT_DENY',
            severity: 'P1',
            file: filePath,
            line: b.line,
            message: 'AWS CDK `s3.Bucket` omits `enforceSSL: true`.',
            fix: 'Set `enforceSSL: true` (`enforce_ssl=True` in Python CDK) to auto-attach an SSL-only bucket policy.',
          });
        }
        if (!/encryption\s*[:=]/i.test(localSlice) && !hasAck) {
          findings.push({
            ruleId: 'AWS_S3_MISSING_ENCRYPTION',
            severity: 'P1',
            file: filePath,
            line: b.line,
            message: 'AWS CDK `s3.Bucket` omits explicit `encryption` configuration.',
            fix: 'Set `encryption: s3.BucketEncryption.S3_MANAGED` or `KMS_MANAGED`.',
          });
        }
        if (!/versioned\s*[:=]\s*(?:true|True)/i.test(localSlice) && !hasAck) {
          findings.push({
            ruleId: 'AWS_S3_MISSING_VERSIONING',
            severity: 'P2',
            file: filePath,
            line: b.line,
            message: 'AWS CDK `s3.Bucket` omits `versioned: true`.',
            fix: 'Enable `versioned: true` on production data buckets.',
          });
        }
        if (!/abortIncompleteMultipartUploadAfter|abort_incomplete_multipart_upload_after/i.test(localSlice) && !hasAck) {
          findings.push({
            ruleId: 'AWS_S3_MISSING_LIFECYCLE_ABORT_MPU',
            severity: 'P2',
            file: filePath,
            line: b.line,
            message: 'AWS CDK `s3.Bucket` omits `abortIncompleteMultipartUploadAfter` lifecycle rule.',
            fix: 'Add `lifecycleRules: [{ abortIncompleteMultipartUploadAfter: cdk.Duration.days(7) }]`.',
          });
        }
      }
    }
  }

  const summary = {
    filesScanned: files.length,
    s3BucketsScanned,
    p0: findings.filter((f) => f.severity === 'P0').length,
    p1: findings.filter((f) => f.severity === 'P1').length,
    p2: findings.filter((f) => f.severity === 'P2').length,
    totalFindings: findings.length,
  };

  return { summary, findings };
}

export function generateSafeS3({ format = 'tf', name = 'prod-private-bucket' }) {
  const safeId = name.replace(/[^a-zA-Z0-9_]/g, '_');
  if (format === 'cfn') {
    return `AWSTemplateFormatVersion: '2010-09-09'
Resources:
  PrivateBucket:
    Type: AWS::S3::Bucket
    Properties:
      BucketName: ${name}
      PublicAccessBlockConfiguration:
        BlockPublicAcls: true
        BlockPublicPolicy: true
        IgnorePublicAcls: true
        RestrictPublicBuckets: true
      BucketEncryption:
        ServerSideEncryptionConfiguration:
          - ServerSideEncryptionByDefault:
              SSEAlgorithm: AES256
      VersioningConfiguration:
        Status: Enabled
      LifecycleConfiguration:
        Rules:
          - Id: AbortIncompleteMultipart
            Status: Enabled
            AbortIncompleteMultipartUpload:
              DaysAfterInitiation: 7
  PrivateBucketPolicy:
    Type: AWS::S3::BucketPolicy
    Properties:
      Bucket: !Ref PrivateBucket
      PolicyDocument:
        Version: '2012-10-17'
        Statement:
          - Sid: EnforceTLSOnly
            Effect: Deny
            Principal: '*'
            Action: 's3:*'
            Resource:
              - !GetAtt PrivateBucket.Arn
              - !Sub '\${PrivateBucket.Arn}/*'
            Condition:
              Bool:
                'aws:SecureTransport': false
`;
  }

  return `resource "aws_s3_bucket" "${safeId}" {
  bucket = "${name}"
}

resource "aws_s3_bucket_public_access_block" "${safeId}" {
  bucket                  = aws_s3_bucket.${safeId}.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_server_side_encryption_configuration" "${safeId}" {
  bucket = aws_s3_bucket.${safeId}.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
    bucket_key_enabled = true
  }
}

resource "aws_s3_bucket_versioning" "${safeId}" {
  bucket = aws_s3_bucket.${safeId}.id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "${safeId}" {
  bucket = aws_s3_bucket.${safeId}.id
  rule {
    id     = "abort-incomplete-mpu"
    status = "Enabled"
    abort_incomplete_multipart_upload {
      days_after_initiation = 7
    }
  }
}

resource "aws_s3_bucket_policy" "${safeId}_tls" {
  bucket = aws_s3_bucket.${safeId}.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "EnforceTLSOnly"
        Effect    = "Deny"
        Principal = "*"
        Action    = "s3:*"
        Resource = [
          aws_s3_bucket.${safeId}.arn,
          "\${aws_s3_bucket.${safeId}.arn}/*"
        ]
        Condition = {
          Bool = {
            "aws:SecureTransport" = "false"
          }
        }
      }
    ]
  })
}
`;
}

function formatTextReport(result) {
  const { summary, findings } = result;
  const lines = [
    'ZeroStack AWS S3 & IAM Public Bucket Preflight Guard',
    `Files: ${summary.filesScanned} | S3 Buckets: ${summary.s3BucketsScanned}`,
    `Findings: ${summary.totalFindings} (P0: ${summary.p0}, P1: ${summary.p1}, P2: ${summary.p2})`,
    '',
  ];
  if (findings.length === 0) {
    lines.push('PASS: Zero public S3 bucket or wildcard IAM issues found.');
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
  if (args.includes('--generate-safe-s3')) {
    const getArg = (flag, fallback) => {
      const idx = args.indexOf(flag);
      return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
    };
    process.stdout.write(
      generateSafeS3({
        format: getArg('--format', 'tf'),
        name: getArg('--name', 'prod-private-bucket'),
      })
    );
    return;
  }

  const target = args.find((a) => !a.startsWith('-'));
  if (!target) {
    console.error('Usage: node scripts/audit_aws_s3_iam.mjs <path> [--json] [--fail-on-p0] [--fail-on-p1]');
    console.error('   or: node scripts/audit_aws_s3_iam.mjs --generate-safe-s3 --format tf|cfn --name <bucket>');
    process.exit(2);
  }

  const files = collectInfraFiles(target).map((fp) => ({
    filePath: fp,
    content: fs.readFileSync(fp, 'utf8'),
  }));
  const result = auditAwsCollection(files);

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
