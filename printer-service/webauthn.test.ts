import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  newChallenge,
  verifyAuthentication,
  verifyRegistration,
} from './webauthn';

const origin = 'https://orders-admin.madrestacoshop.com';
const rpId = 'orders-admin.madrestacoshop.com';

function cborUint(major: number, value: number): Buffer {
  const prefix = major << 5;
  if (value < 24) return Buffer.from([prefix | value]);
  if (value < 256) return Buffer.from([prefix | 24, value]);
  const buf = Buffer.alloc(3);
  buf[0] = prefix | 25;
  buf.writeUInt16BE(value, 1);
  return buf;
}
const cborInt = (n: number) => (n >= 0 ? cborUint(0, n) : cborUint(1, -1 - n));
const cborBytes = (b: Buffer) => Buffer.concat([cborUint(2, b.length), b]);
const cborText = (s: string) => {
  const b = Buffer.from(s, 'utf8');
  return Buffer.concat([cborUint(3, b.length), b]);
};
const cborMap = (entries: [Buffer, Buffer][]) =>
  Buffer.concat([
    cborUint(5, entries.length),
    ...entries.flatMap(([k, v]) => [k, v]),
  ]);

function buildP256Passkey() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', {
    namedCurve: 'P-256',
  });
  const jwk = publicKey.export({ format: 'jwk' });
  const coseKey = cborMap([
    [cborInt(1), cborInt(2)],
    [cborInt(3), cborInt(-7)],
    [cborInt(-1), cborInt(1)],
    [cborInt(-2), cborBytes(Buffer.from(jwk.x!, 'base64url'))],
    [cborInt(-3), cborBytes(Buffer.from(jwk.y!, 'base64url'))],
  ]);
  const credId = Buffer.from('test-cred-id-1234');
  const rpHash = createHash('sha256').update(rpId).digest();
  const header = Buffer.alloc(5);
  header[0] = 0x45; // UP | UV | AT
  header.writeUInt32BE(0, 1);
  const aaguid = Buffer.alloc(16);
  const len = Buffer.alloc(2);
  len.writeUInt16BE(credId.length, 0);
  const authData = Buffer.concat([
    rpHash,
    header,
    aaguid,
    len,
    credId,
    coseKey,
  ]);
  const attestationObject = cborMap([
    [cborText('fmt'), cborText('none')],
    [cborText('attStmt'), cborMap([])],
    [cborText('authData'), cborBytes(authData)],
  ]);
  return {
    privateKey,
    credId: credId.toString('base64url'),
    attestationObject,
  };
}

function buildAssertion(
  privateKey: ReturnType<typeof generateKeyPairSync>['privateKey'],
  challenge: string,
  { counter = 0, flags = 0x05, customRpId = rpId, customOrigin = origin } = {},
) {
  const clientDataJSON = Buffer.from(
    JSON.stringify({ type: 'webauthn.get', challenge, origin: customOrigin }),
  );
  const rpHash = createHash('sha256').update(customRpId).digest();
  const tail = Buffer.alloc(5);
  tail[0] = flags;
  tail.writeUInt32BE(counter, 1);
  const authenticatorData = Buffer.concat([rpHash, tail]);
  const clientHash = createHash('sha256').update(clientDataJSON).digest();
  const signature = sign(
    'sha256',
    Buffer.concat([authenticatorData, clientHash]),
    privateKey,
  );
  return {
    clientDataJSON: clientDataJSON.toString('base64url'),
    authenticatorData: authenticatorData.toString('base64url'),
    signature: signature.toString('base64url'),
  };
}

describe('WebAuthn passkey verification', () => {
  it('registers a P-256 passkey and verifies assertions', () => {
    const { privateKey, credId, attestationObject } = buildP256Passkey();
    const challenge = newChallenge();
    const clientDataJSON = Buffer.from(
      JSON.stringify({ type: 'webauthn.create', challenge, origin }),
    ).toString('base64url');
    const created = verifyRegistration({
      id: credId,
      clientDataJSON,
      attestationObject: attestationObject.toString('base64url'),
      transports: ['internal', 'hybrid', 'unknown'],
      expectedChallenge: challenge,
      expectedOrigin: origin,
      expectedRpId: rpId,
    });
    expect(created.credentialId).toBe(credId);
    expect(created.algorithm).toBe(-7);
    expect(created.transports).toEqual(['internal', 'hybrid']);

    const loginChallenge = newChallenge();
    const assertion = buildAssertion(privateKey, loginChallenge, {
      counter: 5,
    });
    expect(
      verifyAuthentication({
        ...assertion,
        expectedChallenge: loginChallenge,
        expectedOrigin: origin,
        expectedRpId: rpId,
        credential: created,
      }),
    ).toEqual({ newCounter: 5n });

    // Counter rollback is rejected once a non-zero counter has been recorded.
    const replay = buildAssertion(privateKey, loginChallenge, { counter: 5 });
    expect(() =>
      verifyAuthentication({
        ...replay,
        expectedChallenge: loginChallenge,
        expectedOrigin: origin,
        expectedRpId: rpId,
        credential: { ...created, counter: 5n },
      }),
    ).toThrow('counter');
  });

  it('rejects wrong origin, wrong RP ID, missing UV, or tampered signatures', () => {
    const { privateKey, credId, attestationObject } = buildP256Passkey();
    const challenge = newChallenge();
    const created = verifyRegistration({
      id: credId,
      clientDataJSON: Buffer.from(
        JSON.stringify({ type: 'webauthn.create', challenge, origin }),
      ).toString('base64url'),
      attestationObject: attestationObject.toString('base64url'),
      expectedChallenge: challenge,
      expectedOrigin: origin,
      expectedRpId: rpId,
    });
    const loginChallenge = newChallenge();
    expect(() =>
      verifyAuthentication({
        ...buildAssertion(privateKey, loginChallenge, {
          customOrigin: 'https://evil.example',
        }),
        expectedChallenge: loginChallenge,
        expectedOrigin: origin,
        expectedRpId: rpId,
        credential: created,
      }),
    ).toThrow('origin');
    expect(() =>
      verifyAuthentication({
        ...buildAssertion(privateKey, loginChallenge, {
          customRpId: 'evil.example',
        }),
        expectedChallenge: loginChallenge,
        expectedOrigin: origin,
        expectedRpId: rpId,
        credential: created,
      }),
    ).toThrow('RP ID');
    expect(() =>
      verifyAuthentication({
        ...buildAssertion(privateKey, loginChallenge, { flags: 0x01 }),
        expectedChallenge: loginChallenge,
        expectedOrigin: origin,
        expectedRpId: rpId,
        credential: created,
      }),
    ).toThrow('user verification');
    const badSig = buildAssertion(privateKey, loginChallenge);
    expect(() =>
      verifyAuthentication({
        ...badSig,
        signature: Buffer.from('not-a-valid-sig').toString('base64url'),
        expectedChallenge: loginChallenge,
        expectedOrigin: origin,
        expectedRpId: rpId,
        credential: created,
      }),
    ).toThrow('signature');
  });
});
