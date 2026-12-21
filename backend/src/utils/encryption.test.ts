process.env.NODE_ENV = 'test';
process.env.SUPABASE_URL = 'https://example.supabase.co';
process.env.SUPABASE_ANON_KEY = 'test-anon-key';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
process.env.JWT_SECRET = 'test-jwt-secret';
process.env.ENCRYPTION_KEY = 'test-encryption-key-32-bytes-long';
delete process.env.ENCRYPTION_ALGORITHM;

import crypto from 'crypto';
import { EncryptionService, encryptionService } from './encryption';

const KEY = 'test-encryption-key-32-bytes-long';

describe('EncryptionService', () => {
  it('defaults to aes-256-gcm and roundtrips with an auth tag', () => {
    const blob = encryptionService.encrypt('proxy-password');
    const [ivHex, authTagHex, cipherHex] = blob.split(':');
    expect(Buffer.from(ivHex, 'hex')).toHaveLength(12); // GCM IV
    expect(Buffer.from(authTagHex, 'hex')).toHaveLength(16); // GCM tag
    expect(cipherHex).not.toContain('proxy-password');
    expect(encryptionService.decrypt(blob)).toBe('proxy-password');
  });

  it('uses a fresh IV per encryption', () => {
    expect(encryptionService.encrypt('same')).not.toBe(encryptionService.encrypt('same'));
  });

  it('decrypts legacy aes-256-cbc ciphertext under a GCM configuration', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const legacy = new EncryptionService('aes-256-cbc', KEY);
      const legacyBlob = legacy.encrypt('legacy-secret');
      // Legacy format: 16-byte IV, empty authTag segment.
      const [ivHex, authTagHex] = legacyBlob.split(':');
      expect(Buffer.from(ivHex, 'hex')).toHaveLength(16);
      expect(authTagHex).toBe('');

      const gcm = new EncryptionService('aes-256-gcm', KEY);
      expect(gcm.decrypt(legacyBlob)).toBe('legacy-secret');
      // Inference is symmetric: a GCM blob also decrypts under CBC config.
      expect(legacy.decrypt(gcm.encrypt('new-secret'))).toBe('new-secret');
    } finally {
      warn.mockRestore();
    }
  });

  it('decrypts a CBC blob produced independently of this service (pre-existing DB rows)', () => {
    // Simulate a row written by the old default before the GCM switch.
    const key = Buffer.from(KEY.substring(0, 32));
    const iv = crypto.randomBytes(16);
    const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
    const cipherHex = cipher.update('old-row', 'utf8', 'hex') + cipher.final('hex');
    const blob = `${iv.toString('hex')}::${cipherHex}`;
    expect(new EncryptionService('aes-256-gcm', KEY).decrypt(blob)).toBe('old-row');
  });

  it('detects tampering with GCM ciphertext and auth tag', () => {
    const gcm = new EncryptionService('aes-256-gcm', KEY);
    const [ivHex, authTagHex, cipherHex] = gcm.encrypt('integrity').split(':');

    const flip = (hex: string) => (hex[0] === '0' ? '1' : '0') + hex.slice(1);
    expect(() => gcm.decrypt(`${ivHex}:${authTagHex}:${flip(cipherHex)}`)).toThrow('Failed to decrypt data');
    expect(() => gcm.decrypt(`${ivHex}:${flip(authTagHex)}:${cipherHex}`)).toThrow('Failed to decrypt data');
    expect(() => gcm.decrypt(`${flip(ivHex)}:${authTagHex}:${cipherHex}`)).toThrow('Failed to decrypt data');
  });

  it('warns loudly when configured with a non-AEAD algorithm', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      new EncryptionService('aes-256-cbc', KEY);
      const logged = warn.mock.calls.map((call) => String(call[0])).join('\n');
      expect(logged).toContain('not an authenticated (AEAD) algorithm');
      expect(logged).toContain('aes-256-gcm');
      // The warning must never carry secret material.
      expect(logged).not.toContain(KEY);
    } finally {
      warn.mockRestore();
    }
  });

  it('rejects malformed ciphertext', () => {
    const gcm = new EncryptionService('aes-256-gcm', KEY);
    expect(() => gcm.decrypt('not-a-blob')).toThrow('Failed to decrypt data');
    expect(() => gcm.decrypt('e2e:v2:dGVzdA==')).toThrow('Failed to decrypt data');
  });
});
