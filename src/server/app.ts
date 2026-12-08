import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { randomBytes, randomUUID } from 'node:crypto';
import { openDatabase } from './db.ts';
import { csrfFor, digest, equalSecret, SESSION_TTL, validateInitData } from './auth.ts';
import { dailyService, DailyError } from './daily.ts';
import { leagueService } from './leagues.ts';
import { createTelegramBotClient, type TelegramUpdate } from './telegram-bot.ts';
import type { SignedIn } from '../shared/daily.ts';

export interface ServerOptions {
  botToken?: string;
  botUsername?: string;
  webhookSecret?: string;
  supportContact?: string;
  telegramFetch?: typeof fetch;
  dataDir?: string;
  databaseUrl?: string;
  origin: string;
  production?: boolean;
  demoEnabled?: boolean;
  now?: () => number;
}

export async function createGameServer(options: ServerOptions) {
  if(options.production && options.demoEnabled) throw new Error('Demo authentication is forbidden in production');
  const now=options.now??Date.now;
  const db=await openDatabase(options);
  const app = Fastify({bodyLimit:32768,logger:false,ajv:{customOptions:{removeAdditional:false,coerceTypes:false}}});
  app.addHook('onClose',()=>db.close());
  await app.register(cookie);
  await app.register(rateLimit,{
    max:180,
    timeWindow:60000,
    keyGenerator: request => request.cookies.dpl_session || request.ip,
  });
  const daily=dailyService(db,now);
  const botClient=createTelegramBotClient({
    botToken: options.botToken,
    botUsername: options.botUsername,
    origin: options.origin,
    supportContact: options.supportContact,
    fetchImpl: options.telegramFetch,
  });
  const leagues=leagueService(db,now,options.origin,options.botUsername,botClient);
  // Catch up after downtime, then finalize absent players without waiting for another visit.
  await daily.expireDue();
  let sweeping: Promise<void> | null = null;
  const expiryTimer=setInterval(()=>{
    if(!sweeping) sweeping=daily.expireDue().catch(()=>{console.error('Daily expiration failed; will retry.');}).finally(()=>{sweeping=null;});
  },30000);
  expiryTimer.unref();
  app.addHook('onClose',async()=>{clearInterval(expiryTimer);await sweeping;});
  app.addHook('onRequest',async (request,reply)=>{
    reply.header('Cache-Control','no-store');
    reply.header('X-Content-Type-Options','nosniff');
    if(request.method!=='GET' && request.method!=='HEAD' && request.url!=='/api/telegram/webhook' && request.headers.origin!==options.origin) {
      throw new DailyError(403,'ORIGIN','Недопустимый источник запроса.');
    }
  });
  app.setErrorHandler((error,request,reply)=>{
    if(error instanceof DailyError) {
      reply.status(error.status).send({error:{code:error.code,message:error.message},...(error.attempt?{attempt:error.attempt}:{})});return;
    }
    const statusCode=error && typeof error==='object' && 'statusCode' in error?error.statusCode:500;
    const status=typeof statusCode==='number' && statusCode>=400 && statusCode<500?statusCode:500;
    reply.status(status).send({error:{code:status===400?'BAD_REQUEST':status===429?'RATE_LIMIT':'SERVER_ERROR',
      message:status===400?'Некорректный запрос.':status===429?'Слишком много запросов. Попробуйте позже.':'Сервис временно недоступен.'}});
  });

  async function identity(request: FastifyRequest, csrf=false): Promise<SignedIn> {
    const token=request.cookies.dpl_session;
    if(!token || !/^[\w-]{43}$/.test(token)) throw new DailyError(401,'UNAUTHORIZED','Войдите в игру заново.');
    const result=await db.query<{id:string;first_name:string;provider:'telegram'|'demo';expires_at:string}>(
      'SELECT u.*,s.expires_at FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id_hash=$1',[digest(token)]);
    const row=result.rows[0];
    if(!row || Number(row.expires_at)<=now()) throw new DailyError(401,'UNAUTHORIZED','Сессия истекла. Войдите заново.');
    if(csrf && !equalSecret(String(request.headers['x-csrf-token']??''),csrfFor(token))) throw new DailyError(403,'CSRF','Обновите страницу перед продолжением.');
    return {user:{id:row.id,firstName:row.first_name,provider:row.provider},csrfToken:csrfFor(token)};
  }
  async function issue(reply:FastifyReply,user:SignedIn['user']) {
    const token=randomBytes(32).toString('base64url');
    await db.transaction(async tx=>{
      await tx.query('INSERT INTO users(id,provider,first_name) VALUES($1,$2,$3) ON CONFLICT(id) DO UPDATE SET first_name=EXCLUDED.first_name',[user.id,user.provider,user.firstName]);
      await tx.query('INSERT INTO sessions(id_hash,user_id,expires_at) VALUES($1,$2,$3)',[digest(token),user.id,now()+SESSION_TTL]);
      await tx.query('DELETE FROM sessions WHERE expires_at<=$1',[now()]);
    });
    reply.setCookie('dpl_session',token,{httpOnly:true,secure:options.production??false,sameSite:'lax',path:'/',maxAge:SESSION_TTL/1000});
    return {user,csrfToken:csrfFor(token)} satisfies SignedIn;
  }
  app.get('/api/health',async()=>({ok:true}));
  app.get('/api/config',async()=>({telegramConfigured:Boolean(options.botToken),demoEnabled:Boolean(options.demoEnabled),botUsername:options.botUsername?.trim()||null}));
  app.get('/api/session',async request=>identity(request));
  app.post<{Body:{initData:string}}>('/api/session',{schema:{body:{type:'object',additionalProperties:false,required:['initData'],properties:{initData:{type:'string',minLength:1,maxLength:16384}}}}},async(request,reply)=>{
    if(!options.botToken) throw new DailyError(503,'TELEGRAM_NOT_CONFIGURED','Telegram-вход ещё не настроен.');
    let user;
    try {
      try {user=validateInitData(request.body.initData,options.botToken,now());}
      catch {
        // A reload can reuse an old launch only with a still-valid session for that signed user.
        const signed=validateInitData(request.body.initData,options.botToken,now(),Infinity);
        const existing=await identity(request);
        if(existing.user.id!==`telegram:${signed.id}`) throw new Error('Different launch identity');
        return existing;
      }
    }
    catch {throw new DailyError(401,'INVALID_TELEGRAM','Не удалось подтвердить Telegram-вход. Откройте игру из бота заново.');}
    try {
      const existing=await identity(request);
      if(existing.user.id===`telegram:${user.id}`) return existing;
    } catch { /* A fresh signed launch can create a session. */ }
    return issue(reply,{id:`telegram:${user.id}`,provider:'telegram',firstName:user.firstName});
  });
  if(options.demoEnabled) app.post('/api/session/demo',async(request,reply)=>issue(reply,{id:`demo:${randomUUID()}`,provider:'demo',firstName:'Локальный игрок'}));
  app.get('/api/today',async request=>daily.today((await identity(request)).user.id));
  app.post<{Body:{puzzleId:string;inviteToken?:string}}>('/api/attempts',{schema:{body:{type:'object',additionalProperties:false,required:['puzzleId'],properties:{puzzleId:{type:'string',minLength:1,maxLength:80},inviteToken:{type:'string',minLength:1,maxLength:128}}}}},async request=>daily.start((await identity(request,true)).user.id,request.body.puzzleId,request.body.inviteToken));
  app.get<{Params:{id:string}}>('/api/attempts/:id',async request=>daily.get((await identity(request)).user.id,request.params.id));
  app.post<{Params:{id:string};Body:{sequence:number;cell:number}}>('/api/attempts/:id/moves',{schema:{body:{type:'object',additionalProperties:false,required:['sequence','cell'],properties:{sequence:{type:'integer',minimum:1,maximum:50},cell:{type:'integer',minimum:0,maximum:15}}}}},async request=>daily.move((await identity(request,true)).user.id,request.params.id,request.body.sequence,request.body.cell));

  app.get('/api/me/league',async request=>leagues.getMyLeague((await identity(request)).user.id));
  app.post<{Body:{name:string}}>('/api/leagues',{schema:{body:{type:'object',additionalProperties:false,required:['name'],properties:{name:{type:'string',minLength:1,maxLength:120}}}}},async request=>leagues.createLeague((await identity(request,true)).user.id,request.body.name));
  app.post<{Params:{id:string};Body:{name:string}}>('/api/leagues/:id/rename',{schema:{body:{type:'object',additionalProperties:false,required:['name'],properties:{name:{type:'string',minLength:1,maxLength:120}}}}},async request=>leagues.renameLeague((await identity(request,true)).user.id,request.params.id,request.body.name));
  app.post<{Params:{id:string}}>('/api/leagues/:id/leave',{schema:{body:{type:'object',additionalProperties:false,properties:{}}}},async request=>leagues.leaveLeague((await identity(request,true)).user.id,request.params.id));
  app.post<{Params:{id:string};Body:{rotate?:boolean}}>('/api/leagues/:id/invites/revoke',{schema:{body:{type:'object',additionalProperties:false,properties:{rotate:{type:'boolean'}}}}},async request=>leagues.revokeLeagueInvites((await identity(request,true)).user.id,request.params.id,Boolean(request.body.rotate)));
  app.get<{Params:{id:string};Querystring:{week?:string}}>('/api/leagues/:id/standings',async request=>leagues.getStandings((await identity(request)).user.id,request.params.id,request.query.week));

  app.post<{Body:{leagueId?:string;puzzleId:string}}>('/api/invites',{schema:{body:{type:'object',additionalProperties:false,required:['puzzleId'],properties:{leagueId:{type:'string',minLength:1,maxLength:80},puzzleId:{type:'string',minLength:1,maxLength:80}}}}},async request=>leagues.createInvite((await identity(request,true)).user.id,request.body));
  app.get<{Params:{token:string}}>('/api/invites/:token',async request=>leagues.getInviteContext((await identity(request)).user.id,request.params.token));
  app.post<{Params:{token:string}}>('/api/invites/:token/join',{schema:{body:{type:'object',additionalProperties:false,properties:{}}}},async request=>leagues.joinByInvite((await identity(request,true)).user.id,request.params.token));
  app.post<{Params:{token:string}}>('/api/invites/:token/revoke',{schema:{body:{type:'object',additionalProperties:false,properties:{}}}},async request=>leagues.revokeInvite((await identity(request,true)).user.id,request.params.token));

  app.post('/api/telegram/webhook', async request => {
    if (options.webhookSecret) {
      const provided = String(request.headers['x-telegram-bot-api-secret-token'] ?? '');
      if (!equalSecret(provided, options.webhookSecret)) {
        throw new DailyError(401, 'UNAUTHORIZED', 'Недействительный секрет webhook.');
      }
    }
    await botClient.handleUpdate((request.body ?? {}) as TelegramUpdate);
    return { ok: true };
  });

  return {app, close:()=>app.close()};
}
