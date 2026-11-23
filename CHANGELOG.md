# Changelog

All notable changes to the `autofik.dev.api.subscription` microservice are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Automated Docker Hub release workflow (`.github/workflows/release.yml`) triggered on published GitHub releases and manual workflow dispatches.

### Changed
- Cleaned up redundant local image pruning and hub removal targets in `Makefile` in favor of CI/CD automation.

---

## [1.1.0] - 2026-11-15

### Added
- **RabbitMQ Retry & Dead Letter Queue (DLQ):** Implemented resilient message retry mechanism and dead-letter queue handling for asynchronous event consumers (#111).
- **Payment Receipt Link Validation:** Added validation rules for payment receipt URLs submitted during checkout (#111).

### Changed
- **SSO Role Preservation:** Preserved incoming SSO user roles from gateway headers without overriding during user context evaluation (#111).
- **Single Open Subscription Policy:** Enforced restriction permitting only one active/pending subscription per user (#111).

---

## [1.0.9] - 2026-11-14

### Added
- **`X-Service-Key` Authentication:** Added support for `X_SERVICE_KEY` / `X-Service-Key` header authentication to replace `PLAN_SERVICE_KEY` (#109).

### Changed
- **SSO Gateway Context:** Updated user context verification to correctly handle SSO metadata forwarded by the gateway (#105).
- **Plan Caching & Naming Refactor:** Refactored internal file naming and improved plan cache layer (#107).

---

## [1.0.8] - 2026-11-12

### Added
- **Microservice Token Fetching:** Implemented token retrieval logic for inter-service communication (#101).

### Fixed
- **Admin Payment Approval Verification:** Fixed admin payment approval endpoint to authenticate via microservice token (#103).

---

## [1.0.7] - 2026-11-11

### Changed
- **Service-Code Validation:** Restored and adjusted `service-code` header validation rules (#99).

### Fixed
- **Dependency Conflicts:** Resolved dependency version mismatches in `package.json` (#97).

---

## [1.0.6] - 2026-11-08

### Added
- **Token Balance Synchronization:** Implemented consumer logic to sync `tokenBalance` upon receiving `billing.tokens_consumed` RabbitMQ events (#94).

### Changed
- **Dependency Upgrades:** Upgraded MongoDB driver to 7.8, OpenTelemetry SDK to 2.12.0, auto-instrumentations to 0.82.0, and ts-jest to 29.4.15 (#87, #88, #89, #90).

---

## [1.0.5] - 2026-11-06

### Added
- **Telegram Bot Notifications:** Added Telegram Bot service for real-time alerting on critical system events (#92).
- **Support for All 8 Plan Tiers:** Expanded plan tier handling to support 8 distinct tiers (`Free`, `Starter`, `Standard`, `Pro`, `Unlimited`, `Basic`, `Premium`) (#83).
- **Admin Route Protection:** Required `microservice_admin_token` authentication for all admin subscription routes (#86).

### Changed
- **Super Admin Plan Retrieval:** Configured Medusa client to use super admin credentials for plan retrieval.
- **Swagger Documentation:** Updated API schema and Swagger documentation versions.

---

## [1.0.4] - 2026-10-20

### Fixed
- **Docker Build Compatibility:** Resolved Docker build failures by addressing typing and build issues across `@nestjs/platform-express` 11, TypeScript 5.9, and user role typings.

---

## [1.0.3] - 2026-10-20

### Changed
- **Dependencies:** Updated `globals` dependency (#76).

---

## [1.0.1] - 2026-10-20

### Added
- **Fuzz Testing Suite:** Introduced property-based fuzz testing (`fast-check`) under `test/fuzz` to test system invariants and edge cases (#80).
- **Payment Receipt Validation:** Added initial receipt validation checks (#80).
- **Service Code Validation:** Enforced `service-code` header check against allowed gateway service codes (#73).

### Changed
- **User Context Extraction:** Updated user context extraction from API Gateway headers (#73).
- **Dependency Upgrades:** Upgraded TypeScript, Prettier, and NestJS platform packages.

---

## [1.0.0] - 2026-09-20

### Added
- **Core Architecture:** Initial release of the subscription API service built on NestJS, TypeORM with MongoDB driver, and Redis.
- **Subscription Management:** CRUD APIs for managing customer subscriptions (`POST /subscriptions`, `GET /subscriptions`, `GET /subscriptions/:id`, `GET /subscriptions/me`).
- **Payment Lifecycle & Approval:** Payment status transitions, rejection reasons, admin approval/rejection endpoints, and payment timeout handling.
- **QR Code & Deep Link:** Support for `qrImage` and `deepLink` checkout URLs on `GET /subscriptions/me`.
- **Message Queues:** RabbitMQ setup with consumers for asynchronous billing and subscription events.
- **Push Notifications:** OneSignal integration for alerting users on subscription status updates (#71).
- **Observability:** OpenTelemetry and Jaeger distributed tracing across HTTP, MongoDB, Redis, and RabbitMQ (#56).
- **State Tracking:** Request-level state tracking across API endpoints (#48).
- **API Documentation:** OpenAPI / Swagger interactive documentation at `/api-docs` (#31).
