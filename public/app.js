const webApp = window.Telegram?.WebApp;
webApp?.ready();
webApp?.expand();
const initData = webApp?.initData || '';
const $ = id => document.getElementById(id);
const selected = new Set();
let busy = new Set();
let config = {};
let myData = null;

function nowLocal() {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Almaty', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date());
  const v = Object.fromEntries(parts.map(x => [x.type, x.value]));
  return { day: `${v.year}-${v.month}-${v.day}`, time: `${v.hour}:${v.minute}` };
}

function notice(message, isError = false) {
  const node = $('notice'); node.textContent = message;
  node.classList.toggle('error', isError); node.classList.remove('hidden');
  node.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

async function api(path, options = {}) {
  const response = await fetch(path, { ...options, headers: { ...(options.body ? { 'content-type': 'application/json' } : {}), ...(initData ? { 'x-telegram-init-data': initData } : {}), ...options.headers } });
  let body;
  try { body = await response.json(); } catch { throw new Error('Сервер жауабы оқылмады'); }
  if (!response.ok) throw new Error(body.error || 'Сервер қатесі');
  return body;
}

function renderRooms() {
  document.querySelectorAll('.room').forEach(node => {
    const n = Number(node.dataset.room);
    node.classList.toggle('busy', busy.has(n)); node.classList.toggle('selected', selected.has(n));
    node.setAttribute('aria-disabled', String(busy.has(n)));
    node.setAttribute('aria-pressed', String(selected.has(n)));
    node.setAttribute('aria-label', `${n} бөлме${busy.has(n) ? ' — броньдалған' : selected.has(n) ? ' — таңдалды' : ' — бос'}`);
  });
  document.querySelectorAll('.room-label').forEach((node, index) => {
    const n = [1, 3, 2, 4][index];
    node.classList.toggle('busy', busy.has(n)); node.classList.toggle('selected', selected.has(n));
  });
  const chosen = $('chosen'); chosen.replaceChildren();
  if (!selected.size) { const span = document.createElement('span'); span.className = 'placeholder'; span.textContent = 'Картадан бөлме таңдаңыз'; chosen.append(span); }
  for (const n of [...selected].sort()) { const chip = document.createElement('span'); chip.className = 'chip'; chip.textContent = `${n} бөлме`; chosen.append(chip); }
}

function toggleRoom(n) {
  if (busy.has(n)) { notice(`${n} бөлме осы уақытта броньдалған.`, true); return; }
  selected.has(n) ? selected.delete(n) : selected.add(n);
  renderRooms();
}

async function refreshAvailability() {
  const day = $('day').value, start = $('start').value, end = $('end').value;
  if (!day || !start || !end || end <= start) { busy = new Set(); renderRooms(); return; }
  try {
    const result = await api(`/api/availability?day=${encodeURIComponent(day)}&start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`);
    busy = new Set(result.busy);
    for (const room of selected) if (busy.has(room)) selected.delete(room);
    renderRooms();
  } catch (error) { busy = new Set(); renderRooms(); notice(error.message, true); }
}

function statusLabel(s) { return ({ pending: 'Күтуде', approved: 'Расталды', rejected: 'Қабылданбады', cancelled: 'Жойылды' })[s] || s; }

function recordBase(row, withContact = false) {
  const card = document.createElement('div'); card.className = 'record' + (withContact ? ' admin-record' : '');
  const info = document.createElement('div');
  const strong = document.createElement('strong'); strong.textContent = `#${row.id} · ${row.rooms.join(', ')} бөлме`;
  const small = document.createElement('small'); small.textContent = `${row.day} · ${row.start_time}–${row.end_time}`;
  info.append(strong, small);
  if (withContact) {
    const details = document.createElement('div'); details.className = 'details';
    const contact = `${row.username ? '@' + row.username + ' · ' : ''}ID ${row.user_id}`;
    details.textContent = `${row.name} · ${contact}${row.phone ? ' · ' + row.phone : ''}${row.comment ? ' · ' + row.comment : ''}`;
    info.append(details);
  }
  card.append(info); return card;
}

function empty(target, text) { target.replaceChildren(); const node = document.createElement('div'); node.className = 'empty'; node.textContent = text; target.append(node); }

async function loadMe() {
  if (!initData) return;
  try {
    myData = await api('/api/me');
    $('my-section').classList.remove('hidden');
    if (myData.user.firstName && !$('name').value) $('name').value = [myData.user.firstName, myData.user.lastName].filter(Boolean).join(' ');
    const list = $('my-list'); list.replaceChildren();
    if (!myData.bookings.length) empty(list, 'Әзірге бронь жоқ.');
    for (const row of myData.bookings) { const card = recordBase(row); const status = document.createElement('span'); status.className = `status ${row.status}`; status.textContent = statusLabel(row.status); card.append(status); list.append(card); }
    if (myData.isAdmin) { $('admin-section').classList.remove('hidden'); await loadAdmin(); }
    else $('admin-section').classList.add('hidden');
  } catch (error) { notice(error.message, true); }
}

async function loadAdmin() {
  const data = await api('/api/admin/requests');
  const pending = $('pending-list'); pending.replaceChildren();
  if (!data.pending.length) empty(pending, 'Күтіп тұрған сұрау жоқ.');
  for (const row of data.pending) {
    const card = recordBase(row, true); const actions = document.createElement('div'); actions.className = 'admin-actions';
    for (const [label, approve] of [['Мақұлдау', true], ['Бас тарту', false]]) {
      const button = document.createElement('button'); button.type = 'button'; button.textContent = label; if (!approve) button.className = 'reject';
      button.addEventListener('click', async () => { button.disabled = true; try { await api('/api/admin/decision', { method: 'POST', body: JSON.stringify({ id: row.id, approve }) }); notice(approve ? 'Бронь мақұлданды.' : 'Сұрау қабылданбады.'); await Promise.all([loadAdmin(), loadMe(), refreshAvailability()]); } catch (error) { notice(error.message, true); button.disabled = false; } });
      actions.append(button);
    }
    card.append(actions); pending.append(card);
  }
  const approved = $('approved-list'); approved.replaceChildren();
  if (!data.approved.length) empty(approved, 'Алдағы расталған бронь жоқ.');
  for (const row of data.approved) {
    const card = recordBase(row, true), actions = document.createElement('div'); actions.className = 'admin-actions';
    const button = document.createElement('button'); button.type = 'button'; button.className = 'cancel'; button.textContent = 'Жою';
    button.addEventListener('click', async () => { if (!confirm(`#${row.id} броньды жоясыз ба?`)) return; button.disabled = true; try { await api('/api/admin/cancel', { method: 'POST', body: JSON.stringify({ id: row.id }) }); notice('Бронь жойылды.'); await Promise.all([loadAdmin(), loadMe(), refreshAvailability()]); } catch (error) { notice(error.message, true); button.disabled = false; } });
    actions.append(button); card.append(actions); approved.append(card);
  }
}

async function init() {
  const local = nowLocal(), maxDate = new Date(`${local.day}T00:00:00Z`);
  maxDate.setUTCDate(maxDate.getUTCDate() + 180);
  $('day').min = local.day; $('day').max = maxDate.toISOString().slice(0, 10);
  if (local.time >= '09:00') { const d = new Date(`${local.day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1); $('day').value = d.toISOString().slice(0, 10); }
  else $('day').value = local.day;
  for (const node of document.querySelectorAll('.room')) {
    node.parentNode.insertBefore(node, node.parentNode.querySelector('.wall-outline'));
    node.addEventListener('click', () => toggleRoom(Number(node.dataset.room)));
    node.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggleRoom(Number(node.dataset.room)); } });
  }
  for (const id of ['day', 'start', 'end']) $(id).addEventListener('change', refreshAvailability);
  $('booking-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (!initData) { notice(config.botUsername ? `Бронь жасау үшін Telegram-дағы @${config.botUsername} ботын ашыңыз.` : 'Бронь жасау үшін сайтты Telegram ботының ішінен ашыңыз.', true); return; }
    if (!selected.size) { notice('Картадан кемінде бір бөлме таңдаңыз.', true); return; }
    const button = $('submit'); button.disabled = true;
    try {
      const result = await api('/api/bookings', { method: 'POST', body: JSON.stringify({ day: $('day').value, start: $('start').value, end: $('end').value, rooms: [...selected], name: $('name').value, comment: $('comment').value }) });
      selected.clear(); $('comment').value = ''; renderRooms();
      notice(`#${result.id} сұрауы админге жіберілді. Жауап Telegram-ға келеді.`);
      await Promise.all([loadMe(), refreshAvailability()]);
    } catch (error) { notice(error.message, true); }
    finally { button.disabled = false; }
  });
  $('transfer-form').addEventListener('submit', async event => {
    event.preventDefault(); const target = $('target').value.trim();
    if (!confirm(`Админ құқығын ${target} аккаунтына бересіз бе? Осыдан кейін сіз админ болмайсыз.`)) return;
    try { await api('/api/admin/handoff', { method: 'POST', body: JSON.stringify({ target }) }); notice('Админ құқығы берілді.'); $('target').value = ''; await loadMe(); }
    catch (error) { notice(error.message, true); }
  });
  try { config = await api('/api/config'); } catch {}
  if (!initData) notice(config.botUsername ? `Сайтты @${config.botUsername} Telegram боты арқылы ашып броньдаңыз.` : 'Сайтты Telegram ботының ішінен ашып броньдаңыз.');
  await refreshAvailability();
  await loadMe();
  setInterval(() => { refreshAvailability(); if (myData?.isAdmin) loadAdmin().catch(() => {}); }, 30000);
}
init();
