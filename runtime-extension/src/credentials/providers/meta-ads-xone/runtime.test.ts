import { describe, expect, it } from "bun:test";
import { runAdsRead, ADS_SECRET_REF, type AdsRuntimeServices } from "./runtime.js";
import { adsReadReturnSchema } from "../../../cli/commands/meta-ads-xone.js";
import { ACCOUNT_ID, NUMERIC_ACCOUNT_ID } from "./contract.js";
import type { ContextRecord } from "../../../router/router-db.js";
const TOKEN = "FIXTURE_ONLY_META_ADS_20261201";
function fixture() {
  const calls = { secret: 0, http: 0, audits: [] as unknown[] };
  const context = {
    contextId: "ctx_fixture_ads",
    agentId: "fixture",
    kind: "cli-child",
    createdAt: Date.now(),
  } as ContextRecord;
  const record = {
    id: "meta-ads:xone",
    provider: "meta-ads",
    connection: "xone",
    backend: "keychain" as const,
    secretRef: ADS_SECRET_REF,
    scopes: ["ads_read"],
    status: "active" as const,
    label: null,
    createdAt: 0,
    updatedAt: 0,
  };
  const ports: AdsRuntimeServices = {
    context: () => context,
    allowed: (_c, p, t, i) =>
      [
        ["use", "credential", "meta-ads:xone"],
        ["execute", "meta-ads", "read"],
        ["read", "meta.ads-xone", "read"],
      ].some((v) => v.join(":") === [p, t, i].join(":")),
    connection: () => record,
    readSecret: async (ref) => {
      expect(ref).toBe(ADS_SECRET_REF);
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
      return Response.json(
        url.pathname.endsWith(ACCOUNT_ID)
          ? {
              id: ACCOUNT_ID,
              account_id: NUMERIC_ACCOUNT_ID,
              name: "fixture",
              account_status: 1,
              currency: "BRL",
              timezone_name: "America/Sao_Paulo",
            }
          : { data: [] },
      );
    },
  };
  return { ports, calls, context, record };
}
describe("native X-One ads broker", () => {
  for (const operation of ["health", "account", "campaigns", "adsets", "ads", "insights"])
    it(`schema and audit ${operation}`, async () => {
      const f = fixture(),
        day = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
      const out = await runAdsRead(
        JSON.stringify({ operation, ...(operation === "insights" ? { since: day, until: day } : {}) }),
        false,
        f.ports,
      );
      expect(adsReadReturnSchema.safeParse(out).success).toBe(true);
      expect(f.calls.secret).toBe(1);
      expect(f.calls.http).toBe(["account", "health"].includes(operation) ? 1 : 2);
      expect(JSON.stringify(f.calls.audits)).not.toContain(TOKEN);
    });
  for (const scenario of [
    "context",
    "expired",
    "revoked",
    "capability",
    "missing",
    "backend",
    "ref",
    "disabled",
    "scope",
  ])
    it(`fail before secret: ${scenario}`, async () => {
      const f = fixture();
      if (scenario === "context") f.ports.context = () => null;
      if (scenario === "expired") f.context.expiresAt = Date.now() - 1;
      if (scenario === "revoked") f.context.revokedAt = Date.now() - 1;
      if (scenario === "capability") f.ports.allowed = () => false;
      if (scenario === "missing") f.ports.connection = () => null;
      if (scenario === "backend") f.ports.connection = () => ({ ...f.record, backend: "vault" });
      if (scenario === "ref") f.record.secretRef = "keychain:wrong/wrong";
      if (scenario === "disabled") f.ports.connection = () => ({ ...f.record, status: "disabled" });
      if (scenario === "scope") f.record.scopes = [];
      await expect(runAdsRead('{"operation":"account"}', false, f.ports)).rejects.toThrow();
      expect(f.calls.secret + f.calls.http).toBe(0);
    });
  it("dry-run and malformed input never read credentials", async () => {
    const f = fixture();
    const out = await runAdsRead('{"operation":"account"}', true, f.ports);
    expect(adsReadReturnSchema.safeParse(out).success).toBe(true);
    for (const input of [
      undefined,
      "{",
      JSON.stringify({ operation: "ads", limit: 51 }),
      JSON.stringify({ operation: "account", endpoint: "https://evil" }),
    ])
      await expect(runAdsRead(input, false, f.ports)).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    expect(f.calls.secret + f.calls.http).toBe(0);
  });
  it("revalidates connection before resolving secret", async () => {
    const f = fixture();
    let reads = 0;
    f.ports.connection = () => (++reads === 1 ? f.record : null);
    await expect(runAdsRead('{"operation":"account"}', false, f.ports)).rejects.toMatchObject({
      code: "AUTH_UNAVAILABLE",
    });
    expect(f.calls.secret + f.calls.http).toBe(0);
  });
  it("backend and provider errors never leak tokens", async () => {
    const f = fixture();
    f.ports.readSecret = async () => {
      throw new Error(TOKEN);
    };
    await expect(runAdsRead('{"operation":"account"}', false, f.ports)).rejects.toMatchObject({
      code: "AUTH_UNAVAILABLE",
    });
    expect(JSON.stringify(f.calls.audits)).not.toContain(TOKEN);
  });
});
