// Database layer.
// - On Render (or anywhere DATABASE_URL is set) this uses a real Postgres server via `pg`.
// - Locally, with no DATABASE_URL, it uses PGlite (Postgres compiled to WebAssembly) stored in ./.data,
//   so the exact same SQL runs in development without installing Postgres.
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';

let impl = null;

export async function initDb() {
  if (process.env.DATABASE_URL) {
    const url = process.env.DATABASE_URL;
    // Render's *internal* connection string doesn't need SSL; the external one (…render.com) does.
    const wantsSsl = process.env.PGSSL === 'true' || /\.render\.com/.test(url) || /sslmode=require/.test(url);
    const pool = new pg.Pool({
      connectionString: url,
      ssl: wantsSsl ? { rejectUnauthorized: false } : undefined,
      max: 10,
    });
    impl = {
      kind: 'postgres',
      query: (text, params) => pool.query(text, params),
      tx: async (fn) => {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const out = await fn((t, p) => client.query(t, p));
          await client.query('COMMIT');
          return out;
        } catch (err) {
          await client.query('ROLLBACK').catch(() => {});
          throw err;
        } finally {
          client.release();
        }
      },
    };
  } else {
    const { PGlite } = await import('@electric-sql/pglite');
    const dir = process.env.PGLITE_DIR || path.resolve('.data/pglite');
    fs.mkdirSync(dir, { recursive: true });
    const db = new PGlite(dir);
    await db.waitReady;
    impl = {
      kind: 'pglite',
      query: (text, params) => db.query(text, params),
      tx: (fn) => db.transaction((tx) => fn((t, p) => tx.query(t, p))),
    };
    console.log(`[db] Using local PGlite database at ${dir}`);
  }
  await migrate();
  return impl.kind;
}

/** Run a query. Returns { rows }. */
export function q(text, params = []) {
  return impl.query(text, params);
}

/** Run fn(query) inside a transaction. */
export function tx(fn) {
  return impl.tx(fn);
}

const SCHEMA = `
create table if not exists classes (
  id serial primary key,
  name text not null,
  join_code text not null unique,
  phase text not null default 'setup',
  auto_release boolean not null default true,
  rankings_shared boolean not null default false,
  q_target text not null default 'Who do you think the target customer is for these ads?',
  q_rating text not null default 'On a scale of 1–10, how effective would the ad you picked be as part of a marketing campaign designed to maximize PROFITS?',
  results_released_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists teams (
  id serial primary key,
  class_id int not null references classes(id) on delete cascade,
  name text not null,
  created_at timestamptz not null default now()
);
create unique index if not exists teams_class_name on teams (class_id, lower(name));

create table if not exists students (
  id serial primary key,
  class_id int not null references classes(id) on delete cascade,
  team_id int references teams(id) on delete set null,
  first_name text not null,
  last_initial text not null default '',
  email text not null,
  joined_at timestamptz,
  last_seen_at timestamptz,
  absent boolean not null default false,
  created_at timestamptz not null default now()
);
create unique index if not exists students_class_email on students (class_id, email);
create index if not exists students_team on students (team_id);

create table if not exists ads (
  id uuid primary key,
  team_id int not null references teams(id) on delete cascade,
  slot text not null check (slot in ('A', 'B')),
  mime text not null,
  width int not null,
  height int not null,
  bytes int not null,
  data bytea not null,
  uploaded_by int references students(id) on delete set null,
  uploaded_at timestamptz not null default now()
);
create unique index if not exists ads_team_slot on ads (team_id, slot);

create table if not exists reviews (
  id serial primary key,
  class_id int not null references classes(id) on delete cascade,
  reviewer_id int not null references students(id) on delete cascade,
  team_id int not null references teams(id) on delete cascade,
  choice text not null check (choice in ('A', 'B')),
  target_customer text not null,
  rating int not null check (rating between 1 and 10),
  shown_order text not null default 'AB',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists reviews_reviewer_team on reviews (reviewer_id, team_id);
create index if not exists reviews_team on reviews (team_id);
create index if not exists reviews_class on reviews (class_id);
`;

async function migrate() {
  for (const stmt of SCHEMA.split(';').map((s) => s.trim()).filter(Boolean)) {
    await q(stmt);
  }
}
