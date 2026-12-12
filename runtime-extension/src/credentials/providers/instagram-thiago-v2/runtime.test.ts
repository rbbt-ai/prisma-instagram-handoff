import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { spawn } from "bun";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getContext } from "../../../cli/context.js";
import { InstagramThiagoV2Commands, instagramReadReturnSchema } from "../../../cli/commands/instagram-thiago-v2.js";
import { CredentialBrokerCommands, CredentialConnectionsCommands } from "../../../cli/commands/credentials.js";
import { buildRegistry } from "../../../cli/registry-snapshot.js";
import { startHostCliGateway } from "../../../cli/host-cli-gateway.js";
import { handleGatewayRequest, createGatewayHandlerContext } from "../../../sdk/gateway/server.js";
import { canWithCapabilityContext } from "../../../permissions/provider-runtime.js";
import { setPermissionAuditPublisherForTest, flushPermissionAuditEvents } from "../../../permissions/denials.js";
import type { ContextRecord } from "../../../router/router-db.js";
import {
  createIsolatedRaviState,
  cleanupIsolatedRaviState,
  withoutRaviRuntimeContextEnv,
} from "../../../test/ravi-state.js";
import { INSTAGRAM_SECRET_REF } from "../../instagram-keychain-read.js";
import type { CredentialConnectionRecord } from "../../types.js";
import { ACCOUNT_ID, PAGE_ID, USERNAME } from "./contract.js";
import { runInstagramRead, type InstagramRuntimeServices } from "./runtime.js";

let stateDir: string;
beforeAll(async () => {
  stateDir = await createIsolatedRaviState("instagram-native-");
  setPermissionAuditPublisherForTest(async () => {});
});
afterAll(async () => {
  await flushPermissionAuditEvents();
  setPermissionAuditPublisherForTest();
  await cleanupIsolatedRaviState(stateDir);
});
const TOKEN = "FIXTURE_ONLY_DO_NOT_USE_20261029";
const context: ContextRecord = {
  contextId: "ctx_instagram_fixture",
  contextKey: "rctx_instagram_fixture",
  kind: "cli-child",
  agentId: "fixture",
  createdAt: 0,
  metadata: { authorityMode: "delegated" },
  capabilities: [
    { permission: "read", objectType: "instagram.thiago-v2", objectId: "read" },
    { permission: "use", objectType: "credential", objectId: "instagram:thiago-v2" },
    { permission: "execute", objectType: "instagram", objectId: "read" },
  ],
};
const record: CredentialConnectionRecord = {
  id: "instagram:thiago-v2",
  provider: "instagram",
  connection: "thiago-v2",
  backend: "keychain",
  secretRef: INSTAGRAM_SECRET_REF,
  scopes: ["read"],
  status: "active",
  label: null,
  createdAt: 0,
  updatedAt: 0,
};
const invocation = '{"operation":"profile"}';
function fixture() {
  const calls = { secret: 0, http: 0, audit: [] as unknown[] };
  const ports: InstagramRuntimeServices = {
    context: () => context,
    allowed: canWithCapabilityContext,
    connection: () => record,
    readSecret: async () => {
      calls.secret++;
      return JSON.stringify({ accessToken: TOKEN, accountId: ACCOUNT_ID, pageId: PAGE_ID, username: USERNAME });
    },
    audit: (event) => {
      calls.audit.push(event);
    },
    http: async (url, init) => {
      calls.http++;
      expect(url.hostname).toBe("graph.facebook.com");
      expect(init.method).toBe("GET");
      return Response.json({ id: ACCOUNT_ID, username: USERNAME, name: TOKEN, followers_count: 12 });
    },
  };
  return { calls, ports };
}

describe("native Instagram broker action", () => {
  it("preserves bounded carousel continuation through policy, audit and return schema", async () => {
    const f = fixture();
    const postId = "18438382033187041";
    f.ports.http = async (url) => {
      f.calls.http++;
      if (url.pathname.endsWith(`/${ACCOUNT_ID}`)) return Response.json({ id: ACCOUNT_ID, username: USERNAME });
      if (url.pathname.endsWith(`/${postId}`))
        return Response.json({ id: postId, username: USERNAME, media_type: "CAROUSEL_ALBUM" });
      expect(url.pathname.endsWith("/children")).toBe(true);
      expect(url.searchParams.has("after")).toBe(false);
      return Response.json({ data: [11, 12, 13, 14].map((n) => ({ id: `180000000000000${n}`, media_type: "IMAGE" })) });
    };
    const first = await runInstagramRead(
      JSON.stringify({ operation: "media.children", postId, limit: 3 }),
      false,
      f.ports,
    );
    const next = first.result!.data.pagination.nextCursor;
    const second = await runInstagramRead(
      JSON.stringify({ operation: "media.children", postId, limit: 3, after: next }),
      false,
      f.ports,
    );
    expect(first.result!.data.items).toHaveLength(3);
    expect(second.result!.data.items).toHaveLength(1);
    expect(second.result!.data.pagination.hasMore).toBe(false);
    expect(instagramReadReturnSchema.safeParse(first).success).toBe(true);
    expect(instagramReadReturnSchema.safeParse(second).success).toBe(true);
    expect(f.calls.secret).toBe(2);
    expect(f.calls.http).toBe(6);
    const bad = fixture();
    await expect(
      runInstagramRead(JSON.stringify({ operation: "media.children", postId, after: "RSC1_bad" }), false, bad.ports),
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    expect(bad.calls.secret + bad.calls.http).toBe(0);
    expect(JSON.stringify(first)).not.toContain(TOKEN);
  });
  it("executes demographic and recent-content reads through native broker and declared provenance", async () => {
    const date = (days: number) => new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
    const postId = "18438382033187041";
    for (const operation of ["audience.insights", "media.recent", "analytics.recent"]) {
      const f = fixture();
      f.ports.http = async (url, init) => {
        f.calls.http++;
        expect(init.method).toBe("GET");
        expect(url.href).not.toContain(TOKEN);
        const post = {
          id: postId,
          username: USERNAME,
          media_type: "IMAGE",
          media_product_type: "FEED",
          timestamp: date(3) + "T00:00:00Z",
        };
        if (url.pathname.endsWith(`/${ACCOUNT_ID}`)) return Response.json({ id: ACCOUNT_ID, username: USERNAME });
        if (url.pathname.endsWith("/media")) return Response.json({ data: [post] });
        if (url.pathname.endsWith(`/${postId}`)) return Response.json(post);
        const name = url.searchParams.get("metric");
        return Response.json({
          data: [
            {
              name,
              period: "lifetime",
              total_value:
                operation === "audience.insights"
                  ? { breakdowns: [{ dimension_keys: ["country"], results: [{ dimension_values: ["BR"], value: 0 }] }] }
                  : { value: 0 },
            },
          ],
        });
      };
      const args = { operation, ...(operation === "audience.insights" ? {} : { since: date(8), until: date(1) }) };
      const result = await runInstagramRead(JSON.stringify(args), false, f.ports);
      expect(instagramReadReturnSchema.safeParse(result).success).toBe(true);
      expect(result.result?.provenance.period).toBe(
        operation === "audience.insights"
          ? "provider_demographic_timeframe"
          : operation === "analytics.recent"
            ? "media_lifetime_for_publication_window"
            : "current_at_collection",
      );
      expect(f.calls.secret).toBe(1);
      expect(f.calls.http).toBe(operation === "analytics.recent" ? 6 : 2);
      expect(JSON.stringify([result, f.calls.audit])).not.toContain(TOKEN);
    }
  });
  it("keeps new analysis dry-runs and denials before secrets and HTTP", async () => {
    const date = (days: number) => new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
    for (const operation of ["audience.insights", "media.recent", "analytics.recent"]) {
      const f = fixture();
      const args = JSON.stringify({
        operation,
        ...(operation === "audience.insights" ? {} : { since: date(8), until: date(1) }),
      });
      expect((await runInstagramRead(args, true, f.ports)).secretResolved).toBe(false);
      f.ports.allowed = () => false;
      await expect(runInstagramRead(args, false, f.ports)).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
      expect(f.calls.secret + f.calls.http).toBe(0);
    }
  });
  it("rejects invalid demographic choices and content budgets before native context", async () => {
    const f = fixture();
    f.ports.context = () => {
      throw new Error("must not reach context");
    };
    for (const input of [
      { operation: "audience.insights", audience: "reached" },
      { operation: "audience.insights", timeframe: "last_90_days" },
      { operation: "media.recent" },
      { operation: "analytics.recent", since: "2026-11-01", until: "2026-11-02", limit: 5 },
    ])
      await expect(runInstagramRead(JSON.stringify(input), false, f.ports)).rejects.toMatchObject({
        code: "INVALID_ARGUMENT",
      });
    expect(f.calls.secret + f.calls.http).toBe(0);
  });

  it("executes account, follower and media expansion through native permissions and return schema", async () => {
    const date = (days: number) => new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
    const postId = "18438382033187041";
    for (const operation of ["account.insights", "audience.followers", "media.details", "media.children"]) {
      const f = fixture();
      f.ports.http = async (url, init) => {
        f.calls.http++;
        expect(init.method).toBe("GET");
        expect(url.href).not.toContain(TOKEN);
        if (url.pathname.endsWith(`/${ACCOUNT_ID}`))
          return Response.json({ id: ACCOUNT_ID, username: USERNAME, followers_count: 0 });
        if (url.pathname.endsWith(`/${postId}`))
          return Response.json({ id: postId, username: USERNAME, media_type: "CAROUSEL_ALBUM" });
        if (url.pathname.endsWith("/children"))
          return Response.json({ data: [{ id: "18000000000000002", media_type: "VIDEO" }] });
        const name = url.searchParams.get("metric");
        return Response.json({
          data: [
            {
              name,
              period: "day",
              total_value:
                name === "follows_and_unfollows"
                  ? {
                      breakdowns: [
                        { dimension_keys: ["follow_type"], results: [{ dimension_values: ["FOLLOWS"], value: 0 }] },
                      ],
                    }
                  : { value: 0 },
            },
          ],
        });
      };
      const args = { operation, ...(operation.startsWith("media.") ? { postId } : { since: date(8), until: date(1) }) };
      const result = await runInstagramRead(JSON.stringify(args), false, f.ports);
      expect(instagramReadReturnSchema.safeParse(result).success).toBe(true);
      expect(result.result?.provenance.period).toBe(
        operation.startsWith("media.") ? "current_at_collection" : "requested_range",
      );
      expect(f.calls.secret).toBe(1);
      expect(f.calls.http).toBe(operation === "account.insights" ? 10 : operation === "media.children" ? 3 : 2);
      expect(JSON.stringify([result, f.calls.audit])).not.toContain(TOKEN);
    }
  });
  it("keeps expanded native dry-run and denials before credential access", async () => {
    const date = (days: number) => new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
    for (const operation of ["account.insights", "audience.followers", "media.details", "media.children"]) {
      const f = fixture();
      const args = JSON.stringify({
        operation,
        ...(operation.startsWith("media.") ? { postId: "18438382033187041" } : { since: date(8), until: date(1) }),
      });
      expect((await runInstagramRead(args, true, f.ports)).secretResolved).toBe(false);
      f.ports.allowed = () => false;
      await expect(runInstagramRead(args, false, f.ports)).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
      expect(f.calls.secret + f.calls.http).toBe(0);
    }
  });
  it("rejects malformed expansion ranges and cross-operation inputs before native context", async () => {
    const f = fixture();
    f.ports.context = () => {
      throw new Error("must not reach context");
    };
    for (const args of [
      { operation: "account.insights" },
      { operation: "account.insights", since: "2026-02-30", until: "2026-03-01" },
      { operation: "media.details", postId: "18438382033187041", until: "2026-11-01" },
    ]) {
      await expect(runInstagramRead(JSON.stringify(args), false, f.ports)).rejects.toMatchObject({
        code: "INVALID_ARGUMENT",
      });
    }
    expect(f.calls.secret + f.calls.http).toBe(0);
  });

  it("executes Story list and insights through the native broker with bounded GETs", async () => {
    const storyId = "18000000000000001";
    for (const operation of ["stories.list", "stories.insights"]) {
      const f = fixture();
      f.ports.http = async (url, init) => {
        f.calls.http++;
        expect(init.method).toBe("GET");
        expect(url.origin).toBe("https://graph.facebook.com");
        expect(url.href).not.toContain(TOKEN);
        const story = { id: storyId, username: USERNAME, media_type: "VIDEO", media_product_type: "STORY" };
        if (url.pathname.endsWith(`/${ACCOUNT_ID}`)) return Response.json({ id: ACCOUNT_ID, username: USERNAME });
        if (url.pathname.endsWith("/stories")) return Response.json({ data: [story] });
        if (url.pathname.endsWith(`/${storyId}`)) return Response.json(story);
        if (url.pathname.endsWith("/insights"))
          return Response.json({
            data: [{ name: url.searchParams.get("metric"), period: "lifetime", total_value: { value: 0 } }],
          });
        throw new Error("unexpected fixture path");
      };
      const input = JSON.stringify({ operation, ...(operation === "stories.insights" ? { storyId } : {}) });
      const result = await runInstagramRead(input, false, f.ports);
      expect(instagramReadReturnSchema.safeParse(result).success).toBe(true);
      expect(f.calls.secret).toBe(1);
      expect(f.calls.http).toBe(operation === "stories.list" ? 2 : 10);
      expect(JSON.stringify([result, f.calls.audit])).not.toContain(TOKEN);
    }
  });
  it("keeps Story dry-run and denied authority before secret access", async () => {
    for (const input of [
      { operation: "stories.list" },
      { operation: "stories.insights", storyId: "18000000000000001" },
    ]) {
      const f = fixture();
      expect((await runInstagramRead(JSON.stringify(input), true, f.ports)).secretResolved).toBe(false);
      f.ports.allowed = () => false;
      await expect(runInstagramRead(JSON.stringify(input), false, f.ports)).rejects.toMatchObject({
        code: "PERMISSION_DENIED",
      });
      expect(f.calls.secret + f.calls.http).toBe(0);
    }
  });
  it("refuses foreign Story insights before requesting metrics", async () => {
    const f = fixture();
    f.ports.http = async (url) => {
      f.calls.http++;
      return Response.json(
        url.pathname.endsWith(`/${ACCOUNT_ID}`)
          ? { id: ACCOUNT_ID, username: USERNAME }
          : { id: "18000000000000001", username: "other", media_type: "IMAGE", media_product_type: "STORY" },
      );
    };
    await expect(
      runInstagramRead('{"operation":"stories.insights","storyId":"18000000000000001"}', false, f.ports),
    ).rejects.toMatchObject({ code: "MEDIA_NOT_OWNED" });
    expect(f.calls.http).toBe(2);
  });
  it("executes a fixed-account read and redacts both output and audit", async () => {
    const f = fixture();
    const result = await runInstagramRead(invocation, false, f.ports);
    expect(instagramReadReturnSchema.safeParse(result).success).toBe(true);
    expect(result.result?.provenance.accountId).toBe(ACCOUNT_ID);
    expect(f.calls.secret).toBe(1);
    expect(f.calls.http).toBe(1);
    expect(JSON.stringify([result, f.calls.audit])).not.toContain(TOKEN);
  });
  it("dry-run verifies permissions and metadata without resolving a credential", async () => {
    const f = fixture();
    const result = await runInstagramRead(invocation, true, f.ports);
    expect(result).toEqual({ status: "planned", dryRun: true, secretResolved: false, result: null });
    expect(f.calls.secret + f.calls.http).toBe(0);
  });
  it("rejects invalid input before context, backend or network", async () => {
    const f = fixture();
    f.ports.context = () => {
      throw new Error("context must not run");
    };
    for (const input of [
      undefined,
      "null",
      "[]",
      "{}",
      "x".repeat(4097),
      '{"operation":"publish"}',
      '{"operation":"profile","url":"https://evil.test"}',
    ]) {
      await expect(runInstagramRead(input, false, f.ports)).rejects.toMatchObject({
        code: "INVALID_ARGUMENT",
        exitCode: 2,
      });
    }
    expect(f.calls.secret + f.calls.http).toBe(0);
  });
  it("rejects absent, expired and revoked contexts", async () => {
    const f = fixture();
    for (const caller of [
      null,
      { ...context, expiresAt: 1 },
      { ...context, revokedAt: 1 },
      { ...context, agentId: undefined },
    ]) {
      f.ports.context = () => caller;
      await expect(runInstagramRead(invocation, false, f.ports)).rejects.toMatchObject({ code: "CONTEXT_REQUIRED" });
    }
    expect(f.calls.secret + f.calls.http).toBe(0);
  });
  it("requires both credential-use and action authority even for dry-run", async () => {
    for (const permission of ["use", "execute"]) {
      const f = fixture();
      f.ports.context = () => ({
        ...context,
        capabilities: context.capabilities!.filter((c) => c.permission !== permission),
      });
      for (const dryRun of [false, true])
        await expect(runInstagramRead(invocation, dryRun, f.ports)).rejects.toMatchObject({
          code: "PERMISSION_DENIED",
        });
      expect(f.calls.secret + f.calls.http).toBe(0);
    }
  });
  it("refuses absent, disabled, foreign or unscoped connections", async () => {
    for (const connection of [
      null,
      { ...record, status: "disabled" as const },
      { ...record, connection: "other" },
      { ...record, scopes: [] },
      { ...record, secretRef: "keychain:other/ref" },
      { ...record, backend: "vault" as const },
    ]) {
      const f = fixture();
      f.ports.connection = () => connection;
      for (const dryRun of [false, true])
        await expect(runInstagramRead(invocation, dryRun, f.ports)).rejects.toBeDefined();
      expect(f.calls.secret + f.calls.http).toBe(0);
    }
  });
  it("fails before secret access if auditing fails", async () => {
    const f = fixture();
    f.ports.audit = () => {
      throw new Error(TOKEN);
    };
    await expect(runInstagramRead(invocation, false, f.ports)).rejects.toMatchObject({
      code: "CREDENTIAL_EXECUTION_FAILED",
    });
    expect(f.calls.secret + f.calls.http).toBe(0);
  });
  it("sanitizes backend and provider exceptions", async () => {
    const f = fixture();
    f.ports.readSecret = async () => {
      throw new Error(TOKEN);
    };
    await expect(runInstagramRead(invocation, false, f.ports)).rejects.toMatchObject({ code: "AUTH_UNAVAILABLE" });
    expect(JSON.stringify(f.calls.audit)).not.toContain(TOKEN);
    expect(f.calls.http).toBe(0);
  });
  it("uses the standard authenticated gateway, retains CLI-only lifecycle commands, and supports native CLI transport", async () => {
    const f = fixture();
    f.ports.context = () => getContext()?.context ?? null;
    class FixtureCommands extends InstagramThiagoV2Commands {
      constructor() {
        super((input, dryRun) => runInstagramRead(input, dryRun, f.ports));
      }
    }
    let caller: ContextRecord | null = context;
    const ctx = createGatewayHandlerContext({
      registry: buildRegistry([FixtureCommands, CredentialBrokerCommands, CredentialConnectionsCommands]),
      auth: { resolveContext: () => caller },
    });
    const request = (body: unknown, path = "/api/v1/credentials/instagram-thiago-v2/read", auth = true) =>
      new Request(`http://fixture${path}`, {
        method: "POST",
        headers: auth
          ? { authorization: "Bearer rctx_instagram_fixture", "content-type": "application/json" }
          : { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const denied = await handleGatewayRequest(request({ paramsJson: invocation }, undefined, false), ctx);
    expect(denied!.status).toBeGreaterThanOrEqual(400);
    expect(f.calls.secret).toBe(0);
    caller = { ...context, capabilities: context.capabilities!.filter((c) => c.permission !== "read") };
    expect((await handleGatewayRequest(request({ paramsJson: invocation }), ctx))!.status).toBe(403);
    expect(f.calls.secret).toBe(0);
    caller = context;
    for (const path of ["/api/v1/credentials/connections/add", "/api/v1/credentials/broker/exec"])
      expect((await handleGatewayRequest(request({}, path), ctx))!.status).toBe(404);
    const response = await handleGatewayRequest(request({ paramsJson: invocation, dryRun: true }), ctx);
    expect(response!.status).toBe(200);
    expect(f.calls.secret).toBe(0);
    const dir = mkdtempSync(join(tmpdir(), "ig-native-cli-"));
    const socketPath = join(dir, "test.sock");
    const host = await startHostCliGateway({
      socketPath,
      handleRequest: async (r) => (await handleGatewayRequest(r, ctx)) ?? new Response(null, { status: 404 }),
    });
    try {
      const child = spawn(
        [
          process.execPath,
          "src/cli/index.ts",
          "credentials",
          "instagram-thiago-v2",
          "read",
          "--params-json",
          invocation,
          "--json",
        ],
        {
          env: {
            ...withoutRaviRuntimeContextEnv(),
            RAVI_STATE_DIR: stateDir,
            RAVI_CONTEXT_KEY: "rctx_instagram_fixture",
            RAVI_GATEWAY_URL: `unix://${socketPath}`,
          },
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      const [out, err, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      expect(out + err).not.toContain(TOKEN);
      if (code !== 0) throw new Error(`Fixture CLI failed: ${out.slice(0, 1000)} ${err.slice(0, 300)}`);
      expect(JSON.parse(out).result.provenance.accountId).toBe(ACCOUNT_ID);
      expect(f.calls.secret).toBe(1);
    } finally {
      await host?.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
