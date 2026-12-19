import { WildfireApiError } from "./errors.js";

export interface ApiEnvelope {
  code: number | string | undefined;
  msg: string | undefined;
  result: unknown;
}

function isRecord(value: unknown): value is Record<string, any> {
  return typeof value === "object" && value !== null;
}

export function readApiEnvelope(raw: unknown): ApiEnvelope {
  if (!isRecord(raw)) {
    return { code: raw === undefined || raw === null ? 0 : undefined, msg: undefined, result: raw ?? null };
  }
  let code: number | string | undefined;
  let msg: string | undefined;
  let result: unknown;
  try {
    if (typeof raw.getCode === "function") code = raw.getCode();
    else code = raw.code;
  } catch {
    code = undefined;
  }
  try {
    if (typeof raw.getMsg === "function") msg = raw.getMsg();
    else if (raw.msg !== undefined) msg = String(raw.msg);
  } catch {
    msg = undefined;
  }
  try {
    if (typeof raw.getResult === "function") result = raw.getResult();
    else result = raw.result;
  } catch {
    result = undefined;
  }
  return { code, msg, result };
}

export function isApiSuccess(code: number | string | undefined): boolean {
  return code === 0 || code === "0";
}

/**
 * 把野火 SDK 的 IMResult 解包成业务数据；code !== 0 一律抛 WildfireApiError。
 * 这样 MCP 才能把业务失败正确标记为 isError，而不是把失败当成功返回。
 */
export function unwrapApiResult<T = unknown>(raw: unknown, action: string): T {
  if (raw === null || raw === undefined) return null as T;
  const envelope = readApiEnvelope(raw);
  if (!isApiSuccess(envelope.code)) {
    throw new WildfireApiError(action, envelope.code, envelope.msg, envelope.result);
  }
  return (envelope.result ?? null) as T;
}

function isLongLike(value: Record<string, any>): boolean {
  return (
    typeof value.toString === "function" &&
    typeof value.low === "number" &&
    typeof value.high === "number" &&
    typeof value.unsigned === "boolean"
  );
}

/**
 * 将 SDK 返回对象转换为可 JSON 序列化的普通对象。
 * 处理 Long、Buffer、BigInt、IMResult 以及循环引用。
 */
export function toPlain(value: unknown): unknown {
  const seen = new WeakSet<object>();
  const walk = (input: unknown, depth: number, keyName?: string): unknown => {
    if (input === null || input === undefined) return null;
    if (typeof input === "string" || typeof input === "number" || typeof input === "boolean") {
      if (keyName && (keyName === "messageUid" || keyName === "messageId") && typeof input === "number") {
        return String(input);
      }
      return input;
    }
    if (typeof input === "bigint") return input.toString();
    if (typeof input === "function") return undefined;
    if (depth > 24) return "[depth limit]";
    if (typeof input !== "object") return String(input);
    const obj = input as Record<string, any>;
    if (Buffer.isBuffer(input)) return { type: "Buffer", length: input.length };
    if (input instanceof Uint8Array) return { type: "Uint8Array", length: input.length };
    if (input instanceof Date) return input.toISOString();
    if (isLongLike(obj)) return obj.toString();
    if (seen.has(obj)) return "[circular]";
    seen.add(obj);
    if (Array.isArray(input)) {
      return input.map((item) => walk(item, depth + 1));
    }
    if (typeof obj.getResult === "function") {
      try {
        return walk(obj.getResult(), depth + 1);
      } catch {
        /* continue as plain object */
      }
    }
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(obj)) {
      if (typeof item === "function") continue;
      const next = walk(item, depth + 1, key);
      if (next !== undefined) out[key] = next;
    }
    return out;
  };
  return walk(value, 0);
}

/**
 * 解析野火 API 响应，并把 messageUid / messageId 的裸数字转为字符串，避免 64 位精度丢失。
 */
export function parseApiJson(text: string): any {
  const patched = text
    .replace(/"messageUid":(\d+)/g, '"messageUid":"$1"')
    .replace(/"messageId":(\d+)/g, '"messageId":"$1"');
  return JSON.parse(patched);
}

export function stringifyPlain(value: unknown, pretty = false): string {
  return JSON.stringify(toPlain(value), null, pretty ? 2 : 0);
}

export function resultSummary(value: unknown): string {
  try {
    const text = stringifyPlain(value);
    return text.length > 2000 ? `${text.slice(0, 2000)}…` : text;
  } catch {
    return String(value);
  }
}
