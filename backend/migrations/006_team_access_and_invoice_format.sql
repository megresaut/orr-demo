-- Team access: org admins add same-domain teammates to specific projects.
-- Members only see projects they belong to and can log time on them.
CREATE TABLE IF NOT EXISTS project_members (
  project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  org_id      INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  added_at    TIMESTAMPTZ DEFAULT NOW(),
  PRIMARY KEY (project_id, user_id)
);
CREATE INDEX IF NOT EXISTS project_members_user_idx ON project_members(user_id);

-- Role the work was performed in (one person can hold several roles on a project),
-- and who logged it.
ALTER TABLE time_entries
  ADD COLUMN IF NOT EXISTS role TEXT,
  ADD COLUMN IF NOT EXISTS user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;

-- Invoice body layout: 'role' = task / role lines with work-comment bullets
-- (Rosewood-style); 'employee' = legacy one line per person per task.
ALTER TABLE organizations
  ADD COLUMN IF NOT EXISTS invoice_format TEXT NOT NULL DEFAULT 'role';
