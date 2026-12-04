'use strict';
// Tests never touch the real ~/.yamori: per-user settings go to a temp folder.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
if (!process.env.YAMORI_USER_DIR) process.env.YAMORI_USER_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'yamori-user-'));
module.exports = process.env.YAMORI_USER_DIR;
