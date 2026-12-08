import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createGameServer } from '../src/server/app';
import { BASE_TIME, signedInitData, TEST_BOT_TOKEN } from './fixtures/telegram';

interface CapturedCall {
  url: string;
  body: Record<string, unknown>;
}

const origin = 'https://game.test';
const webhookSecret = 'tg-webhook-secret-123';
let calls: CapturedCall[] = [];
let nextPreparedId: string | null = 'prep_msg_001';
let failTelegramApi = false;
let server: Awaited<ReturnType<typeof createGameServer>>;

const mockFetch: typeof fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
  calls.push({ url, body });

  if (failTelegramApi) {
    return new Response(JSON.stringify({ ok: false, description: 'Upstream error' }), { status: 502 });
  }

  if (url.endsWith('/savePreparedInlineMessage')) {
    return new Response(JSON.stringify({ ok: true, result: { id: nextPreparedId } }), { status: 200 });
  }

  return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200 });
};

beforeAll(async () => {
  server = await createGameServer({
    botToken: TEST_BOT_TOKEN,
    botUsername: 'puzzles_daily_bot',
    webhookSecret,
    supportContact: '@dpl_support',
    telegramFetch: mockFetch,
    origin,
    demoEnabled: true,
    dataDir: 'memory://',
    now: () => BASE_TIME,
  });
}, 30000);

afterAll(async () => {
  await server.close();
});

beforeEach(() => {
  calls = [];
  nextPreparedId = 'prep_msg_001';
  failTelegramApi = false;
});

describe('telegram bot webhook and prepared inline messages', () => {
  it('enforces webhook secret without requiring Origin and handles private bot commands', async () => {
    // Missing or invalid secret -> 401
    expect((await server.app.inject({
      method: 'POST',
      url: '/api/telegram/webhook',
      payload: { update_id: 1, message: { chat: { id: 42, type: 'private' }, text: '/start' } },
    })).statusCode).toBe(401);

    expect((await server.app.inject({
      method: 'POST',
      url: '/api/telegram/webhook',
      headers: { 'x-telegram-bot-api-secret-token': 'wrong' },
      payload: { update_id: 1, message: { chat: { id: 42, type: 'private' }, text: '/start' } },
    })).statusCode).toBe(401);

    const secretHeader = { 'x-telegram-bot-api-secret-token': webhookSecret };

    // /start without payload
    const startRes = await server.app.inject({
      method: 'POST',
      url: '/api/telegram/webhook',
      headers: secretHeader,
      payload: { update_id: 2, message: { chat: { id: 42, type: 'private' }, text: '/start' } },
    });
    expect(startRes.statusCode).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain('/sendMessage');
    expect(calls[0].body.chat_id).toBe(42);
    expect(String(calls[0].body.text)).toContain('Погаси поле');
    expect(JSON.stringify(calls[0].body.reply_markup)).toContain('https://game.test/');

    // /start with invite token
    await server.app.inject({
      method: 'POST',
      url: '/api/telegram/webhook',
      headers: secretHeader,
      payload: { update_id: 3, message: { chat: { id: 42, type: 'private' }, text: '/start tok_abc' } },
    });
    expect(calls).toHaveLength(2);
    expect(String(calls[1].body.text)).toContain('вызов');
    expect(JSON.stringify(calls[1].body.reply_markup)).toContain('https://game.test/?invite=tok_abc');

    // /help, /paysupport, /reminders
    for (const cmd of ['/help', '/paysupport', '/reminders']) {
      await server.app.inject({
        method: 'POST',
        url: '/api/telegram/webhook',
        headers: secretHeader,
        payload: { update_id: 4, message: { chat: { id: 42, type: 'private' }, text: `${cmd}@puzzles_daily_bot` } },
      });
    }
    expect(calls).toHaveLength(5);
    expect(String(calls[2].body.text)).toContain('Правила');
    expect(String(calls[3].body.text)).toContain('@dpl_support');
    expect(String(calls[3].body.text)).toContain('Charge ID');
    expect(String(calls[4].body.text)).toContain('Напоминания');

    // Group chats are ignored
    await server.app.inject({
      method: 'POST',
      url: '/api/telegram/webhook',
      headers: secretHeader,
      payload: { update_id: 5, message: { chat: { id: -100123, type: 'supergroup' }, text: '/start' } },
    });
    expect(calls).toHaveLength(5);
  });

  it('prepares inline message for Telegram users on invite creation and falls back cleanly on API failure', async () => {
    const auth = await server.app.inject({
      method: 'POST',
      url: '/api/session',
      headers: { origin },
      payload: { initData: signedInitData(777, BASE_TIME) },
    });
    expect(auth.statusCode).toBe(200);
    const headers = {
      origin,
      cookie: `dpl_session=${auth.cookies.find(c => c.name === 'dpl_session')!.value}`,
      'x-csrf-token': auth.json().csrfToken as string,
    };
    const today = (await server.app.inject({ url: '/api/today', headers })).json();

    const inv = await server.app.inject({
      method: 'POST',
      url: '/api/invites',
      headers,
      payload: { puzzleId: today.puzzleId },
    });
    expect(inv.statusCode).toBe(200);
    expect(inv.json().preparedInlineMessageId).toBe('prep_msg_001');
    expect(inv.json().telegramStartappUrl).toContain('https://t.me/puzzles_daily_bot?startapp=');
    expect(calls.some(c => c.url.endsWith('/savePreparedInlineMessage'))).toBe(true);

    // Fallback when Telegram Bot API fails
    failTelegramApi = true;
    const invFallback = await server.app.inject({
      method: 'POST',
      url: '/api/invites',
      headers,
      payload: { puzzleId: today.puzzleId },
    });
    expect(invFallback.statusCode).toBe(200);
    expect(invFallback.json().preparedInlineMessageId).toBeNull();

    // Demo user does not call savePreparedInlineMessage
    calls = [];
    failTelegramApi = false;
    const demo = await server.app.inject({ method: 'POST', url: '/api/session/demo', headers: { origin }, payload: {} });
    const demoHeaders = {
      origin,
      cookie: `dpl_session=${demo.cookies.find(c => c.name === 'dpl_session')!.value}`,
      'x-csrf-token': demo.json().csrfToken as string,
    };
    const demoInv = await server.app.inject({
      method: 'POST',
      url: '/api/invites',
      headers: demoHeaders,
      payload: { puzzleId: today.puzzleId },
    });
    expect(demoInv.statusCode).toBe(200);
    expect(demoInv.json().preparedInlineMessageId).toBeNull();
    expect(calls).toHaveLength(0);
  });
});
