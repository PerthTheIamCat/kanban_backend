import "dotenv/config";
import Fastify from "fastify";
import proxy from "@fastify/http-proxy";
import jwt from "@fastify/jwt";
import cors from "@fastify/cors";

const app = Fastify({ logger: true });
await app.register(cors, {
  origin: process.env.ALLOW_ORIGIN?.split(",") || true,
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "X-User-Id"],
});
await app.register(jwt, { secret: process.env.JWT_SECRET! });

app.addHook("preHandler", async (req, res) => {
  if (req.method === "OPTIONS") return;
  if (req.url.startsWith("/api/auth")) return;
  const h = req.headers.authorization;
  if (!h?.startsWith("Bearer "))
    return res.code(401).send({ error: "No token" });
  const payload = await req.jwtVerify<{ uid: number; username: string }>();
  req.headers["x-user-id"] = String(payload.uid);
});

app.register(proxy, {
  prefix: "/api/auth",
  upstream: process.env.AUTH_URL!,
  rewritePrefix: "/auth",
});
app.register(proxy, {
  prefix: "/api/invites",
  upstream: process.env.MEMBER_URL!,
  rewritePrefix: "/invites",
});
app.register(proxy, {
  prefix: "/api/boards",
  upstream: process.env.BOARD_URL!,
  rewritePrefix: "/boards",
});
app.register(proxy, {
  prefix: "/api/tasks",
  upstream: process.env.TASK_URL!,
  rewritePrefix: "/tasks",
});
app.register(proxy, {
  prefix: "/api/users",
  upstream: process.env.USER_URL!,
  rewritePrefix: "/users",
});

app.get("/health", async () => ({ ok: true }));

await app.listen({ port: Number(process.env.PORT || 4000), host: "0.0.0.0" });
