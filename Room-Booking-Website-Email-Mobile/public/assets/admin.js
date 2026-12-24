// Office panel
(() => {
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pad = n => String(n).padStart(2, '0');
const ds = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const parse = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addD = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return ds(d); };
const hl = h => (h % 12 || 12) + ':00 ' + (h >= 12 ? 'PM' : 'AM');
const nice = s => parse(s).toLocaleDateString('en-IN', {weekday: 'short', day: 'numeric', month: 'short', year: 'numeric'});
const color = c => ({'36': 'var(--blue)', '90': 'var(--green)'})[c] || 'var(--red)';
const LABEL = {pending: 'Pending', confirmed: 'Confirmed', rejected: 'Rejected', cancelled: 'Cancelled'};

let me, date, cur = null;
async function api(action, params = {}, post) {
  const url = '/api/office?action=' + action + Object.entries(params).map(([k, v]) => '&' + k + '=' + encodeURIComponent(v)).join('');
  const r = await fetch(url, post ? {method: 'POST', headers: {'Content-Type': 'application/json', 'X-CSRF': me?.csrf || ''}, body: JSON.stringify(post)} : {});
  if (r.status === 401 && me && action !== 'login') { location.reload(); throw new Error('Logged out.'); }
  let j = {}; try { j = await r.json(); } catch (e) { j = {error: 'The server did not answer properly.'}; }
  if (!r.ok || j.error) throw new Error(j.error || 'Request failed.');
  return j;
}

// tabs
document.querySelectorAll('[role=tab]').forEach(b => b.addEventListener('click', () => {
  document.querySelectorAll('[role=tab]').forEach(x => x.setAttribute('aria-selected', x === b));
  for (const t of ['day', 'list', 'acct']) $('p-' + t).hidden = t !== b.dataset.t;
  if (b.dataset.t === 'list') loadList(); else if (b.dataset.t === 'day') loadDay(date);
}));

// day view
async function loadDay(d) {
  date = d; $('date').value = d;
  try {
    const g = await api('grid', {date: d});
    if (g.date !== date) return;
    $('dstat').textContent = g.closed || '';
    const hours = []; for (let h = me.firstHour; h < me.lastHour; h++) hours.push(h);
    let h = '<thead><tr><th class="room">Room</th>' + hours.map(x => '<th>' + hl(x).replace(':00', '') + '</th>').join('') + '</tr></thead><tbody>';
    for (const r of g.rooms) {
      h += '<tr style="--c:' + color(r.category) + '"' + (+r.active ? '' : ' class="dim"') + '><th class="room"><b>' + esc(r.id) + '</b><span><i></i>' + esc(r.name) + ' · ' + esc(r.capacity) + ' seats</span></th>';
      for (const x of hours) {
        const c = g.cells[r.id + '_' + x];
        h += c ? '<td><button class="cell bk' + (c.status === 'pending' ? ' pend' : '') + '" data-id="' + c.id + '" title="' + esc(c.ref) + '"><b>' + esc(c.purpose) + '</b>' + esc(c.title) + '</button></td>'
               : '<td><button class="cell" disabled></button></td>';
      }
      h += '</tr>';
    }
    $('grid').innerHTML = h + '</tbody>';
  } catch (e) { $('dstat').textContent = e.message; }
}
$('grid').addEventListener('click', e => { const b = e.target.closest('[data-id]'); if (b) open(+b.dataset.id); });
$('date').addEventListener('change', e => e.target.value && loadDay(e.target.value));
$('prev').addEventListener('click', () => loadDay(addD(date, -1)));
$('next').addEventListener('click', () => loadDay(addD(date, 1)));
$('today').addEventListener('click', () => loadDay(me.today));

// list view
let listTimer;
async function loadList() {
  const p = {from: $('from').value, to: $('to').value, status: $('st').value, q: $('q').value.trim()};
  $('csv').href = '/api/office?action=export&from=' + encodeURIComponent(p.from) + '&to=' + encodeURIComponent(p.to);
  try {
    const r = await api('list', p);
    $('rows').innerHTML = r.bookings.length ? r.bookings.map(b => '<tr data-id="' + b.id + '"><td>' + esc(b.ref) + '</td><td>' + esc(nice(b.date)) + '</td><td>' + esc(b.time) + '</td><td>' + esc(b.category) + '</td><td>' + esc(b.room || '—') + '</td><td>' + esc(b.purpose) + '</td><td>' + esc(b.title) + '</td><td>' + esc(b.organiser) + '<br><small style="color:var(--mute)">' + esc(b.department) + ' · ' + esc(b.contact) + (b.email ? '<br>' + esc(b.email) : '') + '</small></td><td><span class="pill ' + esc(b.status) + '">' + esc(LABEL[b.status]) + '</span></td></tr>').join('')
      : '<tr><td colspan="9" style="color:var(--mute)">No requests match.</td></tr>';
    const all = await api('list', {from: p.from, to: p.to});
    const n = s => all.bookings.filter(b => b.status === s).length;
    $('counts').innerHTML = ['pending', 'confirmed', 'rejected', 'cancelled'].map(s => '<span><b>' + n(s) + '</b>' + LABEL[s] + '</span>').join('');
  } catch (e) { $('rows').innerHTML = '<tr><td colspan="9" class="err">' + esc(e.message) + '</td></tr>'; }
}
$('rows').addEventListener('click', e => { const r = e.target.closest('[data-id]'); if (r) open(+r.dataset.id); });
for (const id of ['from', 'to', 'st']) $(id).addEventListener('change', loadList);
$('q').addEventListener('input', () => { clearTimeout(listTimer); listTimer = setTimeout(loadList, 300); });

// booking dialog
async function open(id) {
  $('derr').textContent = '';
  try {
    const r = await api('get', {id}); cur = r.booking; const b = cur;
    $('dt').textContent = b.ref + ' · ' + b.purpose;
    const rows = [['Status', '<span class="pill ' + esc(b.status) + '">' + esc(LABEL[b.status]) + '</span>'], ['Title', esc(b.title)], ['Date', esc(nice(b.date))], ['Time', esc(b.time)],
      ['Requested', esc(b.category) + ' seats'], ['Room', esc(b.room || 'None (released)')], ['Organiser', esc(b.organiser)], ['Department', esc(b.department)],
      [b.email ? 'Mobile number' : 'Legacy contact', esc(b.contact)], ['Email address', esc(b.email || 'Not recorded (legacy request)')], ['Attendees', esc(b.attendees)], ['Notes', esc(b.notes)], ['Requested at', esc(b.created_at)]].filter(x => x[1]);
    $('dd').innerHTML = rows.map(([k, v]) => '<dt>' + k + '</dt><dd>' + v + '</dd>').join('');
    const notifications=r.notifications||[], latest=notifications[0];
    const events={submitted:'Request received',confirmed:'Booking confirmed',cancelled:'Booking cancelled',rejected:'Not approved',pending:'Returned to pending'};
    const states={queued:'Awaiting mail setup',sending:'Sending',accepted:'Accepted by mail provider',failed:'Send failed',uncertain:'Delivery unverified',superseded:'Superseded by newer update'};
    $('email-history').innerHTML='<h3>Email notifications</h3>'+(notifications.length
      ? '<ul style="font-size:13px;padding-left:20px">' + notifications.map(n=>'<li>'+esc(events[n.event]||n.event)+' — '+esc(states[n.state]||n.state)+'</li>').join('')+'</ul>'
      : '<p class="note">No notification recorded for this booking.</p>');
    if(latest && ['queued','failed','uncertain'].includes(latest.state)) {
      const retry=document.createElement('button'); retry.type='button'; retry.className='btn';
      retry.textContent='Retry latest email';
      retry.addEventListener('click',async()=>{
        if(latest.state==='uncertain'&&!confirm('Delivery was unverified. Retrying may send a duplicate. Retry?')) return;
        retry.disabled=true;
        try { const result=await api('retry_email',{}, {id:b.id,notificationId:latest.id}); await open(b.id);
          if(result.emailState!=='accepted') $('derr').textContent='Email not yet accepted. Check the email service configuration.';
        } catch(e) { $('derr').textContent=e.message; retry.disabled=false; }
      });
      $('email-history').append(retry);
    }
    const active = b.status === 'pending' || b.status === 'confirmed';
    $('dmove').hidden = !active;
    $('room').innerHTML = '<option value="' + esc(b.room) + '">' + esc(b.room) + ' (current)</option>' +
      r.freeRooms.filter(x => x.id !== b.room).map(x => '<option value="' + esc(x.id) + '">' + esc(x.id) + ' · ' + esc(x.name) + ' · ' + esc(x.capacity) + ' seats</option>').join('');
    $('note').value = b.admin_note || '';
    const btns = [];
    if (b.status === 'pending') btns.push(['confirmed', 'Confirm', 'pri'], ['rejected', 'Reject', '']);
    if (b.status === 'confirmed') btns.push(['pending', 'Back to pending', '']);
    if (active) btns.push(['cancelled', 'Cancel booking', '']);
    if (!active) btns.push(['note', 'Save note', '']);
    btns.push(['close', 'Close', '']);
    $('dacts').innerHTML = btns.map(([a, l, c]) => '<button class="btn ' + c + '" data-a="' + a + '" type="button">' + l + '</button>').join('');
    if (!$('dlg').open) $('dlg').showModal();
  } catch (e) { $('dstat').textContent = e.message; }
}
$('dacts').addEventListener('click', async e => {
  const a = e.target.closest('[data-a]')?.dataset.a; if (!a) return;
  if (a === 'close') return $('dlg').close();
  if ((a === 'cancelled' || a === 'rejected') && e.target.dataset.sure !== '1') { e.target.dataset.sure = '1'; e.target.textContent = 'Tap again to ' + (a === 'rejected' ? 'reject' : 'cancel'); return; }
  try {
    if (a === 'note') await api('note', {}, {id: cur.id, note: $('note').value});
    else {
      const result=await api('status', {}, {id: cur.id, status: a, note: $('note').value});
      if(result.emailState!=='accepted') {
        await open(cur.id); refresh();
        $('derr').textContent=result.emailState==='not_applicable'?'Booking updated. No email address is recorded.':'Booking updated. Email not yet accepted. Check notification history and retry.';
        return;
      }
    }
    $('dlg').close(); refresh();
  } catch (x) { $('derr').textContent = x.message; }
});
$('mv').addEventListener('click', async () => {
  const room = $('room').value; if (!room || room === cur.room) return;
  try { await api('move', {}, {id: cur.id, room}); await open(cur.id); refresh(); }
  catch (x) { $('derr').textContent = x.message; }
});
function refresh() { if (!$('p-day').hidden) loadDay(date); if (!$('p-list').hidden) loadList(); }

// logins
$('pw').addEventListener('submit', async e => { e.preventDefault(); $('pwerr').textContent = '';
  try { await api('password', {}, {old: $('old').value, new: $('new').value}); $('pw').reset(); $('pwerr').textContent = 'Password changed.'; }
  catch (x) { $('pwerr').textContent = x.message; } });
$('add').addEventListener('submit', async e => { e.preventDefault(); $('adderr').textContent = '';
  try { await api('addadmin', {}, {username: $('nu').value.trim(), password: $('np').value}); $('add').reset(); $('adderr').textContent = 'Login added.'; }
  catch (x) { $('adderr').textContent = x.message; } });

async function start() {
  me = await api('me');
  $('login-pane').hidden = true;
  $('office-pane').hidden = false;
  $('office-user').textContent = me.user;
  $('logout').hidden = false;
  $('from').value = me.today;
  loadDay(me.minDate);
}
$('login-form').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.currentTarget, button = f.querySelector('button');
  button.disabled = true;
  $('login-error').textContent = '';
  try { await api('login', {}, {username:f.elements.u.value, password:f.elements.p.value}); f.reset(); await start(); }
  catch (err) { $('login-error').textContent = err.message; }
  finally { button.disabled = false; }
});
$('logout').addEventListener('click', async () => {
  try { await api('logout', {}, {}); location.reload(); }
  catch (err) { alert(err.message); }
});
(async () => {
  try { await start(); } catch (e) { $('login-pane').hidden = false; if (!/log in/i.test(e.message)) $('login-error').textContent = e.message; }
})();
})();
