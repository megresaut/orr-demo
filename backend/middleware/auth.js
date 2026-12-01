// middleware/auth.js — JWT auth that also resolves org context and the user's role.
const jwt = require('jsonwebtoken');
const dbPromise = require('../db');

async function requireAuth(req, res, next) {
  const tokenFromCookie = req.cookies?.token;
  const authHeader = req.headers.authorization;
  const token = tokenFromCookie || (authHeader && authHeader.split(' ')[1]);

  if (!token) return res.status(401).json({ error: 'Missing authentication token' });

  let payload;
  try {
    payload = jwt.verify(token, process.env.JWT_SECRET || 'dev-secret');
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
  try {
    // Role is read fresh each request so an admin's change (or removing a user)
    // takes effect without waiting for the token to expire.
    const db = await dbPromise;
    const { rows } = await db.query('SELECT org_id, role, email, full_name FROM users WHERE id = $1', [payload.userId]);
    if (!rows[0]) return res.status(401).json({ error: 'User not found' });
    req.userId = payload.userId;
    req.orgId = rows[0].org_id;
    req.userRole = rows[0].role || 'admin';
    req.isAdmin = req.userRole === 'admin';
    req.userEmail = rows[0].email;
    req.userName = rows[0].full_name;
    next();
  } catch (err) { next(err); }
}

function requireAdmin(req, res, next) {
  if (!req.isAdmin) return res.status(403).json({ error: 'Only your organization admin can do this.' });
  next();
}

// Admins can reach every project in their org; members only projects they were added to.
// Returns true when the current user may view/log time on the project.
async function canAccessProject(req, projectId) {
  const db = await dbPromise;
  if (req.isAdmin) {
    const r = await db.query('SELECT 1 FROM projects WHERE id = $1 AND org_id = $2', [projectId, req.orgId]);
    return r.rows.length > 0;
  }
  const r = await db.query(
    `SELECT 1 FROM project_members m JOIN projects p ON p.id = m.project_id
      WHERE m.project_id = $1 AND m.user_id = $2 AND p.org_id = $3`,
    [projectId, req.userId, req.orgId]
  );
  return r.rows.length > 0;
}

// Express middleware form: checks req.params[param].
function requireProjectAccess(param = 'id') {
  return async (req, res, next) => {
    try {
      if (await canAccessProject(req, req.params[param])) return next();
      return res.status(404).json({ error: 'Project not found' });
    } catch (err) { next(err); }
  };
}

// SQL fragment restricting `alias`.id to projects visible to the user. Appends to params.
function visibleProjectsClause(req, alias, params) {
  if (req.isAdmin) return '';
  params.push(req.userId);
  return ` AND ${alias}.id IN (SELECT project_id FROM project_members WHERE user_id = $${params.length})`;
}

module.exports = { requireAuth, requireAdmin, canAccessProject, requireProjectAccess, visibleProjectsClause };
