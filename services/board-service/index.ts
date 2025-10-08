import "dotenv/config";
import Fastify, { FastifyRequest } from "fastify";
import sensible from "@fastify/sensible";
import cors from "@fastify/cors";
import { Prisma, PrismaClient, Role } from "./generated/prisma/index.js";
import { z } from "zod";

const prisma = new PrismaClient();

const app = Fastify({
  logger: {
    level: process.env.LOG_LEVEL || "info",
  },
});

await app.register(sensible);
await app.register(cors, {
  origin: process.env.ALLOW_ORIGIN?.split(",") ?? true,
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["authorization", "content-type"],
});

app.setErrorHandler((error, request, reply) => {
  request.log.error(error);
  if (error.validation) {
    return reply.status(422).send({
      error: "Validation error",
      details: error.validation,
    });
  }
  return reply.status(error.statusCode ?? 500).send({
    error: error.message,
  });
});

const boardIdParams = z.object({
  boardId: z.coerce.number().int().positive(),
});

const columnIdParams = boardIdParams.extend({
  columnId: z.coerce.number().int().positive(),
});

const createBoardBody = z.object({
  name: z
    .string()
    .min(1, "name is required")
    .max(120, "name is too long")
    .transform((value) => value.trim()),
  columns: z
    .array(
      z.object({
        name: z
          .string()
          .min(1, "column name is required")
          .max(120, "column name is too long")
          .transform((value) => value.trim()),
      }),
    )
    .max(10)
    .optional(),
});

const updateBoardBody = z.object({
  name: z
    .string()
    .min(1, "name is required")
    .max(120, "name is too long")
    .transform((value) => value.trim()),
});

const createColumnBody = z.object({
  name: z
    .string()
    .min(1, "column name is required")
    .max(120, "column name is too long")
    .transform((value) => value.trim()),
  position: z.coerce.number().int().positive().optional(),
});

const updateColumnBody = z
  .object({
    name: z
      .string()
      .min(1, "column name is required")
      .max(120, "column name is too long")
      .transform((value) => value.trim())
      .optional(),
    position: z.coerce.number().int().positive().optional(),
  })
  .refine((value) => value.name !== undefined || value.position !== undefined, {
    message: "Nothing to update",
  });

function requireUserId(request: FastifyRequest): number {
  const raw = request.headers["x-user-id"];
  if (!raw) {
    throw app.httpErrors.unauthorized("Missing user id");
  }
  const userId = Number(raw);
  if (!Number.isInteger(userId) || userId <= 0) {
    throw app.httpErrors.badRequest("Invalid user id");
  }
  return userId;
}

async function assertBoardAccess(boardId: number, userId: number, allowedRoles: Role[] = [Role.owner, Role.member]) {
  const board = await prisma.board.findUnique({
    where: { id: boardId },
    include: {
      members: {
        where: { userId },
        select: { role: true },
      },
    },
  });
  if (!board) {
    throw app.httpErrors.notFound("Board not found");
  }
  if (board.ownerId === userId) {
    if (!allowedRoles.includes(Role.owner)) {
      throw app.httpErrors.forbidden("Access denied");
    }
    return { board, role: Role.owner as Role };
  }
  const membership = board.members[0];
  if (!membership) {
    throw app.httpErrors.forbidden("Access denied");
  }
  if (!allowedRoles.includes(membership.role)) {
    throw app.httpErrors.forbidden("Access denied");
  }
  return { board, role: membership.role };
}

app.get("/health", async () => ({ ok: true }));

app.get("/boards", async (request) => {
  const userId = requireUserId(request);

  const boards = await prisma.board.findMany({
    where: {
      OR: [
        { ownerId: userId },
        {
          members: {
            some: {
              userId,
            },
          },
        },
      ],
    },
    include: {
      columns: {
        orderBy: { position: "asc" },
      },
      members: true,
    },
    orderBy: { updatedAt: "desc" },
  });

  return boards.map((board) => ({
    id: board.id,
    name: board.name,
    ownerId: board.ownerId,
    createdAt: board.createdAt,
    updatedAt: board.updatedAt,
    columns: board.columns,
    memberCount: board.members.length,
  }));
});

app.post("/boards", async (request, reply) => {
  const userId = requireUserId(request);
  const payload = createBoardBody.parse(request.body);

  const result = await prisma.$transaction(async (tx) => {
    const now = new Date();
    const board = await tx.board.create({
      data: {
        name: payload.name,
        ownerId: userId,
        createdAt: now,
        updatedAt: now,
      },
    });

    await tx.boardMember.create({
      data: {
        boardId: board.id,
        userId,
        role: Role.owner,
        addedAt: now,
      },
    });

    const columns =
      payload.columns?.map((column, index) => ({
        boardId: board.id,
        name: column.name,
        position: index + 1,
        createdAt: now,
      })) ?? [];

    if (columns.length > 0) {
      await tx.boardColumn.createMany({ data: columns });
    } else {
      await tx.boardColumn.create({
        data: {
          boardId: board.id,
          name: "Todo",
          position: 1,
          createdAt: now,
        },
      });
    }

    return board;
  });

  const board = await prisma.board.findUniqueOrThrow({
    where: { id: result.id },
    include: {
      columns: { orderBy: { position: "asc" } },
    },
  });

  return reply.code(201).send(board);
});

app.get("/boards/:boardId", async (request) => {
  const userId = requireUserId(request);
  const params = boardIdParams.parse(request.params);

  await assertBoardAccess(params.boardId, userId);

  const board = await prisma.board.findUniqueOrThrow({
    where: { id: params.boardId },
    include: {
      columns: { orderBy: { position: "asc" } },
      members: {
        include: {
          user: {
            select: { id: true, username: true },
          },
        },
        orderBy: { addedAt: "asc" },
      },
    },
  });

  return {
    id: board.id,
    name: board.name,
    ownerId: board.ownerId,
    createdAt: board.createdAt,
    updatedAt: board.updatedAt,
    columns: board.columns,
    members: board.members.map((member) => ({
      userId: member.userId,
      username: member.user.username,
      role: member.role,
      addedAt: member.addedAt,
    })),
  };
});

app.patch("/boards/:boardId", async (request) => {
  const userId = requireUserId(request);
  const params = boardIdParams.parse(request.params);
  await assertBoardAccess(params.boardId, userId, [Role.owner]);

  const payload = updateBoardBody.parse(request.body);
  const board = await prisma.board.update({
    where: { id: params.boardId },
    data: {
      name: payload.name,
      updatedAt: new Date(),
    },
  });

  return board;
});

app.delete("/boards/:boardId", async (request, reply) => {
  const userId = requireUserId(request);
  const params = boardIdParams.parse(request.params);
  await assertBoardAccess(params.boardId, userId, [Role.owner]);

  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw(
      Prisma.sql`DELETE FROM "tasks" WHERE "board_id" = ${params.boardId}`,
    );
    await tx.boardColumn.deleteMany({ where: { boardId: params.boardId } });
    await tx.boardMember.deleteMany({ where: { boardId: params.boardId } });
    await tx.board.delete({ where: { id: params.boardId } });
  });

  return reply.code(204).send();
});

app.post("/boards/:boardId/columns", async (request, reply) => {
  const userId = requireUserId(request);
  const params = boardIdParams.parse(request.params);
  await assertBoardAccess(params.boardId, userId);

  const payload = createColumnBody.parse(request.body);

  const column = await prisma.$transaction(async (tx) => {
    const total = await tx.boardColumn.count({
      where: { boardId: params.boardId },
    });
    const desiredPosition = payload.position ?? total + 1;
    if (desiredPosition < 1 || desiredPosition > total + 1) {
      throw app.httpErrors.badRequest("Position out of range");
    }

    if (desiredPosition <= total) {
      await tx.boardColumn.updateMany({
        where: {
          boardId: params.boardId,
          position: { gte: desiredPosition },
        },
        data: {
          position: { increment: 1 },
        },
      });
    }

    const now = new Date();
    const created = await tx.boardColumn.create({
      data: {
        boardId: params.boardId,
        name: payload.name,
        position: desiredPosition,
        createdAt: now,
      },
    });

    await tx.board.update({
      where: { id: params.boardId },
      data: { updatedAt: now },
    });

    return created;
  });

  return reply.code(201).send(column);
});

app.patch("/boards/:boardId/columns/:columnId", async (request) => {
  const userId = requireUserId(request);
  const params = columnIdParams.parse(request.params);
  await assertBoardAccess(params.boardId, userId);
  const payload = updateColumnBody.parse(request.body);

  return prisma.$transaction(async (tx) => {
    const column = await tx.boardColumn.findUnique({
      where: { id: params.columnId },
    });
    if (!column || column.boardId !== params.boardId) {
      throw app.httpErrors.notFound("Column not found");
    }

    const originalPosition = column.position;
    await tx.boardColumn.update({
      where: { id: params.columnId },
      data: { position: 0 },
    });

    let targetPosition = payload.position ?? column.position;
    if (payload.position) {
      const total = await tx.boardColumn.count({
        where: { boardId: params.boardId },
      });
      if (payload.position < 1 || payload.position > total) {
        throw app.httpErrors.badRequest("Position out of range");
      }

      if (payload.position !== originalPosition) {
        if (payload.position < originalPosition) {
          await tx.boardColumn.updateMany({
            where: {
              boardId: params.boardId,
              position: {
                gte: payload.position,
                lt: originalPosition,
              },
            },
            data: {
              position: { increment: 1 },
            },
          });
        } else {
          await tx.boardColumn.updateMany({
            where: {
              boardId: params.boardId,
              position: {
                gt: originalPosition,
                lte: payload.position,
              },
            },
            data: {
              position: { decrement: 1 },
            },
          });
        }
      }
      targetPosition = payload.position;
    }

    const updated = await tx.boardColumn.update({
      where: { id: params.columnId },
      data: {
        name: payload.name ?? column.name,
        position: targetPosition,
      },
    });

    await tx.board.update({
      where: { id: params.boardId },
      data: { updatedAt: new Date() },
    });

    return updated;
  });
});

app.delete("/boards/:boardId/columns/:columnId", async (request, reply) => {
  const userId = requireUserId(request);
  const params = columnIdParams.parse(request.params);
  await assertBoardAccess(params.boardId, userId);

  await prisma.$transaction(async (tx) => {
    const column = await tx.boardColumn.findUnique({
      where: { id: params.columnId },
      select: { boardId: true, position: true },
    });
    if (!column || column.boardId !== params.boardId) {
      throw app.httpErrors.notFound("Column not found");
    }

    await tx.$executeRaw(
      Prisma.sql`DELETE FROM "tasks" WHERE "column_id" = ${params.columnId}`,
    );

    await tx.boardColumn.delete({ where: { id: params.columnId } });

    const siblings = await tx.boardColumn.findMany({
      where: { boardId: params.boardId },
      orderBy: { position: "asc" },
    });
    for (let index = 0; index < siblings.length; index++) {
      const sibling = siblings[index];
      if (!sibling) continue;

      const desired = index + 1;
      if (sibling.position !== desired) {
        await tx.boardColumn.update({
          where: { id: sibling.id },
          data: { position: desired },
        });
      }
    }

    await tx.board.update({
      where: { id: params.boardId },
      data: { updatedAt: new Date() },
    });
  });

  return reply.code(204).send();
});

const port = Number(process.env.PORT || 4101);
const host = process.env.HOST || "0.0.0.0";

const signals: NodeJS.Signals[] = ["SIGINT", "SIGTERM"];
signals.forEach((signal) => {
  process.once(signal, async () => {
    app.log.info({ signal }, "shutting down");
    await app.close();
    process.exit(0);
  });
});

await prisma.$connect();
app.addHook("onClose", async () => {
  await prisma.$disconnect();
});
await app.listen({ port, host });
app.log.info(`Board service ready on http://${host}:${port}`);
