CREATE TABLE "admin_passkeys" (
    "id" TEXT NOT NULL,
    "credential_id" TEXT NOT NULL,
    "public_key" TEXT NOT NULL,
    "algorithm" INTEGER NOT NULL,
    "counter" BIGINT NOT NULL DEFAULT 0,
    "label" TEXT NOT NULL,
    "transports" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "last_used_at" TIMESTAMPTZ(3),

    CONSTRAINT "admin_passkeys_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "admin_passkeys_credential_id_key" ON "admin_passkeys"("credential_id");

CREATE TABLE "admin_enrollments" (
    "id" TEXT NOT NULL,
    "code_hash" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "used_at" TIMESTAMPTZ(3),
    "revoked_at" TIMESTAMPTZ(3),

    CONSTRAINT "admin_enrollments_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "admin_enrollments_expires_at_idx" ON "admin_enrollments"("expires_at");

CREATE TABLE "admin_sessions" (
    "token_hash" TEXT NOT NULL,
    "passkey_id" TEXT NOT NULL,
    "device" TEXT NOT NULL,
    "authenticated_at" TIMESTAMPTZ(3) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "admin_sessions_pkey" PRIMARY KEY ("token_hash")
);

CREATE INDEX "admin_sessions_expires_at_idx" ON "admin_sessions"("expires_at");

ALTER TABLE "admin_sessions" ADD CONSTRAINT "admin_sessions_passkey_id_fkey" FOREIGN KEY ("passkey_id") REFERENCES "admin_passkeys"("id") ON DELETE CASCADE ON UPDATE CASCADE;
