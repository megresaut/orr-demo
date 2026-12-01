// controllers/projectController.js — CRUD for tenant projects.
const dbPromise = require('../db');
const { visibleProjectsClause } = require('../middleware/auth');

exports.list = async (req, res, next) => {
  try {
    const db = await dbPromise;
    const includeDeleted = req.query.includeDeleted === '1';
    const deletedOnly = req.query.deletedOnly === '1';
    let deletedFilter = 'AND p.deleted_at IS NULL';
    if (deletedOnly) deletedFilter = 'AND p.deleted_at IS NOT NULL';
    else if (includeDeleted) deletedFilter = '';
    const params = [req.orgId];
    const memberFilter = visibleProjectsClause(req, 'p', params);
    const { rows } = await db.query(
      `SELECT p.*,
              (SELECT COUNT(*) FROM invoices i WHERE i.project_id = p.id) AS invoice_count,
              (SELECT MAX(invoice_number) FROM invoices i WHERE i.project_id = p.id) AS last_invoice_number
         FROM projects p
        WHERE p.org_id = $1 ${deletedFilter}${memberFilter}
        ORDER BY p.created_at DESC`,
      params
    );
    res.json(rows);
  } catch (err) { next(err); }
};

// Guard: any mutation that hits a soft-deleted project should 409 rather than silently
// modifying a "deleted" row. Restore first if you really need to change it.
async function ensureNotDeleted(db, orgId, id) {
  const { rows } = await db.query(
    `SELECT deleted_at FROM projects WHERE id = $1 AND org_id = $2`,
    [id, orgId]
  );
  if (!rows[0]) return { notFound: true };
  if (rows[0].deleted_at) return { deleted: true };
  return { ok: true };
}

exports.get = async (req, res, next) => {
  try {
    const db = await dbPromise;
    const { rows } = await db.query(
      `SELECT * FROM projects WHERE id = $1 AND org_id = $2`,
      [req.params.id, req.orgId]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Project not found' });
    const ratesRes = await db.query(
      `SELECT id, role, name, rate FROM project_rates WHERE project_id = $1 ORDER BY id`,
      [req.params.id]
    );
    const tasksRes = await db.query(
      `SELECT t.*,
              COALESCE((SELECT SUM(hours) FROM time_entries te
                          WHERE te.project_id = t.project_id AND te.task_code = t.task_code), 0) AS actual_hours
         FROM project_tasks t
        WHERE t.project_id = $1
        ORDER BY t.task_code NULLS LAST, t.id`,
      [req.params.id]
    );
    const entriesRes = await db.query(
      `SELECT id, entry_date, start_time, end_time, hours, resource_name, task_code,
              description, source, role, user_id, created_at
         FROM time_entries WHERE project_id = $1
        ORDER BY entry_date DESC, id DESC`,
      [req.params.id]
    );
    res.json({ ...rows[0], rates: ratesRes.rows, tasks: tasksRes.rows, entries: entriesRes.rows });
  } catch (err) { next(err); }
};

exports.create = async (req, res, next) => {
  try {
    const b = req.body || {};
    const isLumpsum = b.is_lumpsum === true;
    // Lumpsum projects bill at a flat amount per task; overhead/profit are baked
    // into the contract, so they must be neutralized regardless of client input.
    const overheadMult = isLumpsum ? 1 : (b.overhead_multiplier ?? 1.66);
    const profitPct = isLumpsum ? 0 : (b.profit_pct ?? 10);
    const db = await dbPromise;
    const { rows } = await db.query(
      `INSERT INTO projects
        (org_id, name, code, location, description, start_date, end_date,
         client_name, client_contact, client_email, client_phone, client_address,
         contract_amount, allowance, overhead_multiplier, profit_pct, invoice_seq, is_lumpsum)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
       RETURNING *`,
      [
        req.orgId, b.name, b.code || null, b.location || null, b.description || null,
        b.start_date || null, b.end_date || null,
        b.client_name || null, b.client_contact || null, b.client_email || null,
        b.client_phone || null, b.client_address || null,
        b.contract_amount || 0, b.allowance || 0,
        overheadMult, profitPct,
        b.invoice_seq || `${b.code || 'INV'}_01`,
        isLumpsum,
      ]
    );
    res.json(rows[0]);
  } catch (err) { next(err); }
};

exports.update = async (req, res, next) => {
  try {
    const allowed = [
      'name', 'code', 'location', 'description', 'start_date', 'end_date',
      'client_name', 'client_contact', 'client_email', 'client_phone', 'client_address',
      'contract_amount', 'allowance', 'overhead_multiplier', 'profit_pct', 'invoice_seq',
      'is_lumpsum',
    ];
    const db = await dbPromise;
    const gate = await ensureNotDeleted(db, req.orgId, req.params.id);
    if (gate.notFound) return res.status(404).json({ error: 'Project not found' });
    if (gate.deleted) return res.status(409).json({ error: 'This project is marked deleted. Restore it before editing.' });

    // Server is the source of truth — if the patch sets is_lumpsum=true, force
    // overhead/profit to neutral values regardless of what the client sent.
    const body = { ...req.body };
    if (body.is_lumpsum === true) {
      body.overhead_multiplier = 1;
      body.profit_pct = 0;
    }

    const sets = []; const values = []; let i = 1;
    for (const k of allowed) {
      if (body[k] !== undefined) { sets.push(`${k} = $${i++}`); values.push(body[k]); }
    }
    if (!sets.length) return res.status(400).json({ error: 'nothing to update' });
    values.push(req.params.id, req.orgId);

    const { rows } = await db.query(
      `UPDATE projects SET ${sets.join(', ')}, updated_at = NOW()
        WHERE id = $${i} AND org_id = $${i + 1} RETURNING *`,
      values
    );
    if (!rows[0]) return res.status(404).json({ error: 'Project not found' });
    res.json(rows[0]);
  } catch (err) { next(err); }
};

exports.markDeleted = async (req, res, next) => {
  try {
    const db = await dbPromise;
    const { rows } = await db.query(
      `UPDATE projects SET deleted_at = NOW(), updated_at = NOW()
        WHERE id = $1 AND org_id = $2 RETURNING id, deleted_at`,
      [req.params.id, req.orgId]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Project not found' });
    res.json(rows[0]);
  } catch (err) { next(err); }
};

exports.restore = async (req, res, next) => {
  try {
    const db = await dbPromise;
    const { rows } = await db.query(
      `UPDATE projects SET deleted_at = NULL, updated_at = NOW()
        WHERE id = $1 AND org_id = $2 RETURNING id, deleted_at`,
      [req.params.id, req.orgId]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Project not found' });
    res.json(rows[0]);
  } catch (err) { next(err); }
};

exports.remove = async (req, res, next) => {
  try {
    const db = await dbPromise;
    await db.query(`DELETE FROM projects WHERE id = $1 AND org_id = $2`, [req.params.id, req.orgId]);
    res.json({ ok: true });
  } catch (err) { next(err); }
};

exports.addTask = async (req, res, next) => {
  try {
    const db = await dbPromise;
    const gate = await ensureNotDeleted(db, req.orgId, req.params.id);
    if (gate.notFound) return res.status(404).json({ error: 'Project not found' });
    if (gate.deleted) return res.status(409).json({ error: 'Project is marked deleted.' });

    const b = req.body || {};
    if (!b.task_name) return res.status(400).json({ error: 'task_name is required' });

    const { rows } = await db.query(
      `INSERT INTO project_tasks
        (org_id, project_id, task_code, task_name, assignee_name,
         start_date, due_date, budget_hours, billing_rate)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       RETURNING *`,
      [
        req.orgId, req.params.id,
        b.task_code || null, b.task_name, b.assignee_name || null,
        b.start_date || null, b.due_date || null,
        Number(b.budget_hours) || 0, Number(b.billing_rate) || 0,
      ]
    );
    res.json(rows[0]);
  } catch (err) { next(err); }
};

exports.addRate = async (req, res, next) => {
  try {
    const db = await dbPromise;
    const gate = await ensureNotDeleted(db, req.orgId, req.params.id);
    if (gate.notFound) return res.status(404).json({ error: 'Project not found' });
    if (gate.deleted) return res.status(409).json({ error: 'Project is marked deleted.' });

    const b = req.body || {};
    if (!b.role) return res.status(400).json({ error: 'role is required' });

    const { rows } = await db.query(
      `INSERT INTO project_rates (org_id, project_id, role, name, rate)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, role, name, rate`,
      [req.orgId, req.params.id, b.role, b.name || null, Number(b.rate) || 0]
    );
    res.json(rows[0]);
  } catch (err) { next(err); }
};

exports.removeRate = async (req, res, next) => {
  try {
    const db = await dbPromise;
    const gate = await ensureNotDeleted(db, req.orgId, req.params.id);
    if (gate.notFound) return res.status(404).json({ error: 'Project not found' });
    if (gate.deleted) return res.status(409).json({ error: 'Project is marked deleted.' });

    const { rowCount } = await db.query(
      `DELETE FROM project_rates WHERE id = $1 AND project_id = $2 AND org_id = $3`,
      [req.params.rateId, req.params.id, req.orgId]
    );
    if (!rowCount) return res.status(404).json({ error: 'Rate not found' });
    res.json({ ok: true });
  } catch (err) { next(err); }
};

exports.replaceRates = async (req, res, next) => {
  try {
    const db = await dbPromise;
    const gate = await ensureNotDeleted(db, req.orgId, req.params.id);
    if (gate.notFound) return res.status(404).json({ error: 'Project not found' });
    if (gate.deleted) return res.status(409).json({ error: 'Project is marked deleted.' });

    await db.query('BEGIN');
    try {
      await db.query(`DELETE FROM project_rates WHERE project_id = $1`, [req.params.id]);
      const rates = Array.isArray(req.body?.rates) ? req.body.rates : [];
      for (const r of rates) {
        if (!r.role) continue;
        await db.query(
          `INSERT INTO project_rates (org_id, project_id, role, name, rate)
           VALUES ($1, $2, $3, $4, $5)`,
          [req.orgId, req.params.id, r.role, r.name || null, r.rate || 0]
        );
      }
      await db.query('COMMIT');
    } catch (e) {
      await db.query('ROLLBACK');
      throw e;
    }
    const out = await db.query(`SELECT id, role, name, rate FROM project_rates WHERE project_id = $1 ORDER BY id`,
      [req.params.id]);
    res.json(out.rows);
  } catch (err) { next(err); }
};

// ---- Project team (who besides the admin can see this project and log time) ----

exports.listMembers = async (req, res, next) => {
  try {
    const db = await dbPromise;
    const { rows } = await db.query(
      `SELECT u.id, u.email, u.full_name, u.role, m.added_at
         FROM project_members m JOIN users u ON u.id = m.user_id
        WHERE m.project_id = $1 AND m.org_id = $2
        ORDER BY u.full_name NULLS LAST, u.email`,
      [req.params.id, req.orgId]
    );
    res.json(rows);
  } catch (err) { next(err); }
};

exports.addMember = async (req, res, next) => {
  try {
    const db = await dbPromise;
    const gate = await ensureNotDeleted(db, req.orgId, req.params.id);
    if (gate.notFound) return res.status(404).json({ error: 'Project not found' });
    const userId = Number(req.body?.user_id);
    if (!userId) return res.status(400).json({ error: 'user_id is required' });
    const u = await db.query('SELECT id FROM users WHERE id = $1 AND org_id = $2', [userId, req.orgId]);
    if (!u.rows[0]) return res.status(404).json({ error: 'That user is not on your team.' });
    await db.query(
      `INSERT INTO project_members (project_id, user_id, org_id) VALUES ($1, $2, $3)
       ON CONFLICT (project_id, user_id) DO NOTHING`,
      [req.params.id, userId, req.orgId]
    );
    res.json({ ok: true });
  } catch (err) { next(err); }
};

exports.removeMember = async (req, res, next) => {
  try {
    const db = await dbPromise;
    await db.query(
      `DELETE FROM project_members WHERE project_id = $1 AND user_id = $2 AND org_id = $3`,
      [req.params.id, req.params.userId, req.orgId]
    );
    res.json({ ok: true });
  } catch (err) { next(err); }
};
