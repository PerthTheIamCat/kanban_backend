import "dotenv/config";
import Fastify from "fastify";
import cors from "@fastify/cors";
import sensible from "@fastify/sensible";
import jwt from "@fastify/jwt";
import { PrismaClient } from "./generated/prisma/index.js";
import { z } from "zod";
import bcrypt from "bcryptjs";

const { compare, hash } = bcrypt;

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

const jwtSecret = process.env.JWT_SECRET;
if (!jwtSecret) {
  app.log.warn("JWT_SECRET is not set, falling back to insecure default");
}

await app.register(jwt, {
  secret: jwtSecret ?? "devsecret",
  sign: {
    expiresIn: process.env.JWT_EXPIRES_IN || "12h",
  },
});

app.setErrorHandler((error, _request, reply) => {
  app.log.error(error);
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

app.get("/health", async () => ({ ok: true }));

const credentialsSchema = z.object({
  username: z
    .string({ required_error: "username is required" })
    .min(3, "username must be at least 3 characters")
    .max(50, "username must not exceed 50 characters")
    .regex(/^[a-zA-Z0-9_.-]+$/, "username contains invalid characters"),
  password: z
    .string({ required_error: "password is required" })
    .min(8, "password must be at least 8 characters")
    .max(200, "password must not exceed 200 characters"),
});

type Credentials = z.infer<typeof credentialsSchema>;

function toUserResponse(user: { id: number; username: string; createdAt: Date }) {
  return {
    id: user.id,
    username: user.username,
    createdAt: user.createdAt.toISOString(),
  };
}

async function buildToken(payload: { uid: number; username: string }) {
  return app.jwt.sign(payload);
}

app.post<{ Body: Credentials }>("/auth/register", async (request, reply) => {
  const payload = credentialsSchema.parse(request.body);

  const exists = await prisma.user.findUnique({
    where: { username: payload.username },
  });
  if (exists) {
    throw app.httpErrors.conflict("Username already taken");
  }

  const hashed = await hash(payload.password, 12);
  const user = await prisma.user.create({
    data: {
      username: payload.username,
      password: hashed,
    },
  });

  const token = await buildToken({ uid: user.id, username: user.username });
  return reply.code(201).send({
    accessToken: token,
    user: toUserResponse(user),
  });
});

app.post<{ Body: Credentials }>("/auth/login", async (request, reply) => {
  const payload = credentialsSchema.parse(request.body);

  const user = await prisma.user.findUnique({
    where: { username: payload.username },
  });
  if (!user) {
    throw app.httpErrors.unauthorized("Invalid credentials");
  }

  const isValid = await compare(payload.password, user.password);
  if (!isValid) {
    throw app.httpErrors.unauthorized("Invalid credentials");
  }

  const token = await buildToken({ uid: user.id, username: user.username });
  return reply.send({
    accessToken: token,
    user: toUserResponse(user),
  });
});

app.post("/auth/verify", async (request, reply) => {
  try {
    const payload = await request.jwtVerify<{ uid: number; username: string }>();
    return reply.send({ valid: true, payload });
  } catch (error) {
    request.log.warn({ err: error }, "JWT verification failed");
    return reply.status(401).send({ valid: false });
  }
});

const port = Number(process.env.PORT || 4100);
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
app.log.info(`Auth service ready on http://${host}:${port}`);
