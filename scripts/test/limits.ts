// PM §3 and CORE §§1–2, 8–9. Keep single-process latency checks strict.
// In a multi-worker run wall time also includes scheduling other test files.
export const testLimitMs = Math.max(30_000, Number(process.env.RPE_TEST_LIMIT_MS) || 30_000);
export const latencyLimit = (ms: number) => process.env.RPE_TEST_PARALLEL === "1" ? ms * 4 : ms;

// Reserve capacity for each file's actors, database work and browser subprocesses.
export const suiteWorkers = (cores: number) => Math.max(1, Math.floor(cores / 3));
