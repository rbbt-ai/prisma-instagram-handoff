import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { mkdirSync, existsSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';
import { ACCOUNT_ID, USERNAME, AppError, invalid, numeric, type Json } from './contract.ts';
import type { BrokerClient } from './ravi-port.ts';
import { sample, type SampleOptions } from './organic.ts';

export const HISTORY_PATH = new URL('../state/history.db', import.meta.url).pathname;
const snapshotId = (value: unknown) => typeof value === 'string' && /^snapshot_[a-f0-9]{24}$/.test(value);
export class HistoryStore {
  constructor(readonly path = HISTORY_PATH) {}
  private open(write: boolean): Database | null {
    if (!write && !existsSync(this.path)) return null;
    if (write) mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const db = new Database(this.path, write ? { create: true } : { readonly: true });
    if (write) {
      chmodSync(this.path, 0o600);
      db.exec('PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS snapshots (id TEXT PRIMARY KEY, account TEXT NOT NULL, capture_key TEXT UNIQUE NOT NULL, request TEXT NOT NULL, collected_at TEXT NOT NULL, payload TEXT NOT NULL)');
    }
    return db;
  }
  byKey(key: string, request: string): Json | null {
    const db = this.open(false); if (!db) return null;
    try {
      const row = db.query('SELECT request,payload FROM snapshots WHERE capture_key=? AND account=?').get(key, USERNAME) as { request: string; payload: string } | null;
      if (!row) return null;
      if (row.request !== request) throw new AppError('IDEMPOTENCY_CONFLICT', 'Esta chave já foi usada com outra amostra. Use a mesma entrada ou uma nova chave.', false, 2);
      return JSON.parse(row.payload);
    } finally { db.close(); }
  }
  save(key: string, request: string, data: Json): Json {
    const db = this.open(true)!;
    try {
      db.query('INSERT OR IGNORE INTO snapshots VALUES (?, ?, ?, ?, ?, ?)').run(data.id, USERNAME, key, request, data.collectedAt, JSON.stringify(data));
    } finally { db.close(); }
    return this.byKey(key, request)!;
  }
  list(limit = 20, offset = 0): Json {
    if (!Number.isInteger(limit) || limit < 1 || limit > 50 || !Number.isInteger(offset) || offset < 0 || offset > 1_000_000) invalid('Use --limit de 1 a 50 e --offset de 0 a 1000000.');
    const db = this.open(false);
    if (!db) return { items: [], pagination: { limit, offset, total: 0, returned: 0, hasMore: false, nextOffset: null, nextCommand: null } };
    try {
      const total = (db.query('SELECT COUNT(*) AS n FROM snapshots WHERE account=?').get(USERNAME) as { n: number }).n;
      const rows = db.query('SELECT payload FROM snapshots WHERE account=? ORDER BY collected_at DESC,id DESC LIMIT ? OFFSET ?').all(USERNAME, limit, offset) as { payload: string }[];
      const items = rows.map(r => { const p = JSON.parse(r.payload); return { id: p.id, collectedAt: p.collectedAt, posts: p.media.length, synthetic: p.synthetic, profile: p.profile, coverage: p.coverage }; });
      const hasMore = offset + items.length < total;
      return { items, pagination: { limit, offset, total, returned: items.length, hasMore, nextOffset: hasMore ? offset + items.length : null, nextCommand: hasMore ? `ravi instagram-thiago-v2 history list --limit ${limit} --offset ${offset + items.length} --json` : null } };
    } finally { db.close(); }
  }
  get(id: string): Json {
    if (!snapshotId(id)) invalid('ID inválido. Consulte history list.');
    const db = this.open(false);
    try {
      const row = db?.query('SELECT payload FROM snapshots WHERE id=? AND account=?').get(id, USERNAME) as { payload: string } | undefined;
      if (!row) throw new AppError('SNAPSHOT_NOT_FOUND', 'Snapshot não encontrado. Consulte history list.');
      return JSON.parse(row.payload);
    } finally { db?.close(); }
  }
}
export async function captureHistory(broker: BrokerClient, store: HistoryStore, key: string, options: SampleOptions): Promise<Json> {
  if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(key)) invalid('Informe --key com 1 a 100 letras, números, _ ou -.');
  const request = JSON.stringify(options);
  await broker.health(); // Require active context and authorized connection before accessing stored data.
  const prior = store.byKey(key, request);
  if (prior) return { data: { ...prior, reused: true }, provenance: { provider: 'local_history', collectedAt: prior.collectedAt, synthetic: prior.synthetic, account: USERNAME } };
  const profile = await broker.execute({ operation: 'profile' });
  const feed = await sample(broker, options);
  if (profile.data.id !== ACCOUNT_ID || profile.data.username !== USERNAME || [profile, feed].some(r => r.provenance.account !== USERNAME || !Number.isFinite(Date.parse(r.provenance.collectedAt)))) throw new AppError('ACCOUNT_MISMATCH', 'Snapshot não corresponde à conta ou à origem esperada.');
  const data: Json = { schema: 'instagram-thiago-v2/snapshot.v1', account: USERNAME, collectedAt: feed.provenance.collectedAt, synthetic: profile.provenance.synthetic === true || feed.provenance.synthetic === true,
    profile: { followers: numeric(profile.data.followers), following: numeric(profile.data.following), posts: numeric(profile.data.posts) },
    media: feed.data.items.map((p: Json) => ({ id: p.id, type: p.type, productType: p.productType, publishedAt: p.publishedAt, likes: numeric(p.likes), comments: numeric(p.comments) })),
    coverage: { scope: 'returned_feed_page', sampled: feed.data.items.length, requested: options.limit, hasMore: feed.data.pagination?.hasMore === true, startsAtFirstPage: options.after === undefined },
    sources: [profile.provenance, feed.provenance] };
  data.id = 'snapshot_' + createHash('sha256').update(JSON.stringify({ key, data })).digest('hex').slice(0, 24);
  const saved = store.save(key, request, data);
  return { data: { ...saved, reused: false }, provenance: { provider: 'local_history', collectedAt: saved.collectedAt, synthetic: saved.synthetic, account: USERNAME } };
}
export function compareHistory(store: HistoryStore, from: string, to: string): Json {
  const a = store.get(from), b = store.get(to);
  if (a.synthetic !== b.synthetic || Date.parse(b.collectedAt) <= Date.parse(a.collectedAt)) invalid('Compare snapshots do mesmo tipo, com a coleta final posterior à inicial.');
  const delta = (x: unknown, y: unknown) => numeric(x) === null || numeric(y) === null ? null : (y as number) - (x as number);
  const initial = new Map<string, Json>(a.media.map((p: Json) => [p.id, p]));
  const items = b.media.filter((p: Json) => initial.has(p.id)).map((p: Json) => ({ id: p.id, likesDelta: delta(initial.get(p.id)!.likes, p.likes), commentsDelta: delta(initial.get(p.id)!.comments, p.comments) }));
  return { data: { from, to, period: { since: a.collectedAt, until: b.collectedAt }, profile: { followersNetChange: delta(a.profile.followers, b.profile.followers), followingNetChange: delta(a.profile.following, b.profile.following), postsNetChange: delta(a.profile.posts, b.profile.posts) },
    items, overlap: { compared: items.length, initialSample: a.media.length, finalSample: b.media.length }, interpretation: 'Diferença entre contadores observados; seguidores líquidos não separam ganhos/perdas. Posts ausentes da amostra não indicam exclusão. Valores negativos preservam revisões da origem.' },
    provenance: { provider: 'local_history', synthetic: a.synthetic, account: USERNAME, sourceSnapshots: [from, to], collectedAt: b.collectedAt } };
}
