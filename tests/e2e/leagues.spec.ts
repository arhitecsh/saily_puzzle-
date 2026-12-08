import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { applyMove } from '../../src/shared/puzzle';

function computeSolution(board: number): number[] {
  let best: number[] | undefined;
  for (let mask = 0; mask < 65536; mask++) {
    let remaining = board;
    const cells: number[] = [];
    for (let i = 0; i < 16; i++) {
      if (mask & (1 << i)) {
        remaining = applyMove(remaining, i, 4);
        cells.push(i);
      }
    }
    if (remaining === 0 && (!best || cells.length < best.length)) best = cells;
  }
  if (!best) throw new Error('Unsolvable board');
  return best;
}

async function solveThroughUi(page: Page, extraPairs: number) {
  await page.getByRole('button', { name: 'Начать дневную задачу' }).click();
  await expect(page.getByTestId('daily-move-count')).toHaveText('0');
  const todayState = await (await page.request.get('/api/today')).json();
  const optimalCells = computeSolution(todayState.attempt.board);
  const moves: number[] = [];
  for (let i = 0; i < extraPairs; i++) moves.push(0, 0);
  moves.push(...optimalCells);

  for (const [idx, cell] of moves.entries()) {
    await page.getByRole('button', { name: new RegExp(`^Ряд ${Math.floor(cell / 4) + 1}, столбец ${(cell % 4) + 1}:`) }).click();
    if (idx < moves.length - 1) {
      await expect(page.getByTestId('daily-move-count')).toHaveText(String(idx + 1));
    }
  }
  await expect(page.getByTestId('daily-result-score')).toBeVisible();
  return optimalCells.length;
}

test('two independent players create a league, share invite link, compare results, survive reload, and handle revoked/invalid links', async ({ browser }) => {
  const contextA = await browser.newContext();
  const contextB = await browser.newContext();
  const pageA = await contextA.newPage();
  const pageB = await contextB.newPage();

  try {
    // Player A enters demo mode, creates a league, solves optimally (100 pts), and gets challenge/league invite URL
    await pageA.goto('/');
    await pageA.getByRole('button', { name: 'Войти в локальный деморежим' }).click();
    await expect(pageA.getByRole('region', { name: 'Лига друзей' })).toBeVisible();
    await pageA.getByLabel('Название лиги').fill('Лига друзей');
    await pageA.getByRole('button', { name: 'Создать лигу' }).click();
    await expect(pageA.getByRole('heading', { name: 'Лига друзей' })).toBeVisible();
    await expect(pageA.getByTestId('standings-row')).toHaveCount(1);

    const optLen = await solveThroughUi(pageA, 0);
    await expect(pageA.getByTestId('daily-result-score')).toHaveText('100');

    await pageA.getByRole('button', { name: 'Бросить вызов' }).click();
    const shareInput = pageA.getByTestId('share-url');
    await expect(shareInput).toBeVisible();
    const inviteUrl = await shareInput.inputValue();
    expect(inviteUrl).toContain('?invite=');

    // Check no horizontal overflow on pageA in current viewport
    expect(await pageA.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    // Player B opens the exact invite URL in a separate context, enters own demo mode
    await pageB.goto(inviteUrl);
    await expect(pageB.getByTestId('invite-banner')).toBeVisible();
    await pageB.getByRole('button', { name: 'Войти в локальный деморежим' }).click();

    // Sees Player A's result & league invite, NOT yet a member before clicking "Вступить"
    const bannerB = pageB.getByTestId('invite-banner');
    await expect(bannerB).toContainText(`${optLen} ход. · 100 очк.`);
    await expect(bannerB).toContainText('Лига «Лига друзей»');
    const bLeagueBefore = await (await pageB.request.get('/api/me/league')).json();
    expect(bLeagueBefore.league).toBeNull();
    await expect(pageB.getByRole('button', { name: 'Создать лигу' })).toBeVisible();

    // Explicit join
    await bannerB.getByRole('button', { name: 'Вступить' }).click();
    await expect(pageB.getByRole('heading', { name: 'Лига друзей' })).toBeVisible();
    await expect(bannerB).toContainText('Ты в этой лиге');
    await expect(pageB.getByTestId('standings-row')).toHaveCount(2);

    // Player B solves the same puzzle with 2 extra reversible moves -> 90 points
    await solveThroughUi(pageB, 1);
    await expect(pageB.getByTestId('daily-result-score')).toHaveText('90');
    await expect(pageB.getByTestId('result-comparison')).toContainText('на 2 ход. больше');

    // Player A refreshes and sees identical server standings
    await pageA.getByRole('button', { name: 'Обновить состояние' }).click();
    const rowsA = pageA.getByTestId('standings-row');
    const rowsB = pageB.getByTestId('standings-row');
    await expect(rowsA).toHaveCount(2);
    await expect(rowsB).toHaveCount(2);
    await expect(rowsA.nth(0)).toContainText('#1');
    await expect(rowsA.nth(0)).toContainText('Это вы');
    await expect(rowsA.nth(0)).toContainText('100');
    await expect(rowsA.nth(1)).toContainText('#2');
    await expect(rowsA.nth(1)).toContainText('90');

    await expect(rowsB.nth(0)).toContainText('#1');
    await expect(rowsB.nth(0)).toContainText('100');
    await expect(rowsB.nth(1)).toContainText('#2');
    await expect(rowsB.nth(1)).toContainText('Это вы');
    await expect(rowsB.nth(1)).toContainText('90');

    // Reload both contexts -> membership, results, and standings survive without doubling
    await Promise.all([pageA.reload(), pageB.reload()]);
    await expect(pageA.getByTestId('daily-result-score')).toHaveText('100');
    await expect(pageB.getByTestId('daily-result-score')).toHaveText('90');
    await expect(pageA.getByTestId('standings-row')).toHaveCount(2);
    await expect(pageB.getByTestId('standings-row')).toHaveCount(2);

    // Check no horizontal overflow on pageB in current viewport
    expect(await pageB.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    // Player A revokes invites; opening revoked or corrupted invite in a third fresh context still allows personal play
    await pageA.getByRole('button', { name: 'Отозвать приглашение' }).click();
    await expect(pageA.getByRole('status')).toContainText('отозваны');

    const contextC = await browser.newContext();
    const pageC = await contextC.newPage();
    try {
      await pageC.goto(inviteUrl);
      await pageC.getByRole('button', { name: 'Войти в локальный деморежим' }).click();
      await expect(pageC.getByTestId('invite-banner')).toContainText('отозвано');
      await expect(pageC.getByRole('button', { name: 'Начать дневную задачу' })).toBeEnabled();

      await pageC.goto('/?invite=invalid_token_123');
      await expect(pageC.getByTestId('invite-banner')).toContainText('не найдено');
      await expect(pageC.getByRole('button', { name: 'Начать дневную задачу' })).toBeEnabled();
    } finally {
      await contextC.close();
    }
  } finally {
    await contextA.close();
    await contextB.close();
  }
});

test('clipboard unavailability falls back cleanly without claiming link copied', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: () => Promise.reject(new Error('Clipboard blocked')) },
    });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Войти в локальный деморежим' }).click();
  await page.getByLabel('Название лиги').fill('Проверка буфера');
  await page.getByRole('button', { name: 'Создать лигу' }).click();
  await page.getByRole('button', { name: 'Пригласить в лигу' }).click();
  const box = page.getByTestId('league-share-box');
  await expect(box).toContainText('Скопируй ссылку вручную');
  await expect(box).not.toContainText('Ссылка скопирована');
  await expect(page.getByTestId('league-invite-url')).toHaveValue(/\?invite=/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
