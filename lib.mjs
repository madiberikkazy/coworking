import { createHmac, timingSafeEqual } from 'node:crypto';

export const ROOMS = [1, 2, 3, 4];
export const TZ = 'Asia/Almaty';

export function telegramUser(initData, token, now = Math.floor(Date.now() / 1000)) {
  if (!token || !initData || initData.length > 8192) throw new Error('Telegram арқылы ашыңыз');
  const p = new URLSearchParams(initData);
  const hash = p.get('hash');
  const authDate = Number(p.get('auth_date'));
  if (!hash || !/^[0-9a-f]{64}$/i.test(hash) || !Number.isFinite(authDate) || Math.abs(now - authDate) > 86400) throw new Error('Telegram авторизациясы ескірген');
  const check = [...p.entries()].filter(([key]) => key !== 'hash').sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => `${key}=${value}`).join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(token).digest();
  const expected = createHmac('sha256', secret).update(check).digest();
  if (!timingSafeEqual(Buffer.from(hash, 'hex'), expected)) throw new Error('Telegram қолтаңбасы жарамсыз');
  let user;
  try { user = JSON.parse(p.get('user') || ''); } catch { throw new Error('Telegram қолданушысы табылмады'); }
  if (!Number.isSafeInteger(user.id) || user.id <= 0) throw new Error('Telegram қолданушысы табылмады');
  return { id: user.id, username: String(user.username || '').slice(0, 64), firstName: String(user.first_name || '').slice(0, 100), lastName: String(user.last_name || '').slice(0, 100) };
}

export function localNow(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date);
  const x = Object.fromEntries(parts.map(p => [p.type, p.value]));
  return { date: `${x.year}-${x.month}-${x.day}`, time: `${x.hour}:${x.minute}` };
}

export function validateSlot(date, start, end, now = localNow()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) throw new Error('Күнді дұрыс таңдаңыз');
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(start) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(end) || end <= start) throw new Error('Уақыт аралығын дұрыс таңдаңыз');
  const limit = new Date(`${now.date}T00:00:00Z`); limit.setUTCDate(limit.getUTCDate() + 180);
  if (date < now.date || date > limit.toISOString().slice(0, 10) || (date === now.date && start <= now.time)) throw new Error('Болашақтағы 180 күн ішінен уақыт таңдаңыз');
}

export function validateRooms(input) {
  if (!Array.isArray(input) || input.length < 1 || input.length > 4 || new Set(input).size !== input.length || input.some(n => !ROOMS.includes(n))) throw new Error('Тек 1–4 бөлмелерді таңдаңыз');
  return [...input].sort((a, b) => a - b);
}

export function overlaps(aStart, aEnd, bStart, bEnd) { return aStart < bEnd && aEnd > bStart; }
