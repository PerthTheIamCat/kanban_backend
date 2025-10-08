import "dotenv/config";
import Fastify, { FastifyRequest } from "fastify";
import sensible from "@fastify/sensible";
import cors from "@fastify/cors";
import { PrismaClient, Role } from "./generated/prisma/index.js";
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

const membershipParams = boardIdParams.extend({
  userId: z.coerce.number().int().positive(),
});

const roleEnum = z.nativeEnum(Role);

const createMembershipBody = z.object({
  boardId: z.coerce.number().int().positive(),
  userId: z.coerce.number().int().positive(),
  role: roleEnum.default(Role.member),
});

const updateMembershipBody = z.object({
  role: roleEnum,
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

app.get("/invites/:boardId", async (request) => {
  const userId = requireUserId(request);
  const params = boardIdParams.parse(request.params);
  await assertBoardAccess(params.boardId, userId);

  const members = await prisma.boardMember.findMany({
    where: { boardId: params.boardId },
    include: {
      user: {
        select: {
          id: true,
          username: true,
        },
      },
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
  const currentUserId = requireUserId(request);
  const payload = createMembershipBody.parse(request.body);

  const { board } = await assertBoardAccess(payload.boardId, currentUserId, [Role.owner]);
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
      boardId_userId: {
        boardId: payload.boardId,
        userId: payload.userId,
      },
    },
    include: { user: true },
  });
  if (existing) {
    throw app.httpErrors.conflict("User already a member");
  }
  if (payload.role === Role.owner && payload.userId !== board.ownerId) {
    throw app.httpErrors.badRequest("Cannot assign owner role to another user");
  }

  const now = new Date();
  const member = await prisma.boardMember.create({
    data: {
      boardId: payload.boardId,
      userId: payload.userId,
      role: Role.member,
      addedAt: now,
    },
    include: {
      user: {
        select: { id: true, username: true },
      },
    },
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
  const currentUserId = requireUserId(request);
  const params = membershipParams.parse(request.params);
  const payload = updateMembershipBody.parse(request.body);

  const { board } = await assertBoardAccess(params.boardId, currentUserId, [Role.owner]);
  if (params.userId === board.ownerId) {
    if (payload.role !== Role.owner) {
      throw app.httpErrors.badRequest("Cannot change the role of the board owner");
    }
    return {
      boardId: params.boardId,
      userId: params.userId,
      role: Role.owner,
    };
  }

  const member = await prisma.boardMember.findUnique({
    where: {
      boardId_userId: {
        boardId: params.boardId,
        userId: params.userId,
      },
    },
  });
  if (!member) {
    throw app.httpErrors.notFound("Member not found");
  }

  const updated = await prisma.boardMember.update({
    where: {
      boardId_userId: {
        boardId: params.boardId,
        userId: params.userId,
      },
    },
    data: { role: payload.role },
    include: {
      user: {
        select: { id: true, username: true },
      },
    },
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
  const currentUserId = requireUserId(request);
  const params = membershipParams.parse(request.params);

  const { board } = await assertBoardAccess(params.boardId, currentUserId, [Role.owner, Role.member]);

  if (params.userId === board.ownerId) {
    throw app.httpErrors.badRequest("Cannot remove the board owner");
  }

  if (currentUserId !== params.userId) {
    await assertBoardAccess(params.boardId, currentUserId, [Role.owner]);
  }

  const member = await prisma.boardMember.findUnique({
    where: {
      boardId_userId: {
        boardId: params.boardId,
        userId: params.userId,
      },
    },
  });
  if (!member) {
    throw app.httpErrors.notFound("Member not found");
  }

  await prisma.boardMember.delete({
    where: {
      boardId_userId: {
        boardId: params.boardId,
        userId: params.userId,
      },
    },
  });

  return reply.code(204).send();
});

const port = Number(process.env.PORT || 4104);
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
app.log.info(`Membership service ready on http://${host}:${port}`);
