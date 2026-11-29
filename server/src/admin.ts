import { readConfig } from './config.ts';
import { Store } from './store.ts';
import { EzBookkeeping } from './ezbookkeeping.ts';

const config = readConfig();
const store = new Store(config.DATABASE_PATH, config.TOKEN_ENCRYPTION_KEY);
try {
  const [command, userId] = process.argv.slice(2);
  if (command === 'users') {
    console.table(store.db.prepare(`SELECT u.id,
      CASE WHEN u.subject LIKE 'xhs:%' THEN 'xhs' WHEN u.subject='dev:local' THEN 'development' ELSE 'unknown' END AS auth_method,
      EXISTS(SELECT 1 FROM bindings b WHERE b.user_id=u.id) AS ledger_ready FROM users u`).all());
  } else if (command === 'bind' && userId && process.env.EZ_BIND_TOKEN) {
    const ledger = new EzBookkeeping(config.EZBOOKKEEPING_URL);
    const profile = await ledger.profile(process.env.EZ_BIND_TOKEN);
    const catalog = await ledger.catalog(process.env.EZ_BIND_TOKEN);
    if (!catalog.accounts.length || !catalog.categories.length) throw new Error('Create a CNY account and categories in ezBookkeeping first');
    store.bind(userId, profile.username, process.env.EZ_BIND_TOKEN);
    console.log('Ledger bound successfully. Token is encrypted at rest.');
  } else {
    throw new Error('Usage: npm run users | npm run bind -- <userId> (set EZ_BIND_TOKEN in environment)');
  }
} finally { store.close(); }
