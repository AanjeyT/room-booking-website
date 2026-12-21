import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { makePublic } from '../server/public-api.js';
import { makeOffice } from '../server/office-api.js';
import { minDate, today, addDays } from '../server/common.js';

// A real embedded PostgreSQL engine for schema + workflow checks. The adapter serializes
// transactions on its single connection; production uses a pg connection pool.
test('booking and office workflow against PostgreSQL',async()=>{
  const pglite=new PGlite();
  await pglite.exec(await readFile(new URL('../database/schema.sql',import.meta.url),'utf8'));
  await pglite.exec(await readFile(new URL('../database/schema.sql',import.meta.url),'utf8'));
  let tail=Promise.resolve();
  const db={query:(q,p)=>pglite.query(q,p),
    async connect(){
      let release;
      const previous=tail;
      tail=new Promise(r=>release=r);
      await previous;
      return {query:(q,p)=>pglite.query(q,p),release};
    }};
  const publicApi=makePublic(()=>db), office=makeOffice(()=>db);
  const base='https://booking.example';
  async function request(handler,action,body,query={},headers={}) {
    const url=base+'/api/test?'+new URLSearchParams({action,...query});
    const res=await handler(new Request(url,{method:body===undefined?'GET':'POST',
      headers:{'x-vercel-forwarded-for':'192.0.2.1',...(body===undefined?{}:{'Content-Type':'application/json',origin:base}),...headers},
      ...(body===undefined?{}:{body:JSON.stringify(body)})}));
    return {status:res.status,headers:res.headers,body:res.headers.get('content-type')?.includes('json')?await res.json():await res.text()};
  }
  const api=(a,b,q,h)=>request(publicApi,a,b,q,h);
  const off=(a,b,q,h)=>request(office,a,b,q,h);
  const slot={category:'36',date:minDate(),start:8,end:10,purpose:'Meeting',title:'Test meeting',organiser:'Test User',department:'Test',contact:'test@example.test',attendees:35,notes:''};
  const config=await api('config'); assert.equal(config.status,200); assert.deepEqual(config.body.categories.map(c=>[c.category,c.rooms]),[['36',3],['90',1],['150',1],['250',1],['362',1]]);
  assert.equal((await off('grid',undefined,{date:minDate()})).status,401);
  assert.equal((await api('book',{...slot,date:today()})).status,400);
  assert.equal((await api('book',{...slot,attendees:37})).status,400);
  assert.equal((await api('book',{...slot,start:7})).status,400);
  assert.equal((await api('book',{...slot,start:8.5})).status,400);
  assert.equal((await api('book',{...slot,date:addDays(today(),91)})).status,400);
  const b1=await api('book',slot); assert.equal(b1.status,201,JSON.stringify(b1)); assert.match(b1.body.ref,/^RB-[A-F0-9]{16}$/);
  assert.equal((await api('book',slot)).status,409);
  const b2=await api('book',{...slot,contact:'second@test.invalid'});
  const b3=await api('book',{...slot,contact:'third@test.invalid'});
  assert.equal(b2.status,201); assert.equal(b3.status,201);
  assert.equal((await api('book',{...slot,contact:'fourth@test.invalid'})).status,409);
  assert.equal((await api('availability',undefined,{date:slot.date})).body.free['36'][8],0);
  const personal=await api('status',{ref:b1.body.ref,contact:slot.contact});
  assert.equal(personal.status,200); assert.equal(personal.body.room,null); assert.equal(personal.body.status,'pending');
  assert.equal((await api('status',{ref:b1.body.ref,contact:'not-'+slot.contact})).status,404);
  const single={...slot,category:'90',attendees:65,start:12,end:13};
  const race=await Promise.all([1,2,3,4].map(i=>api('book',{...single,contact:'race'+i+'@test.invalid'})));
  assert.equal(race.filter(x=>x.status===201).length,1);
  assert.equal(race.filter(x=>x.status===409).length,3);
  process.env.INITIAL_ADMIN_USERNAME='testadmin';
  process.env.INITIAL_ADMIN_PASSWORD='Test-password-only-85';
  assert.equal((await off('login',{username:'testadmin',password:'wrong'})).status,401);
  const log=await off('login',{username:'testadmin',password:process.env.INITIAL_ADMIN_PASSWORD});
  assert.equal(log.status,200,JSON.stringify(log.body));
  const cookie=log.headers.get('set-cookie').split(';')[0];
  assert.match(log.headers.get('set-cookie'),/HttpOnly/); assert.match(log.headers.get('set-cookie'),/Secure/);
  const me=await off('me',undefined,{}, {cookie});
  assert.equal(me.status,200); const h={cookie,'x-csrf':me.body.csrf};
  const grid=await off('grid',undefined,{date:slot.date},h); assert.equal(grid.status,200);
  const list=await off('list',undefined,{q:'Test meeting'},h); assert.equal(list.body.bookings.length,4);
  const one=list.body.bookings.find(x=>x.ref===b1.body.ref);
  assert.equal(one.room,'AI-217');
  assert.equal((await off('status',{id:one.id,status:'confirmed'},{},{cookie})).status,403);
  assert.equal((await off('status',undefined,{id:one.id,status:'confirmed'},h)).status,405);
  assert.equal((await off('move',{id:one.id,room:'AI-317'},{},h)).status,409);
  assert.equal((await off('get',undefined,{id:one.id},h)).body.booking.room,'AI-217');
  assert.equal((await off('move',{id:one.id,room:'C-010'},{},h)).status,200);
  assert.equal((await off('get',undefined,{id:one.id},h)).body.booking.room,'C-010');
  assert.equal((await off('status',{id:one.id,status:'confirmed',note:'Approved'},{},h)).status,200);
  const confirmed=await api('status',{ref:b1.body.ref,contact:slot.contact});
  assert.equal(confirmed.body.note,'Approved'); assert.equal(confirmed.body.status,'confirmed'); assert.equal(confirmed.body.room,null);
  assert.equal((await off('status',{id:one.id,status:'rejected'},{},h)).status,400);
  assert.equal((await off('status',{id:one.id,status:'cancelled'},{},h)).status,200);
  assert.equal((await off('move',{id:one.id,room:'AI-217'},{},h)).status,400);
  const note=await off('note',{id:one.id,note:'Cancelled'},{},h); assert.equal(note.status,200);
  const newBooking=await api('book',{...slot,title:'=TEST()',contact:'free@test.invalid'}); assert.equal(newBooking.status,201);
  const csv=await off('export',undefined,{from:slot.date,to:slot.date},h); assert.equal(csv.status,200); assert.match(csv.body,/"'=TEST\(\)"/);
  assert.equal((await off('addadmin',{username:'colleague',password:'Colleague-Password123'},{},h)).status,200);
  assert.equal((await off('password',{old:'bad',new:'New-Password123'},{},h)).status,400);
  assert.equal((await off('password',{old:process.env.INITIAL_ADMIN_PASSWORD,new:'New-Password123'},{},h)).status,200);
  assert.equal((await off('logout',{}, {},h)).status,200);
  assert.equal((await off('me',undefined,{},h)).status,401);
  assert.equal((await off('login',{username:'testadmin',password:process.env.INITIAL_ADMIN_PASSWORD})).status,401);
  assert.equal((await off('login',{username:'testadmin',password:'New-Password123'})).status,200);
  delete process.env.INITIAL_ADMIN_USERNAME;
  delete process.env.INITIAL_ADMIN_PASSWORD;
  await pglite.close();
});
