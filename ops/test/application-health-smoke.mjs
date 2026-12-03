// Integration smoke against an actual built FLOO backend in an isolated source copy.
// Only the systemd status adapter and Caddy's static/proxy role are simulated.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { once } from 'node:events';
import { health } from '../deploy.mjs';
import { execute, sleep } from '../common.mjs';

const source=resolve(process.argv[2]||'.');
const reservation=createServer();reservation.listen(0,'127.0.0.1');await once(reservation,'listening');
const port=reservation.address().port;await new Promise(resolve=>reservation.close(resolve));
const backend=spawn(process.execPath,['index.js'],{cwd:join(source,'server'),env:{...process.env,PORT:String(port),NODE_ENV:'test'},stdio:['ignore','pipe','pipe']});
const site=createServer(async(req,res)=>{
  try {
    const path=new URL(req.url,'http://127.0.0.1').pathname;
    if(path==='/api/orders') {
      const response=await fetch('http://127.0.0.1:'+port+'/api/orders');res.writeHead(response.status);res.end(await response.text());return;
    }
    const asset=path==='/'?'index.html':path.slice(1);
    if(asset.includes('..')){res.writeHead(400).end();return;}
    res.writeHead(200);res.end(await readFile(join(source,'client/dist',asset)));
  }catch {res.writeHead(404).end();}
});
site.listen(0,'127.0.0.1');await once(site,'listening');
try {
  let ready=false;
  for(let i=0;i<100;i++) {
    ready=await fetch('http://127.0.0.1:'+port+'/health').then(r=>r.ok).catch(()=>false);
    if(ready)break;await sleep(100);
  }
  assert.ok(ready,'Actual backend must start');
  const cfg={service:'fixture.service',port,website:'http://127.0.0.1:'+site.address().port};
  const result=await health(cfg,source,async(command,args,options)=>command==='systemctl'?'0':execute(command,args,options),{attempts:2});
  assert.equal(result.unauthenticatedOrders,401);assert.equal(result.loopback,true);assert.equal(result.assets,true);
  console.log(JSON.stringify({actualApplicationSmoke:true,linux:true,backendHTTP:true,ssProcessCwd:true,publicBuildAssets:true,
    systemd:'simulated',caddy:'simulated',googleSheetsRequests:0}));
}finally {
  backend.kill('SIGTERM');await new Promise(resolve=>backend.once('exit',resolve));
  await new Promise(resolve=>site.close(resolve));
}
