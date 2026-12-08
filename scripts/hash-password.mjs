#!/usr/bin/env node
/**
 * Mints a password hash for Arena AI's access gate.
 *
 *   node scripts/hash-password.mjs '@Sisir_Sinha'
 *
 * PBKDF2-SHA256 (600k iterations) is used because WebCrypto can verify the
 * same hash in the browser, so one secret works for both the Node server and
 * the static GitHub Pages demo.
 *
 * The output is a *hash* — safe to paste into a repository secret. The
 * password itself must never be committed.
 */
import crypto from 'node:crypto';
import { PBKDF2 } from '../lib/auth.js';

const password = process.argv[2];
if (!password) {
  console.error('usage: node scripts/hash-password.mjs <password>');
  process.exit(1);
}

const salt = crypto.randomBytes(16);
const dk = crypto.pbkdf2Sync(password, salt, PBKDF2.iterations, PBKDF2.keylen, PBKDF2.digest);
const hash = `pbkdf2$${PBKDF2.digest}$${PBKDF2.iterations}$${salt.toString('base64')}$${dk.toString('base64')}`;

console.log(hash);
