import type { FastifyInstance, FastifyRequest } from "fastify";
import { prisma } from "../lib/prisma.js";
import { userIdParams, searchQuery } from "../schemas.js";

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

export async function registerUserController(app: FastifyInstance) {
  app.setErrorHandler((error, request, reply) => {
    request.log.error(error);
    if (error.validation) {
      return reply
        .status(422)
        .send({ error: "Validation error", details: error.validation });
    }
    return reply.status(error.statusCode ?? 500).send({ error: error.message });
  });

  app.get("/users/me", async (request) => {
    const userId = requireUserId(app, request);

    const [user, stats] = await prisma.$transaction([
      prisma.user.findUnique({
        where: { id: userId },
        select: { id: true, username: true, createdAt: true },
      }),
      prisma.board.aggregate({
        where: { ownerId: userId },
        _count: { id: true },
      }),
    ]);

    if (!user) {
      throw app.httpErrors.notFound("User not found");
    }

    const membershipCount = await prisma.boardMember.count({
      where: { userId },
    });
    return { ...user, ownedBoardCount: stats._count.id, membershipCount };
  });

  app.get("/users/:userId", async (request) => {
    const params = userIdParams.parse(request.params);
    const user = await prisma.user.findUnique({
      where: { id: params.userId },
      select: { id: true, username: true, createdAt: true },
    });
    if (!user) {
      throw app.httpErrors.notFound("User not found");
    }
    return user;
  });

  app.get("/users", async (request) => {
    requireUserId(app, request);
    const query = searchQuery.parse(request.query);
    const users = await prisma.user.findMany({
      where: query.q
        ? { username: { contains: query.q, mode: "insensitive" } }
        : undefined,
      select: { id: true, username: true, createdAt: true },
      orderBy: { username: "asc" },
      take: query.limit,
    });
    return users;
  });
}
