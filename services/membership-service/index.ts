import "dotenv/config";
import Fastify from "fastify";
import sensible from "@fastify/sensible";
import cors from "@fastify/cors";
import { prisma } from "./lib/prisma.js";
import { registerMembershipController } from "./controllers/membershipController.js";

const app = Fastify({
  logger: {
    level: process.env.LOG_LEVEL || "info",
  },
});

await app.register(sensible);
await app.register(cors, {
  origin: process.env.ALLOW_ORIGIN?.split(",") ?? true,
});

app.get("/health", async () => ({ ok: true }));
await registerMembershipController(app);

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
