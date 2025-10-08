import { Prisma, PrismaClient } from "../generated/prisma/index.js";

export interface CreateColumnInput {
  boardId: number;
  name: string;
  position?: number;
}

export interface UpdateColumnInput {
  boardId: number;
  columnId: number;
  name?: string;
  position?: number;
}

export async function createColumn(
  db: PrismaClient,
  input: CreateColumnInput,
) {
  return db.$transaction(async (tx) => {
    const total = await tx.boardColumn.count({
      where: { boardId: input.boardId },
    });
    const desiredPosition = input.position ?? total + 1;
    if (desiredPosition < 1 || desiredPosition > total + 1) {
      throw new Error("Position out of range");
    }

    if (desiredPosition <= total) {
      await tx.boardColumn.updateMany({
        where: {
          boardId: input.boardId,
          position: { gte: desiredPosition },
        },
        data: {
          position: { increment: 1 },
        },
      });
    }

    const now = new Date();
    const created = await tx.boardColumn.create({
      data: {
        boardId: input.boardId,
        name: input.name,
        position: desiredPosition,
        createdAt: now,
      },
    });

    await tx.board.update({
      where: { id: input.boardId },
      data: { updatedAt: now },
    });

    return created;
  });
}

export async function updateColumn(
  db: PrismaClient,
  input: UpdateColumnInput,
) {
  return db.$transaction(async (tx) => {
    const column = await tx.boardColumn.findUnique({
      where: { id: input.columnId },
    });
    if (!column || column.boardId !== input.boardId) {
      return null;
    }

    const originalPosition = column.position;
    await tx.boardColumn.update({
      where: { id: input.columnId },
      data: { position: 0 },
    });

    let targetPosition = input.position ?? column.position;
    if (input.position) {
      const total = await tx.boardColumn.count({
        where: { boardId: input.boardId },
      });
      if (input.position < 1 || input.position > total) {
        throw new Error("Position out of range");
      }

      if (input.position !== originalPosition) {
        if (input.position < originalPosition) {
          await tx.boardColumn.updateMany({
            where: {
              boardId: input.boardId,
              position: {
                gte: input.position,
                lt: originalPosition,
              },
            },
            data: {
              position: { increment: 1 },
            },
          });
        } else {
          await tx.boardColumn.updateMany({
            where: {
              boardId: input.boardId,
              position: {
                gt: originalPosition,
                lte: input.position,
              },
            },
            data: {
              position: { decrement: 1 },
            },
          });
        }
      }
      targetPosition = input.position;
    }

    const updated = await tx.boardColumn.update({
      where: { id: input.columnId },
      data: {
        name: input.name ?? column.name,
        position: targetPosition,
      },
    });

    await tx.board.update({
      where: { id: input.boardId },
      data: { updatedAt: new Date() },
    });

    return updated;
  });
}

export async function deleteColumn(
  db: PrismaClient,
  boardId: number,
  columnId: number,
) {
  await db.$transaction(async (tx) => {
    const column = await tx.boardColumn.findUnique({
      where: { id: columnId },
      select: { boardId: true, position: true },
    });
    if (!column || column.boardId !== boardId) {
      throw new Error("Column not found");
    }

    await tx.$executeRaw(
      Prisma.sql`DELETE FROM "tasks" WHERE "column_id" = ${columnId}`,
    );

    await tx.boardColumn.delete({ where: { id: columnId } });

    const siblings = await tx.boardColumn.findMany({
      where: { boardId },
      orderBy: { position: "asc" },
    });
    for (let index = 0; index < siblings.length; index++) {
      const sibling = siblings[index];
      if (!sibling) continue;

      const desired = index + 1;
      if (sibling.position !== desired) {
        await tx.boardColumn.update({
          where: { id: sibling.id },
          data: { position: desired },
        });
      }
    }

    await tx.board.update({
      where: { id: boardId },
      data: { updatedAt: new Date() },
    });
  });
}
