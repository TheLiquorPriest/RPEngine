// CORE §9.1–9.3 #8, CR1.7 and UX §4. Cultural rules live over a reality's
// clock. Only configuration and ticks publish a new head projection.
import { arr, bool, int, num, obj, oneOf, opt } from "@earendil-works/pi-schema";
import { defineBlueprint, defineBlueprintTable, id, text, type BlueprintBundle } from "../../sdk/schema";
import { companion, details, fieldsFor, kernelReads, ownerRef, pageSource, parentRef, place, placeRef, rules as pack,
  steward, timeline, verb } from "../sheets/authoring";
import { entity, link } from "../economy-core/authoring";
import { povVerb, type PackV53Meta } from "../v53-domain";
import { calendarSource } from "./projection";

const positive = int({ minimum: 1 });
const index = int({ minimum: 0 });
const names = arr(text, { uniqueItems: true });
const festival = obj({ name: text, month: positive, day: positive, holiday: opt(bool()) });
const cycle = obj({ name: text, periodDays: num({ exclusiveMinimum: 0 }), anchorClockMs: num() });
const rules = {
  kind: oneOf(["gregorian", "custom"]),
  eras: opt(arr(obj({ name: text, startYear: int() }), { minItems: 1 })),
  months: opt(arr(obj({ name: text, days: positive, season: text }), { minItems: 1 })),
  epochYear: opt(int()), epochClockMs: opt(num()), epochWeekday: opt(index),
  weekLength: opt(positive), weekdays: opt(names), workweekDays: opt(arr(index, { uniqueItems: true })),
  offsetMinutes: opt(int()), daylightSaving: opt(arr(obj({ fromClockMs: int(), toClockMs: int(), offsetMinutes: int() }))),
  dayStartMinutes: opt(int({ minimum: 0, maximum: 1439 })),
  lunarCycleDays: opt(num({ exclusiveMinimum: 0 })), lunarAnchorClockMs: opt(num()),
  astronomicalCycles: opt(arr(cycle)), festivals: opt(arr(festival)),
  payCycle: opt(oneOf(["1st_and_15th", "custom"])), payDays: opt(arr(positive, { uniqueItems: true, minItems: 1 })),
  payAdjustment: opt(oneOf(["none", "next_workday", "previous_workday"])), scheduleId: opt(id),
  paydayEntityIds: opt(names), observerEntityIds: opt(names),
};
const projection = obj({
  clockMs: num(), era: text, year: int(), eraYear: int(), month: positive, monthName: text, day: positive,
  weekday: text, weekdayIndex: index, season: text, localDate: text, dateKey: text, workingDay: bool(),
  lunarPhaseIndex: index, lunarPhaseLabel: text, lunarMarks: positive,
  cycles: arr(obj({ name: text, fraction: num({ minimum: 0, maximum: 1 }) })),
  activeFestivals: names, festivalDisplay: text, payPeriodKey: text, nextPayday: text, nextPeriodKey: text,
});
const privacy = { hidden: opt(bool()), lens: opt(oneOf(["legal_omniscient","presumed_self"])) };
const publicationFields = { visibility: opt(oneOf(["public","private"])), public: opt(bool()) };
const common = { placeId: text, name: text };
const observance = { ...common, kind: oneOf(["fixed","nth_weekday","easter","relative"]), month: opt(positive),
  day: opt(positive), nth: opt(int()), weekday: opt(index), relativeTo: opt(text), offsetDays: opt(int()), holiday: opt(bool()) };
const event = { ...common, kind: oneOf(["timeDue","standingRun"]), ownerEntityId: opt(text), description: opt(text) };
const calendar = obj({ ...common, ...privacy, ownerEntityId: text, status: oneOf(["local","observed"]), date: projection,
  config: opt(obj(rules)), cycleSummary: text, localTime: text });
const norm = obj({ ...common, calendarId: text, workweek: text, payCycle: text, offsetMinutes: int(), status: text });
const scheduled = obj({ ...event, ...privacy, calendarId: text, eventId: text, dueClockMs: int(), title: text, body: text,
  status: oneOf(["scheduled","due","settled"]) });
const configure = verb("configureCalendar","Set local calendar","Set the local date, sky, workweek and paydays.","gm_steward",
  obj({ placeId: text, name: opt(text), ...rules }),projection,"configureCalendar");
const observe = verb("addObservance","Add an observance","Set a festival or a nonworking day.","gm_steward",
  obj(observance),obj({ ...observance, ...privacy, ...publicationFields, calendarId: text }),"addObservance");
const schedule = verb("scheduleEvent","Schedule an event","Flag a decision or run a scheduled action when it falls due.","gm_steward",
  obj({ ...event, dueClockMs: opt(int()), hoursFromNow: opt(num({ minimum: 0 })) }),scheduled,"scheduleEvent");
const advance = verb("advanceCalendarDate","Advance the calendar","Post due events and pay periods through the chosen date.","gm_steward",
  obj({ placeId: text, toClockMs: opt(int()), days: opt(positive) }),
  obj({ periodKeys: names, projection, settled: index }),"advanceCalendarDate");
const dateBindings = { "Local date": "local.date.localDate", Time: "local.localTime", Season: "local.date.season",
  "Moon phase": "local.date.lunarPhaseLabel", "Next payday": "local.date.nextPayday", "Festivals today": "local.date.festivalDisplay",
  "CycleDial.filled": "local.date.lunarMarks", "CycleDial.currentPhaseLabel": "local.date.lunarPhaseLabel",
  "Other cycles": "local.cycleSummary" };
const dateNodes = () => [
  { type: "CycleDial" as const, label: "Moon", segments: 8, filled: 0, currentPhaseLabel: "No sky observed" },
  details("Local date","Time","Season","Moon phase","Other cycles","Festivals today","Next payday"),
];
const local = { tableId: "calendars", filters: { statusKey: "local" }, sortBy: "sortText" } as const;
const parent = [placeRef,parentRef("calendarId","calendars")];
const indexMap = { placeId: "placeId", statusKey: "status", sortText: "name", parentRecordId: "calendarId" };
const fluencyLevel = oneOf(["native","fluent","conversational","broken","unintelligible"]);
const language = obj({actorEntityId:text,languageId:text,languageName:text,fluencyLevel,literate:bool(),dialectNotes:opt(text)});
const category = oneOf(["etiquette","honorific","taboo","dress_code","faith","idiom"]);
const custom = {normId:text,placeId:text,collectiveEntityId:opt(text),category,title:text,guidanceText:text,publicVisibility:bool()};
const normEntry = obj({...custom,...privacy,...publicationFields,publication:opt(oneOf(["public","private"]))});

export const calendarCultureV53Meta: PackV53Meta = {
  workspaceAppId: "caseboard-vows-calendar", suiteId: "spatial_world",
  verbAuthority: {
    schedule_appointment_or_reminder: { authorityTargets: [{ arg: "actorId" }] },
    check_local_etiquette: { readOnlyInspection: true },
    check_language_fluency: { readOnlyInspection: true },
    project_date: { readOnlyInspection: true, authorityTargets: [{ arg: "entityId" }] },
  },
  epistemicLenses: ["personal", "presumed_self", "comprehension", "public_territory"], povAuthorityGrants: [],
  hostEngines: ["WorkspaceShell", "ClockAndTrackGrid"],
  artifactContracts: [],
  mapOverlayProjections: [],
  pressureEmitters: [
    {emitterId:"appointment_due",tableId:"scheduled_events",lens:"presumed_self",templateKey:"upcoming_appointment",
      actorField:"ownerEntityId",fields:["title","dueClockMs","status"],requires:{hidden:false,lens:"presumed_self"}},
  ],
};
export { calendarCultureV53Meta as v53Meta };

export const calendarCultureBlueprint: BlueprintBundle = defineBlueprint({
  ...pack("calendar-culture","Calendar and customs","Local dates, workdays, festivals and pay periods."),
  semver: "2.1.0", defaultGranularity: "narrative", guestSource: kernelReads + pageSource + calendarSource,
  evolveState: "evolveCalendar",
  components: [{ componentId: "calendarSystem", schema: obj(rules) }, { componentId: "clockProjection", schema: projection }],
  salienceEmitters:[{emitterId:"appointment_due",maxSlotsPerActor:2}],
  tables: [
    defineBlueprintTable({tableId:"language_fluency",schema:language,uniqueBy:["actorEntityId","languageId"],
      indexMap:{ownerEntityId:"actorEntityId",parentRecordId:"languageId",statusKey:"fluencyLevel",sortText:"languageName"},
      refs:[entity("actorEntityId","cascade")]}),
    defineBlueprintTable({tableId:"cultural_norm_entries",schema:normEntry,uniqueBy:"normId",audiences:["pov_actor","gm_steward"],
      indexMap:{placeId:"placeId",ownerEntityId:"collectiveEntityId",sortText:"title",parentRecordId:"category",statusKey:"publication"},
      refs:[placeRef,entity("collectiveEntityId")]}),
    defineBlueprintTable({ tableId: "calendars", schema: calendar, refs: [placeRef,ownerRef], audiences: ["pov_actor","gm_steward"],
      indexMap: { placeId: "placeId", ownerEntityId: "ownerEntityId", statusKey: "status", sortText: "name", sortNum: "date.clockMs" },
      uniqueBy: ["ownerEntityId","status"], omnibarIndex: { label: "name", subtitle: "date.localDate" } }),
    defineBlueprintTable({ tableId: "observances", schema: observe.outputSchema, refs: parent, audiences: ["pov_actor","gm_steward"],
      indexMap: { ...indexMap, statusKey: "kind" }, uniqueBy: ["calendarId","name"], omnibarIndex: { label: "name" } }),
    defineBlueprintTable({ tableId: "cultural_norms", schema: norm, refs: parent, audiences: steward,
      indexMap, uniqueBy: "calendarId", omnibarIndex: { label: "name", subtitle: "workweek" } }),
    defineBlueprintTable({ tableId: "scheduled_events", schema: scheduled, refs: [...parent,ownerRef], audiences: ["pov_actor","gm_steward"],
      indexMap: { ...indexMap, ownerEntityId: "ownerEntityId", sortNum: "dueClockMs", numB: "dueClockMs" },
      uniqueBy: ["calendarId","name","dueClockMs"], omnibarIndex: { label: "title", subtitle: "body" } }),
  ],
  verbs: [configure,observe,schedule,advance,
    verb("recordLanguageFluency","Record language skills","Record speech and literacy separately.",
      "gm_steward",language,language,"recordLanguageFluency"),
    verb("recordCulturalNorm","Record a custom","Set the local practice and whether it is widely known.",
      "gm_steward",obj(custom),normEntry,"recordCulturalNorm"),
    povVerb("schedule_appointment_or_reminder","Schedule a reminder","Add a personal appointment or reminder to your calendar.",
      {name:text,description:opt(text),dueClockMs:int()},scheduled),
    povVerb("check_local_etiquette","Check local customs","Read public customs where you are.",
      {category:opt(category),cursor:opt(text),q:opt(text)},
      obj({entries:arr(obj({category,title:text,guidanceText:text})),nextCursor:link})),
    povVerb("check_language_fluency","Check understanding","Check what you can understand in speech or writing.",
      {languageId:text,medium:oneOf(["spoken","written"])},
      obj({fluencyLevel,literate:bool(),canComprehend:bool(),comprehension:oneOf(["full","partial","none"])})),
    verb("project_date","Read the date","Read the local date and sky.",
    "pov_actor",obj({ entityId: text }),projection,"projectDate")],
  hooks: [{ hookId: "calendar_day", event: "onPeriodTick", scheduleId: "calendar_day", priority: 0,
    minGranularity: "narrative", handlerSource: "advanceCalendarDate" }],
  viewSpecs: [
    { ...companion, hostSlot: "world.systems.workspace", specId: "calendar", title: "Calendar and customs", audiences: steward,
      workspace: { archetype: "timeline", query: "events", detailQuery: "selected" },
      queries: { local, events: { tableId: "scheduled_events", sortBy: "sortNum", limit: 20 },
        selected: { tableId: "scheduled_events", filters: { recordId: "$selectedId" } },
        customs: { tableId: "cultural_norms", sortBy: "sortText" } },
      $bind: { ...dateBindings, Workweek: "customs.workweek", "Pay cycle": "customs.payCycle", "Selected event": "selected.body" },
      nodes: [...dateNodes(),details("Workweek","Pay cycle"),timeline("No events","Schedule a gathering or a recurring duty."),
        details("Selected event"),
        fieldsFor(configure,[place(),{ key: "name", kind: "text", label: "Calendar name" },
          { key: "kind", kind: "entity", label: "Calendar", options: [{ id: "gregorian", label: "Gregorian" },
            { id: "custom", label: "Existing custom calendar" }], required: true },
          { key: "offsetMinutes", kind: "number", label: "Local offset in minutes", step: 1 },
          { key: "observerEntityIds", kind: "entity_query", label: "Observers", entityKinds: ["person"], allowMultiple: true }]),
        fieldsFor(observe,[place(),{ key: "name", kind: "text", label: "Name", required: true },
          { key: "kind", kind: "entity", label: "Rule", required: true, options: [{ id: "fixed", label: "Fixed date" },
            { id: "nth_weekday", label: "Weekday of the month" },{ id: "easter", label: "Easter" },{ id: "relative", label: "From another holiday" }] },
          ...["Month","Day","Weekday","Nth"].map(label=>({ key: label.toLowerCase(), kind: "number" as const, label, step: 1 })),
          { key: "relativeTo", kind: "text", label: "Other holiday name" },
          { key: "offsetDays", kind: "number", label: "Days before or after", step: 1 }, { key: "holiday", kind: "toggle", label: "Day off" }]),
        fieldsFor(schedule,[place(),{ key: "name", kind: "text", label: "Event name", required: true },
          { key: "kind", kind: "entity", label: "When due", required: true, options: [{ id: "timeDue", label: "Request a decision" },
            { id: "standingRun", label: "Run a standing action" }] },
          { key: "ownerEntityId", kind: "entity_query", entityKinds: ["person"], label: "Character" },
          { key: "description", kind: "text", label: "Details" },
          { key: "hoursFromNow", kind: "number", label: "Hours from now", min: 0, required: true }]),
        fieldsFor(advance,[place(),{ key: "days", kind: "number", label: "Days to advance", min: 1, step: 1 }])] },
    { ...companion, hostSlot: "world.atlas.lens", specId: "localCalendar", title: "Local calendars", audiences: steward,
      queries: { local }, $bind: { ...dateBindings, title: "local.name", body: "local.date.localDate" },
      nodes: [...dateNodes(),timeline("No local calendars","Set a calendar for a place.")] },
    { ...companion, hostSlot: "world.systems.workspace", audiences: ["gm_steward", "pov_actor"],
      specId: "observedCalendar", title: "Calendar and customs",
      workspace: { archetype: "timeline", query: "local" },
      queries: { local: { tableId: "calendars", filters: { statusKey: "observed" }, sortBy: "sortText" } },
      $bind: { ...dateBindings, title: "local.name", body: "local.date.localDate" },
      nodes: [...dateNodes(),timeline("No dates yet","Local dates appear here as you learn them.")] },
    { ...companion, hostSlot: "play.pov.folio", specId: "today", title: "Today", audiences: ["pov_actor"],
      queries: { local: { tableId: "calendars", filters: { ownerEntityId: "$selectedId", statusKey: "observed" } } },
      $bind: dateBindings, nodes: dateNodes() },
  ],
});
