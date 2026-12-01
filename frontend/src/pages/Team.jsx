import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';

// Org admin adds teammates who share the company email domain, then adds them to
// projects from each project's "Team" card. Teammates only see those projects.
export default function Team() {
  const [data, setData] = useState(null);
  const [form, setForm] = useState({ full_name: '', email: '', password: '' });
  const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  async function reload() {
    try { setData(await api.get('/api/orgs/me/users')); } catch (e) { setErr(e.message); }
  }
  useEffect(() => { reload(); }, []);

  async function onAdd(e) {
    e.preventDefault();
    setMsg(''); setErr(''); setBusy(true);
    try {
      const r = await api.post('/api/orgs/me/users', form);
      setMsg(`${r.user.email} added. Share the temporary password with them, then add them to projects.`);
      setForm({ full_name: '', email: '', password: '' });
      await reload();
    } catch (ex) { setErr(ex.message); }
    finally { setBusy(false); }
  }

  async function onRemove(u) {
    if (!window.confirm(`Remove ${u.email}? They will lose access to OpeRRa. Time they logged is kept.`)) return;
    setMsg(''); setErr('');
    try { await api.del(`/api/orgs/me/users/${u.id}`); setMsg(`${u.email} removed.`); await reload(); }
    catch (ex) { setErr(ex.message); }
  }

  if (!data) return <div>{err ? <div className="error">{err}</div> : 'Loading…'}</div>;

  return (
    <div>
      <h1 className="page-title">Team</h1>
      <p className="muted">
        Add teammates with an <strong>@{data.domain}</strong> email. They sign in with their own account,
        see only the projects you add them to, and can log hours on them. Project setup and invoice
        generation stay with admins.
      </p>

      <form onSubmit={onAdd} className="card" style={{ maxWidth: 720 }}>
        <h2>Add a teammate</h2>
        <div className="grid grid-3">
          <div className="field"><label>Name</label><input value={form.full_name} onChange={e => setForm(f => ({ ...f, full_name: e.target.value }))} placeholder="Alexandra Lynn" /></div>
          <div className="field"><label>Email *</label><input type="email" required value={form.email} onChange={e => setForm(f => ({ ...f, email: e.target.value }))} placeholder={`name@${data.domain}`} /></div>
          <div className="field"><label>Temporary password *</label><input type="text" required minLength={8} value={form.password} onChange={e => setForm(f => ({ ...f, password: e.target.value }))} placeholder="8+ characters" /></div>
        </div>
        {msg && <div className="success">{msg}</div>}
        {err && <div className="error">{err}</div>}
        <button className="btn btn-sm" disabled={busy}>{busy ? 'Adding…' : 'Add teammate'}</button>
      </form>

      <div className="card">
        <h2>People ({data.users.length})</h2>
        <table>
          <thead><tr><th>Name</th><th>Email</th><th>Access</th><th>Projects</th><th></th></tr></thead>
          <tbody>
            {data.users.map(u => (
              <tr key={u.id}>
                <td>{u.full_name || <span className="muted">—</span>}</td>
                <td>{u.email}</td>
                <td><span className={`pill ${u.role === 'admin' ? 'green' : ''}`}>{u.role === 'admin' ? 'Admin' : 'Employee'}</span></td>
                <td>
                  {u.role === 'admin'
                    ? <span className="muted">All projects</span>
                    : u.projects.length
                      ? u.projects.map((p, i) => <span key={p.id}>{i > 0 && ', '}<Link to={`/projects/${p.id}`}>{p.code || p.name}</Link></span>)
                      : <span className="muted">None yet — open a project and add them in its Team card</span>}
                </td>
                <td style={{ width: 1, whiteSpace: 'nowrap' }}>
                  {u.role !== 'admin' && <button className="btn btn-ghost btn-sm btn-danger-ghost" onClick={() => onRemove(u)}>Remove</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
