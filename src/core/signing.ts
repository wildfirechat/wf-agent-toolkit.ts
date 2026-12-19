import { createHash, randomInt } from "node:crypto";

export interface SignedHeaders {
  nonce: string;
  timestamp: string;
  sign: string;
}

export function computeSign(secret: string, nonce: string, timestamp: string): string {
  return createHash("sha1").update(`${nonce}|${secret}|${timestamp}`).digest("hex");
}

export function createSignedHeaders(secret: string, timestamp: number = Date.now(), nonce?: string): SignedHeaders {
  const nonceValue = nonce ?? String(randomInt(1, 1_000_000_000));
  const timestampValue = String(timestamp);
  return {
    nonce: nonceValue,
    timestamp: timestampValue,
    sign: computeSign(secret, nonceValue, timestampValue),
  };
}
