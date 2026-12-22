import {
  createHash,
  createPublicKey,
  randomBytes,
  timingSafeEqual,
  verify,
} from 'node:crypto';

export const supportedAlgorithms = [-7, -257] as const;

export class WebAuthnError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export const newChallenge = () => randomBytes(32).toString('base64url');

export function fromBase64Url(value: unknown, label: string): Buffer {
  if (
    typeof value !== 'string' ||
    !value ||
    value.length > 32768 ||
    !/^[A-Za-z0-9_-]+$/.test(value)
  )
    throw new WebAuthnError(`Invalid ${label}.`);
  return Buffer.from(value, 'base64url');
}

function sha256(data: Uint8Array | string): Buffer {
  return createHash('sha256').update(data).digest();
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Minimal strict CBOR decoder for WebAuthn attestation objects and COSE keys. */
export function decodeCbor(
  buf: Buffer,
  offset = 0,
  depth = 0,
): { value: unknown; nextOffset: number } {
  if (depth > 16 || offset >= buf.length)
    throw new WebAuthnError('Malformed WebAuthn binary data.');
  const head = buf[offset++];
  const major = head >> 5;
  const info = head & 0x1f;
  const readUint = (): number => {
    if (info < 24) return info;
    if (info === 24) {
      if (offset + 1 > buf.length) throw new WebAuthnError('Truncated CBOR.');
      return buf[offset++];
    }
    if (info === 25) {
      if (offset + 2 > buf.length) throw new WebAuthnError('Truncated CBOR.');
      const n = buf.readUInt16BE(offset);
      offset += 2;
      return n;
    }
    if (info === 26) {
      if (offset + 4 > buf.length) throw new WebAuthnError('Truncated CBOR.');
      const n = buf.readUInt32BE(offset);
      offset += 4;
      return n;
    }
    if (info === 27) {
      if (offset + 8 > buf.length) throw new WebAuthnError('Truncated CBOR.');
      const n = Number(buf.readBigUInt64BE(offset));
      offset += 8;
      if (!Number.isSafeInteger(n))
        throw new WebAuthnError('CBOR integer out of range.');
      return n;
    }
    throw new WebAuthnError('Unsupported CBOR encoding.');
  };
  if (major === 0) return { value: readUint(), nextOffset: offset };
  if (major === 1) return { value: -1 - readUint(), nextOffset: offset };
  if (major === 2) {
    const length = readUint();
    if (offset + length > buf.length)
      throw new WebAuthnError('Truncated CBOR bytes.');
    return {
      value: buf.subarray(offset, offset + length),
      nextOffset: offset + length,
    };
  }
  if (major === 3) {
    const length = readUint();
    if (offset + length > buf.length)
      throw new WebAuthnError('Truncated CBOR string.');
    return {
      value: buf.subarray(offset, offset + length).toString('utf8'),
      nextOffset: offset + length,
    };
  }
  if (major === 4) {
    const count = readUint();
    if (count > 256) throw new WebAuthnError('CBOR array too large.');
    const items: unknown[] = [];
    for (let i = 0; i < count; i++) {
      const next = decodeCbor(buf, offset, depth + 1);
      items.push(next.value);
      offset = next.nextOffset;
    }
    return { value: items, nextOffset: offset };
  }
  if (major === 5) {
    const count = readUint();
    if (count > 256) throw new WebAuthnError('CBOR map too large.');
    const entries = new Map<unknown, unknown>();
    for (let i = 0; i < count; i++) {
      const key = decodeCbor(buf, offset, depth + 1);
      const val = decodeCbor(buf, key.nextOffset, depth + 1);
      entries.set(key.value, val.value);
      offset = val.nextOffset;
    }
    return { value: entries, nextOffset: offset };
  }
  if (major === 6) {
    readUint();
    return decodeCbor(buf, offset, depth + 1);
  }
  if (major === 7) {
    if (info === 20) return { value: false, nextOffset: offset };
    if (info === 21) return { value: true, nextOffset: offset };
    if (info === 22) return { value: null, nextOffset: offset };
    if (info === 23) return { value: undefined, nextOffset: offset };
    if (info === 25) return { value: 0, nextOffset: offset + 2 };
    if (info === 26) return { value: 0, nextOffset: offset + 4 };
    if (info === 27) return { value: 0, nextOffset: offset + 8 };
  }
  throw new WebAuthnError('Unsupported CBOR type.');
}

function coseToSpki(cose: unknown): { publicKey: string; algorithm: number } {
  if (!(cose instanceof Map))
    throw new WebAuthnError('Invalid passkey public key.');
  const kty = cose.get(1);
  const alg = cose.get(3);
  if (kty === 2 && alg === -7 && cose.get(-1) === 1) {
    const x = cose.get(-2);
    const y = cose.get(-3);
    if (
      !Buffer.isBuffer(x) ||
      !Buffer.isBuffer(y) ||
      x.length !== 32 ||
      y.length !== 32
    )
      throw new WebAuthnError('Invalid P-256 passkey coordinates.');
    const der = createPublicKey({
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: x.toString('base64url'),
        y: y.toString('base64url'),
      },
      format: 'jwk',
    }).export({ type: 'spki', format: 'der' });
    return { publicKey: der.toString('base64'), algorithm: -7 };
  }
  if (kty === 3 && alg === -257) {
    const n = cose.get(-1);
    const e = cose.get(-2);
    if (!Buffer.isBuffer(n) || !Buffer.isBuffer(e) || n.length < 256)
      throw new WebAuthnError('Invalid RSA passkey key.');
    const der = createPublicKey({
      key: {
        kty: 'RSA',
        n: n.toString('base64url'),
        e: e.toString('base64url'),
      },
      format: 'jwk',
    }).export({ type: 'spki', format: 'der' });
    return { publicKey: der.toString('base64'), algorithm: -257 };
  }
  throw new WebAuthnError('Unsupported passkey algorithm.');
}

function verifyClientData(
  raw: Buffer,
  expectedType: 'webauthn.create' | 'webauthn.get',
  expectedChallenge: string,
  expectedOrigin: string,
): Buffer {
  let parsed: Record<string, unknown>;
  try {
    const value: unknown = JSON.parse(raw.toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new Error();
    parsed = value as Record<string, unknown>;
  } catch {
    throw new WebAuthnError('Invalid WebAuthn clientDataJSON.');
  }
  if (parsed.type !== expectedType)
    throw new WebAuthnError('Unexpected WebAuthn ceremony type.');
  if (
    typeof parsed.challenge !== 'string' ||
    !sameBytes(
      Buffer.from(parsed.challenge, 'utf8'),
      Buffer.from(expectedChallenge, 'utf8'),
    )
  )
    throw new WebAuthnError('Passkey challenge did not match.');
  if (parsed.origin !== expectedOrigin)
    throw new WebAuthnError('Passkey origin did not match this admin address.');
  if (parsed.crossOrigin === true)
    throw new WebAuthnError('Cross-origin passkey ceremonies are refused.');
  return sha256(raw);
}

function parseAuthData(authData: Buffer, expectedRpId: string) {
  if (authData.length < 37)
    throw new WebAuthnError('Truncated authenticatorData.');
  if (!sameBytes(authData.subarray(0, 32), sha256(expectedRpId)))
    throw new WebAuthnError('Passkey RP ID did not match.');
  const flags = authData[32];
  if ((flags & 0x01) === 0)
    throw new WebAuthnError('Passkey user presence was not confirmed.');
  if ((flags & 0x04) === 0)
    throw new WebAuthnError(
      'Passkey user verification (biometrics/PIN) is required.',
    );
  const counter = authData.readUInt32BE(33);
  return {
    flags,
    counter,
    attested: flags & 0x40 ? authData.subarray(37) : undefined,
  };
}

const allowedTransports = new Set([
  'internal',
  'hybrid',
  'usb',
  'nfc',
  'ble',
  'smart-card',
]);

export function verifyRegistration({
  id,
  clientDataJSON,
  attestationObject,
  transports,
  expectedChallenge,
  expectedOrigin,
  expectedRpId,
}: {
  id?: unknown;
  clientDataJSON: unknown;
  attestationObject: unknown;
  transports?: unknown;
  expectedChallenge: string;
  expectedOrigin: string;
  expectedRpId: string;
}): {
  credentialId: string;
  publicKey: string;
  algorithm: number;
  counter: bigint;
  transports: string[];
} {
  verifyClientData(
    fromBase64Url(clientDataJSON, 'clientDataJSON'),
    'webauthn.create',
    expectedChallenge,
    expectedOrigin,
  );
  const attestation = decodeCbor(
    fromBase64Url(attestationObject, 'attestationObject'),
  ).value;
  if (!(attestation instanceof Map))
    throw new WebAuthnError('Invalid attestationObject.');
  const authData = attestation.get('authData');
  if (!Buffer.isBuffer(authData))
    throw new WebAuthnError('Missing authData in attestationObject.');
  const { counter, attested } = parseAuthData(authData, expectedRpId);
  if (!attested || attested.length < 18)
    throw new WebAuthnError('Missing attested credential data.');
  const credIdLength = attested.readUInt16BE(16);
  if (
    credIdLength < 1 ||
    credIdLength > 1023 ||
    attested.length < 18 + credIdLength
  )
    throw new WebAuthnError('Invalid passkey credential ID length.');
  const credentialId = attested
    .subarray(18, 18 + credIdLength)
    .toString('base64url');
  if (id !== undefined && id !== credentialId)
    throw new WebAuthnError('Credential ID did not match attestation.');
  const { value: coseKey } = decodeCbor(attested, 18 + credIdLength);
  const { publicKey, algorithm } = coseToSpki(coseKey);
  const cleanTransports = Array.isArray(transports)
    ? [
        ...new Set(
          transports.filter(
            (t): t is string =>
              typeof t === 'string' && allowedTransports.has(t),
          ),
        ),
      ]
    : [];
  return {
    credentialId,
    publicKey,
    algorithm,
    counter: BigInt(counter),
    transports: cleanTransports,
  };
}

export function verifyAuthentication({
  clientDataJSON,
  authenticatorData,
  signature,
  expectedChallenge,
  expectedOrigin,
  expectedRpId,
  credential,
}: {
  clientDataJSON: unknown;
  authenticatorData: unknown;
  signature: unknown;
  expectedChallenge: string;
  expectedOrigin: string;
  expectedRpId: string;
  credential: {
    publicKey: string;
    algorithm: number;
    counter: bigint;
  };
}): { newCounter: bigint } {
  const clientDataHash = verifyClientData(
    fromBase64Url(clientDataJSON, 'clientDataJSON'),
    'webauthn.get',
    expectedChallenge,
    expectedOrigin,
  );
  const authData = fromBase64Url(authenticatorData, 'authenticatorData');
  const { counter } = parseAuthData(authData, expectedRpId);
  const sig = fromBase64Url(signature, 'signature');
  const signed = Buffer.concat([authData, clientDataHash]);
  const key = createPublicKey({
    key: Buffer.from(credential.publicKey, 'base64'),
    format: 'der',
    type: 'spki',
  });
  if (!verify('sha256', signed, key, sig))
    throw new WebAuthnError('Passkey signature could not be verified.', 401);
  const nextCounter = BigInt(counter);
  if (credential.counter > 0n && nextCounter <= credential.counter)
    throw new WebAuthnError(
      'Passkey counter did not advance. Sign-in refused.',
      401,
    );
  return { newCounter: nextCounter };
}
