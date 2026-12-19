import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { AppError } from "../core/errors.js";

const MAX_DOWNLOAD_BYTES = 50 * 1024 * 1024;

function extensionFromUrl(url: URL, contentType?: string | null): string {
  const ext = path.extname(url.pathname);
  if (ext && ext.length <= 10) return ext;
  const type = (contentType || "").split(";")[0].trim().toLowerCase();
  const map: Record<string, string> = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/gif": ".gif",
    "image/webp": ".webp",
    "image/bmp": ".bmp",
    "application/pdf": ".pdf",
    "text/plain": ".txt",
  };
  return map[type] || ".tmp";
}

export async function downloadToTempFile(urlText: string, timeoutMs = 30_000): Promise<string> {
  let url: URL;
  try {
    url = new URL(urlText);
  } catch {
    throw new AppError(`无效的下载 URL: ${urlText}`, { code: "INVALID_URL" });
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new AppError("只支持 http/https 下载 URL", { code: "INVALID_URL" });
  }
  let response: Response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  } catch (error: any) {
    if (error?.name === "TimeoutError" || error?.name === "AbortError") {
      throw new AppError(`下载超时（${timeoutMs}ms）: ${urlText}`, { code: "DOWNLOAD_TIMEOUT" });
    }
    throw new AppError(`下载失败: ${urlText}: ${error?.message || error}`, { code: "DOWNLOAD_ERROR", cause: error });
  }
  if (!response.ok) {
    throw new AppError(`下载失败，HTTP ${response.status}: ${urlText}`, { code: "DOWNLOAD_ERROR" });
  }
  const contentLength = Number(response.headers.get("content-length") || 0);
  if (contentLength > MAX_DOWNLOAD_BYTES) {
    throw new AppError(`下载文件过大（${contentLength} 字节）`, { code: "FILE_TOO_LARGE" });
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > MAX_DOWNLOAD_BYTES) {
    throw new AppError(`下载文件过大（${buffer.length} 字节）`, { code: "FILE_TOO_LARGE" });
  }
  const ext = extensionFromUrl(url, response.headers.get("content-type"));
  const tmpPath = path.join(os.tmpdir(), `wf-agent-${randomUUID()}${ext}`);
  await fs.writeFile(tmpPath, buffer);
  return tmpPath;
}

export async function generateImageThumbnail(filePath: string): Promise<{ base64: string; width: number; height: number }> {
  try {
    const image = sharp(filePath);
    const metadata = await image.metadata();
    const thumb = await image.resize(200, 200, { fit: "outside" }).jpeg({ quality: 30 }).toBuffer();
    return {
      base64: thumb.toString("base64"),
      width: metadata.width || 0,
      height: metadata.height || 0,
    };
  } catch (error: any) {
    throw new AppError(`图片处理失败: ${error?.message || error}`, { code: "IMAGE_ERROR", cause: error });
  }
}

export async function safeUnlink(filePath: string): Promise<void> {
  try {
    await fs.unlink(filePath);
  } catch {
    /* ignore */
  }
}
