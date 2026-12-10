import { randomUUID } from 'node:crypto';
import { verify } from '@node-rs/argon2';
import type { PrismaClient } from './generated/prisma/client';
import {
  codeHash,
  deviceLabel,
  digest,
  opaque,
  secret,
  sessionSeconds,
} from './auth';
import { newAccessCode } from './access-admin';
import { parseAccessCode, SESSION_HOURS } from '../src/lib/auth/model';
import {
  newChallenge,
  verifyAuthentication,
  verifyRegistration,
  WebAuthnError,
} from './webauthn';

export const ADMIN_ENROLL_MINUTES = 15;
export const ADMIN_ENROLL_LIMIT = 5;
export const ADMIN_CHALLENGE_MS = 5 * 60 * 1000;
export const adminSessionSeconds = sessionSeconds;

export class AdminAuthError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly retryAfter?: number,
  ) {
    super(message);
  }
}

export interface AdminPasskeyInfo {
  readonly id: string;
  readonly label: string;
  readonly createdAt: Date;
  readonly lastUsedAt?: Date;
}

export interface AdminSessionInfo {
  readonly passkeyId: string;
  readonly label: string;
  readonly device: string;
  readonly authenticatedAt: Date;
  readonly expiresAt: Date;
}

export interface AdminAuthStatus {
  readonly passkeys: readonly AdminPasskeyInfo[];
  readonly sessions: readonly {
    readonly passkeyId: string;
    readonly label: string;
    readonly device: string;
    readonly authenticatedAt: Date;
    readonly expiresAt: Date;
  }[];
  readonly pendingEnrollments: readonly {
    readonly id: string;
    readonly label: string;
    readonly createdAt: Date;
    readonly expiresAt: Date;
  }[];
}

export interface AdminAuth {
  session(token?: string): Promise<AdminSessionInfo | undefined>;
  logout(token: string): Promise<void>;
  hasPasskeys(): Promise<boolean>;
  startLogin(): Promise<{
    challengeId: string;
    challenge: string;
    rpId: string;
    allowCredentials: readonly { id: string; transports: readonly string[] }[];
  }>;
  finishLogin(
    input: {
      challengeId: unknown;
      credentialId: unknown;
      clientDataJSON: unknown;
      authenticatorData: unknown;
      signature: unknown;
    },
    userAgent?: string,
  ): Promise<{ token: string; session: AdminSessionInfo }>;
  startEnrollment(
    code: unknown,
    ip?: string,
  ): Promise<{
    challengeId: string;
    challenge: string;
    rp: { id: string; name: string };
    user: { id: string; name: string; displayName: string };
    label: string;
    excludeCredentials: readonly {
      id: string;
      transports: readonly string[];
    }[];
  }>;
  finishEnrollment(
    input: {
      challengeId: unknown;
      id: unknown;
      clientDataJSON: unknown;
      attestationObject: unknown;
      transports?: unknown;
      label?: unknown;
    },
    userAgent?: string,
  ): Promise<{
    token: string;
    passkey: AdminPasskeyInfo;
    session: AdminSessionInfo;
  }>;
}

export function cleanAdminLabel(
  value: unknown,
  fallback = 'Admin device',
): string {
  if (typeof value !== 'string') return fallback;
  const cleaned = value
    .replace(/[\p{Cc}\u2028\u2029]/gu, '')
    .trim()
    .slice(0, 80);
  return cleaned || fallback;
}

/** Mint a 15-minute one-time setup code to enroll an admin passkey from the station CLI. */
export async function createAdminEnrollment(
  database: PrismaClient,
  label = 'Admin device',
  now = new Date(),
): Promise<{ id: string; code: string; label: string; expiresAt: Date }> {
  const cleanLabel = cleanAdminLabel(label);
  const code = newAccessCode();
  const hashValue = await codeHash(code);
  const expiresAt = new Date(now.getTime() + ADMIN_ENROLL_MINUTES * 60000);
  const id = randomUUID();
  await database.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(721406)::text`;
    const active = await tx.adminEnrollment.count({
      where: { usedAt: null, revokedAt: null, expiresAt: { gt: now } },
    });
    if (active >= ADMIN_ENROLL_LIMIT)
      throw new AdminAuthError(
        409,
        `${active} enrollment codes are still active (limit ${ADMIN_ENROLL_LIMIT}). Revoke them or wait for them to expire.`,
      );
    await tx.adminEnrollment.create({
      data: {
        id,
        codeHash: hashValue,
        label: cleanLabel,
        createdAt: now,
        expiresAt,
      },
    });
  });
  return { id, code, label: cleanLabel, expiresAt };
}

/** Inspect enrolled admin passkeys, active admin sessions and pending setup codes (never hashes). */
export async function adminAuthStatus(
  database: PrismaClient,
  now = new Date(),
): Promise<AdminAuthStatus> {
  const [passkeys, sessions, enrollments] = await Promise.all([
    database.adminPasskey.findMany({ orderBy: { createdAt: 'asc' } }),
    database.adminSession.findMany({
      where: { expiresAt: { gt: now } },
      include: { passkey: { select: { label: true } } },
      orderBy: { authenticatedAt: 'desc' },
    }),
    database.adminEnrollment.findMany({
      where: { usedAt: null, revokedAt: null, expiresAt: { gt: now } },
      orderBy: { createdAt: 'asc' },
    }),
  ]);
  return {
    passkeys: passkeys.map((p) => ({
      id: p.id,
      label: p.label,
      createdAt: p.createdAt,
      ...(p.lastUsedAt ? { lastUsedAt: p.lastUsedAt } : {}),
    })),
    sessions: sessions.map((s) => ({
      passkeyId: s.passkeyId,
      label: s.passkey.label,
      device: s.device,
      authenticatedAt: s.authenticatedAt,
      expiresAt: s.expiresAt,
    })),
    pendingEnrollments: enrollments.map((e) => ({
      id: e.id,
      label: e.label,
      createdAt: e.createdAt,
      expiresAt: e.expiresAt,
    })),
  };
}

/** Revoke one passkey (and its sessions) or every passkey, session and pending enrollment. */
export async function revokeAdminAuth(
  database: PrismaClient,
  target: { readonly id: string } | 'all',
  now = new Date(),
): Promise<{ passkeys: number; sessions: number; enrollments: number }> {
  return database.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(721406)::text`;
    if (target === 'all') {
      const sessions = (await tx.adminSession.deleteMany()).count;
      const passkeys = (await tx.adminPasskey.deleteMany()).count;
      const enrollments = (
        await tx.adminEnrollment.updateMany({
          where: { usedAt: null, revokedAt: null, expiresAt: { gt: now } },
          data: { revokedAt: now },
        })
      ).count;
      return { passkeys, sessions, enrollments };
    }
    const sessions = (
      await tx.adminSession.deleteMany({ where: { passkeyId: target.id } })
    ).count;
    const passkeys = (
      await tx.adminPasskey.deleteMany({ where: { id: target.id } })
    ).count;
    return { passkeys, sessions, enrollments: 0 };
  });
}

type ChallengeEntry =
  | { kind: 'login'; challenge: string; expiresAt: number }
  | {
      kind: 'enroll';
      challenge: string;
      enrollmentId: string;
      label: string;
      expiresAt: number;
    };

/** PostgreSQL-backed WebAuthn passkey authentication for the separate admin origin. */
export class PostgresAdminAuth implements AdminAuth {
  private dummy = '';
  private readonly challenges = new Map<string, ChallengeEntry>();

  constructor(
    readonly database: PrismaClient,
    readonly origin: URL,
    private now = () => new Date(),
  ) {}

  async initialize() {
    this.dummy = await codeHash(secret());
    await this.database.$queryRaw`SELECT
      (SELECT id FROM admin_passkeys LIMIT 1),
      (SELECT id FROM admin_enrollments LIMIT 1),
      (SELECT token_hash FROM admin_sessions LIMIT 1)`;
    return this;
  }

  private pruneChallenges() {
    const cutoff = this.now().getTime();
    for (const [id, entry] of this.challenges)
      if (entry.expiresAt <= cutoff) this.challenges.delete(id);
    while (this.challenges.size > 100)
      this.challenges.delete(this.challenges.keys().next().value!);
  }

  private async rate(key: string, limit: number, seconds: number) {
    const now = this.now();
    const expires = new Date(now.getTime() + seconds * 1000);
    const rows = await this.database.$queryRaw<
      { count: number; expires_at: Date }[]
    >`
      INSERT INTO auth_rates (key, count, expires_at) VALUES (${digest(key)}, 1, ${expires})
      ON CONFLICT (key) DO UPDATE SET
        count = CASE WHEN auth_rates.expires_at <= ${now} THEN 1 ELSE LEAST(auth_rates.count + 1, ${limit + 1}) END,
        expires_at = CASE WHEN auth_rates.expires_at <= ${now} THEN ${expires} ELSE auth_rates.expires_at END
      RETURNING count, expires_at`;
    if (rows[0].count > limit)
      throw new AdminAuthError(
        429,
        'Too many attempts. Try again later.',
        Math.max(
          1,
          Math.ceil((rows[0].expires_at.getTime() - now.getTime()) / 1000),
        ),
      );
  }

  async session(token?: string): Promise<AdminSessionInfo | undefined> {
    if (!opaque(token)) return undefined;
    const row = await this.database.adminSession.findUnique({
      where: { tokenHash: digest(token) },
      include: { passkey: { select: { label: true } } },
    });
    if (!row || row.expiresAt <= this.now()) return undefined;
    return Object.freeze({
      passkeyId: row.passkeyId,
      label: row.passkey.label,
      device: row.device,
      authenticatedAt: row.authenticatedAt,
      expiresAt: row.expiresAt,
    });
  }

  async logout(token: string) {
    if (!opaque(token)) return;
    await this.database.adminSession.deleteMany({
      where: { tokenHash: digest(token) },
    });
  }

  async hasPasskeys() {
    return (await this.database.adminPasskey.count()) > 0;
  }

  async startLogin() {
    const passkeys = await this.database.adminPasskey.findMany({
      orderBy: { createdAt: 'asc' },
    });
    if (!passkeys.length)
      throw new AdminAuthError(
        400,
        'No admin passkey is registered yet. Run admin-enroll on the station first.',
      );
    this.pruneChallenges();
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
      allowCredentials: passkeys.map((p) => ({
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
    const passkey = await this.database.adminPasskey.findUnique({
      where: { credentialId: input.credentialId },
    });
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
        credential: {
          publicKey: passkey.publicKey,
          algorithm: passkey.algorithm,
          counter: passkey.counter,
        },
      });
    } catch (error) {
      if (error instanceof WebAuthnError)
        throw new AdminAuthError(error.status, error.message);
      throw error;
    }
    const now = this.now();
    const expiresAt = new Date(now.getTime() + SESSION_HOURS * 3600000);
    const token = secret();
    const device = deviceLabel(userAgent);
    await this.database.$transaction([
      this.database.adminPasskey.update({
        where: { id: passkey.id },
        data: { counter: verified.newCounter, lastUsedAt: now },
      }),
      this.database.adminSession.create({
        data: {
          tokenHash: digest(token),
          passkeyId: passkey.id,
          device,
          authenticatedAt: now,
          expiresAt,
        },
      }),
    ]);
    return {
      token,
      session: Object.freeze({
        passkeyId: passkey.id,
        label: passkey.label,
        device,
        authenticatedAt: now,
        expiresAt,
      }),
    };
  }

  async startEnrollment(codeValue: unknown, ip = 'local') {
    let canonical: string;
    try {
      canonical = parseAccessCode(codeValue);
    } catch (error) {
      throw new AdminAuthError(400, (error as Error).message);
    }
    await this.rate('admin-enroll:' + ip, 10, 900);
    const now = this.now();
    const active = await this.database.adminEnrollment.findMany({
      where: { usedAt: null, revokedAt: null, expiresAt: { gt: now } },
      orderBy: { createdAt: 'asc' },
      take: ADMIN_ENROLL_LIMIT,
    });
    let matched: (typeof active)[number] | undefined;
    if (!active.length) {
      await verify(this.dummy, canonical);
    } else {
      for (const candidate of active) {
        if (await verify(candidate.codeHash, canonical)) {
          matched = candidate;
          break;
        }
      }
    }
    if (!matched)
      throw new AdminAuthError(
        401,
        'That setup code isn’t valid or has expired. Mint a new one on the station with admin-enroll.',
      );
    const existing = await this.database.adminPasskey.findMany({
      select: { credentialId: true, transports: true },
    });
    this.pruneChallenges();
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
      excludeCredentials: existing.map((p) => ({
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
    const expiresAt = new Date(now.getTime() + SESSION_HOURS * 3600000);
    const token = secret();
    const device = deviceLabel(userAgent);
    const label = cleanAdminLabel(input.label, entry.label || device);
    const passkeyId = randomUUID();
    await this.database.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM admin_enrollments WHERE id = ${entry.enrollmentId} FOR UPDATE`;
      const row = await tx.adminEnrollment.findUnique({
        where: { id: entry.enrollmentId },
      });
      if (!row || row.usedAt || row.revokedAt || row.expiresAt <= now)
        throw new AdminAuthError(
          401,
          'That setup code was already used or expired.',
        );
      await tx.adminEnrollment.update({
        where: { id: row.id },
        data: { usedAt: now },
      });
      await tx.adminPasskey.create({
        data: {
          id: passkeyId,
          credentialId: verified.credentialId,
          publicKey: verified.publicKey,
          algorithm: verified.algorithm,
          counter: verified.counter,
          label,
          transports: verified.transports,
          createdAt: now,
          lastUsedAt: now,
        },
      });
      await tx.adminSession.create({
        data: {
          tokenHash: digest(token),
          passkeyId,
          device,
          authenticatedAt: now,
          expiresAt,
        },
      });
    });
    return {
      token,
      passkey: Object.freeze({
        id: passkeyId,
        label,
        createdAt: now,
        lastUsedAt: now,
      }),
      session: Object.freeze({
        passkeyId,
        label,
        device,
        authenticatedAt: now,
        expiresAt,
      }),
    };
  }

  async cleanup() {
    const now = this.now();
    await this.database.adminSession.deleteMany({
      where: { expiresAt: { lte: now } },
    });
    await this.database.adminEnrollment.deleteMany({
      where: {
        OR: [
          { expiresAt: { lte: now } },
          { usedAt: { not: null } },
          { revokedAt: { not: null } },
        ],
      },
    });
  }
}
