import express, { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import pg from 'pg';
import dotenv from 'dotenv';

dotenv.config();

const { Pool } = pg;

// ============================================================================
// POSTGRESQL CONNECTION POOL & LAZY INITIALIZATION (SELF-CONTAINED FOR VERCEL)
// ============================================================================

declare global {
  var _nbhlPgPool: pg.Pool | undefined;
  var _nbhlPgPoolUrl: string | undefined;
  var _nbhlDbInitPromise: Promise<boolean> | undefined;
  var _nbhlDbReady: boolean | undefined;
}

function getDatabaseUrl(): string | undefined {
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

function getPool(): pg.Pool {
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

async function query(text: string, params?: any[]) {
  const databaseUrl = getDatabaseUrl();
  if (!databaseUrl) {
    throw new Error('DATABASE_URL environment variable is not configured.');
  }
  return getPool().query(text, params);
}

async function getDbClient(): Promise<pg.PoolClient | null> {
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

async function isDbConnected(): Promise<boolean> {
  const databaseUrl = getDatabaseUrl();
  if (!databaseUrl) return false;
  try {
    const res = await getPool().query('SELECT 1');
    return res.rowCount !== null && res.rowCount > 0;
  } catch {
    return false;
  }
}

async function ensureDbInitialized(): Promise<boolean> {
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

// ============================================================================
// EXPRESS APPLICATION & SECURITY MIDDLEWARE
// ============================================================================

type Role = 'member' | 'admin' | 'superadmin';

interface AuthSession {
  token: string;
  userId: string;
  role: Role;
  username: string;
  displayName: string;
}

interface AuthedRequest extends Request {
  authSession?: AuthSession;
}

const app = express();

// Disable ETag so browsers and mobile WebViews never serve 304 cached API data
app.set('etag', false);
app.set('trust proxy', 1);

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));

// --- CORS & NO-CACHE MIDDLEWARE FOR ALL /api ROUTES ---

const MOBILE_WRAPPER_ORIGINS = new Set([
  'capacitor://localhost',
  'ionic://localhost',
  'http://localhost',
  'https://localhost',
]);

function isOriginAllowed(origin: string, req: Request): boolean {
  if (MOBILE_WRAPPER_ORIGINS.has(origin)) {
    return true;
  }

  const host = (req.headers['x-forwarded-host'] || req.headers.host || '').toString().split(',')[0].trim();
  if (host && (origin === `https://${host}` || origin === `http://${host}`)) {
    return true;
  }

  const configured = (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  if (configured.includes(origin)) {
    return true;
  }

  return false;
}

app.use('/api', (req: Request, res: Response, next: NextFunction) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.setHeader('Surrogate-Control', 'no-store');

  const origin = req.headers.origin;
  if (origin && isOriginAllowed(origin, req)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Cache-Control, Pragma');
  }

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  next();
});

// --- HELPERS ---

function formatDateOnly(val: any): string {
  if (!val) return new Date().toISOString().split('T')[0];
  if (typeof val === 'string') return val.split('T')[0];
  if (val instanceof Date) return val.toISOString().split('T')[0];
  return String(val);
}

function formatIso(val: any): string | undefined {
  if (!val) return undefined;
  if (val instanceof Date) return val.toISOString();
  return String(val);
}

function isRealPasswordInput(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (/^[•*]+$/.test(trimmed)) return false;
  return true;
}

async function writeAuditLog(
  actor: string,
  action: string,
  details: string,
  severity: 'info' | 'warning' | 'danger' = 'info'
) {
  try {
    const logId = `log_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    await query(
      `INSERT INTO system_logs (id, timestamp, actor, action, details, severity)
       VALUES ($1, CURRENT_TIMESTAMP, $2, $3, $4, $5)`,
      [logId, actor, action, details, severity]
    );
  } catch (err) {
    console.error('Failed to write system audit log:', err);
  }
}

function mapMemberRow(r: any) {
  return {
    id: r.id,
    member_code: r.member_code,
    name: r.name,
    phone: r.phone,
    email: r.email,
    address: r.address,
    joining_date: formatDateOnly(r.joining_date),
    status: r.status as 'Active' | 'Inactive' | 'Deleted',
    deleted_at: formatIso(r.deleted_at),
  };
}

function mapContributionRow(r: any) {
  return {
    id: r.id,
    member_id: r.member_id,
    member_code: r.member_code,
    member_name: r.member_name,
    amount: parseFloat(r.amount),
    payment_date: formatDateOnly(r.payment_date),
    payment_method: r.payment_method,
    reference_number: r.reference_number,
    status: r.status as 'Approved' | 'Pending' | 'Rejected',
    notes: r.notes || '',
    submitted_at: formatIso(r.submitted_at) || new Date().toISOString(),
    action_taken_by: r.action_taken_by || 'NBHL Board Secretary',
  };
}

function mapAdminRow(r: any) {
  return {
    id: r.id,
    username: r.username,
    email: r.email,
    phone: r.phone,
    address: r.address || '',
    status: r.status as 'Active' | 'Deactivated',
    created_at: formatIso(r.created_at) || new Date().toISOString(),
    last_login: formatIso(r.last_login),
  };
}

// --- DATABASE READINESS MIDDLEWARE ---

const requireDatabase = async (_req: Request, res: Response, next: NextFunction) => {
  if (!getDatabaseUrl()) {
    return res.status(503).json({
      error: 'Shared database is not configured. Set DATABASE_URL in your server environment settings.',
    });
  }

  const ready = await ensureDbInitialized();
  if (!ready) {
    return res.status(503).json({
      error: 'Unable to connect to the shared database right now. Please check your database connection settings.',
    });
  }

  next();
};

// --- SERVER-SIDE SESSION AUTHENTICATION & RBAC MIDDLEWARE ---

const requireAuth = (allowedRoles: Role[]) => {
  return async (req: AuthedRequest, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Authentication required. Please sign in again.' });
    }

    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
      return res.status(401).json({ error: 'Authentication required. Please sign in again.' });
    }

    try {
      const sessionRes = await query(
        `SELECT token, user_id, role, expires_at
         FROM user_sessions
         WHERE token = $1 AND expires_at > CURRENT_TIMESTAMP`,
        [token]
      );

      if (sessionRes.rows.length === 0) {
        return res.status(401).json({ error: 'Session expired or invalid. Please sign in again.' });
      }

      const session = sessionRes.rows[0];
      const role = session.role as Role;

      if (!allowedRoles.includes(role)) {
        return res.status(403).json({ error: 'You do not have permission to perform this action.' });
      }

      let username = '';
      let displayName = '';

      if (role === 'superadmin') {
        const sRes = await query('SELECT username FROM superadmin_profile WHERE id = $1', [session.user_id]);
        if (sRes.rows.length === 0) {
          return res.status(401).json({ error: 'Super Admin account not found.' });
        }
        username = sRes.rows[0].username;
        displayName = `SuperAdmin (${username})`;
      } else if (role === 'admin') {
        const aRes = await query('SELECT username, status FROM admin_accounts WHERE id = $1', [session.user_id]);
        if (aRes.rows.length === 0 || aRes.rows[0].status !== 'Active') {
          await query('DELETE FROM user_sessions WHERE token = $1', [token]).catch(() => {});
          return res.status(403).json({ error: 'Your Board Admin account is no longer active.' });
        }
        username = aRes.rows[0].username;
        displayName = `Admin (${username})`;
      } else {
        const mRes = await query('SELECT member_code, name, status FROM members WHERE id = $1', [session.user_id]);
        if (mRes.rows.length === 0 || mRes.rows[0].status !== 'Active') {
          await query('DELETE FROM user_sessions WHERE token = $1', [token]).catch(() => {});
          return res.status(403).json({ error: 'Your Member account is no longer active.' });
        }
        username = mRes.rows[0].member_code;
        displayName = `${mRes.rows[0].name} (${mRes.rows[0].member_code})`;
      }

      req.authSession = {
        token,
        userId: session.user_id,
        role,
        username,
        displayName,
      };

      query('UPDATE user_sessions SET last_activity = CURRENT_TIMESTAMP WHERE token = $1', [token]).catch(() => {});

      next();
    } catch (err) {
      console.error('Session verification error:', err);
      return res.status(500).json({ error: 'Authentication verification failed. Please try again.' });
    }
  };
};

// --- PUBLIC HEALTH, SETTINGS & BOOTSTRAP STATUS ---

app.get('/api/health', async (_req: Request, res: Response) => {
  const connected = await isDbConnected();
  return res.status(connected ? 200 : 503).json({
    status: connected ? 'ok' : 'unavailable',
    timestamp: new Date().toISOString(),
  });
});

app.get('/api/public/settings', async (_req: Request, res: Response) => {
  const defaultSettings = {
    companyName: 'Nijo Bhumi Housing Ltd (NBHL)',
    supportEmail: 'contact@nbhl.com',
    supportPhone: '+91 90050 12345',
    maintenanceMode: false,
    allowMemberRegistration: false,
  };

  if (!getDatabaseUrl()) {
    return res.json({
      settings: defaultSettings,
      databaseConfigured: false,
      needsSuperAdminSetup: false,
    });
  }

  try {
    const ready = await ensureDbInitialized();
    if (!ready) {
      return res.json({
        settings: defaultSettings,
        databaseConfigured: false,
        needsSuperAdminSetup: false,
      });
    }

    const [settingsRes, superRes] = await Promise.all([
      query('SELECT * FROM system_settings WHERE id = $1', ['global_settings']),
      query('SELECT COUNT(*) FROM superadmin_profile'),
    ]);

    const r = settingsRes.rows[0];
    const settings = r
      ? {
          companyName: r.company_name,
          supportEmail: r.support_email,
          supportPhone: r.support_phone,
          maintenanceMode: Boolean(r.maintenance_mode),
          allowMemberRegistration: Boolean(r.allow_member_registration),
        }
      : defaultSettings;

    const superAdminCount = parseInt(superRes.rows[0]?.count || '0', 10);
    const hasEnvBootstrap = Boolean(process.env.INITIAL_SUPERADMIN_PASSWORD?.trim());

    return res.json({
      settings,
      databaseConfigured: true,
      needsSuperAdminSetup: superAdminCount === 0 && !hasEnvBootstrap,
    });
  } catch (err) {
    console.error('Public settings fetch failed:', err);
    return res.json({
      settings: defaultSettings,
      databaseConfigured: false,
      needsSuperAdminSetup: false,
    });
  }
});

// --- ONE-TIME FIRST-RUN SUPER ADMIN SETUP (LOCKS ITSELF PERMANENTLY ONCE CLAIMED) ---

app.post('/api/auth/bootstrap-superadmin', requireDatabase, async (req: Request, res: Response) => {
  if (process.env.INITIAL_SUPERADMIN_PASSWORD?.trim()) {
    return res.status(403).json({
      error: 'Super Admin credentials are managed via environment configuration.',
    });
  }

  const username = typeof req.body.username === 'string' ? req.body.username.trim() : '';
  const password = typeof req.body.password === 'string' ? req.body.password.trim() : '';

  if (username.length < 2) {
    return res.status(400).json({ error: 'Username must be at least 2 characters long.' });
  }
  if (password.length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters long.' });
  }

  try {
    const hash = await bcrypt.hash(password, 10);
    const insertRes = await query(
      `INSERT INTO superadmin_profile (id, username, password_hash, is_default_password, last_login)
       VALUES ('root_superadmin', $1, $2, FALSE, CURRENT_TIMESTAMP)
       ON CONFLICT (id) DO NOTHING
       RETURNING username, is_default_password, last_login`,
      [username, hash]
    );

    if (insertRes.rows.length === 0) {
      return res.status(409).json({
        error: 'Super Admin account is already configured. Please sign in normally.',
      });
    }

    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    await query(
      `INSERT INTO user_sessions (token, user_id, role, device_info, expires_at)
       VALUES ($1, 'root_superadmin', 'superadmin', $2, $3)`,
      [token, String(req.headers['user-agent'] || 'Web Client').slice(0, 250), expiresAt]
    );

    await writeAuditLog(
      `SuperAdmin (${username})`,
      'Initial Super Admin Setup',
      `Root Super Admin account "${username}" was initialized.`,
      'info'
    );

    const r = insertRes.rows[0];
    return res.status(201).json({
      token,
      role: 'superadmin',
      user: {
        username: r.username,
        isDefaultPassword: Boolean(r.is_default_password),
        lastLogin: formatIso(r.last_login),
      },
    });
  } catch (err) {
    console.error('Bootstrap superadmin error:', err);
    return res.status(500).json({ error: 'Unable to complete Super Admin setup. Please try again.' });
  }
});

// --- AUTHENTICATION (BCRYPT & SERVER-VERIFIED BEARER SESSION TOKENS) ---

app.post('/api/auth/login', requireDatabase, async (req: Request, res: Response) => {
  const role = req.body.role;
  const username = typeof req.body.username === 'string' ? req.body.username.trim() : '';
  const password = typeof req.body.password === 'string' ? req.body.password.trim() : '';

  if (!role || !username || !password) {
    return res.status(400).json({ error: 'Role, username/code, and password are required.' });
  }

  try {
    query('DELETE FROM user_sessions WHERE expires_at <= CURRENT_TIMESTAMP').catch(() => {});

    if (role === 'superadmin') {
      const sRes = await query('SELECT * FROM superadmin_profile WHERE id = $1', ['root_superadmin']);
      if (sRes.rows.length === 0) {
        return res.status(401).json({ error: 'Super Admin account has not been initialized yet.' });
      }

      const superAdmin = sRes.rows[0];
      const validName = superAdmin.username.toLowerCase() === username.toLowerCase();
      const validPass = await bcrypt.compare(password, superAdmin.password_hash).catch(() => false);

      if (!validName || !validPass) {
        return res.status(401).json({ error: 'Invalid Super Admin credentials.' });
      }

      const token = crypto.randomBytes(32).toString('hex');
      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

      await query(
        `INSERT INTO user_sessions (token, user_id, role, device_info, expires_at)
         VALUES ($1, 'root_superadmin', 'superadmin', $2, $3)`,
        [token, String(req.headers['user-agent'] || 'Web Client').slice(0, 250), expiresAt]
      );
      await query('UPDATE superadmin_profile SET last_login = CURRENT_TIMESTAMP WHERE id = $1', ['root_superadmin']);
      await writeAuditLog(
        `SuperAdmin (${superAdmin.username})`,
        'Super Admin Login',
        `Root user ${superAdmin.username} signed into the control center.`,
        'info'
      );

      return res.json({
        token,
        role: 'superadmin',
        user: {
          username: superAdmin.username,
          isDefaultPassword: Boolean(superAdmin.is_default_password),
          lastLogin: new Date().toISOString(),
        },
      });
    }

    if (role === 'admin') {
      const aRes = await query('SELECT * FROM admin_accounts WHERE LOWER(username) = LOWER($1)', [username]);
      if (aRes.rows.length === 0) {
        return res.status(401).json({ error: 'Invalid admin credentials.' });
      }

      const admin = aRes.rows[0];
      if (admin.status === 'Deactivated') {
        return res.status(403).json({
          error: 'Your administrative account has been deactivated by the Super Administrator.',
        });
      }

      const validPass = await bcrypt.compare(password, admin.password_hash).catch(() => false);
      if (!validPass) {
        return res.status(401).json({ error: 'Invalid admin credentials.' });
      }

      const token = crypto.randomBytes(32).toString('hex');
      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

      await query(
        `INSERT INTO user_sessions (token, user_id, role, device_info, expires_at)
         VALUES ($1, $2, 'admin', $3, $4)`,
        [token, admin.id, String(req.headers['user-agent'] || 'Web Client').slice(0, 250), expiresAt]
      );
      await query('UPDATE admin_accounts SET last_login = CURRENT_TIMESTAMP WHERE id = $1', [admin.id]);
      await writeAuditLog(
        `Admin (${admin.username})`,
        'Admin Login',
        `Board Admin "${admin.username}" authenticated.`,
        'info'
      );

      return res.json({
        token,
        role: 'admin',
        user: mapAdminRow(admin),
      });
    }

    if (role === 'member') {
      const searchUpper = username.toUpperCase();
      const mRes = await query(
        `SELECT * FROM members
         WHERE UPPER(member_code) = $1 OR UPPER(email) = $1 OR phone = $2`,
        [searchUpper, username]
      );

      if (mRes.rows.length === 0) {
        return res.status(401).json({ error: 'No active account matches this Member Code.' });
      }

      const member = mRes.rows[0];
      if (member.status === 'Inactive') {
        return res.status(403).json({ error: 'Account marked Inactive by Board. Contact Society Secretary.' });
      }
      if (member.status === 'Deleted') {
        return res.status(403).json({ error: 'Account has been closed from active registry.' });
      }

      const validPass = await bcrypt.compare(password, member.password_hash).catch(() => false);
      if (!validPass) {
        return res.status(401).json({ error: 'Incorrect Member PIN / password.' });
      }

      const token = crypto.randomBytes(32).toString('hex');
      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

      await query(
        `INSERT INTO user_sessions (token, user_id, role, device_info, expires_at)
         VALUES ($1, $2, 'member', $3, $4)`,
        [token, member.id, String(req.headers['user-agent'] || 'Web Client').slice(0, 250), expiresAt]
      );

      return res.json({
        token,
        role: 'member',
        user: mapMemberRow(member),
      });
    }

    return res.status(400).json({ error: 'Invalid login role specified.' });
  } catch (err) {
    console.error('Login error:', err);
    return res.status(500).json({ error: 'Authentication service error. Please try again.' });
  }
});

app.get(
  '/api/auth/session',
  requireDatabase,
  requireAuth(['member', 'admin', 'superadmin']),
  async (req: AuthedRequest, res: Response) => {
    const session = req.authSession!;
    try {
      if (session.role === 'superadmin') {
        const sRes = await query(
          'SELECT username, is_default_password, last_login FROM superadmin_profile WHERE id = $1',
          [session.userId]
        );
        const r = sRes.rows[0];
        return res.json({
          role: 'superadmin',
          user: {
            username: r.username,
            isDefaultPassword: Boolean(r.is_default_password),
            lastLogin: formatIso(r.last_login),
          },
        });
      }

      if (session.role === 'admin') {
        const aRes = await query('SELECT * FROM admin_accounts WHERE id = $1', [session.userId]);
        return res.json({
          role: 'admin',
          user: mapAdminRow(aRes.rows[0]),
        });
      }

      const mRes = await query('SELECT * FROM members WHERE id = $1', [session.userId]);
      return res.json({
        role: 'member',
        user: mapMemberRow(mRes.rows[0]),
      });
    } catch (err) {
      console.error('Session profile lookup error:', err);
      return res.status(500).json({ error: 'Unable to load current session profile.' });
    }
  }
);

app.post('/api/auth/logout', async (req: Request, res: Response) => {
  const authHeader = req.headers.authorization;
  const token = authHeader?.startsWith('Bearer ') ? authHeader.slice('Bearer '.length).trim() : '';
  if (token && getDatabaseUrl()) {
    try {
      await query('DELETE FROM user_sessions WHERE token = $1', [token]);
    } catch {
      // Ignore cleanup errors on logout
    }
  }
  return res.json({ success: true });
});

// --- MEMBERS MANAGEMENT API ---

app.get(
  '/api/members',
  requireDatabase,
  requireAuth(['member', 'admin', 'superadmin']),
  async (req: AuthedRequest, res: Response) => {
    const session = req.authSession!;
    try {
      if (session.role === 'member') {
        const result = await query('SELECT * FROM members WHERE id = $1', [session.userId]);
        return res.json(result.rows.map(mapMemberRow));
      }

      const result = await query('SELECT * FROM members ORDER BY joining_date DESC, created_at DESC');
      return res.json(result.rows.map(mapMemberRow));
    } catch (err) {
      console.error('Fetch members error:', err);
      return res.status(500).json({ error: 'Failed to load member records.' });
    }
  }
);

app.post(
  '/api/members',
  requireDatabase,
  requireAuth(['admin', 'superadmin']),
  async (req: AuthedRequest, res: Response) => {
    const session = req.authSession!;
    const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
    const phone = typeof req.body.phone === 'string' ? req.body.phone.trim() : '';
    const email = typeof req.body.email === 'string' ? req.body.email.trim() : '';
    const address = typeof req.body.address === 'string' ? req.body.address.trim() : '';
    const password = typeof req.body.password === 'string' ? req.body.password.trim() : '';
    const joiningDate = typeof req.body.joining_date === 'string' ? req.body.joining_date.trim() : '';
    const customCode = typeof req.body.custom_code === 'string' ? req.body.custom_code.trim().toUpperCase() : '';

    if (!name || !phone) {
      return res.status(400).json({ error: 'Member full name and mobile phone are required.' });
    }

    const initialPassword = isRealPasswordInput(password) ? password : '';
    if (initialPassword.length < 4) {
      return res.status(400).json({ error: 'Initial member PIN/password must be at least 4 characters.' });
    }

    try {
      const hash = await bcrypt.hash(initialPassword, 10);

      let nextCode = customCode;
      if (!nextCode) {
        let maxNum = 0;
        const existing = await query('SELECT member_code FROM members');
        for (const r of existing.rows) {
          const match = String(r.member_code || '').match(/(\d+)$/);
          if (match) {
            const num = parseInt(match[1], 10);
            if (num > maxNum) maxNum = num;
          }
        }
        nextCode = `NBHL${String(maxNum + 1).padStart(4, '0')}`;
      }

      const newId = `m_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;
      const joinDate = joiningDate || new Date().toISOString().split('T')[0];
      const safeEmail = email || `${name.toLowerCase().replace(/[^a-z0-9]/g, '') || 'member'}@nbhl.com`;

      const result = await query(
        `INSERT INTO members (id, member_code, name, phone, email, address, joining_date, status, password_hash)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'Active', $8)
         RETURNING *`,
        [newId, nextCode, name, phone, safeEmail, address || 'Kolkata, WB, India', joinDate, hash]
      );

      const created = mapMemberRow(result.rows[0]);
      await writeAuditLog(
        session.displayName,
        'Member Enrolled',
        `Registered new member ${created.name} (${created.member_code}).`,
        'info'
      );

      return res.status(201).json(created);
    } catch (err: any) {
      console.error('Create member error:', err);
      if (err?.code === '23505') {
        return res.status(409).json({ error: 'A member with this Member Code already exists.' });
      }
      return res.status(500).json({ error: 'Failed to create member account.' });
    }
  }
);

app.put(
  '/api/members/:id',
  requireDatabase,
  requireAuth(['admin', 'superadmin']),
  async (req: AuthedRequest, res: Response) => {
    const session = req.authSession!;
    const { id } = req.params;
    const memberCode =
      typeof req.body.member_code === 'string' && req.body.member_code.trim()
        ? req.body.member_code.trim().toUpperCase()
        : null;
    const name = typeof req.body.name === 'string' && req.body.name.trim() ? req.body.name.trim() : null;
    const phone = typeof req.body.phone === 'string' && req.body.phone.trim() ? req.body.phone.trim() : null;
    const email = typeof req.body.email === 'string' && req.body.email.trim() ? req.body.email.trim() : null;
    const address = typeof req.body.address === 'string' ? req.body.address.trim() : null;
    const status = req.body.status;
    const deletedAt = req.body.deleted_at;

    if (status && !['Active', 'Inactive', 'Deleted'].includes(status)) {
      return res.status(400).json({ error: 'Invalid member status.' });
    }

    try {
      let passwordHash: string | null = null;
      if (isRealPasswordInput(req.body.password)) {
        if (req.body.password.trim().length < 4) {
          return res.status(400).json({ error: 'Member PIN/password must be at least 4 characters.' });
        }
        passwordHash = await bcrypt.hash(req.body.password.trim(), 10);
      }

      const nextDeletedAt =
        status === 'Deleted'
          ? deletedAt || new Date().toISOString()
          : status === 'Active' || status === 'Inactive'
          ? null
          : undefined;

      const result = await query(
        `UPDATE members
         SET member_code = COALESCE($1, member_code),
             name = COALESCE($2, name),
             phone = COALESCE($3, phone),
             email = COALESCE($4, email),
             address = COALESCE($5, address),
             status = COALESCE($6, status),
             deleted_at = CASE WHEN $7::boolean THEN $8::timestamptz ELSE deleted_at END,
             password_hash = COALESCE($9, password_hash),
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $10
         RETURNING *`,
        [
          memberCode,
          name,
          phone,
          email,
          address,
          status || null,
          nextDeletedAt !== undefined,
          nextDeletedAt ?? null,
          passwordHash,
          id,
        ]
      );

      if (result.rows.length === 0) {
        return res.status(404).json({ error: 'Member not found.' });
      }

      const updated = mapMemberRow(result.rows[0]);

      if (name || memberCode) {
        await query(
          `UPDATE contributions
           SET member_name = $1, member_code = $2
           WHERE member_id = $3`,
          [updated.name, updated.member_code, updated.id]
        );
      }

      if (updated.status !== 'Active' || passwordHash) {
        await query('DELETE FROM user_sessions WHERE user_id = $1 AND role = $2', [updated.id, 'member']);
      }

      await writeAuditLog(
        session.displayName,
        'Member Updated',
        `Updated member ${updated.name} (${updated.member_code}) — status: ${updated.status}.`,
        updated.status === 'Deleted' ? 'warning' : 'info'
      );

      return res.json(updated);
    } catch (err: any) {
      console.error('Update member error:', err);
      if (err?.code === '23505') {
        return res.status(409).json({ error: 'That Member Code is already assigned to another member.' });
      }
      return res.status(500).json({ error: 'Failed to update member details.' });
    }
  }
);

app.post(
  '/api/members/:id/reset-password',
  requireDatabase,
  requireAuth(['admin', 'superadmin']),
  async (req: AuthedRequest, res: Response) => {
    const session = req.authSession!;
    const { id } = req.params;
    const newPassword = typeof req.body.newPassword === 'string' ? req.body.newPassword.trim() : '';

    if (newPassword.length < 4) {
      return res.status(400).json({ error: 'New PIN/password must be at least 4 characters long.' });
    }

    try {
      const hash = await bcrypt.hash(newPassword, 10);
      const result = await query(
        `UPDATE members
         SET password_hash = $1, updated_at = CURRENT_TIMESTAMP
         WHERE id = $2
         RETURNING id, member_code, name`,
        [hash, id]
      );

      if (result.rows.length === 0) {
        return res.status(404).json({ error: 'Member not found.' });
      }

      await query('DELETE FROM user_sessions WHERE user_id = $1 AND role = $2', [id, 'member']);
      await writeAuditLog(
        session.displayName,
        'Member PIN Reset',
        `Reset security PIN for ${result.rows[0].name} (${result.rows[0].member_code}).`,
        'warning'
      );

      return res.json({ success: true, message: 'Member PIN updated across all devices.' });
    } catch (err) {
      console.error('Reset member password error:', err);
      return res.status(500).json({ error: 'Failed to reset member PIN.' });
    }
  }
);

app.delete(
  '/api/members/:id',
  requireDatabase,
  requireAuth(['admin', 'superadmin']),
  async (req: AuthedRequest, res: Response) => {
    const session = req.authSession!;
    const { id } = req.params;
    const permanent = req.query.permanent === 'true';

    try {
      const existing = await query('SELECT member_code, name FROM members WHERE id = $1', [id]);
      if (existing.rows.length === 0) {
        return res.status(404).json({ error: 'Member not found.' });
      }

      const memberInfo = existing.rows[0];
      if (permanent) {
        await query('DELETE FROM members WHERE id = $1', [id]);
      } else {
        await query(
          `UPDATE members SET status = 'Deleted', deleted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = $1`,
          [id]
        );
      }

      await query('DELETE FROM user_sessions WHERE user_id = $1 AND role = $2', [id, 'member']);
      await writeAuditLog(
        session.displayName,
        permanent ? 'Member Purged' : 'Member Soft-Deleted',
        `${permanent ? 'Permanently purged' : 'Moved to recycle bin'}: ${memberInfo.name} (${memberInfo.member_code}).`,
        permanent ? 'danger' : 'warning'
      );

      return res.json({ success: true, id });
    } catch (err) {
      console.error('Delete member error:', err);
      return res.status(500).json({ error: 'Failed to delete member.' });
    }
  }
);

// --- CONTRIBUTIONS & PASSBOOK LEDGER API ---

app.get(
  '/api/contributions',
  requireDatabase,
  requireAuth(['member', 'admin', 'superadmin']),
  async (req: AuthedRequest, res: Response) => {
    const session = req.authSession!;

    try {
      if (session.role === 'member') {
        const result = await query(
          `SELECT * FROM contributions
           WHERE member_id = $1
           ORDER BY payment_date DESC, submitted_at DESC`,
          [session.userId]
        );
        return res.json(result.rows.map(mapContributionRow));
      }

      const memberIdFilter = typeof req.query.member_id === 'string' ? req.query.member_id.trim() : '';
      let q = 'SELECT * FROM contributions';
      const params: any[] = [];
      if (memberIdFilter) {
        q += ' WHERE member_id = $1';
        params.push(memberIdFilter);
      }
      q += ' ORDER BY payment_date DESC, submitted_at DESC';

      const result = await query(q, params);
      return res.json(result.rows.map(mapContributionRow));
    } catch (err) {
      console.error('Fetch contributions error:', err);
      return res.status(500).json({ error: 'Failed to load passbook transactions.' });
    }
  }
);

app.post(
  '/api/contributions',
  requireDatabase,
  requireAuth(['admin', 'superadmin']),
  async (req: AuthedRequest, res: Response) => {
    const session = req.authSession!;
    const memberId = typeof req.body.member_id === 'string' ? req.body.member_id.trim() : '';
    const amountNum = Number(req.body.amount);
    const paymentDate =
      typeof req.body.payment_date === 'string' && req.body.payment_date.trim()
        ? req.body.payment_date.trim()
        : new Date().toISOString().split('T')[0];
    const paymentMethod =
      typeof req.body.payment_method === 'string' && req.body.payment_method.trim()
        ? req.body.payment_method.trim()
        : 'Bank Transfer';
    const referenceNumber =
      typeof req.body.reference_number === 'string' ? req.body.reference_number.trim().toUpperCase() : '';
    const status = req.body.status || 'Approved';
    const notes = typeof req.body.notes === 'string' ? req.body.notes.trim() : '';

    if (!memberId || !Number.isFinite(amountNum) || amountNum <= 0 || !referenceNumber) {
      return res.status(400).json({
        error: 'Valid member, positive amount, and receipt reference ID are required.',
      });
    }
    if (!['Approved', 'Pending', 'Rejected'].includes(status)) {
      return res.status(400).json({ error: 'Invalid transaction status.' });
    }

    try {
      const memberRes = await query('SELECT id, member_code, name FROM members WHERE id = $1', [memberId]);
      if (memberRes.rows.length === 0) {
        return res.status(404).json({ error: 'Selected member account was not found.' });
      }
      const member = memberRes.rows[0];

      const newId = `c_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;
      const result = await query(
        `INSERT INTO contributions (
           id, member_id, member_code, member_name, amount, payment_date,
           payment_method, reference_number, status, notes, submitted_at, action_taken_by
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, CURRENT_TIMESTAMP, $11)
         RETURNING *`,
        [
          newId,
          member.id,
          member.member_code,
          member.name,
          amountNum,
          paymentDate,
          paymentMethod,
          referenceNumber,
          status,
          notes,
          session.displayName,
        ]
      );

      const created = mapContributionRow(result.rows[0]);
      await writeAuditLog(
        session.displayName,
        'Deposit Logged',
        `Recorded deposit ₹${created.amount.toLocaleString()} (${created.reference_number}) for ${created.member_name} (${created.member_code}).`,
        'info'
      );

      return res.status(201).json(created);
    } catch (err: any) {
      console.error('Add contribution error:', err);
      if (err?.code === '23505') {
        return res.status(409).json({
          error: `Receipt reference ID "${referenceNumber}" already exists in the ledger.`,
        });
      }
      return res.status(500).json({ error: 'Failed to save deposit transaction.' });
    }
  }
);

app.put(
  '/api/contributions/:id',
  requireDatabase,
  requireAuth(['admin', 'superadmin']),
  async (req: AuthedRequest, res: Response) => {
    const session = req.authSession!;
    const { id } = req.params;
    const amountNum = req.body.amount !== undefined ? Number(req.body.amount) : null;
    const paymentDate =
      typeof req.body.payment_date === 'string' && req.body.payment_date.trim()
        ? req.body.payment_date.trim()
        : null;
    const paymentMethod =
      typeof req.body.payment_method === 'string' && req.body.payment_method.trim()
        ? req.body.payment_method.trim()
        : null;
    const referenceNumber =
      typeof req.body.reference_number === 'string' && req.body.reference_number.trim()
        ? req.body.reference_number.trim().toUpperCase()
        : null;
    const status = req.body.status || null;
    const notes = typeof req.body.notes === 'string' ? req.body.notes.trim() : null;

    if (amountNum !== null && (!Number.isFinite(amountNum) || amountNum <= 0)) {
      return res.status(400).json({ error: 'Deposit amount must be greater than zero.' });
    }
    if (status && !['Approved', 'Pending', 'Rejected'].includes(status)) {
      return res.status(400).json({ error: 'Invalid transaction status.' });
    }

    try {
      const result = await query(
        `UPDATE contributions
         SET amount = COALESCE($1, amount),
             payment_date = COALESCE($2, payment_date),
             payment_method = COALESCE($3, payment_method),
             reference_number = COALESCE($4, reference_number),
             status = COALESCE($5, status),
             notes = COALESCE($6, notes),
             action_taken_by = $7
         WHERE id = $8
         RETURNING *`,
        [amountNum, paymentDate, paymentMethod, referenceNumber, status, notes, session.displayName, id]
      );

      if (result.rows.length === 0) {
        return res.status(404).json({ error: 'Transaction record not found.' });
      }

      const updated = mapContributionRow(result.rows[0]);
      await writeAuditLog(
        session.displayName,
        'Deposit Updated',
        `Updated transaction ${updated.reference_number} for ${updated.member_code} to ₹${updated.amount.toLocaleString()} (${updated.status}).`,
        'info'
      );

      return res.json(updated);
    } catch (err: any) {
      console.error('Update contribution error:', err);
      if (err?.code === '23505') {
        return res.status(409).json({
          error: `Another transaction already uses receipt reference "${referenceNumber}".`,
        });
      }
      return res.status(500).json({ error: 'Failed to update deposit transaction.' });
    }
  }
);

app.delete(
  '/api/contributions/:id',
  requireDatabase,
  requireAuth(['admin', 'superadmin']),
  async (req: AuthedRequest, res: Response) => {
    const session = req.authSession!;
    const { id } = req.params;
    try {
      const result = await query(
        'DELETE FROM contributions WHERE id = $1 RETURNING reference_number, member_code, amount',
        [id]
      );
      if (result.rows.length === 0) {
        return res.status(404).json({ error: 'Transaction record not found.' });
      }
      const deleted = result.rows[0];
      await writeAuditLog(
        session.displayName,
        'Deposit Deleted',
        `Deleted transaction ${deleted.reference_number} (₹${Number(deleted.amount).toLocaleString()}) for ${deleted.member_code}.`,
        'danger'
      );
      return res.json({ success: true, id });
    } catch (err) {
      console.error('Delete contribution error:', err);
      return res.status(500).json({ error: 'Failed to delete transaction record.' });
    }
  }
);

// --- ADMIN ACCOUNTS MANAGEMENT (SUPER ADMIN ONLY) ---

app.get(
  '/api/admins',
  requireDatabase,
  requireAuth(['superadmin']),
  async (_req: AuthedRequest, res: Response) => {
    try {
      const result = await query('SELECT * FROM admin_accounts ORDER BY created_at ASC');
      return res.json(result.rows.map(mapAdminRow));
    } catch (err) {
      console.error('Fetch admins error:', err);
      return res.status(500).json({ error: 'Failed to load Board Admin accounts.' });
    }
  }
);

app.post(
  '/api/admins',
  requireDatabase,
  requireAuth(['superadmin']),
  async (req: AuthedRequest, res: Response) => {
    const session = req.authSession!;
    const username = typeof req.body.username === 'string' ? req.body.username.trim() : '';
    const password = typeof req.body.password === 'string' ? req.body.password.trim() : '';
    const email = typeof req.body.email === 'string' ? req.body.email.trim() : '';
    const phone = typeof req.body.phone === 'string' ? req.body.phone.trim() : '';
    const address = typeof req.body.address === 'string' ? req.body.address.trim() : '';

    if (username.length < 2) {
      return res.status(400).json({ error: 'Admin username must be at least 2 characters.' });
    }
    if (!isRealPasswordInput(password) || password.length < 4) {
      return res.status(400).json({ error: 'Admin password must be at least 4 characters.' });
    }

    try {
      const hash = await bcrypt.hash(password, 10);
      const newId = `admin_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;

      const result = await query(
        `INSERT INTO admin_accounts (id, username, password_hash, email, phone, address, status)
         VALUES ($1, $2, $3, $4, $5, $6, 'Active')
         RETURNING *`,
        [
          newId,
          username,
          hash,
          email || `${username.toLowerCase().replace(/[^a-z0-9]/g, '') || 'admin'}@nbhl.com`,
          phone || '+91 90000 00000',
          address || 'NBHL Regional Office',
        ]
      );

      const created = mapAdminRow(result.rows[0]);
      await writeAuditLog(
        session.displayName,
        'Admin Account Created',
        `Provisioned new Board Admin account "${created.username}".`,
        'warning'
      );

      return res.status(201).json(created);
    } catch (err: any) {
      console.error('Create admin error:', err);
      if (err?.code === '23505') {
        return res.status(409).json({ error: 'An admin account with this username already exists.' });
      }
      return res.status(500).json({ error: 'Failed to create Board Admin account.' });
    }
  }
);

app.put(
  '/api/admins/:id',
  requireDatabase,
  requireAuth(['superadmin']),
  async (req: AuthedRequest, res: Response) => {
    const session = req.authSession!;
    const { id } = req.params;
    const username =
      typeof req.body.username === 'string' && req.body.username.trim() ? req.body.username.trim() : null;
    const email = typeof req.body.email === 'string' && req.body.email.trim() ? req.body.email.trim() : null;
    const phone = typeof req.body.phone === 'string' && req.body.phone.trim() ? req.body.phone.trim() : null;
    const address = typeof req.body.address === 'string' ? req.body.address.trim() : null;
    const status = req.body.status || null;

    if (status && !['Active', 'Deactivated'].includes(status)) {
      return res.status(400).json({ error: 'Invalid admin status.' });
    }

    try {
      if (status === 'Deactivated') {
        const activeCountRes = await query(
          `SELECT COUNT(*) FROM admin_accounts WHERE status = 'Active' AND id <> $1`,
          [id]
        );
        if (parseInt(activeCountRes.rows[0].count, 10) === 0) {
          return res.status(400).json({ error: 'Cannot deactivate the sole remaining active Board Admin.' });
        }
      }

      let hash: string | null = null;
      if (isRealPasswordInput(req.body.password)) {
        if (req.body.password.trim().length < 4) {
          return res.status(400).json({ error: 'Password must be at least 4 characters long.' });
        }
        hash = await bcrypt.hash(req.body.password.trim(), 10);
      }

      const result = await query(
        `UPDATE admin_accounts
         SET username = COALESCE($1, username),
             email = COALESCE($2, email),
             phone = COALESCE($3, phone),
             address = COALESCE($4, address),
             status = COALESCE($5, status),
             password_hash = COALESCE($6, password_hash)
         WHERE id = $7
         RETURNING *`,
        [username, email, phone, address, status, hash, id]
      );

      if (result.rows.length === 0) {
        return res.status(404).json({ error: 'Admin account not found.' });
      }

      const updated = mapAdminRow(result.rows[0]);

      if (updated.status === 'Deactivated' || hash) {
        await query('DELETE FROM user_sessions WHERE user_id = $1 AND role = $2', [id, 'admin']);
      }

      await writeAuditLog(
        session.displayName,
        'Admin Account Updated',
        `Updated Board Admin "${updated.username}" (status: ${updated.status}).`,
        'warning'
      );

      return res.json(updated);
    } catch (err: any) {
      console.error('Update admin error:', err);
      if (err?.code === '23505') {
        return res.status(409).json({ error: 'Another admin already uses that username.' });
      }
      return res.status(500).json({ error: 'Failed to update Board Admin account.' });
    }
  }
);

app.post(
  '/api/admins/:id/reset-password',
  requireDatabase,
  requireAuth(['superadmin']),
  async (req: AuthedRequest, res: Response) => {
    const session = req.authSession!;
    const { id } = req.params;
    const newPassword = typeof req.body.newPassword === 'string' ? req.body.newPassword.trim() : '';

    if (newPassword.length < 4) {
      return res.status(400).json({ error: 'New password must be at least 4 characters long.' });
    }

    try {
      const hash = await bcrypt.hash(newPassword, 10);
      const result = await query(
        'UPDATE admin_accounts SET password_hash = $1 WHERE id = $2 RETURNING id, username',
        [hash, id]
      );
      if (result.rows.length === 0) {
        return res.status(404).json({ error: 'Admin account not found.' });
      }

      await query('DELETE FROM user_sessions WHERE user_id = $1 AND role = $2', [id, 'admin']);
      await writeAuditLog(
        session.displayName,
        'Admin Password Reset',
        `Reset password for Board Admin "${result.rows[0].username}".`,
        'warning'
      );

      return res.json({ success: true, message: 'Admin password updated across all devices.' });
    } catch (err) {
      console.error('Reset admin password error:', err);
      return res.status(500).json({ error: 'Failed to reset admin password.' });
    }
  }
);

app.delete(
  '/api/admins/:id',
  requireDatabase,
  requireAuth(['superadmin']),
  async (req: AuthedRequest, res: Response) => {
    const session = req.authSession!;
    const { id } = req.params;
    try {
      const countRes = await query('SELECT COUNT(*) FROM admin_accounts');
      if (parseInt(countRes.rows[0].count, 10) <= 1) {
        return res.status(400).json({ error: 'At least one Board Administrator account must remain.' });
      }

      const deletedRes = await query('DELETE FROM admin_accounts WHERE id = $1 RETURNING username', [id]);
      if (deletedRes.rows.length === 0) {
        return res.status(404).json({ error: 'Admin account not found.' });
      }

      await query('DELETE FROM user_sessions WHERE user_id = $1 AND role = $2', [id, 'admin']);
      await writeAuditLog(
        session.displayName,
        'Admin Deleted',
        `Permanently removed Board Admin "${deletedRes.rows[0].username}".`,
        'danger'
      );

      return res.json({ success: true, id });
    } catch (err) {
      console.error('Delete admin error:', err);
      return res.status(500).json({ error: 'Failed to delete admin account.' });
    }
  }
);

// --- SUPER ADMIN ROOT PROFILE (SUPER ADMIN ONLY) ---

app.get(
  '/api/superadmin/profile',
  requireDatabase,
  requireAuth(['superadmin']),
  async (_req: AuthedRequest, res: Response) => {
    try {
      const result = await query(
        'SELECT username, is_default_password, last_login FROM superadmin_profile WHERE id = $1',
        ['root_superadmin']
      );
      if (result.rows.length === 0) {
        return res.status(404).json({ error: 'Super Admin profile not found.' });
      }
      const r = result.rows[0];
      return res.json({
        username: r.username,
        isDefaultPassword: Boolean(r.is_default_password),
        lastLogin: formatIso(r.last_login),
      });
    } catch (err) {
      console.error('Fetch superadmin profile error:', err);
      return res.status(500).json({ error: 'Failed to fetch Super Admin profile.' });
    }
  }
);

app.put(
  '/api/superadmin/profile',
  requireDatabase,
  requireAuth(['superadmin']),
  async (req: AuthedRequest, res: Response) => {
    const session = req.authSession!;
    const currentPassword = typeof req.body.currentPassword === 'string' ? req.body.currentPassword.trim() : '';
    const nextUsername =
      typeof req.body.username === 'string' && req.body.username.trim() ? req.body.username.trim() : null;
    const newPassword = typeof req.body.newPassword === 'string' ? req.body.newPassword.trim() : '';

    if (!currentPassword) {
      return res.status(400).json({ error: 'Current Super Admin password is required to update credentials.' });
    }
    if (newPassword && newPassword.length < 6) {
      return res.status(400).json({ error: 'New Super Admin password must be at least 6 characters.' });
    }

    try {
      const profileRes = await query('SELECT * FROM superadmin_profile WHERE id = $1', ['root_superadmin']);
      if (profileRes.rows.length === 0) {
        return res.status(404).json({ error: 'Super Admin profile not found.' });
      }

      const validCurrent = await bcrypt.compare(currentPassword, profileRes.rows[0].password_hash).catch(() => false);
      if (!validCurrent) {
        return res.status(401).json({ error: 'Current Super Admin password is incorrect.' });
      }

      let nextHash: string | null = null;
      if (newPassword) {
        nextHash = await bcrypt.hash(newPassword, 10);
      }

      const updatedRes = await query(
        `UPDATE superadmin_profile
         SET username = COALESCE($1, username),
             password_hash = COALESCE($2, password_hash),
             is_default_password = FALSE,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = 'root_superadmin'
         RETURNING username, is_default_password, last_login`,
        [nextUsername, nextHash]
      );

      const r = updatedRes.rows[0];
      await writeAuditLog(
        session.displayName,
        'Super Admin Security Updated',
        `Root Super Admin credentials updated (username: ${r.username}).`,
        'warning'
      );

      return res.json({
        username: r.username,
        isDefaultPassword: Boolean(r.is_default_password),
        lastLogin: formatIso(r.last_login),
      });
    } catch (err) {
      console.error('Update superadmin profile error:', err);
      return res.status(500).json({ error: 'Failed to update Super Admin credentials.' });
    }
  }
);

// --- SYSTEM AUDIT LOGS (SUPER ADMIN ONLY) ---

app.get(
  '/api/logs',
  requireDatabase,
  requireAuth(['superadmin']),
  async (_req: AuthedRequest, res: Response) => {
    try {
      const result = await query('SELECT * FROM system_logs ORDER BY timestamp DESC LIMIT 150');
      return res.json(
        result.rows.map(r => ({
          id: r.id,
          timestamp: formatIso(r.timestamp) || new Date().toISOString(),
          actor: r.actor,
          action: r.action,
          details: r.details || '',
          severity: r.severity as 'info' | 'warning' | 'danger',
        }))
      );
    } catch (err) {
      console.error('Fetch logs error:', err);
      return res.status(500).json({ error: 'Failed to load audit trail.' });
    }
  }
);

app.post(
  '/api/logs',
  requireDatabase,
  requireAuth(['superadmin']),
  async (req: AuthedRequest, res: Response) => {
    const session = req.authSession!;
    const action =
      typeof req.body.action === 'string' && req.body.action.trim() ? req.body.action.trim() : 'Audit Event';
    const details = typeof req.body.details === 'string' ? req.body.details.trim() : '';
    const severity = ['info', 'warning', 'danger'].includes(req.body.severity) ? req.body.severity : 'info';

    try {
      const newId = `log_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      const result = await query(
        `INSERT INTO system_logs (id, timestamp, actor, action, details, severity)
         VALUES ($1, CURRENT_TIMESTAMP, $2, $3, $4, $5)
         RETURNING *`,
        [newId, session.displayName, action, details, severity]
      );
      const r = result.rows[0];
      return res.status(201).json({
        id: r.id,
        timestamp: formatIso(r.timestamp) || new Date().toISOString(),
        actor: r.actor,
        action: r.action,
        details: r.details || '',
        severity: r.severity,
      });
    } catch (err) {
      console.error('Create log error:', err);
      return res.status(500).json({ error: 'Failed to record audit checkpoint.' });
    }
  }
);

// --- SYSTEM SETTINGS ---

app.get(
  '/api/settings',
  requireDatabase,
  requireAuth(['admin', 'superadmin']),
  async (_req: AuthedRequest, res: Response) => {
    try {
      const result = await query('SELECT * FROM system_settings WHERE id = $1', ['global_settings']);
      const r = result.rows[0];
      if (!r) {
        return res.json({
          companyName: 'Nijo Bhumi Housing Ltd (NBHL)',
          supportEmail: 'contact@nbhl.com',
          supportPhone: '+91 90050 12345',
          maintenanceMode: false,
          allowMemberRegistration: false,
        });
      }
      return res.json({
        companyName: r.company_name,
        supportEmail: r.support_email,
        supportPhone: r.support_phone,
        maintenanceMode: Boolean(r.maintenance_mode),
        allowMemberRegistration: Boolean(r.allow_member_registration),
      });
    } catch (err) {
      console.error('Fetch settings error:', err);
      return res.status(500).json({ error: 'Failed to load system settings.' });
    }
  }
);

app.put(
  '/api/settings',
  requireDatabase,
  requireAuth(['superadmin']),
  async (req: AuthedRequest, res: Response) => {
    const session = req.authSession!;
    const companyName =
      typeof req.body.companyName === 'string' && req.body.companyName.trim()
        ? req.body.companyName.trim()
        : 'Nijo Bhumi Housing Ltd (NBHL)';
    const supportEmail =
      typeof req.body.supportEmail === 'string' && req.body.supportEmail.trim()
        ? req.body.supportEmail.trim()
        : 'contact@nbhl.com';
    const supportPhone =
      typeof req.body.supportPhone === 'string' && req.body.supportPhone.trim()
        ? req.body.supportPhone.trim()
        : '+91 90050 12345';
    const maintenanceMode = Boolean(req.body.maintenanceMode);
    const allowMemberRegistration = Boolean(req.body.allowMemberRegistration);

    try {
      const result = await query(
        `INSERT INTO system_settings (id, company_name, support_email, support_phone, maintenance_mode, allow_member_registration, updated_at)
         VALUES ('global_settings', $1, $2, $3, $4, $5, CURRENT_TIMESTAMP)
         ON CONFLICT (id) DO UPDATE SET
           company_name = EXCLUDED.company_name,
           support_email = EXCLUDED.support_email,
           support_phone = EXCLUDED.support_phone,
           maintenance_mode = EXCLUDED.maintenance_mode,
           allow_member_registration = EXCLUDED.allow_member_registration,
           updated_at = CURRENT_TIMESTAMP
         RETURNING *`,
        [companyName, supportEmail, supportPhone, maintenanceMode, allowMemberRegistration]
      );

      const r = result.rows[0];
      await writeAuditLog(
        session.displayName,
        'System Settings Updated',
        `Updated company display settings to "${r.company_name}".`,
        'info'
      );

      return res.json({
        companyName: r.company_name,
        supportEmail: r.support_email,
        supportPhone: r.support_phone,
        maintenanceMode: Boolean(r.maintenance_mode),
        allowMemberRegistration: Boolean(r.allow_member_registration),
      });
    } catch (err) {
      console.error('Update settings error:', err);
      return res.status(500).json({ error: 'Failed to save global settings.' });
    }
  }
);

// --- DATABASE RESET (SUPER ADMIN ONLY, REQUIRES CONFIRMATION CODE + CURRENT PASSWORD) ---

app.post(
  '/api/database/factory-reset',
  requireDatabase,
  requireAuth(['superadmin']),
  async (req: AuthedRequest, res: Response) => {
    const session = req.authSession!;
    const confirmationCode = typeof req.body.confirmationCode === 'string' ? req.body.confirmationCode.trim() : '';
    const currentPassword = typeof req.body.currentPassword === 'string' ? req.body.currentPassword.trim() : '';

    if (confirmationCode !== 'RESET-NBHL-DATABASE') {
      return res.status(400).json({ error: 'Confirmation code mismatch. Reset aborted.' });
    }
    if (!currentPassword) {
      return res.status(400).json({ error: 'Current Super Admin password is required to confirm reset.' });
    }

    const client = await getDbClient();
    if (!client) {
      return res.status(503).json({ error: 'Shared database is temporarily unavailable.' });
    }

    try {
      const profileRes = await client.query('SELECT password_hash FROM superadmin_profile WHERE id = $1', [
        'root_superadmin',
      ]);
      if (profileRes.rows.length === 0) {
        return res.status(404).json({ error: 'Super Admin profile not found.' });
      }
      const validPass = await bcrypt.compare(currentPassword, profileRes.rows[0].password_hash).catch(() => false);
      if (!validPass) {
        return res.status(401).json({ error: 'Incorrect Super Admin password.' });
      }

      await client.query('BEGIN');
      await client.query('DELETE FROM contributions');
      await client.query('DELETE FROM members');
      await client.query('DELETE FROM system_logs');
      await client.query('DELETE FROM user_sessions WHERE token <> $1', [session.token]);

      await client.query(
        `INSERT INTO system_settings (id, company_name, support_email, support_phone, maintenance_mode, allow_member_registration, updated_at)
         VALUES ('global_settings', 'Nijo Bhumi Housing Ltd (NBHL)', 'contact@nbhl.com', '+91 90050 12345', FALSE, FALSE, CURRENT_TIMESTAMP)
         ON CONFLICT (id) DO UPDATE SET
           company_name = EXCLUDED.company_name,
           support_email = EXCLUDED.support_email,
           support_phone = EXCLUDED.support_phone,
           maintenance_mode = EXCLUDED.maintenance_mode,
           allow_member_registration = EXCLUDED.allow_member_registration,
           updated_at = CURRENT_TIMESTAMP`
      );

      await client.query(
        `INSERT INTO system_logs (id, timestamp, actor, action, details, severity)
         VALUES ($1, CURRENT_TIMESTAMP, $2, 'DATABASE RESET', 'Cleared member and deposit records while preserving administrator access.', 'danger')`,
        [`log_reset_${Date.now()}`, session.displayName]
      );

      await client.query('COMMIT');
      return res.json({
        success: true,
        message: 'Member and deposit tables cleared. Administrator accounts were preserved.',
      });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      console.error('Database reset error:', err);
      return res.status(500).json({ error: 'Database reset failed. No changes were committed.' });
    } finally {
      client.release();
    }
  }
);

export default app;
export { app };
