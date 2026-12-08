import { useEffect, useRef, useState } from 'react';
import { createAttempt, makeMove, MAX_MOVES, PUZZLES, restoreSession } from '../shared/game';
import type { Session } from '../shared/game';
import { applyMove } from '../shared/puzzle';
import Board from './screens/Board';
import DailyGame from './screens/DailyGame';
import './styles.css';

const STORAGE_KEY = 'dpl-prototype-v1';

function initialSession() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return { saved: restoreSession(raw), raw, storageUnavailable: false };
  } catch {
    return { saved: null, raw: null, storageUnavailable: true };
  }
}

function Arrow() {
  return <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className="arrow">
    <path d="M5 12h14m-6-6 6 6-6 6" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
  </svg>;
}

export default function App() {
  const practiceMode = new URLSearchParams(location.search).get('practice') === '1';
  useEffect(() => {
    const param = new URLSearchParams(location.search).get('invite');
    if (param) {
      try { sessionStorage.setItem('dpl-invite-token', param); } catch { /* Ignore storage restrictions. */ }
    }
  }, []);
  const [initial] = useState(initialSession);
  const [session, setSession] = useState<Session>(() => initial.saved ?? { tutorialComplete: false, attempt: createAttempt(0) });
  const [mode, setMode] = useState<'lesson' | 'practice' | 'main'>(!practiceMode || session.tutorialComplete ? 'main' : 'lesson');
  const [lessonBoard, setLessonBoard] = useState(186);
  const [lessonMoves, setLessonMoves] = useState(0);
  const [practiceBoard, setPracticeBoard] = useState(19);
  const [practiceMoves, setPracticeMoves] = useState(0);
  const [storageUnavailable, setStorageUnavailable] = useState(initial.storageUnavailable);
  const [syncNotice, setSyncNotice] = useState(false);
  const sessionRef = useRef(session);
  const savedSnapshot = useRef(initial.raw);
  const help = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const { attempt } = session;
  const isResult = mode === 'main' && attempt.status !== 'active';
  const tutorial = mode !== 'main';
  const tutorialSolved = mode === 'lesson' ? lessonBoard === 0 : practiceBoard === 0;
  const lights = (mode === 'lesson' ? lessonBoard : mode === 'practice' ? practiceBoard : attempt.board)
    .toString(2).replaceAll('0', '').length;

  function adoptStored(raw: string | null) {
    if (raw === savedSnapshot.current) return false;
    const restored = restoreSession(raw);
    if (!restored) return false;
    savedSnapshot.current = raw;
    sessionRef.current = restored;
    setSession(restored);
    setSyncNotice(true);
    return true;
  }

  function commitSession(next: Session) {
    try {
      // Re-read before writing: an older tab must not roll a newer attempt back.
      if (adoptStored(localStorage.getItem(STORAGE_KEY))) return;
      const raw = JSON.stringify({version: 1, tutorialComplete: next.tutorialComplete,
        puzzleIndex: next.attempt.puzzleIndex, moves: next.attempt.moves});
      localStorage.setItem(STORAGE_KEY, raw);
      savedSnapshot.current = raw;
    } catch { setStorageUnavailable(true); }
    sessionRef.current = next;
    setSession(next);
    setSyncNotice(false);
  }

  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.key !== STORAGE_KEY) return;
      try { adoptStored(localStorage.getItem(STORAGE_KEY)); }
      catch { setStorageUnavailable(true); }
    }
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);

  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, [mode, attempt.status]);

  function startGame() {
    commitSession({ ...sessionRef.current, tutorialComplete: true });
    setMode('main');
  }

  function replayTutorial() {
    help.current?.close();
    setLessonBoard(186); setLessonMoves(0);
    setPracticeBoard(19); setPracticeMoves(0);
    setMode('lesson');
  }

  function pressCell(cell: number) {
    if (mode === 'lesson') {
      setLessonBoard(board => applyMove(board, cell, 3));
      setLessonMoves(count => count + 1);
    } else if (mode === 'practice') {
      setPracticeBoard(board => applyMove(board, cell, 4));
      setPracticeMoves(count => count + 1);
    } else commitSession({ ...sessionRef.current, attempt: makeMove(sessionRef.current.attempt, cell) });
  }

  const title = mode === 'lesson' ? 'Один тап. Целый крест.' : mode === 'practice' ? 'Теперь — твой ход.'
    : isResult ? attempt.status === 'solved' ? 'Красиво погашено.' : 'Попробуем ещё?' : 'Погаси поле.';

  if (!practiceMode && mode === 'main') return <DailyGame onTutorial={replayTutorial} />;

  return <div className="app-shell">
    <header className="site-header">
      <a className="brand" href="/" aria-label="Daily Puzzle League — главная">
        <span className="brand-mark" aria-hidden="true"><i /><i /><i /><i /></span>
        <span>daily puzzle<span className="brand-secondary">league</span></span>
      </a>
      <div className="header-actions">
        <span className="prototype-badge"><span /> Прототип</span>
        <button type="button" className="help-button" onClick={() => help.current?.showModal()} aria-label="Как играть">
          <span aria-hidden="true">?</span><span className="help-label">Как играть</span>
        </button>
      </div>
    </header>

    <main className="main-layout">
      <section className="story-panel" aria-labelledby="page-title">
        <div className="eyebrow"><span className="tiny-cross" aria-hidden="true">✳</span>
          {tutorial ? 'Сначала разберёмся' : isResult ? 'Результат попытки' : 'Небольшая задача для ясной головы'}
        </div>
        <h1 id="page-title" ref={heading} tabIndex={-1}>{title}</h1>
        <p className="intro-text">{mode === 'lesson'
          ? 'Нажми на клетку: она и её соседи переключатся. Горящие погаснут, а погашенные загорятся.'
          : mode === 'practice' ? 'Правило то же, поле чуть больше. Попробуй погасить все огоньки самостоятельно.'
          : isResult ? attempt.status === 'solved' ? 'Все огоньки погасли. А ещё одна маленькая задача — решена.'
            : 'На этот раз ходы закончились. Можно вернуться к правилу или попробовать следующую задачу.'
          : 'Погаси все огоньки. Каждый тап меняет клетку и её соседей по вертикали и горизонтали.'}</p>

        <div className="rule-card">
          <div className="rule-diagram" aria-hidden="true">{Array.from({ length: 9 }, (_, i) => <span key={i} data-cross={[1,3,4,5,7].includes(i)}>{i === 4 ? '+' : ''}</span>)}</div>
          <div><strong>Одна клетка + соседи</strong><p>Диагонали остаются на месте.</p></div>
        </div>
        <div className="story-notes">
          <p><span aria-hidden="true">↗</span> {tutorial ? 'Попробуй сам — так проще запомнить.' : 'Без таймера. Можно спокойно подумать.'}</p>
          <p><span aria-hidden="true">◎</span> Чем меньше лишних ходов, тем выше результат.</p>
        </div>
        <div className="chapter-line"><span>{mode === 'lesson' ? '01' : mode === 'practice' ? '02' : '03'}</span>
          <div className="chapter-bars"><i className="filled" /><i className={mode !== 'lesson' ? 'filled' : ''} /><i className={mode === 'main' ? 'filled' : ''} /></div>
          <span>{tutorial ? 'ОБУЧЕНИЕ' : 'ПРАКТИКА'}</span>
        </div>
      </section>

      <section className={`game-card${isResult ? ' game-card--result' : ''}`} aria-label={isResult ? 'Результат' : 'Головоломка'}>
        <div className="card-topline"><span>{mode === 'lesson' ? 'ЗНАКОМСТВО' : mode === 'practice' ? 'ПРОБНЫЙ ХОД' : isResult ? attempt.status === 'solved' ? 'ЗАДАЧА РЕШЕНА' : 'ПОПЫТКА ЗАВЕРШЕНА' : 'ПРОБНАЯ ЗАДАЧА'}</span>
          <span className="puzzle-number">{tutorial ? mode === 'lesson' ? '01 / 02' : '02 / 02' : `0${attempt.puzzleIndex + 1} / 0${PUZZLES.length}`}</span>
        </div>

        {isResult ? <div className="result-content">
          <div className={`score-medallion${attempt.status === 'failed' ? ' score-medallion--failed' : ''}`}>
            <span className="medallion-spark" aria-hidden="true">{attempt.status === 'solved' ? '✳' : '↻'}</span>
            <strong data-testid="result-score">{attempt.points}</strong><span>очков</span>
          </div>
          <p className="result-caption">{attempt.status === 'solved' ? attempt.points === 100 ? 'Точно в оптимум. Отличная работа.' : 'Задача решена — это главное.' : 'Лимит ходов достигнут.'}</p>
          <div className="result-stats"><div><strong data-testid="result-moves">{attempt.moves.length}</strong><span>твои ходы</span></div>
            <div><strong>{attempt.optimal}</strong><span>оптимум</span></div><div><strong>{attempt.status === 'solved' ? Math.max(0, attempt.moves.length - attempt.optimal) : '—'}</strong><span>лишние ходы</span></div></div>
          <p className="score-explanation">{attempt.status === 'solved' ? '100 очков за оптимум. −5 за каждый лишний ход.' : `За попытку без решения — 0 очков. Было доступно ${MAX_MOVES} ходов.`}</p>
          <button type="button" className="primary-button" onClick={() => commitSession({...sessionRef.current, attempt: createAttempt((sessionRef.current.attempt.puzzleIndex + 1) % PUZZLES.length)})}>Следующая задача <Arrow /></button>
          <button type="button" className="text-button" onClick={replayTutorial}>Повторить обучение</button>
        </div> : <>
          <div className="board-header"><h2>{mode === 'lesson' ? 'Погаси этот крест' : mode === 'practice' ? 'Найди нужную клетку' : PUZZLES[attempt.puzzleIndex].title}</h2>
            <span className="board-size">{mode === 'lesson' ? '3 × 3' : '4 × 4'}</span></div>
          <div className="board-wrap"><Board key={mode} board={mode === 'lesson' ? lessonBoard : mode === 'practice' ? practiceBoard : attempt.board}
            size={mode === 'lesson' ? 3 : 4} onPress={pressCell} disabled={tutorial && tutorialSolved} guided={mode === 'lesson' && lessonMoves === 0} /></div>
          <div className="board-stats"><div><span className="stat-dot" aria-hidden="true" /><span>Горит <strong>{lights}</strong></span></div>
            <div aria-live="polite">Ходы <strong data-testid="move-count">{mode === 'lesson' ? lessonMoves : mode === 'practice' ? practiceMoves : attempt.moves.length}</strong>{!tutorial && <span className="move-limit"> / {MAX_MOVES}</span>}</div></div>
          {tutorial ? <div className="tutorial-action">
            <p className={tutorialSolved ? 'success-message' : 'tutorial-caption'} aria-live="polite">
              {tutorialSolved ? '✓ Все огоньки погашены. Получилось!' : mode === 'lesson' ? lessonMoves === 0 ? 'Начни с центральной клетки.' : 'Продолжай или верни исходный пример.' : 'Подсказка: посмотри на левый верхний угол.'}
            </p>
            {tutorialSolved ? <button type="button" className="primary-button" onClick={() => mode === 'lesson' ? setMode('practice') : startGame()}>{mode === 'lesson' ? 'Попробовать самому' : session.tutorialComplete ? 'Вернуться к задаче' : 'Начать задачу'} <Arrow /></button>
              : <button type="button" className="secondary-button" onClick={() => { if (mode === 'lesson') { setLessonBoard(186); setLessonMoves(0); } else { setPracticeBoard(19); setPracticeMoves(0); } }}>Вернуть пример <span aria-hidden="true">↻</span></button>}
          </div> : <div className="game-caption"><span aria-hidden="true">✧</span><p>Не торопись. Здесь важен каждый ход.</p></div>}
        </>}
      </section>
    </main>
    <footer className="site-footer"><span>Немного внимания. Немного магии.</span><span>Погаси поле <span className="footer-separator">/</span> Daily Puzzle League</span></footer>
    {storageUnavailable && <p role="status" className="storage-notice">Прогресс не сохраняется: браузер ограничил хранилище. Играть можно до закрытия страницы.</p>}
    {syncNotice && !storageUnavailable && <p role="status" className="sync-notice">Прогресс обновлён в другой вкладке.</p>}

    <dialog ref={help} className="help-dialog" aria-labelledby="help-title" onClick={event => { if (event.target === help.current) help.current.close(); }}>
      <button type="button" className="dialog-close" aria-label="Закрыть правила" onClick={() => help.current?.close()}>×</button>
      <span className="eyebrow">ПРОСТОЕ ПРАВИЛО</span><h2 id="help-title">Как погасить поле</h2>
      <p>Нажми на клетку. Она и соседи сверху, снизу, слева и справа сменят состояние. Диагонали не меняются.</p>
      <p>Цель — погасить все огоньки. Каждый тап считается ходом, даже если ты нажал на ту же клетку ещё раз.</p>
      <p>В пробной задаче доступны 50 ходов. Оптимальное решение приносит 100 очков, каждый лишний ход отнимает 5.</p>
      <button type="button" className="primary-button" onClick={replayTutorial}>Повторить обучение <Arrow /></button>
    </dialog>
  </div>;
}
