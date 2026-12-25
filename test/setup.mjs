import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let dir;

export async function globalSetup() {
    require('dotenv').config({ path: path.join(root, '.env'), quiet: true });
    const source = process.env.TEST_SOURCE_DB || process.env.GUILD_DB_PATH || path.join(root, '../AFKDataMining/guild.db');
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meerbot-test-'));
    const copy = path.join(dir, 'guild.db');
    const Database = require('better-sqlite3');
    const src = new Database(source, { readonly: true, fileMustExist: true });
    src.prepare('VACUUM INTO ?').run(copy);
    src.close();
    const dst = new Database(copy);
    dst.prepare('UPDATE translation_relay_channels SET webhook_id = NULL, webhook_token = NULL').run();
    dst.close();
    process.env.MEERBOT_TEST_DB = copy;
    process.env.GUILD_DB_PATH = copy;
    process.env.ANTHROPIC_API_KEY = 'test-key-not-real';
    process.env.DISCORD_TOKEN = 'test-token-not-real';
}

export async function globalTeardown() {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
}
