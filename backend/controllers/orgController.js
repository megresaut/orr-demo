// controllers/orgController.js — manages the current tenant's profile + branding.
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcrypt');
const dbPromise = require('../db');

// Columns to expose on JSON responses — excludes logo_data (BYTEA) to keep
// payloads small; logo bytes are served via /api/public/orgs/:id/logo.
const ORG_COLS = 'id, name, slug, logo_url, logo_mime, address, phone, contact_email, ' +
  'pm_connector, time_connector, acct_connector, plan_tier, trial_ends_at, cc_on_file, ' +
  'invoice_format, created_at, updated_at';

exports.getCurrent = async (req, res, next) => {
  try {
    const db = await dbPromise;
    const { rows } = await db.query(`SELECT ${ORG_COLS} FROM organizations WHERE id = $1`, [req.orgId]);
    res.json(rows[0]);
  } catch (err) { next(err); }
};

exports.update = async (req, res, next) => {
  try {
    const allowed = ['name', 'logo_url', 'address', 'phone', 'contact_email', 'invoice_format'];
    if (req.body.invoice_format !== undefined && !['role', 'employee'].includes(req.body.invoice_format)) {
      return res.status(400).json({ error: "invoice_format must be 'role' or 'employee'" });
    }
    const sets = [];
    const values = [];
    let i = 1;
    for (const k of allowed) {
      if (req.body[k] !== undefined) { sets.push(`${k} = $${i++}`); values.push(req.body[k]); }
    }
    if (!sets.length) return res.status(400).json({ error: 'nothing to update' });
    values.push(req.orgId);
    const db = await dbPromise;
    const { rows } = await db.query(
      `UPDATE organizations SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $${i} RETURNING ${ORG_COLS}`,
      values
    );
    res.json(rows[0]);
  } catch (err) { next(err); }
};

exports.uploadLogo = async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded (field name: "logo")' });

    // Read the upload into memory, then remove the on-disk copy — bytes live in Postgres
    // so that uploads survive Railway redeploys (which wipe the container filesystem).
    const filePath = req.file.path;
    const buf = await fs.promises.readFile(filePath);
    fs.promises.unlink(filePath).catch(() => {});

    const mime = req.file.mimetype || 'application/octet-stream';
    // Cache-buster so browsers refresh after a re-upload.
    const url = `/api/public/orgs/${req.orgId}/logo?v=${Date.now()}`;

    const db = await dbPromise;
    const { rows } = await db.query(
      `UPDATE organizations
          SET logo_data = $1, logo_mime = $2, logo_url = $3, updated_at = NOW()
        WHERE id = $4
        RETURNING ${ORG_COLS}`,
      [buf, mime, url, req.orgId]
    );
    res.json({ logo_url: url, organization: rows[0] });
  } catch (err) { next(err); }
};

exports.removeLogo = async (req, res, next) => {
  try {
    const db = await dbPromise;
    const { rows } = await db.query(
      `UPDATE organizations
          SET logo_data = NULL, logo_mime = NULL, logo_url = NULL, updated_at = NOW()
        WHERE id = $1
        RETURNING ${ORG_COLS}`,
      [req.orgId]
    );
    res.json({ organization: rows[0] });
  } catch (err) { next(err); }
};

// ---- Team: teammates share the admin's email domain (admin@xyz.com → abc@xyz.com) ----

const domainOf = email => String(email || '').trim().toLowerCase().split('@')[1] || '';

exports.listUsers = async (req, res, next) => {
  try {
    const db = await dbPromise;
    const { rows } = await db.query(
      `SELECT u.id, u.email, u.full_name, u.role, u.created_at,
              COALESCE(json_agg(json_build_object('id', p.id, 'name', p.name, 'code', p.code))
                         FILTER (WHERE p.id IS NOT NULL), '[]') AS projects
         FROM users u
         LEFT JOIN project_members m ON m.user_id = u.id
         LEFT JOIN projects p ON p.id = m.project_id AND p.deleted_at IS NULL
        WHERE u.org_id = $1
        GROUP BY u.id
        ORDER BY (u.role = 'admin') DESC, u.full_name NULLS LAST, u.email`,
      [req.orgId]
    );
    res.json({ domain: domainOf(req.userEmail), users: rows });
  } catch (err) { next(err); }
};

exports.addUser = async (req, res, next) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const fullName = String(req.body?.full_name || '').trim() || null;
    const password = String(req.body?.password || '');
    if (!email || !email.includes('@')) return res.status(400).json({ error: 'A valid email is required.' });
    if (password.length < 8) return res.status(400).json({ error: 'Temporary password must be at least 8 characters.' });
    const domain = domainOf(req.userEmail);
    if (domainOf(email) !== domain) {
      return res.status(400).json({ error: `Teammates must use an @${domain} email address.` });
    }
    const db = await dbPromise;
    const existing = await db.query('SELECT 1 FROM users WHERE LOWER(email) = $1', [email]);
    if (existing.rows.length) return res.status(409).json({ error: 'That email already has an OpeRRa account.' });
    const hash = await bcrypt.hash(password, 10);
    const { rows } = await db.query(
      `INSERT INTO users (org_id, email, password_hash, full_name, role)
       VALUES ($1, $2, $3, $4, 'member') RETURNING id, email, full_name, role, created_at`,
      [req.orgId, email, hash, fullName]
    );
    res.json({ user: rows[0] });
  } catch (err) { next(err); }
};

exports.removeUser = async (req, res, next) => {
  try {
    const userId = Number(req.params.userId);
    if (userId === Number(req.userId)) return res.status(400).json({ error: "You can't remove yourself." });
    const db = await dbPromise;
    const { rowCount } = await db.query(
      `DELETE FROM users WHERE id = $1 AND org_id = $2 AND role <> 'admin'`,
      [userId, req.orgId]
    );
    if (!rowCount) return res.status(404).json({ error: 'Teammate not found.' });
    res.json({ ok: true });
  } catch (err) { next(err); }
};
