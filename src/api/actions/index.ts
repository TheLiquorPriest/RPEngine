// CORE §16.3 and API §14. The entry point for host, Studio, HTTP and MCP.
export { projectActionsForSeat, type Action } from "./registry";
export { buildActionCatalog, catalogRoute } from "./catalog";
export { active, verbs, invokeVerb } from "./blueprints";
export { protectEffort, type Scope } from "./actions";
