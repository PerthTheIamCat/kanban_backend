import type { FastifyInstance } from "fastify";
import { prisma } from "../lib/prisma.js";
import { credentialsSchema, type Credentials } from "../schemas.js";
import {
  comparePassword,
  createUserWithHashedPassword,
  findUserByUsername,
} from "../models/user.js";

function toUserResponse(user: {
  id: number;
  username: string;
  createdAt: Date;
}) {
  return {
    id: user.id,
    username: user.username,
    createdAt: user.createdAt.toISOString(),
  };
}

export async function registerAuthController(app: FastifyInstance) {
  app.post<{ Body: Credentials }>("/auth/register", async (request, reply) => {
    const payload = credentialsSchema.parse(request.body);

    const exists = await findUserByUsername(prisma, payload.username);
    if (exists) {
      throw app.httpErrors.conflict("Username already taken");
    }

    const user = await createUserWithHashedPassword(
      prisma,
      payload.username,
      payload.password
    );

    const token = await app.jwt.sign({ uid: user.id, username: user.username });
    return reply.code(201).send({
      accessToken: token,
      user: toUserResponse(user),
    });
  });

  app.post<{ Body: Credentials }>("/auth/login", async (request, reply) => {
    const payload = credentialsSchema.parse(request.body);

    const user = await findUserByUsername(prisma, payload.username);
    if (!user) {
      throw app.httpErrors.unauthorized("Invalid credentials");
    }

    const isValid = await comparePassword(payload.password, user.password);
    if (!isValid) {
      throw app.httpErrors.unauthorized("Invalid credentials");
    }

    const token = await app.jwt.sign({ uid: user.id, username: user.username });
    return reply.send({
      accessToken: token,
      user: toUserResponse(user),
    });
  });

  app.post("/auth/verify", async (request, reply) => {
    try {
      const payload = await request.jwtVerify<{
        uid: number;
        username: string;
      }>();
      return reply.send({ valid: true, payload });
    } catch (error) {
      request.log.warn({ err: error }, "JWT verification failed");
      return reply.status(401).send({ valid: false });
    }
  });
}
