import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { config } from '../config/index.js';

/**
 * AES-256-GCM encryption at rest for per-node Proxmox API tokens and BMC/webhook credentials.
 * Uses TOKEN_ENCRYPTION_KEY when set, otherwise derives a domain-separated key from POSTGRES_PASSWORD
 * so existing single-env deployments upgrade without crashing.
 */

const PREFIX = 'v1:';

function deriveKey(secret?: string): Buffer {
  const material = secret || config.tokenEncryptionKey || config.database.password;
  if (!material) throw new Error('No encryption key material available (set TOKEN_ENCRYPTION_KEY or POSTGRES_PASSWORD).');
  return createHmac('sha256', 'examlab-node-secrets-v1').update(material, 'utf8').digest();
}

export function encryptSecret(plaintext: string, keyOverride?: string): string {
  if (!plaintext) return '';
  const key = deriveKey(keyOverride);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptSecret(encoded: string | null | undefined, keyOverride?: string): string {
  if (!encoded) return '';
  if (!encoded.startsWith(PREFIX)) return encoded; // graceful upgrade for plain legacy values
  const parts = encoded.slice(PREFIX.length).split(':');
  if (parts.length !== 3) throw new Error('Malformed encrypted secret.');
  const [ivB64, tagB64, dataB64] = parts;
  const key = deriveKey(keyOverride);
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]).toString('utf8');
}

export function encryptJson<T extends object>(value: T | null | undefined, keyOverride?: string): string | null {
  if (!value) return null;
  return encryptSecret(JSON.stringify(value), keyOverride);
}

export function decryptJson<T>(encoded: string | null | undefined, keyOverride?: string): T | null {
  const raw = decryptSecret(encoded, keyOverride);
  if (!raw) return null;
  return JSON.parse(raw) as T;
}
