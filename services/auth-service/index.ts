import "dotenv/config";
import Fastify from "fastify";
import cors from "@fastify/cors";
import sensible from "@fastify/sensible";
import jwt from "@fastify/jwt";
import { prisma } from "./lib/prisma.js";
import { registerAuthController } from "./controllers/authController.js";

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

await registerAuthController(app);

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
