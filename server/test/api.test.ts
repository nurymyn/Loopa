/**
 * Integration tests against a real PostgreSQL database.
 * They expect a migrated and freshly seeded database (npm run migrate && npm run seed)
 * at DATABASE_URL, and they modify it. Never point them at data you care about.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import fs from 'node:fs';
import path from 'node:path';
import { pool } from '../src/db.js';
import { config } from '../src/config.js';
import { privateMediaDir } from '../src/lib/private-media.js';

let app: FastifyInstance;
const auth = { authorization: 'Bearer demo-token' };

before(async () => {
  app = await buildApp({ logger: false });
});
after(async () => {
  await app.close();
  await pool.end();
});

async function json<T = any>(method: string, url: string, body?: unknown, headers: Record<string, string> = auth) {
  const res = await app.inject({ method: method as 'GET', url, payload: body as object, headers });
  return { status: res.statusCode, body: res.json() as T };
}

describe('Loopa API', () => {
  it('health check talks to the database', async () => {
    const r = await json('GET', '/health');
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
  });

  it('rejects writes without a token', async () => {
    const r = await json('POST', '/api/videos/1/like', undefined, {});
    assert.equal(r.status, 401);
  });

  it('for-you pages do not repeat videos within a round', async () => {
    const p1 = await json('GET', '/api/feed/for-you?limit=5');
    const p2 = await json('GET', `/api/feed/for-you?limit=5&cursor=${p1.body.nextCursor}`);
    const ids = [...p1.body.items, ...p2.body.items].map((v: any) => v.id);
    assert.equal(ids.length, 10);
    assert.equal(new Set(ids).size, 10);
  });

  it('following feed only has followed authors', async () => {
    const r = await json('GET', '/api/feed/following?limit=20');
    const handles = new Set(r.body.items.map((v: any) => v.author.handle));
    assert.ok(handles.size > 0);
    for (const h of handles) assert.ok(['dina.bakes', 'aru.moves', 'kairat.codes', 'timur.drone'].includes(h as string));
  });

  it('like / unlike updates the counter and notifies the author', async () => {
    const before = await json('GET', '/api/videos/4');
    const liked = await json('POST', '/api/videos/4/like');
    assert.equal(liked.body.likeCount, before.body.likeCount + 1);
    const again = await json('POST', '/api/videos/4/like');
    assert.equal(again.body.likeCount, before.body.likeCount + 1, 'like is idempotent');
    const n = await pool.query("SELECT count(*)::int AS n FROM notifications WHERE type = 'like' AND video_id = 4");
    assert.equal(n.rows[0].n, 1);
    const unliked = await json('DELETE', '/api/videos/4/like');
    assert.equal(unliked.body.likeCount, before.body.likeCount);
    const n2 = await pool.query("SELECT count(*)::int AS n FROM notifications WHERE type = 'like' AND video_id = 4");
    assert.equal(n2.rows[0].n, 0);
  });

  it('save shows up in Избранное', async () => {
    await json('POST', '/api/videos/3/save');
    const saved = await json('GET', '/api/users/demo/saved');
    assert.ok(saved.body.items.some((v: any) => v.id === 3));
    await json('DELETE', '/api/videos/3/save');
  });

  it('saved list is private', async () => {
    const r = await json('GET', '/api/users/dina.bakes/saved');
    assert.equal(r.status, 403);
  });

  it('new comment comes first and bumps comment_count', async () => {
    const before = await json('GET', '/api/videos/2/comments');
    const created = await json('POST', '/api/videos/2/comments', { body: 'тестовый комментарий' });
    assert.equal(created.status, 201);
    const afterList = await json('GET', '/api/videos/2/comments');
    assert.equal(afterList.body.items[0].id, created.body.id);
    assert.equal(afterList.body.total, before.body.total + 1);
    await json('DELETE', `/api/comments/${created.body.id}`);
  });

  it('follow / unfollow', async () => {
    const f = await json('POST', '/api/users/citrus.lab/follow');
    assert.equal(f.body.following, true);
    const p = await json('GET', '/api/users/citrus.lab');
    assert.equal(p.body.isFollowing, true);
    await json('DELETE', '/api/users/citrus.lab/follow');
    const p2 = await json('GET', '/api/users/citrus.lab');
    assert.equal(p2.body.isFollowing, false);
  });

  it('a completed view feeds the interest profile', async () => {
    await json('POST', '/api/videos/8/view', { watchedMs: 14000, completed: true });
    const i = await json('GET', '/api/me/interests');
    const tech = i.body.tags.find((t: any) => t.slug === 'техника');
    assert.ok(tech.completes >= 1);
    assert.equal(i.body.explorationRate, 0.2);
  });

  it('search finds users and captions', async () => {
    const r = await json('GET', `/api/search?q=${encodeURIComponent('кот')}`);
    assert.ok(r.body.videos.some((v: any) => v.author.handle === 'lazy.cats'));
  });

  it('inbox lists notifications for the demo user', async () => {
    // The demo user has more notifications than one page holds, so ask for the
    // largest page the route allows to see every type.
    const r = await json('GET', '/api/inbox?limit=50');
    const types = new Set(r.body.items.map((n: any) => n.type));
    for (const t of ['like', 'comment', 'follow']) assert.ok(types.has(t), `inbox has ${t}`);
  });

  it('signup, login, wrong password, logout', async () => {
    const handle = `t${Date.now().toString(36)}`;
    const su = await json('POST', '/api/auth/signup', { handle, password: 'secret123', displayName: 'Тест' }, {});
    assert.equal(su.status, 201);
    assert.ok(su.body.token.length > 20);
    const dup = await json('POST', '/api/auth/signup', { handle, password: 'secret123' }, {});
    assert.equal(dup.status, 409);
    const bad = await json('POST', '/api/auth/login', { handle, password: 'nope-nope' }, {});
    assert.equal(bad.status, 401);
    const ok = await json('POST', '/api/auth/login', { handle: `@${handle.toUpperCase()}`, password: 'secret123' }, {});
    assert.equal(ok.status, 200);
    const me = await json('GET', '/api/me', undefined, { authorization: `Bearer ${ok.body.token}` });
    assert.equal(me.body.handle, handle);
    const stored = await pool.query('SELECT count(*)::int AS n FROM auth_tokens WHERE token_hash = $1', [ok.body.token]);
    assert.equal(stored.rows[0].n, 0, 'raw token is never stored');
    await json('POST', '/api/auth/logout', undefined, { authorization: `Bearer ${ok.body.token}` });
    const after = await json('GET', '/api/me', undefined, { authorization: `Bearer ${ok.body.token}` });
    assert.equal(after.status, 401);
  });

  it('seeded accounts log in with the dev password', async () => {
    const r = await json('POST', '/api/auth/login', { handle: 'dina.bakes', password: 'loopa-demo' }, {});
    assert.equal(r.status, 200);
  });

  it('two users: a comment from one shows up in the other one\'s inbox', async () => {
    const other = await json('POST', '/api/auth/dev-login', { handle: 'kamila.art' }, {});
    const h = { authorization: `Bearer ${other.body.token}` };
    const before = await json('GET', '/api/inbox/unread');
    const c = await json('POST', '/api/videos/10/comments', { body: 'видно с другого телефона' }, h);
    assert.equal(c.status, 201);
    const unread = await json('GET', '/api/inbox/unread');
    assert.equal(unread.body.count, before.body.count + 1);
    const inbox = await json('GET', '/api/inbox?limit=1');
    assert.equal(inbox.body.items[0].commentBody, 'видно с другого телефона');
    await json('POST', '/api/inbox/read');
    assert.equal((await json('GET', '/api/inbox/unread')).body.count, 0);
  });

  it('repost lands on the reposter profile and notifies the author', async () => {
    const r = await json('POST', '/api/videos/7/repost');
    assert.equal(r.body.reposted, true);
    const tab = await json('GET', '/api/users/demo/reposts');
    assert.ok(tab.body.items.some((v: any) => v.id === 7 && v.repostedByMe));
    const own = await json('POST', '/api/videos/10/repost');
    assert.equal(own.status, 400, 'cannot repost own video');
    await json('DELETE', '/api/videos/7/repost');
  });

  it('hashtag and sound pages', async () => {
    const tag = await json('GET', `/api/hashtags/${encodeURIComponent('танцы')}`);
    assert.equal(tag.status, 200);
    assert.ok(tag.body.items.length >= 2);
    assert.ok(tag.body.items.every((v: any) => v.author.handle === 'aru.moves'));
    const sound = await json('GET', `/api/sounds?name=${encodeURIComponent('оригинальный звук — lazy.cats')}`);
    assert.equal(sound.body.videoCount, 1);
    const s = await json('GET', `/api/search?q=${encodeURIComponent('#еда')}`);
    assert.ok(s.body.hashtags.some((h: any) => h.tag === 'еда'));
  });

  it('followers list is paginated', async () => {
    const p1 = await json('GET', '/api/users/demo/followers?limit=2');
    assert.equal(p1.body.items.length, 2);
    assert.ok(p1.body.nextCursor);
    const p2 = await json('GET', `/api/users/demo/followers?limit=2&cursor=${p1.body.nextCursor}`);
    assert.notEqual(p2.body.items[0].id, p1.body.items[0].id);
  });

  it('share page has Open Graph tags and an app link', async () => {
    const res = await app.inject({ method: 'GET', url: '/v/1' });
    assert.equal(res.statusCode, 200);
    assert.match(res.body, /<meta property="og:image" content="[^"]+01-donuts\.jpg">/);
    assert.match(res.body, /loopa:\/\/video\/1/);
  });

  it('config reports the upload limit', async () => {
    const r = await json('GET', '/api/config', undefined, {});
    assert.equal(r.status, 200);
    assert.equal(r.body.maxUploadMb, config.maxUploadMb);
  });

  it('video upload', async () => {
    const boundary = '----loopavideo';
    const payload = Buffer.concat([
      Buffer.from('--' + boundary + '\r\nContent-Disposition: form-data; name="caption"\r\n\r\nтест #еда\r\n'),
      Buffer.from('--' + boundary + '\r\nContent-Disposition: form-data; name="video"; filename="v.mp4"\r\nContent-Type: video/mp4\r\n\r\nnot really a video, but the server does not transcode\r\n'),
      Buffer.from('\r\n--' + boundary + '--\r\n'),
    ]);
    const res = await app.inject({
      method: 'POST',
      url: '/api/videos',
      payload,
      headers: { ...auth, 'content-type': 'multipart/form-data; boundary=' + boundary },
    });
    assert.equal(res.statusCode, 201);
    const video = res.json();
    assert.match(video.videoUrl, /[.]mp4$/);
    const saved = path.join(privateMediaDir, path.basename(new URL(video.videoUrl).pathname));
    assert.ok(fs.existsSync(saved), 'uploaded file is on disk');
    fs.rmSync(saved, { force: true });
  });

  it('rejects a video over the limit with 413 and leaves no file', async () => {
    const boundary = '----loopabig';
    const before = new Set(fs.readdirSync(privateMediaDir));
    const limit = config.maxUploadMb * 1024 * 1024;
    const payload = Buffer.concat([
      Buffer.from('--' + boundary + '\r\nContent-Disposition: form-data; name="video"; filename="big.mp4"\r\nContent-Type: video/mp4\r\n\r\n\r\n'),
      Buffer.alloc(limit + 1024, 1),
      Buffer.from('\r\n--' + boundary + '--\r\n'),
    ]);
    const res = await app.inject({
      method: 'POST',
      url: '/api/videos',
      payload,
      headers: { ...auth, 'content-type': 'multipart/form-data; boundary=' + boundary },
    });
    assert.equal(res.statusCode, 413);
    assert.match(res.json().error, /larger than [0-9]+ MB/);
    const after = fs.readdirSync(privateMediaDir).filter((f) => !before.has(f));
    assert.deepEqual(after, [], 'no partial file is left behind');
  });

  it('avatar upload', async () => {
    const boundary = '----loopatest';
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    const payload = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="avatar"; filename="a.png"\r\nContent-Type: image/png\r\n\r\n`),
      png,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const res = await app.inject({
      method: 'POST',
      url: '/api/me/avatar',
      payload,
      headers: { ...auth, 'content-type': `multipart/form-data; boundary=${boundary}` },
    });
    assert.equal(res.statusCode, 200);
    assert.match(res.json().avatarUrl, /\/media\/uploads\/avatars\/.+\.png$/);
  });
});

describe('Loopa publishing, playback and conversations', () => {
  interface Account { id: number; handle: string; headers: Record<string, string> }
  let owner: Account;
  let friend: Account;
  let outsider: Account;

  before(async () => {
    const register = async (handle: string): Promise<Account> => {
      const result = await json('POST', '/api/auth/signup', { handle, displayName: handle, password: 'feature-tests-only' }, {});
      assert.equal(result.status, 201, JSON.stringify(result.body));
      return { id: result.body.user.id, handle, headers: { authorization: 'Bearer ' + result.body.token } };
    };
    owner = await register('featureowner');
    friend = await register('featurefriend');
    outsider = await register('featureguest');
  });

  async function uploadVideo(actor: Account, caption: string, options: object = {}, draft = false) {
    const form = new FormData();
    form.set('caption', caption);
    form.set('options', JSON.stringify(options));
    if (draft) form.set('saveAsDraft', 'true');
    form.set('video', new Blob(['test video'], { type: 'video/mp4' }), 'clip.mp4');
    return uploadPart('/api/videos', form, actor);
  }

  async function uploadPart(url: string, form: FormData, actor: Account) {
    const request = new Request('http://local' + url, { method: 'POST', body: form });
    const result = await app.inject({
      method: 'POST', url, payload: Buffer.from(await request.arrayBuffer()),
      headers: { ...actor.headers, 'content-type': request.headers.get('content-type')! },
    });
    return { status: result.statusCode, body: result.json() };
  }

  const as = (actor: Account, method: string, url: string, body?: unknown) => json(method, url, body, actor.headers);

  async function publish(actor: Account, caption: string, options: object = {}) {
    const result = await uploadVideo(actor, caption, options);
    assert.equal(result.status, 201, JSON.stringify(result.body));
    return result.body;
  }

  it('records private watch history, resume position, and creator statistics', async () => {
    const video = await publish(owner, 'History feature fixture');
    const first = await as(friend, 'POST', '/api/videos/' + video.id + '/view', { watchedMs: 2000, positionMs: 2400, completed: true });
    assert.equal(first.status, 200);
    await as(friend, 'POST', '/api/videos/' + video.id + '/view', { watchedMs: 1000, positionMs: 3600 });
    const history = await as(friend, 'GET', '/api/me/history?q=feature');
    assert.equal(history.status, 200);
    assert.equal(history.body.items.length, 1);
    assert.equal(history.body.items[0].id, video.id);
    assert.equal(history.body.items[0].resumePositionMs, 3600);
    assert.equal((await as(outsider, 'GET', '/api/me/history')).body.items.length, 0);
    assert.equal((await json('GET', '/api/me/history', undefined, {})).status, 401);
    const data = await as(owner, 'GET', '/api/me/analytics');
    assert.equal(data.body.days.length, 30);
    assert.equal(data.body.days.at(-1).views, 2);
    assert.equal(data.body.averageWatchMs, 1500);
    assert.equal(data.body.completionRate, 0.5);
  });

  it('keeps drafts and close-friends media out of public routes and serves authorized ranges', async () => {
    const draft = await uploadVideo(owner, 'ReservedPrivateMarker #secretfixture', { visibility: 'close_friends', coauthor: '@incomplete' }, true);
    assert.equal(draft.status, 201, JSON.stringify(draft.body));
    const id = draft.body.id;
    assert.equal(draft.body.isDraft, true);
    const path = new URL(draft.body.videoUrl);
    const signed = path.pathname + path.search;
    assert.equal((await app.inject({ url: signed, headers: { range: 'bytes=0-3' } })).statusCode, 206);
    assert.equal((await app.inject({ url: path.pathname })).statusCode, 404);
    const name = path.pathname.split('/').at(-1);
    assert.equal((await app.inject({ url: '/media/uploads/private/' + name })).statusCode, 404);
    assert.ok([403, 404].includes((await app.inject({ url: '/media/uploads/PRIVATE/' + name })).statusCode));
    assert.equal((await as(outsider, 'GET', '/api/me/drafts/' + id)).status, 404);
    const editing = await as(owner, 'GET', '/api/me/drafts/' + id);
    assert.equal(editing.body.options.coauthor, '@incomplete');
    assert.ok((await as(owner, 'GET', '/api/me/drafts')).body.items.some((v: { id: number }) => v.id === id));
    const published = await as(owner, 'PATCH', '/api/me/drafts/' + id, {
      caption: 'ReservedPrivateMarker #secretfixture',
      options: { visibility: 'close_friends' },
    });
    assert.equal(published.status, 200, JSON.stringify(published.body));
    assert.equal((await as(outsider, 'GET', '/api/videos/' + id)).status, 404);
    assert.equal((await as(outsider, 'GET', '/api/videos/' + id + '/comments')).status, 404);
    assert.equal((await as(outsider, 'POST', '/api/videos/' + id + '/like')).status, 404);
    assert.equal((await as(outsider, 'GET', '/api/search?q=ReservedPrivateMarker')).body.videos.length, 0);
    assert.equal((await as(outsider, 'GET', '/api/search?q=%23secretfixture')).body.hashtags.length, 0);
    assert.equal((await app.inject({ url: '/v/' + id })).statusCode, 404);

    assert.equal((await as(owner, 'PUT', '/api/me/close-friends/' + friend.handle)).status, 200);
    assert.equal((await as(owner, 'GET', '/api/me/close-friends')).body.items[0].handle, friend.handle);
    const allowed = await as(friend, 'GET', '/api/videos/' + id);
    assert.equal(allowed.status, 200);
    const friendLink = new URL(allowed.body.videoUrl);
    assert.equal((await app.inject({ url: friendLink.pathname + friendLink.search })).statusCode, 200);
    assert.equal((await as(friend, 'POST', '/api/videos/' + id + '/share')).status, 400);
    await as(owner, 'DELETE', '/api/me/close-friends/' + friend.handle);
    assert.equal((await app.inject({ url: friendLink.pathname + friendLink.search })).statusCode, 404);

    const discard = await uploadVideo(owner, 'Discard this draft', {}, true);
    assert.equal((await as(owner, 'DELETE', '/api/me/drafts/' + discard.body.id)).status, 200);
    assert.equal((await as(owner, 'GET', '/api/me/drafts/' + discard.body.id)).status, 404);
  });

  it('publishes scheduled videos when due and expires stories with polls', async () => {
    const next = new Date(Date.now() + 3600_000).toISOString();
    const scheduled = await publish(owner, 'Scheduled fixture', { scheduledAt: next });
    assert.equal((await as(owner, 'GET', '/api/videos/' + scheduled.id)).status, 404);
    assert.equal((await app.inject({ url: '/v/' + scheduled.id })).statusCode, 404);
    await pool.query("UPDATE videos SET created_at = now() - interval '1 second' WHERE id = $1", [scheduled.id]);
    assert.equal((await as(friend, 'GET', '/api/videos/' + scheduled.id)).status, 200);

    const story = await publish(owner, 'Poll story', {
      kind: 'story', poll: { question: 'Какой цвет?', options: ['Зелёный', 'Синий'] },
    });
    const first = await as(friend, 'PUT', '/api/videos/' + story.id + '/poll', { slot: 2 });
    assert.equal(first.status, 200);
    assert.equal(first.body.poll.votedSlot, 2);
    assert.equal(first.body.poll.options[1].votes, 1);
    const changed = await as(friend, 'PUT', '/api/videos/' + story.id + '/poll', { slot: 1 });
    assert.equal(changed.body.poll.options[1].votes, 0);
    assert.equal(changed.body.poll.options[0].votes, 1);
    assert.ok((await as(friend, 'GET', '/api/stories')).body.items.some((s: { id: number }) => s.id === story.id));
    await pool.query("UPDATE videos SET created_at = now() - interval '25 hours' WHERE id = $1", [story.id]);
    assert.equal((await as(friend, 'GET', '/api/videos/' + story.id)).status, 404);
  });

  it('builds a two-branch loop and checks reuse permission before saving a duet or a continuation', async () => {
    const root = await publish(owner, 'The box');
    assert.equal((await uploadVideo(friend, 'Draft ignored', { loopParentId: root.id, loopLabel: 'Leave' })).status, 403);
    assert.equal((await uploadVideo(friend, 'Unauthorized duet', { duetSourceId: root.id })).status, 403);
    assert.equal((await as(friend, 'PATCH', '/api/videos/' + root.id + '/options', { allowDuets: true })).status, 404);
    const opts = await as(owner, 'PATCH', '/api/videos/' + root.id + '/options', { allowDuets: true, allowBranches: true });
    assert.deepEqual(opts.body, { allowDuets: true, allowBranches: true });

    const open = await publish(friend, 'Open it', { loopParentId: root.id, loopLabel: 'Открыть коробку' });
    const call = await publish(outsider, 'Call a friend', { loopParentId: root.id, loopLabel: 'Позвать друга' });
    const map = await as(friend, 'GET', '/api/videos/' + open.id + '/loop');
    assert.equal(map.body.rootId, root.id);
    assert.deepEqual(map.body.items.map((b: { id: number }) => b.id), [root.id, open.id, call.id]);
    assert.equal(map.body.items[2].handle, outsider.handle);
    const duet = await publish(friend, 'Duet', { duetSourceId: root.id });
    assert.equal(duet.duet.id, root.id);
    const comment = await as(friend, 'POST', '/api/videos/' + root.id + '/comments', { body: 'Что внутри?' });
    const reply = await publish(owner, 'Video reply', { replyCommentId: comment.body.id, people: ['@' + friend.handle] });
    assert.equal(reply.replyTo.body, 'Что внутри?');
    assert.equal(reply.people[0].handle, friend.handle);
    const quote = await as(friend, 'POST', '/api/videos/' + root.id + '/quote', { caption: 'Мой комментарий' });
    assert.equal(quote.status, 201, JSON.stringify(quote.body));
    assert.equal(quote.body.quoted.id, root.id);
    assert.equal((await app.inject({ url: new URL(quote.body.videoUrl).pathname })).statusCode, 200);
  });

  it('tags people on photos and serves them through the same publication permissions', async () => {
    const form = new FormData();
    form.set('options', JSON.stringify({ people: [friend.handle] }));
    form.set('video', new Blob([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAABUlEQVR42mP8z8DAwMIAAAUAAQpJtyQAAAAASUVORK5CYII=', 'base64')], { type: 'image/png' }), 'frame.png');
    const item = await uploadPart('/api/videos', form, owner);
    assert.equal(item.status, 201, JSON.stringify(item.body));
    assert.equal(item.body.mediaType, 'photo');
    assert.equal(item.body.people[0].handle, friend.handle);
    assert.equal((await app.inject({ url: new URL(item.body.videoUrl).pathname })).headers['content-type'], 'image/png');
    assert.match((await app.inject({ url: '/v/' + item.body.id })).body, /<img /);
  });

  it('lets an invited coauthor add the same post to their profile with shared reactions', async () => {
    const post = await publish(owner, 'Shared fixture', { coauthor: friend.handle });
    const url = '/api/videos/' + post.id + '/collaborator';
    assert.equal((await as(outsider, 'PUT', url)).status, 404);
    const invites = await as(friend, 'GET', '/api/me/collaborations');
    assert.ok(invites.body.items.some((item: { id: number }) => item.id === post.id));
    assert.equal((await as(friend, 'PUT', url)).status, 200);
    await as(outsider, 'POST', '/api/videos/' + post.id + '/like');
    const grid = await as(outsider, 'GET', '/api/users/' + friend.handle + '/videos');
    const item = grid.body.items.find((v: { id: number }) => v.id === post.id);
    assert.equal(item.likeCount, 1);
    assert.equal(item.coauthor.handle, friend.handle);
  });

  it('reveals paired posts atomically after both authors submit and confirm', async () => {
    const created = await as(owner, 'POST', '/api/me/reveal-pairs', { handle: friend.handle, topic: 'Идеальная игра' });
    assert.equal(created.status, 201);
    const pair = created.body.id;
    const conf = '/api/me/reveal-pairs/' + pair + '/confirm';
    assert.equal((await as(owner, 'PUT', conf)).status, 409);
    const left = await publish(owner, '', { revealPairId: pair });
    const right = await publish(friend, 'Second response', { revealPairId: pair });
    assert.equal((await as(owner, 'GET', '/api/videos/' + right.id)).status, 404);
    assert.equal((await as(friend, 'GET', '/api/videos/' + left.id)).status, 404);
    const mine = (await as(friend, 'GET', '/api/me/reveal-pairs')).body.items[0];
    assert.equal(mine.ownVideoId, right.id);
    assert.equal(mine.revealedVideoId, null);
    assert.equal((await as(outsider, 'PUT', conf)).status, 404);
    assert.equal((await as(owner, 'PUT', conf)).body.revealedVideoId, null);
    assert.equal((await as(friend, 'PUT', conf)).body.revealedVideoId, left.id);
    const post = await as(outsider, 'GET', '/api/videos/' + left.id);
    assert.equal(post.body.caption, 'Идеальная игра');
    assert.equal(post.body.paired.id, right.id);
  });

  async function acceptedConversation(): Promise<number> {
    const opened = await as(owner, 'POST', '/api/conversations', { recipientId: friend.id });
    assert.equal(opened.status, 200, JSON.stringify(opened.body));
    if (opened.body.status === 'pending') {
      const ready = await as(friend, 'POST', '/api/conversations/' + opened.body.id + '/respond', { accept: true });
      assert.equal(ready.body.status, 'accepted');
    }
    return opened.body.id;
  }

  it('restricts chat and lets only the host change shared playback', async () => {
    const opened = await as(owner, 'POST', '/api/conversations', { recipientId: friend.id });
    assert.equal(opened.body.status, 'pending');
    assert.equal((await as(owner, 'PUT', '/api/conversations/' + opened.body.id + '/watch', { videoId: 1 })).status, 403);
    const id = await acceptedConversation();
    const chat = '/api/conversations/' + id;
    const reopened = await as(friend, 'POST', '/api/conversations', { recipientId: owner.id });
    assert.equal(reopened.body.id, id);
    assert.equal((await as(outsider, 'GET', chat)).status, 404);
    assert.equal((await as(owner, 'POST', chat + '/messages', { body: 'Смотрим вместе', clientId: 'feature-test-text-1' })).status, 201);
    assert.equal((await as(friend, 'GET', chat + '?q=вместе')).body.items.length, 1);
    const started = await as(owner, 'PUT', chat + '/watch', { videoId: 1 });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    assert.equal((await as(friend, 'PATCH', chat + '/watch', { positionMs: 3000, playing: true })).status, 403);
    assert.equal((await as(owner, 'PATCH', chat + '/watch', { positionMs: 3000, playing: true })).status, 200);
    const synced = await as(friend, 'GET', chat + '/watch');
    assert.equal(synced.body.room.positionMs, 3000);
    assert.equal(synced.body.room.playing, true);
    assert.equal((await as(friend, 'DELETE', chat + '/watch')).body.room, null);
  });

  it('persists and searches a voice transcript and limits access to timed reactions', async (t) => {
    const id = await acceptedConversation();
    const voice = new FormData();
    voice.set('audio', new Blob(['sample'], { type: 'audio/wav' }), 'sound.wav');
    const chat = '/api/conversations/' + id;
    voice.set('clientId', 'feature-test-voice-1');
    const sent = await uploadPart(chat + '/voice', voice, owner);
    assert.equal(sent.status, 201, JSON.stringify(sent.body));
    const repeated = await uploadPart(chat + '/voice', voice, owner);
    assert.equal(repeated.status, 200);
    assert.equal(repeated.body.id, sent.body.id);
    const uri = new URL(sent.body.audioUrl);
    assert.equal((await app.inject({ url: uri.pathname })).statusCode, 404);
    assert.equal((await app.inject({ url: uri.pathname + uri.search })).statusCode, 200);
    const transcriptUrl = chat + '/messages/' + sent.body.id + '/transcript';
    assert.equal((await as(outsider, 'POST', transcriptUrl)).status, 404);

    const originalKey = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = 'unit-test-key';
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      assert.equal(url, 'https://api.openai.com/v1/audio/transcriptions');
      assert.equal(init.method, 'POST');
      return Response.json({ text: 'Встречаемся утром' });
    });
    try {
      const result = await as(friend, 'POST', transcriptUrl);
      assert.equal(result.status, 200, JSON.stringify(result.body));
      assert.equal(result.body.transcript, 'Встречаемся утром');
      assert.equal((await as(owner, 'GET', chat + '?q=утром')).body.items[0].id, sent.body.id);
    } finally {
      if (originalKey === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = originalKey;
    }

    await as(owner, 'PUT', '/api/me/close-friends/' + friend.handle);
    const url = '/api/videos/1/reactions';
    assert.equal((await as(owner, 'POST', url, { positionMs: 2000, kind: 'sticker', body: '🔥' })).status, 201);
    assert.equal((await as(friend, 'GET', url)).body.items[0].positionMs, 2000);
    assert.equal((await as(outsider, 'GET', url)).body.items.length, 0);
    voice.set('positionMs', '4000');
    assert.equal((await uploadPart(url, voice, owner)).status, 201);
    const audio = (await as(friend, 'GET', url)).body.items[1];
    const reactionLink = new URL(audio.audioUrl);
    assert.equal((await app.inject({ url: reactionLink.pathname + reactionLink.search })).statusCode, 200);
    await as(owner, 'DELETE', '/api/me/close-friends/' + friend.handle);
    assert.equal((await as(friend, 'GET', url)).body.items.length, 0);
    assert.equal((await app.inject({ url: reactionLink.pathname + reactionLink.search })).statusCode, 404);
  });
});

