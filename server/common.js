import pg from 'pg';
import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
const scrypt = promisify(scryptCb);
export const cfg = {
  title: 'Room & Auditorium Booking', org: 'Galgotias University', firstHour: 8, lastHour: 18, leadDays: 7,
  maxDays: 90, purposes: ['Meeting','Workshop','Webinar','PhD Viva'], blockSundays: false, holidays: [],
  showRoomWhenConfirmed: false
};
export class HttpError extends Error { constructor(message, status=400) { super(message); this.status=status; } }
export const fail = (m,s) => { throw new HttpError(m,s); };
export const json = (data, status=200, headers={}) => Response.json(data, {status, headers:{'Cache-Control':'no-store', ...headers}});
export function protect(handler) {
  return async (req) => {
    try { return await handler(req); }
    catch(e) {
      if (e instanceof HttpError) return json({error:e.message},e.status);
      console.error('Booking API error:', e.code || e.name);
      return json({error:'Something went wrong on the server. Please try again.'},500);
    }
  };
}
let pool;
export function database() {
  if (!pool) {
    if (!process.env.DATABASE_URL) fail('Database is not configured. Contact the office.',503);
    pool = new pg.Pool({connectionString:process.env.DATABASE_URL, max:3, idleTimeoutMillis:10000, connectionTimeoutMillis:10000});
    pool.on('error', e => console.error('Database pool error:',e.code || e.name));
  }
  return pool;
}
export const rows = async (db,q,p=[]) => (await db.query(q,p)).rows;
export const one = async (db,q,p=[]) => (await rows(db,q,p))[0];
export async function transaction(db, fn) {
  const c=await db.connect();
  try { await c.query('BEGIN'); const r=await fn(c); await c.query('COMMIT'); return r; }
  catch(e) { await c.query('ROLLBACK'); throw e; }
  finally { c.release(); }
}
export const hash = v => createHash('sha256').update(v).digest('hex');
export const token = (n=32) => randomBytes(n).toString('hex');
export function secureEqual(a,b) {
  const x=Buffer.from(String(a ?? '')), y=Buffer.from(String(b ?? ''));
  return x.length===y.length && timingSafeEqual(x,y);
}
export async function passwordHash(password) {
  const salt=token(16); const value=await scrypt(password,salt,64);
  return 'scrypt$'+salt+'$'+value.toString('hex');
}
export async function verifyPassword(password,stored) {
  const parts=String(stored || '').split('$');
  if (parts.length!==3 || parts[0]!=='scrypt') return false;
  const value=await scrypt(password,parts[1],64);
  return secureEqual(value.toString('hex'),parts[2]);
}
export function validPassword(p) { return typeof p==='string' && p.length>=10 && p.length<=256; }
export const validUser = u => /^[A-Za-z0-9._-]{3,50}$/.test(u);
export function str(v,max) { return (typeof v==='string'?v:'').trim().replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g,'').slice(0,max); }
export async function body(req) {
  if (req.method !== 'POST') fail('POST only.',405);
  const origin=req.headers.get('origin');
  if (origin && origin!==new URL(req.url).origin) fail('Cross-origin request refused.',403);
  if (!req.headers.get('content-type')?.includes('application/json')) fail('JSON required.',415);
  if (Number(req.headers.get('content-length'))>16384) fail('Request too large.',413);
  let b;
  try { const raw=await req.text(); if(raw.length>16384) fail('Request too large.',413); b=JSON.parse(raw); }
  catch(e) { if(e instanceof HttpError) throw e; fail('Invalid request.'); }
  if(!b||Array.isArray(b)||typeof b!=='object') fail('Invalid request.');
  return b;
}
export const getOnly = req => { if(req.method!=='GET') fail('GET only.',405); };
export function clientIp(req) { return (req.headers.get('x-vercel-forwarded-for')||req.headers.get('x-forwarded-for')||'unknown').split(',')[0].trim().slice(0,45); }
export function today() {
  const p=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
  const n=type=>p.find(x=>x.type===type).value;
  return n('year')+'-'+n('month')+'-'+n('day');
}
export function addDays(date,n) { const d=new Date(date+'T00:00:00Z'); d.setUTCDate(d.getUTCDate()+n); return d.toISOString().slice(0,10); }
export const minDate=()=>addDays(today(),cfg.leadDays);
export const maxDate=()=>addDays(today(),cfg.maxDays);
export function validDate(d) {
  if(typeof d!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  const t=new Date(d+'T00:00:00Z');
  return !Number.isNaN(t.getTime())&&t.toISOString().slice(0,10)===d&&d.slice(0,4)!=='0000'?d:null;
}
export function closedReason(d) {
  if(cfg.holidays.includes(d)) return 'Holiday — no bookings on this date.';
  if(cfg.blockSundays&&new Date(d+'T00:00:00Z').getUTCDay()===0) return 'Sunday — no bookings on this date.';
  return null;
}
export const hourLabel=h=>(h%12||12)+':00 '+(h>=12?'PM':'AM');
export const timeLabel=(a,b)=>hourLabel(a)+' – '+hourLabel(b);
export const categories=db=>rows(db,'SELECT category, min(name) AS name, max(capacity)::int AS capacity, count(*)::int AS rooms FROM rooms WHERE active GROUP BY category ORDER BY max(capacity)');
export const idOf=v=>{const n=Number(v); if(!Number.isSafeInteger(n)||n<1||n>2147483647) fail('Invalid booking ID.'); return n;};
// Serialize booking mutations for consistent allocation, duplicate detection and state changes.
export const lockBookings=db=>db.query('SELECT pg_advisory_xact_lock(4321941)');
export async function claimRoom(db,id,category,date,start,end,requested=null,attendees=1) {
  const r=await one(db,`SELECT r.id FROM rooms r WHERE r.active AND r.capacity >= $6
    AND (($1::text IS NOT NULL AND r.category=$1) OR ($2::text IS NOT NULL AND r.id=$2))
    AND NOT EXISTS(SELECT 1 FROM slots s WHERE s.room_id=r.id AND s.date=$3 AND s.hour >= $4 AND s.hour < $5 AND s.booking_id<>$7)
    ORDER BY r.sort,r.id LIMIT 1`,[category,requested,date,start,end,attendees,id]);
  if(!r) return null;
  await db.query('INSERT INTO slots(room_id,date,hour,booking_id) SELECT $1,$2,h,$3 FROM generate_series($4::int,$5::int-1) h',[r.id,date,id,start,end]);
  return r.id;
}
export const bookingSql=`SELECT b.*,b.date::text AS date,to_char(b.created_at AT TIME ZONE 'Asia/Kolkata','YYYY-MM-DD HH24:MI:SS') AS created_at,
  (SELECT room_id FROM slots WHERE booking_id=b.id LIMIT 1) AS room FROM bookings b`;
export async function booking(db,id) { return await one(db,bookingSql+' WHERE b.id=$1',[id])||fail('Booking not found.',404); }
export function shape(b) { const {ip,...rest}=b; return {...rest,time:timeLabel(b.start_hour,b.end_hour)}; }
export async function rateLimit(db,key,max,minutes,strict=true) {
  const {attempts}=await one(db,`INSERT INTO rate_limits(key) VALUES($1)
  ON CONFLICT(key) DO UPDATE SET
    attempts=CASE WHEN rate_limits.window_start < now()-($2::int*interval '1 minute') THEN 1 ELSE rate_limits.attempts+1 END,
    window_start=CASE WHEN rate_limits.window_start < now()-($2::int*interval '1 minute') THEN now() ELSE rate_limits.window_start END
  RETURNING attempts`,[key,minutes]);
  if(strict&&attempts>max) fail('Too many attempts. Please try again later.',429);
}
