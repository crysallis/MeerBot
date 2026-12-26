const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const MINER_SCHEMA = 'import sys; from pathlib import Path; sys.path.insert(0, sys.argv[1]); import db; db.DB_PATH = Path(sys.argv[2]); db.init_db()';

function buildTestDb({ minerDir, out, python = process.env.PYTHON || 'python' }) {
    const target = path.resolve(out);
    if (fs.existsSync(target)) throw new Error(`${target} already exists; build-test-db only writes a new file`);
    execFileSync(python, ['-c', MINER_SCHEMA, path.resolve(minerDir, 'src'), target], { stdio: 'inherit' });
    const botDb = path.join(__dirname, '..', 'utils', 'db.js');
    execFileSync(process.execPath, ['-e', `require(${JSON.stringify(botDb)})`], {
        stdio: 'inherit',
        env: { ...process.env, GUILD_DB_PATH: target },
    });
    return target;
}

module.exports = { buildTestDb };

if (require.main === module) {
    const [minerDir, out] = process.argv.slice(2);
    if (!minerDir || !out) {
        console.error('Usage: node scripts/build-test-db.js <minerDir> <outFile>');
        process.exitCode = 2;
    } else {
        try {
            console.log(`Schema-only test DB written to ${buildTestDb({ minerDir, out })}`);
        } catch (err) {
            console.error(err.message);
            process.exitCode = 1;
        }
    }
}
