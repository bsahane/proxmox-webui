import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decryptJson, decryptSecret, encryptJson, encryptSecret } from './crypto.js';

test('encryptSecret round-trips with random IVs and detects tampering', () => {
  const key = 'unit-test-key-material';
  const token = 'examlab@pve!controller=12345678-aaaa-bbbb-cccc-1234567890ab';
  const a = encryptSecret(token, key);
  const b = encryptSecret(token, key);
  assert.ok(a.startsWith('v1:'));
  assert.notEqual(a, b, 'each encryption uses a fresh random IV');
  assert.equal(decryptSecret(a, key), token);
  assert.equal(decryptSecret(b, key), token);
  assert.equal(decryptSecret('', key), '');
  assert.equal(decryptSecret(null, key), '');

  // Wrong key or tampered ciphertext fails GCM authentication
  assert.throws(() => decryptSecret(a, 'wrong-key'));
  // Flip one ciphertext byte (not the base64 tail, whose padding bits the decoder ignores).
  const [prefix, iv, tag, body] = a.split(':');
  const bytes = Buffer.from(body, 'base64');
  bytes[bytes.length >> 1] ^= 0x01;
  const tampered = [prefix, iv, tag, bytes.toString('base64')].join(':');
  assert.throws(() => decryptSecret(tampered, key));
});

test('encryptJson and decryptJson round-trip structured power configs', () => {
  const key = 'json-key';
  const cfg = { mac: 'AA:BB:CC:DD:EE:FF', broadcastIp: '192.168.1.255', port: 9 };
  const enc = encryptJson(cfg, key);
  assert.ok(enc && !enc.includes('AA:BB'));
  assert.deepEqual(decryptJson(enc, key), cfg);
  assert.equal(decryptJson(null, key), null);
});
