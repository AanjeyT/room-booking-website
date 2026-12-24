import { cfg, fail, json, protect, database, rows, one, transaction, token, str, body, getOnly, today, minDate, maxDate, validDate, closedReason, timeLabel, categories, clientIp, lockBookings, claimRoom, rateLimit } from './common.js';

import { validEmail, queueEmail, deliverEmail, sendMail } from './email.js';

// Normalize Indian mobile numbers to +91; accept explicit international numbers.
export function normalizeMobile(value) {
  if(typeof value!=='string'||value.length>32||!/^[+0-9 ()-]+$/.test(value.trim())) return null;
  const n=value.trim().replace(/[ ()-]/g,'');
  if(/^[6-9][0-9]{9}$/.test(n)) return '+91'+n;
  if(/^\+?91[6-9][0-9]{9}$/.test(n)) return '+'+n.replace(/^\+/,'');
  if(n.startsWith('+91')) return null;
  return /^\+[1-9][0-9]{7,14}$/.test(n)?n:null;
}
function mobileAliases(mobile) {
  if(!mobile) return [];
  const digits=mobile.slice(1);
  return mobile.startsWith('+91')?[digits,digits.slice(2)]:[digits];
}

export function makePublic(getDb=database, sender=sendMail) {
  return protect(async req => {
    const q=new URL(req.url).searchParams, action=q.get('action');
    const db=getDb();
    if(action==='config') {
      getOnly(req);
      return json({...cfg,today:today(),minDate:minDate(),maxDate:maxDate(),categories:await categories(db)});
    }
    if(action==='availability') {
      getOnly(req);
      const date=validDate(q.get('date'))||fail('Invalid date.');
      const free={};
      for(const c of await categories(db)) { free[c.category]={}; for(let h=cfg.firstHour;h<cfg.lastHour;h++) free[c.category][h]=c.rooms; }
      for(const r of await rows(db,`SELECT r.category,s.hour,count(*)::int AS n FROM slots s JOIN rooms r ON r.id=s.room_id
        WHERE s.date=$1 AND r.active GROUP BY r.category,s.hour`,[date])) {
        if(free[r.category]?.[r.hour]!==undefined) free[r.category][r.hour]-=r.n;
      }
      return json({date,closed:closedReason(date),bookable:date>=minDate()&&date<=maxDate(),free});
    }
    if(action==='book') {
      const b=await body(req), date=validDate(b.date)||fail('Please choose a valid date.');
      const category=str(b.category,10), start=b.start, end=b.end;
      const email=validEmail(b.email)||fail('Please enter a valid email address for booking updates.');
      const mobile=normalizeMobile(b.mobile??b.contact)||fail('Please enter a valid mobile number (10 digits for India, or include the international country code).');
      const v={email,purpose:str(b.purpose,20),title:str(b.title,150),organiser:str(b.organiser,100),department:str(b.department,100),
        contact:mobile,attendees:b.attendees,notes:str(b.notes,1000)};
      if(date<minDate()) fail('Bookings must be made at least '+cfg.leadDays+' days in advance.');
      if(date>maxDate()) fail('Bookings open only '+cfg.maxDays+' days ahead.');
      if(closedReason(date)) fail(closedReason(date));
      if(!Number.isInteger(start)||!Number.isInteger(end)||start<cfg.firstHour||end>cfg.lastHour||start>=end) fail('Please select whole-hour slots between 8 AM and 6 PM.');
      if(!cfg.purposes.includes(v.purpose)) fail('Please choose a purpose.');
      if(!v.title||!v.organiser) fail('Please fill in event title and organiser.');
      if(!Number.isInteger(v.attendees)||v.attendees<1) fail('Please enter the number of attendees.');
      const ip=clientIp(req);
      const result=await transaction(db,async c=>{
        await lockBookings(c);
        const cat=(await categories(c)).find(x=>x.category===category)||fail('Please choose a venue size.');
        if(v.attendees>cat.capacity) fail('This venue seats '+cat.capacity+'. Please choose a larger venue.');
        const count=await one(c,"SELECT count(*)::int AS n FROM bookings WHERE ip=$1 AND created_at>now()-interval '1 hour'",[ip]);
        if(count.n>=20) fail('Too many requests from this network. Please try again later.',429);
        const emailCount=await one(c,"SELECT count(*)::int AS n FROM bookings WHERE lower(email)=lower($1) AND created_at>now()-interval '1 hour'",[email]);
        if(emailCount.n>=4) fail('Too many requests for this email. Please try again later.',429);
        const dup=await one(c,`SELECT ref FROM bookings WHERE (lower(contact)=lower($1) OR lower(contact)=lower($5) OR lower(email)=lower($5)
              OR (contact ~ '^[+0-9 ()-]+$' AND regexp_replace(contact,'[^0-9]','','g')=ANY($6::text[])))
            AND date=$2 AND status IN ('pending','confirmed') AND start_hour<$3 AND end_hour>$4 LIMIT 1`,[v.contact,date,end,start,email,mobileAliases(mobile)]);
        if(dup) fail('A request with this email or mobile number already exists for this date and time.',409);
        const ref='RB-'+token(8).toUpperCase();
        const {id}=await one(c,`INSERT INTO bookings(ref,category,date,start_hour,end_hour,purpose,title,organiser,department,contact,attendees,notes,ip,email)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
          [ref,category,date,start,end,v.purpose,v.title,v.organiser,v.department,v.contact,v.attendees,v.notes,ip,email]);
        const room=await claimRoom(c,id,category,date,start,end,null,v.attendees);
        if(!room) fail('That time is already fully booked for this venue size. Please choose another time.',409);
        const notificationId=await queueEmail(c,{id,ref,date,category,start_hour:start,end_hour:end,email,room},'submitted');
        return {notificationId,ref,status:'pending',date,time:timeLabel(start,end),venue:cat.name+' · '+cat.capacity+' seats'};
      });
      const {notificationId,...bookingResult}=result;
      const emailState=await deliverEmail(db,notificationId,sender);
      return json({...bookingResult,emailState},201);
    }
    if(action==='status') {
      const b=await body(req);
      const ref=str(b.ref,19).toUpperCase(), contact=str(b.contact,254);
      if(!ref||!contact) fail('Enter your reference and the email or mobile number you booked with.');
      await rateLimit(db,'status:'+clientIp(req),30,10);
      const r=await one(db,`SELECT b.ref,b.status,b.title,b.purpose,b.date::text AS date,b.start_hour,b.end_hour,b.admin_note,
        v.name,v.capacity,(SELECT room_id FROM slots WHERE booking_id=b.id LIMIT 1) AS room
        FROM bookings b JOIN (SELECT category,min(name) AS name,max(capacity) AS capacity FROM rooms GROUP BY category) v USING(category)
        WHERE b.ref=$1 AND (lower(b.contact)=lower($2) OR lower(b.email)=lower($2)
          OR (b.contact ~ '^[+0-9 ()-]+$' AND regexp_replace(b.contact,'[^0-9]','','g')=ANY($3::text[])))`,[ref,contact,mobileAliases(normalizeMobile(contact))]);
      if(!r) fail('No booking found with that reference and contact.',404);
      return json({ref:r.ref,status:r.status,title:r.title,purpose:r.purpose,date:r.date,time:timeLabel(r.start_hour,r.end_hour),
        venue:r.name+' · '+r.capacity+' seats',note:r.admin_note,room:cfg.showRoomWhenConfirmed&&r.status==='confirmed'?r.room:null});
    }
    fail('Unknown action.',404);
  });
}
