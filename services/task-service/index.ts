import "dotenv/config";
import Fastify, { FastifyRequest } from "fastify";
import sensible from "@fastify/sensible";
import cors from "@fastify/cors";
import { PrismaClient, Role } from "./generated/prisma/index.js";
import type { Prisma } from "./generated/prisma/index.js";
import { z } from "zod";

const prisma = new PrismaClient();

const taskAssigneeInclude = {
  include: {
    user: { select: { id: true, username: true } },
  },
} as const;

const taskWithAssigneesInclude = {
  assignees: taskAssigneeInclude,
} as const;

type TaskWithAssignees = Prisma.TaskGetPayload<{ include: typeof taskWithAssigneesInclude }>;

const app = Fastify({
  logger: {
    level: process.env.LOG_LEVEL || "info",
  },
});

await app.register(sensible);
await app.register(cors, {
  origin: process.env.ALLOW_ORIGIN?.split(",") ?? true,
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

const boardIdParams = z.object({
  boardId: z.coerce.number().int().positive(),
});

const taskIdParams = z.object({
  taskId: z.coerce.number().int().positive(),
});

const taskAssigneeParams = taskIdParams.extend({
  userId: z.coerce.number().int().positive(),
});

const createTaskBody = z.object({
  boardId: z.coerce.number().int().positive(),
  columnId: z.coerce.number().int().positive(),
  title: z
    .string()
    .min(1, "title is required")
    .max(200, "title is too long")
    .transform((value) => value.trim()),
  position: z.coerce.number().int().positive().optional(),
  assigneeIds: z.array(z.coerce.number().int().positive()).max(10).optional(),
});

const updateTaskBody = z
  .object({
    title: z
      .string()
      .min(1, "title is required")
      .max(200, "title is too long")
      .transform((value) => value.trim())
      .optional(),
    columnId: z.coerce.number().int().positive().optional(),
    position: z.coerce.number().int().positive().optional(),
  })
  .refine((value) => value.title !== undefined || value.columnId !== undefined || value.position !== undefined, {
    message: "Nothing to update",
  });

const assignTaskBody = z.object({
  userIds: z.array(z.coerce.number().int().positive()).min(1).max(10),
});

async function assertBoardMembership(boardId: number, userId: number) {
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
    return { board, role: Role.owner as Role };
  }
  const membership = board.members[0];
  if (!membership) {
    throw app.httpErrors.forbidden("Access denied");
  }
  return { board, role: membership.role };
}

async function ensureAssignableUsers(client: Prisma.TransactionClient, boardId: number, userIds: number[]) {
  if (userIds.length === 0) return userIds;
  const valid = await client.boardMember.findMany({
    where: {
      boardId,
      userId: { in: userIds },
    },
    select: { userId: true },
  });
  const validIds = new Set(valid.map((member) => member.userId));
  const invalid = userIds.filter((id) => !validIds.has(id));
  if (invalid.length > 0) {
    throw app.httpErrors.badRequest(`Users ${invalid.join(", ")} are not members of this board`);
  }
  return userIds.filter((id) => validIds.has(id));
}

function formatTask(task: TaskWithAssignees | null) {
  if (!task) return null;
  return {
    id: task.id,
    boardId: task.boardId,
    columnId: task.columnId,
    creatorId: task.creatorId,
    position: task.position,
    title: task.title,
    assignees: task.assignees.map((assignee) => ({
      userId: assignee.userId,
      username: assignee.user.username,
      assignedAt: assignee.assignedAt,
    })),
  };
}

app.get("/health", async () => ({ ok: true }));

app.get("/tasks/boards/:boardId", async (request) => {
  const userId = requireUserId(request);
  const params = boardIdParams.parse(request.params);
  await assertBoardMembership(params.boardId, userId);

  const tasks = await prisma.task.findMany({
    where: { boardId: params.boardId },
    include: {
      assignees: {
        ...taskAssigneeInclude,
        orderBy: { assignedAt: "asc" },
      },
    },
    orderBy: [
      {
        column: {
          position: "asc",
        },
      },
      { position: "asc" },
    ],
  });

  return tasks.map((task) => ({
    id: task.id,
    boardId: task.boardId,
    columnId: task.columnId,
    creatorId: task.creatorId,
    position: task.position,
    title: task.title,
    assignees: task.assignees.map((assignee) => ({
      userId: assignee.userId,
      username: assignee.user.username,
      assignedAt: assignee.assignedAt,
    })),
  }));
});

app.post("/tasks", async (request, reply) => {
  const userId = requireUserId(request);
  const payload = createTaskBody.parse(request.body);

  await assertBoardMembership(payload.boardId, userId);

  const task = await prisma.$transaction(async (tx) => {
    const column = await tx.boardColumn.findUnique({
      where: { id: payload.columnId },
      select: { id: true, boardId: true },
    });
    if (!column || column.boardId !== payload.boardId) {
      throw app.httpErrors.badRequest("Column does not belong to board");
    }

    const total = await tx.task.count({
      where: { columnId: payload.columnId },
    });
    const desiredPosition = payload.position ?? total + 1;
    if (desiredPosition < 1 || desiredPosition > total + 1) {
      throw app.httpErrors.badRequest("Position out of range");
    }

    if (desiredPosition <= total) {
      await tx.task.updateMany({
        where: {
          columnId: payload.columnId,
          position: { gte: desiredPosition },
        },
        data: { position: { increment: 1 } },
      });
    }

    const created = await tx.task.create({
      data: {
        boardId: payload.boardId,
        columnId: payload.columnId,
        creatorId: userId,
        position: desiredPosition,
        title: payload.title,
      },
      include: taskWithAssigneesInclude,
    });

    if (payload.assigneeIds && payload.assigneeIds.length > 0) {
      const validAssignees = await ensureAssignableUsers(tx, payload.boardId, payload.assigneeIds);
      if (validAssignees.length > 0) {
        await tx.taskAssignee.createMany({
          data: validAssignees.map((assigneeId) => ({
            taskId: created.id,
            userId: assigneeId,
            assignedAt: new Date(),
          })),
          skipDuplicates: true,
        });
      }
    }

    await tx.board.update({
      where: { id: payload.boardId },
      data: { updatedAt: new Date() },
    });

    return tx.task.findUnique({
      where: { id: created.id },
      include: taskWithAssigneesInclude,
    });
  });

  return reply.code(201).send(formatTask(task));
});

app.patch("/tasks/:taskId", async (request) => {
  const userId = requireUserId(request);
  const params = taskIdParams.parse(request.params);
  const payload = updateTaskBody.parse(request.body);

  return prisma.$transaction(async (tx) => {
    const task = await tx.task.findUnique({
      where: { id: params.taskId },
    });
    if (!task) {
      throw app.httpErrors.notFound("Task not found");
    }

    const { board } = await assertBoardMembership(task.boardId, userId);
    const originalColumnId = task.columnId;
    const originalPosition = task.position;
    if (payload.columnId) {
      const newColumn = await tx.boardColumn.findUnique({
        where: { id: payload.columnId },
        select: { id: true, boardId: true },
      });
      if (!newColumn || newColumn.boardId !== task.boardId) {
        throw app.httpErrors.badRequest("Column does not belong to board");
      }
    }

    let targetColumnId = payload.columnId ?? originalColumnId;
    let targetPosition = payload.position ?? originalPosition;

    if (payload.columnId && payload.columnId !== originalColumnId) {
      await tx.task.update({
        where: { id: task.id },
        // Temporarily free the current slot to avoid unique constraint collisions during reindexing.
        data: { position: 0 },
      });

      await tx.task.updateMany({
        where: {
          columnId: originalColumnId,
          position: { gt: originalPosition },
        },
        data: { position: { decrement: 1 } },
      });

      const total = await tx.task.count({
        where: { columnId: payload.columnId },
      });
      if (!payload.position || payload.position > total + 1) {
        targetPosition = total + 1;
      }
      if (targetPosition < 1 || targetPosition > total + 1) {
        throw app.httpErrors.badRequest("Position out of range");
      }
      if (targetPosition <= total) {
        await tx.task.updateMany({
          where: {
            columnId: payload.columnId,
            position: { gte: targetPosition },
          },
          data: { position: { increment: 1 } },
        });
      }
    } else if (payload.position && payload.position !== originalPosition) {
      await tx.task.update({
        where: { id: task.id },
        // Temporarily free the current slot to avoid unique constraint collisions during reindexing.
        data: { position: 0 },
      });

      const total = await tx.task.count({
        where: { columnId: originalColumnId },
      });
      if (payload.position < 1 || payload.position > total) {
        throw app.httpErrors.badRequest("Position out of range");
      }
      if (payload.position < originalPosition) {
        await tx.task.updateMany({
          where: {
            columnId: originalColumnId,
            position: {
              gte: payload.position,
              lt: originalPosition,
            },
          },
          data: { position: { increment: 1 } },
        });
      } else {
        await tx.task.updateMany({
          where: {
            columnId: originalColumnId,
            position: {
              gt: originalPosition,
              lte: payload.position,
            },
          },
          data: { position: { decrement: 1 } },
        });
      }
      targetPosition = payload.position;
    }

    const updated = await tx.task.update({
      where: { id: task.id },
      data: {
        title: payload.title ?? task.title,
        columnId: targetColumnId,
        position: targetPosition,
      },
      include: taskWithAssigneesInclude,
    });

    await tx.board.update({
      where: { id: board.id },
      data: { updatedAt: new Date() },
    });

    return formatTask(updated);
  });
});

app.post("/tasks/:taskId/assignees", async (request) => {
  const userId = requireUserId(request);
  const params = taskIdParams.parse(request.params);
  const payload = assignTaskBody.parse(request.body);

  return prisma.$transaction(async (tx) => {
    const task = await tx.task.findUnique({
      where: { id: params.taskId },
    });
    if (!task) {
      throw app.httpErrors.notFound("Task not found");
    }

    await assertBoardMembership(task.boardId, userId);
    const validAssignees = await ensureAssignableUsers(tx, task.boardId, payload.userIds);
    if (validAssignees.length === 0) {
      return formatTask(
        await tx.task.findUnique({
          where: { id: params.taskId },
          include: taskWithAssigneesInclude,
        }),
      );
    }

    await tx.taskAssignee.createMany({
      data: validAssignees.map((assigneeId) => ({
        taskId: params.taskId,
        userId: assigneeId,
        assignedAt: new Date(),
      })),
      skipDuplicates: true,
    });

    await tx.board.update({
      where: { id: task.boardId },
      data: { updatedAt: new Date() },
    });

    return formatTask(
      await tx.task.findUnique({
        where: { id: params.taskId },
        include: taskWithAssigneesInclude,
      }),
    );
  });
});

app.delete("/tasks/:taskId/assignees/:userId", async (request, reply) => {
  const userId = requireUserId(request);
  const params = taskAssigneeParams.parse(request.params);

  await prisma.$transaction(async (tx) => {
    const task = await tx.task.findUnique({
      where: { id: params.taskId },
    });
    if (!task) {
      throw app.httpErrors.notFound("Task not found");
    }

    await assertBoardMembership(task.boardId, userId);

    await tx.taskAssignee.delete({
      where: {
        taskId_userId: {
          taskId: params.taskId,
          userId: params.userId,
        },
      },
    }).catch(() => {
      throw app.httpErrors.notFound("Assignment not found");
    });

    await tx.board.update({
      where: { id: task.boardId },
      data: { updatedAt: new Date() },
    });
  });

  return reply.code(204).send();
});

app.delete("/tasks/:taskId", async (request, reply) => {
  const userId = requireUserId(request);
  const params = taskIdParams.parse(request.params);

  await prisma.$transaction(async (tx) => {
    const task = await tx.task.findUnique({
      where: { id: params.taskId },
    });
    if (!task) {
      throw app.httpErrors.notFound("Task not found");
    }

    const { board, role } = await assertBoardMembership(task.boardId, userId);
    if (role !== Role.owner && task.creatorId !== userId) {
      throw app.httpErrors.forbidden("Only the creator or board owner can delete tasks");
    }

    await tx.taskAssignee.deleteMany({
      where: { taskId: params.taskId },
    });
    await tx.task.delete({
      where: { id: params.taskId },
    });
    await tx.task.updateMany({
      where: {
        columnId: task.columnId,
        position: { gt: task.position },
      },
      data: { position: { decrement: 1 } },
    });
    await tx.board.update({
      where: { id: board.id },
      data: { updatedAt: new Date() },
    });
  });

  return reply.code(204).send();
});

const port = Number(process.env.PORT || 4103);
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
app.log.info(`Task service ready on http://${host}:${port}`);
