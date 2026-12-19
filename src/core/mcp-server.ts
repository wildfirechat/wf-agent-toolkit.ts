import http from "node:http";
import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Logger } from "./logger.js";
import { truncate } from "./logger.js";

const DEFAULT_SESSION_TTL_MS = 10 * 60 * 1000;
const DEFAULT_MAX_BODY_SIZE = 10 * 1024 * 1024;

export interface StartMcpServerOptions {
  name: string;
  version: string;
  port: number;
  host: string;
  authToken?: string;
  createServer: () => McpServer;
  logger: Logger;
  sessionTtlMs?: number;
  maxBodySize?: number;
}

interface Session {
  server: McpServer;
  transport: StreamableHTTPServerTransport;
  lastActive: number;
}

function readBody(req: http.IncomingMessage, maxSize: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    const cleanup = () => {
      req.removeListener("data", onData);
      req.removeListener("end", onEnd);
      req.removeListener("error", onError);
      req.removeListener("close", onClose);
    };
    const onData = (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxSize) {
        cleanup();
        reject(new Error(`请求体超过最大限制 ${maxSize} 字节`));
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = () => {
      cleanup();
      resolve(Buffer.concat(chunks).toString("utf8"));
    };
    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };
    const onClose = () => {
      cleanup();
      reject(new Error("请求连接已关闭"));
    };
    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
    req.on("close", onClose);
  });
}

function writeJson(res: http.ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) return;
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

function isAuthorized(req: http.IncomingMessage, token: string | undefined): boolean {
  if (!token) return true;
  const auth = (req.headers.authorization || "").trim();
  if (auth === `Bearer ${token}`) return true;
  const apiKey = (req.headers["x-api-key"] as string | undefined) || "";
  return apiKey === token;
}

/**
 * 启动 MCP 服务：port > 0 时使用 Streamable HTTP，否则使用 stdio。
 * HTTP 模式每个 initialize 请求创建独立的 McpServer + Transport，会话互不影响。
 */
export async function startMcpServer(options: StartMcpServerOptions): Promise<void> {
  const { name, version, port, host, authToken, createServer, logger } = options;
  const sessionTtlMs = options.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
  const maxBodySize = options.maxBodySize ?? DEFAULT_MAX_BODY_SIZE;

  if (port <= 0) {
    const server = createServer();
    const transport = new StdioServerTransport();
    await server.connect(transport);
    logger.info(`${name} 已启动 (stdio 模式)`);
    return;
  }

  const sessions = new Map<string, Session>();

  const cleanupTimer = setInterval(async () => {
    const now = Date.now();
    for (const [sid, session] of sessions) {
      if (now - session.lastActive <= sessionTtlMs) continue;
      logger.info(`清理空闲会话 ${sid}`);
      sessions.delete(sid);
      try {
        await session.transport.close();
      } catch {
        /* ignore */
      }
    }
  }, 60_000);
  cleanupTimer.unref?.();

  const httpServer = http.createServer(async (req, res) => {
    const requestPath = (req.url || "").split("?")[0];
    const requestId = randomUUID().slice(0, 8);
    const startTime = Date.now();
    const sid = req.headers["mcp-session-id"] as string | undefined;

    logger.debug(`[HTTP] --> ${req.method} ${req.url} requestId=${requestId} session=${sid || "(none)"}`);

    if (requestPath === "/" || requestPath === "/health") {
      writeJson(res, 200, {
        ok: true,
        name,
        version,
        transport: "http",
        time: new Date().toISOString(),
      });
      return;
    }

    if (requestPath !== "/mcp" && requestPath !== "/mcp/") {
      writeJson(res, 404, { ok: false, error: "Not Found" });
      return;
    }

    if (!isAuthorized(req, authToken)) {
      writeJson(res, 401, {
        ok: false,
        error: "Unauthorized",
        hint: "需要 Authorization: Bearer <WF_MCP_AUTH_TOKEN> 或 x-api-key",
      });
      logger.warn(`[HTTP] 未授权请求 requestId=${requestId}`);
      return;
    }

    try {
      const session = sid ? sessions.get(sid) : undefined;

      if (req.method === "POST" || req.method === "PUT" || req.method === "PATCH") {
        const accept = ((req.headers.accept as string | undefined) || "").toLowerCase().replace(/\s+/g, " ");
        if (!accept.includes("application/json") || !accept.includes("text/event-stream")) {
          req.headers.accept = "application/json, text/event-stream";
        }
      }

      const hasBody = req.method === "POST" || req.method === "PUT" || req.method === "PATCH";
      let parsedBody: unknown;
      let isInit = false;

      if (hasBody) {
        const rawBody = await readBody(req, maxBodySize);
        if (!rawBody || !rawBody.trim()) throw new Error("请求体为空");
        logger.debug(`[HTTP] body requestId=${requestId} body=${truncate(rawBody, 2000)}`);
        parsedBody = JSON.parse(rawBody);
        isInit = Array.isArray(parsedBody)
          ? parsedBody.some((item: any) => item?.method === "initialize")
          : (parsedBody as any)?.method === "initialize";
      }

      if (isInit) {
        const newSid = randomUUID();
        const mcpServer = createServer();
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => newSid,
        });
        transport.onclose = () => {
          sessions.delete(newSid);
          logger.info(`[HTTP] 会话关闭 session=${newSid}`);
        };
        transport.onerror = (error) => {
          logger.warn(`[HTTP] 传输错误 session=${newSid}: ${error.message}`);
        };
        await mcpServer.connect(transport);
        const originalOnMessage = transport.onmessage;
        transport.onmessage = (message, extra) => {
          logger.debug(`[HTTP] 收到消息 session=${newSid} message=${truncate(JSON.stringify(message), 1000)}`);
          originalOnMessage?.(message, extra);
        };
        sessions.set(newSid, { server: mcpServer, transport, lastActive: Date.now() });
        try {
          await (transport as any).handleRequest(req, res, parsedBody);
        } catch (error) {
          sessions.delete(newSid);
          await transport.close().catch(() => undefined);
          throw error;
        }
        logger.debug(`[HTTP] <-- ${req.method} /mcp requestId=${requestId} session=${newSid} ${Date.now() - startTime}ms`);
        return;
      }

      if (!session) {
        writeJson(res, 400, {
          jsonrpc: "2.0",
          error: { code: -32000, message: "Session not found. Please initialize first." },
          id: null,
        });
        return;
      }

      session.lastActive = Date.now();
      await (session.transport as any).handleRequest(req, res, parsedBody);
      logger.debug(`[HTTP] <-- ${req.method} ${req.url} requestId=${requestId} session=${sid} ${Date.now() - startTime}ms`);
    } catch (error: any) {
      logger.error(`请求处理失败: ${error?.message || error}`, {
        requestId,
        method: req.method,
        url: req.url,
        stack: error?.stack?.split("\n").slice(0, 3),
      });
      writeJson(res, 500, {
        jsonrpc: "2.0",
        error: { code: -32603, message: `Internal error: ${error?.message || error}` },
        id: null,
      });
    }
  });

  httpServer.on("error", (error: any) => {
    logger.error(`HTTP 服务错误: ${error?.message || error}`);
  });

  await new Promise<void>((resolve, reject) => {
    httpServer.listen(port, host, () => {
      const address = httpServer.address();
      const actualPort = typeof address === "object" && address ? address.port : port;
      logger.info(`${name} 已启动 (HTTP 模式)`);
      logger.info(`监听地址: http://${host}:${actualPort}/mcp`);
      logger.info(`健康检查: http://${host}:${actualPort}/`);
      resolve();
    });
    httpServer.once("error", reject);
  });
}
