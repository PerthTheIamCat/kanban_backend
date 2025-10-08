import { z } from "zod";

export const credentialsSchema = z.object({
  username: z
    .string({ required_error: "username is required" })
    .min(3, "username must be at least 3 characters")
    .max(50, "username must not exceed 50 characters")
    .regex(/^[a-zA-Z0-9_.-]+$/, "username contains invalid characters"),
  password: z
    .string({ required_error: "password is required" })
    .min(8, "password must be at least 8 characters")
    .max(200, "password must not exceed 200 characters"),
});

export type Credentials = z.infer<typeof credentialsSchema>;
