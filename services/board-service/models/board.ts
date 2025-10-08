import { Prisma, PrismaClient, Role } from "../generated/prisma/index.js";

export interface CreateBoardInput {
  name: string;
  columns?: Array<{ name: string }>;
}

export async function findBoardWithMembership(
  db: PrismaClient,
  boardId: number,
  userId: number,
) {
  return db.board.findUnique({
    where: { id: boardId },
    include: {
      members: {
        where: { userId },
        select: { role: true },
      },
    },
  });
}

export async function listBoardsForUser(db: PrismaClient, userId: number) {
  return db.board.findMany({
    where: {
      OR: [
        { ownerId: userId },
        {
          members: {
            some: {
              userId,
            },
          },
        },
      ],
    },
    include: {
      columns: {
        orderBy: { position: "asc" },
      },
      members: true,
    },
    orderBy: { updatedAt: "desc" },
  });
}

export async function createBoard(
  db: PrismaClient,
  userId: number,
  input: CreateBoardInput,
) {
  const result = await db.$transaction(async (tx) => {
    const now = new Date();
    const board = await tx.board.create({
      data: {
        name: input.name,
        ownerId: userId,
        createdAt: now,
        updatedAt: now,
      },
    });

    await tx.boardMember.create({
      data: {
        boardId: board.id,
        userId,
        role: Role.owner,
        addedAt: now,
      },
    });

    const columns =
      input.columns?.map((column, index) => ({
        boardId: board.id,
        name: column.name,
        position: index + 1,
        createdAt: now,
      })) ?? [];

    if (columns.length > 0) {
      await tx.boardColumn.createMany({ data: columns });
    } else {
      await tx.boardColumn.create({
        data: {
          boardId: board.id,
          name: "Todo",
          position: 1,
          createdAt: now,
        },
      });
    }

    return board;
  });

  return result;
}

export async function getBoardWithDetails(db: PrismaClient, boardId: number) {
  return db.board.findUnique({
    where: { id: boardId },
    include: {
      columns: { orderBy: { position: "asc" } },
      members: {
        include: {
          user: {
            select: { id: true, username: true },
          },
        },
        orderBy: { addedAt: "asc" },
      },
    },
  });
}

export async function updateBoardName(
  db: PrismaClient,
  boardId: number,
  name: string,
) {
  return db.board.update({
    where: { id: boardId },
    data: {
      name,
      updatedAt: new Date(),
    },
  });
}

export async function deleteBoardCascade(db: PrismaClient, boardId: number) {
  await db.$transaction(async (tx) => {
    await tx.$executeRaw(
      Prisma.sql`DELETE FROM "tasks" WHERE "board_id" = ${boardId}`,
    );
    await tx.boardColumn.deleteMany({ where: { boardId } });
    await tx.boardMember.deleteMany({ where: { boardId } });
    await tx.board.delete({ where: { id: boardId } });
  });
}
