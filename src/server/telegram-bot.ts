import { buildInviteLinks } from '../shared/sharing.ts';

export interface TelegramUpdate {
  update_id?: number;
  message?: {
    message_id?: number;
    chat?: { id?: number; type?: string };
    from?: { id?: number; first_name?: string };
    text?: string;
  };
}

export interface TelegramBotClient {
  handleUpdate(update: TelegramUpdate): Promise<{ handled: boolean; command?: string }>;
  prepareChallengeMessage(params: {
    telegramUserId: number;
    token: string;
    dayKey: string;
    leagueName?: string | null;
    moves?: number | null;
    points?: number | null;
  }): Promise<string | null>;
}

export interface TelegramBotOptions {
  botToken?: string;
  botUsername?: string;
  origin: string;
  supportContact?: string;
  fetchImpl?: typeof fetch;
}

export function createTelegramBotClient(options: TelegramBotOptions): TelegramBotClient {
  const fetchFn = options.fetchImpl ?? fetch;
  const webAppOrigin = options.origin.replace(/\/+$/, '');
  const isHttps = webAppOrigin.startsWith('https://');
  const support = options.supportContact?.trim();

  async function callBotApi<T>(method: string, body: Record<string, unknown>): Promise<T | null> {
    if (!options.botToken) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    try {
      const response = await fetchFn(`https://api.telegram.org/bot${options.botToken}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!response.ok) return null;
      const data = (await response.json()) as { ok?: boolean; result?: T };
      return data.ok ? (data.result ?? null) : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  function webAppButton(text: string, path: string) {
    if (!isHttps) return undefined;
    return {
      inline_keyboard: [[{ text, web_app: { url: `${webAppOrigin}${path}` } }]],
    };
  }

  return {
    async handleUpdate(update: TelegramUpdate) {
      const msg = update.message;
      if (!msg || msg.chat?.type !== 'private' || typeof msg.chat.id !== 'number' || typeof msg.text !== 'string') {
        return { handled: false };
      }

      const rawText = msg.text.trim();
      if (!rawText.startsWith('/')) return { handled: false };

      const [rawCmd, ...rest] = rawText.split(/\s+/);
      const command = rawCmd.split('@')[0].toLowerCase();
      const arg = rest.join(' ').trim();
      const chatId = msg.chat.id;

      if (command === '/start') {
        if (arg) {
          const replyMarkup = webAppButton('Принять вызов', `/?invite=${encodeURIComponent(arg)}`);
          await callBotApi('sendMessage', {
            chat_id: chatId,
            text: [
              'Тебе бросили вызов в «Погаси поле»!',
              '',
              'Открой игру, чтобы увидеть результат друга и попробовать пройти сегодняшнюю задачу 4×4 за меньшее число ходов.',
              ...(replyMarkup ? [] : ['', `Ссылка для локальной проверки: ${webAppOrigin}/?invite=${encodeURIComponent(arg)}`]),
            ].join('\n'),
            ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
          });
          return { handled: true, command: '/start' };
        }

        const replyMarkup = webAppButton('Играть', '/');
        await callBotApi('sendMessage', {
          chat_id: chatId,
          text: [
            'Привет! Это «Погаси поле» — ежедневная головоломка 4×4.',
            '',
            'Каждый день в 00:00 МСК выходит одна общая задача. Нажми на клетку — переключится она сама и её соседи по вертикали и горизонтали.',
            '',
            'У тебя 1 зачётная попытка в день. Заходи решать и соревнуйся с друзьями в недельной лиге.',
          ].join('\n'),
          ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
        });
        return { handled: true, command: '/start' };
      }

      if (command === '/help') {
        const replyMarkup = webAppButton('Открыть игру', '/');
        await callBotApi('sendMessage', {
          chat_id: chatId,
          text: [
            'Правила «Погаси поле»',
            '',
            '1. Поле 4×4. Нажатие переключает клетку и её соседей сверху, снизу, слева и справа.',
            '2. Зачёт дня: 1 попытка в сутки (00:00–23:59 МСК), максимум 50 ходов. Прогресс сохраняется.',
            '3. Очки: 100 − 5 × (твои ходы − оптимум), но не ниже 0.',
            '4. Серия: растёт за каждый решённый день подряд.',
            '5. Лига друзей: общий зачёт недели (Пн–Вс, до 50 участников).',
            '6. Тренировка: 3 бесплатные задачи в день вне зачёта.',
          ].join('\n'),
          ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
        });
        return { handled: true, command: '/help' };
      }

      if (command === '/paysupport') {
        await callBotApi('sendMessage', {
          chat_id: chatId,
          text: [
            'Поддержка по покупкам за Telegram Stars',
            '',
            'Доступные товары в игре: «Тренировка PRO» (99 Stars) и «Тема Neon» (49 Stars).',
            '1. Если звёзды списались, но доступ не открылся — перезапусти мини-приложение.',
            `2. Если доступ не появился или нужен возврат, напиши в поддержку${support ? `: ${support}` : ''}.`,
            'В обращении укажи свой Telegram ID и идентификатор транзакции (Charge ID) из чека.',
          ].join('\n'),
        });
        return { handled: true, command: '/paysupport' };
      }

      if (command === '/reminders') {
        await callBotApi('sendMessage', {
          chat_id: chatId,
          text: 'Напоминания о задаче дня приходят не чаще одного раза в сутки и только если ты ещё не сыграл сегодня. Управлять разрешением можно в настройках профиля бота.',
        });
        return { handled: true, command: '/reminders' };
      }

      return { handled: false };
    },

    async prepareChallengeMessage(params) {
      if (!options.botToken) return null;
      const links = buildInviteLinks({
        origin: webAppOrigin,
        token: params.token,
        botUsername: options.botUsername,
      });
      const buttonUrl = links.telegramStartappUrl ?? (isHttps ? links.url : null);
      if (!buttonUrl) return null;

      const text = params.moves !== null && params.moves !== undefined
        ? `Я погасил поле за ${params.moves} ход. (${params.points ?? 0} очк.) в задаче ${params.dayKey}. Решишь короче?`
        : params.leagueName
          ? `Заходи в нашу лигу «${params.leagueName}» в «Погаси поле» — решаем задачу дня ${params.dayKey} и считаем очки за неделю.`
          : `Попробуй решить сегодняшнюю задачу «Погаси поле» (${params.dayKey})!`;

      const result = await callBotApi<{ id?: string }>('savePreparedInlineMessage', {
        user_id: params.telegramUserId,
        result: {
          type: 'article',
          id: params.token,
          title: params.leagueName ? `Лига «${params.leagueName}»` : 'Погаси поле — вызов',
          description: `Задача ${params.dayKey}`,
          input_message_content: {
            message_text: text,
          },
          reply_markup: {
            inline_keyboard: [[{ text: params.leagueName ? 'Вступить и сыграть' : 'Принять вызов', url: buttonUrl }]],
          },
        },
        allow_user_chats: true,
        allow_group_chats: true,
      });

      return typeof result?.id === 'string' && result.id.length > 0 ? result.id : null;
    },
  };
}
