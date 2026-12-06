import type { ApiError } from '@chat/shared';
import type { FastifyError, FastifyInstance } from 'fastify';
import type { z } from 'zod';

export class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message?: string,
    readonly issues?: ApiError['issues'],
  ) {
    super(message ?? code);
  }
}

/** Validates `data` against a zod schema, throwing a 400 with field-level issues on failure. */
export function parse<S extends z.ZodTypeAny>(schema: S, data: unknown): z.output<S> {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new HttpError(
      400,
      'validation_error',
      'Invalid request',
      result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    );
  }
  return result.data;
}

export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler<FastifyError | HttpError>((error, request, reply) => {
    if (error instanceof HttpError) {
      // Which fields failed and why (never the submitted values), for debugging 400s.
      if (error.issues) request.log.info({ issues: error.issues }, 'validation failed');
      const body: ApiError = { error: error.code, message: error.message, issues: error.issues };
      return reply.code(error.statusCode).send(body);
    }
    // Fastify's own client errors (bad JSON, unsupported content type, body too large, …).
    if (error.statusCode && error.statusCode < 500) {
      const body: ApiError = { error: error.code ?? 'bad_request', message: error.message };
      return reply.code(error.statusCode).send(body);
    }
    request.log.error(error);
    const body: ApiError = { error: 'internal_error' };
    return reply.code(500).send(body);
  });
}
