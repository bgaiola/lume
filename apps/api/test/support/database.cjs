const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const path = require('node:path');
const { promisify } = require('node:util');
const { PrismaClient } = require('@prisma/client');

const adminUrl = new URL(
  process.env.LUME_TEST_DATABASE_ADMIN_URL ?? 'postgresql://lume:lume@127.0.0.1:55433/postgres',
);
// These tests create and drop databases. Never on a server that is not this machine's.
assert.ok(
  ['127.0.0.1', 'localhost', '[::1]'].includes(adminUrl.hostname),
  'LUME_TEST_DATABASE_ADMIN_URL has to point to a PostgreSQL on this machine',
);

const apiDir = path.resolve(__dirname, '../..');

async function run(databaseUrl, statement) {
  const client = new PrismaClient({ datasourceUrl: databaseUrl, errorFormat: 'minimal' });
  try {
    await client.$executeRawUnsafe(statement);
  } finally {
    await client.$disconnect();
  }
}

const prisma = (url, ...args) =>
  promisify(execFile)(process.execPath, ['node_modules/prisma/build/index.js', ...args], {
    cwd: apiDir,
    env: { ...process.env, DATABASE_URL: url, PRISMA_HIDE_UPDATE_MESSAGE: '1' },
  });

/** A database of its own for one test file. */
async function createDatabase({ migrated = true } = {}) {
  const name = `lume_api_${randomBytes(6).toString('hex')}`;
  await run(adminUrl.href, `CREATE DATABASE "${name}"`);
  const url = new URL(adminUrl);
  url.pathname = name;
  // Many files run at once against one server.
  url.searchParams.set('connection_limit', '4');
  const database = {
    url: url.href,
    run: (statement) => run(url.href, statement),
    drop: () => run(adminUrl.href, `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`),
  };
  if (migrated) {
    try {
      await prisma(database.url, 'migrate', 'deploy');
    } catch (error) {
      await database.drop();
      throw error;
    }
  }
  return database;
}

module.exports = { apiDir, createDatabase, prisma };
