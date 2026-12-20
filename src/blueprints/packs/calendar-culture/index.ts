// CORE §9.1–9.2 #9, CR1.7 and UX §4. Cultural rules live over a reality's
// clock. Only configuration and ticks publish a new head projection.
import { arr, bool, int, num, obj, oneOf, opt } from "@earendil-works/pi-schema";
import { defineBlueprint, id, text, type BlueprintBundle } from "../../sdk/schema";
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
  offsetMinutes: opt(int()), dayStartMinutes: opt(int({ minimum: 0, maximum: 1439 })),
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
const binding = (target: string, path: string) => ({ componentId: "clockProjection", target, path });

export const calendarCultureBlueprint: BlueprintBundle = defineBlueprint({
  id: "calendar-culture", semver: "1.0.0", dependencies: [], title: "Calendar and customs",
  description: "Local dates, workdays, festivals and pay periods.",
  defaultGranularity: "narrative", defaultRuleBindingPolicy: "log_and_reconcile",
  guidanceFragments: [
    { fragmentId: "calendar-culture-actor", audiences: ["pov_actor"], loadCondition: "scene_entity_present",
      markdownPath: ".skills/blueprints/fragments/calendar-culture-actor.md" },
    { fragmentId: "calendar-culture-steward", audiences: ["gm_steward", "author_horizon", "workshop_architect"],
      loadCondition: "scene_entity_present", markdownPath: ".skills/blueprints/fragments/calendar-culture-steward.md" },
  ],
  components: [
    { componentId: "calendarSystem", schema: obj(rules) },
    { componentId: "clockProjection", schema: projection },
  ],
  relations: [], archetypes: [], guestSource: calendarSource,
  verbs: [
    { name: "configure_calendar", title: "Set the calendar", description: "Local calendar and payment rules.",
      audience: "gm_steward", approvalPolicy: "auto", handlerSource: "configureCalendar",
      inputSchema: obj({ entityId: text, ...rules }), outputSchema: projection,
      wordedReceiptTemplate: "Calendar set for {{output.localDate}}." },
    { name: "project_date", title: "Read the date", description: "Local date and sky at a given instant.",
      audience: "pov_actor", approvalPolicy: "auto", handlerSource: "projectDate",
      inputSchema: obj({ entityId: text, calendarEntityId: opt(text), clockMs: opt(num()) }), outputSchema: projection,
      wordedReceiptTemplate: "{{output.localDate}} · {{output.season}}" },
    { name: "advance_pay_period", title: "Settle pay periods", description: "Paydays after the start through the end.",
      audience: "gm_steward", approvalPolicy: "preview_before_commit", handlerSource: "advancePayPeriod",
      inputSchema: obj({ entityId: text, fromClockMs: num(), toClockMs: num() }),
      outputSchema: obj({ periodKeys: names, projection }), wordedReceiptTemplate: "Paydays through {{output.projection.localDate}}." },
  ],
  hooks: [{ hookId: "calendar_day", event: "onClockTick", scheduleId: "calendar_day",
    priority: 0, minGranularity: "narrative", handlerSource: "tickDay" }],
  viewSpecs: [
    { hostSlot: "world.atlas.lens", specId: "localCalendar", title: "Local calendar",
      audiences: ["pov_actor", "gm_steward", "author_horizon", "workshop_architect"],
      nodes: [
        { type: "CycleDial", label: "Moon", segments: 8, filled: 1, currentPhaseLabel: "Lunar cycle" },
        { type: "KeyValueList", entries: [
          { label: "Local date", value: "Unknown" }, { label: "Season", value: "Unknown" },
          { label: "Moon phase", value: "Unknown" }, { label: "Next payday", value: "Unknown" },
          { label: "Festivals today", value: "None" },
        ] },
        { type: "BadgeStrip", badges: [{ label: "Festival calendar", tooltip: "Celebrations follow the local day." }] },
      ],
      bindings: [binding("0.filled", "lunarMarks"), ...["localDate", "season", "lunarPhaseLabel", "nextPayday", "festivalDisplay"]
        .map((path, i) => binding("1.entries." + i + ".value", path))] },
    { hostSlot: "play.pov.folio", specId: "today", title: "Today", audiences: ["pov_actor"],
      nodes: [{ type: "KeyValueList", dense: true, entries: [
        { label: "Local date", value: "Unknown" }, { label: "Season", value: "Unknown" },
      ] }], bindings: [binding("0.entries.0.value", "localDate"), binding("0.entries.1.value", "season")] },
  ],
});
