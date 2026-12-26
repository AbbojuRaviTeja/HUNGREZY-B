import { z } from 'zod';

export const updateProfileSchema = z
  .object({ displayName: z.string().trim().min(1).max(60) })
  .partial()
  .refine(
    (value) => Object.keys(value).length > 0,
    'Provide at least one field',
  );
export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1).max(128),
    newPassword: z
      .string()
      .min(8, 'Password must be at least 8 characters')
      .max(128),
  })
  .refine((value) => value.currentPassword !== value.newPassword, {
    message: 'New password must differ from the current one',
    path: ['newPassword'],
  });
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
