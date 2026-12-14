// Reads a pnpm-lock.yaml for the image policy checks (src/*/image-policy.test.ts, scripts/coding-worker-image-policy.mjs).
// A pnpm 12 lockfile starts with a document that pins pnpm itself; the resolved packages are in the last one.
import { parseAllDocuments } from "yaml";

/** The package set of a pnpm-lock.yaml. */
export function parsePnpmLock(text) {
  const documents = parseAllDocuments(text);
  return documents[documents.length - 1].toJS();
}

/**
 * What the lockfile resolves for a direct dependency of the package it belongs to: its locked version (without
 * peer-dependency suffixes) and the registry integrity of that exact release. Undefined when it is not a direct
 * dependency.
 */
export function lockedDirectDependency(lock, name) {
  const entry = lock.importers?.["."]?.dependencies?.[name];
  if (!entry) return undefined;
  const version = String(entry.version).replace(/\(.*$/, "");
  return { version, integrity: lock.packages?.[`${name}@${version}`]?.resolution?.integrity };
}

/** Whether the lockfile resolves exactly `name@version` anywhere in its tree. */
export function locksPackage(lock, name, version) {
  return Object.hasOwn(lock.packages ?? {}, `${name}@${version}`);
}
