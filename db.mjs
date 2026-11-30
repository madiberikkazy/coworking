import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export function openDb(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS users (
      telegram_id INTEGER PRIMARY KEY, username TEXT NOT NULL DEFAULT '', first_name TEXT NOT NULL DEFAULT '',
      last_name TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS bookings (
      id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(telegram_id),
      name TEXT NOT NULL, comment TEXT NOT NULL, day TEXT NOT NULL, start_time TEXT NOT NULL, end_time TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('pending','approved','rejected','cancelled')),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, decided_at TEXT
    );
    CREATE TABLE IF NOT EXISTS booking_rooms (
      booking_id INTEGER NOT NULL REFERENCES bookings(id), room INTEGER NOT NULL CHECK(room BETWEEN 1 AND 4),
      PRIMARY KEY(booking_id, room)
    );
    CREATE INDEX IF NOT EXISTS booking_slot ON bookings(day, status, start_time, end_time);`);
  return db;
}

export function setting(db, key) { return db.prepare('SELECT value FROM settings WHERE key=?').get(key)?.value || null; }
export function setSetting(db, key, value) { db.prepare('INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, String(value)); }
export function upsertUser(db, user) {
  db.prepare(`INSERT INTO users(telegram_id,username,first_name,last_name) VALUES (?,?,?,?)
    ON CONFLICT(telegram_id) DO UPDATE SET username=excluded.username, first_name=excluded.first_name,
    last_name=excluded.last_name, updated_at=CURRENT_TIMESTAMP`).run(user.id, user.username || '', user.firstName || '', user.lastName || '');
}
export function findUser(db, handle) {
  const raw = String(handle || '').trim().replace(/^@/, '');
  if (/^\d+$/.test(raw)) return db.prepare('SELECT * FROM users WHERE telegram_id=?').get(Number(raw));
  if (!/^[a-zA-Z0-9_]{5,32}$/.test(raw)) return null;
  return db.prepare('SELECT * FROM users WHERE username=? COLLATE NOCASE').get(raw);
}
export function roomsFor(db, id) { return db.prepare('SELECT room FROM booking_rooms WHERE booking_id=? ORDER BY room').all(id).map(x => x.room); }
export function booking(db, id) {
  const row = db.prepare(`SELECT b.*, u.username, u.first_name, u.last_name, u.phone FROM bookings b JOIN users u ON u.telegram_id=b.user_id WHERE b.id=?`).get(id);
  return row ? { ...row, rooms: roomsFor(db, id) } : null;
}
export function busyRooms(db, day, start, end) {
  return db.prepare(`SELECT DISTINCT r.room FROM booking_rooms r JOIN bookings b ON b.id=r.booking_id
    WHERE b.status='approved' AND b.day=? AND b.start_time<? AND b.end_time>? ORDER BY r.room`).all(day, end, start).map(x => x.room);
}
export function requestBooking(db, item) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const busy = busyRooms(db, item.day, item.start, item.end);
    if (item.rooms.some(r => busy.includes(r))) throw new Error('Таңдалған бөлме осы уақытта броньдалған');
    const result = db.prepare(`INSERT INTO bookings(user_id,name,comment,day,start_time,end_time,status)
      VALUES (?,?,?,?,?,?,'pending')`).run(item.userId, item.name, item.comment, item.day, item.start, item.end);
    for (const room of item.rooms) db.prepare('INSERT INTO booking_rooms(booking_id,room) VALUES (?,?)').run(result.lastInsertRowid, room);
    db.exec('COMMIT'); return booking(db, Number(result.lastInsertRowid));
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}
export function decide(db, id, approve) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const row = booking(db, id);
    if (!row || row.status !== 'pending') throw new Error('Бұл сұрау өңделген немесе табылмады');
    if (approve) {
      const busy = busyRooms(db, row.day, row.start_time, row.end_time);
      if (row.rooms.some(r => busy.includes(r))) throw new Error('Басқа броньмен уақыт қақтығысы бар');
    }
    db.prepare('UPDATE bookings SET status=?, decided_at=CURRENT_TIMESTAMP WHERE id=?').run(approve ? 'approved' : 'rejected', id);
    db.exec('COMMIT'); return booking(db, id);
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}
export function cancel(db, id) {
  const row = booking(db, id);
  if (!row || row.status !== 'approved') throw new Error('Белсенді бронь табылмады');
  db.prepare("UPDATE bookings SET status='cancelled', decided_at=CURRENT_TIMESTAMP WHERE id=?").run(id);
  return booking(db, id);
}
