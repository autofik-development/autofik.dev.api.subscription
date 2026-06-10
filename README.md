# Subscription API Service

NestJS REST API for managing subscriptions with a repository-pattern flow.

## Overview

This project exposes a simple subscription CRUD API. The current codebase keeps the repository layer in-memory, so it is easy to understand and test locally.

The current codebase is wired for Postgres through TypeORM.

## Project Structure

```text
src/
  app.module.ts
  main.ts
  config/
    postgresConfig.ts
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
- PostgreSQL and Redis config helpers in `src/config`
- TypeORM repository implementation backed by Postgres

## Environment Variables

Create a `.env` file from `.env.example`.

```env
NODE_ENV=development
PORT=3000

POSTGRES_HOST=localhost
POSTGRES_PORT=5432
POSTGRES_USER=postgres
POSTGRES_PASSWORD=postgres
POSTGRES_DATABASE=autofik_subscription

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

- Subscription data is stored in Postgres.
- The repository uses TypeORM, so schema synchronization is enabled for local development.
