export class AppError extends Error {
  readonly code: string;
  readonly details?: unknown;
  readonly exitCode: number;

  constructor(message: string, options?: { code?: string; details?: unknown; exitCode?: number; cause?: unknown }) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = new.target.name;
    this.code = options?.code ?? "APP_ERROR";
    this.details = options?.details;
    this.exitCode = options?.exitCode ?? 1;
  }
}

export class ConfigError extends AppError {
  constructor(message: string, details?: unknown) {
    super(message, { code: "CONFIG_ERROR", details, exitCode: 2 });
  }
}

export class UsageError extends AppError {
  constructor(message: string, details?: unknown) {
    super(message, { code: "USAGE_ERROR", details, exitCode: 2 });
  }
}

export class WildfireApiError extends AppError {
  readonly apiCode?: number | string;
  readonly apiMessage?: string;
  readonly action: string;

  constructor(action: string, apiCode: number | string | undefined, apiMessage: string | undefined, details?: unknown) {
    const codeText = apiCode === undefined ? "unknown" : String(apiCode);
    super(`${action} 失败: IM API code=${codeText}${apiMessage ? `, msg=${apiMessage}` : ""}`, {
      code: "WILDFIRE_API_ERROR",
      details: { action, apiCode, apiMessage, result: details },
      exitCode: 1,
    });
    this.action = action;
    this.apiCode = apiCode;
    this.apiMessage = apiMessage;
  }
}

export interface SerializedError {
  type: string;
  code: string;
  message: string;
  apiCode?: number | string;
  apiMessage?: string;
  details?: unknown;
  stack?: string;
}

export function serializeError(error: unknown, includeStack = false): SerializedError {
  if (error instanceof AppError) {
    const base: SerializedError = {
      type: error.name,
      code: error.code,
      message: error.message,
    };
    if (error instanceof WildfireApiError) {
      if (error.apiCode !== undefined) base.apiCode = error.apiCode;
      if (error.apiMessage !== undefined) base.apiMessage = error.apiMessage;
    }
    if (error.details !== undefined) base.details = error.details;
    if (includeStack && error.stack) base.stack = error.stack;
    return base;
  }
  if (error instanceof Error) {
    return {
      type: error.name || "Error",
      code: "UNEXPECTED_ERROR",
      message: error.message,
      ...(includeStack && error.stack ? { stack: error.stack } : {}),
    };
  }
  return {
    type: "Error",
    code: "UNEXPECTED_ERROR",
    message: String(error),
  };
}

export function formatErrorMessage(error: unknown): string {
  if (error instanceof WildfireApiError) return error.message;
  if (error instanceof Error) return error.message;
  return String(error);
}
