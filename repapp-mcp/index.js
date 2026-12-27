#!/usr/bin/env node
/**
 * RepApp MCP Server
 * ------------------
 * Read-only MCP bridge to the "Colletti Coastal Properties" / RepApp
 * Express app (github.com/collejgit/Rep-hours-tracker), giving Claude
 * direct access to its expense-tracker and REP-hours data instead of
 * requiring a manual CSV export/import each time.
 *
 * Configuration (environment variables):
 *   REPAPP_BASE_URL   Required. e.g. https://colletti-coastal.onrender.com
 *                      (no trailing slash)
 *   REPAPP_PASSWORD   Required. The same APP_PASSWORD configured on the
 *                      Render service. Used only to fetch a bearer token
 *                      via POST /api/auth — never sent anywhere else.
 *
 * This server only calls read (GET) endpoints. It does not create,
 * edit, or delete any data in RepApp.
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const BASE_URL = (process.env.REPAPP_BASE_URL || '').replace(/\/+$/, '');
const PASSWORD = process.env.REPAPP_PASSWORD || '';

if (!BASE_URL || !PASSWORD) {
  console.error(
    '[repapp-mcp] Missing configuration. Set REPAPP_BASE_URL and REPAPP_PASSWORD ' +
    'as environment variables (see README.md).'
  );
  process.exit(1);
}

const PROPERTY_KEYS = ['all', 'kdh', 'salt_house', 'lighthouse'];

// ── Auth token cache ──────────────────────────────────────────────
let cachedToken = null;

async function authenticate() {
  const res = await fetch(`${BASE_URL}/api/auth`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: PASSWORD }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`RepApp auth failed (HTTP ${res.status}): ${body || res.statusText}`);
  }
  const data = await res.json();
  if (!data.token) throw new Error('RepApp auth response did not include a token.');
  cachedToken = data.token;
  return cachedToken;
}

async function apiGet(path) {
  if (!cachedToken) await authenticate();

  const doFetch = async (token) =>
    fetch(`${BASE_URL}${path}`, { headers: { Authorization: `Bearer ${token}` } });

  let res = await doFetch(cachedToken);
  if (res.status === 401) {
    // Token may be stale (e.g. password rotated) — retry once with a fresh token.
    await authenticate();
    res = await doFetch(cachedToken);
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`RepApp request to ${path} failed (HTTP ${res.status}): ${body || res.statusText}`);
  }
  const contentType = res.headers.get('content-type') || '';
  return contentType.includes('application/json') ? res.json() : res.text();
}

function currentYear() {
  return String(new Date().getFullYear());
}

function recomputeForSubset(expenses) {
  let totalAmount = 0;
  const catMap = {}, propMap = {}, monthlyMap = {};
  for (const e of expenses) {
    totalAmount += e.amount;
    const month = parseInt(String(e.expense_date).split('-')[1], 10);
    monthlyMap[month] = (monthlyMap[month] || 0) + e.amount;
    if (!catMap[e.category]) catMap[e.category] = { total: 0, count: 0 };
    catMap[e.category].total += e.amount; catMap[e.category].count++;
    if (!propMap[e.property]) propMap[e.property] = { total: 0, count: 0 };
    propMap[e.property].total += e.amount; propMap[e.property].count++;
  }
  return {
    expenses,
    summary: { total_amount: totalAmount, total_count: expenses.length },
    monthly: Object.entries(monthlyMap).map(([m, t]) => ({ month: parseInt(m), total: t })),
    categories: Object.entries(catMap).map(([c, d]) => ({ category: c, ...d })).sort((a, b) => b.total - a.total),
    properties: Object.entries(propMap).map(([p, d]) => ({ property: p, ...d })).sort((a, b) => b.total - a.total),
  };
}

function textResult(obj) {
  return { content: [{ type: 'text', text: typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2) }] };
}

function errorResult(err) {
  return { content: [{ type: 'text', text: `Error: ${err.message || String(err)}` }], isError: true };
}

// ── MCP server ────────────────────────────────────────────────────
const server = new McpServer({ name: 'repapp-mcp', version: '1.0.0' });

server.registerTool(
  'repapp_list_expenses',
  {
    title: 'List RepApp expenses',
    description:
      'Fetch expense entries logged in RepApp (the Colletti Coastal Properties / JM Covenant Properties ' +
      'expense tracker) for a given calendar year, with per-category, per-property, and per-month totals. ' +
      'Optionally filter to a single property.',
    inputSchema: {
      year: z.string().regex(/^\d{4}$/).optional()
        .describe('Calendar year, e.g. "2026". Defaults to the current year.'),
      property: z.enum(PROPERTY_KEYS).optional()
        .describe('Filter to one property: all, kdh, salt_house, or lighthouse. Omit for every property.'),
    },
  },
  async ({ year, property }) => {
    try {
      const y = year || currentYear();
      const data = await apiGet(`/api/expenses?year=${encodeURIComponent(y)}`);
      if (property) {
        const filtered = data.expenses.filter((e) => e.property === property);
        return textResult({ year: y, property, ...recomputeForSubset(filtered) });
      }
      return textResult({ year: y, ...data });
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  'repapp_expenses_year_over_year',
  {
    title: 'Compare RepApp expenses across two years',
    description:
      'Fetch a year-over-year comparison of RepApp expense totals, broken out by category and property, ' +
      'between two calendar years.',
    inputSchema: {
      year1: z.string().regex(/^\d{4}$/).describe('Earlier/base year, e.g. "2025".'),
      year2: z.string().regex(/^\d{4}$/).describe('Later/comparison year, e.g. "2026".'),
    },
  },
  async ({ year1, year2 }) => {
    try {
      const data = await apiGet(`/api/expenses/yoy?year1=${encodeURIComponent(year1)}&year2=${encodeURIComponent(year2)}`);
      return textResult(data);
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  'repapp_export_expenses_csv',
  {
    title: 'Export RepApp expenses as CSV',
    description:
      'Download the same CSV export RepApp produces for a given year\'s expenses (Date, Amount, Category, ' +
      'Property, Vendor, Description, Receipt, plus a summary footer). Useful for importing into another ' +
      'spreadsheet or into Era Context as a manual-account CSV import.',
    inputSchema: {
      year: z.string().regex(/^\d{4}$/).optional().describe('Calendar year, e.g. "2026". Defaults to the current year.'),
    },
  },
  async ({ year }) => {
    try {
      const y = year || currentYear();
      const csv = await apiGet(`/api/expenses/export?year=${encodeURIComponent(y)}`);
      return textResult(csv);
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  'repapp_list_rep_hours',
  {
    title: 'List RepApp REP-hours entries',
    description:
      'Fetch REP (real-estate-professional) hours entries logged in RepApp for a given calendar year, with ' +
      'per-category, per-property, and per-month totals plus total hours/mileage.',
    inputSchema: {
      year: z.string().regex(/^\d{4}$/).optional().describe('Calendar year, e.g. "2026". Defaults to the current year.'),
    },
  },
  async ({ year }) => {
    try {
      const y = year || currentYear();
      const data = await apiGet(`/api/entries?year=${encodeURIComponent(y)}`);
      return textResult({ year: y, ...data });
    } catch (err) {
      return errorResult(err);
    }
  }
);

server.registerTool(
  'repapp_export_rep_hours_csv',
  {
    title: 'Export RepApp REP-hours as CSV',
    description:
      'Download the same CSV export RepApp produces for a given year\'s REP hours log, including the 750-hour ' +
      'material-participation goal status.',
    inputSchema: {
      year: z.string().regex(/^\d{4}$/).optional().describe('Calendar year, e.g. "2026". Defaults to the current year.'),
    },
  },
  async ({ year }) => {
    try {
      const y = year || currentYear();
      const csv = await apiGet(`/api/export?year=${encodeURIComponent(y)}`);
      return textResult(csv);
    } catch (err) {
      return errorResult(err);
    }
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);
console.error('[repapp-mcp] Server running on stdio.');
