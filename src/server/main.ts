import { createGameServer } from './app.ts';
import staticFiles from '@fastify/static';
import { resolve } from 'node:path';
import { existsSync } from 'node:fs';

const production=process.env.NODE_ENV==='production';
const origin=(process.env.APP_ORIGIN||process.env.RENDER_EXTERNAL_URL||'http://127.0.0.1:5173').replace(/\/+$/,'');
const port=Number(process.env.PORT??process.env.API_PORT??5174);
if(production && (!process.env.BOT_TOKEN || !process.env.DATABASE_URL || !origin.startsWith('https://'))) {
  throw new Error('Production requires BOT_TOKEN, DATABASE_URL and an HTTPS APP_ORIGIN.');
}
const server=await createGameServer({
  botToken:process.env.BOT_TOKEN,
  botUsername:process.env.BOT_USERNAME,
  webhookSecret:process.env.WEBHOOK_SECRET,
  supportContact:process.env.SUPPORT_CONTACT,
  databaseUrl:process.env.DATABASE_URL,
  dataDir:process.env.DATA_DIR??'.data/postgres',
  origin,
  production,
  demoEnabled:process.env.DEMO_AUTH==='1',
});
if(production && existsSync(resolve('dist'))) {
  await server.app.register(staticFiles,{root:resolve('dist')});
}
for(const signal of ['SIGINT','SIGTERM'] as const) process.once(signal,async()=>{await server.close();process.exit(0);});
await server.app.listen({host:production?'0.0.0.0':'127.0.0.1',port});
console.log(`Daily API ready on port ${port}; ${production?'production':'local'}`);
