import { AppError } from "./errors.js";
import { parseApiJson, readApiEnvelope, unwrapApiResult, type ApiEnvelope } from "./result.js";
import { createSignedHeaders } from "./signing.js";

export interface AdminPostOptions {
  baseUrl: string;
  secret: string;
  path: string;
  body?: unknown;
  timeoutMs?: number;
  action?: string;
}

/** 直接调用野火 Server API（/admin/*），返回完整的 {code,msg,result}。 */
export async function adminPostEnvelope(options: AdminPostOptions): Promise<ApiEnvelope> {
  const { baseUrl, secret, path, body, timeoutMs = 15_000, action = path } = options;
  const url = new URL(path, baseUrl);
  const headers = createSignedHeaders(secret);
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        nonce: headers.nonce,
        timestamp: headers.timestamp,
        sign: headers.sign,
      },
      body: JSON.stringify(body ?? {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error: any) {
    if (error?.name === "TimeoutError" || error?.name === "AbortError") {
      throw new AppError(`Server API 请求超时（${timeoutMs}ms）: ${action}`, { code: "HTTP_TIMEOUT" });
    }
    throw new AppError(`Server API 请求失败: ${action}: ${error?.message || error}`, { code: "HTTP_ERROR", cause: error });
  }

  const text = await response.text();
  if (!response.ok) {
    throw new AppError(`Server API HTTP ${response.status}: ${action}: ${text.slice(0, 500)}`, {
      code: "HTTP_ERROR",
      details: { status: response.status, action },
    });
  }
  if (!text || !text.trim()) {
    return { code: 0, msg: "success", result: null };
  }
  try {
    const parsed = parseApiJson(text);
    return readApiEnvelope(parsed);
  } catch (error: any) {
    throw new AppError(`Server API 响应 JSON 解析失败: ${action}: ${error?.message || error}`, {
      code: "INVALID_RESPONSE",
      details: { action, body: text.slice(0, 500) },
    });
  }
}

/** 直接调用野火 Server API 并解包 result；业务 code !== 0 抛 WildfireApiError。 */
export async function adminPost<T = unknown>(options: AdminPostOptions): Promise<T> {
  const envelope = await adminPostEnvelope(options);
  return unwrapApiResult<T>(envelope, options.action || options.path);
}
