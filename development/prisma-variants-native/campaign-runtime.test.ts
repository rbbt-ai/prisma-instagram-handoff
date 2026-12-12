import { test, expect } from "bun:test";
import { Database } from "bun:sqlite";
import { executeCampaign, type CampaignServices } from "./campaign-runtime.js";
import { INSTAGRAM_SECRET_REF } from "./runtime.js";
import type { ContextRecord } from "../../../router/router-db.js";
function fixture() {
  const seen = { secret: 0, http: 0, db: 0, audit: [] as any[] };
  const connection = {
    id: "instagram:prisma",
    provider: "instagram",
    connection: "prisma",
    backend: "keychain" as const,
    secretRef: INSTAGRAM_SECRET_REF,
    status: "active" as const,
    scopes: ["read", "publish", "comments", "messages"],
    label: null,
    createdAt: 0,
    updatedAt: 0,
  };
  const ports: CampaignServices = {
    context: () => ({ contextId: "fixture", agentId: "fixture", createdAt: Date.now() }) as ContextRecord,
    allowed: () => true,
    connection: () => connection,
    readSecret: async () => {
      seen.secret++;
      return "FIXTURE_ONLY_TOKEN_123456";
    },
    audit: (e) => {
      seen.audit.push(e);
    },
    http: async () => {
      seen.http++;
      throw new Error("Never called");
    },
    database: () => {
      seen.db++;
      return new Database(":memory:");
    },
    hasDatabase: () => false,
  };
  return { ports, seen, connection };
}
test("campaign dry-run checks permissions/scopes but no secret, database or HTTP", async () => {
  const f = fixture();
  const result = await executeCampaign(
    { action: "publish", imageUrl: "https://cdn.example.org/prisma.jpg" },
    false,
    f.ports,
  );
  expect(result.status).toBe("planned");
  expect(f.seen.secret + f.seen.http + f.seen.db).toBe(0);
});
test("read-only connection cannot publish or send", async () => {
  const f = fixture();
  f.connection.scopes = ["read"];
  await expect(executeCampaign({ action: "run" }, true, f.ports)).rejects.toMatchObject({
    code: "CAMPAIGN_SCOPES_REQUIRED",
  });
  expect(f.seen.secret + f.seen.http + f.seen.db).toBe(0);
});
test("status requires no managed token or network", async () => {
  const f = fixture();
  const r = await executeCampaign({ action: "status" }, false, f.ports);
  expect((r.result as Record<string, unknown>).status).toBe("unpublished");
  expect(f.seen.secret + f.seen.http + f.seen.db).toBe(0);
});
test("every campaign capability gate fails before secrets and storage", async () => {
  for (const denied of [
    "mutate:instagram.prisma:campaign.run",
    "use:credential:instagram:prisma",
    "execute:instagram:campaign",
  ]) {
    const f = fixture();
    f.ports.allowed = (_c, p, t, i) => [p, t, i].join(":") !== denied;
    await expect(executeCampaign({ action: "run" }, true, f.ports)).rejects.toMatchObject({
      code: "PERMISSION_DENIED",
    });
    expect(f.seen.secret + f.seen.http + f.seen.db).toBe(0);
  }
});
test("missing, disabled, foreign connection and revoked context fail closed", async () => {
  for (const change of [
    (f: ReturnType<typeof fixture>) => {
      f.ports.connection = () => null;
    },
    (f: ReturnType<typeof fixture>) => {
      f.connection.secretRef = "wrong";
    },
    (f: ReturnType<typeof fixture>) => {
      f.ports.context = () => null;
    },
  ]) {
    const f = fixture();
    change(f);
    await expect(executeCampaign({ action: "run" }, true, f.ports)).rejects.toThrow();
    expect(f.seen.secret + f.seen.http + f.seen.db).toBe(0);
  }
});
const recoveryInput = {
  action: "recover-reply" as const,
  commentId: "18084367085402966",
  receiptSha256: "a".repeat(64),
  dmDelivered: true,
};
test("recovery dry-run has no storage, secret or HTTP and describes single reply", async () => {
  const f = fixture();
  const r = await executeCampaign(recoveryInput, false, f.ports);
  expect(r.status).toBe("planned");
  expect(r.result).toMatchObject({ sendsDM: false, maxPosts: 1, keepsPaused: true });
  expect(f.seen.secret + f.seen.http + f.seen.db).toBe(0);
});
test("recovery capability and connection gates fail before storage or secret", async () => {
  for (const denial of [
    "mutate:instagram.prisma:campaign.recover-reply",
    "use:credential:instagram:prisma",
    "execute:instagram:campaign",
  ]) {
    const f = fixture();
    f.ports.allowed = (_c, p, t, i) => [p, t, i].join(":") !== denial;
    await expect(executeCampaign(recoveryInput, true, f.ports)).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    expect(f.seen.secret + f.seen.http + f.seen.db).toBe(0);
  }
  for (const mode of ["missing", "disabled", "scope"]) {
    const f = fixture();
    if (mode === "missing") f.ports.connection = () => null;
    if (mode === "disabled") f.ports.connection = () => ({ ...f.connection, status: "disabled" });
    if (mode === "scope") f.connection.scopes = ["read"];
    await expect(executeCampaign(recoveryInput, true, f.ports)).rejects.toThrow();
    expect(f.seen.secret + f.seen.http + f.seen.db).toBe(0);
  }
});
test("resume dry-run requires scopes and capability without DB, token or HTTP", async () => {
  const f = fixture();
  const input = { action: "resume" as const, mediaId: "18110491907253839" };
  expect((await executeCampaign(input, false, f.ports)).status).toBe("planned");
  expect(f.seen.secret + f.seen.http + f.seen.db).toBe(0);
  f.connection.scopes = ["read"];
  await expect(executeCampaign(input, true, f.ports)).rejects.toMatchObject({ code: "CAMPAIGN_SCOPES_REQUIRED" });
  f.connection.scopes = ["read", "publish", "comments", "messages"];
  f.ports.allowed = () => false;
  await expect(executeCampaign(input, true, f.ports)).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  expect(f.seen.secret + f.seen.http + f.seen.db).toBe(0);
});
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CampaignStore, CAMPAIGN } from "./campaign.js";
test("executed resume uses native ledger but never reads secret or calls HTTP", async () => {
  const f = fixture(),
    dir = mkdtempSync(join(tmpdir(), "resume-native-")),
    path = join(dir, "campaign.sqlite");
  try {
    const db = new Database(path);
    new CampaignStore(db);
    db.run("INSERT INTO campaign(id,status,image_hash,media,enabled) VALUES (?,?,?,?,0)", [
      CAMPAIGN,
      "published",
      "fixture",
      "18110491907253839",
    ]);
    db.close();
    f.ports.hasDatabase = () => true;
    f.ports.database = (readonly = false) => new Database(path, readonly ? { readonly: true } : { readwrite: true });
    const r = await executeCampaign({ action: "resume", mediaId: "18110491907253839" }, true, f.ports);
    expect(r.result).toMatchObject({ enabled: true, requests: 0, sentDM: false });
    expect(f.seen.secret + f.seen.http).toBe(0);
    expect(f.seen.audit.at(-1).resultStatus).toBe("succeeded");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
