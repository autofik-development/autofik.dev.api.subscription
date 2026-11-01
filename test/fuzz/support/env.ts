// Runs before any module is imported (jest `setupFiles`). Several production
// modules read process.env at import time, so the test environment must be
// fixed here, never inside a spec. Nothing in this file may point at real
// infrastructure.
process.env.NODE_ENV = 'test';
process.env.JAEGER_ENABLED = 'false';
process.env.SERVICE_CODE = 'subscription-fuzz';
// Admin routes (AdminTokenMiddleware) are exercised with a known secret.
process.env.MICROSERVICE_ADMIN_TOKEN = 'subscription-fuzz-admin-token';
process.env.MEDUSA_BASE_URL = 'http://medusa.fuzz.invalid';
process.env.MEDUSA_PUBLISHABLE_API_KEY = 'pk_fuzz';
// Keep the in-process approval-timeout timer from ever firing on its own;
// specs call the checker explicitly.
process.env.PAYMENT_APPROVAL_CHECK_INTERVAL_MS = '3600000';
process.env.PAYMENT_APPROVAL_TIMEOUT_MS = String(24 * 60 * 60 * 1000);
