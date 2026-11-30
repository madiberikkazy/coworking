import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { openDb, setting, setSetting, upsertUser, findUser, booking, busyRooms, requestBooking, decide, cancel } from './db.mjs';
import { telegramUser, validateSlot, validateRooms, localNow } from './lib.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const token = process.env.BOT_TOKEN || '';
const publicUrl = (process.env.PUBLIC_URL || '').replace(/\/$/, '');
const db = openDb(resolve(root, process.env.DB_PATH || './data/bookings.sqlite'));
let botUsername = '';

async function tg(method, payload) {
  if (!token) return null;
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload)
  });
  const body = await response.json();
  if (!body.ok) throw new Error(`Telegram ${method}: ${body.description || response.status}`);
  return body.result;
}

async function message(chatId, text, extra = {}) {
  try { await tg('sendMessage', { chat_id: chatId, text, ...extra }); }
  catch (error) { console.error('Telegram хабарлама қатесі:', error.message); }
}

function summary(row) {
  return `#${row.id} · ${row.rooms.join(', ')} бөлме\n${row.day} · ${row.start_time}–${row.end_time} (Алматы уақыты)`;
}

function adminDetails(row) {
  const contact = `${row.username ? '@' + row.username + ' · ' : ''}ID ${row.user_id}`;
  return `Жаңа бронь сұрауы\n${summary(row)}\nАты: ${row.name}\nTelegram: ${contact}${row.phone ? `\nТелефон: ${row.phone}` : ''}\nТүсініктеме: ${row.comment || '—'}`;
}

function adminId() { return Number(setting(db, 'admin_id') || 0); }

function maybeBootstrap(user) {
  if (adminId() || String(user.username || '').toLowerCase() !== 'madiberikkazy') return false;
  setSetting(db, 'admin_id', user.id);
  return true;
}

async function transferAdmin(fromId, target) {
  if (fromId !== adminId()) throw new Error('Тек қазіргі админ ауыстыра алады');
  const user = findUser(db, target);
  if (!user) throw new Error('Жаңа админ алдымен ботты /start арқылы іске қосуы керек');
  if (user.telegram_id === fromId) throw new Error('Бұл аккаунт қазірдің өзінде админ');
  setSetting(db, 'admin_id', user.telegram_id);
  await message(user.telegram_id, 'Сіз енді коуоркинг броньдарының админісіз. Сұраулар осы жерге келеді.');
  await message(fromId, `Админ құқығы ${user.username ? '@' + user.username : user.telegram_id} аккаунтына берілді.`);
  return user;
}

async function onUpdate(update) {
  const msg = update.message;
  if (msg?.from) {
    const user = { id: msg.from.id, username: msg.from.username || '', firstName: msg.from.first_name || '', lastName: msg.from.last_name || '' };
    upsertUser(db, user);
    const bootstrapped = maybeBootstrap(user);
    if (msg.contact?.user_id === user.id) {
      db.prepare('UPDATE users SET phone=? WHERE telegram_id=?').run(String(msg.contact.phone_number).slice(0, 40), user.id);
      await message(msg.chat.id, 'Рақмет! Телефон нөміріңіз админге тек сіздің бронь сұрауыңызда көрсетіледі.', { reply_markup: { remove_keyboard: true } });
      return;
    }
    const text = (msg.text || '').trim();
    if (text.startsWith('/handoff')) {
      if (user.id !== adminId()) { await message(msg.chat.id, 'Бұл пәрмен тек админге арналған.'); return; }
      const target = text.split(/\s+/)[1];
      if (!target) { await message(msg.chat.id, 'Қолдану: /handoff @жаңа_админ немесе /handoff Telegram_ID'); return; }
      try { await transferAdmin(user.id, target); } catch (e) { await message(msg.chat.id, e.message); }
      return;
    }
    if (text.startsWith('/pending')) {
      if (user.id !== adminId()) { await message(msg.chat.id, 'Бұл пәрмен тек админге арналған.'); return; }
      const rows = db.prepare("SELECT id FROM bookings WHERE status='pending' ORDER BY id DESC LIMIT 10").all();
      if (!rows.length) await message(msg.chat.id, 'Күтіп тұрған сұрау жоқ.');
      for (const { id } of rows) await sendAdminRequest(booking(db, id));
      return;
    }
    if (text.startsWith('/contact')) {
      await message(msg.chat.id, 'Нөміріңізді админге көрсету үшін төмендегі батырманы басыңыз.', { reply_markup: { keyboard: [[{ text: 'Телефон нөмірімді жіберу', request_contact: true }]], resize_keyboard: true, one_time_keyboard: true } });
      return;
    }
    if (text.startsWith('/start') || text.startsWith('/book')) {
      const webApp = publicUrl ? { inline_keyboard: [[{ text: 'Бөлме таңдап броньдау', web_app: { url: publicUrl } }]] } : undefined;
      await message(msg.chat.id, `${bootstrapped ? 'Сіз бастапқы админ болып тіркелдіңіз.\n\n' : ''}Коуоркинг брондау жүйесіне қош келдіңіз!${publicUrl ? '\nТөмендегі батырмамен сайтты ашыңыз.' : '\nСайт мекенжайы әлі орнатылмаған.'}${user.id === adminId() ? '\n\nАдмин пәрмендері: /pending, /handoff @username' : '\nҚаласаңыз, /contact арқылы телефон нөміріңізді админге бере аласыз.'}`, webApp ? { reply_markup: webApp } : {});
    }
  }
  const cb = update.callback_query;
  if (cb) {
    const match = /^booking:(approve|reject):(\d+)$/.exec(cb.data || '');
    if (!match || cb.from.id !== adminId()) { await tg('answerCallbackQuery', { callback_query_id: cb.id, text: 'Бұл әрекет қазіргі админге ғана қолжетімді', show_alert: true }); return; }
    try {
      const row = decide(db, Number(match[2]), match[1] === 'approve');
      await tg('answerCallbackQuery', { callback_query_id: cb.id, text: row.status === 'approved' ? 'Мақұлданды' : 'Қабылданбады' });
      await message(row.user_id, `${row.status === 'approved' ? '✅ Броньдалды!' : '❌ Бронь сұрауы қабылданбады.'}\n${summary(row)}`);
      if (cb.message) await tg('editMessageReplyMarkup', { chat_id: cb.message.chat.id, message_id: cb.message.message_id, reply_markup: { inline_keyboard: [] } }).catch(() => {});
    } catch (error) { await tg('answerCallbackQuery', { callback_query_id: cb.id, text: error.message.slice(0, 180), show_alert: true }); }
  }
}

async function sendAdminRequest(row) {
  if (!adminId()) return;
  await message(adminId(), adminDetails(row), { reply_markup: { inline_keyboard: [[
    { text: '✅ Мақұлдау', callback_data: `booking:approve:${row.id}` },
    { text: '❌ Бас тарту', callback_data: `booking:reject:${row.id}` }
  ]] } });
}

async function pollTelegram() {
  if (!token) { console.warn('BOT_TOKEN орнатылмаған: Telegram бот өшірулі.'); return; }
  try {
    const me = await tg('getMe', {}); botUsername = me.username || '';
    await tg('deleteWebhook', { drop_pending_updates: false });
    await tg('setMyCommands', { commands: [
      { command: 'start', description: 'Брондау сайтын ашу' },
      { command: 'pending', description: 'Админ: күтіп тұрған сұраулар' },
      { command: 'handoff', description: 'Админ құқығын беру' },
      { command: 'contact', description: 'Телефон нөмірімді жіберу' }
    ] });
    if (publicUrl) await tg('setChatMenuButton', { menu_button: { type: 'web_app', text: 'Брондау', web_app: { url: publicUrl } } });
  } catch (e) { console.error('Ботты іске қосу қатесі:', e.message); }
  let offset = Number(setting(db, 'telegram_offset') || 0);
  while (true) {
    try {
      const updates = await tg('getUpdates', { offset, timeout: 25, allowed_updates: ['message', 'callback_query'] });
      for (const update of updates) {
        try { await onUpdate(update); } catch (e) { console.error('Telegram update қатесі:', e); }
        offset = update.update_id + 1;
        setSetting(db, 'telegram_offset', offset);
      }
    } catch (e) { console.error('Telegram polling қатесі:', e.message); await new Promise(r => setTimeout(r, 3000)); }
  }
}

function send(res, code, body, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin', 'content-security-policy': "default-src 'self'; script-src 'self' https://telegram.org; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors https://web.telegram.org https://*.telegram.org" });
  res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
}

async function json(req) {
  let raw = '';
  for await (const part of req) { raw += part; if (raw.length > 16000) throw new Error('Сұрау тым үлкен'); }
  try { return JSON.parse(raw); } catch { throw new Error('JSON дұрыс емес'); }
}

function auth(req) {
  const user = telegramUser(req.headers['x-telegram-init-data'], token);
  upsertUser(db, user);
  maybeBootstrap(user);
  return user;
}

function requireAdmin(req) {
  const user = auth(req);
  if (user.id !== adminId()) throw new Error('Админ рұқсаты қажет');
  return user;
}

async function handle(req, res) {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && ['/','/style.css','/app.js'].includes(url.pathname)) {
      const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      const content = await readFile(join(root, 'public', name));
      return send(res, 200, content, name.endsWith('.css') ? 'text/css; charset=utf-8' : name.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'text/html; charset=utf-8');
    }
    if (req.method === 'GET' && url.pathname === '/api/config') return send(res, 200, { botUsername, timezone: 'Asia/Almaty', configured: Boolean(token && publicUrl) });
    if (req.method === 'GET' && url.pathname === '/api/availability') {
      const day = url.searchParams.get('day') || '', start = url.searchParams.get('start') || '', end = url.searchParams.get('end') || '';
      validateSlot(day, start, end);
      return send(res, 200, { busy: busyRooms(db, day, start, end) });
    }
    if (req.method === 'GET' && url.pathname === '/api/me') {
      const user = auth(req);
      const rows = db.prepare('SELECT id,day,start_time,end_time,status FROM bookings WHERE user_id=? ORDER BY id DESC LIMIT 20').all(user.id).map(row => ({ ...row, rooms: db.prepare('SELECT room FROM booking_rooms WHERE booking_id=? ORDER BY room').all(row.id).map(x => x.room) }));
      return send(res, 200, { user, isAdmin: user.id === adminId(), bookings: rows });
    }
    if (req.method === 'POST' && url.pathname === '/api/bookings') {
      const user = auth(req), input = await json(req);
      const rooms = validateRooms(input.rooms);
      validateSlot(input.day, input.start, input.end);
      const name = String(input.name || '').trim(), comment = String(input.comment || '').trim();
      if (name.length < 2 || name.length > 80 || comment.length < 2 || comment.length > 500) throw new Error('Аты 2–80, түсініктеме 2–500 таңба болуы керек');
      if (!adminId()) throw new Error('Админ әлі ботта тіркелмеген');
      const row = requestBooking(db, { userId: user.id, name, comment, day: input.day, start: input.start, end: input.end, rooms });
      await sendAdminRequest(row);
      return send(res, 201, { id: row.id, status: row.status });
    }
    if (req.method === 'GET' && url.pathname === '/api/admin/requests') {
      requireAdmin(req);
      const rows = db.prepare("SELECT id FROM bookings WHERE status='pending' ORDER BY id DESC LIMIT 100").all().map(x => booking(db, x.id));
      const approved = db.prepare("SELECT id FROM bookings WHERE status='approved' AND day>=? ORDER BY day,start_time LIMIT 100").all(localNow().date).map(x => booking(db, x.id));
      return send(res, 200, { pending: rows, approved });
    }
    if (req.method === 'POST' && url.pathname === '/api/admin/decision') {
      requireAdmin(req); const input = await json(req);
      if (!Number.isSafeInteger(input.id) || typeof input.approve !== 'boolean') throw new Error('Сұрау дұрыс емес');
      const row = decide(db, input.id, input.approve);
      await message(row.user_id, `${row.status === 'approved' ? '✅ Броньдалды!' : '❌ Бронь сұрауы қабылданбады.'}\n${summary(row)}`);
      return send(res, 200, { status: row.status });
    }
    if (req.method === 'POST' && url.pathname === '/api/admin/cancel') {
      requireAdmin(req); const input = await json(req);
      if (!Number.isSafeInteger(input.id)) throw new Error('Сұрау дұрыс емес');
      const row = cancel(db, input.id);
      await message(row.user_id, `Бронь админ тарапынан жойылды.\n${summary(row)}`);
      return send(res, 200, { status: row.status });
    }
    if (req.method === 'POST' && url.pathname === '/api/admin/handoff') {
      const user = requireAdmin(req), input = await json(req);
      const target = await transferAdmin(user.id, input.target);
      return send(res, 200, { username: target.username, id: target.telegram_id });
    }
    send(res, 404, { error: 'Бет табылмады' });
  } catch (error) {
    const status = /рұқсаты|қолтаңбасы|авторизациясы|Telegram арқылы/.test(error.message) ? 403 : 400;
    send(res, status, { error: error.message });
  }
}

const port = Number(process.env.PORT || 3000);
http.createServer(handle).listen(port, '0.0.0.0', () => console.log(`Сайт: http://localhost:${port}`));
pollTelegram();
