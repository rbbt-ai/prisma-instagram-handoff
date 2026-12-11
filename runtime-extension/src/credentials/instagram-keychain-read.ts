import { spawn } from "bun";
export const INSTAGRAM_SECRET_REF = "keychain:ravi.credentials/instagram:thiago-v2";

const READ_TIMEOUT_MS = 15_000;
const MAX_SECRET_BYTES = 16_384;

type ReadChild = {
  stdout: ReadableStream<Uint8Array>;
  exited: Promise<number>;
  kill(signal?: number | NodeJS.Signals): void;
};

// Internal injectable process boundary for tests; never accepts CLI/user argv.
export async function collectInstagramKeychainRead(
  spawn: () => ReadChild,
  timeoutMs = READ_TIMEOUT_MS,
): Promise<string> {
  const child = spawn();
  let timedOut = false;
  let tooLarge = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill("SIGKILL");
  }, timeoutMs);
  const reader = child.stdout.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_SECRET_BYTES + 1) {
        tooLarge = true;
        child.kill("SIGKILL");
        await reader.cancel();
        break;
      }
      parts.push(value);
    }
    const code = await child.exited;
    if (timedOut) throw new Error("KEYCHAIN_READ_TIMEOUT");
    if (tooLarge || code !== 0) throw new Error("CREDENTIAL_BACKEND_UNAVAILABLE");
    const buffer = Buffer.concat(parts);
    try {
      const secret = buffer.toString("utf8").trim();
      if (!secret || Buffer.byteLength(secret) > MAX_SECRET_BYTES) throw new Error("CREDENTIAL_BACKEND_UNAVAILABLE");
      return secret;
    } finally {
      buffer.fill(0);
    }
  } catch {
    child.kill("SIGKILL");
    await child.exited.catch(() => {});
    throw new Error(timedOut ? "KEYCHAIN_READ_TIMEOUT" : "CREDENTIAL_BACKEND_UNAVAILABLE");
  } finally {
    clearTimeout(timer);
    reader.releaseLock();
    for (const part of parts) part.fill(0);
  }
}

/** Fixed connection, same native reader/ACL, bounded asynchronous execution. */
export async function readInstagramKeychainSecret(ref: string): Promise<string> {
  if (ref !== INSTAGRAM_SECRET_REF) throw new Error("CREDENTIAL_BACKEND_UNAVAILABLE");
  return collectInstagramKeychainRead(() =>
    spawn(["/usr/bin/security", "find-generic-password", "-a", "instagram:thiago-v2", "-s", "ravi.credentials", "-w"], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      env: { PATH: "/usr/bin:/bin", HOME: process.env.HOME ?? "" },
    }),
  );
}
