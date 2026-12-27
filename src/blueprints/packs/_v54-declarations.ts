// CORE §16.4 and UX §14.1. Pack-owned declarations for the host's indexed
// projections, clock events and authority checks. These contain no guest code.
import type { OfficeAuthorityGrant } from "./v53-domain";

export interface PackStudioBindings {
  readonly quickDockTile?: {
    readonly workspaceAppId?: string;
    readonly title: string;
    readonly coreRoute?: string;
    readonly summarySlot?: string;
    readonly alertSlot?: string;
    readonly order: number;
  };
  readonly workspaceTitleOverride?: {
    readonly targetWorkspaceAppId: string;
    readonly title: string;
    readonly priority: number;
  };
  readonly entityInspectorTargets?: readonly {
    readonly entityKind: "collective" | "place" | "item" | "vehicle" | "person";
    readonly workspaceAppId: string;
    readonly targetSpecId: string;
    readonly priority?: number;
    readonly label?: string;
  }[];
  readonly conservationSlotActions?: readonly {
    readonly slotKind?: string;
    readonly label: string;
    readonly verb: string;
    readonly argKey?: string;
    readonly recordTableId?: string;
    readonly icon?: string;
  }[];
  readonly sceneHeaderSlots?: {
    readonly storyDate?: { readonly label?: string; readonly timeLabel?: string; readonly tableId?: string; readonly projectorSlot?: string };
    readonly weather?: { readonly label?: string; readonly projectorSlot?: string };
  };
}

export interface PackV54AuthorityProvider {
  readonly officeTableId: string;
  readonly holderField: string;
  readonly collectiveField: string;
  readonly grantsField: string;
  readonly validUntilField?: string;
  readonly activeStatuses: readonly string[];
  readonly relationType: "holds_office_in";
  readonly relationIdPrefix: string;
}

export interface PackV54ClockBoundaryDriver {
  readonly calendarTableId: string;
  readonly localStatusKey: string;
  readonly configField: string;
  readonly scheduleId: string;
  readonly participantListFields: readonly string[];
  readonly periodKind: "calendar_day";
}

export interface PackV54PeriodSchedule {
  readonly scheduleId: string;
  readonly event: "onClockTick" | "onPeriodTick";
  readonly cadence: "daily" | "hourly" | "payday_1_15" | "scheduled_timestamps" | "interval_elapsed";
  readonly minGranularity?: "narrative" | "detailed" | "simulation";
  readonly sourceTableId: string;
  readonly activeStatuses?: readonly string[];
  readonly excludedStatuses?: readonly string[];
  readonly entitySelector: "place" | "owner" | "target" | "all_active_owners";
  readonly startAtField?: string;
  readonly endAtField?: string;
  readonly timestampArrayField?: string;
  readonly expiryField?: string;
  readonly participantClosure?: { readonly linkFields: readonly string[]; readonly targetTableId: string; readonly parentFilterValue?: string };
  readonly stoppingHingeVerb?: string;
}

export interface PackV54ActorBriefProjector {
  readonly slot: "spendable_cash" | "card_alert" | "vehicle" | "weather" | "unread_comms" | "conditions" | "urgent_vows" | "offices" | "story_date" | "custom_pressure";
  readonly customSlotKey?: string;
  readonly label?: string;
  readonly tableId: string;
  readonly matchMode: "owner" | "target" | "place" | "field_equals_actor" | "global_active";
  readonly matchField?: string;
  readonly includeStatuses?: readonly string[];
  readonly excludeStatuses?: readonly string[];
  readonly textFields?: readonly string[];
  readonly countField?: string;
  readonly currencyFields?: readonly string[];
  readonly vehicleFields?: readonly string[];
}

export interface PackV54CompetenceContributor {
  readonly tableId: string;
  readonly mode: "ranked_skills_map" | "trait_row" | "office_authority" | "condition_limitation";
  readonly activeStatusKey?: string;
  readonly validUntilField?: string;
  readonly skillsField?: string;
  readonly idField?: string;
  readonly titleField?: string;
  readonly summaryField?: string;
}

export interface PackV54PromiseBinding {
  readonly promiseKinds: readonly string[];
  readonly tableId: string;
  readonly hookId?: string;
  readonly linkField?: string;
}

export interface PackV54ArtifactArchetypeBinding {
  readonly archetypes: readonly string[];
  readonly deliveryMode: "advisory_hook" | "message_copy_fallback";
  readonly fallbackTableId?: string;
  readonly threadTableId?: string;
}

export interface PackV54Declarations {
  readonly authorityProvider?: PackV54AuthorityProvider;
  readonly clockBoundaryDriver?: PackV54ClockBoundaryDriver;
  readonly periodSchedules?: readonly PackV54PeriodSchedule[];
  readonly actorBriefProjectors?: readonly PackV54ActorBriefProjector[];
  readonly competenceContributors?: readonly PackV54CompetenceContributor[];
  readonly promiseBindings?: readonly PackV54PromiseBinding[];
  readonly artifactArchetypeBindings?: readonly PackV54ArtifactArchetypeBinding[];
  readonly studioBindings?: PackStudioBindings;
}

export interface VerbAuthorityTargetResolver {
  readonly arg: string;
  readonly blueprintId?: string;
  readonly tableId?: string;
  readonly lookupMode?: "record_id" | "actor_pair" | "actor_key_match" | "actor_modifier";
  readonly backingTableId?: string;
  readonly alternateGrants?: readonly OfficeAuthorityGrant[];
}
