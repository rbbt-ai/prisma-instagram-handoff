import { describe, expect, it } from "bun:test";
import { runInstagramRead, INSTAGRAM_SECRET_REF, type InstagramRuntimeServices } from "./runtime.js";
import { rbbtReadReturnSchema } from "../../../cli/commands/instagram-rbbt.js";
import { ACCOUNT_ID, USERNAME } from "./contract.js";
import type { ContextRecord } from "../../../router/router-db.js";
const TOKEN = "FIXTURE_ONLY_RBBT_TOKEN_20261202";
const POST_ID = "18000000000000001";
function fixture() {
  const calls = { secret: 0, http: 0, audits: [] as unknown[] };
  const context = {
    contextId: "ctx_fixture_rbbt",
    agentId: "fixture",
    kind: "cli-child",
    createdAt: Date.now(),
  } as ContextRecord;
  const record = {
    id: "instagram:rbbt",
    provider: "instagram",
    connection: "rbbt",
    backend: "keychain" as const,
    secretRef: INSTAGRAM_SECRET_REF,
    scopes: ["read"],
    status: "active" as const,
    label: null,
    createdAt: 0,
    updatedAt: 0,
  };
  const ports: InstagramRuntimeServices = {
    context: () => context,
    allowed: (_c, p, t, i) =>
      [
        ["read", "instagram.rbbt", "read"],
        ["use", "credential", "instagram:rbbt"],
        ["execute", "instagram", "read"],
      ].some((v) => v.join(":") === [p, t, i].join(":")),
    connection: () => record,
    readSecret: async (ref) => {
      expect(ref).toBe(INSTAGRAM_SECRET_REF);
      calls.secret++;
      return TOKEN;
    },
    audit: (e) => {
      calls.audits.push(e);
    },
    http: async (url, options) => {
      calls.http++;
      expect(options.method).toBe("GET");
      expect(url.hostname).toBe("graph.facebook.com");
      expect(url.href).not.toContain(TOKEN);
      expect(new Headers(options.headers).get("Authorization")).toBe(`Bearer ${TOKEN}`);
      if (url.pathname.endsWith(ACCOUNT_ID)) return Response.json({ id: ACCOUNT_ID, username: USERNAME });
      if (url.pathname.endsWith(POST_ID))
        return Response.json({ id: POST_ID, username: USERNAME, media_type: "IMAGE" });
      if (url.pathname.endsWith("/media")) return Response.json({ data: [{ id: POST_ID }] });
      if (url.pathname.endsWith("/insights"))
        return Response.json({
          data: [{ name: url.searchParams.get("metric"), period: "lifetime", total_value: { value: 0 } }],
        });
      return Response.json({ data: [] });
    },
  };
  return { ports, calls, context, record };
}
describe("Rbbt dedicated native boundary", () => {
  for (const operation of ["health", "profile", "feed", "post.last", "post.comments", "post.insights", "overview"])
    it(`schema and audit: ${operation}`, async () => {
      const f = fixture();
      const out = await runInstagramRead(
        JSON.stringify({
          operation,
          ...(["post.comments", "post.insights"].includes(operation) ? { postId: POST_ID } : {}),
        }),
        false,
        f.ports,
      );
      expect(rbbtReadReturnSchema.safeParse(out).success).toBe(true);
      expect(f.calls.secret).toBe(1);
      expect(JSON.stringify(f.calls.audits)).not.toContain(TOKEN);
      expect(JSON.stringify(out)).not.toContain(TOKEN);
    });
  for (const scenario of [
    "context",
    "expired",
    "revoked",
    "action",
    "credential",
    "domain",
    "missing",
    "backend",
    "ref",
    "disabled",
    "scope",
    "connection",
  ])
    it(`before secret: ${scenario}`, async () => {
      const f = fixture();
      if (scenario === "context") f.ports.context = () => null;
      if (scenario === "expired") f.context.expiresAt = Date.now() - 1;
      if (scenario === "revoked") f.context.revokedAt = Date.now() - 1;
      if (["action", "credential", "domain"].includes(scenario)) {
        const allow = f.ports.allowed;
        f.ports.allowed = (c, p, t, i) =>
          p !== ({ action: "execute", credential: "use", domain: "read" } as Record<string, string>)[scenario] &&
          allow(c, p, t, i);
      }
      if (scenario === "missing") f.ports.connection = () => null;
      if (scenario === "backend") f.ports.connection = () => ({ ...f.record, backend: "vault" });
      if (scenario === "ref") f.record.secretRef = "keychain:wrong/wrong";
      if (scenario === "disabled") f.ports.connection = () => ({ ...f.record, status: "disabled" });
      if (scenario === "scope") f.record.scopes = [];
      if (scenario === "connection") f.record.connection = "thiago-v2";
      await expect(runInstagramRead('{"operation":"profile"}', false, f.ports)).rejects.toThrow();
      expect(f.calls.secret + f.calls.http).toBe(0);
    });
  it("dry-run and invalid input do not resolve secrets", async () => {
    const f = fixture();
    expect(
      rbbtReadReturnSchema.safeParse(await runInstagramRead('{"operation":"profile"}', true, f.ports)).success,
    ).toBe(true);
    for (const value of [
      undefined,
      "{",
      '{"operation":"stories.list"}',
      '{"operation":"profile","accountId":"17841400981750090"}',
    ])
      await expect(runInstagramRead(value, false, f.ports)).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    expect(f.calls.secret + f.calls.http).toBe(0);
  });
  it("raw token validation occurs inside broker and before HTTP", async () => {
    const f = fixture();
    f.ports.readSecret = async () => JSON.stringify({ accessToken: TOKEN });
    await expect(runInstagramRead('{"operation":"profile"}', false, f.ports)).rejects.toMatchObject({
      code: "AUTH_UNAVAILABLE",
    });
    expect(f.calls.http).toBe(0);
  });
  it("connection is revalidated and backend errors are sanitized", async () => {
    const f = fixture();
    let count = 0;
    f.ports.connection = () => (++count === 1 ? f.record : null);
    await expect(runInstagramRead('{"operation":"profile"}', false, f.ports)).rejects.toMatchObject({
      code: "AUTH_UNAVAILABLE",
    });
    expect(f.calls.secret + f.calls.http).toBe(0);
    f.ports.connection = () => f.record;
    f.ports.readSecret = async () => {
      throw new Error(TOKEN);
    };
    await expect(runInstagramRead('{"operation":"profile"}', false, f.ports)).rejects.toMatchObject({
      code: "AUTH_UNAVAILABLE",
    });
    expect(JSON.stringify(f.calls.audits)).not.toContain(TOKEN);
  });
});
