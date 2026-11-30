import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { openDb, upsertUser, requestBooking, decide, busyRooms, setting, setSetting } from '../db.mjs';
import { telegramUser, validateRooms, validateSlot, overlaps } from '../lib.mjs';

test('Telegram Mini App қолтаңбасы мен ескі деректерді тексереді', () => {
  const token = '123:test';
  const authDate = 1800000000;
  const user = JSON.stringify({ id: 42, username: 'person', first_name: 'Алуа' });
  const check = `auth_date=${authDate}\nuser=${user}`;
  const secret = createHmac('sha256', 'WebAppData').update(token).digest();
  const hash = createHmac('sha256', secret).update(check).digest('hex');
  const data = new URLSearchParams({ auth_date: String(authDate), user, hash }).toString();
  assert.equal(telegramUser(data, token, authDate).id, 42);
  assert.throws(() => telegramUser(data.replace('person', 'attacker'), token, authDate), /қолтаңбасы/);
  assert.throws(() => telegramUser(data, token, authDate + 90000), /ескірген/);
});

test('бір бөлме бір уақытта екі рет мақұлданбайды, көршілес уақытқа болады', () => {
  const db = openDb(':memory:');
  upsertUser(db, { id: 10, username: 'user_one', firstName: 'One' });
  upsertUser(db, { id: 11, username: 'user_two', firstName: 'Two' });
  const first = requestBooking(db, { userId: 10, name: 'Бірінші', comment: '', day: '2027-02-01', start: '10:00', end: '11:00', rooms: [1, 3] });
  const second = requestBooking(db, { userId: 11, name: 'Екінші', comment: '', day: '2027-02-01', start: '10:30', end: '11:30', rooms: [1] });
  assert.deepEqual(busyRooms(db, '2027-02-01', '10:30', '11:30'), []);
  decide(db, first.id, true);
  assert.deepEqual(busyRooms(db, '2027-02-01', '10:30', '11:30'), [1, 3]);
  assert.throws(() => decide(db, second.id, true), /қақтығысы/);
  assert.equal(db.prepare('SELECT status FROM bookings WHERE id=?').get(second.id).status, 'pending');
  const third = requestBooking(db, { userId: 11, name: 'Үшінші', comment: '', day: '2027-02-01', start: '11:00', end: '12:00', rooms: [1] });
  assert.equal(decide(db, third.id, true).status, 'approved');
  assert.deepEqual(busyRooms(db, '2027-02-01', '10:00', '11:00'), [1, 3]);
  assert.equal(overlaps('10:00', '11:00', '11:00', '12:00'), false);
  db.close();
});

test('тек нөмірленген бөлмелер, дұрыс күн мен админ күйі', () => {
  assert.deepEqual(validateRooms([4, 1]), [1, 4]);
  assert.throws(() => validateRooms([1, 5]), /Тек 1–4/);
  assert.throws(() => validateRooms([1, 1]), /Тек 1–4/);
  validateSlot('2026-12-02', '09:00', '10:00', { date: '2026-12-01', time: '04:00' });
  assert.throws(() => validateSlot('2026-12-01', '03:00', '04:00', { date: '2026-12-01', time: '04:00' }), /Болашақтағы/);
  const db = openDb(':memory:'); setSetting(db, 'admin_id', 10); assert.equal(setting(db, 'admin_id'), '10'); setSetting(db, 'admin_id', 11); assert.equal(setting(db, 'admin_id'), '11'); db.close();
});
