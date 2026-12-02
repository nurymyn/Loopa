import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { pool } from '../src/db.js';

let app: FastifyInstance;
const accounts: number[] = [];

interface Account {
  id: number;
  handle: string;
  headers: { authorization: string };
}

interface Conversation {
  id: number;
  person: { id: number };
  status: 'pending' | 'accepted' | 'declined';
  requestedByMe: boolean;
  unreadCount: number;
}

interface Message {
  id: number;
  senderId: number;
  body: string;
}

const root = '/api/conversations';

before(async () => {
  app = await buildApp({ logger: false });
});

after(async () => {
  await app?.close();
  try {
    await pool.query('DELETE FROM users WHERE id = ANY($1::bigint[])', [accounts]);
  } finally {
    await pool.end();
  }
});

async function call<T = unknown>(
  method: 'GET' | 'POST',
  url: string,
  actor?: Account,
  payload?: object,
) {
  const result = await app.inject({ method, url, headers: actor?.headers, payload });
  return { status: result.statusCode, body: result.json() as T };
}

async function account(): Promise<Account> {
  const handle = 'chat.' + randomUUID().slice(0, 12).replaceAll('-', '');
  const response = await call<{ user: { id: number }; token: string }>(
    'POST', '/api/auth/signup', undefined, { handle, password: 'loopa-test' },
  );
  assert.equal(response.status, 201);
  const id = response.body.user.id;
  accounts.push(id);
  return { id, handle, headers: { authorization: 'Bearer ' + response.body.token } };
}

async function open(actor: Account, recipient: Account) {
  const response = await call<Conversation>('POST', root, actor, { recipientId: recipient.id });
  assert.equal(response.status, 200);
  return response.body;
}

async function send(actor: Account, id: number, body: string, clientId = randomUUID()) {
  return call<Message>('POST', root + '/' + id + '/messages', actor, { body, clientId });
}

async function unread(actor: Account) {
  const result = await call<{ messages: number; requests: number }>('GET', root + '/unread', actor);
  assert.equal(result.status, 200);
  return result.body;
}

describe('Direct messages', () => {
  it('requires sign-in for the chat list and rejects a self conversation', async () => {
    assert.equal((await call('GET', root)).status, 401);
    const person = await account();
    assert.equal((await call('POST', root, person, { recipientId: person.id })).status, 400);
  });

  it('keeps normal accounts out of the demo sign-in flow', async () => {
    const person = await account();
    assert.equal((await call('POST', '/api/auth/dev-login', undefined, { handle: person.handle })).status, 404);
    const search = await call<{ users: { id: number }[]; videos: unknown[] }>(
      'GET', '/api/search?scope=people&q=' + person.handle, person,
    );
    assert.equal(search.status, 200);
    assert.deepEqual(search.body.users.map((user) => user.id), [person.id]);
    assert.deepEqual(search.body.videos, []);
  });

  it('requires the recipient to approve a request before either user can send a message', async () => {
    const [sender, recipient, outsider] = await Promise.all([account(), account(), account()]);
    const conversation = await open(sender, recipient);
    const url = root + '/' + conversation.id;
    assert.equal(conversation.status, 'pending');
    assert.equal(conversation.person.id, recipient.id);
    assert.equal(conversation.requestedByMe, true);
    assert.equal((await open(recipient, sender)).id, conversation.id, 'one conversation per pair');
    assert.equal((await send(sender, conversation.id, 'Привет')).status, 403);
    assert.equal((await send(recipient, conversation.id, 'Привет')).status, 403);
    assert.equal((await call('GET', url, outsider)).status, 404);
    assert.equal((await send(outsider, conversation.id, 'Привет')).status, 404);
    assert.equal((await call('POST', url + '/respond', sender, { accept: true })).status, 403);
    assert.equal((await call('POST', url + '/respond', outsider, { accept: true })).status, 404);

    const requests = await call<{ items: Conversation[] }>('GET', root + '?box=requests', recipient);
    assert.equal(requests.status, 200);
    assert.deepEqual(requests.body.items.map((item) => item.id), [conversation.id]);
    assert.equal(requests.body.items[0].requestedByMe, false);
    assert.deepEqual(await unread(sender), { messages: 0, requests: 0 });
    assert.deepEqual(await unread(recipient), { messages: 0, requests: 1 });

    const accepted = await call<Conversation>('POST', url + '/respond', recipient, { accept: true });
    assert.equal(accepted.status, 200);
    assert.equal(accepted.body.status, 'accepted');
    assert.deepEqual(await unread(recipient), { messages: 0, requests: 0 });
    const sent = await send(sender, conversation.id, '  Готово!  ');
    assert.equal(sent.status, 201);
    assert.equal(sent.body.body, 'Готово!');
    assert.deepEqual(await unread(recipient), { messages: 1, requests: 0 });
    const chats = await call<{ items: Conversation[] }>('GET', root + '?box=chats', recipient);
    assert.deepEqual(chats.body.items.map((item) => [item.id, item.unreadCount]), [[conversation.id, 1]]);
  });

  it('does not create a duplicate request after a decline', async () => {
    const [sender, recipient] = await Promise.all([account(), account()]);
    const { id } = await open(sender, recipient);
    const url = root + '/' + id;
    const response = await call<Conversation>('POST', url + '/respond', recipient, { accept: false });
    assert.equal(response.status, 200);
    assert.equal(response.body.status, 'declined');
    assert.equal((await open(sender, recipient)).status, 'declined');
    assert.equal((await send(sender, id, 'Привет')).status, 403);
    assert.deepEqual(await unread(recipient), { messages: 0, requests: 0 });
  });

  it('starts immediately for mutual followers and preserves delivery order and unread state', async () => {
    const [sender, recipient, outsider] = await Promise.all([account(), account(), account()]);
    assert.equal((await call('POST', '/api/users/' + recipient.handle + '/follow', sender)).status, 200);
    assert.equal((await call('POST', '/api/users/' + sender.handle + '/follow', recipient)).status, 200);

    const conversations = await Promise.all([open(sender, recipient), open(recipient, sender)]);
    const { id, status } = conversations[0];
    assert.equal(status, 'accepted');
    assert.equal(conversations[1].id, id);
    const url = root + '/' + id;
    assert.equal((await send(sender, id, '  ')).status, 400);
    assert.equal((await send(sender, id, 'a'.repeat(2001))).status, 400);

    const clientId = randomUUID();
    const first = await send(sender, id, 'Первая', clientId);
    assert.equal(first.status, 201);
    const retry = await send(sender, id, 'Первая', clientId);
    assert.equal(retry.status, 200);
    assert.equal(retry.body.id, first.body.id);
    assert.equal((await send(sender, id, 'Другая', clientId)).status, 409);
    const second = await send(sender, id, 'Вторая');
    assert.equal(second.status, 201);
    assert.deepEqual(await unread(recipient), { messages: 2, requests: 0 });

    const latest = await call<{ items: Message[]; nextCursor: string | null }>('GET', url + '?limit=1', recipient);
    assert.equal(latest.status, 200);
    assert.deepEqual(latest.body.items.map((item) => item.id), [second.body.id]);
    assert.ok(latest.body.nextCursor);
    const older = await call<{ items: Message[] }>(
      'GET', url + '?cursor=' + encodeURIComponent(latest.body.nextCursor), recipient,
    );
    assert.deepEqual(older.body.items.map((item) => item.id), [first.body.id]);
    const fresh = await call<{ items: Message[] }>('GET', url + '?after=' + first.body.id, recipient);
    assert.deepEqual(fresh.body.items.map((item) => item.id), [second.body.id]);

    assert.equal((await call('POST', url + '/read', outsider, { throughId: second.body.id })).status, 404);
    assert.equal((await call('POST', url + '/read', recipient, { throughId: first.body.id })).status, 200);
    assert.deepEqual(await unread(recipient), { messages: 1, requests: 0 });
    const reply = await send(recipient, id, 'Ответ');
    assert.equal(reply.status, 201);
    assert.equal(reply.body.senderId, recipient.id);
    assert.deepEqual(await unread(sender), { messages: 1, requests: 0 });
    assert.equal((await call('POST', url + '/read', recipient, { throughId: second.body.id })).status, 200);
    assert.deepEqual(await unread(recipient), { messages: 0, requests: 0 });
  });
});
