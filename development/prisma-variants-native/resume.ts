import { CampaignStore, CAMPAIGN, fail } from "./campaign.js";

/** Local-only transition. Never clears a lock, receipt, cursor or comment. */
export async function resumeCampaign(store: CampaignStore, mediaId: string) {
  if (!/^\d{5,30}$/.test(mediaId)) fail("INVALID_ARGUMENT", "Informe o ID da publicação autorizada.");
  return store.locked(async () => {
    store.db.transaction(() => {
      const row = store.row();
      if (!row || row.status !== "published" || row.media !== mediaId || row.error)
        fail("RECONCILIATION_REQUIRED", "Campanha deve estar publicada, conciliada e vinculada ao post informado.");
      if (
        store.db
          .query(`SELECT id FROM comments WHERE state NOT IN ('pending','dm_sent','done','expired')
        OR (state='dm_sent' AND (message_id IS NULL OR message_id=''))
        OR (state='done' AND (reply_id IS NULL OR reply_id='')) LIMIT 1`)
          .get()
      )
        fail("RECONCILIATION_REQUIRED", "Há comentários sem confirmação; concilie antes de retomar.");
      const recovery = store.db
        .query("SELECT name FROM sqlite_master WHERE type='table' AND name='reply_recovery'")
        .get();
      if (
        recovery &&
        store.db
          .query(`SELECT r.comment_id FROM reply_recovery r LEFT JOIN comments c ON c.id=r.comment_id
        WHERE r.phase!='done' OR c.id IS NULL OR c.state!='done' OR r.reply_id IS NULL
        OR c.reply_id IS NULL OR r.reply_id!=c.reply_id LIMIT 1`)
          .get()
      )
        fail("RECONCILIATION_REQUIRED", "Recuperação ainda não conciliada.");
      store.db.run("UPDATE campaign SET enabled=1 WHERE id=?", [CAMPAIGN]);
    })();
    return { ...store.status(), requests: 0, sentDM: false };
  });
}
