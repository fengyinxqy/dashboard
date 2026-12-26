export type ErrorCode =
  | 'VALIDATION_ERROR'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'BAD_REQUEST'
  | 'BRIDGE_UNAVAILABLE'
  | 'SERVICE_UNAVAILABLE'
  | 'INTERNAL_ERROR';

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly statusCode: number;
  readonly details?: unknown;

  constructor(code: ErrorCode, statusCode: number, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }

  static notFound(resource: string): AppError {
    return new AppError('NOT_FOUND', 404, `${resource}不存在`);
  }

  static badRequest(message: string, details?: unknown): AppError {
    return new AppError('BAD_REQUEST', 400, message, details);
  }

  static conflict(message: string, details?: unknown): AppError {
    return new AppError('CONFLICT', 409, message, details);
  }

  static bridgeUnavailable(message: string, details?: unknown): AppError {
    return new AppError('BRIDGE_UNAVAILABLE', 503, message, details);
  }

  static serviceUnavailable(message: string, details?: unknown): AppError {
    return new AppError('SERVICE_UNAVAILABLE', 503, message, details);
  }
}
