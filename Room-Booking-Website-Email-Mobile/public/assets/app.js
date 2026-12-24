// Public booking page
(() => {
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pad = n => String(n).padStart(2, '0');
const ds = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const parse = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addD = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return ds(d); };
const hl = h => (h % 12 || 12) + ':00 ' + (h >= 12 ? 'PM' : 'AM');
const nice = s => parse(s).toLocaleDateString('en-IN', {weekday: 'short', day: 'numeric', month: 'short', year: 'numeric'});
const COLORS = {'36': 'var(--blue)', '90': 'var(--green)'};
const color = c => COLORS[c] || 'var(--red)';

async function api(action, params = {}, post) {
  const url = '/api/booking?action=' + action + Object.entries(params).map(([k, v]) => '&' + k + '=' + encodeURIComponent(v)).join('');
  const r = await fetch(url, post ? {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(post)} : {});
  let j = {}; try { j = await r.json(); } catch (e) { j = {error: 'The server did not answer properly.'}; }
  if (!r.ok || j.error) throw new Error(j.error || 'Request failed.');
  return j;
}

let cfg, date, avail = null, sel = {cat: null, hours: []}, busy = false;
const HOURS = () => { const a = []; for (let h = cfg.firstHour; h < cfg.lastHour; h++) a.push(h); return a; };
const cat = c => cfg.categories.find(x => x.category === c);

function draw() {
  const need = +$('need').value || 0;
  const ok = avail && avail.bookable && !avail.closed;
  let h = '<thead><tr><th class="room">Venue size</th>' + HOURS().map(x => '<th>' + hl(x).replace(':00', '') + '</th>').join('') + '</tr></thead><tbody>';
  for (const c of cfg.categories) {
    const dim = need && c.capacity < need;
    h += '<tr class="' + (dim ? 'dim' : '') + '" style="--c:' + color(c.category) + '"><th class="room"><b>' + esc(c.name) + '</b><span><i></i>' + c.capacity + ' seats' + (c.rooms > 1 ? ' · ' + c.rooms + ' rooms' : '') + '</span></th>';
    for (const x of HOURS()) {
      const free = avail ? (avail.free[c.category]?.[x] ?? 0) : 0;
      const isSel = sel.cat === c.category && sel.hours.includes(x);
      if (avail && free <= 0) { h += '<td><button class="cell bk" style="--c:#6b7280" disabled><b>Booked</b></button></td>'; continue; }
      h += '<td><button class="cell' + (isSel ? ' sel' : '') + '" data-c="' + esc(c.category) + '" data-h="' + x + '"' + (ok && !dim ? '' : ' disabled') + '>' +
           (isSel ? 'Selected' : avail ? (c.rooms > 1 ? free + ' of ' + c.rooms + ' free' : 'Free') : '…') + '</button></td>';
    }
    h += '</tr>';
  }
  $('grid').innerHTML = h + '</tbody>';
  sum();
}

function sum() {
  const c = cat(sel.cat), hs = [...sel.hours].sort((a, b) => a - b);
  if (!c || !hs.length) { $('sum').textContent = 'Tap free hours for one venue size on the grid above. Hours must be back to back.'; $('go').disabled = true; return; }
  $('sum').innerHTML = '<b>' + esc(c.name) + ' · ' + c.capacity + ' seats</b> · <b>' + esc(nice(date)) + '</b> · ' + hl(hs[0]) + ' – ' + hl(hs[hs.length - 1] + 1) + ' · ' + hs.length + ' hour' + (hs.length > 1 ? 's' : '') + '<br>The office will assign the room.';
  $('go').disabled = busy;
}

$('grid').addEventListener('click', e => {
  const b = e.target.closest('.cell'); if (!b || b.disabled || !b.dataset.c) return;
  const c = b.dataset.c, x = +b.dataset.h;
  if (sel.cat !== c) sel = {cat: c, hours: []};
  if (sel.hours.includes(x)) {
    // remove only from the ends so the range stays back to back
    const hs = [...sel.hours].sort((a, b) => a - b);
    sel.hours = x === hs[0] || x === hs[hs.length - 1] ? hs.filter(y => y !== x) : [x];
  } else if (!sel.hours.length) sel.hours = [x];
  else {
    const lo = Math.min(...sel.hours, x), hi = Math.max(...sel.hours, x), range = [];
    for (let h = lo; h <= hi; h++) range.push(h);
    const blocked = range.some(h => (avail.free[c]?.[h] ?? 0) <= 0);
    sel.hours = blocked ? [x] : range;
  }
  if (!sel.hours.length) sel.cat = null;
  $('err').textContent = ''; draw();
});

async function load(d) {
  date = d; $('date').value = d; sel = {cat: null, hours: []}; avail = null; draw();
  try {
    const a = await api('availability', {date: d});
    if (a.date !== date) return;
    avail = a;
    $('status').textContent = a.closed ? a.closed : !a.bookable ? (d < cfg.minDate ? 'This date is too soon — bookings must be made at least ' + cfg.leadDays + ' days ahead. Showing availability only.' : 'This date is too far ahead to book yet.') : '';
  } catch (e) { $('status').textContent = e.message; }
  draw();
}
$('date').addEventListener('change', e => cfg && e.target.value && load(e.target.value));
$('prev').addEventListener('click', () => date && load(addD(date, -1)));
$('next').addEventListener('click', () => date && load(addD(date, 1)));
$('need').addEventListener('input', () => { if (!cfg) return; const n = +$('need').value; if (n && !$('attendees').value) $('attendees').value = n; draw(); });
$('clr').addEventListener('click', () => { if (!cfg) return; sel = {cat: null, hours: []}; $('err').textContent = ''; draw(); });

$('f').addEventListener('submit', async e => {
  e.preventDefault();
  const c = cat(sel.cat), hs = [...sel.hours].sort((a, b) => a - b), err = $('err');
  const v = {
    category: sel.cat, date, start: hs[0], end: hs[hs.length - 1] + 1,
    purpose: (document.querySelector('input[name=purpose]:checked') || {}).value,
    title: $('title').value.trim(), organiser: $('organiser').value.trim(), department: $('department').value.trim(),
    email: $('email').value.trim(), mobile: $('mobile').value.trim(), attendees: +$('attendees').value || 0, notes: $('notes').value.trim(),
  };
  if (!c || !hs.length) return err.textContent = 'Select at least one free hour on the grid.';
  if (!v.purpose) return err.textContent = 'Please choose a purpose.';
  if (!v.title || !v.organiser) return err.textContent = 'Please fill in event title and organiser.';
  if (!v.email || !$('email').checkValidity()) return err.textContent = 'Please enter a valid email address for booking updates.';
  const mobile = v.mobile.replace(/[ ()-]/g,'');
  if (!v.mobile || !/^[+0-9 ()-]+$/.test(v.mobile) || !(/^[6-9][0-9]{9}$/.test(mobile) || /^\+?91[6-9][0-9]{9}$/.test(mobile) || (!mobile.startsWith('+91') && /^\+[1-9][0-9]{7,14}$/.test(mobile)))) {
    $('mobile').focus();
    return err.textContent = 'Please enter a valid mobile number (10 digits for India, or include the international country code).';
  }
  if (!v.attendees) return err.textContent = 'Please enter the number of attendees.';
  if (v.attendees > c.capacity) return err.textContent = 'This venue seats ' + c.capacity + '. Please choose a larger venue.';
  err.textContent = ''; busy = true; $('go').disabled = true; $('go').textContent = 'Sending…';
  try {
    const r = await api('book', {}, v);
    $('done').hidden = false;
    $('done').innerHTML = '<h3>Request received</h3><p style="margin:0 0 6px">Your reference</p><div class="ref">' + esc(r.ref) + '</div>' +
      '<dl class="kv" style="margin-top:12px"><dt>Venue</dt><dd>' + esc(r.venue) + '</dd><dt>Date</dt><dd>' + esc(nice(r.date)) + '</dd><dt>Time</dt><dd>' + esc(r.time) + '</dd><dt>Status</dt><dd><span class="pill pending">Pending</span></dd></dl>' +
      '<p class="note" style="margin-top:12px">Your time is held. The office will assign the room and confirm. Keep this reference to check the status.</p>' +
      '<p class="note">' + (r.emailState === 'accepted' ? 'Your request receipt has been sent to your email service.' : 'Your booking is saved. Keep the reference above; email delivery is not yet confirmed.') + '</p>';
    $('sref').value = r.ref; $('scontact').value = v.email;
    $('f').reset(); setPurpose();
    $('done').scrollIntoView({behavior: 'smooth', block: 'center'});
    load(date);
  } catch (x) { err.textContent = x.message; load(date); }
  busy = false; $('go').textContent = 'Send request'; sum();
});

$('sf').addEventListener('submit', async e => {
  e.preventDefault(); $('serr').textContent = ''; $('sres').innerHTML = '';
  try {
    const r = await api('status', {}, {ref: $('sref').value.trim(), contact: $('scontact').value.trim()});
    const label = {pending: 'Pending', confirmed: 'Confirmed', rejected: 'Not approved', cancelled: 'Cancelled'}[r.status] || r.status;
    $('sres').innerHTML = '<dl class="kv"><dt>Reference</dt><dd>' + esc(r.ref) + '</dd><dt>Status</dt><dd><span class="pill ' + esc(r.status) + '">' + esc(label) + '</span></dd>' +
      '<dt>Event</dt><dd>' + esc(r.purpose) + ' · ' + esc(r.title) + '</dd><dt>Venue</dt><dd>' + esc(r.venue) + '</dd>' +
      (r.room ? '<dt>Room</dt><dd>' + esc(r.room) + '</dd>' : '') +
      '<dt>Date</dt><dd>' + esc(nice(r.date)) + '</dd><dt>Time</dt><dd>' + esc(r.time) + '</dd>' +
      (r.note ? '<dt>Office note</dt><dd>' + esc(r.note) + '</dd>' : '') + '</dl>';
  } catch (x) { $('serr').textContent = x.message; }
});

function setPurpose() {
  $('purp').innerHTML = cfg.purposes.map((p, i) => '<label><input type="radio" name="purpose" value="' + esc(p) + '"' + (i ? '' : ' checked') + '>' + esc(p) + '</label>').join('');
}

(async () => {
  try { cfg = await api('config'); }
  catch (e) { $('rule').textContent = 'Could not load the booking system: ' + e.message; return; }
  setPurpose();
  $('date').min = cfg.today; $('date').max = cfg.maxDate;
  $('rule').innerHTML = 'Bookings open for <b>' + esc(nice(cfg.minDate)) + '</b> onward (' + cfg.leadDays + ' days ahead). Earlier dates show availability only.';
  load(cfg.minDate);
})();
})();
