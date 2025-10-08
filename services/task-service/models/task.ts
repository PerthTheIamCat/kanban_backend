import type { Prisma, PrismaClient, Role } from "../generated/prisma/index.js";

export const taskAssigneeInclude = {
  include: {
    user: { select: { id: true, username: true } },
  },
} as const;

export const taskWithAssigneesInclude = {
  assignees: taskAssigneeInclude,
} as const;

export type TaskWithAssignees = Prisma.TaskGetPayload<{
  include: typeof taskWithAssigneesInclude;
}>;

export async function assertBoardMembership(
  db: PrismaClient,
  app: any,
  boardId: number,
  userId: number
) {
  const board = await db.board.findUnique({
    where: { id: boardId },
    include: { members: { where: { userId }, select: { role: true } } },
  });
  if (!board) {
    throw app.httpErrors.notFound("Board not found");
  }
  if (board.ownerId === userId) {
    return { board, role: "owner" as unknown as Role };
  }
  const membership = board.members[0];
  if (!membership) {
    throw app.httpErrors.forbidden("Access denied");
  }
  return { board, role: membership.role };
}

export async function ensureAssignableUsers(
  client: Prisma.TransactionClient,
  boardId: number,
  userIds: number[],
  app: any
) {
  if (userIds.length === 0) return userIds;
  const valid = await client.boardMember.findMany({
    where: { boardId, userId: { in: userIds } },
    select: { userId: true },
  });
  const validIds = new Set(valid.map((m) => m.userId));
  const invalid = userIds.filter((id) => !validIds.has(id));
  if (invalid.length > 0) {
    throw app.httpErrors.badRequest(
      `Users ${invalid.join(", ")} are not members of this board`
    );
  }
  return userIds.filter((id) => validIds.has(id));
}

export function formatTask(task: TaskWithAssignees | null) {
  if (!task) return null;
  return {
    id: task.id,
    boardId: task.boardId,
    columnId: task.columnId,
    creatorId: task.creatorId,
    position: task.position,
    title: task.title,
    assignees: task.assignees.map((a) => ({
      userId: a.userId,
      username: a.user.username,
      assignedAt: a.assignedAt,
    })),
  };
}
