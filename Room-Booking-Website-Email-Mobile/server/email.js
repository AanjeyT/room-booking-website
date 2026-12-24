import { cfg, one, rows, token, timeLabel } from './common.js';

const emailPattern=/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
export function validEmail(v) {
  if(typeof v!=='string') return null;
  const e=v.trim();
  if(e.length>254 || !emailPattern.test(e)) return null;
  const local=e.split('@')[0];
  if(local.length>64||local.startsWith('.')||local.endsWith('.')||local.includes('..')) return null;
  return e;
}

const labels={
  submitted:['Request received','Your booking request has been received and is awaiting office approval. Your selected hours are held.'],
  confirmed:['Booking confirmed','The office has confirmed your booking.'],
  cancelled:['Booking cancelled','Your booking has been cancelled and the reserved time has been released.'],
  rejected:['Booking not approved','The office has not approved your booking and the reserved time has been released.'],
  pending:['Booking awaiting approval','Your booking has been returned to pending status and is awaiting further approval.']
};
// Fixed text prevents the public booking form from becoming a free-form email relay.
// Never include other booking data or untrusted notes in the email.
export function messageFor(b,event) {
  const [label,description]=labels[event];
  const date=new Date(b.date+'T00:00:00Z').toLocaleDateString('en-IN',{weekday:'long',day:'numeric',month:'long',year:'numeric',timeZone:'UTC'});
  const room=event==='confirmed'&&cfg.showRoomWhenConfirmed&&b.room ? '\nRoom: '+b.room : '';
  return {
    subject:label+' | '+b.ref+' | '+cfg.org,
    body:`Hello,\n\n${description}\n\nReference: ${b.ref}\nDate: ${date}\nTime: ${timeLabel(b.start_hour,b.end_hour)} (IST)\nRequested venue: ${b.category} seats${room}\n\nVisit the Room & Auditorium Booking website and use your reference and booking email to check current status.\n\nRegards,\n${cfg.org} — Room & Auditorium Booking Office\n\nIf you did not make this request, you may ignore this automated message.`
  };
}
export async function queueEmail(db,b,event) {
  const recipient=validEmail(b.email);
  if(!recipient) return null; // old bookings, intentionally no retroactive email
  const {subject,body}=messageFor(b,event);
  const id=token(16);
  await db.query('INSERT INTO email_notifications(id,booking_id,event,recipient,subject,body) VALUES($1,$2,$3,$4,$5,$6)',[id,b.id,event,recipient,subject,body]);
  return id;
}

function mailConfig(env=process.env) {
  const provider=env.EMAIL_PROVIDER || (env.RESEND_API_KEY?'resend':env.SENDWITH_API_KEY?'sendwith':'');
  const from=validEmail(env.EMAIL_FROM), office=validEmail(env.EMAIL_OFFICE_COPY);
  const key=provider==='resend'?env.RESEND_API_KEY:provider==='sendwith'?env.SENDWITH_API_KEY:null;
  return key&&from?{provider,from,office,key}:null;
}
// Use the provider's HTTP API in Vercel functions. Provider acceptance is not inbox delivery.
export async function sendMail(n, {env=process.env,fetcher=fetch}={}) {
  const m=mailConfig(env);
  if(!m) return {state:'queued'};
  const bcc=m.office&&m.office.toLowerCase()!==n.recipient.toLowerCase()?m.office:null;
  const resend=m.provider==='resend';
  const payload=resend?{
    from:cfg.org+' Booking Office <'+m.from+'>',to:[n.recipient],subject:n.subject,text:n.body,
    ...(bcc?{bcc:[bcc]}:{})
  }:{
    message:{from:{email:m.from,name:cfg.org+' Booking Office'},to:[{email:n.recipient}],subject:n.subject,body:n.body,
      ...(bcc?{bcc:[{email:bcc}]}:{})}
  };
  const headers={'Authorization':'Bearer '+m.key,'Content-Type':'application/json'};
  if(resend) headers['Idempotency-Key']='room-booking/'+n.id;
  let response;
  try {
    response=await fetcher(resend?'https://api.resend.com/emails':'https://www.sendwith.email/api/send',{
      method:'POST',headers,body:JSON.stringify(payload),signal:AbortSignal.timeout(8000),redirect:'error'
    });
  } catch { return {state:'uncertain'}; }
  if(!response.ok) return {state:response.status>=500?'uncertain':'failed'};
  const data=await response.json().catch(()=>({}));
  if(data.error || data.success===false) return {state:'failed'};
  return {state:'accepted',providerId:typeof data.id==='string'?data.id:null};
}

// A single claim prevents parallel retries. An interrupted send becomes uncertain after 2 minutes.
// Retry is restricted to the latest event for that booking and cannot re-send an accepted email.
export async function deliverEmail(db,id,sender=sendMail) {
  if(!id) return 'not_applicable';
  let n;
  try {
    n=await one(db,`UPDATE email_notifications n SET state='sending',attempts=attempts+1,attempted_at=now()
      WHERE n.id=$1 AND (n.state IN ('queued','failed','uncertain') OR (n.state='sending' AND n.attempted_at<now()-interval '2 minutes'))
      AND NOT EXISTS (SELECT 1 FROM email_notifications later WHERE later.booking_id=n.booking_id
        AND (later.created_at,later.id)>(n.created_at,n.id))
      RETURNING n.*`,[id]);
    if(!n) {
      const existing=await one(db,'SELECT state FROM email_notifications WHERE id=$1',[id]);
      return existing?.state||'not_applicable';
    }
    const outcome=await sender(n);
    const state=['accepted','queued','failed','uncertain'].includes(outcome.state)?outcome.state:'failed';
    await db.query(`UPDATE email_notifications SET state=$1::varchar,provider_id=$2,accepted_at=CASE WHEN $1::varchar='accepted' THEN now() ELSE NULL END WHERE id=$3 AND state='sending'`,
      [state,outcome.providerId||null,id]);
    return state;
  } catch(e) {
    console.error('Notification dispatch failure:',e.code||e.name);
    if(n) await db.query("UPDATE email_notifications SET state='uncertain' WHERE id=$1 AND state='sending'",[id]).catch(()=>{});
    return 'uncertain';
  }
}
export async function notificationHistory(db,bookingId) {
  return rows(db,`SELECT id,event,CASE WHEN state='sending' AND attempted_at<now()-interval '2 minutes' THEN 'uncertain' ELSE state END AS state,attempts,created_at,accepted_at
      FROM email_notifications WHERE booking_id=$1 ORDER BY created_at DESC,id DESC`,[bookingId]);
}
export async function supersedePending(db,bookingId) {
  await db.query("UPDATE email_notifications SET state='superseded' WHERE booking_id=$1 AND state IN ('queued','failed','uncertain')",[bookingId]);
}
