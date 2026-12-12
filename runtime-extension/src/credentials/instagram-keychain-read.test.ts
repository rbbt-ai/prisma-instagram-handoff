import { spawn } from "bun";
import { describe, expect, it } from "bun:test";
import { collectInstagramKeychainRead, readInstagramKeychainSecret } from "./instagram-keychain-read.js";

const child = (source: string) =>
  spawn([process.execPath, "-e", source], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
  });

describe("bounded Instagram Keychain reader", () => {
  it("reads a fixture without exposing backend stderr", async () => {
    expect(
      await collectInstagramKeychainRead(() =>
        child('console.error("PRIVATE_BACKEND_ERROR"); console.log("FIXTURE_ONLY");'),
      ),
    ).toBe("FIXTURE_ONLY");
  });
  it("keeps the event loop responsive and reaps an unresponsive reader", async () => {
    const process = child("setInterval(() => {}, 1000)");
    let ticks = 0;
    const tick = setInterval(() => {
      ticks++;
    }, 5);
    try {
      await expect(collectInstagramKeychainRead(() => process, 250)).rejects.toThrow("KEYCHAIN_READ_TIMEOUT");
      expect(ticks).toBeGreaterThan(0);
      expect(await process.exited).not.toBe(0);
    } finally {
      clearInterval(tick);
    }
  });
  it("rejects partial output on timeout", async () => {
    await expect(
      collectInstagramKeychainRead(() => child('console.log("PARTIAL_FIXTURE"); setInterval(() => {}, 1000);'), 80),
    ).rejects.toThrow("KEYCHAIN_READ_TIMEOUT");
  });
  it("bounds output and terminates the producer", async () => {
    const process = child('process.stdout.write("x".repeat(20000)); setInterval(() => {}, 1000);');
    await expect(collectInstagramKeychainRead(() => process)).rejects.toThrow("CREDENTIAL_BACKEND_UNAVAILABLE");
    expect(await process.exited).not.toBe(0);
  });
  it("rejects empty and failed results without reflecting their content", async () => {
    for (const source of ["process.exit(0)", 'console.log("PRIVATE_DATA"); process.exit(1)']) {
      await expect(collectInstagramKeychainRead(() => child(source))).rejects.toThrow("CREDENTIAL_BACKEND_UNAVAILABLE");
    }
  });
  it("refuses other credential references before launching a process", async () => {
    await expect(readInstagramKeychainSecret("keychain:ravi.credentials/instagram:camys")).rejects.toThrow(
      "CREDENTIAL_BACKEND_UNAVAILABLE",
    );
  });
});
