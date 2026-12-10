import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SRC_DIR = path.join(ROOT_DIR, 'src');
const TEST_ENV_URL = pathToFileURL(path.join(ROOT_DIR, 'tests', 'sync', 'test_env.ts')).href;

const VIRTUAL_ENV_TARGETS = new Set([
	'@/core/db/app_database',
	'@/core/supabase/supabase_client'
]);

function resolveTsFile(candidatePath) {
	const extensions = ['', '.ts', '.tsx', '.mts', '.js', '.mjs'];
	for (const ext of extensions) {
		const full = candidatePath + ext;
		if (existsSync(full) && statSync(full).isFile()) {
			return pathToFileURL(full).href;
		}
	}
	for (const indexFile of ['index.ts', 'index.tsx', 'index.js']) {
		const full = path.join(candidatePath, indexFile);
		if (existsSync(full) && statSync(full).isFile()) {
			return pathToFileURL(full).href;
		}
	}
	return null;
}

export async function resolve(specifier, context, nextResolve) {
	if (VIRTUAL_ENV_TARGETS.has(specifier)) {
		return { url: TEST_ENV_URL, shortCircuit: true };
	}

	if (context.parentURL && context.parentURL.startsWith('file:')) {
		const parentPath = fileURLToPath(context.parentURL);
		const normalizedAppDb = path.join(SRC_DIR, 'core', 'db', 'app_database.ts');
		const normalizedSb = path.join(SRC_DIR, 'core', 'supabase', 'supabase_client.ts');

		if (specifier.startsWith('@/')) {
			const target = path.join(SRC_DIR, specifier.slice(2));
			const resolved = resolveTsFile(target);
			if (resolved) {
				if (
					resolved === pathToFileURL(normalizedAppDb).href ||
					resolved === pathToFileURL(normalizedSb).href
				) {
					return { url: TEST_ENV_URL, shortCircuit: true };
				}
				return { url: resolved, shortCircuit: true };
			}
		}

		if (specifier.startsWith('./') || specifier.startsWith('../')) {
			const target = path.resolve(path.dirname(parentPath), specifier);
			const resolved = resolveTsFile(target);
			if (resolved) {
				if (
					resolved === pathToFileURL(normalizedAppDb).href ||
					resolved === pathToFileURL(normalizedSb).href
				) {
					return { url: TEST_ENV_URL, shortCircuit: true };
				}
				return { url: resolved, shortCircuit: true };
			}
		}
	}

	return nextResolve(specifier, context);
}
