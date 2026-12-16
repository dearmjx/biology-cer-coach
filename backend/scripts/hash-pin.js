#!/usr/bin/env node
/**
 * Generate a timing-safe scrypt hash for Teacher Admin PIN (ADMIN_PIN_HASH in backend/.env).
 * Usage: node scripts/hash-pin.js 2569
 */
import { hashAdminPin } from '../middleware/security.js';

const pin = process.argv[2];
if (!pin || pin.length < 4) {
  console.error('Usage: node scripts/hash-pin.js <PIN (at least 4 characters)>');
  process.exit(1);
}

console.log(`ADMIN_PIN_HASH=${hashAdminPin(pin)}`);
