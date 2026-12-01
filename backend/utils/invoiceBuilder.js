// utils/invoiceBuilder.js — build the invoice payload from time entries + rates.
const ExcelJS = require('exceljs');
const path = require('path');

function isoDate(d) {
  if (!d) return '';
  if (d instanceof Date) return d.toISOString().slice(0, 10);
  const s = String(d);
  // Already YYYY-MM-DD or ISO datetime — take the first 10 chars
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const parsed = new Date(s);
  return Number.isNaN(parsed.getTime()) ? s : parsed.toISOString().slice(0, 10);
}

// Sort dotted task codes naturally: "1.01" < "1.01.02" < "2.01".
function compareCodes(a, b) {
  const A = String(a || '').split('.').map(n => Number(n) || 0);
  const B = String(b || '').split('.').map(n => Number(n) || 0);
  for (let i = 0; i < Math.max(A.length, B.length); i++) {
    const x = A[i] ?? -1, y = B[i] ?? -1;
    if (x !== y) return x - y;
  }
  return 0;
}

const lc = s => String(s || '').trim().toLowerCase();

// Which role was this entry worked in? Explicit entry role wins; otherwise the
// role on the resource's labor-rate row.
function roleForEntry(e, projectRates) {
  if (e.role) return e.role;
  const row = (projectRates || []).find(r => r.name && lc(r.name) === lc(e.resource_name));
  return row?.role || null;
}

// Hourly price for a person working in a role. Most specific match first:
// name+role, then name, then role, then (legacy) the first rate on the project.
function rateForResource(resource, projectRates, role) {
  if (!projectRates?.length) return 0;
  const rates = projectRates;
  if (role) {
    const both = rates.find(r => lc(r.name) === lc(resource) && lc(r.role) === lc(role));
    if (both) return Number(both.rate);
  }
  const byName = rates.find(r => r.name && lc(r.name) === lc(resource));
  if (byName) return Number(byName.rate);
  if (role) {
    const byRole = rates.find(r => lc(r.role) === lc(role));
    if (byRole) return Number(byRole.rate);
  }
  return Number(rates[0].rate);
}

function priceFor(e, role, tasksByCode, rates) {
  // A task-specific billing rate beats the per-resource rate.
  const t = e.task_code && tasksByCode.get(e.task_code);
  if (t && Number(t.billing_rate)) return Number(t.billing_rate);
  return rateForResource(e.resource_name, rates, role);
}

const round2 = n => Math.round(n * 100) / 100;

/**
 * Build invoice line items from the period's time entries.
 *
 * format 'role' (default): one line per task × role × rate, with the work comments
 *   entered under that role as bullets — e.g.
 *     05001-08-2026 · 1.01   TOA - Penn Township PS - 1.01 Permit Review - Principal
 *       - Review of design and comments
 *       - Call with V-Systems
 * format 'employee': legacy one line per person × task.
 *
 * Lump-sum projects hide hours/rate (amount only). Totals apply the project's overhead
 * multiplier and profit %; hourly projects whose rates already include OH&P use 1 and 0.
 */
function buildInvoicePayload({ project, rates, tasks, entries, format = 'role' }) {
  const tasksByCode = new Map();
  for (const t of tasks || []) tasksByCode.set(t.task_code, t);
  const isLumpsum = !!project.is_lumpsum;
  const fmtKind = format === 'employee' ? 'employee' : 'role';

  const groups = new Map();
  for (const e of entries) {
    const role = roleForEntry(e, rates);
    const unitPrice = priceFor(e, role, tasksByCode, rates);
    const key = fmtKind === 'employee'
      ? `${e.resource_name}||${e.task_code || ''}||${lc(role)}||${unitPrice}`
      : `${e.task_code || ''}||${lc(role || e.resource_name)}||${unitPrice}`;
    if (!groups.has(key)) {
      groups.set(key, {
        resource_name: e.resource_name,
        role: role || null,
        task_code: e.task_code || null,
        task_name: tasksByCode.get(e.task_code)?.task_name || '',
        unit_price: unitPrice,
        hours: 0,
        amount: 0,
        comments: [],
        people: new Set(),
        first_date: e.entry_date,
        last_date: e.entry_date,
      });
    }
    const g = groups.get(key);
    const hrs = Number(e.hours || 0);
    g.hours += hrs;
    g.amount += hrs * unitPrice;
    g.people.add(e.resource_name);
    const c = String(e.description || '').trim();
    if (c && !g.comments.some(x => lc(x) === lc(c))) g.comments.push(c);
    if (e.entry_date < g.first_date) g.first_date = e.entry_date;
    if (e.entry_date > g.last_date) g.last_date = e.entry_date;
  }

  const ordered = Array.from(groups.values()).sort((a, b) =>
    compareCodes(a.task_code, b.task_code) || (b.unit_price - a.unit_price) ||
    String(a.role || a.resource_name).localeCompare(String(b.role || b.resource_name)));

  const lines = [];
  let subtotal = 0;
  for (const g of ordered) {
    const amount = round2(g.amount);
    subtotal += amount;
    const taskLabel = [g.task_code, g.task_name].filter(Boolean).join(' ');
    let description, title;
    if (fmtKind === 'employee') {
      description = `${g.resource_name} — ${g.task_name || g.task_code || g.comments[0] || 'Work'} (${isoDate(g.first_date)} → ${isoDate(g.last_date)})`;
      title = description;
    } else {
      // A person without a labor-rate row still gets a sensible label.
      const who = g.role || Array.from(g.people).join(', ');
      title = [project.name, taskLabel, who].filter(Boolean).join(' - ');
      description = g.comments.length ? `${title}\n${g.comments.map(c => `- ${c}`).join('\n')}` : title;
    }
    lines.push({
      description,
      title,
      comments: fmtKind === 'role' ? g.comments : [],
      item_number: [project.code, g.task_code].filter(Boolean).join(' · ') || null,
      task_code: g.task_code,
      task_name: g.task_name || null,
      role: g.role,
      resource_name: fmtKind === 'employee' ? g.resource_name : Array.from(g.people).join(', '),
      // For lumpsum projects, hours/rate are internal-only — surface only the amount.
      hours: isLumpsum ? null : round2(g.hours),
      unit_price: isLumpsum ? null : g.unit_price,
      amount,
    });
  }

  // ?? (not ||) so an explicit zero for overhead/profit is preserved.
  const overheadMult = Number(project.overhead_multiplier ?? 1.66);
  const profitPct = Number(project.profit_pct ?? 10);
  const subtotalRounded = round2(subtotal);
  const afterOverhead = round2(subtotalRounded * overheadMult);
  const overhead = round2(afterOverhead - subtotalRounded);
  const profit = round2(afterOverhead * (profitPct / 100));
  const total = round2(afterOverhead + profit);

  return {
    project_id: project.id,
    project_name: project.name,
    project_code: project.code,
    is_lumpsum: isLumpsum,
    format: fmtKind,
    client: {
      name: project.client_name,
      contact: project.client_contact,
      email: project.client_email,
      phone: project.client_phone,
      address: project.client_address,
    },
    overhead_multiplier: overheadMult,
    profit_pct: profitPct,
    lines,
    subtotal: subtotalRounded,
    overhead,
    profit,
    total,
  };
}

async function writeInvoiceXlsx(payload, invoiceNumber, outDir) {
  const wb = new ExcelJS.Workbook();
  const sh = wb.addWorksheet('Invoice');
  sh.columns = [
    { header: 'Project / Task', key: 'item_number', width: 22 },
    { header: 'Description', key: 'description', width: 70 },
    { header: 'Hours', key: 'hours', width: 10 },
    { header: 'Rate', key: 'unit_price', width: 12 },
    { header: 'Amount', key: 'amount', width: 14 },
  ];
  payload.lines.forEach(l => {
    const row = sh.addRow(l);
    row.getCell('description').alignment = { wrapText: true, vertical: 'top' };
    row.alignment = { vertical: 'top' };
  });
  sh.addRow({});
  sh.addRow({ description: 'Subtotal', amount: payload.subtotal });
  if (Number(payload.overhead_multiplier) !== 1) {
    sh.addRow({ description: `Overhead (${payload.overhead_multiplier}×)`, amount: payload.overhead });
  }
  if (Number(payload.profit_pct) !== 0) {
    sh.addRow({ description: `Profit (${payload.profit_pct}%)`, amount: payload.profit });
  }
  sh.addRow({ description: 'TOTAL', amount: payload.total }).font = { bold: true };

  const safe = (invoiceNumber || 'invoice').replace(/[^\w.-]+/g, '_');
  const filePath = path.join(outDir, `${safe}.xlsx`);
  await wb.xlsx.writeFile(filePath);
  return filePath;
}

module.exports = { buildInvoicePayload, writeInvoiceXlsx };
