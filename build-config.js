// Netlify build step: create site/config.js from environment variables.
// If the variables are not set, the existing site/config.js is kept as it is.
const fs = require('fs');
const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_ANON_KEY;
const currency = process.env.CURRENCY || 'RWF';
if (!url || !key) {
  console.log('SUPABASE_URL or SUPABASE_ANON_KEY not set: keeping site/config.js as it is.');
  process.exit(0);
}
const cfg = { SUPABASE_URL: url, SUPABASE_ANON_KEY: key, CURRENCY: currency };
fs.writeFileSync('site/config.js', 'window.APP_CONFIG = ' + JSON.stringify(cfg, null, 2) + ';\n');
console.log('site/config.js written from environment variables.');
