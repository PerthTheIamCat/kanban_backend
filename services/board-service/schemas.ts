import { z } from "zod";

export const boardIdParams = z.object({
  boardId: z.coerce.number().int().positive(),
});

export const columnIdParams = boardIdParams.extend({
  columnId: z.coerce.number().int().positive(),
});

export const createBoardBody = z.object({
  name: z
    .string()
    .min(1, "name is required")
    .max(120, "name is too long")
    .transform((value) => value.trim()),
  columns: z
    .array(
      z.object({
        name: z
          .string()
          .min(1, "column name is required")
          .max(120, "column name is too long")
          .transform((value) => value.trim()),
      }),
    )
    .max(10)
    .optional(),
});

export const updateBoardBody = z.object({
  name: z
    .string()
    .min(1, "name is required")
    .max(120, "name is too long")
    .transform((value) => value.trim()),
});

export const createColumnBody = z.object({
  name: z
    .string()
    .min(1, "column name is required")
    .max(120, "column name is too long")
    .transform((value) => value.trim()),
  position: z.coerce.number().int().positive().optional(),
});

export const updateColumnBody = z
  .object({
    name: z
      .string()
      .min(1, "column name is required")
      .max(120, "column name is too long")
      .transform((value) => value.trim())
      .optional(),
    position: z.coerce.number().int().positive().optional(),
  })
  .refine((value) => value.name !== undefined || value.position !== undefined, {
    message: "Nothing to update",
  });

export type BoardIdParams = z.infer<typeof boardIdParams>;
export type ColumnIdParams = z.infer<typeof columnIdParams>;
export type CreateBoardBody = z.infer<typeof createBoardBody>;
export type UpdateBoardBody = z.infer<typeof updateBoardBody>;
export type CreateColumnBody = z.infer<typeof createColumnBody>;
export type UpdateColumnBody = z.infer<typeof updateColumnBody>;
