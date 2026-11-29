const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '../apps/xhs-widget');
const app = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8'));
if (app.pages.length !== 1) throw new Error('Widget must have exactly one page');
let total = 0;
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (/^(config\.local|project\.)/.test(entry.name)) continue;
    const name = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(name);
    else {
      const body = fs.readFileSync(name, 'utf8'); total += Buffer.byteLength(body);
      if (entry.name.endsWith('.js')) execFileSync(process.execPath, ['--check', name], { stdio: 'pipe' });
      if (entry.name.endsWith('.json')) JSON.parse(body);
    }
  }
}
walk(root);
for (const page of app.pages) for (const ext of ['.js', '.json', '.css', '.xhsml']) {
  if (!fs.existsSync(path.join(root, page + ext))) throw new Error('Missing page file: ' + page + ext);
}
if (total > 2 * 1024 * 1024) throw new Error('Widget exceeds 2 MiB source-size budget');
console.log(`Widget: one page, JS/JSON valid, ${total} source bytes (IDE compilation still required).`);
