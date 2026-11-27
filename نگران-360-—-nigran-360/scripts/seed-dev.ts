import 'dotenv/config';
import path from 'path';
import { initDatabase } from '../server/db.js';
import { hashPassword } from '../server/security.js';

function requireEnvPassword(name: 'ADMIN_INITIAL_PASSWORD' | 'DEMO_SEED_PASSWORD'): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(
      `Missing required environment variable ${name}. Set ${name} in your .env file before running scripts/seed-dev.ts.`
    );
  }
  if (value.length < 8) {
    throw new Error(`${name} must be at least 8 characters long.`);
  }
  return value;
}

function main(): void {
  const databasePath =
    process.env.DATABASE_PATH?.trim() || path.resolve(process.cwd(), 'data', 'nigran360.db');
  const adminPassword = requireEnvPassword('ADMIN_INITIAL_PASSWORD');
  const demoPassword = requireEnvPassword('DEMO_SEED_PASSWORD');

  const db = initDatabase(databasePath);
  const now = new Date().toISOString();

  const adminHash = hashPassword(adminPassword);
  const examinerHash = hashPassword(demoPassword);

  const upsertUser = db.prepare(`
    INSERT INTO users (
      id, email, password_hash, full_name, role, department, roll_number, is_active, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
    ON CONFLICT(email) DO UPDATE SET
      password_hash = excluded.password_hash,
      full_name = excluded.full_name,
      role = excluded.role,
      department = excluded.department,
      is_active = 1,
      updated_at = excluded.updated_at
  `);

  const seedTx = db.transaction(() => {
    upsertUser.run(
      'usr-dev-admin-01',
      'admin@nigran360.test',
      adminHash,
      'Dev Administrator',
      'administrator',
      'Academic Governance',
      null,
      now,
      now
    );

    upsertUser.run(
      'usr-dev-examiner-01',
      'examiner@nigran360.test',
      examinerHash,
      'Dev Examiner',
      'examiner',
      'Computer Science',
      null,
      now,
      now
    );
  });

  seedTx();

  console.log('Development users seeded successfully:', {
    databasePath,
    accounts: [
      { email: 'admin@nigran360.test', role: 'administrator', passwordSource: 'ADMIN_INITIAL_PASSWORD' },
      { email: 'examiner@nigran360.test', role: 'examiner', passwordSource: 'DEMO_SEED_PASSWORD' },
    ],
  });

  db.close();
}

main();
