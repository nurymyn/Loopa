
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { config } from '../config.js';
import { mediaUrl } from './urls.js';

const key = process.env.MEDIA_SIGNING_KEY || randomBytes(32);
const mediaLifetimeMs = 4 * 60 * 60 * 1000;

export const privateMediaDir = path.join(config.uploadDir, 'private');
export type MediaScope = 'videos' | 'messages' | 'reactions';

function signature(scope: MediaScope, id: number, name: string, viewer: number, expires: number): string {
  return createHmac('sha256', key).update(JSON.stringify([scope, id, name, viewer, expires])).digest('hex');
}

export function resourceMediaUrl(base: string, rel: string | null, id: number, viewer: number | null, scope: MediaScope = 'videos'): string | null {
  if (!rel?.startsWith('private/')) return mediaUrl(base, rel);
  const name = rel.slice('private/'.length);
  const url = base + '/media/' + scope + '/' + id + '/' + encodeURIComponent(name);
  if (viewer === null) return url;
  const expires = Date.now() + mediaLifetimeMs;
  return url + '?uid=' + viewer + '&exp=' + expires + '&sig=' + signature(scope, id, name, viewer, expires);
}

export function mediaViewer(scope: MediaScope, id: number, name: string, query: { uid?: string; exp?: string; sig?: string }): number | null {
  const uid = Number(query.uid);
  const exp = Number(query.exp);
  if (!Number.isSafeInteger(uid) || uid <= 0 || !Number.isSafeInteger(exp) || exp < Date.now()
    || typeof query.sig !== 'string' || !/^[0-9a-f]{64}$/.test(query.sig)) return null;
  return timingSafeEqual(Buffer.from(query.sig, 'hex'), Buffer.from(signature(scope, id, name, uid, exp), 'hex')) ? uid : null;
}
