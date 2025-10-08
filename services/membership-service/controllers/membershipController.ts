import type { FastifyInstance, FastifyRequest } from "fastify";
import { prisma } from "../lib/prisma.js";
import {
  boardIdParams,
  membershipParams,
  createMembershipBody,
  updateMembershipBody,
} from "../schemas.js";
import { assertBoardAccess } from "../models/boardAccess.js";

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

export async function registerMembershipController(app: FastifyInstance) {
  app.setErrorHandler((error, request, reply) => {
    request.log.error(error);
    if (error.validation) {
      return reply
        .status(422)
        .send({ error: "Validation error", details: error.validation });
    }
    return reply.status(error.statusCode ?? 500).send({ error: error.message });
  });

  app.get("/invites/:boardId", async (request) => {
    const userId = requireUserId(app, request);
    const params = boardIdParams.parse(request.params);
    await assertBoardAccess(app, prisma, params.boardId, userId);

    const members = await prisma.boardMember.findMany({
      where: { boardId: params.boardId },
      include: {
        user: { select: { id: true, username: true } },
      },
      orderBy: { addedAt: "asc" },
    });

    return members.map((member) => ({
      boardId: member.boardId,
      userId: member.userId,
      username: member.user.username,
      role: member.role,
      addedAt: member.addedAt,
    }));
  });

  app.post("/invites", async (request, reply) => {
    const currentUserId = requireUserId(app, request);
    const payload = createMembershipBody.parse(request.body);

    const { board } = await assertBoardAccess(
      app,
      prisma,
      payload.boardId,
      currentUserId,
      ["owner"]
    );
    if (payload.userId === board.ownerId) {
      throw app.httpErrors.badRequest("Board owner is already a member");
    }

    const user = await prisma.user.findUnique({
      where: { id: payload.userId },
      select: { id: true, username: true },
    });
    if (!user) {
      throw app.httpErrors.notFound("User not found");
    }

    const existing = await prisma.boardMember.findUnique({
      where: {
        boardId_userId: { boardId: payload.boardId, userId: payload.userId },
      },
      include: { user: true },
    });
    if (existing) {
      throw app.httpErrors.conflict("User already a member");
    }
    if (payload.role === "owner" && payload.userId !== board.ownerId) {
      throw app.httpErrors.badRequest(
        "Cannot assign owner role to another user"
      );
    }

    const now = new Date();
    const member = await prisma.boardMember.create({
      data: {
        boardId: payload.boardId,
        userId: payload.userId,
        role: "member",
        addedAt: now,
      },
      include: { user: { select: { id: true, username: true } } },
    });

    return reply.code(201).send({
      boardId: member.boardId,
      userId: member.userId,
      username: member.user.username,
      role: member.role,
      addedAt: member.addedAt,
    });
  });

  app.patch("/invites/:boardId/:userId", async (request) => {
    const currentUserId = requireUserId(app, request);
    const params = membershipParams.parse(request.params);
    const payload = updateMembershipBody.parse(request.body);

    const { board } = await assertBoardAccess(
      app,
      prisma,
      params.boardId,
      currentUserId,
      ["owner"]
    );
    if (params.userId === board.ownerId) {
      if (payload.role !== "owner") {
        throw app.httpErrors.badRequest(
          "Cannot change the role of the board owner"
        );
      }
      return {
        boardId: params.boardId,
        userId: params.userId,
        role: "owner" as const,
      };
    }

    const member = await prisma.boardMember.findUnique({
      where: {
        boardId_userId: { boardId: params.boardId, userId: params.userId },
      },
    });
    if (!member) {
      throw app.httpErrors.notFound("Member not found");
    }

    const updated = await prisma.boardMember.update({
      where: {
        boardId_userId: { boardId: params.boardId, userId: params.userId },
      },
      data: { role: payload.role },
      include: { user: { select: { id: true, username: true } } },
    });

    return {
      boardId: updated.boardId,
      userId: updated.userId,
      username: updated.user.username,
      role: updated.role,
      addedAt: updated.addedAt,
    };
  });

  app.delete("/invites/:boardId/:userId", async (request, reply) => {
    const currentUserId = requireUserId(app, request);
    const params = membershipParams.parse(request.params);

    const { board } = await assertBoardAccess(
      app,
      prisma,
      params.boardId,
      currentUserId,
      ["owner", "member"]
    );

    if (params.userId === board.ownerId) {
      throw app.httpErrors.badRequest("Cannot remove the board owner");
    }

    if (currentUserId !== params.userId) {
      await assertBoardAccess(app, prisma, params.boardId, currentUserId, [
        "owner",
      ]);
    }

    const member = await prisma.boardMember.findUnique({
      where: {
        boardId_userId: { boardId: params.boardId, userId: params.userId },
      },
    });
    if (!member) {
      throw app.httpErrors.notFound("Member not found");
    }

    await prisma.boardMember.delete({
      where: {
        boardId_userId: { boardId: params.boardId, userId: params.userId },
      },
    });

    return reply.code(204).send();
  });
}
