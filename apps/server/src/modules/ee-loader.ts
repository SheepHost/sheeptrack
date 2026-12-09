import type { DynamicModule, Type } from '@nestjs/common';
import { existsSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** What `ee/server` exports as `edition`: the Nest modules to add to the application. */
export interface Edition {
  /** Bumped when this contract changes: an older server refuses a newer edition instead of misreading it. */
  apiVersion: 1;
  modules: ReadonlyArray<Type | DynamicModule>;
  /** Module keys (see keys.ts) this build provides, for the startup report. */
  provides?: readonly string[];
}

export interface EditionReport { level: 'log' | 'warn' | 'error'; message: string }
export interface LoadedEdition { edition: Edition | null; report: EditionReport[] }

const SUPPORTED_API = 1;

/** Where the edition sits in a checkout of the repository: apps/server/dist/modules/ → <repo>/ee/server/dist/index.js. */
const CHECKOUT_ENTRY = fileURLToPath(new URL('../../../../ee/server/dist/index.js', import.meta.url));

const isNotFound = (e: unknown, what: string) =>
  (e as { code?: string })?.code === 'ERR_MODULE_NOT_FOUND' && String((e as Error).message).includes(what);

/**
 * Loads the commercial edition if it is there, without the core ever importing it: the path is computed at run time, so the
 * AGPL build compiles, starts and passes its tests without ee/. Absent is normal (info). Present but unreadable is an error
 * the operator must see; the core still starts, without the modules.
 *
 *  - SHEEPTRACK_EE=off: do not load, even if present.
 *  - SHEEPTRACK_EE_DIR: explicit location (file or folder with dist/index.js). A wrong path here is a hard failure.
 *  - otherwise: `<repo>/ee/server` in a checkout, or the `@sheeptrack/ee-server` package installed next to the server (Docker image).
 */
export async function loadEdition(env: NodeJS.ProcessEnv = process.env, checkoutEntry = CHECKOUT_ENTRY): Promise<LoadedEdition> {
  const report: EditionReport[] = [];
  if (env.SHEEPTRACK_EE === 'off') {
    report.push({ level: 'log', message: 'Commercial edition disabled (SHEEPTRACK_EE=off): community edition' });
    return { edition: null, report };
  }

  const explicit = env.SHEEPTRACK_EE_DIR?.trim();
  let entry: string | null;
  if (explicit) {
    const base = isAbsolute(explicit) ? explicit : resolve(explicit);
    entry = /\.m?js$/.test(base) ? base : join(base, 'dist', 'index.js');
    if (!existsSync(entry)) throw new Error(`SHEEPTRACK_EE_DIR points to ${entry}, which does not exist`);
  } else if (existsSync(checkoutEntry)) {
    entry = checkoutEntry;
  } else {
    try { entry = fileURLToPath(import.meta.resolve('@sheeptrack/ee-server')); } catch { entry = null; }
  }
  if (!entry) {
    report.push({ level: 'log', message: 'Commercial edition not installed (checkout without ee/, or image built with WITH_EE=0): community edition, all core features, no premium module' });
    return { edition: null, report };
  }

  let mod: { edition?: Edition };
  try {
    mod = (await import(pathToFileURL(entry).href)) as { edition?: Edition };
  } catch (e) {
    if (explicit) throw e;
    // A package of the edition missing from the install is the common cause: say which one.
    const hint = isNotFound(e, 'Cannot find package') ? ' (a dependency is missing: reinstall the edition)' : '';
    report.push({ level: 'error', message: `Commercial edition found at ${entry} but it failed to load${hint}: ${(e as Error).message}. Starting without it` });
    return { edition: null, report };
  }
  const ed = mod.edition;
  if (!ed || !Array.isArray(ed.modules)) {
    report.push({ level: 'error', message: `Commercial edition at ${entry} does not export a valid \`edition\`. Starting without it` });
    return { edition: null, report };
  }
  if (ed.apiVersion !== SUPPORTED_API) {
    report.push({ level: 'error', message: `Commercial edition speaks API v${String(ed.apiVersion)}, this server supports v${SUPPORTED_API}: update one of them. Starting without it` });
    return { edition: null, report };
  }
  report.push({ level: 'log', message: `Commercial edition loaded from ${entry}: ${ed.provides?.join(', ') || `${ed.modules.length} module(s)`}` });
  return { edition: ed, report };
}
