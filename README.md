# Subscription API Service

NestJS REST API for managing subscriptions with a repository-pattern flow.

## Overview

This project exposes a simple subscription CRUD API. The current codebase keeps the repository layer in-memory, so it is easy to understand and test locally.

If you want to switch to TypeORM later, only the repository layer and module wiring need to change.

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
- In-memory repository implementation for fast local development

## Environment Variables

Create a `.env` file from `.env.example`.

```env
NODE_ENV=development
PORT=3000

MONGODB_URI=mongodb://localhost:27017
MONGODB_DATABASE=autofik_subscription
MONGODB_AUTH_SOURCE=admin
MONGODB_CONNECT_TIMEOUT_MS=3000

REDIS_HOST=localhost
REDIS_PORT=6379
REDIS_PASSWORD=
REDIS_DB=0
```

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

- Subscription data is stored in memory and resets when the app restarts.
- The current structure is compatible with replacing the repository implementation with TypeORM later.
