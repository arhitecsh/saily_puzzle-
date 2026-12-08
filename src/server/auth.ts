import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export const SESSION_TTL = 24 * 60 * 60 * 1000;
export function digest(value: string) { return createHash('sha256').update(value).digest('hex'); }
export function csrfFor(token: string) { return createHmac('sha256', token).update('dpl-csrf-v1').digest('base64url'); }
export function equalSecret(a: string, b: string) {
  const first = Buffer.from(a);const second = Buffer.from(b);
  return first.length === second.length && timingSafeEqual(first, second);
}

export function validateInitData(raw: string, token: string, now: number, maxAgeSeconds = 3600): {id: number; firstName: string} {
  const invalid = () => { throw new Error('Invalid initData'); };
  if (!raw || raw.length > 16384 || !token) return invalid();
  const fields = new URLSearchParams(raw);
  const names = [...fields.keys()];
  if (new Set(names).size !== names.length) return invalid();
  const hash = fields.get('hash') ?? '';
  if (!/^[a-f0-9]{64}$/i.test(hash)) return invalid();
  const message = [...fields.entries()].filter(([name]) => name !== 'hash')
    .sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0).map(([name,value]) => `${name}=${value}`).join('\n');
  const key = createHmac('sha256', 'WebAppData').update(token).digest();
  const expected = createHmac('sha256', key).update(message).digest();
  if (!timingSafeEqual(expected, Buffer.from(hash, 'hex'))) return invalid();
  const date = fields.get('auth_date') ?? '';
  if (!/^\d+$/.test(date)) return invalid();
  const age = now / 1000 - Number(date);
  if (age < -30 || age > maxAgeSeconds) return invalid();
  let user: unknown;
  try { user = JSON.parse(fields.get('user') ?? 'null'); } catch { return invalid(); }
  if (!user || typeof user !== 'object' || !('id' in user) || !('first_name' in user)
    || !Number.isSafeInteger(user.id) || Number(user.id) <= 0
    || typeof user.first_name !== 'string' || user.first_name.length > 128) return invalid();
  return {id: Number(user.id), firstName: user.first_name};
}
