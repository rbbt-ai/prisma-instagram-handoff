import { test, expect } from "bun:test";
import { Database } from "bun:sqlite";
import { CampaignStore, CAMPAIGN } from "./campaign.js";
import { resumeCampaign } from "./resume.js";
const media = "18110491907253839";
function fixture() {
  const db = new Database(":memory:");
  const store = new CampaignStore(db);
  db.run("INSERT INTO campaign(id,status,image_hash,media,cursor,enabled) VALUES (?,?,?,?,?,0)", [
    CAMPAIGN,
    "published",
    "fixed",
    media,
    "CURSOR",
  ]);
  db.run(
    "INSERT INTO comments(id,username,timestamp,state,reply_id) VALUES ('123456','visitor','2026-12-11','done','987654')",
  );
  return { db, store };
}
test("resume is idempotent and preserves completed comments, cursor and publication", async () => {
  const f = fixture();
  const before = f.db.query("SELECT * FROM comments").all();
  await resumeCampaign(f.store, media);
  await resumeCampaign(f.store, media);
  expect(f.store.row()).toMatchObject({ enabled: 1, cursor: "CURSOR", media, status: "published" });
  expect(f.db.query("SELECT * FROM comments").all()).toEqual(before);
  expect(f.store.status().locked).toBe(false);
});
test("resume never clears existing lock", async () => {
  const f = fixture();
  f.db.run("INSERT INTO campaign_lock VALUES (1)");
  await expect(resumeCampaign(f.store, media)).rejects.toMatchObject({ code: "CAMPAIGN_LOCKED" });
  expect(f.store.status().locked).toBe(true);
  expect(f.store.row()?.enabled).toBe(0);
});
test("uncertain, inflight, invalid or unconfirmed state blocks resume", async () => {
  for (const sql of [
    "UPDATE campaign SET status='publish_uncertain'",
    "UPDATE campaign SET error='PROVIDER_UNCERTAIN'",
    "UPDATE comments SET state='uncertain'",
    "UPDATE comments SET state='dm_inflight'",
    "UPDATE comments SET state='reply_inflight'",
    "UPDATE comments SET state='unknown'",
    "UPDATE comments SET state='dm_sent',message_id=NULL",
    "UPDATE comments SET reply_id=NULL",
  ]) {
    const f = fixture();
    f.db.run(sql);
    await expect(resumeCampaign(f.store, media)).rejects.toMatchObject({ code: "RECONCILIATION_REQUIRED" });
    expect(f.store.row()?.enabled).toBe(0);
  }
  const f = fixture();
  await expect(resumeCampaign(f.store, "999999")).rejects.toThrow();
  expect(f.store.row()?.enabled).toBe(0);
});
test("receipt recovery must be complete and match confirmed reply", async () => {
  for (const phase of ["attested", "reply_inflight", "reply_uncertain", "done"]) {
    const f = fixture();
    f.db.exec("CREATE TABLE reply_recovery(comment_id TEXT,phase TEXT,reply_id TEXT)");
    f.db.run("INSERT INTO reply_recovery VALUES ('123456',?, '987654')", [phase]);
    if (phase === "done") expect((await resumeCampaign(f.store, media)).enabled).toBe(true);
    else await expect(resumeCampaign(f.store, media)).rejects.toThrow();
  }
  const f = fixture();
  f.db.exec(
    "CREATE TABLE reply_recovery(comment_id TEXT,phase TEXT,reply_id TEXT);INSERT INTO reply_recovery VALUES ('123456','done','different')",
  );
  await expect(resumeCampaign(f.store, media)).rejects.toThrow();
});
