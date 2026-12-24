import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sendMail,validEmail,messageFor } from '../server/email.js';
test('validated recipients and safe fixed notification content',()=>{
  assert.equal(validEmail(' Person+abcd@example.com '),'Person+abcd@example.com');
  for(const address of ['no-at','bad\r\n@example.com','a..b@example.com','a@example','a@-example.com']) assert.equal(validEmail(address),null);
  const b={ref:'RB-0123456789ABCDEF',date:'2027-01-01',start_hour:8,end_hour:10,category:'36',title:'https://evil.invalid',admin_note:'private'};
  for(const event of ['submitted','confirmed','cancelled','rejected','pending']){
    const message=messageFor(b,event);
    assert.match(message.body,/RB-0123456789ABCDEF/);
    assert.doesNotMatch(message.body,/evil|private/);
  }
});
test('provider requests and failure states use simulated HTTP only',async()=>{
  const n={id:'test-event',recipient:'recipient@example.test',subject:'Confirmation',body:'Booking reference'};
  let request;
  const fetcher=async (url,options)=>{request={url,...options}; return Response.json({id:'mock-id'});};
  const env={EMAIL_PROVIDER:'resend',RESEND_API_KEY:'fake-no-network',EMAIL_FROM:'office@example.test'};
  assert.deepEqual(await sendMail(n,{env:{},fetcher}),{state:'queued'});
  assert.equal(request,undefined);
  assert.equal((await sendMail(n,{env,fetcher})).state,'accepted');
  assert.equal(request.url,'https://api.resend.com/emails');
  assert.equal(request.headers['Idempotency-Key'],'room-booking/test-event');
  assert.deepEqual(JSON.parse(request.body).to,['recipient@example.test']);
  assert.equal((await sendMail(n,{env,fetcher:async()=>new Response(null,{status:429})})).state,'failed');
  assert.equal((await sendMail(n,{env,fetcher:async()=>{throw Error('network');}})).state,'uncertain');
  assert.equal((await sendMail(n,{env:{EMAIL_PROVIDER:'sendwith',SENDWITH_API_KEY:'mock',EMAIL_FROM:'office@example.test'},fetcher})).state,'accepted');
  assert.equal(JSON.parse(request.body).message.to[0].email,'recipient@example.test');
});
