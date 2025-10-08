# Kanban Backend Monorepo

This workspace hosts a Fastify + Prisma implementation of a Kanban backend organized as small Node.js services. The gateway handles authentication and request routing, while dedicated services manage core domains (auth, boards, tasks, memberships, users). Everything runs without Docker – just Node.js and a PostgreSQL connection.

## Service Overview

- **gateway** – Edge Fastify server that verifies JWTs and forwards traffic to internal services.
- **auth-service** – Handles registration, login, JWT issuance, and token verification.
- **user-service** – Exposes profile lookup endpoints plus basic user stats.
- **board-service** – CRUD for boards and columns with positional ordering.
- **task-service** – Task lifecycle, column moves, ordering, and assignee management.
- **membership-service** – Board membership listing and invite management.

All services share the same PostgreSQL schema, managed independently via Prisma. Each service owns its own Prisma client and migrations to stay decoupled.

## Prerequisites

- Node.js 20+
- PostgreSQL database (local or remote)

## Environment Variables

Copy `.env` files from the provided examples and adjust as needed.

```bash
cp .env.example .env
cp services/*/.env.example services/*/.env
```

Important variables:

- `DATABASE_URL` (PostgreSQL connection string)
- `JWT_SECRET` (must match between gateway and auth-service)
- `ALLOW_ORIGIN` (comma separated list of allowed origins for CORS; set it on the gateway and every service so browsers can send `GET/POST/PATCH/DELETE` requests without preflight issues)

## Install & Generate Prisma Clients

```bash
npm install
npm run prisma:generate
# Creates/updates tables across every service (uses the task-service schema superset)
npm run prisma:push
```

> The workspace runs Prisma 5.22 to keep NodeNext-friendly builds stable.
> The helper at `scripts/prisma-run.mjs` creates the cross-service `@prisma/client` symlink automatically before delegating to the Prisma CLI, so the same command works on macOS, Linux, and Windows without additional setup.

If you manage migrations via Prisma migrate, deploy them once the database is provisioned:

```bash
export DATABASE_URL="postgresql://user:pass@localhost:5432/kanban"
npm run prisma:deploy
```

> Each service keeps its own `prisma` folder. When you run the commands above they execute against every workspace.
> `npm run prisma:push` relies on the task-service schema, which contains the full shared data model, so all tables are provisioned without dropping other services’ objects. To run a command for a single service directly, execute it in that service directory with `node ../../scripts/prisma-run.mjs <command ...>`.

## Run All Services

```bash
npm run dev
```

This spins up:

- Gateway on `http://localhost:4000`
- Auth on `http://localhost:4100`
- Board on `http://localhost:4101`
- User on `http://localhost:4102`
- Task on `http://localhost:4103`
- Membership on `http://localhost:4104`

You can run any service individually with `npm run dev:<name>` (for example `npm run dev:task`).

> Frontend applications should call the API through the gateway (`http://localhost:4000`) only. The gateway validates JWTs, answers preflight checks, and rewrites paths before forwarding traffic to the internal services.

## Database Model

The Prisma schemas mirror the provided DBML:

- `users`, `boards`, `board_columns`, `board_members`
- `tasks`, `task_assignees`
- `role` enum with `owner` and `member`

Columns use integer `position` fields for ordering inside their parent (boards or columns). The services enforce consistency when reordering or moving records through deterministic transactions.

## Request Flow

1. Clients authenticate through `/api/auth/login` or `/api/auth/register` (gateway proxies to auth-service).
2. The gateway validates `Authorization: Bearer <token>` for all other routes, injects `x-user-id`, and forwards the request to the correct service.
3. Services rely solely on `x-user-id` for authorization checks, keeping JWT logic centralized in auth/gateway.

## API Reference

Unless stated otherwise, every endpoint below lives behind the gateway and must be called with:

- `Authorization: Bearer <JWT>` – issued by `/api/auth/login` or `/api/auth/register`
- `Content-Type: application/json` for requests with a body

The gateway forwards headers to internal services and adds the `x-user-id` header expected by the downstream Fastify handlers.

### Authentication (`/api/auth`)

- `POST /api/auth/register`
  - Body: `{"username": "alice", "password": "superSecret123"}`
  - Creates a user, returns `201` with `{ "accessToken": string, "user": { id, username, createdAt } }`
- `POST /api/auth/login`
  - Body identical to register; returns `200` with access token + user payload when credentials match
- `POST /api/auth/verify`
  - Requires `Authorization` header; returns `{ "valid": true, "payload": { uid, username } }` or `401 { "valid": false }`
- `GET /api/auth/health`
  - Liveness probe, no auth required

### Users (`/api/users`)

- `GET /api/users/me`
  - Returns the caller profile with `ownedBoardCount` and `membershipCount`
- `GET /api/users/:userId`
  - Fetches a public view (id, username, createdAt) for the target user
- `GET /api/users`
  - Query params:
    - `q` – optional search term (substring match on username, max 50 chars)
    - `limit` – optional integer (default 10, max 50)
  - Returns an alphabetized list of matched users
- `GET /api/users/health`
  - Liveness probe

### Boards (`/api/boards`)

- `GET /api/boards`
  - Lists boards the caller owns or is a member of. Each entry contains columns ordered by `position`, plus `memberCount`
- `POST /api/boards`
  - Body:

    ```json
    {
      "name": "Q4 Planning",
      "columns": [{"name": "Todo"}, {"name": "Doing"}] // optional, defaults to a single "Todo" column
    }

    ```

  - Creates a board the caller owns and seeds membership + default columns
- `GET /api/boards/:boardId`
  - Returns board metadata, ordered columns, and member list (`userId`, `username`, `role`, `addedAt`)
- `PATCH /api/boards/:boardId`
  - Body: `{"name": "New name"}` – owner only
- `DELETE /api/boards/:boardId`
  - Owner only; removes the board, its columns, memberships, and tasks in a single transaction
- `POST /api/boards/:boardId/columns`
  - Body: `{"name": "Backlog", "position": 2}` (`position` optional; inserts at end when omitted)
  - Inserts a column and reorders existing ones
- `PATCH /api/boards/:boardId/columns/:columnId`
  - Body (at least one field): `{"name": "...", "position": 3}`
  - Renames/reorders a column inside the board
- `DELETE /api/boards/:boardId/columns/:columnId`
  - Removes a column and its tasks, then compacts the remaining column positions
- `GET /api/boards/health`
  - Liveness probe

### Tasks (`/api/tasks`)

- `GET /api/tasks/boards/:boardId`
  - Lists every task on the board ordered by column->position, including assignees `{userId, username, assignedAt}`
- `POST /api/tasks`
  - Body:

    ```json

    {
      "boardId": 1,
      "columnId": 3,
      "title": "Draft specs",
      "position": 2,         // optional, default append
      "assigneeIds": [4, 7]  // optional, validated against board membership
    }

    ```

  - Creates a task and bumps column positions as needed
- `PATCH /api/tasks/:taskId`
  - Body (at least one field):

    ```json

    {
      "title": "Updated",
      "columnId": 4,  // optional move to another column
      "position": 1   // optional reorder inside current/new column
    }

    ```

  - Handles column moves and re-indexing atomically
- `POST /api/tasks/:taskId/assignees`
  - Body: `{"userIds": [4, 7]}`
  - Adds one or more board members as assignees (silently skips duplicates)
- `DELETE /api/tasks/:taskId/assignees/:userId`
  - Removes a specific assignment
- `DELETE /api/tasks/:taskId`
  - Creator or board owner can delete; the service closes gaps in column positions afterwards
- `GET /api/tasks/health`
  - Liveness probe

### Membership (`/api/invites`)

- `GET /api/invites/:boardId`
  - Lists every board member with their role. Caller must belong to the board
- `POST /api/invites`
  - Body: `{"boardId": 1, "userId": 7, "role": "member"}` (`role` optional, defaults to `member`)
  - Owner-only endpoint to add a member; prevents duplicate or owner invites
- `PATCH /api/invites/:boardId/:userId`
  - Body: `{"role": "owner" | "member"}`
  - Owner-only; cannot downgrade the board owner
- `DELETE /api/invites/:boardId/:userId`
  - Removes a membership. Members may remove themselves; otherwise owner privilege is required. Owner cannot be removed
- `GET /api/invites/health`
  - Liveness probe

### Gateway

- `GET /api/health` – health check for the gateway itself
- Any `/api/<service>/health` request is proxied straight through to the underlying service
