import { useEffect, useRef, useState } from 'react';
import type {
  CreatedInvite,
  DailyAttempt,
  InviteContext,
  MyLeagueResponse,
  SignedIn,
  Today,
} from '../../shared/daily';
import { shareInviteLink } from '../../shared/sharing';
import { api, ApiError, telegramInitData } from '../api';
import Board from './Board';

type Pending = { id: string; sequence: number; cell: number };
type ShareState = { url: string; notice: string } | null;

const INVITE_STORAGE_KEY = 'dpl-invite-token';

function readInitialInviteToken(): string {
  const fromQuery = new URLSearchParams(location.search).get('invite')?.trim();
  if (fromQuery) {
    try { sessionStorage.setItem(INVITE_STORAGE_KEY, fromQuery); } catch { /* Ignore storage restrictions. */ }
    return fromQuery;
  }
  const launch = window as Window & { Telegram?: { WebApp?: { initDataUnsafe?: { start_param?: string } } } };
  const fromTg = launch.Telegram?.WebApp?.initDataUnsafe?.start_param?.trim()
    || new URLSearchParams(location.hash.slice(1)).get('tgWebAppStartParam')?.trim();
  if (fromTg) {
    try { sessionStorage.setItem(INVITE_STORAGE_KEY, fromTg); } catch { /* Ignore storage restrictions. */ }
    return fromTg;
  }
  try { return sessionStorage.getItem(INVITE_STORAGE_KEY)?.trim() ?? ''; }
  catch { return ''; }
}

export default function DailyGame({ onTutorial }: { onTutorial: () => void }) {
  const [identity, setIdentity] = useState<SignedIn | null>(null);
  const [today, setToday] = useState<Today | null>(null);
  const [myLeague, setMyLeague] = useState<MyLeagueResponse | null>(null);
  const [inviteToken, setInviteToken] = useState<string>(readInitialInviteToken);
  const [inviteContext, setInviteContext] = useState<InviteContext | null>(null);
  const [inviteError, setInviteError] = useState('');
  const [busy, setBusy] = useState(true);
  const [leagueBusy, setLeagueBusy] = useState(false);
  const [error, setError] = useState('');
  const [leagueError, setLeagueError] = useState('');
  const [leagueNotice, setLeagueNotice] = useState('');
  const [leagueNameInput, setLeagueNameInput] = useState('');
  const [renameInput, setRenameInput] = useState('');
  const [challengeShare, setChallengeShare] = useState<ShareState>(null);
  const [leagueShare, setLeagueShare] = useState<ShareState>(null);
  const [demoAvailable, setDemoAvailable] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);

  const pendingRef = useRef<Pending | null>(null);
  const busyRef = useRef(true);
  const generation = useRef(0);
  const attempt = today?.attempt;
  const ended = attempt && attempt.status !== 'active';

  function adopt(next: DailyAttempt) {
    setToday(current => (current ? { ...current, attempt: next } : current));
  }

  async function loadToday(version = generation.current) {
    const value = await api<Today>('/today');
    if (version === generation.current) setToday(value);
  }

  async function loadLeague(version = generation.current) {
    const data = await api<MyLeagueResponse>('/me/league');
    if (version === generation.current) {
      setMyLeague(data);
      if (data.league) setRenameInput(data.league.name);
    }
  }

  async function loadInvite(token: string, version = generation.current) {
    if (!token) {
      setInviteContext(null);
      setInviteError('');
      return;
    }
    try {
      const ctx = await api<InviteContext>(`/invites/${encodeURIComponent(token)}`);
      if (version === generation.current) {
        setInviteContext(ctx);
        setInviteError('');
      }
    } catch (cause) {
      if (version === generation.current) {
        setInviteContext(null);
        setInviteError(cause instanceof ApiError ? cause.message : 'Не удалось загрузить приглашение.');
      }
    }
  }

  async function refreshAll() {
    const version = ++generation.current;
    await Promise.all([
      loadToday(version),
      loadLeague(version),
      inviteToken ? loadInvite(inviteToken, version) : Promise.resolve(),
    ]);
  }

  async function connect(demo = false) {
    busyRef.current = true;
    setBusy(true);
    setError('');
    setLeagueError('');
    setDemoAvailable(false);
    const version = ++generation.current;
    setIdentity(null);
    setToday(null);
    setMyLeague(null);
    try {
      let session: SignedIn;
      if (demo) session = await api<SignedIn>('/session/demo', {});
      else {
        const initData = telegramInitData();
        // An explicit Telegram launch determines the account, even if an older cookie exists.
        if (initData) session = await api<SignedIn>('/session', { initData });
        else {
          try { session = await api<SignedIn>('/session'); }
          catch (cause) {
            if (!(cause instanceof ApiError) || cause.status !== 401) throw cause;
            const config = await api<{ demoEnabled: boolean }>('/config');
            setDemoAvailable(config.demoEnabled);
            setError(config.demoEnabled ? '' : 'Открой игру из Telegram-бота.');
            return;
          }
        }
      }
      if (version !== generation.current) return;
      setIdentity(session);
      await Promise.all([
        loadToday(version),
        loadLeague(version),
        inviteToken ? loadInvite(inviteToken, version) : Promise.resolve(),
      ]);
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : 'Нет связи с сервером. Попробуй ещё раз.');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  useEffect(() => { void connect(); }, []);
  useEffect(() => {
    if (!identity) return;
    function refresh() {
      if (document.visibilityState === 'visible' && !busyRef.current && !pendingRef.current) {
        void refreshAll().catch(() => { /* Keep confirmed state on background network errors. */ });
      }
    }
    const timer = setInterval(refresh, 15000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [identity, inviteToken]);

  async function start() {
    if (!identity || !today || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    generation.current++;
    try {
      const payload = inviteToken ? { puzzleId: today.puzzleId, inviteToken } : { puzzleId: today.puzzleId };
      adopt(await api<DailyAttempt>('/attempts', payload, identity.csrfToken));
    } catch (cause) {
      if (cause instanceof ApiError && cause.attempt) adopt(cause.attempt);
      setError(cause instanceof ApiError ? cause.message : 'Нет связи с сервером. Повтори начало: попытка сохранится.');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function sendMove(move: Pending) {
    if (!identity || busyRef.current) return;
    pendingRef.current = move;
    setPending(move);
    busyRef.current = true;
    setBusy(true);
    setError('');
    const version = ++generation.current;
    try {
      const next = await api<DailyAttempt>(`/attempts/${move.id}/moves`, { sequence: move.sequence, cell: move.cell }, identity.csrfToken);
      adopt(next);
      pendingRef.current = null;
      setPending(null);
      if (next.status !== 'active') {
        await Promise.all([
          loadLeague(version).catch(() => undefined),
          inviteToken ? loadInvite(inviteToken, version).catch(() => undefined) : Promise.resolve(),
        ]);
      }
    } catch (cause) {
      if (cause instanceof ApiError) {
        if (cause.attempt) adopt(cause.attempt);
        // A conflict has a definitive server answer. A transport/5xx error may have committed.
        if (cause.status < 500 && cause.status !== 429) {
          pendingRef.current = null;
          setPending(null);
        }
        setError(cause.message);
      } else {
        setError('Связь прервалась. Ход мог сохраниться. Повтори отправку — он не будет засчитан дважды.');
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  function press(cell: number) {
    if (!attempt || attempt.status !== 'active' || pendingRef.current || busyRef.current) return;
    void sendMove({ id: attempt.id, sequence: attempt.sequence + 1, cell });
  }

  function dismissInvite() {
    setInviteToken('');
    setInviteContext(null);
    setInviteError('');
    try { sessionStorage.removeItem(INVITE_STORAGE_KEY); } catch { /* Ignore */ }
    if (new URLSearchParams(location.search).has('invite')) {
      const params = new URLSearchParams(location.search);
      params.delete('invite');
      const nextSearch = params.toString();
      history.replaceState(null, '', `${location.pathname}${nextSearch ? `?${nextSearch}` : ''}`);
    }
  }

  async function createInviteShare(mode: 'challenge' | 'league') {
    if (!identity || !today || leagueBusy) return;
    setLeagueBusy(true);
    setLeagueError('');
    setLeagueNotice('');
    try {
      const puzzleId = mode === 'challenge' && attempt ? attempt.puzzleId : today.puzzleId;
      const leagueId = myLeague?.league?.id;
      const created = await api<CreatedInvite>(
        '/invites',
        leagueId ? { puzzleId, leagueId } : { puzzleId },
        identity.csrfToken,
      );
      const outcome = await shareInviteLink(created, window, navigator);
      const notice = outcome.mode === 'copied'
        ? 'Ссылка скопирована.'
        : outcome.mode === 'telegram'
          ? 'Окно выбора чата открыто в Telegram.'
          : 'Скопируй ссылку вручную:';
      const state: ShareState = { url: created.url, notice };
      if (mode === 'challenge') setChallengeShare(state);
      else setLeagueShare(state);
      await loadLeague().catch(() => undefined);
    } catch (cause) {
      setLeagueError(cause instanceof ApiError ? cause.message : 'Не удалось создать ссылку.');
    } finally {
      setLeagueBusy(false);
    }
  }

  async function createLeagueSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!identity || leagueBusy) return;
    setLeagueBusy(true);
    setLeagueError('');
    setLeagueNotice('');
    try {
      const res = await api<MyLeagueResponse>('/leagues', { name: leagueNameInput }, identity.csrfToken);
      setMyLeague(res);
      setLeagueNameInput('');
      if (res.league) setRenameInput(res.league.name);
      if (inviteToken) await loadInvite(inviteToken).catch(() => undefined);
    } catch (cause) {
      setLeagueError(cause instanceof ApiError ? cause.message : 'Не удалось создать лигу.');
    } finally {
      setLeagueBusy(false);
    }
  }

  async function renameLeagueSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!identity || !myLeague?.league || leagueBusy) return;
    setLeagueBusy(true);
    setLeagueError('');
    setLeagueNotice('');
    try {
      const res = await api<MyLeagueResponse>(
        `/leagues/${myLeague.league.id}/rename`,
        { name: renameInput },
        identity.csrfToken,
      );
      setMyLeague(res);
      setLeagueNotice('Название лиги обновлено.');
      if (inviteToken) await loadInvite(inviteToken).catch(() => undefined);
    } catch (cause) {
      setLeagueError(cause instanceof ApiError ? cause.message : 'Не удалось переименовать лигу.');
    } finally {
      setLeagueBusy(false);
    }
  }

  async function joinInviteLeague() {
    if (!identity || !inviteToken || leagueBusy) return;
    setLeagueBusy(true);
    setLeagueError('');
    setLeagueNotice('');
    try {
      const res = await api<MyLeagueResponse>(`/invites/${encodeURIComponent(inviteToken)}/join`, {}, identity.csrfToken);
      setMyLeague(res);
      if (res.league) setRenameInput(res.league.name);
      setLeagueNotice(`Ты вступил в лигу «${res.league?.name ?? ''}».`);
      await loadInvite(inviteToken).catch(() => undefined);
    } catch (cause) {
      setLeagueError(cause instanceof ApiError ? cause.message : 'Не удалось вступить в лигу.');
    } finally {
      setLeagueBusy(false);
    }
  }

  async function leaveCurrentLeague() {
    if (!identity || !myLeague?.league || leagueBusy) return;
    setLeagueBusy(true);
    setLeagueError('');
    setLeagueNotice('');
    try {
      const res = await api<MyLeagueResponse>(`/leagues/${myLeague.league.id}/leave`, {}, identity.csrfToken);
      setMyLeague(res);
      setLeagueShare(null);
      setLeagueNotice('Ты вышел из лиги. Личные результаты сохранены.');
      if (inviteToken) await loadInvite(inviteToken).catch(() => undefined);
    } catch (cause) {
      setLeagueError(cause instanceof ApiError ? cause.message : 'Не удалось выйти из лиги.');
    } finally {
      setLeagueBusy(false);
    }
  }

  async function revokeCurrentInvites() {
    if (!identity || !myLeague?.league || leagueBusy) return;
    setLeagueBusy(true);
    setLeagueError('');
    setLeagueNotice('');
    try {
      await api(`/leagues/${myLeague.league.id}/invites/revoke`, { rotate: false }, identity.csrfToken);
      setLeagueShare(null);
      setChallengeShare(null);
      setLeagueNotice('Действующие приглашения в лигу отозваны.');
      await loadLeague().catch(() => undefined);
      if (inviteToken) await loadInvite(inviteToken).catch(() => undefined);
    } catch (cause) {
      setLeagueError(cause instanceof ApiError ? cause.message : 'Не удалось отозвать приглашение.');
    } finally {
      setLeagueBusy(false);
    }
  }

  const league = myLeague?.league ?? null;
  const standings = myLeague?.standings ?? null;

  return <div className="app-shell">
    <header className="site-header">
      <a className="brand" href="/" aria-label="Daily Puzzle League — главная"><span className="brand-mark" aria-hidden="true"><i/><i/><i/><i/></span><span>daily puzzle<span className="brand-secondary">league</span></span></a>
      <div className="header-actions"><span className="prototype-badge">{identity ? identity.user.provider === 'telegram' ? `Telegram · ${identity.user.firstName}` : 'Локальный деморежим' : 'Задача дня'}</span>
        <button className="help-button" onClick={onTutorial} aria-label="Как играть"><span aria-hidden="true">?</span><span className="help-label">Как играть</span></button></div>
    </header>
    <main className="main-layout">
      <section className="story-panel">
        <div className="eyebrow">DAILY PUZZLE LEAGUE <span aria-hidden="true">✳</span></div>
        <h1>{ended ? attempt.status === 'solved' ? 'Красиво погашено.' : attempt.status === 'expired' ? 'Время вышло.' : 'Ходы закончились.' : 'Погаси поле.'}</h1>
        <p className="intro-text">{ended ? 'Результат сохранён. Новая зачётная попытка — в следующий игровой день.' : 'Одна задача на день. Нажми на клетку: она и соседи сверху, снизу, слева и справа переключатся.'}</p>
        <div className="rule-card"><strong>Каждый ход считается.</strong><p>Погаси все огоньки. Диагонали не меняются.</p></div>
        <div className="story-notes"><p>◎ 100 очков за оптимум, −5 за каждый лишний ход.</p><p>↗ Подтверждённые ходы сохраняются на сервере.</p></div>
        <a className="text-button" href="/?practice=1">Потренироваться</a>
      </section>
      <section className={`game-card${ended ? ' game-card--result' : ''}`} aria-label={ended ? 'Результат' : 'Задача дня'}>
        <div className="card-topline"><span>{ended ? 'РЕЗУЛЬТАТ СОХРАНЁН' : 'ДНЕВНОЙ ЗАЧЁТ'}</span><span>{attempt?.dayKey ?? today?.dayKey ?? 'МСК'}</span></div>

        {inviteToken && <div className="invite-banner" data-testid="invite-banner">
          {!today ? <p>Тебя пригласили в игру. Войди, чтобы увидеть вызов и сыграть свою попытку.</p>
            : inviteError ? <div className="invite-banner-body">
              <p className="invite-warning">{inviteError} Личная игра доступна как обычно.</p>
              <button type="button" className="text-button invite-dismiss" onClick={dismissInvite}>Скрыть</button>
            </div>
            : inviteContext ? <div className="invite-banner-body">
              <div className="invite-header-row">
                <strong>{inviteContext.isSelf ? 'Твоё приглашение' : `Вызов от ${inviteContext.inviter.firstName}`}</strong>
                <span className="board-size">{inviteContext.dayKey}</span>
              </div>
              {inviteContext.inviterResult ? <p>
                {inviteContext.inviterResult.status === 'solved'
                  ? `${inviteContext.inviter.firstName}: ${inviteContext.inviterResult.moves} ход. · ${inviteContext.inviterResult.points} очк.`
                  : `${inviteContext.inviter.firstName}: попытка завершена (${inviteContext.inviterResult.points} очк.).`}
              </p> : !inviteContext.isSelf && <p>{inviteContext.inviter.firstName} ещё не завершил эту задачу.</p>}
              {!inviteContext.isToday && <p className="invite-note">Приглашение относится к прошлой дате ({inviteContext.dayKey}). Задним числом её пройти нельзя — ниже открыта сегодняшняя задача ({inviteContext.currentDayKey}).</p>}
              {inviteContext.comparison && <p className="invite-comparison" data-testid="invite-comparison">{inviteContext.comparison.summary}</p>}
              {inviteContext.league && <div className="invite-league-row">
                <span>Лига «{inviteContext.league.name}» · {inviteContext.league.memberCount}/{inviteContext.league.maxMembers}</span>
                {inviteContext.league.isMember ? <span className="league-pill">Ты в этой лиге</span>
                  : inviteContext.league.isFull ? <span className="league-pill">Лига заполнена</span>
                  : <button type="button" className="secondary-button invite-join-btn" disabled={leagueBusy} onClick={() => void joinInviteLeague()}>Вступить</button>}
              </div>}
            </div> : <p>Загружаем приглашение…</p>}
        </div>}

        {!today ? <div className="daily-auth">
          <h2>{busy ? 'Подключаемся…' : 'Твоя задача ждёт.'}</h2>
          <p>Открой игру в Telegram, чтобы результат был привязан к твоему аккаунту.</p>
          {demoAvailable && <><p>Для локальной проверки доступен отдельный демопрофиль.</p><button className="primary-button" disabled={busy} onClick={() => void connect(true)}>Войти в локальный деморежим</button></>}
        </div> : ended ? <div className="result-content">
          <div className="score-medallion"><strong data-testid="daily-result-score">{attempt.points}</strong><span>очков</span></div>
          <div className="result-stats"><div><strong>{attempt.moves}</strong><span>твои ходы</span></div><div><strong>{attempt.optimal}</strong><span>оптимум</span></div></div>
          {inviteContext?.comparison && <p className="invite-comparison result-comparison" data-testid="result-comparison">{inviteContext.comparison.summary}</p>}
          <p className="score-explanation">{attempt.status === 'solved' ? '100 очков за оптимум. −5 за каждый лишний ход.' : attempt.status === 'expired' ? 'Время завершения попытки истекло.' : 'Доступно 50 ходов. За попытку без решения — 0 очков.'}</p>
          <div className="result-actions">
            <button type="button" className="primary-button" disabled={leagueBusy} onClick={() => void createInviteShare('challenge')}>Бросить вызов</button>
            <a className="secondary-button result-practice-link" href="/?practice=1">Потренироваться</a>
          </div>
          {challengeShare && <div className="share-box" data-testid="share-box">
            <p className="share-notice">{challengeShare.notice}</p>
            <input type="text" readOnly value={challengeShare.url} aria-label="Ссылка вызова" data-testid="share-url" onFocus={e => e.currentTarget.select()} />
          </div>}
        </div> : <>
          <div className="board-header"><h2>{attempt?.title ?? today.title}</h2><span className="board-size">4 × 4</span></div>
          <div className="board-wrap"><Board board={attempt?.board ?? today.initialBoard} size={4} disabled={!attempt || busy || Boolean(pending)} onPress={press}/></div>
          <div className="board-stats"><div>Горит <strong>{(attempt?.board ?? today.initialBoard).toString(2).replaceAll('0', '').length}</strong></div><div aria-live="polite">Ходы <strong data-testid="daily-move-count">{attempt?.moves ?? 0}</strong><span className="move-limit"> / 50</span></div></div>
          {!attempt && <button className="primary-button" disabled={busy} onClick={() => void start()}>Начать дневную задачу</button>}
          {attempt && <p className="daily-caption" role="status">{busy ? 'Сохраняем ход…' : pending ? 'Ожидаем подтверждения хода.' : 'Все показанные ходы подтверждены сервером.'}</p>}
        </>}
        {today && <p className="daily-caption">Смена дня — в полночь МСК. Начатую попытку можно завершить до 00:10 МСК.{attempt && attempt.dayKey !== today.dayKey ? ' Сейчас завершается вчерашняя попытка.' : ''}</p>}
        {error && <p className="daily-error" role="alert">{error}</p>}
        {pending && !busy && <button className="primary-button" onClick={() => void sendMove(pending)}>Повторить ход</button>}
        {!busy && !pending && <button className="text-button" onClick={() => void connect()}>Обновить состояние</button>}
      </section>

      {identity && <section className="league-card" aria-label="Лига друзей">
        <div className="league-head">
          <div>
            <span className="eyebrow">ЛИГА ДРУЗЕЙ</span>
            <h2>{league ? league.name : 'Общая таблица недели'}</h2>
          </div>
          {league && <div className="league-badges">
            <span className="board-size">{league.memberCount} / {league.maxMembers}</span>
            {standings && <span className={`league-status${standings.isFinal ? ' league-status--final' : ''}`}>
              {standings.isFinal ? 'Финальный зачёт недели' : 'Предварительный зачёт'}
            </span>}
          </div>}
        </div>

        {!league ? <div className="league-empty">
          <p className="daily-caption">Пока ты не состоишь в лиге. Создай новую (до 24 символов) или вступи по ссылке друга — личные результаты текущей недели сохранятся.</p>
          <form className="league-form" onSubmit={e => void createLeagueSubmit(e)}>
            <input
              type="text"
              aria-label="Название лиги"
              placeholder="Название лиги"
              maxLength={24}
              value={leagueNameInput}
              onChange={e => setLeagueNameInput(e.target.value)}
            />
            <button type="submit" className="primary-button league-submit-btn" disabled={leagueBusy}>Создать лигу</button>
          </form>
        </div> : <>
          {standings && <>
            <p className="league-week-meta">Неделя {standings.weekStart} — {standings.weekEnd} (МСК)</p>
            <div className="standings-wrap">
              <table className="standings-table" data-testid="league-standings">
                <thead>
                  <tr><th>Место</th><th>Игрок</th><th>Дни</th><th>Очки</th></tr>
                </thead>
                <tbody>
                  {standings.rows.map(row => (
                    <tr key={row.userId} data-testid="standings-row" className={row.isMe ? 'standings-row--me' : undefined}>
                      <td className="standings-rank">#{row.rank}</td>
                      <td>
                        <span className="standings-name">{row.firstName}</span>
                        {row.isMe && <span className="me-badge">Это вы</span>}
                      </td>
                      <td>{row.solvedDays}</td>
                      <td><strong>{row.totalPoints}</strong></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>}

          <div className="league-actions">
            <button type="button" className="primary-button league-action-btn" disabled={leagueBusy} onClick={() => void createInviteShare('league')}>Пригласить в лигу</button>
            <button type="button" className="secondary-button league-action-btn" disabled={leagueBusy} onClick={() => void leaveCurrentLeague()}>Выйти из лиги</button>
            {league.isOwner && <button type="button" className="secondary-button league-action-btn" disabled={leagueBusy} onClick={() => void revokeCurrentInvites()}>Отозвать приглашение</button>}
          </div>

          {leagueShare && <div className="share-box" data-testid="league-share-box">
            <p className="share-notice">{leagueShare.notice}</p>
            <input type="text" readOnly value={leagueShare.url} aria-label="Ссылка в лигу" data-testid="league-invite-url" onFocus={e => e.currentTarget.select()} />
          </div>}

          {league.isOwner && <form className="league-form league-rename-form" onSubmit={e => void renameLeagueSubmit(e)}>
            <input
              type="text"
              aria-label="Новое название лиги"
              placeholder="Новое название"
              maxLength={24}
              value={renameInput}
              onChange={e => setRenameInput(e.target.value)}
            />
            <button type="submit" className="secondary-button league-submit-btn" disabled={leagueBusy}>Переименовать лигу</button>
          </form>}
        </>}

        {leagueNotice && <p className="success-message league-notice" role="status">{leagueNotice}</p>}
        {leagueError && <p className="daily-error" role="alert">{leagueError}</p>}
      </section>}
    </main>
    <footer className="site-footer"><span>Немного внимания. Немного магии.</span><span>Погаси поле / Daily Puzzle League</span></footer>
  </div>;
}
