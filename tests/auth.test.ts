import { describe, expect, it } from 'vitest';
import { validateInitData } from '../src/server/auth';
import { BASE_TIME, signedInitData, TEST_BOT_TOKEN } from './fixtures/telegram';

describe('Telegram initData verification', () => {
  it('accepts a signed Telegram identity', () => {
    expect(validateInitData(signedInitData(123), TEST_BOT_TOKEN, BASE_TIME)).toEqual({id: 123, firstName: 'Тест'});
  });
  it('rejects user tampering, malformed hashes and another bot token', () => {
    const data = signedInitData();
    const edited = new URLSearchParams(data);
    edited.set('user', JSON.stringify({id: 999, first_name: 'attacker'}));
    expect(() => validateInitData(edited.toString(), TEST_BOT_TOKEN, BASE_TIME)).toThrow();
    edited.set('hash', 'abc');
    expect(() => validateInitData(edited.toString(), TEST_BOT_TOKEN, BASE_TIME)).toThrow();
    expect(() => validateInitData(data, 'wrong-bot', BASE_TIME)).toThrow();
  });
  it('rejects stale, future and duplicated authentication fields', () => {
    expect(() => validateInitData(signedInitData(1, BASE_TIME - 3601000), TEST_BOT_TOKEN, BASE_TIME)).toThrow();
    expect(() => validateInitData(signedInitData(1, BASE_TIME + 60000), TEST_BOT_TOKEN, BASE_TIME)).toThrow();
    expect(() => validateInitData(signedInitData() + '&auth_date=1', TEST_BOT_TOKEN, BASE_TIME)).toThrow();
  });
});
