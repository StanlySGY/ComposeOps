import Database from '../sqlite.js';
import { chmodSync, mkdirSync } from 'fs';
import { fileURLToPath } from 'url';
import path from 'path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DB_PATH = process.env.DB_PATH || path.join(__dirname, '../../../data/opsdash.db');

// 父目录可能不存在(CI fresh checkout / 首次运行):better-sqlite3 只建文件不建目录。
mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new Database(DB_PATH);
chmodSync(DB_PATH, 0o600);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

export default db;
