export type LogLevel = "debug" | "info" | "warn" | "error";

const LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

export function parseLogLevel(value: string | undefined): LogLevel {
  const normalized = (value || "info").toLowerCase();
  if (normalized === "debug" || normalized === "info" || normalized === "warn" || normalized === "error") {
    return normalized;
  }
  return "info";
}

export function truncate(value: string, maxLength = 2000): string {
  if (value.length <= maxLength) return value;
  return `${value.slice(0, maxLength)}… (${value.length} chars)`;
}

export class Logger {
  constructor(
    private readonly scope: string,
    private readonly level: LogLevel,
    private readonly sink: (line: string) => void = (line) => console.error(line)
  ) {}

  child(scope: string): Logger {
    return new Logger(`${this.scope}:${scope}`, this.level, this.sink);
  }

  isDebug(): boolean {
    return LEVEL_WEIGHT[this.level] <= LEVEL_WEIGHT.debug;
  }

  log(level: LogLevel, message: string, meta?: unknown): void {
    if (LEVEL_WEIGHT[level] < LEVEL_WEIGHT[this.level]) return;
    const timestamp = new Date().toISOString();
    let line = `[${timestamp}] [${level.toUpperCase()}] [${this.scope}] ${message}`;
    if (meta !== undefined) {
      try {
        line += ` ${JSON.stringify(meta)}`;
      } catch {
        line += " [meta unserializable]";
      }
    }
    this.sink(line);
  }

  debug(message: string, meta?: unknown): void {
    this.log("debug", message, meta);
  }

  info(message: string, meta?: unknown): void {
    this.log("info", message, meta);
  }

  warn(message: string, meta?: unknown): void {
    this.log("warn", message, meta);
  }

  error(message: string, meta?: unknown): void {
    this.log("error", message, meta);
  }
}

export function createLogger(scope: string): Logger {
  return new Logger(scope, parseLogLevel(process.env.WF_LOG_LEVEL));
}
