import { generateKeyPairSync } from 'node:crypto';
import { pathToFileURL } from 'node:url';

export function credentialKeyLines() {
  const pair = generateKeyPairSync('rsa', {
    modulusLength: 3072,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'der' },
  });
  return {
    CREDENTIALS_PUBLIC_KEY: pair.publicKey.toString('base64'),
    CREDENTIALS_PRIVATE_KEY: pair.privateKey.toString('base64'),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  for (const [name, value] of Object.entries(credentialKeyLines())) console.log(`${name}=${value}`);
}
