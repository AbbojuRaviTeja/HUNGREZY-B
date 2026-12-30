import { z } from 'zod';
import { pageQuerySchema } from '../common/pagination.js';

export const createReviewSchema = z.object({
  rating: z.number().int().min(1).max(5),
  text: z.string().trim().max(5000).optional(),
});
export type CreateReviewInput = z.infer<typeof createReviewSchema>;

export const rateSchema = z.object({ rating: z.number().int().min(1).max(5) });
export type RateInput = z.infer<typeof rateSchema>;

export const updateReviewSchema = createReviewSchema
  .partial()
  .refine(
    (value) => Object.keys(value).length > 0,
    'Provide at least one field',
  );
export type UpdateReviewInput = z.infer<typeof updateReviewSchema>;

export const listReviewsQuerySchema = pageQuerySchema;
export type ListReviewsQuery = z.infer<typeof listReviewsQuerySchema>;

export const reviewCursorSchema = z.object({
  t: z.iso.datetime(),
  id: z.uuid(),
});
