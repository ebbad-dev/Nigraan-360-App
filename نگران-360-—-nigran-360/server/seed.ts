import 'dotenv/config';
import path from 'path';
import { initDatabase, getAdminSeedPassword, getSeedPassword } from './db.js';
import { hashPassword } from './security.js';

const targetPath = process.env.DATABASE_PATH ?? path.resolve(process.cwd(), 'data', 'nigran360.db');
const db = initDatabase(targetPath);

const now = new Date().toISOString();
const adminHash = hashPassword(getAdminSeedPassword());
const demoHash = hashPassword(getSeedPassword());

const syncPasswords = db.transaction(() => {
  db.prepare(`UPDATE users SET password_hash = ?, updated_at = ? WHERE email = ?`).run(
    adminHash,
    now,
    'admin@nigran360.edu'
  );

  const demoEmails = [
    'examiner@nigran360.edu',
    'examiner2@nigran360.edu',
    'candidate@nigran360.edu',
    'bilal.ahmed@nigran360.edu',
    'zainab.raza@nigran360.edu',
  ];
  const updateDemo = db.prepare(`UPDATE users SET password_hash = ?, updated_at = ? WHERE email = ?`);
  for (const email of demoEmails) {
    updateDemo.run(demoHash, now, email);
  }
});

syncPasswords();

const counts = {
  users: (db.prepare(`SELECT COUNT(*) AS c FROM users`).get() as { c: number }).c,
  examinations: (db.prepare(`SELECT COUNT(*) AS c FROM examinations`).get() as { c: number }).c,
  questions: (db.prepare(`SELECT COUNT(*) AS c FROM questions`).get() as { c: number }).c,
  verifications: (db.prepare(`SELECT COUNT(*) AS c FROM report_verifications`).get() as { c: number }).c,
};

console.log('Nigran 360 seed complete:', {
  databasePath: targetPath,
  publicUrl: (process.env.APP_PUBLIC_URL || 'http://localhost:3000').replace(/\/+$/, ''),
  counts,
});

db.close();
