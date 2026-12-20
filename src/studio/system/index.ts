// UX §§3.2, 9.1 and API §11. System and Workshop use the same scoped panels.
import "./system.css";
export { SystemPosture, systemSections, type SystemProps, type SystemSection } from "./SystemPosture";
export { createSystemClient, type StudioClient, type SectionProps, type Story } from "./controls";
export { ConnectionsSection } from "./ConnectionsSection";
export { IntegrationsMcpSection, type McpGrant } from "./IntegrationsMcpSection";
export { AgentsProfilesSection } from "./AgentsProfilesSection";
export { PromptStudioSection } from "./PromptStudioSection";
export { FilesSection } from "./FilesSection";
export { JobsSection, RulesSection } from "./JobsRulesSection";
export { SettingsSection, UsageSection, type Usage } from "./SettingsUsageSection";
export { StorageSection, RuntimeSection, type Resources } from "./StorageRuntimeSection";
