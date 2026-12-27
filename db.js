// Real Postgres when DATABASE_URL is set; embedded PGlite for local development.
let query;
if (process.env.DATABASE_URL) {
  const { default: pg } = await import('pg');
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
  pool.on('error', e => console.error('db', e.message));
  query = async (sql, p) => (await pool.query(sql, p)).rows;
} else {
  const { PGlite } = await import('@electric-sql/pglite');
  const lite = new PGlite(process.env.PGDIR || './data');
  query = async (sql, p) => (await lite.query(sql, p)).rows;
}
for (const sql of [
  `create table if not exists users(id serial primary key, email text unique not null, name text not null, hash text not null, role text not null default 'fan')`,
  `create table if not exists balls(match_id text, seq int, innings int, data jsonb not null, commentary text, primary key(match_id, seq))`,
  `create table if not exists predictions(match_id text, user_id int references users(id), innings int, "over" int, bucket text not null, points int, primary key(match_id, user_id, innings, "over"))`,
  `create table if not exists summaries(match_id text, innings int, highlights jsonb not null, primary key(match_id, innings))`,
  `create table if not exists chat(id serial primary key, match_id text, user_id int references users(id), text text not null, at timestamptz default now())`
]) await query(sql);
export { query };
