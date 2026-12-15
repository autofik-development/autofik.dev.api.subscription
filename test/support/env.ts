process.env.NODE_ENV = 'test';
process.env.JAEGER_ENABLED = 'false';
process.env.MICROSERVICE_ADMIN_TOKEN =
  process.env.MICROSERVICE_ADMIN_TOKEN ?? 'test-admin-secret-token';
process.env.PLAN_SERVICE_URL =
  process.env.PLAN_SERVICE_URL ?? 'http://plans.test.invalid';
process.env['X-Service-Key'] =
  process.env['X-Service-Key'] ?? 'test-plan-service-key';
process.env.PAYMENT_APPROVAL_CHECK_INTERVAL_MS =
  process.env.PAYMENT_APPROVAL_CHECK_INTERVAL_MS ?? '3600000';
process.env.PAYMENT_APPROVAL_TIMEOUT_MS =
  process.env.PAYMENT_APPROVAL_TIMEOUT_MS ?? String(24 * 60 * 60 * 1000);
process.env.S3_FILE_URL =
  process.env.S3_FILE_URL ?? 'https://cdn.test.invalid/receipts';
process.env.S3_BUCKET_NAME =
  process.env.S3_BUCKET_NAME ?? 'test-receipts-bucket';
process.env.S3_REGION = process.env.S3_REGION ?? 'us-west-2';
