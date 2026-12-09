import pg from 'pg';
import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';

dotenv.config();

const { Pool } = pg;

// Cache pool across serverless warm invocations and hot reloads
declare global {
  var _nbhlPgPool: pg.Pool | undefined;
  var _nbhlPgPoolUrl: string | undefined;
  var _nbhlDbInitPromise: Promise<boolean> | undefined;
  var _nbhlDbReady: boolean | undefined;
}

/**
 * Resolve PostgreSQL connection string from standard Vercel / Supabase / Neon env vars
 */
export function getDatabaseUrl(): string | undefined {
  const candidates = [
    process.env.DATABASE_URL,
    process.env.POSTGRES_URL,
    process.env.POSTGRES_PRISMA_URL,
    process.env.SUPABASE_DB_URL,
    process.env.POSTGRES_URL_NON_POOLING,
  ];
  for (const val of candidates) {
    if (val && val.trim().length > 0) {
      return val.trim();
    }
  }
  return undefined;
}

/**
 * Get or create the PostgreSQL connection pool optimized for Vercel serverless + Supabase/Neon
 */
export function getPool(): pg.Pool {
  const databaseUrl = getDatabaseUrl();
  if (!databaseUrl) {
    throw new Error('Database connection string (DATABASE_URL) is not configured.');
  }

  if (!global._nbhlPgPool || global._nbhlPgPoolUrl !== databaseUrl) {
    const isLocal =
      databaseUrl.includes('localhost') ||
      databaseUrl.includes('127.0.0.1') ||
      databaseUrl.includes('sslmode=disable');

    global._nbhlPgPoolUrl = databaseUrl;
    global._nbhlPgPool = new Pool({
      connectionString: databaseUrl,
      ssl: isLocal ? undefined : { rejectUnauthorized: false },
      max: process.env.VERCEL ? 5 : 12,
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 10000,
      allowExitOnIdle: true,
    });

    global._nbhlPgPool.on('error', (err) => {
      console.error('Unexpected error on idle PostgreSQL pool client:', err);
    });
  }

  return global._nbhlPgPool;
}

/**
 * Execute a parameterized query against PostgreSQL
 */
export async function query(text: string, params?: any[]) {
  const databaseUrl = getDatabaseUrl();
  if (!databaseUrl) {
    throw new Error('DATABASE_URL environment variable is not configured.');
  }
  return getPool().query(text, params);
}

/**
 * Acquire a dedicated client for transactions
 */
export async function getDbClient(): Promise<pg.PoolClient | null> {
  const databaseUrl = getDatabaseUrl();
  if (!databaseUrl) {
    return null;
  }
  try {
    return await getPool().connect();
  } catch (err) {
    console.error('PostgreSQL client connection failed:', err);
    return null;
  }
}

/**
 * Lightweight connectivity check
 */
export async function isDbConnected(): Promise<boolean> {
  const databaseUrl = getDatabaseUrl();
  if (!databaseUrl) return false;
  try {
    const res = await getPool().query('SELECT 1');
    return res.rowCount !== null && res.rowCount > 0;
  } catch {
    return false;
  }
}

/**
 * Lazily ensure PostgreSQL tables exist and optional env-configured bootstrap accounts are seeded.
 * Memoized so concurrent serverless cold-start requests wait on a single init promise.
 */
export async function ensureDbInitialized(): Promise<boolean> {
  if (global._nbhlDbReady) return true;
  if (!getDatabaseUrl()) return false;

  if (!global._nbhlDbInitPromise) {
    global._nbhlDbInitPromise = runDatabaseInit().finally(() => {
      if (!global._nbhlDbReady) {
        global._nbhlDbInitPromise = undefined;
      }
    });
  }

  return global._nbhlDbInitPromise;
}

async function runDatabaseInit(): Promise<boolean> {
  const client = await getDbClient();
  if (!client) {
    return false;
  }

  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS members (
        id VARCHAR(64) PRIMARY KEY,
        member_code VARCHAR(32) UNIQUE NOT NULL,
        name VARCHAR(255) NOT NULL,
        phone VARCHAR(64) NOT NULL,
        email VARCHAR(255) NOT NULL,
        address TEXT NOT NULL,
        joining_date DATE NOT NULL,
        status VARCHAR(32) NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Inactive', 'Deleted')),
        password_hash VARCHAR(255) NOT NULL,
        deleted_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_members_code ON members(member_code);
      CREATE INDEX IF NOT EXISTS idx_members_status ON members(status);
      CREATE INDEX IF NOT EXISTS idx_members_phone ON members(phone);
    `);

    await client.query(`
      ALTER TABLE members DROP COLUMN IF EXISTS plain_password;
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS contributions (
        id VARCHAR(64) PRIMARY KEY,
        member_id VARCHAR(64) NOT NULL REFERENCES members(id) ON DELETE CASCADE,
        member_code VARCHAR(32) NOT NULL,
        member_name VARCHAR(255) NOT NULL,
        amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
        payment_date DATE NOT NULL,
        payment_method VARCHAR(64) NOT NULL,
        reference_number VARCHAR(128) UNIQUE NOT NULL,
        status VARCHAR(32) NOT NULL DEFAULT 'Approved' CHECK (status IN ('Approved', 'Pending', 'Rejected')),
        notes TEXT,
        submitted_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
        action_taken_by VARCHAR(255),
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_contributions_member_id ON contributions(member_id);
      CREATE INDEX IF NOT EXISTS idx_contributions_member_code ON contributions(member_code);
      CREATE INDEX IF NOT EXISTS idx_contributions_status ON contributions(status);
      CREATE INDEX IF NOT EXISTS idx_contributions_payment_date ON contributions(payment_date DESC);
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS admin_accounts (
        id VARCHAR(64) PRIMARY KEY,
        username VARCHAR(64) UNIQUE NOT NULL,
        password_hash VARCHAR(255) NOT NULL,
        email VARCHAR(255) NOT NULL,
        phone VARCHAR(64) NOT NULL,
        address TEXT,
        status VARCHAR(32) NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Deactivated')),
        permissions JSONB DEFAULT '{"all": true}'::jsonb,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
        last_login TIMESTAMPTZ
      );
      ALTER TABLE admin_accounts DROP COLUMN IF EXISTS plain_password;
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS superadmin_profile (
        id VARCHAR(64) PRIMARY KEY DEFAULT 'root_superadmin',
        username VARCHAR(64) NOT NULL,
        password_hash VARCHAR(255) NOT NULL,
        is_default_password BOOLEAN DEFAULT FALSE,
        last_login TIMESTAMPTZ,
        updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      );
      ALTER TABLE superadmin_profile DROP COLUMN IF EXISTS plain_password;
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS system_logs (
        id VARCHAR(64) PRIMARY KEY,
        timestamp TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
        actor VARCHAR(128) NOT NULL,
        action VARCHAR(255) NOT NULL,
        details TEXT,
        severity VARCHAR(32) NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warning', 'danger'))
      );
      CREATE INDEX IF NOT EXISTS idx_system_logs_timestamp ON system_logs(timestamp DESC);
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS system_settings (
        id VARCHAR(64) PRIMARY KEY DEFAULT 'global_settings',
        company_name VARCHAR(255) NOT NULL DEFAULT 'Nijo Bhumi Housing Ltd (NBHL)',
        support_email VARCHAR(255) NOT NULL DEFAULT 'contact@nbhl.com',
        support_phone VARCHAR(64) NOT NULL DEFAULT '+91 90050 12345',
        maintenance_mode BOOLEAN DEFAULT FALSE,
        allow_member_registration BOOLEAN DEFAULT FALSE,
        updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS user_sessions (
        token VARCHAR(128) PRIMARY KEY,
        user_id VARCHAR(64) NOT NULL,
        role VARCHAR(32) NOT NULL,
        device_info TEXT,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
        last_activity TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
        expires_at TIMESTAMPTZ NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_user_sessions_user_id ON user_sessions(user_id);
      CREATE INDEX IF NOT EXISTS idx_user_sessions_expires_at ON user_sessions(expires_at);
    `);

    // Ensure default global settings row exists without overwriting existing custom settings
    await client.query(`
      INSERT INTO system_settings (id, company_name, support_email, support_phone, maintenance_mode, allow_member_registration)
      VALUES ('global_settings', 'Nijo Bhumi Housing Ltd (NBHL)', 'contact@nbhl.com', '+91 90050 12345', FALSE, FALSE)
      ON CONFLICT (id) DO NOTHING;
    `);

    // Seed initial Super Admin ONLY if none exists yet AND env password is provided
    const envSuperPass = process.env.INITIAL_SUPERADMIN_PASSWORD?.trim();
    const envSuperUser = process.env.INITIAL_SUPERADMIN_USERNAME?.trim() || 'SuperAdmin';
    if (envSuperPass && envSuperPass.length >= 4) {
      const superRes = await client.query('SELECT id FROM superadmin_profile WHERE id = $1', ['root_superadmin']);
      if (superRes.rows.length === 0) {
        const superHash = await bcrypt.hash(envSuperPass, 10);
        await client.query(
          `INSERT INTO superadmin_profile (id, username, password_hash, is_default_password)
           VALUES ($1, $2, $3, FALSE)
           ON CONFLICT (id) DO NOTHING`,
          ['root_superadmin', envSuperUser, superHash]
        );
      }
    }

    // Seed initial Board Admin ONLY if none exists yet AND env credentials are provided
    const envAdminPass = process.env.INITIAL_ADMIN_PASSWORD?.trim();
    const envAdminUser = process.env.INITIAL_ADMIN_USERNAME?.trim();
    if (envAdminPass && envAdminPass.length >= 4 && envAdminUser) {
      const adminCountRes = await client.query('SELECT COUNT(*) FROM admin_accounts');
      if (parseInt(adminCountRes.rows[0].count, 10) === 0) {
        const adminHash = await bcrypt.hash(envAdminPass, 10);
        await client.query(
          `INSERT INTO admin_accounts (id, username, password_hash, email, phone, address, status)
           VALUES ($1, $2, $3, $4, $5, $6, 'Active')
           ON CONFLICT (username) DO NOTHING`,
          [
            'admin_1',
            envAdminUser,
            adminHash,
            `${envAdminUser.toLowerCase()}@nbhl.com`,
            '+91 90050 12345',
            'NBHL Corporate HQ',
          ]
        );
      }
    }

    global._nbhlDbReady = true;
    return true;
  } catch (err) {
    console.error('Error during PostgreSQL schema initialization:', err);
    return false;
  } finally {
    client.release();
  }
}
