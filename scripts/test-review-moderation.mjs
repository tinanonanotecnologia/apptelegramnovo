// Exercises the real production HTTP handlers against an isolated, in-memory
// PostgreSQL database. Requires a completed `next build`; never uses .env DBs.
import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";

const root = fileURLToPath(new URL("../", import.meta.url));
await access(path.join(root, ".next", "BUILD_ID"));
const migration = await readFile(new URL("./migrate-review-moderation.sql", import.meta.url), "utf8");
const database = await PGlite.create();
let socketServer;
let next;
let serverOutput = "";

async function availablePort() {
  const reservation = createServer();
  await new Promise((resolve, reject) => {
    reservation.once("error", reject);
    reservation.listen(0, "127.0.0.1", resolve);
  });
  const port = reservation.address().port;
  await new Promise((resolve, reject) => reservation.close((error) => error ? reject(error) : resolve()));
  return port;
}

try {
  // Historical schema deliberately has no review status: migration behavior is
  // tested on existing records rather than only on an empty, current schema.
  await database.exec(`
    CREATE TABLE categories (
      id text PRIMARY KEY, name text NOT NULL, slug text NOT NULL UNIQUE,
      icon text NOT NULL, description text NOT NULL, gradient text NOT NULL DEFAULT '',
      "order" integer NOT NULL DEFAULT 0, created_at timestamp NOT NULL DEFAULT now()
    );
    CREATE TABLE telegram_links (
      id serial PRIMARY KEY, title text NOT NULL, handle text NOT NULL, url text NOT NULL,
      description text NOT NULL, long_description text, type text NOT NULL DEFAULT 'channel',
      category_id text NOT NULL REFERENCES categories(id), tags jsonb NOT NULL DEFAULT '[]',
      language text NOT NULL DEFAULT 'pt', member_count integer NOT NULL DEFAULT 0,
      is_verified boolean NOT NULL DEFAULT false, is_featured boolean NOT NULL DEFAULT false,
      is_nsfw boolean NOT NULL DEFAULT false, rating_avg numeric(3,2) NOT NULL DEFAULT 5,
      rating_count integer NOT NULL DEFAULT 1, clicks_count integer NOT NULL DEFAULT 0,
      likes_count integer NOT NULL DEFAULT 0, status text NOT NULL DEFAULT 'approved',
      avatar_url text, submitted_by text DEFAULT 'Comunidade',
      created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now()
    );
    CREATE TABLE reviews (
      id serial PRIMARY KEY, link_id integer NOT NULL REFERENCES telegram_links(id) ON DELETE CASCADE,
      author_name text NOT NULL DEFAULT 'Usuário Anônimo', rating integer NOT NULL DEFAULT 5,
      comment text NOT NULL, created_at timestamp NOT NULL DEFAULT now()
    );
    CREATE TABLE link_reports (
      id serial PRIMARY KEY, link_id integer NOT NULL REFERENCES telegram_links(id) ON DELETE CASCADE,
      reason text NOT NULL, details text, status text NOT NULL DEFAULT 'pending',
      created_at timestamp NOT NULL DEFAULT now()
    );
    CREATE TABLE curated_collections (
      id text PRIMARY KEY, title text NOT NULL, subtitle text NOT NULL, badge text NOT NULL,
      icon text NOT NULL, gradient text NOT NULL, link_ids jsonb NOT NULL DEFAULT '[]',
      "order" integer NOT NULL DEFAULT 0, created_at timestamp NOT NULL DEFAULT now()
    );
    CREATE TABLE online_presence (
      visitor_id text PRIMARY KEY, last_seen timestamptz NOT NULL DEFAULT now(),
      last_path text NOT NULL DEFAULT '/', created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE push_tokens (
      id serial PRIMARY KEY, token text NOT NULL UNIQUE, installation_id text NOT NULL,
      platform text NOT NULL DEFAULT 'android', enabled boolean NOT NULL DEFAULT true,
      last_seen_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE notification_history (
      id serial PRIMARY KEY, title text NOT NULL, body text NOT NULL, url text NOT NULL DEFAULT '/',
      sent_count integer NOT NULL DEFAULT 0, failed_count integer NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE app_settings (
      key text PRIMARY KEY, value text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()
    );
    INSERT INTO app_settings (key, value) VALUES ('approval_notifications_enabled', 'false');
    INSERT INTO categories (id, name, slug, icon, description)
      VALUES ('test', 'Categoria de teste', 'test', 'test', 'Somente banco em memória');
    INSERT INTO telegram_links (title, handle, url, description, category_id, status)
      VALUES ('Comunidade de teste', '@test', 'https://t.me/test', 'Teste isolado', 'test', 'approved'),
             ('Link não publicado', '@hidden', 'https://t.me/hidden', 'Teste isolado', 'test', 'pending');
    INSERT INTO reviews (link_id, author_name, rating, comment)
      VALUES (1, 'Autora antiga', 5, 'Comentário publicado anteriormente');
  `);
  await database.exec(migration);
  assert.equal((await database.query("SELECT status FROM reviews WHERE id = 1")).rows[0].status, "approved");
  await database.exec("INSERT INTO reviews (link_id, rating, comment) VALUES (1, 1, 'Default pendente')");
  await database.exec(migration);
  assert.deepEqual((await database.query("SELECT status FROM reviews ORDER BY id")).rows.map((row) => row.status), ["approved", "pending"]);
  console.log("PASS migration preserves historical reviews, defaults to pending, and is repeatable");

  const databasePort = await availablePort();
  socketServer = new PGLiteSocketServer({ db: database, host: "127.0.0.1", port: databasePort });
  await socketServer.start();
  const httpPort = await availablePort();
  const base = `http://127.0.0.1:${httpPort}`;
  const username = `test-${randomBytes(8).toString("hex")}`;
  const password = randomBytes(24).toString("hex");
  next = spawn(process.execPath, [path.join(root, "node_modules/next/dist/bin/next"), "start", "--hostname", "127.0.0.1", "--port", String(httpPort)], {
    cwd: root,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      NODE_ENV: "production",
      DATABASE_URL: `postgresql://postgres:postgres@127.0.0.1:${databasePort}/postgres?sslmode=disable`,
      DATABASE_POOL_MAX: "1", // PGlite has one underlying PostgreSQL connection.
      ADMIN_USERNAME: username,
      ADMIN_PASSWORD: password,
      ADMIN_SESSION_SECRET: randomBytes(32).toString("hex"),
      NEXT_TELEMETRY_DISABLED: "1",
    },
  });
  const captureOutput = (chunk) => { serverOutput = `${serverOutput}${chunk}`.slice(-12000); };
  next.stdout.on("data", captureOutput);
  next.stderr.on("data", captureOutput);
  let ready = false;
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (next.exitCode !== null) throw new Error(`Next server exited before readiness: ${serverOutput}`);
    try {
      const response = await fetch(`${base}/api/admin/reviews`, { signal: AbortSignal.timeout(1000) });
      if (response.status === 401) { ready = true; break; }
    } catch { /* Wait for the local server only. */ }
    await delay(500);
  }
  assert.ok(ready, `Local Next server did not become ready: ${serverOutput}`);

  let cookie = "";
  async function request(endpoint, { method = "GET", body, admin = false, expected = 200 } = {}) {
    const response = await fetch(`${base}${endpoint}`, {
      method,
      headers: { ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...(admin ? { Cookie: cookie } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20000),
    });
    const text = await response.text();
    assert.equal(response.status, expected, `${method} ${endpoint}: ${text}`);
    const json = JSON.parse(text);
    return { json, response };
  }
  const login = await request("/api/admin/login", { method: "POST", body: { username, password } });
  cookie = login.response.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie, "Login must issue the real signed session cookie");

  await request("/api/admin/reviews", { expected: 401 });
  await request("/api/admin/reviews/1", { method: "PATCH", body: { status: "rejected" }, expected: 401 });
  await request("/api/admin/reviews?status=invalid", { admin: true, expected: 400 });
  await request("/api/admin/reviews?page=0", { admin: true, expected: 400 });
  await request("/api/admin/reviews/1", { method: "PATCH", admin: true, body: { status: "pending" }, expected: 400 });
  await request("/api/admin/reviews/2147483647", { method: "PATCH", admin: true, body: { status: "approved" }, expected: 404 });
  await request("/api/links/2/review", { method: "POST", body: { comment: "Não permitido", rating: 5 }, expected: 404 });
  await request("/api/links/1/review", { method: "POST", body: { comment: "", rating: 5 }, expected: 400 });
  await request("/api/links/1/review", { method: "POST", body: { comment: "Nota inválida", rating: 6 }, expected: 400 });
  console.log("PASS authentication, moderation validation, and unpublished parent protection");

  const created = await request("/api/links/1/review", {
    method: "POST", expected: 201,
    body: { authorName: "Autora nova", rating: 1, comment: "Revisão especial 100%_teste", status: "approved" },
  });
  const reviewId = created.json.data.id;
  assert.equal(created.json.data.status, "pending", "Public caller must not bypass moderation");
  assert.equal(created.json.message, "Comentário enviado para análise. Ele aparecerá após aprovação.");
  let details = (await request("/api/links/1")).json.data;
  assert.deepEqual(details.reviews.map((review) => review.id), [1]);
  assert.equal(Number(details.ratingAvg), 5);
  assert.equal(details.ratingCount, 1);
  const search = await request(`/api/admin/reviews?q=${encodeURIComponent("100%_")}`, { admin: true });
  assert.equal(search.json.data.total, 1);
  assert.equal(search.json.data.reviews[0].id, reviewId);
  assert.match(search.response.headers.get("cache-control"), /no-store/);
  console.log("PASS pending reviews stay hidden and cannot alter public scores; search escapes wildcards");

  await database.exec(`INSERT INTO reviews (link_id, author_name, rating, comment)
    SELECT 1, 'Autora de paginação', 2, 'Lote de teste ' || n FROM generate_series(1,21) AS n`);
  const firstPage = (await request("/api/admin/reviews?status=pending&page=1", { admin: true })).json.data;
  const secondPage = (await request("/api/admin/reviews?status=pending&page=2", { admin: true })).json.data;
  assert.equal(firstPage.total, 23);
  assert.deepEqual(firstPage.counts, { pending: 23, approved: 1, rejected: 0 });
  assert.equal(firstPage.pageSize, 20);
  assert.equal(firstPage.reviews.length, 20);
  assert.equal(secondPage.reviews.length, 3);
  assert.equal(new Set([...firstPage.reviews, ...secondPage.reviews].map((review) => review.id)).size, 23);
  assert.equal((await request("/api/admin/reviews?status=all", { admin: true })).json.data.total, 24);
  assert.equal((await request("/api/admin/reviews?q=autora%20nova", { admin: true })).json.data.total, 1);
  assert.equal((await request("/api/admin/reviews?q=comunidade", { admin: true })).json.data.total, 23);
  console.log("PASS status filters, counts, author/title search, and stable pagination");

  async function moderate(id, status, expected = 200) {
    return request(`/api/admin/reviews/${id}`, { method: "PATCH", admin: true, body: { status }, expected });
  }
  await moderate(reviewId, "approved");
  details = (await request("/api/links/1")).json.data;
  assert.deepEqual(details.reviews.map((review) => review.id).sort((a, b) => a - b), [1, reviewId]);
  assert.equal(Number(details.ratingAvg), 3);
  assert.equal(details.ratingCount, 2);
  await moderate(reviewId, "rejected");
  details = (await request("/api/links/1")).json.data;
  assert.deepEqual(details.reviews.map((review) => review.id), [1]);
  assert.equal(Number(details.ratingAvg), 5);
  assert.equal(details.ratingCount, 1);
  await moderate(reviewId, "approved");
  await moderate(reviewId, "approved");
  details = (await request("/api/links/1")).json.data;
  assert.equal(Number(details.ratingAvg), 3);
  assert.equal(details.ratingCount, 2);
  console.log("PASS approval, rejection, reapproval, and idempotent approved-only rating aggregates");

  await database.exec(`
    CREATE FUNCTION fail_rating_update() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'Simulated aggregate write failure'; END;
    $$;
    CREATE TRIGGER fail_rating_update BEFORE UPDATE ON telegram_links
      FOR EACH ROW EXECUTE FUNCTION fail_rating_update();
  `);
  await moderate(2, "approved", 500);
  assert.equal((await database.query("SELECT status FROM reviews WHERE id=2")).rows[0].status, "pending");
  details = (await request("/api/links/1")).json.data;
  assert.equal(details.ratingCount, 2);
  await database.exec("DROP TRIGGER fail_rating_update ON telegram_links; DROP FUNCTION fail_rating_update();");
  await moderate(reviewId, "rejected");
  await moderate(1, "rejected");
  details = (await request("/api/links/1")).json.data;
  assert.equal(details.reviews.length, 0);
  assert.equal(Number(details.ratingAvg), 0);
  assert.equal(details.ratingCount, 0);
  await database.exec(migration);
  assert.equal((await database.query("SELECT status FROM reviews WHERE id=1")).rows[0].status, "rejected");
  console.log("PASS transaction rollback, zero approved reviews, and migration preserving later decisions");
  console.log("All review moderation integration tests passed (in-memory database only).");
  if (process.argv.includes("--keep-server")) {
    // Restore one approved comment and keep the remaining pending/rejected rows
    // so the real UI can be checked using all three moderation states.
    await moderate(1, "approved");
    console.log(`Local preview: ${base}`);
    console.log(`Disposable local login: ${username} / ${password}`);
    console.log("Preview stays available for up to 15 minutes. Ctrl+C stops it and discards all test data.");
    await new Promise((resolve) => {
      const timeout = setTimeout(resolve, 15 * 60 * 1000);
      const stop = () => { clearTimeout(timeout); resolve(); };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    });
  }
} catch (error) {
  console.error(error);
  if (serverOutput) console.error(serverOutput);
  process.exitCode = 1;
} finally {
  if (next && next.exitCode === null) {
    next.kill();
    await Promise.race([new Promise((resolve) => next.once("exit", resolve)), delay(5000)]);
  }
  await socketServer?.stop();
  await database.close();
}
