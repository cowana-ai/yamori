'use strict';
// Entry for dist/mcp.js. Inside a bundle, `require.main === module` in
// src/project/mcp.js is never true, so the "run as a script" check lives here:
// `node dist/mcp.js …` starts the server, and the launcher's require() doesn't.
const server = require('../src/project/mcp.js');

module.exports = server;
if (require.main && require.main.filename === __filename) server.main();
