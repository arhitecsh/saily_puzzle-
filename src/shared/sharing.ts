import type { CreatedInvite } from './daily.ts';

export interface InviteLinks {
  url: string;
  startappUrl: string;
  startappParam: string;
  telegramStartappUrl: string | null;
}

export function buildInviteLinks(options: {
  origin: string;
  token: string;
  botUsername?: string;
}): InviteLinks {
  const baseOrigin = options.origin.replace(/\/+$/, '');
  const encoded = encodeURIComponent(options.token);
  const url = `${baseOrigin}/?invite=${encoded}`;
  const cleanBot = options.botUsername?.trim().replace(/^@/, '');
  const telegramStartappUrl = cleanBot ? `https://t.me/${cleanBot}?startapp=${encoded}` : null;
  return {
    url,
    startappUrl: telegramStartappUrl ?? url,
    startappParam: options.token,
    telegramStartappUrl,
  };
}

export type ShareOutcome =
  | { mode: 'telegram'; url: string }
  | { mode: 'copied'; url: string }
  | { mode: 'manual'; url: string };

type TelegramShareWindow = {
  Telegram?: { WebApp?: { shareMessage?: (id: string, cb?: (sent: boolean) => void) => void } };
};
type ClipboardNav = {
  clipboard?: { writeText?: (text: string) => Promise<void> };
};

export async function shareInviteLink(
  invite: Pick<CreatedInvite, 'url' | 'preparedInlineMessageId'>,
  win: TelegramShareWindow | object | undefined,
  nav: ClipboardNav | object | undefined,
): Promise<ShareOutcome> {
  const shareMessage = (win as TelegramShareWindow | undefined)?.Telegram?.WebApp?.shareMessage;
  if (typeof shareMessage === 'function' && invite.preparedInlineMessageId) {
    try {
      const sent = await new Promise<boolean>(resolve => {
        try {
          shareMessage(invite.preparedInlineMessageId!, result => resolve(Boolean(result)));
        } catch {
          resolve(false);
        }
      });
      if (sent) return { mode: 'telegram', url: invite.url };
    } catch {
      // Fall back to clipboard copy below.
    }
  }
  const clipboard = (nav as ClipboardNav | undefined)?.clipboard;
  const writeText = clipboard?.writeText;
  if (typeof writeText === 'function' && clipboard) {
    try {
      await writeText.call(clipboard, invite.url);
      return { mode: 'copied', url: invite.url };
    } catch {
      return { mode: 'manual', url: invite.url };
    }
  }
  return { mode: 'manual', url: invite.url };
}
