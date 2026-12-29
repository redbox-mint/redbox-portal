import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { promisify } from 'node:util';

/** The installed authenticator requires an HTTPS JWKS. Keep certificate verification
 * enabled and add the disposable loopback certificate only during the signed calls. */
export async function withMcpIssuer<T>(run: (issuer: {
  url: string;
  signed<R>(audience: string, exchange: (token: string) => Promise<R>): Promise<R>;
}) => Promise<T>) {
  const directory = await mkdtemp(path.join(tmpdir(), 'mcp-issuer-'));
  try {
    const key = path.join(directory, 'key.pem');
    const cert = path.join(directory, 'cert.pem');
    await promisify(execFile)('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1',
      '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', key, '-out', cert,
    ], { timeout: 15000 });
    const certificate = await readFile(cert, 'utf8');
    const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const jwk = { ...pair.publicKey.export({ format: 'jwk' }), alg: 'RS256', kid: 'fixture', use: 'sig' };
    let reads = 0;
    const server = createServer({ key: await readFile(key), cert: certificate }, (req, res) => {
      if (req.method !== 'GET' || req.url !== '/keys') {
        res.writeHead(404).end();
        return;
      }
      reads++;
      res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
      res.end(JSON.stringify({ keys: [jwk] }));
    });
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      const address = server.address();
      assert(address && typeof address !== 'string');
      const url = 'https://127.0.0.1:' + address.port;
      return await run({
        url,
        async signed(audience, exchange) {
          assert.equal(reads, 0, 'unsigned requests must not access JWKS');
          const now = Math.floor(Date.now() / 1000);
          const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
          const input = encode({ alg: 'RS256', kid: jwk.kid, typ: 'at+jwt' }) + '.' + encode({
            iss: url, aud: audience, iat: now, exp: now + 300, sub: 'fixture-subject',
            preferred_username: 'mcp-reader', scope: 'redbox.reporting',
          });
          const token = input + '.' + sign('RSA-SHA256', Buffer.from(input), pair.privateKey).toString('base64url');
          const previous = getCACertificates();
          try {
            setDefaultCACertificates([...previous, certificate]);
            const result = await exchange(token);
            assert.equal(reads, 1, 'the application verifier should reuse the JWKS');
            return result;
          } finally {
            setDefaultCACertificates(previous);
          }
        },
      });
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
