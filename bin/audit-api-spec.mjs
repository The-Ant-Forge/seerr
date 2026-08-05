#!/usr/bin/env node
/**
 * Audits seerr-api.yml against the routes actually registered under /api/v1.
 *
 * WHY THIS EXISTS
 * server/index.ts mounts express-openapi-validator with `validateRequests: true`,
 * so any route the spec does not document is rejected before its handler runs —
 * 404, or 405 when a sibling parameterised path happens to match. Nothing about
 * that fails the build and no unit test exercises the validator, so the UI keeps
 * rendering buttons that silently do nothing.
 *
 * It has bitten twice. 286b414b resolved seerr-api.yml against upstream's copy and
 * deleted every path block for our own features — Following, Backup & Restore,
 * Resync and Remove All were dead for six weeks. The clear-logs DELETE was missing
 * separately. Our custom paths exist only in our fork, which makes that file a
 * standing merge hazard: taking upstream's version silently disables our features.
 *
 * RUN IT after touching seerr-api.yml, after any route change, and after every
 * cherry-pick or merge that touches either:
 *
 *   pnpm build:server && pnpm audit:spec
 *
 * Exits non-zero when it finds a gap, so it is safe to use as a gate.
 *
 * HOW IT WORKS
 * Express 5 Layers do not expose their mount prefix (no `.regexp`, and `.path` is
 * undefined on mount layers), so walking the router stack cannot reconstruct full
 * paths. Instead we instrument Router *before* loading the routes and record each
 * registration against the router that owns it, then compose the prefixes.
 *
 * It loads the COMPILED tree from dist/ because the entities need the decorator
 * metadata that tsc emits and esbuild cannot.
 */
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const distRoutes = join(root, 'dist', 'routes', 'index.js');
if (!existsSync(distRoutes)) {
  console.error('error: dist/routes/index.js not found — run `pnpm build:server` first.');
  process.exit(2);
}

const express = require('express');
const { parse } = require('yaml');

const VERBS = ['get', 'post', 'put', 'delete', 'patch', 'options', 'head'];
const isRouter = (h) => typeof h === 'function' && Array.isArray(h?.stack);

const meta = new Map();
const idOf = new WeakMap();
let nextId = 0;

const metaFor = (router) => {
  if (!idOf.has(router)) {
    idOf.set(router, ++nextId);
    meta.set(idOf.get(router), { routes: [], mounts: [] });
  }
  return meta.get(idOf.get(router));
};

// The methods live on express.Router.prototype; an instance's [[Prototype]] is NOT
// that object, so patching the instance prototype would capture nothing.
const proto = express.Router.prototype;
if (typeof proto?.use !== 'function') {
  console.error('error: could not find Router.prototype.use — the audit would silently pass.');
  process.exit(2);
}

for (const verb of VERBS) {
  const original = proto[verb];
  if (typeof original !== 'function') continue;
  proto[verb] = function (first, ...rest) {
    for (const p of Array.isArray(first) ? first : [first]) {
      if (typeof p === 'string') metaFor(this).routes.push({ path: p, method: verb });
    }
    return original.call(this, first, ...rest);
  };
}

const originalUse = proto.use;
proto.use = function (...args) {
  const mountPath = typeof args[0] === 'string' ? args[0] : '/';
  for (const handler of args) {
    if (isRouter(handler)) metaFor(this).mounts.push({ path: mountPath, child: handler });
  }
  return originalUse.apply(this, args);
};

const mod = require(distRoutes);
const rootRouter = mod.default ?? mod;

const joinPath = (a, b) => {
  const joined = `${a}/${b}`.replace(/\/+/g, '/');
  return joined.length > 1 && joined.endsWith('/') ? joined.slice(0, -1) : joined;
};

const registered = new Set();
const visited = new Set();

const walk = (router, prefix) => {
  if (!idOf.has(router)) return;
  const id = idOf.get(router);
  const key = `${id}@${prefix}`;
  if (visited.has(key)) return;
  visited.add(key);
  const m = meta.get(id);
  for (const r of m.routes) {
    registered.add(`${r.method.toUpperCase()} ${joinPath(prefix, r.path)}`);
  }
  for (const mount of m.mounts) walk(mount.child, joinPath(prefix, mount.path));
};
walk(rootRouter, '');

const spec = parse(readFileSync(join(root, 'seerr-api.yml'), 'utf8'));
const documented = new Set();
for (const [p, operations] of Object.entries(spec.paths ?? {})) {
  for (const verb of Object.keys(operations)) {
    if (VERBS.includes(verb)) documented.add(`${verb.toUpperCase()} ${p}`);
  }
}

// Express `:param` vs OpenAPI `{param}` — compare on a shape that ignores the
// parameter name, so a rename on either side is not a false positive.
const normalize = (s) =>
  s.replace(/:([A-Za-z0-9_]+)/g, '{$1}').replace(/\{[^}]+\}/g, '{}');

const documentedShapes = new Set([...documented].map(normalize));
const registeredShapes = new Set([...registered].map(normalize));

const undocumented = [...registered].filter((r) => !documentedShapes.has(normalize(r))).sort();
const orphaned = [...documented].filter((d) => !registeredShapes.has(normalize(d))).sort();

console.log(`registered routes under /api/v1 : ${registered.size}`);
console.log(`documented operations in spec    : ${documented.size}`);

if (registered.size < 100) {
  console.error('\nerror: implausibly few routes captured — instrumentation is broken.');
  process.exit(2);
}

let failed = false;

if (undocumented.length) {
  failed = true;
  console.error(`\n✗ ${undocumented.length} route(s) registered but NOT in the spec.`);
  console.error('  The validator will reject these with 404/405 before the handler runs:');
  undocumented.forEach((r) => console.error(`    ${r}`));
}

if (orphaned.length) {
  failed = true;
  console.error(`\n✗ ${orphaned.length} operation(s) documented but with NO route.`);
  console.error('  The spec is advertising endpoints that do not exist:');
  orphaned.forEach((d) => console.error(`    ${d}`));
}

if (failed) process.exit(1);

console.log('\n✓ spec and route tree agree');
