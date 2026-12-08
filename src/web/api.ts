import type { DailyAttempt } from '../shared/daily';

export class ApiError extends Error {
  status: number;
  code: string;
  attempt?: DailyAttempt;
  constructor(status: number, code: string, message: string, attempt?: DailyAttempt) {
    super(message); this.status = status; this.code = code; this.attempt = attempt;
  }
}

export async function api<T>(path: string, body?: unknown, csrfToken?: string): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(`/api${path}`, {
      method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', signal: controller.signal,
      headers: body === undefined ? undefined : {'Content-Type': 'application/json', ...(csrfToken ? {'X-CSRF-Token': csrfToken} : {})},
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const value = await response.json();
    if (!response.ok) throw new ApiError(response.status, value.error?.code ?? 'SERVER_ERROR', value.error?.message ?? 'Сервис временно недоступен.', value.attempt);
    return value as T;
  } finally { clearTimeout(timeout); }
}

export function telegramInitData(): string {
  const launch = window as Window & {Telegram?: {WebApp?: {initData?: string}}};
  return launch.Telegram?.WebApp?.initData || new URLSearchParams(location.hash.slice(1)).get('tgWebAppData') || '';
}
