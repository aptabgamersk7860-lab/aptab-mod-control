'use strict';
const path = require('path');
const { createServer } = require('./lib/app');

const { ADMIN_TOKEN, CLIENT_KEY } = process.env;
if (!ADMIN_TOKEN || ADMIN_TOKEN.length < 32) {
  console.error('Set ADMIN_TOKEN to a random secret of at least 32 characters.');
  process.exit(1);
}
if (!CLIENT_KEY) console.warn('CLIENT_KEY is not set: anyone who knows this URL can register as a player.');

const PORT = Number(process.env.PORT || 3000);
const control = createServer({
  adminToken: ADMIN_TOKEN,
  clientKey: CLIENT_KEY || '',
  dataFile: path.join(process.env.DATA_DIR || __dirname, 'data.json'),
  trustProxy: process.env.TRUST_PROXY === '1'
});
control.server.listen(PORT, '0.0.0.0', () => console.log(`Aptab Mod Control listening on ${PORT}`));

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => control.close().then(() => process.exit(0)));
}
