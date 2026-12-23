const fs = require('fs');
const path = require('path');

const SLASH_DIR = path.join(__dirname, '..', 'slash-commands');

// Every loader of slash-commands/ goes through here so *.test.js files are
// never required (requiring one runs its tests in the calling process).
function commandFiles(dir = SLASH_DIR) {
    return fs.readdirSync(dir)
        .filter(f => f.endsWith('.js') && !f.endsWith('.test.js'))
        .map(f => path.join(dir, f));
}

module.exports = { commandFiles, SLASH_DIR };
