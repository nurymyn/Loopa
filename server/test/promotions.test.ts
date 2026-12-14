import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { pool } from '../src/db.js';
import { badRequest } from '../src/lib/errors.js';

let app: FastifyInstance;
let author: string;
let viewer: string;
let uid: number;
let video: number;
const accounts: number[] = [];
const receipts = new Map<string, string>();
const verify = async (proof: string) => {
  const token = receipts.get(proof);
  if (!token) throw badRequest('Invalid purchase');
  return { token, transaction: proof };
};

async function call(url: string, token: string, payload?: object, instance = app) {
  const res = await instance.inject({
    url: '/api' + url, method: payload ? 'POST' : 'GET', payload,
    headers: token ? { authorization: 'Bearer ' + token } : {},
  });
  return { status: res.statusCode, body: res.json() };
}

async function account() {
  const r = await call('/auth/signup', '', { handle: 'promo.' + randomUUID().slice(0, 8), password: 'loopa-test' });
  assert.equal(r.status, 201);
  accounts.push(r.body.user.id);
  return r.body;
}

async function clip() {
  const { rows } = await pool.query(
    "INSERT INTO videos(author_id,media_path,created_at) VALUES ($1,'seed/test.mp4',now()-interval '1 day') RETURNING id",
    [uid],
  );
  return rows[0].id as number;
}

before(async () => {
  app = await buildApp({ logger: false, billing: {
    environment: 'sandbox', verify: { apple: verify, google: verify },
    async googleRefund(auth: string) {
      if (auth !== 'Bearer verified') throw new Error('Invalid notification');
      return 'play-token';
    },
  } });
  const a = await account();
  author = a.token;
  uid = a.user.id;
  viewer = (await account()).token;
  video = await clip();
});

after(async () => {
  await app?.close();
  await pool.query('DELETE FROM users WHERE id = ANY($1::bigint[])', [accounts]);
  await pool.end();
});

const status = (id: number) => '/videos/' + id + '/promotion';
const checkout = (id: number) => status(id) + '/checkout';
const redeem = (proof: string, token = author, store = 'apple') =>
  call('/promotions/verify', token, { store, proof });

describe('Paid video promotion', () => {
  it('requires the owner and a configured store, never accepts a client-reported price or status', async () => {
    assert.equal((await call(status(video), '')).status, 401);
    assert.equal((await call(status(video), viewer)).status, 404);
    assert.equal((await call(checkout(video), viewer, { store: 'apple' })).status, 404);
    assert.equal((await call(checkout(video), author, { store: 'other' })).status, 400);
    assert.equal((await call('/promotions/verify', author, { store: 'apple', paid: true, price: 1 })).status, 400);
    assert.equal((await redeem('invalid')).status, 400);
    const off = await buildApp({ logger: false, billing: { environment: 'off', verify: {} } });
    try {
      assert.deepEqual((await call(status(video), author, undefined, off)).body.stores, []);
      assert.equal((await call(checkout(video), author, { store: 'google' }, off)).status, 503);
    } finally { await off.close(); }
  });

  it('rejects private, scheduled, draft, story and photo posts', async () => {
    const id = await clip();
    for (const patch of ["visibility='close_friends'", "visibility='public',is_draft=true",
      "is_draft=false,created_at=now()+interval '1 hour'", "created_at=now(),kind='story'", "kind='video',media_type='photo'"]) {
      await pool.query('UPDATE videos SET ' + patch + ' WHERE id=$1', [id]);
      assert.equal((await call(checkout(id), author, { store: 'apple' })).status, 404);
    }
  });

  it('binds the store proof to its author/video and grants 24 hours once under concurrent retries', async () => {
    const order = await call(checkout(video), author, { store: 'apple' });
    assert.equal(order.status, 200);
    assert.equal(order.body.productId, 'loopa_boost_24h');
    assert.match(order.body.accountToken, /^[a-f0-9-]{36}$/);
    assert.equal((await call(status(video), author)).body.latest, null);
    receipts.set('transaction-1', order.body.accountToken);
    assert.equal((await redeem('transaction-1', viewer)).status, 403);
    assert.equal((await redeem('transaction-1', author, 'google')).status, 403);
    const [a, b] = await Promise.all([redeem('transaction-1'), redeem('transaction-1')]);
    assert.equal(a.status, 200, JSON.stringify(a.body));
    assert.equal(b.status, 200);
    assert.equal(a.body.videoId, video);
    assert.equal(a.body.endsAt, b.body.endsAt);
    assert.equal(Date.parse(a.body.endsAt) - Date.parse(a.body.startsAt), 86400000);
    assert.equal((await call(checkout(video), author, { store: 'apple' })).status, 409);
  });

  it('labels one placement in For You, counts distinct viewers only after playback, and expires', async () => {
    const page = async (token: string) => (await call('/feed/for-you?limit=5', token)).body.items;
    const promoted = (v: any) => v.recommendation?.reason === 'promoted';
    const items = await page(viewer);
    assert.equal(items.filter(promoted).length, 1);
    const ad = items.find(promoted);
    assert.equal(ad.id, video);
    assert.equal(items.filter((v: any) => v.id === video).length, 1);
    assert.equal((await page(author)).some(promoted), false);
    assert.equal((await call('/feed/following', viewer)).body.items.some(promoted), false);
    const latest = async () => (await call(status(video), author)).body.latest;
    assert.equal((await latest()).reach, 0);
    const view = (token: string, watchedMs: number, actor = viewer) =>
      call('/videos/' + video + '/view', actor, { watchedMs, promotionToken: token });
    await view('fake', 3000);
    await view(ad.promotionToken, 80);
    await view(ad.promotionToken, 3000, author);
    assert.equal((await latest()).reach, 0);
    await view(ad.promotionToken, 3000);
    await view(ad.promotionToken, 5000);
    assert.equal((await latest()).reach, 1);
    await pool.query("UPDATE video_promotions SET starts_at=starts_at-interval '2 days', ends_at=ends_at-interval '2 days' WHERE video_id=$1", [video]);
    assert.equal((await page(viewer)).some(promoted), false);
    assert.equal((await latest()).active, false);
    assert.equal((await redeem('transaction-1')).body.active, false);
  });

  it('grants a different Play payment after expiry and rechecks eligibility before activation', async () => {
    const order = await call(checkout(video), author, { store: 'google' });
    assert.equal(order.status, 200);
    receipts.set('play-token', order.body.accountToken);
    await pool.query("UPDATE videos SET visibility='close_friends' WHERE id=$1", [video]);
    assert.equal((await redeem('play-token', author, 'google')).status, 404);
    await pool.query("UPDATE videos SET visibility='public' WHERE id=$1", [video]);
    assert.equal((await redeem('play-token', author, 'google')).body.active, true);
    assert.equal((await call(status(video), author)).body.latest.store, 'google');
    const notify = (auth: string) => call('/promotions/notifications/google', auth, { message: { data: 'notice' } });
    assert.equal((await notify('forged')).status, 403);
    assert.equal((await call(status(video), author)).body.latest.active, true);
    assert.equal((await notify('verified')).status, 200);
    assert.equal((await notify('verified')).status, 200);
    assert.equal((await call(status(video), author)).body.latest.revoked, true);
    assert.equal((await redeem('play-token', author, 'google')).status, 403);
  });
});
