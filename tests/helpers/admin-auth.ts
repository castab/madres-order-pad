import { randomUUID } from 'node:crypto';
import {
  ADMIN_CHALLENGE_MS,
  ADMIN_ENROLL_MINUTES,
  AdminAuthError,
  cleanAdminLabel,
  type AdminAuth,
  type AdminPasskeyInfo,
  type AdminSessionInfo,
} from '../../printer-service/admin-auth';
import { deviceLabel, opaque, secret } from '../../printer-service/auth';
import { newAccessCode } from '../../printer-service/access-admin';
import { parseAccessCode, SESSION_HOURS } from '../../src/lib/auth/model';
import {
  newChallenge,
  verifyAuthentication,
  verifyRegistration,
  WebAuthnError,
} from '../../printer-service/webauthn';

interface StoredPasskey {
  id: string;
  credentialId: string;
  publicKey: string;
  algorithm: number;
  counter: bigint;
  label: string;
  transports: string[];
  createdAt: Date;
  lastUsedAt?: Date;
}

interface StoredEnrollment {
  id: string;
  code: string;
  label: string;
  expiresAt: Date;
  usedAt?: Date;
}

/** In-memory AdminAuth test double using real WebAuthn cryptographic verification. */
export class MemoryAdminAuth implements AdminAuth {
  readonly passkeys = new Map<string, StoredPasskey>();
  readonly sessions = new Map<string, AdminSessionInfo>();
  readonly enrollments = new Map<string, StoredEnrollment>();
  private readonly challenges = new Map<
    string,
    | { kind: 'login'; challenge: string; expiresAt: number }
    | {
        kind: 'enroll';
        challenge: string;
        enrollmentId: string;
        label: string;
        expiresAt: number;
      }
  >();

  constructor(
    readonly origin: URL,
    private now = () => new Date(),
  ) {}

  mintEnrollment(label = 'Owner phone') {
    const id = randomUUID();
    const code = newAccessCode();
    const expiresAt = new Date(
      this.now().getTime() + ADMIN_ENROLL_MINUTES * 60000,
    );
    this.enrollments.set(id, { id, code, label, expiresAt });
    return { id, code, label, expiresAt };
  }

  /** Pre-seed a signed-in session for tests that focus on access-code or menu flows. */
  seedSession(label = 'Owner phone') {
    const token = secret();
    const now = this.now();
    const passkeyId = randomUUID();
    const session: AdminSessionInfo = {
      passkeyId,
      label,
      device: 'Test browser',
      authenticatedAt: now,
      expiresAt: new Date(now.getTime() + SESSION_HOURS * 3600000),
    };
    this.sessions.set(token, session);
    return { token, session };
  }

  async session(token?: string) {
    if (!opaque(token)) return undefined;
    const found = this.sessions.get(token);
    if (!found || found.expiresAt <= this.now()) return undefined;
    return found;
  }

  async logout(token: string) {
    this.sessions.delete(token);
  }

  async hasPasskeys() {
    return this.passkeys.size > 0;
  }

  async startLogin() {
    if (!this.passkeys.size)
      throw new AdminAuthError(
        400,
        'No admin passkey is registered yet. Run admin-enroll on the station first.',
      );
    const challengeId = secret();
    const challenge = newChallenge();
    this.challenges.set(challengeId, {
      kind: 'login',
      challenge,
      expiresAt: this.now().getTime() + ADMIN_CHALLENGE_MS,
    });
    return {
      challengeId,
      challenge,
      rpId: this.origin.hostname,
      allowCredentials: [...this.passkeys.values()].map((p) => ({
        id: p.credentialId,
        transports: p.transports,
      })),
    };
  }

  async finishLogin(
    input: {
      challengeId: unknown;
      credentialId: unknown;
      clientDataJSON: unknown;
      authenticatorData: unknown;
      signature: unknown;
    },
    userAgent?: string,
  ) {
    if (
      typeof input.challengeId !== 'string' ||
      typeof input.credentialId !== 'string'
    )
      throw new AdminAuthError(400, 'Invalid passkey sign-in response.');
    const entry = this.challenges.get(input.challengeId);
    this.challenges.delete(input.challengeId);
    if (
      !entry ||
      entry.kind !== 'login' ||
      entry.expiresAt <= this.now().getTime()
    )
      throw new AdminAuthError(
        401,
        'That sign-in prompt expired. Try signing in again.',
      );
    const passkey = [...this.passkeys.values()].find(
      (p) => p.credentialId === input.credentialId,
    );
    if (!passkey)
      throw new AdminAuthError(401, 'That passkey is not registered here.');
    let verified;
    try {
      verified = verifyAuthentication({
        clientDataJSON: input.clientDataJSON,
        authenticatorData: input.authenticatorData,
        signature: input.signature,
        expectedChallenge: entry.challenge,
        expectedOrigin: this.origin.origin,
        expectedRpId: this.origin.hostname,
        credential: passkey,
      });
    } catch (error) {
      if (error instanceof WebAuthnError)
        throw new AdminAuthError(error.status, error.message);
      throw error;
    }
    const now = this.now();
    passkey.counter = verified.newCounter;
    passkey.lastUsedAt = now;
    const token = secret();
    const session: AdminSessionInfo = {
      passkeyId: passkey.id,
      label: passkey.label,
      device: deviceLabel(userAgent),
      authenticatedAt: now,
      expiresAt: new Date(now.getTime() + SESSION_HOURS * 3600000),
    };
    this.sessions.set(token, session);
    return { token, session };
  }

  async startEnrollment(codeValue: unknown) {
    let canonical: string;
    try {
      canonical = parseAccessCode(codeValue);
    } catch (error) {
      throw new AdminAuthError(400, (error as Error).message);
    }
    const now = this.now();
    const matched = [...this.enrollments.values()].find(
      (e) => !e.usedAt && e.expiresAt > now && e.code === canonical,
    );
    if (!matched)
      throw new AdminAuthError(
        401,
        'That setup code isn’t valid or has expired. Mint a new one on the station with admin-enroll.',
      );
    const challengeId = secret();
    const challenge = newChallenge();
    this.challenges.set(challengeId, {
      kind: 'enroll',
      challenge,
      enrollmentId: matched.id,
      label: matched.label,
      expiresAt: now.getTime() + ADMIN_CHALLENGE_MS,
    });
    return {
      challengeId,
      challenge,
      rp: { id: this.origin.hostname, name: 'Madres Order Pad Admin' },
      user: {
        id: Buffer.from(matched.id, 'utf8').toString('base64url'),
        name: matched.label,
        displayName: matched.label,
      },
      label: matched.label,
      excludeCredentials: [...this.passkeys.values()].map((p) => ({
        id: p.credentialId,
        transports: p.transports,
      })),
    };
  }

  async finishEnrollment(
    input: {
      challengeId: unknown;
      id: unknown;
      clientDataJSON: unknown;
      attestationObject: unknown;
      transports?: unknown;
      label?: unknown;
    },
    userAgent?: string,
  ) {
    if (typeof input.challengeId !== 'string')
      throw new AdminAuthError(400, 'Invalid passkey registration response.');
    const entry = this.challenges.get(input.challengeId);
    this.challenges.delete(input.challengeId);
    if (
      !entry ||
      entry.kind !== 'enroll' ||
      entry.expiresAt <= this.now().getTime()
    )
      throw new AdminAuthError(
        401,
        'That passkey registration prompt expired. Enter the setup code again.',
      );
    let verified;
    try {
      verified = verifyRegistration({
        id: input.id,
        clientDataJSON: input.clientDataJSON,
        attestationObject: input.attestationObject,
        transports: input.transports,
        expectedChallenge: entry.challenge,
        expectedOrigin: this.origin.origin,
        expectedRpId: this.origin.hostname,
      });
    } catch (error) {
      if (error instanceof WebAuthnError)
        throw new AdminAuthError(error.status, error.message);
      throw error;
    }
    const now = this.now();
    const enrollment = this.enrollments.get(entry.enrollmentId);
    if (!enrollment || enrollment.usedAt || enrollment.expiresAt <= now)
      throw new AdminAuthError(
        401,
        'That setup code was already used or expired.',
      );
    enrollment.usedAt = now;
    const device = deviceLabel(userAgent);
    const label = cleanAdminLabel(input.label, entry.label || device);
    const id = randomUUID();
    const stored: StoredPasskey = {
      id,
      credentialId: verified.credentialId,
      publicKey: verified.publicKey,
      algorithm: verified.algorithm,
      counter: verified.counter,
      label,
      transports: verified.transports,
      createdAt: now,
      lastUsedAt: now,
    };
    this.passkeys.set(id, stored);
    const token = secret();
    const session: AdminSessionInfo = {
      passkeyId: id,
      label,
      device,
      authenticatedAt: now,
      expiresAt: new Date(now.getTime() + SESSION_HOURS * 3600000),
    };
    this.sessions.set(token, session);
    const passkey: AdminPasskeyInfo = {
      id,
      label,
      createdAt: now,
      lastUsedAt: now,
    };
    return { token, passkey, session };
  }
}
