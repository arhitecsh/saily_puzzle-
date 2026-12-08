import { expect, test } from '@playwright/test';

test('learns the rule, plays a full puzzle and keeps the result after reload', async ({page}) => {
  await page.goto('/?practice=1');
  await expect(page.getByRole('heading', {name: 'Один тап. Целый крест.'})).toBeVisible();
  await page.getByRole('button', {name: 'Ряд 2, столбец 2: горит'}).click();
  await page.getByRole('button', {name: 'Попробовать самому'}).click();
  await expect(page.getByRole('heading', {name: 'Теперь — твой ход.'})).toBeVisible();
  await page.getByRole('button', {name: 'Ряд 1, столбец 1: горит'}).click();
  await page.getByRole('button', {name: 'Начать задачу'}).click();
  await expect(page.getByRole('heading', {name: 'Погаси поле.'})).toBeVisible();
  await page.getByRole('button', {name: 'Ряд 1, столбец 1: погашено'}).click();
  await expect(page.getByTestId('move-count')).toHaveText('1');
  await page.reload();
  await expect(page.getByTestId('move-count')).toHaveText('1');
  await page.getByRole('button', {name: 'Ряд 1, столбец 1: горит'}).click();
  await page.getByRole('button', {name: 'Ряд 2, столбец 2: погашено'}).click();
  await page.getByRole('button', {name: /^Ряд 2, столбец 3:/} ).click();
  await page.getByRole('button', {name: /^Ряд 3, столбец 3:/} ).click();
  await expect(page.getByRole('heading', {name: 'Красиво погашено.'})).toBeVisible();
  await expect(page.getByTestId('result-score')).toHaveText('90');
  await expect(page.getByTestId('result-moves')).toHaveText('5');
  await page.reload();
  await expect(page.getByTestId('result-score')).toHaveText('90');
  await page.getByRole('button', {name: 'Следующая задача'}).click();
  await expect(page.getByTestId('move-count')).toHaveText('0');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('can finish with keyboard and show the move-limit result', async ({page}) => {
  await page.addInitScript(() => localStorage.setItem('dpl-prototype-v1', JSON.stringify({
    version: 1, tutorialComplete: true, puzzleIndex: 0, moves: Array(49).fill(0),
  })));
  await page.goto('/?practice=1');
  await expect(page.getByTestId('move-count')).toHaveText('49');
  const cell = page.getByRole('button', {name: 'Ряд 1, столбец 1: горит'});
  await cell.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', {name: 'Попробуем ещё?'})).toBeVisible();
  await expect(page.getByTestId('result-score')).toHaveText('0');
  await expect(page.getByTestId('result-moves')).toHaveText('50');
});

test('still plays when browser storage is unavailable', async ({page}) => {
  await page.addInitScript(() => {
    Storage.prototype.getItem = () => { throw new Error('storage disabled'); };
    Storage.prototype.setItem = () => { throw new Error('storage disabled'); };
  });
  await page.goto('/?practice=1');
  await expect(page.getByRole('heading', {name: 'Один тап. Целый крест.'})).toBeVisible();
  await expect(page.getByRole('status')).toContainText('Прогресс не сохраняется');
});

test('a second tab follows a solved attempt without overwriting it', async ({page, context}) => {
  await page.goto('/?practice=1');
  await page.evaluate(() => localStorage.setItem('dpl-prototype-v1', JSON.stringify({
    version: 1, tutorialComplete: true, puzzleIndex: 0, moves: [],
  })));
  await page.reload();
  const second = await context.newPage();
  await second.goto('/?practice=1');
  for (const [row, col] of [[2,2],[2,3],[3,3]]) {
    await page.getByRole('button', {name: new RegExp(`^Ряд ${row}, столбец ${col}:`)}).click();
  }
  await expect(second.getByTestId('result-score')).toHaveText('100');
  await second.reload();
  await expect(second.getByTestId('result-score')).toHaveText('100');
  await page.reload();
  await expect(page.getByTestId('result-score')).toHaveText('100');
  await second.close();
});

test('small game captions have readable contrast', async ({page}) => {
  await page.goto('/?practice=1');
  const contrasts = await page.evaluate(() => {
    function rgb(value: string) { return value.match(/[\d.]+/g)!.slice(0,3).map(Number); }
    function luminance(channels: number[]) {
      const linear = channels.map(v => v/255 <= .04045 ? v/255/12.92 : ((v/255+.055)/1.055)**2.4);
      return linear[0]*.2126 + linear[1]*.7152 + linear[2]*.0722;
    }
    return ['.board-stats','.tutorial-caption'].map(selector => {
      const el = document.querySelector(selector)!;
      let background = el;
      while (getComputedStyle(background).backgroundColor === 'rgba(0, 0, 0, 0)' && background.parentElement) background = background.parentElement;
      const a = luminance(rgb(getComputedStyle(el).color));
      const b = luminance(rgb(getComputedStyle(background).backgroundColor));
      return {selector, ratio:(Math.max(a,b)+.05)/(Math.min(a,b)+.05)};
    });
  });
  for (const result of contrasts) expect(result.ratio, result.selector).toBeGreaterThanOrEqual(4.5);
});
