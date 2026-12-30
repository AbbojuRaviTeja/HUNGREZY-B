import { z } from 'zod';

export const updateMyProfileSchema = z
  .object({
    displayName: z.string().trim().min(1).max(60),
    bio: z.string().trim().max(500).nullable(),
    avatarUrl: z
      .url({ protocol: /^https$/ })
      .max(500)
      .nullable(),
    homeCity: z.string().trim().min(1).max(100).nullable(),
  })
  .partial()
  .refine(
    (value) => Object.keys(value).length > 0,
    'Provide at least one field',
  );
export type UpdateMyProfileInput = z.infer<typeof updateMyProfileSchema>;
