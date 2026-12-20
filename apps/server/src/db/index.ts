export {
  dumpDatabase,
  listTables,
  MIGRATION_TABLE,
  schemaSql,
  tableColumns,
  tableDigest,
  tableRows,
  type DatabaseDump,
  type TableDigest,
  type TableDump,
  type TableInfo,
} from './content.ts';
export {
  openDataDirectory,
  type DataDirectoryOptions,
  type DataDirectoryState,
  type WorkspaceState,
} from './data-directory.ts';
export {
  checkInvariants,
  INVARIANTS,
  type Invariant,
  type InvariantContext,
  type InvariantResult,
} from './invariants.ts';
export {
  applyMigrations,
  checkStoredState,
  migrationChecksum,
  migrationFileName,
  MigrationError,
  readStoredState,
  validateMigrationSet,
  type AppliedMigration,
  type MigrationErrorCode,
  type MigrationHooks,
  type MigrationPhase,
  type StatementInfo,
  type StoredState,
} from './migrate.ts';
export { type Db, INSTANCE_DB_FILE, openDatabase, removeSidecarFiles, WORKSPACE_DB_FILE } from './sqlite.ts';
export {
  listSnapshots,
  SNAPSHOTS_KEPT,
  UPDATE_LOG_FILE,
  upgradeDatabase,
  type FailedStep,
  type UpgradeOptions,
  type UpgradeResult,
} from './update.ts';
export { compareContent, declaredChanges, integrityProblems, verifyMigration, type VerificationResult } from './verify.ts';
