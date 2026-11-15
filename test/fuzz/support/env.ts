// Runs before any module is imported (jest `setupFiles`). Several production
// modules read process.env at import time, so the test environment must be
// fixed here, never inside a spec. Nothing in this file may point at real
// infrastructure.
process.env.NODE_ENV = 'test';
process.env.JAEGER_ENABLED = 'false';
// Admin routes (AdminTokenMiddleware) are exercised with a known secret.
process.env.MICROSERVICE_ADMIN_TOKEN = 'subscription-fuzz-admin-token';
// The plan service (super admin) is stubbed; these only shape the request.
process.env.PLAN_SERVICE_URL = 'http://plans.fuzz.invalid';
process.env['X-Service-Key'] = 'subscription-fuzz-plan-key';
// Keep the in-process approval-timeout timer from ever firing on its own;
// specs call the checker explicitly.
process.env.PAYMENT_APPROVAL_CHECK_INTERVAL_MS = '3600000';
process.env.PAYMENT_APPROVAL_TIMEOUT_MS = String(24 * 60 * 60 * 1000);
// Receipt links the app sends as text must point into this storage.
process.env.S3_FILE_URL = 'https://receipts.fuzz.invalid';
