const { readFile } = require("node:fs/promises");
const { join } = require("node:path");
const { Client } = require("pg");

async function main() {
  const productionBuild = process.argv.includes("--production-build");
  if (productionBuild && process.env.VERCEL_ENV !== "production") {
    console.log("Review moderation migration skipped outside Vercel production.");
    return;
  }
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required for the review moderation migration.");

  const client = new Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 15000 });
  try {
    await client.connect();
    // Bound lock waits so a busy database fails the build instead of blocking it.
    await client.query("SET lock_timeout = '15s'; SET statement_timeout = '60s'");
    const migration = await readFile(join(__dirname, "migrate-review-moderation.sql"), "utf8");
    await client.query(migration);
    console.log("Review moderation schema ready; existing comments preserved.");
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  // Never write connection strings or query parameters to deployment logs.
  console.error("Review moderation migration failed:", error.code || error.name);
  process.exitCode = 1;
});
