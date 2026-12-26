import {
  BadRequestException,
  StandardSchemaValidationPipe,
  applyDecorators,
} from '@nestjs/common';
import { ApiBody, ApiQuery } from '@nestjs/swagger';
import type { StandardSchemaV1 } from '@standard-schema/spec';
import { z } from 'zod';

export interface ValidationIssue {
  path: string;
  message: string;
}

export function formatIssues(
  issues: readonly StandardSchemaV1.Issue[],
): ValidationIssue[] {
  return issues.map((issue) => ({
    path: (issue.path ?? [])
      .map((segment) =>
        String(typeof segment === 'object' ? segment.key : segment),
      )
      .join('.'),
    message: issue.message,
  }));
}

/**
 * The app-wide validation pipe (registered as APP_PIPE). Routes declare their
 * schema on the parameter: @Body({ schema }), @Query({ schema }),
 * @Param('id', { schema }). The handler receives the parsed value (coerced
 * numbers, defaults applied), never the raw input. Failures become a 400
 * with one { path, message } entry per problem.
 */
export function createValidationPipe(): StandardSchemaValidationPipe {
  return new StandardSchemaValidationPipe({
    exceptionFactory: (issues) =>
      new BadRequestException({
        message: 'Validation failed',
        details: formatIssues(issues),
      }),
  });
}

/** JSON Schema for Swagger, generated from the same Zod schema that validates. */
function toOpenApi(schema: z.ZodType): Record<string, unknown> {
  return z.toJSONSchema(schema, {
    target: 'openapi-3.0',
    io: 'input',
    unrepresentable: 'any',
  });
}

export function ApiZodBody(schema: z.ZodType): MethodDecorator {
  return applyDecorators(ApiBody({ schema: toOpenApi(schema) }));
}

/** One @ApiQuery per property of an object schema. */
export function ApiZodQuery(schema: z.ZodObject): MethodDecorator {
  const json = toOpenApi(schema) as {
    properties?: Record<string, Record<string, unknown>>;
    required?: string[];
  };
  const required = new Set(json.required ?? []);
  const decorators = Object.entries(json.properties ?? {}).map(
    ([name, property]) =>
      ApiQuery({ name, required: required.has(name), schema: property }),
  );
  return applyDecorators(...decorators);
}
