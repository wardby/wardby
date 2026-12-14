export interface PnpmLock {
  importers?: Record<string, { dependencies?: Record<string, { specifier: string; version: string }> }>;
  packages?: Record<string, { resolution?: { integrity?: string } }>;
}
export function parsePnpmLock(text: string): PnpmLock;
export function lockedDirectDependency(
  lock: PnpmLock,
  name: string,
): { version: string; integrity: string | undefined } | undefined;
export function locksPackage(lock: PnpmLock, name: string, version: string): boolean;
