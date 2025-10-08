import "dotenv/config";
import Fastify, { FastifyRequest } from "fastify";
import sensible from "@fastify/sensible";
import cors from "@fastify/cors";
import { PrismaClient } from "./generated/prisma/index.js";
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

const userIdParams = z.object({
  userId: z.coerce.number().int().positive(),
});

const searchQuery = z.object({
  q: z
    .string()
    .trim()
    .min(1, "Search term cannot be empty")
    .max(50, "Search term is too long")
    .optional(),
  limit: z.coerce.number().int().positive().max(50).default(10),
});

app.get("/health", async () => ({ ok: true }));

app.get("/users/me", async (request) => {
  const userId = requireUserId(request);

  const [user, stats] = await prisma.$transaction([
    prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        username: true,
        createdAt: true,
      },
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

  return {
    ...user,
    ownedBoardCount: stats._count.id,
    membershipCount,
  };
});

app.get("/users/:userId", async (request) => {
  const params = userIdParams.parse(request.params);

  const user = await prisma.user.findUnique({
    where: { id: params.userId },
    select: {
      id: true,
      username: true,
      createdAt: true,
    },
  });

  if (!user) {
    throw app.httpErrors.notFound("User not found");
  }

  return user;
});

app.get("/users", async (request) => {
  requireUserId(request);
  const query = searchQuery.parse(request.query);

  const users = await prisma.user.findMany({
    where: query.q
      ? {
          username: {
            contains: query.q,
            mode: "insensitive",
          },
        }
      : undefined,
    select: {
      id: true,
      username: true,
      createdAt: true,
    },
    orderBy: { username: "asc" },
    take: query.limit,
  });

  return users;
});

const port = Number(process.env.PORT || 4102);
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
app.log.info(`User service ready on http://${host}:${port}`);
