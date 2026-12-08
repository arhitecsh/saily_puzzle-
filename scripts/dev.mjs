import { spawn } from 'node:child_process';

const port=process.env.WEB_PORT??'5173';
const apiPort=process.env.API_PORT??'5174';
const env={...process.env,NODE_ENV:'development',DEMO_AUTH:process.env.DEMO_AUTH??'1',API_PORT:apiPort,
  APP_ORIGIN:process.env.APP_ORIGIN??`http://127.0.0.1:${port}`};
const children=[];
let stopping=false;
function stop(code=0) {
  if(stopping) return;stopping=true;
  for(const child of children) child.kill('SIGTERM');
  setTimeout(()=>process.exit(code),1500).unref();
}
function launch(args) {
  const child=spawn(process.execPath,args,{stdio:'inherit',env});children.push(child);
  child.on('exit',code=>{if(!stopping) stop(code??1);});
  child.on('error',()=>stop(1));return child;
}
for(const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>stop());
launch(['--watch','src/server/main.ts']);
let ready=false;
for(let i=0;i<300 && !stopping;i++) {
  try {const response=await fetch(`http://127.0.0.1:${apiPort}/api/health`);if(response.ok){ready=true;break;}}
  catch { /* Wait for PostgreSQL and migrations before starting the client. */ }
  await new Promise(resolve=>setTimeout(resolve,100));
}
if(!ready){console.error('API startup timed out.');stop(1);}
else launch(['node_modules/vite/bin/vite.js','--host','127.0.0.1','--port',port,'--strictPort']);
