import { expect,test } from '@playwright/test';
import { signedInitData } from '../fixtures/telegram';
import { randomInt } from 'node:crypto';
import { applyMove } from '../../src/shared/puzzle';

test('Telegram-authenticated daily play survives reload and ignores local game tampering',async({page})=>{
  const initData=signedInitData(randomInt(10000000,90000000),Date.now());
  await page.addInitScript(data=>{Object.assign(window,{Telegram:{WebApp:{initData:data}}});},initData);
  await page.goto('/');
  await expect(page.getByText('Telegram · Тест')).toBeVisible();
  await page.getByRole('button',{name:'Начать дневную задачу'}).click();
  await page.getByRole('button',{name:/^Ряд 1, столбец 1:/}).click();
  await expect(page.getByTestId('daily-move-count')).toHaveText('1');
  await page.evaluate(()=>{
    localStorage.clear();
    localStorage.setItem('dpl-prototype-v1',JSON.stringify({version:1,tutorialComplete:true,puzzleIndex:0,moves:[5,6,10],points:999}));
  });
  await page.reload();
  await expect(page.getByTestId('daily-move-count')).toHaveText('1');
  await expect(page.getByRole('button',{name:'Начать дневную задачу'})).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('retries the same move after the committed response is lost',async({page})=>{
  await page.goto('/');
  await page.getByRole('button',{name:'Войти в локальный деморежим'}).click();
  await page.getByRole('button',{name:'Начать дневную задачу'}).click();
  let lose=true;
  await page.route('**/api/attempts/*/moves',async route=>{
    if(lose){lose=false;await route.fetch();await route.abort('failed');}
    else await route.continue();
  });
  await page.getByRole('button',{name:/^Ряд 1, столбец 1:/}).click();
  await expect(page.getByRole('button',{name:'Повторить ход'})).toBeVisible();
  await expect(page.getByTestId('daily-move-count')).toHaveText('0');
  await page.getByRole('button',{name:'Повторить ход'}).click();
  await expect(page.getByTestId('daily-move-count')).toHaveText('1');
  await page.reload();
  await expect(page.getByTestId('daily-move-count')).toHaveText('1');
});

test('invalid Telegram launch data does not silently enter demo mode',async({page})=>{
  await page.addInitScript(()=>Object.assign(window,{Telegram:{WebApp:{initData:'user=fake&hash=bad'}}}));
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('Не удалось подтвердить Telegram-вход');
  await expect(page.getByRole('button',{name:'Войти в локальный деморежим'})).toHaveCount(0);
});

test('a new Telegram launch replaces a demo profile and rejects tampering despite its cookie',async({page})=>{
  await page.goto('/');
  await page.getByRole('button',{name:'Войти в локальный деморежим'}).click();
  await page.getByRole('button',{name:'Начать дневную задачу'}).click();
  const user=randomInt(10000000,90000000);
  const raw=signedInitData(user,Date.now());
  await page.evaluate(data=>{location.hash=`tgWebAppData=${encodeURIComponent(data)}`;},raw);
  await page.reload();
  await expect(page.getByText('Telegram · Тест')).toBeVisible();
  expect((await (await page.request.get('/api/session')).json()).user.id).toBe(`telegram:${user}`);
  const secondUser=user+1;
  await page.evaluate(data=>{location.hash=`tgWebAppData=${encodeURIComponent(data)}`;},signedInitData(secondUser,Date.now()));
  await page.reload();
  await expect(page.getByText('Telegram · Тест')).toBeVisible();
  expect((await (await page.request.get('/api/session')).json()).user.id).toBe(`telegram:${secondUser}`);
  await page.evaluate(()=>{location.hash='tgWebAppData=hash%3Dbad';});
  await page.reload();
  await expect(page.getByRole('alert')).toContainText('Не удалось подтвердить Telegram-вход');
  await expect(page.getByTestId('daily-move-count')).toHaveCount(0);
});

test('solves the daily puzzle, saves the result and resolves another tab conflict',async({page,context})=>{
  await page.goto('/');
  await page.getByRole('button',{name:'Войти в локальный деморежим'}).click();
  await page.getByRole('button',{name:'Начать дневную задачу'}).click();
  const second=await context.newPage();await second.goto('/');
  await expect(second.getByTestId('daily-move-count')).toHaveText('0');
  await page.getByRole('button',{name:/^Ряд 1, столбец 1:/}).click();
  await expect(page.getByTestId('daily-move-count')).toHaveText('1');
  await second.getByRole('button',{name:/^Ряд 1, столбец 2:/}).click();
  await expect(second.getByTestId('daily-move-count')).toHaveText('1');
  await expect(second.getByRole('alert')).toContainText('Попытка уже обновлена');
  const state=await (await page.request.get('/api/today')).json();
  let solution:number[]=[];
  for(let mask=0;mask<65536;mask++) {
    let board=state.attempt.board;const cells:number[]=[];
    for(let i=0;i<16;i++) if(mask & (1<<i)){board=applyMove(board,i,4);cells.push(i);}
    if(board===0){solution=cells;break;}
  }
  expect(solution.length).toBeGreaterThan(0);
  for(const [i,cell] of solution.entries()) {
    await page.getByRole('button',{name:new RegExp(`^Ряд ${Math.floor(cell/4)+1}, столбец ${cell%4+1}:`)}).click();
    if(i<solution.length-1) await expect(page.getByTestId('daily-move-count')).toHaveText(String(i+2));
  }
  const result=await (await page.request.get('/api/today')).json();
  expect(result.attempt.status).toBe('solved');
  await expect(page.getByTestId('daily-result-score')).toHaveText(String(result.attempt.points));
  await page.reload();
  await expect(page.getByTestId('daily-result-score')).toHaveText(String(result.attempt.points));
  await expect(page.getByRole('button',{name:'Начать дневную задачу'})).toHaveCount(0);
});
