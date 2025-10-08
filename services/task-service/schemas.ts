import { z } from "zod";

export const boardIdParams = z.object({
  boardId: z.coerce.number().int().positive(),
});

export const taskIdParams = z.object({
  taskId: z.coerce.number().int().positive(),
});

export const taskAssigneeParams = taskIdParams.extend({
  userId: z.coerce.number().int().positive(),
});

export const createTaskBody = z.object({
  boardId: z.coerce.number().int().positive(),
  columnId: z.coerce.number().int().positive(),
  title: z
    .string()
    .min(1)
    .max(200)
    .transform((v) => v.trim()),
  position: z.coerce.number().int().positive().optional(),
  assigneeIds: z.array(z.coerce.number().int().positive()).max(10).optional(),
});

export const updateTaskBody = z
  .object({
    title: z
      .string()
      .min(1)
      .max(200)
      .transform((v) => v.trim())
      .optional(),
    columnId: z.coerce.number().int().positive().optional(),
    position: z.coerce.number().int().positive().optional(),
  })
  .refine(
    (v) =>
      v.title !== undefined ||
      v.columnId !== undefined ||
      v.position !== undefined,
    {
      message: "Nothing to update",
    }
  );

export const assignTaskBody = z.object({
  userIds: z.array(z.coerce.number().int().positive()).min(1).max(10),
});

export type BoardIdParams = z.infer<typeof boardIdParams>;
export type TaskIdParams = z.infer<typeof taskIdParams>;
export type TaskAssigneeParams = z.infer<typeof taskAssigneeParams>;
export type CreateTaskBody = z.infer<typeof createTaskBody>;
export type UpdateTaskBody = z.infer<typeof updateTaskBody>;
export type AssignTaskBody = z.infer<typeof assignTaskBody>;
