import path from 'node:path';
import { isSea } from 'node:sea';

export const PACKAGED = false;
export const APP_ROOT = path.dirname(path.resolve(process.env.ADBFLOW_ENTRY || process.argv[1] || 'server.js'));