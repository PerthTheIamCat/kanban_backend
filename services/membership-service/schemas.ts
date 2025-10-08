import { z } from "zod";

export const boardIdParams = z.object({
  boardId: z.coerce.number().int().positive(),
});

export const membershipParams = boardIdParams.extend({
  userId: z.coerce.number().int().positive(),
});

export const createMembershipBody = z.object({
  boardId: z.coerce.number().int().positive(),
  userId: z.coerce.number().int().positive(),
  role: z.enum(["owner", "member"]).default("member"),
});

export const updateMembershipBody = z.object({
  role: z.enum(["owner", "member"]),
});

export type BoardIdParams = z.infer<typeof boardIdParams>;
export type MembershipParams = z.infer<typeof membershipParams>;
export type CreateMembershipBody = z.infer<typeof createMembershipBody>;
export type UpdateMembershipBody = z.infer<typeof updateMembershipBody>;
