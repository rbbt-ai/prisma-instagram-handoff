import { CampaignApi, CampaignStore, type CampaignInput, validateCampaign, fail, REPLY } from "./campaign.js";
import { ACCOUNT_ID, USERNAME, AppError } from "./contract.js";

/** Operator attestation is kept separately; never manufacture a Meta message_id. */
export async function recoverReply(
  store: CampaignStore,
  api: CampaignApi,
  input: CampaignInput,
  actorContextId: string,
) {
  validateCampaign(input);
  if (input.action !== "recover-reply" || !actorContextId)
    fail("INVALID_ARGUMENT", "Recuperação exige contexto e recibo.");
  return store.locked(async () => {
    const campaign = store.row();
    if (!campaign || campaign.status !== "published" || !campaign.media || campaign.enabled)
      fail("RECONCILIATION_REQUIRED", "Recuperação exige campanha publicada e pausada.");
    const comment = store.db.query("SELECT * FROM comments WHERE id=?").get(input.commentId!) as any;
    if (!comment) fail("RECONCILIATION_REQUIRED", "Comentário não registrado nesta campanha.");
    store.db.exec(`CREATE TABLE IF NOT EXISTS reply_recovery (
      comment_id TEXT PRIMARY KEY, receipt_sha256 TEXT NOT NULL, actor_context_id TEXT NOT NULL,
      confirmed_at TEXT NOT NULL, original_state TEXT NOT NULL, original_error TEXT,
      phase TEXT NOT NULL, reply_id TEXT, error TEXT);`);
    let receipt = store.db.query("SELECT * FROM reply_recovery WHERE comment_id=?").get(input.commentId!) as any;
    if (receipt && receipt.receipt_sha256 !== input.receiptSha256)
      fail("RECONCILIATION_REQUIRED", "Recibo diferente do já registrado.");
    const result = (reconciled: boolean) => ({
      ...store.status(),
      commentId: comment.id,
      replyId: (store.db.query("SELECT reply_id FROM comments WHERE id=?").get(comment.id) as any).reply_id,
      dmConfirmation: "operator_receipt",
      receiptSha256: input.receiptSha256,
      sentDM: false,
      reconciled,
    });
    if (receipt?.phase === "done" && comment.state === "done" && receipt.reply_id === comment.reply_id)
      return result(true);
    if (
      receipt &&
      (comment.message_id ||
        comment.reply_id ||
        !["attested", "reply_inflight", "reply_uncertain"].includes(receipt.phase) ||
        !["uncertain", "reply_inflight"].includes(comment.state))
    )
      fail("RECONCILIATION_REQUIRED", "Estado do recibo diverge do comentário; revisão necessária.");
    if (!receipt) {
      if (
        comment.state !== "uncertain" ||
        comment.message_id ||
        comment.reply_id ||
        comment.error !== "PROVIDER_UNCERTAIN"
      )
        fail(
          "RECONCILIATION_REQUIRED",
          "Somente DM incerta sem confirmação ou resposta registrada pode entrar neste fluxo.",
        );
      store.db.run("INSERT INTO reply_recovery VALUES (?,?,?,?,?,?,?,?,?)", [
        comment.id,
        input.receiptSha256!,
        actorContextId,
        new Date().toISOString(),
        comment.state,
        comment.error,
        "attested",
        null,
        null,
      ]);
      receipt = { phase: "attested" };
    }
    await api.identity();
    await api.owned(campaign.media);
    const live = await api.request(comment.id, { fields: "id,media,parent_id" });
    if (live.id !== comment.id || live.media?.id !== campaign.media || live.parent_id)
      fail("MEDIA_NOT_OWNED", "Comentário não pertence à publicação autorizada.");
    let cursor: string | undefined;
    const cursors = new Set<string>();
    const matches: string[] = [];
    for (let page = 0; page < 4; page++) {
      const replies = await api.request(`${comment.id}/replies`, {
        fields: "id,text,from",
        limit: "25",
        ...(cursor ? { after: cursor } : {}),
      });
      if (!Array.isArray(replies.data) || replies.data.length > 100)
        fail("PROVIDER_RESPONSE_INVALID", "Página de respostas inválida.");
      for (const reply of replies.data) {
        if (
          typeof reply?.id !== "string" ||
          !/^\d{5,30}$/.test(reply.id) ||
          typeof reply.text !== "string" ||
          !reply.from?.id ||
          !reply.from?.username
        )
          fail("PROVIDER_RESPONSE_INVALID", "Autoria da resposta não verificável.");
        if (reply.from.id === ACCOUNT_ID || reply.from.username.toLowerCase() === USERNAME) {
          if (reply.from.id !== ACCOUNT_ID || reply.from.username.toLowerCase() !== USERNAME || reply.text !== REPLY)
            fail("RECONCILIATION_REQUIRED", "Há resposta da conta que exige revisão; não publicar outra.");
          matches.push(reply.id);
        }
      }
      if (!replies.paging?.next) {
        cursor = undefined;
        break;
      }
      cursor = replies.paging?.cursors?.after;
      if (typeof cursor !== "string" || !/^[A-Za-z0-9_=+/-]{1,2048}$/.test(cursor) || cursors.has(cursor))
        fail("PROVIDER_CURSOR_INVALID", "Cursor de respostas inválido ou repetido.");
      cursors.add(cursor);
    }
    if (cursor || matches.length > 1)
      fail("RECONCILIATION_REQUIRED", "Consulta incompleta ou respostas duplicadas; revisão necessária.");
    const done = (replyId: string) =>
      store.db.transaction(() => {
        store.db.run("UPDATE reply_recovery SET phase='done',reply_id=?,error=NULL WHERE comment_id=?", [
          replyId,
          comment.id,
        ]);
        store.db.run("UPDATE comments SET state='done',reply_id=?,error=NULL WHERE id=?", [replyId, comment.id]);
      })();
    if (matches.length === 1) {
      done(matches[0]!);
      return result(true);
    }
    // A prior POST (including a crashed process) is never retried based on an empty read.
    if (receipt.phase !== "attested") fail("RECONCILIATION_REQUIRED", "Resposta anterior incerta; não repetir POST.");
    store.db.transaction(() => {
      store.db.run("UPDATE reply_recovery SET phase='reply_inflight' WHERE comment_id=?", [comment.id]);
      store.db.run("UPDATE comments SET state='reply_inflight' WHERE id=?", [comment.id]);
    })();
    try {
      const reply = await api.request(`${comment.id}/replies`, {}, { message: REPLY });
      if (typeof reply.id !== "string" || !/^\d{5,30}$/.test(reply.id))
        fail("PROVIDER_RESPONSE_INVALID", "Confirmação da resposta ausente.");
      done(reply.id);
      return result(false);
    } catch (error) {
      const code = error instanceof AppError ? error.code : "INTERNAL_ERROR";
      store.db.transaction(() => {
        store.db.run("UPDATE reply_recovery SET phase='reply_uncertain',error=? WHERE comment_id=?", [
          code,
          comment.id,
        ]);
        store.db.run("UPDATE comments SET state='uncertain',error=? WHERE id=?", [code, comment.id]);
      })();
      throw error;
    }
  });
}
