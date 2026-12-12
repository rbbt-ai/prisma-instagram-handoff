import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { AppError, ACCOUNT_ID, USERNAME } from "./contract.js";

export const CAMPAIGN = "prisma-intro-20261210";
export const WRITE_API_VERSION = "v25.0";
export const CAPTION = "Conheça o Prisma. ✨\nQuer saber mais? Comente PRISMA e receba uma apresentação por DM.";
export const DM =
  "Oi! O Prisma é o vendedor de IA que atende seus clientes no WhatsApp e no chat da loja, e passa para sua equipe quando precisa de gente. Conheça mais: https://prisma.rbbtlab.ai";
export const REPLY = "Te mandei mais infos do Prisma na DM 😊";

// Approved 2026-12-10 23:51. Publication constants above remain bound to the original post.
export const REPLY_VARIANTS = [
  "{nome}, te mandei mais infos do Prisma na DM 😊",
  "Pronto, {nome}! Te mandei mais informações do Prisma na DM ✨",
  "{nome}, te contei um pouco mais sobre o Prisma na DM 🙂",
  "Te mandei mais detalhes por DM, {nome}! 😊",
  "{nome}, enviei os detalhes do Prisma na sua DM ✨",
  "Já te mandei mais informações, {nome}. Dá uma olhada na DM 😊",
  "{nome}, te enviei uma mensagem para conhecer melhor o Prisma 🙂",
  "Foi por DM, {nome}! Lá você encontra mais sobre o Prisma ✨",
];
export const DM_VARIANTS = [
  "Oi, {nome}! O Prisma é o vendedor de IA que atende seus clientes no WhatsApp e no chat da loja, e passa para sua equipe quando precisa de gente. Conheça mais: https://prisma.rbbtlab.ai",
  "{nome}, obrigado pelo interesse! O Prisma atende seus clientes com IA no WhatsApp e no chat da loja, chamando sua equipe quando necessário. Veja mais: https://prisma.rbbtlab.ai",
  "Olá, {nome}! Com o Prisma, seus clientes são atendidos por um vendedor de IA no WhatsApp e no chat da loja, com apoio da sua equipe quando precisam. Conheça: https://prisma.rbbtlab.ai",
  "Aqui vai, {nome} 😊 O Prisma é o vendedor de IA para o WhatsApp e o chat da sua loja. Quando precisa de atendimento humano, ele passa para sua equipe. Saiba mais: https://prisma.rbbtlab.ai",
];
export function commenterLabel(comment: any): string {
  const name = typeof comment.name === "string" ? comment.name.trim().replace(/\s+/gu, " ") : "";
  if (name && name.length <= 80 && /^[\p{L}\p{M} .’'-]+$/u.test(name)) return name;
  if (typeof comment.username === "string" && /^[A-Za-z0-9._]{1,30}$/.test(comment.username))
    return `@${comment.username}`;
  return fail("COMMENT_IDENTITY_INVALID", "Comentário sem nome ou @ válido.");
}

export type CampaignInput = {
  action: "status" | "publish" | "run" | "pause" | "resume" | "recover-reply";
  imageUrl?: string;
  mediaId?: string;
  commentId?: string;
  receiptSha256?: string;
  dmDelivered?: boolean;
};
export function fail(code: string, message: string): never {
  throw new AppError(code, message);
}
export function validateCampaign(input: CampaignInput): void {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    !["status", "publish", "run", "pause", "resume", "recover-reply"].includes(input.action) ||
    Object.keys(input).some((k) => !["action", "mediaId", "imageUrl", "commentId", "receiptSha256", "dmDelivered"].includes(k))
  )
    fail("INVALID_ARGUMENT", "Operação de campanha inválida.");
  if (input.action === "resume") {
    if (!/^\d{5,30}$/.test(input.mediaId ?? "")) fail("INVALID_ARGUMENT", "Informe o ID da publicação autorizada.");
  } else if (input.mediaId !== undefined) fail("INVALID_ARGUMENT", "mediaId pertence somente a resume.");
  if (input.action === "recover-reply") {
    if (
      !/^\d{5,30}$/.test(input.commentId ?? "") ||
      !/^[a-f0-9]{64}$/.test(input.receiptSha256 ?? "") ||
      input.dmDelivered !== true
    )
      fail("INVALID_ARGUMENT", "Informe comentário, SHA256 do recibo e confirmação explícita da DM entregue.");
  } else if (input.commentId !== undefined || input.receiptSha256 !== undefined || input.dmDelivered !== undefined)
    fail("INVALID_ARGUMENT", "Recibo e comentário pertencem somente a recover-reply.");
  if (input.action === "publish") {
    let url: URL;
    try {
      url = new URL(input.imageUrl!);
    } catch {
      fail("INVALID_ARGUMENT", "Informe a URL HTTPS pública da arte aprovada.");
    }
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      url.hash ||
      url.search ||
      !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname) ||
      /(^|\.)(localhost|local|internal|test)$/i.test(url.hostname) ||
      !/\.jpe?g$/i.test(url.pathname) ||
      url.href.length > 2048
    )
      fail("INVALID_ARGUMENT", "Use URL HTTPS pública JPEG sem autenticação, query ou fragmento.");
  } else if (input.imageUrl !== undefined) fail("INVALID_ARGUMENT", "imageUrl só pertence a publish.");
}
export function eligible(comment: any, now: number): boolean {
  const timestamp = typeof comment?.timestamp === "string" ? Date.parse(comment.timestamp) : NaN;
  return (
    typeof comment?.id === "string" &&
    /^\d{5,30}$/.test(comment.id) &&
    typeof comment.text === "string" &&
    comment.text.length <= 2200 &&
    /(^|[^\p{L}\p{N}_])prisma($|[^\p{L}\p{N}_])/iu.test(comment.text) &&
    typeof comment.username === "string" &&
    comment.username.toLowerCase() !== USERNAME &&
    Number.isFinite(timestamp) &&
    timestamp <= now &&
    now - timestamp < 7 * 86400000 - 600000
  );
}
export type CampaignHttp = (url: URL, init: RequestInit) => Promise<Response>;
export class CampaignApi {
  requests = 0;
  private started = Date.now();
  constructor(
    private token: string,
    private http: CampaignHttp = fetch,
  ) {}
  async request(path: string, query: Record<string, string> = {}, body?: object): Promise<any> {
    if (!/^\d{5,30}(\/(media|media_publish|comments|replies|messages))?$/.test(path))
      fail("INVALID_ARGUMENT", "Recurso inválido.");
    if (++this.requests > 24 || Date.now() - this.started > 30000)
      fail("BUDGET_EXCEEDED", "Limite da rodada atingido.");
    const url = new URL(`https://graph.facebook.com/${WRITE_API_VERSION}/${path}`);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
    try {
      const response = await this.http(url, {
        method: body ? "POST" : "GET",
        redirect: "error",
        signal: AbortSignal.timeout(8000),
        headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      if (!response.body) fail("PROVIDER_RESPONSE_INVALID", "Resposta vazia.");
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        while (true) {
          const part = await reader.read();
          if (part.done) break;
          size += part.value.byteLength;
          if (size > 256000) {
            await reader.cancel();
            fail("PROVIDER_RESPONSE_INVALID", "Resposta acima do limite.");
          }
          chunks.push(part.value);
        }
      } finally {
        reader.releaseLock();
      }
      const text = Buffer.concat(chunks).toString("utf8");
      const data = JSON.parse(text);
      if (!response.ok || data?.error)
        fail("PROVIDER_REQUEST_FAILED", "A Meta não confirmou a operação. Consulte o estado antes de repetir.");
      if (!data || typeof data !== "object" || Array.isArray(data))
        fail("PROVIDER_RESPONSE_INVALID", "Resposta inválida.");
      return data;
    } catch (error) {
      if (error instanceof AppError) throw error;
      return fail("PROVIDER_UNCERTAIN", "Resultado não confirmado. Não repita escritas automaticamente.");
    }
  }
  async identity() {
    const identity = await this.request(ACCOUNT_ID, { fields: "id,username" });
    if (identity.id !== ACCOUNT_ID || identity.username !== USERNAME)
      fail("ACCOUNT_MISMATCH", "Conta diferente da autorizada.");
  }
  async owned(mediaId: string) {
    const media = await this.request(mediaId, { fields: "id,owner,media_type,media_product_type" });
    if (
      media.id !== mediaId ||
      media.owner?.id !== ACCOUNT_ID ||
      media.media_type !== "IMAGE" ||
      media.media_product_type !== "FEED"
    )
      fail("MEDIA_NOT_OWNED", "Mídia diferente do post de feed autorizado.");
  }
}
type CampaignRow = {
  status: string;
  image_hash: string;
  container: string | null;
  media: string | null;
  cursor: string | null;
  enabled: number;
  error: string | null;
};
export class CampaignStore {
  constructor(
    public db: Database,
    initialize = true,
  ) {
    if (initialize)
      db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS campaign (id TEXT PRIMARY KEY, status TEXT NOT NULL, image_hash TEXT NOT NULL, container TEXT, media TEXT, cursor TEXT, enabled INTEGER NOT NULL DEFAULT 0, error TEXT);
      CREATE TABLE IF NOT EXISTS comments (id TEXT PRIMARY KEY, username TEXT NOT NULL, timestamp TEXT NOT NULL, state TEXT NOT NULL, message_id TEXT, reply_id TEXT, error TEXT);
      CREATE TABLE IF NOT EXISTS campaign_lock (id INTEGER PRIMARY KEY CHECK(id=1));
      CREATE TABLE IF NOT EXISTS comment_labels (id TEXT PRIMARY KEY, label TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS comment_variants (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, dm TEXT NOT NULL, reply TEXT NOT NULL);`);
  }
  messages(comment: any): { dm: string; reply: string } {
    return this.db.transaction(() => {
      const saved = this.db.query("SELECT dm,reply FROM comment_variants WHERE id=?").get(comment.id) as any;
      if (saved) return saved;
      const label =
        (this.db.query("SELECT label FROM comment_labels WHERE id=?").get(comment.id) as any)?.label ??
        commenterLabel(comment);
      const seq = (this.db.query("SELECT COALESCE(MAX(seq),0) AS n FROM comment_variants").get() as any).n;
      const dm = DM_VARIANTS[seq % DM_VARIANTS.length]!.replace("{nome}", () => label);
      const reply = REPLY_VARIANTS[seq % REPLY_VARIANTS.length]!.replace("{nome}", () => label);
      this.db.run("INSERT INTO comment_variants(id,dm,reply) VALUES (?,?,?)", [comment.id, dm, reply]);
      return { dm, reply };
    })();
  }
  row(): CampaignRow | null {
    return this.db.query("SELECT * FROM campaign WHERE id=?").get(CAMPAIGN) as CampaignRow | null;
  }
  status() {
    const r = this.row();
    return {
      campaign: CAMPAIGN,
      account: USERNAME,
      status: r?.status ?? "unpublished",
      mediaId: r?.media ?? null,
      containerId: r?.container ?? null,
      enabled: r?.enabled === 1,
      error: r?.error ?? null,
      locked: !!this.db.query("SELECT id FROM campaign_lock").get(),
      comments: this.db.query("SELECT state, count(*) AS count FROM comments GROUP BY state").all(),
    };
  }
  async locked<T>(action: () => Promise<T>): Promise<T> {
    try {
      this.db.run("INSERT INTO campaign_lock(id) VALUES (1)");
    } catch {
      return fail(
        "CAMPAIGN_LOCKED",
        "Rodada em execução ou interrompida. Concilie o estado antes de liberar o bloqueio.",
      );
    }
    try {
      return await action();
    } finally {
      this.db.run("DELETE FROM campaign_lock WHERE id=1");
    }
  }
  uncertain(stage: string, error: unknown) {
    const code = error instanceof AppError ? error.code : "INTERNAL_ERROR";
    this.db.run("UPDATE campaign SET status=?, enabled=0, error=? WHERE id=?", [`${stage}_uncertain`, code, CAMPAIGN]);
  }
}
export async function publishCampaign(store: CampaignStore, api: CampaignApi, imageUrl: string) {
  validateCampaign({ action: "publish", imageUrl });
  return store.locked(async () => {
    const hash = createHash("sha256").update(JSON.stringify({ imageUrl, CAPTION, DM, REPLY })).digest("hex");
    let row = store.row();
    if (row && row.image_hash !== hash) fail("CAMPAIGN_CONFLICT", "A campanha já está vinculada a outra arte.");
    if (row?.media) return store.status();
    if (row && !["prepared", "container_ready"].includes(row.status))
      fail("RECONCILIATION_REQUIRED", "Há uma escrita não confirmada. Não criar outro post.");
    await api.identity();
    if (!row) store.db.run("INSERT INTO campaign(id,status,image_hash) VALUES (?,?,?)", [CAMPAIGN, "prepared", hash]);
    row = store.row()!;
    if (!row.container) {
      store.db.run("UPDATE campaign SET status=? WHERE id=?", ["create_inflight", CAMPAIGN]);
      try {
        const created = await api.request(`${ACCOUNT_ID}/media`, {}, { image_url: imageUrl, caption: CAPTION });
        if (typeof created.id !== "string" || !/^\d{5,30}$/.test(created.id))
          fail("PROVIDER_RESPONSE_INVALID", "ID do container ausente.");
        store.db.run("UPDATE campaign SET status=?,container=? WHERE id=?", ["container_ready", created.id, CAMPAIGN]);
      } catch (error) {
        store.uncertain("create", error);
        throw error;
      }
    }
    const container = store.row()!.container!;
    const state = await api.request(container, { fields: "status_code" });
    if (state.status_code === "IN_PROGRESS") return { ...store.status(), waitingForMeta: true };
    if (state.status_code !== "FINISHED")
      fail("CONTAINER_NOT_READY", "Container não está pronto. Inspecione antes de continuar.");
    store.db.run("UPDATE campaign SET status=? WHERE id=?", ["publish_inflight", CAMPAIGN]);
    try {
      const published = await api.request(`${ACCOUNT_ID}/media_publish`, {}, { creation_id: container });
      if (typeof published.id !== "string" || !/^\d{5,30}$/.test(published.id))
        fail("PROVIDER_RESPONSE_INVALID", "ID da publicação ausente.");
      store.db.run("UPDATE campaign SET status=?,media=?,enabled=1 WHERE id=?", ["published", published.id, CAMPAIGN]);
    } catch (error) {
      store.uncertain("publish", error);
      throw error;
    }
    return store.status();
  });
}
export async function runCampaign(store: CampaignStore, api: CampaignApi, now = Date.now()) {
  return store.locked(async () => {
    const row = store.row();
    if (!row?.media || row.status !== "published" || row.enabled !== 1)
      fail("CAMPAIGN_DISABLED", "Campanha não publicada ou pausada.");
    if (
      store.db
        .query("SELECT id FROM comments WHERE state IN ('dm_inflight','reply_inflight','uncertain') LIMIT 1")
        .get()
    )
      fail("RECONCILIATION_REQUIRED", "Envio pendente de conciliação; não repetir.");
    await api.identity();
    await api.owned(row.media);
    // Persist a whole page before moving its cursor. Do not lose comments when a run is bounded.
    const page = await api.request(`${row.media}/comments`, {
      fields: "id,text,username,timestamp",
      limit: "25",
      ...(row.cursor ? { after: row.cursor } : {}),
    });
    if (!Array.isArray(page.data) || page.data.length > 100)
      fail("PROVIDER_RESPONSE_INVALID", "Página de comentários inválida ou acima do limite.");
    const next = page.paging?.next ? page.paging?.cursors?.after : null;
    if (next !== null && (typeof next !== "string" || !/^[A-Za-z0-9_=+/-]{1,2048}$/.test(next) || next === row.cursor))
      fail("PROVIDER_CURSOR_INVALID", "Cursor ausente, repetido ou inválido.");
    store.db.transaction(() => {
      for (const comment of page.data)
        if (eligible(comment, now)) {
          store.db.run("INSERT OR IGNORE INTO comment_labels(id,label) VALUES (?,?)", [
            comment.id,
            commenterLabel(comment),
          ]);
          store.db.run("INSERT OR IGNORE INTO comments(id,username,timestamp,state) VALUES (?,?,?,?)", [
            comment.id,
            comment.username,
            comment.timestamp,
            "pending",
          ]);
        }
      store.db.run("UPDATE campaign SET cursor=? WHERE id=?", [next, CAMPAIGN]);
    })();
    const pending = store.db
      .query("SELECT * FROM comments WHERE state IN ('pending','dm_sent') ORDER BY timestamp,id LIMIT 5")
      .all() as any[];
    for (const comment of pending) {
      if (!eligible({ ...comment, text: "PRISMA" }, now)) {
        store.db.run("UPDATE comments SET state='expired' WHERE id=?", [comment.id]);
        continue;
      }
      const messages = store.messages(comment);
      try {
        if (comment.state === "pending") {
          store.db.run("UPDATE comments SET state='dm_inflight' WHERE id=?", [comment.id]);
          const dm = await api.request(
            `${ACCOUNT_ID}/messages`,
            {},
            { recipient: { comment_id: comment.id }, message: { text: messages.dm } },
          );
          if (
            typeof dm.message_id !== "string" ||
            !/^[A-Za-z0-9_.:=+/-]{1,1024}$/.test(dm.message_id) ||
            typeof dm.recipient_id !== "string" ||
            !/^\d{5,30}$/.test(dm.recipient_id)
          )
            fail("PROVIDER_RESPONSE_INVALID", "Confirmação da DM ausente.");
          store.db.run("UPDATE comments SET state='dm_sent',message_id=? WHERE id=?", [dm.message_id, comment.id]);
        }
        store.db.run("UPDATE comments SET state='reply_inflight' WHERE id=? AND message_id IS NOT NULL", [comment.id]);
        const reply = await api.request(`${comment.id}/replies`, {}, { message: messages.reply });
        if (typeof reply.id !== "string" || !/^\d{5,30}$/.test(reply.id))
          fail("PROVIDER_RESPONSE_INVALID", "Confirmação da resposta ausente.");
        store.db.run("UPDATE comments SET state='done',reply_id=? WHERE id=?", [reply.id, comment.id]);
      } catch (error) {
        store.db.run("UPDATE comments SET state='uncertain',error=? WHERE id=?", [
          error instanceof AppError ? error.code : "INTERNAL_ERROR",
          comment.id,
        ]);
        store.db.run("UPDATE campaign SET enabled=0 WHERE id=?", [CAMPAIGN]);
        throw error;
      }
    }
    return {
      ...store.status(),
      scanned: page.data.length,
      processed: pending.length,
      hasMore: next !== null,
      nextCommand: "ravi instagram-prisma campaign run --execute --json",
    };
  });
}
