import type { FastifyInstance, FastifyRequest } from "fastify";
import { Role } from "../generated/prisma/index.js";
import { prisma } from "../lib/prisma.js";
import {
  boardIdParams,
  columnIdParams,
  createBoardBody,
  createColumnBody,
  updateBoardBody,
  updateColumnBody,
  type BoardIdParams,
  type ColumnIdParams,
  type CreateBoardBody,
  type CreateColumnBody,
  type UpdateBoardBody,
  type UpdateColumnBody,
} from "../schemas.js";
import {
  createBoard,
  deleteBoardCascade,
  findBoardWithMembership,
  getBoardWithDetails,
  listBoardsForUser,
  updateBoardName,
} from "../models/board.js";
import {
  createColumn,
  deleteColumn,
  updateColumn,
} from "../models/column.js";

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

async function assertBoardAccess(
  app: FastifyInstance,
  boardId: number,
  userId: number,
  allowedRoles: Role[] = [Role.owner, Role.member],
) {
  const board = await findBoardWithMembership(prisma, boardId, userId);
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

export async function registerBoardController(app: FastifyInstance) {
  app.get("/boards", async (request) => {
    const userId = requireUserId(app, request);
    const boards = await listBoardsForUser(prisma, userId);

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

  app.post<{ Body: CreateBoardBody }>("/boards", async (request, reply) => {
    const userId = requireUserId(app, request);
    const payload = createBoardBody.parse(request.body);

    const created = await createBoard(prisma, userId, payload);
    const board = await getBoardWithDetails(prisma, created.id);
    if (!board) {
      throw app.httpErrors.internalServerError("Failed to load created board");
    }

    return reply.code(201).send(board);
  });

  app.get<{ Params: BoardIdParams }>("/boards/:boardId", async (request) => {
    const userId = requireUserId(app, request);
    const params = boardIdParams.parse(request.params);

    await assertBoardAccess(app, params.boardId, userId);

    const board = await getBoardWithDetails(prisma, params.boardId);
    if (!board) {
      throw app.httpErrors.notFound("Board not found");
    }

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

  app.patch<{ Params: BoardIdParams; Body: UpdateBoardBody }>(
    "/boards/:boardId",
    async (request) => {
      const userId = requireUserId(app, request);
      const params = boardIdParams.parse(request.params);
      await assertBoardAccess(app, params.boardId, userId, [Role.owner]);

      const payload = updateBoardBody.parse(request.body);
      return updateBoardName(prisma, params.boardId, payload.name);
    },
  );

  app.delete<{ Params: BoardIdParams }>("/boards/:boardId", async (request, reply) => {
    const userId = requireUserId(app, request);
    const params = boardIdParams.parse(request.params);
    await assertBoardAccess(app, params.boardId, userId, [Role.owner]);

    await deleteBoardCascade(prisma, params.boardId);
    return reply.code(204).send();
  });

  app.post<{
    Params: BoardIdParams;
    Body: CreateColumnBody;
  }>("/boards/:boardId/columns", async (request, reply) => {
    const userId = requireUserId(app, request);
    const params = boardIdParams.parse(request.params);
    await assertBoardAccess(app, params.boardId, userId);

    const payload = createColumnBody.parse(request.body);
    try {
      const column = await createColumn(prisma, {
        boardId: params.boardId,
        name: payload.name,
        position: payload.position,
      });
      return reply.code(201).send(column);
    } catch (error) {
      if (error instanceof Error && error.message === "Position out of range") {
        throw app.httpErrors.badRequest(error.message);
      }
      throw error;
    }
  });

  app.patch<{
    Params: ColumnIdParams;
    Body: UpdateColumnBody;
  }>("/boards/:boardId/columns/:columnId", async (request) => {
    const userId = requireUserId(app, request);
    const params = columnIdParams.parse(request.params);
    await assertBoardAccess(app, params.boardId, userId);
    const payload = updateColumnBody.parse(request.body);

    try {
      const updated = await updateColumn(prisma, {
        boardId: params.boardId,
        columnId: params.columnId,
        name: payload.name,
        position: payload.position,
      });
      if (!updated) {
        throw app.httpErrors.notFound("Column not found");
      }
      return updated;
    } catch (error) {
      if (error instanceof Error && error.message === "Position out of range") {
        throw app.httpErrors.badRequest(error.message);
      }
      throw error;
    }
  });

  app.delete<{ Params: ColumnIdParams }>(
    "/boards/:boardId/columns/:columnId",
    async (request, reply) => {
      const userId = requireUserId(app, request);
      const params = columnIdParams.parse(request.params);
      await assertBoardAccess(app, params.boardId, userId);

      try {
        await deleteColumn(prisma, params.boardId, params.columnId);
        return reply.code(204).send();
      } catch (error) {
        if (error instanceof Error && error.message === "Column not found") {
          throw app.httpErrors.notFound(error.message);
        }
        throw error;
      }
    },
  );
}
