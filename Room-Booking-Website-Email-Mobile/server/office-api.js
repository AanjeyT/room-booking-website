import { cfg, fail, json, protect, database, rows, one, transaction, token, hash, secureEqual, passwordHash, verifyPassword, validPassword, validUser, str, body, getOnly, today, minDate, maxDate, validDate, closedReason, timeLabel, clientIp, lockBookings, claimRoom, rateLimit, idOf, bookingSql, booking, shape } from './common.js';

import { queueEmail, deliverEmail, notificationHistory, supersedePending, sendMail } from './email.js';

const COOKIE='rb_admin';
const active=b=>['pending','confirmed'].includes(b.status);
function sessionCookie(req,value,age=43200) {
  return COOKIE+'='+value+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+age+(new URL(req.url).protocol==='https:'?'; Secure':'');
}
const cookieToken=req=>req.headers.get('cookie')?.split(';').map(x=>x.trim()).find(x=>x.startsWith(COOKIE+'='))?.slice(COOKIE.length+1)||'';
async function login(db,req,b) {
  const username=str(b.username,50), password=b.password;
  if(!validUser(username)||typeof password!=='string'||password.length>256||!password) fail('Wrong username or password.',401);
  await rateLimit(db,'login:ip:'+clientIp(req),15,15);
  await rateLimit(db,'login:user:'+hash(username.toLowerCase()),8,15);
  let admin=await one(db,'SELECT username,pass_hash FROM admins WHERE username=$1',[username]);
  if(!admin) {
    // Bootstrap only if no administrator exists; require both environment secrets.
    const u=process.env.INITIAL_ADMIN_USERNAME, p=process.env.INITIAL_ADMIN_PASSWORD;
    if(validUser(u||'')&&validPassword(p)&&secureEqual(username,u)&&secureEqual(password,p)) {
      admin=await transaction(db,async c=>{
        await c.query('SELECT pg_advisory_xact_lock(4321942)');
        const n=await one(c,'SELECT count(*)::int AS n FROM admins');
        if(n.n===0) return await one(c,'INSERT INTO admins(username,pass_hash) VALUES($1,$2) RETURNING username,pass_hash',[username,await passwordHash(password)]);
        return await one(c,'SELECT username,pass_hash FROM admins WHERE username=$1',[username]);
      });
    }
  }
  // Run the costly hash even on an unknown user to reduce timing differences.
  const dummy='scrypt$00000000000000000000000000000000$'+'0'.repeat(128);
  if(!await verifyPassword(password,admin?.pass_hash||dummy)||!admin) fail('Wrong username or password.',401);
  const value=token(), csrf=token(24);
  await transaction(db,async c=>{
    await c.query('DELETE FROM admin_sessions WHERE expires_at<=now()');
    const previous=cookieToken(req);
    if(previous) await c.query('DELETE FROM admin_sessions WHERE token_hash=$1',[hash(previous)]);
    await c.query("INSERT INTO admin_sessions(token_hash,username,csrf,expires_at) VALUES($1,$2,$3,now()+interval '12 hours')",[hash(value),username,csrf]);
  });
  return json({ok:true},200,{'Set-Cookie':sessionCookie(req,value)});
}
async function session(db,req) {
  const raw=cookieToken(req);
  if(!/^[a-f0-9]{64}$/.test(raw)) fail('Please log in again.',401);
  const tokenHash=hash(raw);
  return await one(db,'SELECT username,csrf,token_hash FROM admin_sessions WHERE token_hash=$1 AND expires_at>now()',[tokenHash])||fail('Please log in again.',401);
}
async function freeRooms(db,b) {
  return rows(db,`SELECT r.id,r.name,r.capacity,r.category FROM rooms r WHERE r.active AND r.capacity >= $1 AND NOT EXISTS
    (SELECT 1 FROM slots s WHERE s.room_id=r.id AND s.date=$2 AND s.hour >= $3 AND s.hour < $4 AND s.booking_id<>$5)
    ORDER BY r.capacity,r.sort,r.id`,[b.attendees,b.date,b.start_hour,b.end_hour,b.id]);
}
function csvCell(v) {
  let s=String(v??'');
  if(/^[\s]*[=+\-@]/.test(s)||/^[\t\r\n]/.test(s)) s="'"+s;
  return '"'+s.replaceAll('"','""')+'"';
}
const csvRow=arr=>arr.map(csvCell).join(',')+'\r\n';
const GETS=new Set(['me','grid','list','get','export']);
const POSTS=new Set(['logout','status','note','move','password','addadmin','retry_email']);
export function makeOffice(getDb=database,sender=sendMail) {
  return protect(async req=>{
    const q=new URL(req.url).searchParams, action=q.get('action'), db=getDb();
    if(action==='login') return login(db,req,await body(req));
    const me=await session(db,req);
    let b;
    if(GETS.has(action)) getOnly(req);
    else if(POSTS.has(action)) {
      b=await body(req);
      if(!secureEqual(me.csrf,req.headers.get('x-csrf'))) fail('Session expired. Reload the page.',403);
    } else fail('Unknown action.',404);
    if(action==='me') return json({user:me.username,csrf:me.csrf,today:today(),minDate:minDate(),firstHour:cfg.firstHour,lastHour:cfg.lastHour,purposes:cfg.purposes});
    if(action==='logout') {
      await db.query('DELETE FROM admin_sessions WHERE token_hash=$1',[me.token_hash]);
      return json({ok:true},200,{'Set-Cookie':sessionCookie(req,'',0)});
    }
    if(action==='grid') {
      const date=validDate(q.get('date'))||fail('Invalid date.');
      const rooms=await rows(db,'SELECT id,name,capacity,category,active FROM rooms ORDER BY sort,id');
      const cells={};
      for(const r of await rows(db,`SELECT s.room_id,s.hour,b.id,b.ref,b.purpose,b.title,b.status FROM slots s JOIN bookings b ON b.id=s.booking_id WHERE s.date=$1`,[date])) {
        const {room_id,hour,...cell}=r; cells[room_id+'_'+hour]=cell;
      }
      return json({date,closed:closedReason(date),rooms,cells});
    }
    if(action==='list') {
      const w=[],a=[];
      const param=v=>{a.push(v);return '$'+a.length;};
      const from=validDate(q.get('from')), to=validDate(q.get('to')), status=q.get('status'), search=str(q.get('q'),100);
      if(from) w.push('b.date >= '+param(from)); if(to) w.push('b.date <= '+param(to));
      if(['pending','confirmed','rejected','cancelled'].includes(status)) w.push('b.status='+param(status));
      if(search) { const p=param('%'+search+'%'); w.push('(b.ref ILIKE '+p+' OR b.title ILIKE '+p+' OR b.organiser ILIKE '+p+' OR b.department ILIKE '+p+' OR b.contact ILIKE '+p+' OR b.email ILIKE '+p+')'); }
      return json({bookings:(await rows(db,bookingSql+(w.length?' WHERE '+w.join(' AND '):'')+' ORDER BY b.date,b.start_hour,b.id LIMIT 1000',a)).map(shape)});
    }
    if(action==='get') {
      const r=await booking(db,idOf(q.get('id')));
      return json({booking:shape(r),freeRooms:active(r)?await freeRooms(db,r):[],notifications:await notificationHistory(db,r.id)});
    }
    if(action==='retry_email') {
      const id=idOf(b.id);
      const history=await notificationHistory(db,id), latest=history[0];
      if(!latest || latest.id!==b.notificationId || !['queued','failed','uncertain'].includes(latest.state)) fail('There is no current notification to retry.');
      return json({ok:true,emailState:await deliverEmail(db,latest.id,sender)});
    }
    if(action==='status'||action==='note'||action==='move') {
      const notificationId=await transaction(db,async c=>{
        await lockBookings(c);
        const r=await booking(c,idOf(b.id));
        if(action==='status') {
          const allowed={pending:['confirmed','rejected','cancelled'],confirmed:['cancelled','pending'],rejected:[],cancelled:[]};
          if(!allowed[r.status].includes(b.status)) fail('A '+r.status+' booking cannot be changed to '+str(b.status,30)+'.');
          await c.query('UPDATE bookings SET status=$1,admin_note=$2,updated_at=now() WHERE id=$3',[b.status,str(b.note??r.admin_note,500),r.id]);
          if(['rejected','cancelled'].includes(b.status)) await c.query('DELETE FROM slots WHERE booking_id=$1',[r.id]);
          await supersedePending(c,r.id);
          return queueEmail(c,r,b.status);
        } else if(action==='note') {
          await c.query('UPDATE bookings SET admin_note=$1,updated_at=now() WHERE id=$2',[str(b.note,500),r.id]);
        } else {
          if(!active(r)) fail('Only pending or confirmed bookings can be moved.');
          const room=str(b.room,20);
          const dest=await one(c,'SELECT id,capacity FROM rooms WHERE id=$1 AND active',[room])||fail('Unknown room.');
          if(dest.capacity<r.attendees) fail('That room is too small for '+r.attendees+' attendees.');
          await c.query('DELETE FROM slots WHERE booking_id=$1',[r.id]);
          if(!await claimRoom(c,r.id,null,r.date,r.start_hour,r.end_hour,room,r.attendees)) fail('That room is already booked for some of these hours.',409);
          await c.query('UPDATE bookings SET updated_at=now() WHERE id=$1',[r.id]);
        }
      });
      return json({ok:true,...(action==='status'?{emailState:await deliverEmail(db,notificationId,sender)}:{})});
    }
    if(action==='export') {
      const from=validDate(q.get('from'))||today(), to=validDate(q.get('to'))||maxDate();
      const data=await rows(db,bookingSql+' WHERE b.date BETWEEN $1 AND $2 ORDER BY b.date,b.start_hour',[from,to]);
      let csv='\uFEFF'+csvRow(['Reference','Date','Time','Venue size','Room','Purpose','Title','Organiser','Department','Mobile number / legacy contact','Email address','Attendees','Notes','Status','Office note','Requested at']);
      for(const r of data) csv+=csvRow([r.ref,r.date,timeLabel(r.start_hour,r.end_hour),r.category+' seats',r.room,r.purpose,r.title,r.organiser,r.department,r.contact,r.email,r.attendees,r.notes,r.status,r.admin_note,r.created_at]);
      return new Response(csv,{headers:{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="bookings_'+from+'_to_'+to+'.csv"','Cache-Control':'no-store'}});
    }
    if(action==='password') {
      if(!validPassword(b.new)) fail('New password must be 10–256 characters.');
      if(typeof b.old!=='string'||b.old.length>256) fail('Current password is wrong.');
      await transaction(db,async c=>{
        const admin=await one(c,'SELECT pass_hash FROM admins WHERE username=$1 FOR UPDATE',[me.username]);
        if(!await verifyPassword(b.old,admin.pass_hash)) fail('Current password is wrong.');
        await c.query('UPDATE admins SET pass_hash=$1 WHERE username=$2',[await passwordHash(b.new),me.username]);
        await c.query('DELETE FROM admin_sessions WHERE username=$1 AND token_hash<>$2',[me.username,me.token_hash]);
      });
      return json({ok:true});
    }
    if(action==='addadmin') {
      const username=str(b.username,51);
      if(!validUser(username)) fail('Username: 3–50 letters, digits, dot, dash or underscore.');
      if(!validPassword(b.password)) fail('Password must be 10–256 characters.');
      const r=await one(db,'INSERT INTO admins(username,pass_hash) VALUES($1,$2) ON CONFLICT(username) DO NOTHING RETURNING username',[username,await passwordHash(b.password)]);
      if(!r) fail('That username already exists.');
      return json({ok:true});
    }
    fail('Unknown action.',404);
  });
}
