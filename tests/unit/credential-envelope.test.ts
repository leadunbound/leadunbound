import { createPublicKey, generateKeyPairSync, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  CREDENTIAL_ALGORITHM,
  credentialKeyId,
  generateCredentialKeyPair,
  loadCredentialPrivateKey,
  loadCredentialPublicKey,
  openCredential,
  sealCredential,
} from '../../packages/shared/src/credential-envelope.js';

const pair = generateCredentialKeyPair();
const next = generateCredentialKeyPair();
const publicKey = loadCredentialPublicKey(pair.publicKey);
const privateKey = loadCredentialPrivateKey(pair.privateKey);
const binding = { workspaceId: 'w1', providerId: 'p1', credentialId: 'c1', version: 1 };
const secret = 'sk-synthetic-000000000000';

describe('credential envelope', () => {
  it('encrypts with the public key and decrypts only with the private key', () => {
    const sealed = sealCredential(publicKey, binding, secret);
    expect(sealed.algorithm).toBe(CREDENTIAL_ALGORITHM);
    expect(Buffer.from(sealed.ciphertext).includes(secret)).toBe(false);
    expect(openCredential([privateKey], binding, sealed)).toBe(secret);
    expect(() => openCredential([publicKey], binding, sealed)).toThrow();
  });

  it('randomizes every ciphertext and wrapped key', () => {
    const [first, second] = [sealCredential(publicKey, binding, secret), sealCredential(publicKey, binding, secret)];
    expect(Buffer.from(first.ciphertext).equals(Buffer.from(second.ciphertext))).toBe(false);
    expect(Buffer.from(first.wrappedKey).equals(Buffer.from(second.wrappedKey))).toBe(false);
  });

  it.each([['workspaceId', 'w2'], ['providerId', 'p2'], ['credentialId', 'c2'], ['version', 2]] as const)(
    'refuses a row moved to another %s',
    (field, value) => {
      const sealed = sealCredential(publicKey, binding, secret);
      expect(() => openCredential([privateKey], { ...binding, [field]: value }, sealed)).toThrow();
    },
  );

  it('refuses changed bytes, another algorithm and an unknown key', () => {
    const sealed = sealCredential(publicKey, binding, secret);
    const changed = new Uint8Array(sealed.ciphertext);
    changed[changed.length - 1]! ^= 1;
    expect(() => openCredential([privateKey], binding, { ...sealed, ciphertext: changed })).toThrow();
    expect(() => openCredential([privateKey], binding, { ...sealed, ciphertext: sealed.ciphertext.slice(0, 20) })).toThrow();
    expect(() => openCredential([privateKey], binding, { ...sealed, algorithm: 'synthetic' })).toThrow('algorithm');
    expect(() => openCredential([loadCredentialPrivateKey(next.privateKey)], binding, sealed)).toThrow('No private key');
  });

  it('refuses a changed IV, tag or wrapped key', () => {
    const sealed = sealCredential(publicKey, binding, secret);
    const flip = (bytes: Uint8Array, index: number) => {
      const copy = new Uint8Array(bytes);
      copy[index]! ^= 1;
      return copy;
    };
    for (const index of [0, 12]) {
      expect(() => openCredential([privateKey], binding, { ...sealed, ciphertext: flip(sealed.ciphertext, index) })).toThrow();
    }
    expect(() => openCredential([privateKey], binding, { ...sealed, wrappedKey: flip(sealed.wrappedKey, 100) })).toThrow();
  });

  it('applies the key size limits when sealing and loading, not only at start', () => {
    const weak = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey;
    expect(() => sealCredential(weak, binding, secret)).toThrow('3072');
    const modulus = randomBytes(1536);
    modulus[0]! |= 0x80;
    modulus[modulus.length - 1]! |= 1;
    const huge = createPublicKey({ key: { kty: 'RSA', n: modulus.toString('base64url'), e: 'AQAB' }, format: 'jwk' });
    expect(() => sealCredential(huge, binding, secret)).toThrow('8192');
    expect(() => loadCredentialPublicKey(huge.export({ type: 'spki', format: 'der' }).toString('base64'))).toThrow('8192');
  });

  it('keeps old credentials readable while a rotation is under way', () => {
    const keys = [privateKey, loadCredentialPrivateKey(next.privateKey)];
    const before = sealCredential(publicKey, binding, secret);
    const after = sealCredential(loadCredentialPublicKey(next.publicKey), binding, secret);
    expect(before.keyId).not.toBe(after.keyId);
    expect(credentialKeyId(privateKey)).toBe(before.keyId);
    expect([openCredential(keys, binding, before), openCredential(keys, binding, after)]).toEqual([secret, secret]);
  });

  it('rejects short, non-RSA and private keys as the public key', () => {
    const weak = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'der' });
    const other = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ type: 'spki', format: 'der' });
    expect(() => loadCredentialPublicKey(weak.toString('base64'))).toThrow('3072');
    expect(() => loadCredentialPublicKey(other.toString('base64'))).toThrow('RSA');
    expect(() => loadCredentialPublicKey(pair.privateKey)).toThrow();
    expect(() => loadCredentialPublicKey('not-a-key')).toThrow();
  });
});
