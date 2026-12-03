import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { once } from 'node:events';

test('patched UUID keeps CommonJS v4 interfaces used by both Google dependency paths',()=>{
  for(const name of ['gaxios','googleapis-common']) {
    const require=createRequire(new URL('../node_modules/'+name+'/package.json',import.meta.url));
    const uuid=require('uuid');
    assert.ok(uuid.validate(uuid.v4()));
    assert.equal(uuid.v4({},new Uint8Array(16)).length,16);
    assert.throws(()=>uuid.v5('fixture',uuid.v5.DNS,new Uint8Array(8),4),RangeError);
  }
});

test('concurrent unauthenticated users cannot receive cached orders or trigger manual refresh',async t=>{
  const {default:app}=await import('../src/app.js');const server=app.listen(0,'127.0.0.1');
  t.after(()=>new Promise(resolve=>server.close(resolve)));await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const responses=await Promise.all(Array.from({length:50},(_,i)=>fetch(base+(i%2?'/api/orders':'/api/orders/refresh'),
    i%2?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})));
  for(const response of responses) {
    assert.equal(response.status,401);
    const body=await response.json();assert.ok(!('items' in body));assert.equal(response.headers.get('set-cookie'),null);
  }
});
