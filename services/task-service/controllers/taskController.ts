import type { FastifyInstance, FastifyRequest } from "fastify";
import { prisma } from "../lib/prisma.js";
import {
  boardIdParams,
  taskAssigneeParams,
  taskIdParams,
  createTaskBody,
  updateTaskBody,
  assignTaskBody,
} from "../schemas.js";
import {
  assertBoardMembership,
  ensureAssignableUsers,
  formatTask,
  taskWithAssigneesInclude,
} from "../models/task.js";

function requireUserId(app: FastifyInstance, request: FastifyRequest): number {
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

export async function registerTaskController(app: FastifyInstance) {
  app.setErrorHandler((error, request, reply) => {
    request.log.error(error);
    if (error.validation) {
      return reply
        .status(422)
        .send({ error: "Validation error", details: error.validation });
    }
    return reply.status(error.statusCode ?? 500).send({ error: error.message });
  });

  app.get("/tasks/boards/:boardId", async (request) => {
    const userId = requireUserId(app, request);
    const params = boardIdParams.parse(request.params);
    await assertBoardMembership(prisma, app, params.boardId, userId);

    const tasks = await prisma.task.findMany({
      where: { boardId: params.boardId },
      include: {
        assignees: {
          ...taskWithAssigneesInclude.assignees,
          orderBy: { assignedAt: "asc" },
        },
      },
      orderBy: [{ column: { position: "asc" } }, { position: "asc" }],
    });

    return tasks.map((task) =>
      formatTask({ ...task, assignees: task.assignees } as any)
    );
  });

  app.post("/tasks", async (request, reply) => {
    const userId = requireUserId(app, request);
    const payload = createTaskBody.parse(request.body);

    await assertBoardMembership(prisma, app, payload.boardId, userId);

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
        const validAssignees = await ensureAssignableUsers(
          tx,
          payload.boardId,
          payload.assigneeIds,
          app
        );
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

    return reply.code(201).send(formatTask(task as any));
  });

  app.patch("/tasks/:taskId", async (request) => {
    const userId = requireUserId(app, request);
    const params = taskIdParams.parse(request.params);
    const payload = updateTaskBody.parse(request.body);

    return prisma.$transaction(async (tx) => {
      const task = await tx.task.findUnique({ where: { id: params.taskId } });
      if (!task) {
        throw app.httpErrors.notFound("Task not found");
      }

      const { board } = await assertBoardMembership(
        prisma,
        app,
        task.boardId,
        userId
      );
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
        await tx.task.update({ where: { id: task.id }, data: { position: 0 } });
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
        await tx.task.update({ where: { id: task.id }, data: { position: 0 } });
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
              position: { gte: payload.position, lt: originalPosition },
            },
            data: { position: { increment: 1 } },
          });
        } else {
          await tx.task.updateMany({
            where: {
              columnId: originalColumnId,
              position: { gt: originalPosition, lte: payload.position },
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
      return formatTask(updated as any);
    });
  });

  app.post("/tasks/:taskId/assignees", async (request) => {
    const userId = requireUserId(app, request);
    const params = taskIdParams.parse(request.params);
    const payload = assignTaskBody.parse(request.body);

    return prisma.$transaction(async (tx) => {
      const task = await tx.task.findUnique({ where: { id: params.taskId } });
      if (!task) {
        throw app.httpErrors.notFound("Task not found");
      }

      await assertBoardMembership(prisma, app, task.boardId, userId);
      const validAssignees = await ensureAssignableUsers(
        tx,
        task.boardId,
        payload.userIds,
        app
      );
      if (validAssignees.length === 0) {
        return formatTask(
          (await tx.task.findUnique({
            where: { id: params.taskId },
            include: taskWithAssigneesInclude,
          })) as any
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
        (await tx.task.findUnique({
          where: { id: params.taskId },
          include: taskWithAssigneesInclude,
        })) as any
      );
    });
  });

  app.delete("/tasks/:taskId/assignees/:userId", async (request, reply) => {
    const userId = requireUserId(app, request);
    const params = taskAssigneeParams.parse(request.params);

    await prisma.$transaction(async (tx) => {
      const task = await tx.task.findUnique({ where: { id: params.taskId } });
      if (!task) {
        throw app.httpErrors.notFound("Task not found");
      }

      await assertBoardMembership(prisma, app, task.boardId, userId);
      await tx.taskAssignee
        .delete({
          where: {
            taskId_userId: { taskId: params.taskId, userId: params.userId },
          },
        })
        .catch(() => {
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
    const userId = requireUserId(app, request);
    const params = taskIdParams.parse(request.params);

    await prisma.$transaction(async (tx) => {
      const task = await tx.task.findUnique({ where: { id: params.taskId } });
      if (!task) {
        throw app.httpErrors.notFound("Task not found");
      }

      const { board, role } = await assertBoardMembership(
        prisma,
        app,
        task.boardId,
        userId
      );
      if ((role as any) !== "owner" && task.creatorId !== userId) {
        throw app.httpErrors.forbidden(
          "Only the creator or board owner can delete tasks"
        );
      }

      await tx.taskAssignee.deleteMany({ where: { taskId: params.taskId } });
      await tx.task.delete({ where: { id: params.taskId } });
      await tx.task.updateMany({
        where: { columnId: task.columnId, position: { gt: task.position } },
        data: { position: { decrement: 1 } },
      });
      await tx.board.update({
        where: { id: board.id },
        data: { updatedAt: new Date() },
      });
    });

    return reply.code(204).send();
  });
}
