import http from "node:http";
import { spawn } from "node:child_process";
import { once } from "node:events";

export async function startMockServer(handler) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const rawBody = Buffer.concat(chunks).toString("utf8");
    let body;
    try {
      body = rawBody ? JSON.parse(rawBody) : undefined;
    } catch {
      body = rawBody;
    }
    const request = {
      method: req.method,
      url: req.url,
      path: (req.url || "").split("?")[0],
      headers: req.headers,
      rawBody,
      body,
    };
    requests.push(request);
    try {
      const result = await handler(request);
      res.writeHead(result.status || 200, {
        "Content-Type": "application/json; charset=utf-8",
        ...(result.headers || {}),
      });
      res.end(result.body === undefined ? "" : JSON.stringify(result.body));
    } catch (error) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: String(error) }));
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    close: () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections?.();
        server.closeIdleConnections?.();
        // Wildfire SDK 使用 Node 默认 http agent，且 Connection: Keep-Alive。
        // 测试里主动销毁，避免 keep-alive socket 让 test runner 挂住。
        http.globalAgent.destroy();
      }),
  };
}

export async function runNode(script, args, options = {}) {
  const child = spawn(process.execPath, [script, ...args], {
    cwd: options.cwd,
    env: { ...process.env, ...(options.env || {}) },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => (stdout += chunk));
  child.stderr.on("data", (chunk) => (stderr += chunk));
  if (options.input !== undefined) {
    child.stdin.write(options.input);
  }
  child.stdin.end();
  const [code] = await once(child, "close");
  return { code, stdout, stderr };
}

export function findJsonRpcResponse(stdout, id) {
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const value = JSON.parse(trimmed);
      if (value && value.id === id) return value;
    } catch {
      /* ignore non-JSON log line */
    }
  }
  return undefined;
}
