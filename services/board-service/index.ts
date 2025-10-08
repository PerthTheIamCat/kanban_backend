import "dotenv/config";
import Fastify from "fastify";
import sensible from "@fastify/sensible";
import cors from "@fastify/cors";
import { prisma } from "./lib/prisma.js";
import { registerBoardController } from "./controllers/boardController.js";

const app = Fastify({
  logger: {
    level: process.env.LOG_LEVEL || "info",
  },
});

await app.register(sensible);
await app.register(cors, {
  origin: process.env.ALLOW_ORIGIN?.split(",") ?? true,
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["authorization", "content-type"],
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

await registerBoardController(app);

app.get("/health", async () => ({ ok: true }));

const port = Number(process.env.PORT || 4101);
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
app.log.info(`Board service ready on http://${host}:${port}`);
