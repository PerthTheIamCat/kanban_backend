import { z } from "zod";

export const userIdParams = z.object({
  userId: z.coerce.number().int().positive(),
});

export const searchQuery = z.object({
  q: z.string().trim().min(1).max(50).optional(),
  limit: z.coerce.number().int().positive().max(50).default(10),
});

export type UserIdParams = z.infer<typeof userIdParams>;
export type SearchQuery = z.infer<typeof searchQuery>;
