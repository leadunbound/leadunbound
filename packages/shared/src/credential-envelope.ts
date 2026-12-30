import {
  constants,
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  privateDecrypt,
  publicEncrypt,
  randomBytes,
  type KeyObject,
} from 'node:crypto';

export const CREDENTIAL_ALGORITHM = 'rsa-oaep-256+aes-256-gcm';
const MODULUS_BITS = 3072;
const MAX_MODULUS_BITS = 8192;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const padding = { padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' };

export interface CredentialBinding {
  workspaceId: string;
  providerId: string;
  credentialId: string;
  version: number;
}

export interface SealedCredential {
  ciphertext: Uint8Array<ArrayBuffer>;
  wrappedKey: Uint8Array<ArrayBuffer>;
  keyId: string;
  algorithm: typeof CREDENTIAL_ALGORITHM;
}

function checked(key: KeyObject): KeyObject {
  const bits = key.asymmetricKeyDetails?.modulusLength ?? 0;
  if (key.asymmetricKeyType !== 'rsa' || bits < MODULUS_BITS || bits > MAX_MODULUS_BITS) {
    throw new Error(`The credential key must be RSA with ${MODULUS_BITS} to ${MAX_MODULUS_BITS} bits`);
  }
  return key;
}

export function loadCredentialPublicKey(base64: string): KeyObject {
  return checked(createPublicKey({ key: Buffer.from(base64, 'base64'), format: 'der', type: 'spki' }));
}

export function loadCredentialPrivateKey(base64: string): KeyObject {
  return checked(createPrivateKey({ key: Buffer.from(base64, 'base64'), format: 'der', type: 'pkcs8' }));
}

export function generateCredentialKeyPair(): { publicKey: string; privateKey: string } {
  const pair = generateKeyPairSync('rsa', {
    modulusLength: MODULUS_BITS,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'der' },
  });
  return { publicKey: pair.publicKey.toString('base64'), privateKey: pair.privateKey.toString('base64') };
}

export function credentialKeyId(key: KeyObject): string {
  const publicKey = key.type === 'private' ? createPublicKey(key) : key;
  return createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 32);
}

const bound = (binding: CredentialBinding, keyId: string) =>
  Buffer.from(JSON.stringify([binding.workspaceId, binding.providerId, binding.credentialId, binding.version, keyId, CREDENTIAL_ALGORITHM]));

export function sealCredential(publicKey: KeyObject, binding: CredentialBinding, secret: string): SealedCredential {
  const keyId = credentialKeyId(checked(publicKey));
  const dataKey = randomBytes(32);
  try {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', dataKey, iv).setAAD(bound(binding, keyId));
    const body = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
    return {
      ciphertext: new Uint8Array(Buffer.concat([iv, cipher.getAuthTag(), body])),
      wrappedKey: new Uint8Array(publicEncrypt({ key: publicKey, ...padding }, dataKey)),
      keyId,
      algorithm: CREDENTIAL_ALGORITHM,
    };
  } finally {
    dataKey.fill(0);
  }
}

export function openCredential(
  privateKeys: readonly KeyObject[],
  binding: CredentialBinding,
  sealed: { ciphertext: Uint8Array; wrappedKey: Uint8Array; keyId: string; algorithm: string },
): string {
  if (sealed.algorithm !== CREDENTIAL_ALGORITHM) throw new Error('Unsupported credential algorithm');
  const key = privateKeys.find((candidate) => credentialKeyId(candidate) === sealed.keyId);
  if (!key) throw new Error('No private key for this credential');
  const dataKey = privateDecrypt({ key: checked(key), ...padding }, sealed.wrappedKey);
  try {
    const data = Buffer.from(sealed.ciphertext);
    const decipher = createDecipheriv('aes-256-gcm', dataKey, data.subarray(0, IV_BYTES), { authTagLength: TAG_BYTES })
      .setAAD(bound(binding, sealed.keyId))
      .setAuthTag(data.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    return Buffer.concat([decipher.update(data.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]).toString('utf8');
  } finally {
    dataKey.fill(0);
  }
}
