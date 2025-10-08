import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "../generated/prisma/index.js";

export async function assertBoardAccess(
  app: FastifyInstance,
  db: PrismaClient,
  boardId: number,
  userId: number,
  allowedRoles: Array<"owner" | "member"> = ["owner", "member"]
) {
  // Note: Using Role enum directly here causes circular import in some build setups; pass values via callers.
  const board = await db.board.findUnique({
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
  // Owner is allowed if included in allowedRoles
  if (board.ownerId === userId) {
    if (!allowedRoles.includes("owner")) {
      // 0 placeholder for owner in the enum order
      throw app.httpErrors.forbidden("Access denied");
    }
    return { board, role: "owner" as const };
  }
  const membership = board.members[0];
  if (!membership) {
    throw app.httpErrors.forbidden("Access denied");
  }
  if (!allowedRoles.includes(membership.role as any)) {
    throw app.httpErrors.forbidden("Access denied");
  }
  return { board, role: membership.role as "owner" | "member" };
}
