import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { pool } from '../src/db.js';

let app: FastifyInstance;
let author: string;
let viewer: string;
let uid: number;
let video: number;
const accounts: number[] = [];
async function call(url: string, token: string, payload?: object) {
  const res = await app.inject({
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
  app = await buildApp({ logger: false });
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
const activate = (id: number, token = author) => call(status(id) + '/trial', token, { confirm: true });

describe('Free video promotion', () => {
  it('checks ownership, has no store routes and never accepts card data or client prices', async () => {
    assert.equal((await call(status(video), '')).status, 401);
    assert.equal((await activate(video, '')).status, 401);
    assert.equal((await call(status(video), viewer)).status, 404);
    assert.equal((await activate(video, viewer)).status, 404);
    for (const path of [status(video) + '/checkout', '/promotions/verify',
      '/promotions/notifications/apple', '/promotions/notifications/google']) {
      assert.equal((await call(path, author, {})).status, 404);
    }
    for (const body of [{}, { confirm: false }, { confirm: true, cvc: 'test' },
      { confirm: true, amount: 500 }, { confirm: true, days: 5 }]) {
      assert.equal((await call(status(video) + '/trial', author, body)).status, 400);
    }
    assert.deepEqual((await call(status(video), author)).body, { trialUsed: false, latest: null });
  });

  it('excludes drafts, private and scheduled posts, photos and stories without spending the trial', async () => {
    const id = await clip();
    for (const patch of ["visibility='close_friends'", "visibility='public',is_draft=true",
      "is_draft=false,created_at=now()+interval '1 hour'", "created_at=now(),kind='story'", "kind='video',media_type='photo'"]) {
      await pool.query('UPDATE videos SET ' + patch + ' WHERE id=$1', [id]);
      assert.equal((await activate(id)).status, 404);
    }
    assert.equal((await call(status(video), author)).body.trialUsed, false);
  });

  it('records one zero-cost operation and one day under retries and blocks a second clip', async () => {
    const [a, b] = await Promise.all([activate(video), activate(video)]);
    assert.equal(a.status, 200, JSON.stringify(a.body));
    assert.equal(b.status, 200);
    assert.deepEqual(a.body, b.body);
    const entry = a.body.latest;
    assert.equal(a.body.trialUsed, true);
    assert.equal(entry.videoId, video);
    assert.equal(entry.amountKzt, 0);
    assert.match(entry.reference, /^[a-f0-9-]{36}$/);
    assert.equal(entry.active, true);
    assert.equal(Date.parse(entry.endsAt) - Date.parse(entry.startsAt), 86400000);
    const other = await clip();
    assert.equal((await activate(other)).status, 409);
    assert.deepEqual((await call(status(other), author)).body, { trialUsed: true, latest: null });
    assert.deepEqual((await call(status(video), author)).body, a.body);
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
    await pool.query("UPDATE promotion_trials SET starts_at=starts_at-interval '2 days', ends_at=ends_at-interval '2 days' WHERE video_id=$1", [video]);
    assert.equal((await page(viewer)).some(promoted), false);
    assert.equal((await latest()).active, false);
    assert.equal((await activate(video)).body.latest.active, false);
    assert.equal((await activate(await clip())).status, 409);
  });

  it('enforces one trial per account even for concurrent clips and after deletion', async () => {
    const a = await account();
    const ids = (await pool.query(`
      INSERT INTO videos(author_id,media_path) VALUES ($1,'seed/a.mp4'),($1,'seed/b.mp4') RETURNING id
    `, [a.user.id])).rows.map((r) => r.id);
    const results = await Promise.all(ids.map((id) => activate(id, a.token)));
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    const chosen = results.findIndex((r) => r.status === 200);
    await pool.query('DELETE FROM videos WHERE id=$1', [ids[chosen]]);
    assert.equal((await activate(ids[1 - chosen], a.token)).status, 409);
  });
});
