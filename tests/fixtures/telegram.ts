import { createHmac } from 'node:crypto';

export const TEST_BOT_TOKEN = '123456789:only-a-local-test-fixture';
export const BASE_TIME = Date.parse('2026-12-07T09:00:00Z');

export function signedInitData(id = 123, at = BASE_TIME, token = TEST_BOT_TOKEN) {
  const fields: Record<string, string> = {
    auth_date: String(Math.floor(at / 1000)),
    query_id: `fixture-${id}`,
    user: JSON.stringify({id, first_name: 'Тест', username: `test_${id}`}),
  };
  const message = Object.keys(fields).sort().map(key => `${key}=${fields[key]}`).join('\n');
  const key = createHmac('sha256', 'WebAppData').update(token).digest();
  const hash = createHmac('sha256', key).update(message).digest('hex');
  return new URLSearchParams({...fields, hash}).toString();
}
