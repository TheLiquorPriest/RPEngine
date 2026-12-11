// The MCP server's setting in RPE's registry (`src/shared/mcp-settings.ts`): declared at the
// global level of `RPE-global.yml`, shown on the Settings page under "Server and service", and
// read by the `lumirpengine` CLI and MCP server.

import { MCP_ANSWER_CHARS_SETTING } from "../shared/mcp-settings";
import type { Setting } from "./setting-list";

/** Settings declared for the `lumirpengine` MCP server and command line. */
export const MCP_SERVER_SETTINGS: readonly Setting[] = [{ ...MCP_ANSWER_CHARS_SETTING, levels: [...MCP_ANSWER_CHARS_SETTING.levels], advice: [...MCP_ANSWER_CHARS_SETTING.advice] }];
