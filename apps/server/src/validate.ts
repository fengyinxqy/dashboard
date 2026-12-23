import type { ZodType, ZodTypeDef } from 'zod';
import { AppError } from './errors';

export function parseOrThrow<T>(schema: ZodType<T, ZodTypeDef, unknown>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new AppError('VALIDATION_ERROR', 400, '请求参数校验失败', result.error.issues);
  }
  return result.data;
}

export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

export function likeContains(value: string): string {
  return `%${escapeLike(value)}%`;
}

export function likePrefix(value: string): string {
  return `${escapeLike(value)}%`;
}
