import { getServerHealthSync, type ServerHealth } from '../apiClient';

/** Settings Local Models Directory is on only when public health says so. Absent means off. */
export function localModelDirectoryEnabled(health: ServerHealth = getServerHealthSync()): boolean {
  return health.ok === true && health.localModelDirectory === true;
}
