# Daily Puzzle League Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. План выполняется поэтапно; текущий пользовательский срез — серверный дневной зачёт с локальной проверкой без созданного бота.

**Goal:** За 6 недель подготовить измеряемый Telegram MVP с одной ежедневной головоломкой, лигой друзей и двумя товарами Stars.

**Architecture:** React-клиент, один Node.js REST/webhook-сервис и PostgreSQL. Игровое состояние, очки, приглашения и покупки авторитетно хранятся на сервере; клиент не определяет цену, принадлежность товара или результат.

**Tech Stack:** TypeScript, React, CSS Grid, Node.js, PostgreSQL, Vitest; браузерные сценарии — Playwright. Конкретные совместимые версии фиксирует исполнитель на старте.

**Spec:** [Продукт и правила](../../../wiki/product.md), [экраны](../../../wiki/experience.md), [рост и метрики](../../../wiki/growth-and-metrics.md), [экономика](../../../wiki/economics.md), [технический контур](../../../wiki/engineering.md). Текущий объём взят из рабочей базы Daily Puzzle League. Статус выполнения задач фиксируется по фактической приёмке.

**Provenance:** [Неизменный исходный план](../../../raw/2026-12-07/docs/superpowers/plans/2026-12-07-daily-puzzle-league.md), [исходная спецификация](../../../raw/2026-12-07/daily-puzzle-league-mvp-2026-12-07.md). При изменении правил или цен обновляются профильная страница wiki и соответствующие ограничения этого плана. [Карта проекта](../../../index.md).

## Global Constraints

- Один язык RU и одна механика 4×4; tutorial 3×3.
- Игровой день 00:00–23:59 по Москве; неделя понедельник–воскресенье.
- Одна зачётная попытка за день; максимум 50 ходов; завершение в 10-минутную отсрочку после полуночи.
- Очки `max(0,100−5×(moves−optimalMoves))` при решении, иначе 0. Решение проверяется до применения лимита ходов.
- Недельная таблица: сумма очков, затем solved days; полное равенство — общее место.
- Лига до 50 участников, одна активная лига на игрока. Приглашение не вступает в лигу без явного согласия.
- Товары: `practice_pro_90` = 99 XTR, `theme_neon` = 49 XTR; без автопродления и продажи зачётных попыток.
- Календарь 60 задач; 30 бесплатных тренировок; 90 платных уровней. Пулы не пересекаются, включая симметрии.
- Разработка 220 часов; дополнительные роли и резерв — по смете спецификации. Новая механика и новый язык требуют пересмотра объёма.
- Никаких TON, NFT, UGC, AI, рекламных SDK, real-time PvP и глобальных ценных призов в этом релизе.

## Review Focus

- Поддельный initData, попытка/платёж другого пользователя — запрос отклоняется; задача 2/4.
- Повтор запроса хода или оплаты после reconnect — операция применяется ровно один раз; задачи 2/4.
- Полночь, граница недели и 50-й решающий ход — правильные день, статус и очки; задача 2.
- Просроченный/revoked invite, полная лига и уже существующий игрок — игра доступна, attribution не дублируется; задача 3.
- Оплата не получена, возврат или сервис недоступен — товар не выдаётся без подтверждения, состояние восстанавливается; задачи 4/6.

## Предлагаемая структура файлов

```text
src/shared/puzzle.ts                 — правила, solver, scoring, тип Puzzle
src/server/app.ts                    — API wiring, webhook, error handling
src/server/auth.ts                   — Telegram initData и сессия
src/server/daily.ts                  — календарь, попытка, последовательность ходов
src/server/leagues.ts                — членство, рейтинг, invite/challenge
src/server/payments.ts               — каталог, счета, ledger, entitlements, refund
src/server/analytics.ts              — события, окна и когортные выборки
src/server/reminders.ts              — разрешённые напоминания, дедупликация
src/server/db.ts                     — транзакции и клиент PostgreSQL
src/web/App.tsx                      — навигация пяти экранов
src/web/screens/                     — Today, Board, Result, League, PracticeShop
content/calendar.json               — дневные поля и дата публикации
content/practice.json               — free/pro пулы
db/migrations/                      — схема и ограничения уникальности
tests/puzzle.test.ts
tests/daily.test.ts
tests/leagues.test.ts
tests/payments.test.ts
tests/analytics.test.ts
tests/e2e/                          — Telegram-моки и браузерные пользовательские пути
```

Создан локальный клиент и тестовая среда. Git-репозитория пока нет; серверные пути дневного зачёта реализованы; дальнейшие серверные функции остаются в плане. Базовые scripts при создании проекта: `test` → `vitest run`, `typecheck` → `tsc --noEmit`, `build` → сборка client/server, `test:e2e` → `playwright test`. Миграции и конфигурация создаются в задаче, которой они нужны.

## Task 1. Правило, контент и прототип — неделя 1, 32 часа

**Files:** `src/shared/puzzle.ts`, `content/calendar.json`, `content/practice.json`, `src/web/screens/Board.tsx`, `tests/puzzle.test.ts`; базовая сборка и scripts.

**Interfaces:**

- `applyMove(board: number, cell: number, size: 3 | 4): number` — битовое поле, cell от 0 до size²−1; неверный индекс отклоняется.
- `optimalMoves4(board: number): number | null` — точный минимум или null для недостижимого поля.
- `score(solved: boolean, moves: number, optimal: number): number` — фиксированное правило спецификации; невозможное `moves < optimal` при solved отклоняется.
- `Puzzle = { id: string; initialState: number; optimalMoves: number; pool: 'daily' | 'free' | 'pro' }`.

- [x] Написать проверки примера и scoring; перед реализацией убедиться, что они падают из-за отсутствующих функций.

```ts
expect(optimalMoves4(18646)).toBe(3);
expect([5,6,10].reduce((b,c) => applyMove(b,c,4),18646)).toBe(0);
expect(score(true,5,3)).toBe(90);
expect(score(false,50,3)).toBe(0);
expect(() => applyMove(18646,16,4)).toThrow();
```

- [ ] Реализовать bitmask-правило и BFS; подготовить пулы без совпадений по поворотам/отражениям; добавить проверку отсутствия недостижимых полей.
- [ ] Собрать tutorial и игровое поле; провести 10 наблюдаемых прохождений. При провале gate 8/10 сначала изменить объяснение, а не расходовать UA.
- [x] Выполнить `npm test -- tests/puzzle.test.ts`, `npm run typecheck`, `npm run build`; результат — все проверки проходят и прототип открывается.
- [ ] Сохранить изменения отдельным коммитом после создания репозитория приложения; в заметке указать наблюдения tutorial, а не вывод о market retention.

**Фактический статус Task 1:** пользовательский прототип готов; полные пулы контента, наблюдения реальных игроков и коммит остаются невыполненными. [Протокол](../../../raw/2026-12-07/prototype-verification.md).

## Task 2. Серверный дневной зачёт — неделя 2, 40 часов

**Files:** `auth.ts`, `daily.ts`, `db.ts`, `app.ts`, миграции users/puzzles/attempts/moves/results, Today/Board/Result UI, `tests/daily.test.ts`.

**Consumes:** `Puzzle`, `applyMove`, `score` задачи 1.

**Produces:**

- `POST /session {initData}` → сессия авторизованного Telegram user.
- `GET /today` → `{puzzleId, dayKey, closesAt, attempt?}` без оптимального решения.
- `POST /attempts {puzzleId}` → существующая или новая попытка этого пользователя и дня.
- `POST /attempts/:id/moves {sequence, cell}` → `{sequence, board, moves, status, score?}`.
- `Attempt.status = 'active' | 'solved' | 'failed' | 'expired'`; idempotent sequence и unique `(user_id, day_key)`.

- [x] Сначала добавить падающие сценарии: forged auth отклонён; чужая попытка недоступна; повтор sequence не меняет moves; решение на 50-м ходу solved; попытка после grace истекла. Для тестов внедрить управляемые server clock и временную PostgreSQL БД.
- [x] Реализовать сессии, миграции и транзакционные ходы; клиент восстанавливает только подтверждённое состояние. На сетевой ошибке не придумывает новый результат.
- [x] Проверить календарную границу воскресенье→понедельник и week finalization после grace. Фиксировать puzzleDay при старте, не пересчитывать по новой дате.
- [x] Выполнить `npm test -- tests/daily.test.ts`, `npm run typecheck`, `npm run build`; все сценарии проходят.
- [ ] Закоммитить законченный путь «открыть → начать → закрыть → продолжить → получить результат». Git в исходной папке не настроен; код и проверки сохранены без коммита.

Факт локальной реализации: [протокол](../../../raw/2026-12-07/daily-server-verification.md). Бот и обычный PostgreSQL-сервер не проверены; week finalization здесь означает завершение просроченных личных результатов, недельная таблица появится с лигами. Объект ответа использует `points`; пути имеют префикс `/api`.

## Task 3. Лиги, challenge и sharing — неделя 3, 40 часов

**Files:** `leagues.ts`, миграции leagues/memberships/invites, League/Result UI, Telegram sharing adapter, `tests/leagues.test.ts`.

**Consumes:** user/session, canonical day/result из задачи 2.

**Produces:**

- `POST /leagues {name}` / `GET /leagues/:id/standings?week=...`.
- `POST /invites {leagueId?, puzzleId}` → `{token, startappUrl}`; непрозрачный серверный токен, без доверия URL-score.
- `GET /invites/:token` → контекст challenge; `POST /invites/:token/join` → явное вступление при наличии места.
- Первый валидный invite при начале игры сохраняет attribution нового пользователя; повторные открытия его не меняют.
- `savePreparedInlineMessage` + `shareMessage`, fallback — копирование challenge-link; наличие callback не интерпретируется как просмотр получателем.

- [x] Добавить падающие тесты: 51-й участник не вступает; личная игра продолжает работать; полное равенство делит место; существующий игрок не даёт повторную acquisition; expired/revoked invite не ломает Today.
- [x] Реализовать членство и серверный рейтинг; смена лиги сохраняет личные результаты, а invite-link может быть отозван создателем. Личный счёт не редактируется через приглашение.
- [x] Реализовать UI входа и результат «друг против тебя»; для прошлого дня показывать старый результат с действием сыграть сегодня, без повторного зачёта.
- [ ] Выполнить `npm test -- tests/leagues.test.ts`, `npm run typecheck`, `npm run build`; вручную проверить sharing и возврат в игру на Telegram iOS/Android.
- [ ] Закоммитить связанный путь двух пользователей с результатом каждого.

Факт локальной реализации Task 3: [протокол проверки лиг](../../../raw/2026-12-07/leagues-verification.md) и [журнал разработки](../../development/leagues-progress.md). Локальные unit/integration (`npm test` — 42 теста), `npm run typecheck`, `npm run build` и двухпользовательские браузерные сценарии (`npm run test:e2e` — 24 сценария) проходят; ручная проверка sharing и возврата в реальном Telegram iOS/Android и коммит (Git отсутствует, бот не создан) не выполнялись.

## Task 4. Stars и доступ к товарам — неделя 4, 24 часа

**Files:** `payments.ts`, миграции orders/payments/entitlements/refunds, PracticeShop UI, `tests/payments.test.ts`.

**Consumes:** server-authenticated user; каталог free/pro задач 1.

**Produces:**

- `POST /orders {sku}` → server-priced XTR invoice; цена из каталога, не из body.
- `handleSuccessfulPayment(event)` → уникальный charge ID, paid ledger, entitlement в одной транзакции.
- `refundPurchase(chargeId: string)` → защищённая support-операция через Telegram API; успешный возврат отзывает право доступа, не удаляет историю покупки.
- `/paysupport` → настроенный контакт/инструкция поддержки; `GET /me/entitlements` → фактические права.

- [ ] Добавить падающие проверки: invoice закрыт без оплаты — доступа нет; forged SKU/price отклонены; повтор одного charge ID выдаёт один entitlement; refund отзывает pro, но сохраняет бесплатный зачёт.
- [ ] Реализовать каталог `practice_pro_90:99`, `theme_neon:49`, checkout/payment processing и восстановление прав после перезапуска.
- [ ] Проверить Telegram test environment; затем минимальную контролируемую production-покупку/возврат в рамках запуска, не подменять её тестовой выручкой.
- [ ] Выполнить `npm test -- tests/payments.test.ts`, `npm run typecheck`, `npm run build`; повтор webhook и refund безопасны.
- [ ] Закоммитить готовый payment lifecycle и инструкцию support без хранения секретов в документах.

## Task 5. Аналитика и согласованные напоминания — неделя 4, 12 часов

**Files:** `analytics.ts`, `reminders.ts`, события UI, миграция events/notification_preferences, `tests/analytics.test.ts`.

**Consumes:** авторитетные user, attempt, result, invite, payment из задач 2–4.

**Produces:** `track(name, {userId, eventId, timestamp, source, geoCohort?, inviteToken?, payload})`; уникальный event ID. События `app_open`, `tutorial_complete`, `attempt_started`, `daily_solved`, `attempt_failed`, `share_requested`, `share_sent`, `invite_open`, `league_joined`, `purchase_confirmed`, `purchase_refunded`. Доход покупки учитывается на сервере. Activation = первое `daily_solved`.

- [ ] Добавить падающие проверки: повтор события не удваивает revenue; поздняя 72ч-когорта исключена из mature metrics; старый пользователь не увеличивает referral acquisition; отказ от напоминаний исключает отправку.
- [ ] Реализовать ежедневные cohort-выгрузки: activation, D1, K72, paid conversion 72ч, rewards/refunds и UA spend. Согласовать один GEO/язык до медиа-теста.
- [ ] Реализовать opt-in и одно напоминание в день не сыгравшим с разрешением; блокировка бота прекращает отправки. Telegram API permission проверяется фактически.
- [ ] Выполнить `npm test -- tests/analytics.test.ts`, `npm run typecheck`; сверить контрольную когорту вручную с выгрузкой.
- [ ] Закоммитить события, расчёт окон и операционную инструкцию отчёта.

## Task 6. Закрытая beta и эксплуатация — неделя 5, 40 часов

**Files:** `tests/e2e/`, конфигурация CI/deploy, резервные копии/health-check/logging, исправления затронутых модулей.

**Consumes:** полный путь задач 1–5.

**Produces:** стенд, production deployment package, инструкция rollback/support и проверенная восстановимость БД. Автоматический deploy в пользовательский аккаунт не подразумевается этим планом.

- [ ] Написать сценарии до исправлений: offline/reconnect, смена дня, первый invite, отказ вступить, покупка и возврат; проверить отсутствие ложного успеха на разрыве сети.
- [ ] Провести 30–50 beta-игроков и не менее 20 полных invite-сценариев. Просмотреть первые 14 daily уровней; скорректировать трудность без изменения правил прошлых результатов.
- [ ] Выполнить нагрузку 100 сессий с одним move/сек; записать p95, ошибки, регион и конфигурацию; критерий p95≤500 мс и errors<1%. При провале оптимизировать или пересмотреть ресурсный бюджет.
- [ ] Выполнить `npm test`, `npm run typecheck`, `npm run build`, `npm run test:e2e`; отдельно native Telegram iOS/Android и восстановление backup на стенде.
- [ ] Закоммитить release candidate, фактический протокол beta и известные ограничения. Нельзя объявлять доказанными retention/K по приёмочным сценариям.

## Task 7. Soft launch и решение — неделя 6, 32 часа

**Files:** конфигурация production, runbook, cohort-отчёт, ограниченные исправления по наблюдаемым сбоям.

**Consumes:** прошедший приёмку release candidate и подтверждённые реквизиты/доступы владельца.

**Produces:** рабочий soft launch и отчёт, где оценки отделены от фактических метрик.

- [ ] Перед выпуском повторить проверки task 6; обозначить версию клиента/сервера и календарь контента.
- [ ] Выпустить в согласованную среду; проверить реальный путь Stars, support и отправку приглашения. Затем стартовать $100 pilot; не тратить следующие $900 до проверки attribution/качества активаций.
- [ ] По mature cohort сверить D1≥30%, K72≥0.20, buyers72≥1%; отдельно рассчитать вклад/ROAS, не объявлять покупку за 99 Stars признаком окупаемости.
- [ ] На неделях 7–8 наблюдать D7 и исправлять только в пределах часов/резерва; существенную переделку оценить отдельно. D30 дождаться, не экстраполировать из D1.
- [ ] Закоммитить итоговый протокол релиза; решение о следующем этапе опирается на измерения и доступный денежный запас.

## Итоговая проверка плана

- Часы: `32+40+40+24+12+40+32 = 220`.
- Пять экранов и tutorial покрыты задачами 1–4; покупки/возвраты — задачей 4; метрики — задачей 5; крайние пользовательские состояния и эксплуатация — задачей 6.
- Серверные интерфейсы не требуют WebSocket, Redis, NFT или платных сторонних сервисов, не включённых в спецификацию.
- `share_sent` — событие отправки, `daily_solved` — активация; определения не смешиваются.
- Выполнение отмечено у проверенных подшагов прототипа и серверного зачёта. Социальные функции, платежи и последующие этапы остаются открытыми.
