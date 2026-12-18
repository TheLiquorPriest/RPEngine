// The app's public face (plan §4.4): what other areas use to bring their tables, add their routes,
// queue their writes and publish live events, and what the composition uses to run RPE. The
// switch's setter is not here: switching on anything that runs a command or calls out is the
// command line's alone (cli.ts, switches.ts).

export { appRoutes, BUILDS_PATH, DEFAULT_STOP_TIMEOUT_MS, lineLog, openApp, SESSION_PATH, STATUS_PATH, STORAGE_STATUS_PATH, UPDATE_PATH, type App, type Area, type AreaTables, type CloseAppOptions, type OpenAppOptions } from "./app";
export { appArea } from "./area";
export { gatherHooks, gatherSettings, type AssistantServices, type DoorFills, type Fills, type Hooks, type ViewHook } from "./hooks";
export { type AppFile, type BuildsStatus, type RestartState } from "./update";
export { type BackupMadeReply, type BackupOps, type BackupPlan, type BackupsListed, type BackupShown } from "./backups-route";
export { type ServiceLogAsk, type ServiceOps, type ServiceStanding } from "./service-routes";
export { Auth, AuthRefused, bearerOf, KEY_PREFIXES, NO_OWNER, type KeyKind, type MadeKey, type PageToken, type TokenMaker } from "./auth";
export {
  CONFIG_DEFAULTS,
  CONFIG_ENV,
  ConfigError,
  dataPaths,
  defaultDataFolder,
  GLOBAL_CONFIG_FILE,
  loadConfig,
  prepareDataFolder,
  type AppConfig,
  type DataPaths,
  type Env,
} from "./config";
export { connectionRoutes, connectionsService, MODELS_KEY, modelsPort, type ConnectionShown, type ConnectionsApi, type ConnectionsService, type ConnectionsShown, type ConnectionTested, type SaveConnection, type TagCheckStarted, type TagChecks } from "./connections";
export { EXTERNAL_PATH, EXTERNAL_SERVER_SIGNIN_CANCEL_PATH, EXTERNAL_SERVER_SIGNIN_FINISH_PATH, EXTERNAL_SERVER_SIGNIN_PATH, EXTERNAL_SIGNIN_CALLBACK_PATH, externalRoutes, type ExternalRoutesDeps, type ExternalShown } from "./external-routes";
export { type SettingsReply, type SettingsService, type SettingsWrite, type SettingView } from "./settings-routes";
export { openExistingRpePostgres, openRpePostgres, type OpenRpePostgresOptions, type PostgresHandle, type PostgresProgress, type PostgresStorageStatus, type RpePostgresRuntime } from "./postgres";
export { isPgClosedError, PgDb, PgTx, quotePgIdent, type PgParam, type PgParams, type PgQueryable, type PgTxOptions } from "../store/postgres";
export { closedErrorsOf, WriteQueue, WriteRefused, WritesClosed } from "./database";
export { IndexFile, INDEXES, type ColumnKind, type ColumnValue, type IndexDoc, type IndexHit, type IndexName, type TableDef, type TableRow } from "./index-file/index-file";
export { TaskFailed, TaskTimedOut, Workers } from "./workers/pool";
export { type GrepAsk, type GrepLines, grepLines } from "./workers/grep";
export type { TaskInput, TaskName, TaskOutput } from "./workers/tasks";
export { agentOperation, agentRef, callCache, carryProgressFields, effort, Following, hookEvent, jobRefusal, jobRow, jobView, layerLevel, limitHit, LIVE_ADDRESS_PREFIX, LIVE_JOBS, LIVE_KINDS, LIVE_PATH, LIVE_PROTOCOL, LIVE_TOKEN_ENDED, LIVE_USER, LiveHub, liveKind, liveWatchSummaryShape, partSpend, presetRef, promptNotice, replyError, requestPart, requestPartKind, ruleFiring, runScope, runViewShape, runWaitShape, scope, seatUnkept, sentItem, sessionAtWorkShape, taskGraphNodeShape, TOKEN_PROTOCOL_PREFIX, traceRecord, usage, usageCost, waitOnShape, waitViewShape, type AddressHolder, type AreaLiveKind, type LiveBatch, type LiveData, type LiveEvent, type LiveKind, type LiveKindDeclaration, type LivePublish, type LiveReader, type LiveSocketDeclaration } from "./live";
export { ANSWER_STATUS, ANSWERS_PATH } from "./answers";
export { migrate, MIGRATION_AREAS, MigrationError, Migrations, type Migration, type MigrationArea, type MigrationOutcome } from "./migrations";
export {
  METHODS,
  paramsOf,
  problemsOf,
  JOINED_STATUS,
  joinedAnswer,
  rawRoute,
  readQuery,
  route,
  ROUTE_GROUPS,
  RouteError,
  RouteTable,
  shape,
  shapeWords,
  takesChat,
  TURN_PARAM,
  type Access,
  type CallAuth,
  type CallCredential,
  type AnyShape,
  type Declared,
  type DeclaredCall,
  type DeclaredRawRoute,
  type DeclaredRoute,
  type Exactly,
  type Fields,
  type FieldShape,
  type FormProblem,
  type Holds,
  type Infer,
  type JoinedAnswer,
  type Mutually,
  type Method,
  type PageSizes,
  type Paging,
  type ParamNames,
  type PathParams,
  type QueryFields,
  type QueryShape,
  type RawCall,
  type Route,
  type RouteBody,
  type RouteDeclaration,
  type RouteGroup,
  type RouteInfo,
  type RouteReply,
  type UserFor,
} from "./routes";
export { SecretsFile } from "./secrets";
export { stateView } from "./tunnel";
export type { RunningServer } from "./server";
export { switchDigest, Switches, type SwitchEntry, type SwitchState } from "./switches";
