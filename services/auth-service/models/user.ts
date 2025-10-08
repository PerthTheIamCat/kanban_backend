import bcrypt from "bcryptjs";
import type { PrismaClient } from "../generated/prisma/index.js";

export function findUserByUsername(db: PrismaClient, username: string) {
  return db.user.findUnique({ where: { username } });
}

export async function createUserWithHashedPassword(
  db: PrismaClient,
  username: string,
  password: string
) {
  const hashed = await bcrypt.hash(password, 12);
  return db.user.create({
    data: { username, password: hashed },
  });
}

export function comparePassword(plain: string, hashed: string) {
  return bcrypt.compare(plain, hashed);
}
