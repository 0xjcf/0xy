import { openDb, migrate, DEFAULT_DB_PATH } from './index.js';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const path = process.env.FACTORY_DB ?? DEFAULT_DB_PATH;
mkdirSync(dirname(path), { recursive: true });
const db = openDb(path);
migrate(db);
console.log(`migrated ${path}`);
db.close();
