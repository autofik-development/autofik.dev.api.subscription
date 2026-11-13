# Subscription API Service

NestJS REST API for managing subscriptions with a repository-pattern flow.

## Overview

This project exposes a simple subscription CRUD API. The current codebase keeps the repository layer in-memory, so it is easy to understand and test locally.

The current codebase is wired for MongoDB through TypeORM.

## Project Structure

```text
src/
  app.module.ts
  main.ts
  config/
    mongodbConfig.ts
    redisConfig.ts
  controller/
    subscription.ts
  domain/
    entities/
      subscription.ts
  repository/
    subscription.ts
  service/
    subscription.ts
```

## Features

- Repository pattern separation for controller, service, and repository
- REST CRUD routes for subscriptions
- MongoDB and Redis config helpers in `src/config`
- TypeORM repository implementation backed by MongoDB

## Environment Variables

Create a `.env` file from `.env.example`.

```env
NODE_ENV=development
PORT=3000

MONGODB_URI=mongodb://localhost:27017
MONGODB_DATABASE=autofik_subscription

REDIS_HOST=localhost
REDIS_PORT=6379
REDIS_PASSWORD=
REDIS_DB=0
```

## Distributed Tracing (Jaeger / OpenTelemetry)

Requests are traced end-to-end (HTTP → Nest controllers → Mongo/Redis/RabbitMQ calls) with [OpenTelemetry](https://opentelemetry.io/), exported over OTLP to Jaeger.

```bash
# Start a local Jaeger instance (UI + OTLP receiver) on autofik_network
docker compose up jaeger

# Then browse traces at:
# http://localhost:16686
```

- `JAEGER_ENABLED=false` turns tracing off entirely (it's always off when `NODE_ENV=test`).
- `JAEGER_EXPORTER_OTLP_ENDPOINT` points at Jaeger's OTLP/HTTP receiver — `http://jaeger:4318/v1/traces` when this service runs in `docker compose` on `autofik_network`, or `http://localhost:4318/v1/traces` when run on the host with `npm run start:dev`.
- `JAEGER_SAMPLE_RATIO` (0–1) controls what fraction of requests get traced; lower it in high-traffic environments.
- The `/health` and `/api-docs` endpoints are excluded from tracing to avoid noise from health checks and Swagger UI assets.

## API Routes

Base path: `/subscriptions`

- `POST /subscriptions` - create a subscription
- `GET /subscriptions` - list all subscriptions
- `GET /subscriptions/:id` - get one subscription by id
- `PATCH /subscriptions/:id` - update a subscription
- `DELETE /subscriptions/:id` - delete a subscription

## Request Example

```json
{
  "customerName": "Jane Doe",
  "customerEmail": "jane@example.com",
  "plan": "pro",
  "status": "active"
}
```

## Run

```bash
npm install
npm run start:dev
```

## Notes

- Subscription data is stored in MongoDB.
- The repository uses TypeORM, so schema synchronization is enabled for local development.

## create user db

db.createUser({
  user: "subscriptionUser",
  pwd: "LfVuGWGy1h0qn6f2dz38",
  roles: [
    { role: "readWrite", db: "subscription" }
  ]
})

## add user-context

curl -X POST http://localhost:4040/subscriptions \
  -H "Content-Type: application/json" \
  -H 'user-context: {"user":{"uuid":"11111111-1111-4111-8111-111111111111","userId":"37091571","role":"user","otpVerify":true,"profileVerify":true,"TokenStatus":"success","isLogout":false}}' \
  -d '{"planId":"xxxxxxxxxx"}'