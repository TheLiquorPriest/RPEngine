# Changelog

What each published build of RPE added, changed and mended, newest first, in the terms of someone who plays with it. A build's number is `A.B.C.D.aa`: series, release, build and patch. Each entry names the build of the harness (RPH) it carries, and what to know before you press Update.

## 4.1.1.11.00 "Largo" (alpha), 28 Dec 2026

Paired with RPH `2.1.1.17.00` "Oatbarton" and `pi-multiplex` `1.0.0`.

Before you press Update: `4.1.1.11.00` keeps your database schema, saved prose, worlds, and agent effort settings untouched with no migration pause required. On startup it adds a fast World Book lookup index and normalizes existing characters cleanly to binary gender (**Male** or **Female**).

### Added

- **Test Preview Across World, Cast, World Book, Guidance & Blueprint Actions:** Every non-turn stewardship action and Blueprint verb can now run as a safe **Test Preview** across Studio and **External Tools (MCP)** without modifying your branch, queuing approval requests, or triggering notifications—showing the real before-and-after impact before you commit.
- **Simulation & Readiness Previews:** Added six zero-turn simulation and readiness previews—**Preview time skip**, hypothetical **Waking Context Preview**, **Company seat context preview** (`Author`, `GM`, `Co-GM`, `Stage Director`, `Narrator`, `Keeper`, `Clerk`), **Room sensory reach preview** (including unmapped rooms), **Artifact delivery preview**, **Episode strike preview**, and **Turn pre-flight check**—grouped cleanly under **Simulation & Readiness Previews** in **Capabilities**.
- **Preserve Post-Turn World Edits on Delete Turn & Replay Afresh:** Deleting a turn or running **Replay Afresh** now detects world, cast, and World Book edits made after that turn and checks **Keep world & World Book edits made after Turn N** by default—rewinding the turn's prose, memories, exhibits, and standing character transcripts while preserving your later world curation, with one-click **Undo**.
- **Agent Configuration File Stewardship (With Effort Protection):** External tools (**MCP**) and the built-in **Assistant** can now inspect, edit, and reset role and tool configuration files with one-click **Undo** while strictly keeping all agent effort and thinking-level settings locked and untouched.

### Changed

- **Strictly Binary Character Gender (`Male` | `Female`):** Replaced open-input pronoun fields and gender-neutral defaults across **Create Your Character**, **Create Person or Item**, **My Persona**, **Character Settings**, **Cast Mind Dossiers**, starter worlds, and story macros with a clean two-option **Gender** selector (**Male** | **Female**) and automatic startup normalization for existing worlds.
- **Faster Waking Context & World Book Previews:** Indexed World Book receipt lookups, bounded article revision scans, and streamlined belief and Blueprint witness queries so **Waking Context Preview** stays fast (`< 50 ms`) even on large multi-revision World Books and casts with hundreds of beliefs, paired with a compact collapsible **Activated & filtered context** breakdown on the dossier.
- **Expanded Character Identity Budgets & Active-Plan Curation:** Raised the character core-identity prose budget to `64 KiB` (counting relationship graphs separately), normalized legacy relationship and working-slot entries on read, and added active-plan curation for non-player characters with clear validation messages and human player-character agency protection.

### Mended

- **Multi-Party & Officer Contract Signing:** Designated officers and counterparties can now sign and countersign zero-value and multi-party contracts cleanly without false authority rejections.
- **Veil DOWN `My Persona` Access & Responsive Polish:** Players and owners in **Veil DOWN** can now view and update their active character's **My Persona** (including **Gender**) directly from **Story Folio** without lifting the Veil, and verified zero horizontal scrolling, `44×44` touch targets, and crisp contrast across desktop (`1280×800`), phone (`440×956` and `356×800`), Light and Dark themes, and `200%` text zoom.

## 4.1.1.10.00 "Jago" (alpha), 27 Dec 2026

Paired with RPH `2.1.1.17.00` "Oatbarton" and `pi-multiplex` `1.0.0`.

Before you press Update: `4.1.1.10.00` automatically saves a verified pre-upgrade backup before upgrading your worlds and moving former ensemble cast members onto the decoupled **Supporting** tier—preserving their existing group tags and quick-reply preferences while keeping your saved prose, worlds, and agent effort settings untouched.

### Added

- **Persistent Supporting Cast, Live Settling & Off-Screen Simulations:** **Supporting** characters now run on their own persistent mind and session by default alongside **Principals**, with a separate optional **Ensemble Group** tag and an opt-in **Allow fast direct replies (Line)** checkbox (off by default). When a beat portrays an on-stage character through a group or direct authorial line, **Play**'s live turn sheet marks them calmly with **Ensemble** or **Direct** while **Stage → Live** tracks **Character Settling** (with one-click **Retry**) and post-release **Off-Screen Simulations** (with live **Follow Live** conversation streaming and **Stop**), keeping **Play** under **Veil DOWN** calm and spoiler-safe. Pre-lock beat outlines also let Showrunners switch each character between **Own Agent**, **Ensemble**, and **Direct** before resuming.
- **Promise Ledger & Multi-Month Time-Skip Preview:** Manage story promises, upcoming obligations, and off-screen beats in **Stage → GM Desk & Triage → Promise Ledger** with **Open / Fulfilled / Superseded / Dropped** filters, horizon badges (**Turn · Short · Medium · Long**), formatted story due dates, and one-click **+ Add Promise**, **Resolve**, and **Drop** actions. Skipping across multiple periods in **Play** now opens **Skip · Test Preview** first—summarizing the requested span, crossed scheduled cycles, and any early stopping hinge—with explicit **Run to First Stop** (or **Advance Time**) and **Cancel** controls so time never jumps silently past a major event.
- **Multi-Reality Switcher, Paused Clocks & Cross-Reality Continuity:** Standard single-reality stories stay uncluttered with zero extra header controls; worlds with multiple realities display a compact reality selector in the top bar (paired with a calm **Clock paused** badge whenever a reality's clock is stopped) opening the **Realities** drawer to switch realities, inspect cross-reality portals, and create, pause, or advance realities in **Showrunner**. Characters now recall their own memories across realities and display formatted **Lived Time** on their dossier (with Showrunner **Edit lived time** calibration in years, days, and hours).
- **Custom World System Integration, Full Mind Editors & Steward Organization/Schedule Drawers:** Custom world systems authored in **Workshop → Blueprint Forge** now plug directly into **Play → My World**, the **World** rail, quick entity inspectors, **Belongings**, and the scene strip with live integration previews—matching built-in world systems seamlessly. Under **Showrunner**, a character's **Right Now** tab replaces read-only summaries with full inline editors for all six core-self pillars, asymmetric **Standing & Relationships**, **Capabilities & Limits** (keeping office powers clearly labeled **From Office**), and all twelve **Active Mind** slots. **Organizations, Governance & People** adds **+ Organization** / **Edit organization** drawers, and scheduled payments and office directives now support optional start and end story-date windows.
- **Native Antigravity Headless Sign-In, Model Discovery, Quota & Fallback (RPH `2.1.1.17.00` "Oatbarton"):** **System → Connections** now supports headless and browser sign-in directly on local or remote servers (**Sign in (Headless / Browser)** with an isolated profile per connection), full **Model discovery** across all account models and effort levels (usable across **Workshop → Role Roster** and live **Hot-Swap**), **Fallback Connection** pairing, configurable **Max concurrent prompts**, and on-demand **Check Quota**.

### Changed

- **Unified Capability Catalog & Assistant Undo Parity:** **Workshop → Role Roster**, **System → External Tools (MCP)**, and the built-in **Assistant** now draw from one shared catalog of world and Blueprint actions, grouped in plain language with technical details collapsed. Approved **Assistant** edits now show the same **Before / After** comparison and one-click **Undo** receipt as external tools, and **Assistant** stays clearly labeled in the top bar on laptops and desktops (`>= 1024px`) with a direct header button on tablets and phones.
- **Stricter First-Person Character Boundaries & Equitable Settlement:** Refined character simulation and settlement guidance so characters act strictly from what they personally witnessed across live scenes, post-beat settling, and off-screen runs without leaking backstage notes or another character's private knowledge.

### Mended

- **Steward Character Access, Organization Charters & Story-Date Inputs:** Fixed stewards being blocked from editing non-player characters whose understudy setting allowed private guidance, fixed charter creation on organizations without prior entity edits, added optional **Authorized signers** on scheduled payments for organization, trust, and multi-signature accounts, and fixed date-and-time pickers across scheduled payments, office directives, reminders, upkeep, commitments, endeavors, and recovery checks so editing partial dates never fails validation.
- **World Book Ranking, Legacy Payroll Upgrades & Responsive Reflow:** Improved World Book keyword tie-breaking so major characters and organizations surface ahead of minor references, backfilled partial legacy payroll records cleanly during upgrades, and verified zero horizontal scrolling, `44×44` touch targets, and crisp contrast across desktop (`1280×800`), tablet (`768×1024`), phone (`440×956` and `356×800`), Light and Dark themes, and `200%` text zoom.

## 4.1.1.9.00 "Isengrim" (alpha), 26 Dec 2026

Paired with RPH `2.1.1.16.00` "Long Cleeve" and `pi-multiplex` `1.0.0`.

Before you press Update: `4.1.1.9.00` keeps your existing database schema, saved prose, worlds, and agent effort settings untouched with no migration pause required. Existing installations with a cached local PostgreSQL folder will automatically activate vector search on startup.

### Added

- **Steward Direct Writes, In-Place Client Editing & Batch Approval for External Tools (MCP):** In **System → External Tools (MCP)**, you can now grant steward roles (**Assistant**, **Workshop Architect**, **GM**, **Co-GM**, **Author**, **Clerk**) **Allow Direct Writes** (highlighted with an amber badge and inline protection note; never available for character seats) so connected tools apply changes immediately with full **Undo** receipts while agent effort settings and your player character's private mind stay protected. Click **Edit** on any connected client to update its name, role, or write policy in place without replacing or disconnecting its token, and use checkboxes plus **Select all on page** and **Approve Selected / Approve All on Page** in **Pending External Requests** to confirm multiple non-conflicting changes together while leaving any conflicted request clearly explained in place.
- **Duplicate Character Merge & Expanded Steward Curation Over MCP:** Connected steward tools can now preview and merge duplicate character records into a single canonical character in one reversible step (carrying over aliases, belongings, relationships, memories without restoring struck entries, non-destructive beliefs with conflict notes, private desk notes, World Book bindings, and world system records while protecting player characters from being merged into non-player characters), batch-triage up to 100 World Book entries at once, manage collections and legacy trigger retirement, edit cast seats/personas/minds and locations, items, and other world entities, save long guidance files (`> 64 KiB`) across global, world, and branch layers, and restore archived legacy overrides across all three layers.
- **Universal Built-In World System Upgrades & Account / Payroll Stewardship:** Built-in world systems can now upgrade cleanly together in dependency order from earlier versions (including `2.0.0 → 2.1.1`)—including via a one-click **Upgrade built-in systems** action in **Workshop → Blueprint Forge**—**Finances** adds steward **Edit account** actions (rename, freeze, or close zero-balance accounts without erasing payment history), and **Cards & Access** adds **Retire payroll** to retire old payroll profiles (stopping their linked scheduled payment by default, with a toggle to keep it running) so they leave your active Finances view while remaining auditable in Showrunner.

### Changed

- **Era-Appropriate Finances Title & Cleaner Comms Actions:** Worlds without modern banking mounted now display **Finances & Holdings** in **My World** and the **World** rail (keeping **Finances, Banking & Holdings** whenever modern banking is mounted), and **Broadcast notice** in an empty **Comms, News & Broadcasts** inbox now uses secondary button framing so **Draft / Queue Message** stays the clear primary action.
- **Accurate Reading Comfort Preview & Stdio Bridge Copy:** **Reading Comfort** and **System → Reading defaults** now share a live dialogue preview matching **Play** across **Colored Dialogue**, **Subtle Bar + Name**, and **Plain Narration**, and the MCP **Stdio Bridge** card now notes that it requires the `lumirpengine` CLI on your PATH.

### Mended

- **Automatic Vector Search Setup on Existing Portable Caches:** Fixed installations that already had a cached local PostgreSQL folder from an earlier build skipping automatic `pgvector` companion installation on startup.
- **Replay Afresh Location Fallback, Progressive Streaming & Hand Back:** Fixed **Replay Afresh** on earlier-build turns with missing beat locations starving co-present cast and world pressures, enabled beat-by-beat progressive streaming and clean **Hand Back After This Beat** cutoff on solo replays, and matched inner-thought handling with live turns.
- **Archive Diff Drawer Spacing & Live Turn Pill Contrast:** Added comfortable inner padding inside the **Review archive** diff drawer in **Workshop → Company & Guidance**, and fixed the **Play** live turn pill's focused, active, and expanded text contrast behind the sheet backdrop in both Light and Dark modes.

## 4.1.1.8.00 "Hamfast" (alpha), 25 Dec 2026

Paired with RPH `2.1.1.16.00` "Long Cleeve" and `pi-multiplex` `1.0.0`.

Before you press Update: `4.1.1.8.00` automatically saves a verified pre-upgrade backup before upgrading your worlds, organizing your World Books and character cast, assigning readable dialogue colors across your cast, and indexing your chronicle for faster search. Your saved prose, worlds, and agent effort settings stay untouched. Any outdated tool overrides carried forward from `3.2.2` are safely moved to a reversible archive you can review or restore at any time from **Workshop → Company & Guidance**.

### Added

- **Progressive Beat Streaming & Hand Back After This Beat:** Multi-beat scenes now stream each finished beat into **Play** as soon as it clears review instead of holding the whole turn until the end. When you want to jump in early, click **Hand Back After This Beat** to let the current beat finish cleanly and unlock the composer right away without starting the remaining planned beats.
- **One-Tap Live Turn Peek (While Play Stays Veil DOWN):** Click the active turn pill in **Play** to open a tall live turn sheet right over your story—starting on **Author** with collapsible thinking, live tool and room activity, **Hide Reasoning**, and a single bottom bar for **Steer**, **Stop**, and **Controls**—while keeping **Play** under **Veil DOWN** (`Peeking live turn · Play stays Veil DOWN`).
- **Colored Dialogue & Speaker Popovers:** Character speech in **Play** now defaults to **Colored Dialogue**, automatically assigning distinct, high-contrast colors across your cast in both Light and Dark modes (including muted **Leave Out** turns, and staying active even when **Speaker portraits** are turned off). Hover or tap any colored line to open a quick speaker card with **Open Mind →**, **Switch Active POV**, and **Change Cast Color**—complete with similarity warnings before you apply a new swatch.
- **In-World Story Cards & Historical Message Parity:** Text messages, letters, receipts, deeds, radio transcripts, broadcasts, and evidence clippings now render as styled in-world cards that inherit your world's voice and Light/Dark theme, with a one-click **Plain Transcript / Styled Cards** reading switch and **Pin to Caseboard** shortcut. Existing `[phone]`, `[imsg]`, and `[dcmsg]` exchanges from earlier turns display cleanly as styled one-on-one and group message threads without altering your saved prose.
- **Eight Player-First World Workspaces & `Play → My World` Quick-Dock:** Open the **Story Folio** drawer in **Play** to jump straight into **My World** across eight workspaces—**Atlas & Maps** (multi-scale world, settlement, floorplan, and vehicle interior maps with offline local tiles and overlay toggles), **Finances, Banking & Holdings**, **Fleet & Transit**, **Belongings, Wardrobe & Stashes**, **Organizations, Governance & People**, **Character, Vitality & Endeavors**, **Comms, News & Broadcasts**, and **Caseboard, Vows & Calendar**—and return to your exact reading spot with **← Back to Play**.
- **Book-First World Books & Side-by-Side Activation Tester:** **World → Wiki** now organizes entries by World Book with entry counts, active token totals, one-click **ON / OFF** book switches, a **History** turn picker, two-click review-queue clearing per book, and an **Activation Tester** right beside your active shelf to preview which books and entries ignite for a sample beat.
- **Character Mind Dossier & Waking Context Preview:** Open any character's mind from **Play**, **Cast**, or a workspace card to read what your current focalizer knows, or use **Peek Complete Mind** to inspect their full beliefs, memories, active pressures, **Who Knows This?**, and a **Waking Context Preview** showing their exact prompt layers and zero-leak checks.
- **Genre-Agnostic Starter Worlds:** Added five genre-tailored starter worlds—**Contemporary Drama**, **Fantasy Intrigue**, **Sci-Fi Frontier**, **Noir Mystery**, and **Pure Literary**—alongside the classic starters, each with its own visual voice, calendar style, and mounted world systems.
- **External Tools (MCP) Client Pairing:** Connect external AI tools directly to your world from **System → External Tools (MCP)** with scoped read-only, draft-only, or confirmed-writes grants, masked credentials, a live **Test / Verify Grant** check, and one-click **Copy Client Config** snippets for both **Streamable HTTP** and the **Stdio Bridge** (`lumirpengine mcp`).

### Changed

- **Natural Scene Pacing & First-Person Character Minds:** Updated turn orchestration and character consciousness so brief exchanges settle quickly without filler, multi-beat turns no longer re-spin the **Author** between beats, and characters experience the scene strictly from what they have witnessed—never leaking backstage mechanics or another character's private knowledge.
- **Cleaner World Navigation & Reading Comfort:** Deduplicated **Atlas & Maps** and **Belongings** under **Core World** in the **World** rail (with the six additional workspaces grouped cleanly under **World Systems**), simplified workspace toolbars to a single primary action with plain-language currency (`Amount ($)`), percentage (`Share (%)`), and story-date inputs, and added **Dialogue Voice**, **Diegetic Cards**, and improved spacing in **Reading Comfort**.
- **Reversible Legacy Override Archive:** Outdated `3.2.2` tool overrides are archived non-destructively during upgrade with an inline banner in **Workshop → Company & Guidance** and a side-by-side **Review archive** diff drawer to inspect or restore them safely.

### Mended

- **Editor Guardrails & Clean Multi-Beat Stops:** Prevented narrative beats from stepping past player intent during multi-beat scenes and ensured stopping or handing back a turn leaves no stale spinners or leftover background tasks.
- **Second-POV Caseboard & Character Knowledge Boundaries:** Fixed pins added under a secondary POV character staying synced when dragged, filtered, or removed on their personal caseboard, and kept unobserved vehicle movements, messages, and conditions hidden from absent characters under **Veil DOWN**.
- **Consistent Multi-Viewport & Zoom Reflow:** Verified zero horizontal scrolling and clear touch targets across desktop (`1280×800`), tablet (`768×1024`), phone (`440×956` and `356×800`), Light and Dark themes, and `200%` text zoom, and brought the Showrunner **Activation Tester** button cleanly above the fold on laptop screens.

## 4.1.1.7.02 "Gorbadoc" (alpha), 25 Dec 2026

Paired with RPH `2.1.1.15.01` "Hardbottle" and `pi-multiplex` `1.0.0`.

Before you press Update: `4.1.1.7.02` fixes replaying and deleting turns that were originally played on earlier builds before `4.1.1.7.00`. Your saved stories, worlds, and reading view stay intact with no manual repair needed.

### Mended

- **Replaying Earlier-Build Turns Without Seat Errors:** Fixed **Replay Afresh** and **Another Telling** failing immediately on turns carried forward from `4.1.1.6` builds when background company seats switched back to managed play, and prevented pre-switch room chatter from replaying unexpectedly.
- **Rewinding Story Memory on Earlier-Build Replays & Turn Deletion:** Fixed **Replay Afresh**, **Another Telling**, and deleting a turn leaving stale entries behind in standing company and cast memory for turns originally played before `4.1.1.7.00`. Deleting a turn now waits for background world updates to settle and rewinds standing seat memory cleanly to the turn before it.
- **Branched Conversation Room & Shared Draft Access:** Fixed temporary branched conversations losing access to their parent seat's shared rooms, workflow checks, and shared drafts.
- **Clearer Seat Fault Logs:** Included a redacted error summary on seat failure entries in the runtime log and suppressed duplicate disconnect noise when a turn setup call fails.

## 4.1.1.7.01 "Gorbadoc" (alpha), 25 Dec 2026

Paired with RPH `2.1.1.15.00` "Hardbottle" and `pi-multiplex` `1.0.0`.

Before you press Update: `4.1.1.7.01` keeps long-lived upgrades well within memory limits by skipping old background database and session trace files left behind from earlier releases while preserving all of your campaign notes, workflows, guidance, and story windows. If a previous upgrade stopped during startup preparation after saving a pre-upgrade backup, updating directly to `4.1.1.7.01` restores that verified backup automatically before applying the new build.

### Mended

- **Long-Lived Upgrade Memory Safety & Custom Workflows:** Fixed upgrades running out of memory on installations with large legacy database or session trace folders under campaign files, streamed oversized non-guidance files safely without buffering them whole in memory, and preserved custom workflow files from `.workflows/` folders so they appear cleanly in **Workshop** and the **Play** workflow picker.
- **Clearer Startup & Update Error Reporting:** Fixed startup preparation and release update failures hiding their real cause behind a generic message. Faults now write a clear, redacted summary directly into the runtime log and emergency recovery status screen so you can see immediately why startup stopped.
- **Automatic Recovery When Retrying a Stopped Upgrade:** Fixed updating forward after a stopped startup preparation step requiring a manual rollback first. When a verified pre-upgrade backup matches the installed release, RPE now restores that backup automatically before running the new upgrade cleanly.

## 4.1.1.7.00 "Gorbadoc" (alpha), 25 Dec 2026

Paired with RPH `2.1.1.15.00` "Hardbottle" and `pi-multiplex` `1.0.0`.

Before you press Update: `4.1.1.7.00` automatically saves a verified pre-upgrade backup before upgrading your worlds and migrating any legacy campaign files, guidance supplements, and archived story windows into Studio. Existing stories open straight into Play with your worlds, cast, and reading view intact, and the **Stage Director** role replaces the former Director label automatically.

### Added

- **Stage → Live Command Canvas & Realtime Steering:** Replaced the old Campfire tab with a live multi-lane turn board (**Author**, **GM**, **Story**, **Stage Director**, **Reply**, **Cast**, and **World**) plus versioned sidecar panes for **Beat Outline** (with live **Amend Outline**, **Save & Resume**, and **Cancel Amendment**), **Reply Draft**, **Author Notebook**, **GM Table**, **Stage Director Tables**, **Clerk Desk**, **Plot**, **Context Windows**, **Campfire**, **Spatial Tabletop**, and **Pending World Details**. Under **Veil DOWN**, **Stage → Live** opens a spoiler-safe scene view with live beats, `@player` decisions, **Stop Turn**, and a clear two-step **Switch to Showrunner** button.
- **Realtime Steer Receipts, Scoped Holds & Live Model Hot-Swap:** Send targeted steers (`@seat` or `#window`) with live delivery status (**Waiting to Send** with one-click **Edit**, **Withdraw**, or **Wake Now**, **Held at Seat**, **Delivered**, and **Acted On**), pause individual seats, lanes, or the whole turn separately from standing sessions, preview who is affected before stopping an active lead, and hot-swap a seat's model mid-turn with an option to save it as the default.
- **Needs You Now & Review Later:** Blocking player questions, outline holds, tool approvals, spend limits, character growth checks, and world-update conflicts now share one synchronized **Needs You Now** queue across **Play**, **Stage → Live**, **System**, and the **Companion HUD**, while background details that landed differently appear in **GM Desk & Triage** under **Review Later**.
- **Unified Context Exclusion (`Leave Out` & `Exclude from context`):** Mark a turn **Leave Out** right from the composer or choose **Exclude from context** on any past turn (defaulting to **Hidden from future prompts · World unchanged**, with one-click **Restore** and optional single-side toggles) so muted exchanges stay readable in the chronicle without entering future prompts or rolling digests.
- **Quiet Editorial Authorship & Priority Status Header in Play:** Your actions, speech, thoughts, **Replies**, **OOC** notes, and collapsible **Your Director's Note** stay cleanly visible in Play even under **Veil DOWN**. A single calm status header surfaces recovery cards, **Needs You Now**, live turn progress with **Stop Turn** and **Hold at Outline**, non-blocking **Pending World Details** (shown simply as **World updating…** under **Veil DOWN**), and **Manual World Edits** with grouped undo explanations.
- **Three-Pillar Workshop (`Company & Guidance`) & Cold Archive Paging:** Kept all six Workshop tabs and organized **Company & Guidance** into **Guidance & Workflows** (defaulting edits to **Append Supplement** alongside **Full Override (Replace)** and live workflow checks), **Context Windows** (curating and paging large archives through **Cold Archive (Paged View)** without waking background workers), and **Workspace Files** (with a **Save edits as housekeeping checkpoint** toggle).
- **Dynamic Workflows, Direct Pass-Through & Companion HUD `Now` Strip:** Pick built-in or custom workflows (`Auto`, `Line`, `Scene`, `Production`, `Skip`, `Ruling`) or opt into **Direct Pass-Through** right from the Play composer, choose **Another Telling** or **Replay Afresh** on swipes, and follow live turns, **World updating…**, and **Needs You Now** from the compact **Companion HUD**.

### Changed

- **Unified Switch to Showrunner & Two-Class System Settings:** Retired the old "Lift Curtain" phrasing across Studio in favor of a consistent two-step **Switch to Showrunner** confirmation and Veil-separated Assistant threads. Spoiler-free app and reading settings, connections, backups, upgrade reports, aggregate usage, and runtime controls now open cleanly in **System** under **Veil DOWN**, while story-sensitive diagnostics offer a clean **Switch to Showrunner** gate instead of an error screen.
- **Autonomous Company & Background World Updates (RPH `2.1.1.15.00` "Hardbottle"):** Turns now run through an Author-led company with isolated room turns, durable waits, incremental outline amendments, and ordered background world updates so you can start the next turn while background details finish settling safely.
- **Shower Rehearsal Styling & Depth-2 Sheet Navigation:** Styled **Shower Rehearsal** in calm informational tones with conflict-safe discovery promotion, and upgraded drawers to support nested **Back** and **Close All** navigation.

### Mended

- Fixed checkpointed campaign databases failing to open on first upgrade, folded legacy window edit histories into single logical windows, and kept short guidance supplements additive instead of overwriting shipped rules.
- Fixed **Restore** on turns originally sent with **Leave Out**, prevented excluded exchanges from leaking into searches or summaries, and preserved readable player prose and beatless rulings under **Veil DOWN**.
- Fixed **Another Telling** reopening pending world details cleanly without duplicate update conflicts, prevented **Replay Afresh** from stalling on save locks, and preserved faulted or paused background update locks until reviewed.

## 4.1.1.6.02 "Ferumbras" (alpha), 22 Dec 2026

Paired with RPH `2.1.1.14.01` "Greenholm" and `pi-multiplex` `1.0.0`.

Before you press Update: no database migration is required—startup proceeds straight to Studio with your saved worlds intact, and any existing story session whose saved lead model still pointed at a deleted connection heals automatically onto your active connection on the very next turn.

### Mended

- **Automatic Recovery From Deleted Connections on Existing Stories:** Fixed a startup crash when opening a story session whose saved root seat still referenced a connection that had been removed, which previously caused a turn to wait a full minute before pausing. The session worker now finishes loading before checking host models and automatically switches an unresolved root seat onto your active default model.
- **Fast Fault Reporting & Non-Sticky Worker Recovery:** Fixed failed session workers staying locked until a server restart and fixed turn and stop requests waiting sixty seconds after a worker failed to start. Worker startup errors are now written directly into the runtime flight-recorder log (`runtime.jsonl`) and turn fault records, surface in Play in under a second with your draft preserved, and recover cleanly on the very next retry without restarting RPE.

## 4.1.1.6.01 "Ferumbras" (alpha), 22 Dec 2026

Paired with RPH `2.1.1.14.00` "Greenholm" and `pi-multiplex` `1.0.0`.

Before you press Update: `4.1.1.6.01` applies a quick, non-destructive startup repair to worlds already upgraded to `4.1.1.6.00`, refreshing imported World Book visibility, active campaign book attachments, and keyword settings automatically without needing a backup restore or re-migration.

### Added

- **Living Wiki & Canon Settings:** Added three new controls in **System -> General Settings** under **Living Wiki & canon**—**Inline canon budget** (default `50,000` tokens, or `0` for unlimited), **Recent turns to scan for canon** (default `2` turns), and **Linked-article scan passes** (default `3` passes).
- **Clearer Tier Guidance & Budget Overflow Grouping:** The Wiki article editor now explains who sees each tier before saving and keeps audience settings aligned automatically when promoting or hiding an article. The **Live Activation Simulator** now shows active canon against your inline budget and groups over-budget matches cleanly under a collapsible **Available on request** list.

### Changed

- **Priority-Budgeted Canon Activation & Multi-Turn Scanning:** World Book activation now honors case-sensitivity and whole-word matching settings, scans recent story turns before the current beat, runs bounded linked-article keyword passes, supports named outlets without duplicate injection, and fills the inline canon budget in priority order while placing any remaining matches at the top of **Available on Request** so the Narrator and GM can still open them.
- **Exact Campaign World Book Scoping:** Imported World Books now mirror Lumiverse's active attachments for the story (chat, character, persona, global, and codex books), keeping unattached books from other chats disabled in **Wiki Collections** and focusing the **World Book Tier Checklist** on active campaign books.
- **Canon & Live World Precedence:** Updated storytelling guidance so active World Book canon defines enduring world detail, backstory, and plot hooks alongside played turns, while live inventory, balances, positions, and newer story developments follow committed world state and played turns.

### Mended

- Fixed imported **Behind the Curtain** World Books failing to activate for the Narrator and GM during live turns, while keeping them hidden from characters and players under the Spoiler Veil.
- Fixed promoting an article or book out of **Behind the Curtain** into **Objective Truth** or **Shared & Faction Belief** leaving reader visibility restricted, while continuing to protect inline secret blocks and character-specific restrictions.

## 4.1.1.6.00 "Ferumbras" (alpha), 21 Dec 2026

Paired with RPH `2.1.1.14.00` "Greenholm" and `pi-multiplex` `1.0.0`.

Before you press Update: `4.1.1.6.00` includes an automatic pre-startup upgrade step if your server is still on an earlier database format, creating and verifying a pre-upgrade `.rpe-backup` archive before migrating your active model profiles and connections. If you are already on `4.1.1.5.00`, startup proceeds straight to Studio with your saved worlds intact.

### Added

- **Live Turn Progress Bar & Inline Stop Control:** Play now shows a live progress bar docked directly above the composer as soon as a turn starts—displaying the current step, an elapsed clock, live character status badges, and a **Stop Turn** button that works both with the Spoiler Veil down and in Showrunner mode. Stopping a turn cancels every active model call and restores your draft cleanly into the composer without saving partial work.
- **Showrunner Live Details & Inline Recovery Card:** In Showrunner mode, expand **Details** on a running turn to watch each active character and role, its location, connection and model, plain-language tool activity, and recent milestones without leaving Play. If a turn pauses from a sign-in error, provider refusal, gateway timeout, stall, or local app disconnect, an inline **Recovery** card appears above the composer with **Retry Turn**, **Switch Model & Retry**, **Restore Draft**, and **Dismiss** controls.
- **Structured Runtime Flight Recorder & Live Log Tail:** RPE now writes secret-redacted structured logs to `runtime.jsonl` in your data folder (rotating automatically at 16 MiB) alongside readable console output for startup, migrations, turns, roles, and updates. **System -> Runtime, Logs & Updates** adds a **Live Tail** follower (`Following (2s)`) with one-tap **All**, **Turns**, **Errors**, and **Migration** filter chips.

### Changed

- **Proxy-Proof Asynchronous Turns & Automatic Reattachment:** Submitting, swiping, revising, or continuing a turn now runs on the server independently of the browser request, so reverse-proxy timeouts (`502`/`504`/`524`) or page reloads never cancel a turn mid-flight. Studio automatically checks the branch and reattaches to any turn still running.
- **Direct Scene Responses & Immediate Model Switching:** Characters and the Narrator now return their scene reactions and prose directly without pausing on backstage messaging tools, and switching a role's model or connection takes effect on the very next turn.
- **Spoiler-Safe Live Status:** With the Spoiler Veil down, the live turn bar shows only characters currently on stage using their known names plus the Narrator, hiding off-stage characters, hidden counts, model details, and off-stage faults behind neutral status copy.

### Mended

- Fixed **Stop Turn** and **Recover** returning locked-veil errors when used by the owner in default Play mode with the Spoiler Veil down, and ensured stopping a turn cancels every active model call in the session.
- Fixed upgrade migrations picking inactive model profiles, skipping partial role bindings, or retaining deleted legacy connection IDs, and ensured direct service restarts detect earlier local database formats before Studio starts.
- Fixed Play resetting composer state when the default perspective finished loading, handled reverse-proxy timeout pages cleanly without browser errors, kept newly settled turns scrolled cleanly into view, and kept the mobile live turn bar unclipped above the composer.

## 4.1.1.5.00 "Esmeralda" (alpha), 21 Dec 2026

Paired with RPH `2.1.1.14.00` "Greenholm" and `pi-multiplex` `1.0.0`.

Before you press Update: `4.1.1.5.00` upgrades your database to the new format. RPE automatically creates and verifies a pre-upgrade `.rpe-backup` archive before running the offline upgrade step ahead of startup, leaving any earlier SQLite databases (`rpe.db` and `lumiverse.db`) untouched on disk. Returning to an earlier release across a database upgrade requires restoring that matching pre-upgrade backup.

### Added

- **Four-Pillar Studio, Dynamic World Systems & Instant Search (`Cmd+K`):** Reorganized RPE Studio around four clear workspaces (**Play**, **World**, **Stage**, and **Workshop**) plus **System** controls and a dedicated **Assistant** view. **World** brings together **Atlas & Maps**, **Belongings**, **Cast**, **Story**, **Wiki**, and mounted **World Systems** in one calm rail, paired with a four-tab mobile bar and menu on phones, slide-over drill-down panels with top-layer **Undo** receipts, and a unified `Cmd+K` search bar that respects the Spoiler Veil and historical turn views.
- **Next-Generation World Rules & Twelve Composable Packs:** Rebuilt Blueprints around fast, indexed world tables and richer interactive views—including relationship **Constellation** graphs, voting alignment **Matrices**, **Kanban Boards**, hex and route **Spatial Maps**, and searchable character and item pickers across every form. Shipped twelve modular world packs, separating core **Money & Property** from optional modern banking, cards, and payroll extensions.
- **Four-Tier Living World Wiki, Continuity Retcons & Native Canon Activation:** Organized Wiki knowledge into **Objective Truth**, **Behind the Curtain**, and **Shared & Faction Belief** (inheriting across regions and groups), with spoiler-safe public titles and automatic warning checks against unmarked secret leaks. Added **Continuity Retcons** with an instant Retcon Sweep so corrected canon never resurfaces from older turns or search results, plus native canon activation and a guided **Graph-Binding Wizard** for imported World Books.
- **Unified Turn Director, Table Play & Private Inner Thoughts:** Upgraded turn orchestration with cache-friendly prompt layering, private character inner thoughts hidden from bystanders and recaps, multiplayer **Table Turn** modes (**Free Form**, **Turn Order**, and **Simultaneous Collect**), **Book Showrun** focalizer directing, and three-layer **Turn Forensics** showing exactly what each character or role saw, recalled, or missed.
- **Unified Guidance Library & Imported Reference Archive:** Brought prompts, boundaries, writing craft, role assignments, and rules into one four-layer guidance library (**Shipped**, **Global**, **World**, and **Branch**) with separate public **Table Pact** and private **Showrunner Notes**, a live **Prompt Cache Layers** inspector, Narrator-scoped **Closing Craft Reminders**, and a read-only **Imported Reference** archive for legacy presets and writing tools.
- **Two-Layer Character Minds, Perceived Belongings & Instant Memory Triage:** Split character memory into lived **Episodes** (tracking whether an event was witnessed, heard, or dreamed) and current **Beliefs**, with an instant four-bucket **Strike / Edit Source Memory** preview before making changes. Added perceived **Belongings** (so unseen theft stays hidden under the Spoiler Veil until discovered), first-class **Collectives** with office-holder authority, and clean Scenario imports without dummy Narrator characters.
- **Signed Self-Updater, Emergency Recovery & Guided Upgrade Wayfinding:** Added cryptographically signed release updates with rollback protection, an always-available standalone **Emergency Recovery** page if the main server ever fails to start, and an **Upgrade Wayfinding Card** with verified table checksums, clickable archive links, and one-click bulk World Book tier selection.

### Changed

- **Cleaner Separation of Story Turns and World Edits:** Tracked world edits independently from settled story turns, retired superseded legacy tables, and made every directory and list page cleanly across large multi-hundred-turn campaigns.
- **Calibrated Acoustics & Off-Stage Privacy:** Refined closed-door and listening-at-door hearing thresholds, kept separate room maps isolated across doorways, and ensured characters and players under the Spoiler Veil cannot see into locked or opaque rooms.
- **Hardened Local Connected Apps & Safe Display Styles:** Strengthened connected local app sign-in, pause-and-resume recovery on disconnects, and safe linear-time **Display Styles** with automatic output limits and cleanup of legacy tag-stripping scripts.

### Mended

- Closed off-stage occupancy, hearing, and character-mind leaks behind locked or opaque doors when browsing with the Spoiler Veil down.
- Preserved startup compatibility across updates, kept the last working release intact until the new build passes health checks, and hardened Linux database and socket startup checks.
- Fixed Blueprint Forge live workspace previews, Companion HUD quest lists, Turn Forensics change summaries, Constellation graph framing, and mobile composer wrapping.

## 4.1.1.4.02 "Drogo" (alpha), 20 Dec 2026

Paired with RPH `2.1.1.13.00` "Tighfield" and `pi-multiplex` `1.0.0`.

### Mended

- Fixed Studio sign-in, authenticated saves, live WebSocket connections, and `/mcp` failing with `403` when RPE runs behind a local HTTPS reverse proxy: RPE now recognizes the public HTTPS scheme and host from trusted loopback proxy headers (`Forwarded`, `X-Forwarded-Proto`, `X-Forwarded-Host`) as well as minimal loopback proxies that preserve `Host` without forwarded headers, while continuing to reject cross-origin requests, `https` to `http` downgrades, and forwarded headers from non-loopback peers.
- Fixed browser session cookies (`rpe_sid`) omitting the `Secure` attribute behind HTTPS reverse proxies on sign-in, table join, and sign-out.
- Distinguished sign-in `403` origin/proxy mismatch errors from `401` invalid owner key errors on the Studio sign-in screen so connection mismatches show a clear diagnostic message instead of blaming the owner key.

### Changed

- Extended the mandatory Linux container runtime gate (`scripts/verify-linux-runtime.ts`) to verify HTTPS reverse-proxy sign-in, `Secure` session cookies, authenticated mutations, and cross-origin/downgrade rejections both with and without `X-Forwarded-Proto`.

## 4.1.1.4.01 "Drogo" (alpha), 20 Dec 2026

Paired with RPH `2.1.1.13.00` "Tighfield" and `pi-multiplex` `1.0.0`.

### Mended

- Fixed first-boot `4.1.1` upgrade migration failing on Linux servers with `unable to open database file` by opening `rpe.db` and `lumiverse.db` through plain resolved filesystem paths in strict query-only read-only mode instead of SQLite `file://` URIs.
- Switched legacy Lumiverse history reads to standard POSIX WAL read snapshots so live Lumiverse activity during migration no longer interrupts historical story prose, swipe, or chat-title import, and allowed `rpe.db` migration to read uncheckpointed WAL frames non-destructively without modifying source files.

### Changed

- Added a mandatory real-Linux container verification gate (`scripts/verify-linux-runtime.ts`) to `scripts/release.sh check` and `scripts/release.sh cut` so every candidate build is verified on Linux (PostgreSQL 17 with `pgvector`, live concurrent SQLite WAL migration, worker planes, clean shutdown, and warm reopen) before it can be cut or published.

## 4.1.1.4.00 "Drogo" (alpha), 20 Dec 2026

Paired with RPH `2.1.1.13.00` "Tighfield" and `pi-multiplex` `1.0.0`.

### Added

- **Standalone RPE Studio & Lightweight Lumiverse Companion HUD:** A full first-party app organized around four workspaces (**Play**, **Stage**, **Wiki**, and **Workshop**) plus **System** controls, built for both desktop and phone, alongside a streamlined `356px` **Lumiverse Companion HUD** (`Now · Live · Assistant`) with a one-click jump into Full Studio.
- **Persistent World Simulation & Instant Story Branching:** Every turn runs against PostgreSQL 17 world state with undoable change receipts, physical conservation of items and places, multi-floor metric maps with sightline and earshot overlays, instant branching and branch comparison, and **Shower Rehearsals** where you can try an alternate take and either promote it, keep only discovered world truths and story horizons while erasing the rehearsal's events and memories, or discard it cleanly.
- **Living Character Minds & Visibility Boundaries:** Characters maintain private three-tier minds (active stakes and pressures, memories linked to what they actually witnessed or heard, and slower convictions and scars), a **Private Desk** for unsent letters and journals, understudy controls for your player character, and strict visibility boundaries so characters only know what reached them.
- **Editorial Play Reader & Five-Channel Composer:** Smooth reading across thousand-turn stories with progressive chapter streaming, **Another Telling** (keeping dice and world outcomes) vs. **Replay Afresh**, partial beat revisions and historical forks, a five-channel composer (Action, Speech, Private Inner Thought, Director Cue, and Turn-Direction or Pure-Ruling OOC), and **Reading Comfort** controls across four curated World Surface Voices.
- **Living World Wiki & Shared Macro Editor:** **Omniscient**, **Spoiler-Safe**, and **As Known By** reading lenses, **As of Turn** time-travel and comparison, clickable backlinks, **Protected Mysteries**, reusable Dossier templates, a live activation simulator for testing what lore loads on a beat, canon promotion proposals, and a shared macro editor with visual secret locks and multi-audience previews.
- **Universal World Intake & Epoch History Forge:** Import novels, chat archives, character cards, world books, and stat tables with an upfront scope and budget preview, attendance-based character crystallization, and a five-tray review table that pins contradictions and lets you preserve conflicting claims as character testimony—or simulate a world's backstory from scratch with the **World Sovereignty** dial and interactive turning-point interrupts.
- **Programmable World Blueprints:** Eleven built-in, sandboxed world-rule packs (**dice**, **character sheets**, **economy**, **organizations**, **gear**, **calendar**, **weather**, **character routines**, **vehicles**, **travel and tactics**, and **combat**) plus a Blueprint Forge with dry-run sandboxing, undoable rule updates, and custom panels across Play, Stage, and Wiki.
- **Connections, External Tools & Connected Local App Support:** Direct provider connections with live model discovery and step-based sign-in, outbound and inbound `/mcp` external tool integrations with in-app approval queues, a **Local Connected App** connection (such as Antigravity, using ACP without handling your account credentials) with a built-in persona and isolation check, and updated `rpe` and `lumirpengine` command-line tools.
- **Online Backups, Portable World Archives & Managed Updates:** Verified streaming backups and restore, portable `.rpe-world` export and import, Markdown/EPUB/JSON story export, and self-updating service management with automatic rollback.

### Changed

- Rebuilt RPE around standalone PostgreSQL 17 storage and isolated background workers, replacing the older extension-bound architecture.
- Slimmed the Lumiverse extension into a lightweight companion panel and connection helper—RPE no longer intercepts or rewrites Lumiverse chat prompts.
- Updated the shipped reference guides to match the new Studio, World Rules, Wiki, and System workflows.

### To know before you update

- Existing `4.1.1` installations are preserved untouched on disk. After updating, open the **Review 4.1.1 Upgrade** banner in the Library (or **System → Upgrade**) to inspect checksum verification, optionally import attached world books into Living Wiki collections, or crystallize legacy character memories.
- Because the Lumiverse extension now acts purely as a companion drawer, use **Open Full Studio** from the drawer—or open Studio directly in your browser—for full Play, Stage, Wiki, Workshop, and System controls.

## 4.1.1.3.02 "Camellia" (alpha), 19 Dec 2026

Carries RPH 2.1.1.12.01 "Nobottle" on Pi 1.10.0.

### Changed

- Re-engineered the one-way SQLite-to-PostgreSQL importer for multi-gigabyte databases: each table now imports inside its own checkpointed PostgreSQL transaction so restarts resume where an interrupted import stopped instead of re-reading earlier tables, and warm restarts check the saved import receipt and file size before hashing `rpe.db`, skipping completed imports in milliseconds.
- Recorded a durable completion receipt for legacy session carry-forward so warm restarts skip re-scanning legacy session folders and files, while direct upgrades from `3.2.2` import newly discovered legacy session partitions into PostgreSQL automatically.
- Optimized the harness SQLite migrator for multi-gigabyte shared session databases by indexing lightweight document headers without loading document bodies up front, skipping unowned `rph.read-index` cache rows, streaming selected partition documents in bounded `<= 4 MiB` pages, and batching revision replay.

### Mended

- Authorized previously approved (`on` and `off`) rows in the `switch` table strictly inside the `switch` import transaction so upgrading an installation with active CLI-approved switches succeeds without weakening the switch guard on any subsequent operation.
- Sealed `0`-conversation and unmatched legacy session seats cleanly during migration so both seat and index receipts finish with zero errors and subsequent restarts skip re-import immediately.
- Added read-only legacy SQLite preflight checks to `rpe check` so schema constraint issues or unreadable legacy indexes are caught before swapping onto an update.

## 4.1.1.3.01 "Camellia" (alpha), 19 Dec 2026

Carries RPH 2.1.1.12.00 "Nobottle" on Pi 1.10.0.

### Mended

- Automatic systemd service updates from `4.1.1.2.00` and earlier `3.2.2.5` installations now recognize the previous pre-start guard script across the PostgreSQL upgrade, allowing managed updates to complete and subsequent updates to refresh the guard script cleanly.

## 4.1.1.3.00 "Camellia" (alpha), 19 Dec 2026

Carries RPH 2.1.1.12.00 "Nobottle" on Pi 1.10.0.

### Added

- Automatic local PostgreSQL storage for RPE and its harness with zero manual database setup (plus optional external PostgreSQL via `DATABASE_URL`), and an automatic, non-destructive one-way streaming import of your existing SQLite chat database and sessions on first startup. Your original `rpe.db` and legacy session databases remain untouched on disk.
- A calm, plain-English **Database** card on **Storage** and **Runtime** showing whether RPE is running on Local or External PostgreSQL, database size, backup controls, and the one-way SQLite import summary.
- Native **OpenAI-compatible Chat Completions** provider support in the harness so custom OpenAI-compatible endpoints work directly without being rewritten to the Responses API.
- A unified **Cast** character dossier bringing each character's identity and inner life (`Seed`, `Soul`, `Growth`, `Mind`, `Memories`, `Relationships`, `Perceptions`), material reality (`Location & Gear`, `Finances`, `Org Roles`), a **Known vs. Unknown Secrets** breakdown, and a direct link to the character's standing session into one view.
- Scene-entry **Personal stakes and material pressure** summaries alongside protagonist-driven character guidance—giving simulated characters genuine lived self-interest, pride, leverage, and private initiative while keeping your player-character understudy strictly bound to your words, intent, and understudy setting.

### Changed

- Opening **Assistant** threads, **Sessions**, **Live**, and world inspection views now reads directly from PostgreSQL without starting background worker processes, keeping thread switching and browsing instant even on long multi-hundred-message chats—and keeping the thread library interactive if an individual thread fails to open.
- Redesigned **Assistant** and **Actor Studio** transcripts with collapsible **Thinking** blocks, full `Speaker · Connection · Model · Effort · Date & Time` headers, plain-English tool step cards (with raw request and output details one click deeper) alongside clear change receipts and one-click **Undo**, **Pin Context** controls, an enriched zoomable **Context** drawer, and a `This Chat / General` scope switcher built into the sidebar.
- Streamlined the Lumiverse drawer and web shell with compact headers, a single connection status indicator, a dismissible one-line file-update pill, an unclipped page bar with a grouped scrollable **More** menu, and clear active highlights on filter tabs across **Sessions**, **Jobs**, and **Lore**.
- Redesigned **Live** around a scene-first **View as** bar (`Referee (All)`, up to five named on-stage participants, and a searchable perspective picker), inline Referee and Director roll/trial cards, named private whispers, live Author beat outlines, and truthful idle vs. active indicators.
- Overhauled the desks, world pages, and system tools for plain-English clarity and speed:
  - **GM** now uses non-clipping responsive section tabs, a paged entity directory (**Entities**, **Create Person or Item**), and lighter item pickers so large worlds stay fast.
  - **Play** consolidates the scene header into a single card, **Build** displays last-edited timestamps alongside entity, place, and active-chat counts on every world card, **World** uses plain-English tabs (`Overview` with **Financial Ledgers**, `Browse`, `Hierarchy`, `Prompt Snapshot`, `Compare Turns`), **Story** highlights **Story Horizon / Author Course** plans, and **Bootstrap** presents a plain-English **Record Health Summary** with its chat picker restored.
  - **Turns** displays human headings (`Turn #N · Kind · Date & Time`) with raw IDs tucked under **Technical IDs**, plain action buttons (`Run Pending Updates`), and clear metrics (`weighted tokens`, `estimated`); **Sessions** resolves every standing row to its canonical human character name; **Agents** collapses update-migration notices into a dismissible one-line chip and shows consistent token budgets; **Jobs** puts **Active & Recent Jobs** first with a **+ Start a Job** dialog; **Files** clarifies previews, refresh controls, and agent-pinning status while agent lists load; **Settings** adds inline cross-page links; and **Connections** clarifies reply format (`Streaming Tags` vs. `Two-Step`) and default audio handling.

### Mended

- **Usage** now computes totals directly in the database off the main thread, eliminating multi-second freezes when opening Usage on long histories.
- Serialized live WebSocket open, message, and close handling per connection to prevent intermittent handshake aborts.
- Fixed stale update-rollback markers on non-systemd restarts so a manual restart does not falsely revert an updated build.
- Allowed `localhost` and `127.0.0.1` loopback origins to work interchangeably in the Lumiverse drawer.
- Guarded **Runtime** database status reads during upgrades from older builds so the Runtime page stays usable mid-upgrade.
- Fixed a startup timing race when opening **GM → Entities** while chat edit settings are still loading.

### To know before you update

- On first startup after updating, RPE initializes a local PostgreSQL cluster inside its data folder and automatically performs a one-way import of your existing `rpe.db` and legacy session databases. Your previous SQLite files are left intact and unmodified.
- Update Lumiverse and press Update for RPE as usual; no manual database setup is required.

## 4.1.1.2.00 "Balbo" (alpha), 18 Dec 2026

Carries RPH 2.1.1.9.00 "Woodhall" on Pi 1.10.0.

### Changed

- Every hot desk and world view — Play, GM desks (People, Money, Organizations, Story, Routines), Cast, Places, Quests, World Search, and Turn summaries — now reads directly from indexed SQLite projections instead of replaying full chat histories on RPE's main thread, keeping page switches and live status responsive on large, multi-hundred-turn chats.
- Background and scheduled jobs, standing actor stretches, interrupted turn resumption, live Director steer/follow-up/stop controls, and confirmation-gated tools now run natively on the harness rather than through legacy compatibility shims.
- Live connections now use `/api/v1/rph/chord-ws` so reverse proxies that only forward `/api/v1/*` keep Direct streaming working, and automatically fall back within two seconds to a chunked, token-renewing Lumiverse relay when WebSockets are blocked.
- Switching between Assistant, Live, Jobs, Actor Studio, and Bootstrap now shares a single persistent live connection and keeps visited tabs ready so moving across desks is instant.

### Mended

- Opening carried-forward Assistant threads, standing actors, or background jobs on Linux no longer fails with a startup environment-size error when the full toolset is attached, and multiple conversations sharing one large legacy database now coordinate safely inside one worker without colliding on database locks.
- Opening Play on carried-forward chats whose earlier turns predate live session IDs no longer fails with a "stale" error or blocks the server folding old history.
- Listing Assistant threads and chat sessions now filters inside SQLite so older Assistant threads are never crowded out by hundreds of background jobs.
- Tools set to ask for confirmation now pause on a native approval card that resumes cleanly across restarts instead of returning an error.
- Reloading the Lumiverse extension while the monitor is already running now settles the connection banner to Running within a second instead of stalling in Checking, and a single slow request no longer drops an otherwise healthy connection.
- Improved standalone Assistant composer sizing below banners and mobile navigation, cleaned up Actor Studio row layout, and fixed status banner spacing.

### To know before you update

- Existing chat databases keep their current fold format; indexes build on demand off the main thread without replaying or altering saved history.
- Update Lumiverse and press Update for RPE as usual; no manual steps are needed.

## 4.1.1.1.00 "Adalgrim" (alpha), 18 Dec 2026

Carries RPH 2.1.1.8.00 "Budgeford" on Pi 1.10.0.

### Added

- Dramatic Live Gatherings replace the old live activity feed with five focused views: **Campfire Stage** (separating the public scene stage from private whispers so secrets stay with the people who heard them, with inline GM roll and trial cards, outline beats, workflow progress, and live Director controls to steer, follow up, stop, or continue), **Tabletop** (a spatial view of the room, fixtures, placements, and perceptions beside the live stage), **Outline & Draft** (live outline beats and reply draft parts), **Sidecar** (direct conversation with any actor), and **Turn Review**.
- A redesigned studio workspace shared across **Assistant**, **Actor Studio**, **Jobs**, and **Bootstrap**, with smooth scrolling over thousands of messages, live streaming replies, pinned evidence chips in the composer, one-click Undo on worded change receipts, inline approval and question cards, and a zoomable Context window where you can let go of or bring back individual entries.
- Background indexing of each chat's current world, cast, story, and due items so opening desks, searching the world, and loading turn summaries stay fast even after a thousand turns.

### Changed

- Every conversation, background job, standing actor, and story turn now runs on the new harness in its own isolated worker process, keeping the app responsive even while heavy model work or multi-actor scenes are running.
- Direct connections and Lumiverse-relayed connections now share the exact same live stream, controls, and interface on both desktop and phone drawers.
- Jobs now show their details inline above the conversation instead of covering the transcript or Context panel, and clearly name the current chat or global scope.

### Mended

- Switching branches or swiping a reply now rebinds standing actors cleanly to the earlier turn, and edited or trimmed turns remove superseded knowledge before actors wake again.
- Private whispers between actors can no longer appear to onlookers who were not part of the whisper.
- Evidence records attached to a message now appear as readable chips instead of raw text inside the message box.

### To know before you update

- Existing Assistant threads, background jobs, and standing actor conversations from earlier builds are carried forward automatically the first time RPE starts, with a safety backup saved before any conversation database is touched.
- Older chats build their fast world-state indexes automatically in the background without changing or replaying your saved history.
- Update Lumiverse and press Update for RPE as usual; no manual migration steps are needed.

## 3.2.2.5.12 "Esmeralda" (alpha), 17 Dec 2026

Carries RPH 1.2.2.5.06 "Stock" on Pi 1.10.0.

### Mended

- The Assistant can start several helpers together in a long thread without each one reading the entire thread again. Work shows earlier helpers across restarts, even when one tool call takes several pages. Stop stays available while Work catches up.
- Searches can share a read and wait their turn when several helpers look at the same world or chat. A busy search tells you it can be tried again. Saving a story item keeps its receipt even if the updated view cannot be read.
- If recovery keeps stopping at the same step, the Assistant pauses at the restart limit. Send another message to continue with the waiting one, or use Stop.
- RPE can reconnect to chat events after a stall while you are still signed in. The connection notice shows events and relay separately and tells you when to sign in again.
- Recovery offers Start when the service has stopped after too many starts. A service still answering and busy with your work can wait for idle.

## 3.2.2.5.11 "Esmeralda" (alpha), 17 Dec 2026

Carries RPH 1.2.2.5.05 "Stock" on Pi 1.10.0.

### Mended

- If RPE stopped while the Assistant was waiting for helpers, a message you had already sent could sit unanswered. On startup the Assistant now picks it up, keeps the replies that arrived and finishes the outstanding work.
- The Assistant shows what helpers did before a restart even when the earlier run spans several pages of activity.
- On Linux, `rpe up --systemd` can bring a stopped or failed service back after a switch without importing your old data again. The extension can confirm its connection while the service is starting.

## 3.2.2.5.10 "Esmeralda" (alpha), 16 Dec 2026

Carries RPH 1.2.2.5.04 "Stock" on Pi 1.10.0.

### Changed

- The Assistant opens a turn with an overview and can read the records of one run at a time.
- RPE now keeps six worked-out world states per chat in memory by default. Your own setting still applies.

### Mended

- Asking which organizations someone belongs to or who can act for one could freeze RPE, even when the Assistant was continuing interrupted work after a restart.
- Long chats stay responsive while helpers read the cast, story, places, messages and Tidy up together. The Assistant shows live tool activity while grouping refreshes of the thread and its work.

## 3.2.2.5.09 "Esmeralda" (alpha), 16 Dec 2026

Carries RPH 1.2.2.5.04 "Stock" on Pi 1.10.0.

### Changed

- Assistant thread previews show up to two lines. In an open thread, the title stays on one line and the full message stays in the conversation. On a phone, Choose a record and Write at length share a row.

### Mended

- Idle threads no longer show an empty Work panel with an unknown activity warning. Saved work and helper results stay available.
- On a phone, the drawer keeps the connection and Recovery on one line even while connecting or checking the service. Open Recovery for details.
- After a refresh, the drawer checks again if the service monitor was still starting. When a direct connection is slow to open, the drawer can switch back from Lumiverse after the page loads or when you reopen the drawer.

## 3.2.2.5.08 "Esmeralda" (alpha), 16 Dec 2026

Carries RPH 1.2.2.5.04 "Stock" on Pi 1.10.0.

### Changed

- On a phone, the drawer shows the connection, a healthy service and Recovery on one line. The pages fit in one scrollable row. Live opens on the scene, with Scene, Outline, Waiting, Operators and Steer within reach.
- The Assistant has more room for your message. Buttons, tabs and forms across the drawer and the web app are easier to use on a narrow screen.

### Mended

- A quiet chat stays current while connected. Live keeps gaps in older history separate from what’s happening now.
- The Assistant’s Work panel shows what it and its helpers are doing, including waits, results and failures. If a detail arrives late, you can still see confirmed progress. Service memory shows the measured amount and the limit when one is set.
- A pending Assistant approval survives a service restart. RPE checks the original request and your current permissions before continuing.
- When Lumiverse updates the extension, RPE can restore an enrolled service’s pairing after verifying the new build and the same account. The drawer checks again if it opened before the monitor was ready.

## 3.2.2.5.07 "Esmeralda" (alpha), 16 Dec 2026

Carries RPH 1.2.2.5.03 "Stock" on Pi 1.10.0.

### Changed

- Turns loads older carried turns on request. The Turns list and the World turn picker still use `pages.turnsPage` (30 as shipped). Requests that leave the page size to the server now get 10 entries by default, down from 50. This also applies to Rules and Prompts. Your own `turns.page` setting stays in effect.

### Mended

- Live and the chat’s activity line share their first Board read. Opening a long chat no longer waits for every standing session’s history. A gap in older records no longer hides verified current activity.
- Stop recognizes the standing Author’s current turn. RPE checks the turn attempt and the session you saw before acting.
- A hidden drawer pauses its reads and keeps your drafts. Visible pinned panes and the chat keep working.
- Opening the GM outline, World or Turns leaves RPE free to answer other requests.

## 3.2.2.5.06 "Esmeralda" (alpha), 16 Dec 2026

Carries RPH 1.2.2.5.02 "Stock" on Pi 1.10.0.

### Mended

- You can read and continue Assistant threads from before Build 5 in the Lumiverse drawer and the web app. This works for threads of a chat and threads of no chat, including ones you closed.

## 3.2.2.5.05 "Esmeralda" (alpha), 16 Dec 2026

Carries RPH 1.2.2.5.02 "Stock" on Pi 1.10.0.

### Mended

- The Assistant opens on a standard RPE server even when you have no threads yet. Threads of no chat and threads of the current chat now appear in their own lists after a restart, without the “Assistant is not available here: unknown” banner.

## 3.2.2.5.04 "Esmeralda" (alpha), 16 Dec 2026

Carries RPH 1.2.2.5.02 "Stock" on Pi 1.10.0.

### Mended

- Remote recovery now recognizes the installed extension when Lumiverse adds cache keys and asset paths to its manifest response. This fixes “Cannot verify the installed manifest.” during setup and lets the monitor verify the extension after an update.

### To know before you update

If setup failed with that message, retry `rpe allow --recovery` from the updated extension with the same service name, account and data folder.

## 3.2.2.5.03 "Esmeralda" (alpha), 16 Dec 2026

Carries RPH 1.2.2.5.02 "Stock" on Pi 1.10.0.

### Mended

- On Linux, Update and service startup now accept files and folders writable by the service account’s private or primary group. RPE removes group and world write access from the copy it stages and leaves the extension’s files alone.

### To know before you update

If the older service still reports “Unsafe build entry.” after you update the extension in Lumiverse, run `rpe up --systemd` from the updated extension as the service account. Use the same Bun, service name and data folder as before.

## 3.2.2.5.02 "Esmeralda" (alpha), 16 Dec 2026

Carries RPH 1.2.2.5.02 "Stock" on Pi 1.10.0.

### Mended

- After a restart, an off-screen job can read the queue as it resumes without freezing the Jobs page or the end of a turn.
- Updates and recovery can tell when RPE is idle while the queue is loading. Running jobs still count as busy. Queued jobs count only when jobs are enabled and the queue is free to run.
- Local commands stay connected when RPE takes more than ten seconds to answer.

## 3.2.2.5.01 "Esmeralda" (alpha), 16 Dec 2026

Carries RPH 1.2.2.5.01 "Stock" on Pi 1.10.0.

### Mended

- Lumiverse staging can install the extension again without a “blocked frontend capabilities” error. The drawer and widgets now use Lumiverse’s `ctx.uuid.v4()` for operation IDs when available. The standalone web app and views without that helper use `crypto.getRandomValues`, which works over HTTP on a local network.
- The build now checks both the drawer and widget bundles for blocked UUID calls before shipping.

## 3.2.2.5.00 "Esmeralda" (alpha), 16 Dec 2026

Carries RPH 1.2.2.5.01 "Stock" on Pi 1.10.0.

**Added**

- Open **Live** on a phone or a desktop to see who is working, who is waiting and what each helper was asked to do. Follow the conversation at the table or inspect a window, the draft reply and the revisions of the outline.
- You can answer a question from an agent, choose **Go on** to leave the decision to them, or ask the Assistant to answer a particular question for you. Turn on **Ask at outline** if you want the Author to check with you before playing out a plan.
- You can retry a call or change the connection, model or effort for the next one. You can pause a lane, stop a session or send a message to a particular run.
- Select a saved record and ask the Assistant privately what a correction might affect. The preview leaves the story alone and says where the record runs out.

**Changed**

- The production workflow checks which version of the outline the company agreed on. When the plan changes, the Author locks the new version before releasing the reply.
- The status page identifies the running builds of both RPE and RPH. With your permission, a separate monitor can help you start a stopped service from Lumiverse.

**Mended**

- After a restart, a saved answer stays with the question that asked for it. Reopening an old question cannot answer a newer one.
- Undo on the GM’s desk checks the saved change and its receipt together. If someone has changed the same record since, Undo leaves their work in place.
- An out-of-character ruling can settle as soon as the Author records the answer. The Keeper still follows up when play changes the story, cast or world.
- A crowded scene can include many people and objects without losing the cast’s views from the turn folder.

**To know before you update**

Remote recovery needs a one-time enrollment for each account. As the service account, run `rpe status --data <folder>` and check the running service and account ID. Then run `rpe allow --recovery --name <name> --user <account-id> --data <folder>`, using the name between `rpe-` and `.service`. Check the recovery connection in Lumiverse. See [the installation guide](docs/install.md) for the checks and how to withdraw permission.

## 3.2.2.4.13 (patch of "Drogo", alpha), 15 Dec 2026

Carries RPH 1.2.2.4.21, a patch of "Michel Delving" (if you are updating from `3.2.2.4.00` or earlier, read **To know before you update** under `3.2.2.4.01` below).

**Changed**

- In the Assistant, you can follow each helper separately, live or when you come back. Where the record includes them, you can see the request, who or what the helper is waiting for, how long it has waited, and its answer or failure. A thinking summary appears only if the model provider supplied one. If you missed words while the answer was coming in, the live answer is marked incomplete until the saved answer arrives. You can answer an approval request only while that same question is still waiting in the saved record.
- A helper may get an outline of a long attachment instead of a full copy. The new guidance tells it to open the passages it needs and ask for anything missing. Update leaves your local guidance in place, so your own versions may still give the old instructions.

**Mended**

- The Assistant acknowledges your messages when they are saved, not when they are answered. Messages sent while it is busy keep their order across a restart. An agent waiting for a particular helper keeps waiting for that helper after a restart and can tell an interruption from an answer. Silence does not count as an answer.
- If a job repeats the same request for help with work still owed, it rejoins the work or gets the saved answer or refusal instead of starting a second job. The request counts once against the daily limit. If it never resumes, its reserved place can still count until it expires.
- When two people share a name, an edit must single one out before either record changes. A missing name no longer creates someone by mistake.
- When a reply changes, the Keeper corrects what each witness heard against the saved reply. Discarded words are not passed on to bystanders, and changing a line does not take away something a witness learned elsewhere.
- After an interruption, a missing answer need not mean that a story change or payment failed. The Assistant and Clerk can check the receipts for what was recorded. One payment listed under several replies is still one payment. If the books do not settle which debt it paid, the Clerk is told to flag it for checking rather than pay again.
- **Older changes** in World and **Older firings** in Rules now show the next page instead of repeating the first, and disappear at the end. Changing the value, turn or rule filter starts a fresh list.

## 3.2.2.4.12 (patch of "Drogo", alpha), 14 Dec 2026

Carries RPH 1.2.2.4.20, a patch of "Michel Delving" (if you are updating from `3.2.2.4.00` or earlier, read **To know before you update** under `3.2.2.4.01` below).

**Mended**

- In a long chat, asking what came due on a turn or looking up the history of a change could leave RPE unresponsive. You can now keep using RPE while it reads back through the chat, even just after a restart. If it cannot finish the read, you can try again without restarting RPE.
- When several things finished at once, RPE could still show work as owed after an agent had finished it.

## 3.2.2.4.11 (patch of "Drogo", alpha), 13 Dec 2026

Carries RPH 1.2.2.4.20, a patch of "Michel Delving" (if you are updating from `3.2.2.4.00` or earlier, read **To know before you update** under `3.2.2.4.01` below).

**Changed**

- **Updated built-in model catalogs (`GPT-6.3 Astra` and latest provider entries):** backported the `@earendil-works/pi-ai` `1.10.0` model catalogs onto RPH's `1.8.0` runtime so `gpt-6.3-astra` ("GPT-6.3 Astra", with its context limits and thinking-effort choices) appears natively in model dropdowns for **OpenAI**, **OpenAI Codex** (ChatGPT Plus/Pro OAuth), **Azure**, **OpenRouter**, and **Vercel AI Gateway**, alongside updated **OpenRouter**, **Bedrock**, **Fireworks**, **MiniMax**, **OpenCode**, **Radius**, **Together**, **Hugging Face**, **NVIDIA**, and **Baseten** model lists.

## 3.2.2.4.10 (patch of "Drogo", alpha), 13 Dec 2026

Carries RPH 1.2.2.4.19, a patch of "Michel Delving" (if you are updating from `3.2.2.4.00` or earlier, read **To know before you update** under `3.2.2.4.01` below).

**Added**

- **Connection model dropdowns, live model loading, and effort pickers across the UI:** every model-name field across Connections, Pictures, Agents (bulk edit, profile rows, agent settings, and key overrides), Settings (`agents.<definition>.model`, `profiles.<profile>.<selector>.model`, `embedding.model`, `pictures.model`, `rules.classifier.model`, and `rules.classifier.connection`), and Turn and Job **Resume on…** controls now pairs a connection-populated model dropdown and **Load models** button with direct manual typed input and thinking-effort choices.
- **Live provider `/models` discovery merged with built-in model catalogs:** loading models for a saved connection or unsaved connection draft queries the provider's live `/models` endpoint where available, merges newly discovered models with Pi's built-in catalog and per-model supported thinking-effort hints, and falls back cleanly to the built-in catalog when offline, keyless, or using OAuth sign-ins.

## 3.2.2.4.09 (patch of "Drogo", alpha), 13 Dec 2026

Carries RPH 1.2.2.4.18, a patch of "Michel Delving" (if you are updating from `3.2.2.4.00` or earlier, read **To know before you update** under `3.2.2.4.01` below).

**Changed**

- **Ledger-first mobile-safe Live page:** rebuilt the Live turn view around the turn ledger, lazy disclosure mounting, animation-frame scroll following, and bounded on-demand piece and job trace slices so watching long multi-agent turns and post-reply settling stays responsive and no longer crashes mobile browsers.
- **Dialogue craft guidance and balanced post-reply cast upkeep:** tightened `WRITING.md` against buried dialogue summaries, echoed player rulings, status-report replies, and muted scene regulars, declared `for.owed` on `co-writer`, and kept post-reply cast perception and memory passes at medium effort by default.

**Mended**

- **Standing narrator `for.part` context and `reply:part` voice fallbacks:** `write_reply` now wakes the standing narrator with `purpose: "part"` so `reply:part`, style, and instructions load over `as.session`, and `reply:part` falls back to on-stage characters, `told` notes, and compact `seed` temperament cues whenever a turn or swipe omits an `outline` window.
- **Post-reply main-thread fold elimination, canonical `owed` character keys, and bounded shutdown:** preserved turn-node fold caches across background job writes, moved remaining `Lore`, draft-answer, ledger-trace, and stage lookups off RPE's main thread, deduplicated `owed` character items to canonical `c-*` IDs, and bounded area stopping hooks during `app.close()` so self-restarts on Update complete cleanly.

## 3.2.2.4.08 (patch of "Drogo", alpha), 12 Dec 2026

Carries RPH 1.2.2.4.17, a patch of "Michel Delving" (if you are updating from `3.2.2.4.00` or earlier, read **To know before you update** under `3.2.2.4.01` below).

**Added**

- **In-flight Author steering and resume-with-steer:** added inline **Steer the Author** controls in the Play drawer and Turn detail view alongside Live, and an optional steer instruction box inside **Resume as it stood** so a stopped or failed turn can be given course-correction directions as it resumes.

**Changed**

- **Reply-first priority, promised-room play, and post-reply record gating:** updated shipped guidance across the company so pre-reply work covers only what the prose directly stands on, non-spatial `campfire` tables and spoken `line` turns play directly in staged or promised places without pre-reply 2D floorplan build-outs, and bulk `@keeper` and `@clerk` sweeps and deliveries stay strictly after `reply_release`.

**Mended**

- **Owner steers waking parked `listen` waits:** urgent owner messages to `@author` (or any working standing session) now wake parked `listen` calls immediately even when `from` or `until` filters wait on busy lanes or helpers.
- **Narrator `window:reply` drafts preserved over closing commentary:** when the narrator writes or edits a reply part through `window_write` on `reply` during `write_reply`, its closing summary message no longer overwrites the drafted prose.
- **Bounded `file_find` glob walks, off-thread `Lore` and `Ledger` promise folds, and `Seat.laid` alignment:** bounded `file_find` glob traversal by time, entry count and abort signal, moved `Lore` world-state lookups and `Ledger` promise reads onto worker-thread folds, and aligned `rph.said` inbox formatting and empty `toolsAdded` system entries across compaction and stretches.

## 3.2.2.4.07 (patch of "Drogo", alpha), 12 Dec 2026

Carries RPH 1.2.2.4.16, a patch of "Michel Delving" (if you are updating from `3.2.2.4.00` or earlier, read **To know before you update** under `3.2.2.4.01` below).

**Changed**

- **Leaf `task` helpers and inline query reads:** disposable `task` helpers now run as true leaf workers without `task` or `delegate` and read query answers up to `tools.readerInlineTokens` (32,000 tokens as shipped) inline in one call rather than paging through the 6,000-token standing-session door.

**Mended**

- **Parent-session helper deadlocks and helper-only `listen` wakes:** helpers started by a standing session can no longer deadlock waiting on their own parked parent session through `task`, `delegate`, `say` (`wait: true`), or `listen` (`until`), and `listen` with helper-only `until` targets returns as soon as those helpers finish rather than waiting on other busy sessions in the chat.

## 3.2.2.4.06 (patch of "Drogo", alpha), 12 Dec 2026

Carries RPH 1.2.2.4.15, a patch of "Michel Delving" (if you are updating from `3.2.2.4.00` or earlier, read **To know before you update** under `3.2.2.4.01` below).

**Mended**

- **Concurrent `listen` calls across agents in the same chat:** concurrent `listen` calls across two or more agents in the same chat (such as the Author waiting on company heads while a head waits on its own helpers) no longer enter a mutual wake loop that stalls the turn and RPE's HTTP loop.

## 3.2.2.4.05 (patch of "Drogo", alpha), 12 Dec 2026

Carries RPH 1.2.2.4.14, a patch of "Michel Delving" (if you are updating from `3.2.2.4.00` or earlier, read **To know before you update** under `3.2.2.4.01` below).

**Added**

- **Reader controls and low default reader effort:** shipped `tools.readerMinTokens` (2,500 tokens), `tools.readerInTasks` (`false`), `tools.readerInlineTokens` (32,000 tokens), `tools.readerMaxCalls` (6), `tools.readersAtOnce` (3), and `tools.readersPerStretch` (8) alongside low default reader effort, so short answers return directly without starting a reader, task helpers read in their own disposable window, readers up to 32,000 tokens answer in one tool-less call, and concurrent readers queue cleanly.
- **The `mend` purpose for character and supporting-group sessions:** added a `mend` purpose so standing character and supporting-group sessions can receive targeted repair passes without falling back to general settings.
- **`MemoryHigh` systemd soft memory bound:** emitted `MemoryHigh` at 80% of `MemoryMax` in RPE's generated systemd service unit so Linux reclaims memory smoothly before hitting the hard limit.

**Mended**

- **Chunked run traces and throttled Play/Live polling:** chunked stored run traces into 128-record pages and throttled Play and Live trace polling (with lightweight `trace=line` and `trace=none` turn reads) so long multi-agent turns no longer stall RPE's event loop or re-fetch full turn traces on reconnect.
- **Sub-agent seat eviction and byte-capped file and reader caches:** evicted finished sub-agents from seat memory immediately and byte-capped file and reader caches so long sessions keep memory bounded.
- **Direct worker-pool grep matching and enqueue-based timeouts:** ran pool `file_find` matching directly without nested regex worker round-trips and started worker-pool timeouts at enqueue so queued jobs cannot linger silently.
- **Off-main-thread cast and chat-range reads with cached historical folds:** offloaded cast, interface, and chat-range reads off RPE's main thread, cached costly settled historical folds, and sped up warm Lumiverse path checks without missing revision updates.
- **Pre-first-call abort classification:** classified external aborts that arrive before an agent's first model call as stopped rather than empty model failures.

## 3.2.2.4.04 (patch of "Drogo", alpha), 12 Dec 2026

Carries RPH 1.2.2.4.13, a patch of "Michel Delving" (if you are updating from `3.2.2.4.00` or earlier, read **To know before you update** under `3.2.2.4.01` below).

**Mended**

- **Parallel read queries, compact multi-person cast reads and fast Lumiverse database reads:** pure read-only host tools (such as `cast_query`, `world_query` and `story_query`) issued together in one response now run concurrently rather than one by one (while mutating reads such as `recall` stay serialized), parked `question:` reads reuse their fetched source across reader wakes instead of running the underlying query twice, multi-character `cast_query` calls with no specific `part` bound oversized carried files, base sections and verbose perception, history and knowledge lists so the `reader` receives a compact payload (while single-character and explicit-`part` calls remain verbatim), and Lumiverse SQLite message and breakdown reads avoid unnecessary full scans.
- **Bounded `turn:start` summaries, By-hand housekeeping and hidden stopped attempts:** large batches of recent world edits, ended jobs or lore notes on `turn:start` are capped inline with pointers to read the full records on demand rather than swelling the Author's prompt, **Housekeeping now → By hand** tidies character sessions and post-update older stretches cleanly while surfacing updated last-ordered timestamps on the Sessions page, and discarded turn folders left by stopped or unreleased attempts (along with off-path window calls) are hidden from agents' file tools while remaining intact on disk and leaving the live turn's own folder untouched.
- **Reader spilled-query access, 50-message chat stretches, quota cooldowns and deduplicated notices:** `reader` sub-runs can read spilled query attachments cleanly, standing chat stretches accommodate 50-message spans cleanly, long provider rate-limit quota cooldowns trip a circuit breaker instead of retrying repeatedly against an exhausted quota, retired-setting warnings are logged once per setting rather than repeating on every config read, and duplicate `.rules/consent.md` move notices between RPE and RPH are deduplicated.

## 3.2.2.4.03 (patch of "Drogo", alpha), 12 Dec 2026

Carries RPH 1.2.2.4.12, a patch of "Michel Delving" (if you are updating from `3.2.2.4.00` or earlier, read **To know before you update** under `3.2.2.4.01` below).

**Mended**

- **Standing cast sessions across swipes, housekeeping and off-turn upkeep:** swiping a turn after **Housekeeping now → By hand** or off-turn upkeep no longer drops the manual housekeeping checkpoint or fails to start cast sessions forked across conversations (and automatically heals sessions already left in that state on their next wake), off-turn stretches keep their place after the chat's active turn line without passing empty turn ids into file paths, stretch startup failures report their real cause to callers and the Turn ledger instead of `"it was stopped"`, **Housekeeping now → By hand** preserves post-update open scenes on upgraded chats, `play_carry` refuses pre-watermark turns cleanly while carrying `scene`-life shared windows on watermarked turns, and `@<CharacterName>` routes to active ensemble or understudy sessions.
- **Reader confinement, large JSON reads and tool reach:** removed default call caps from `reader` and `director`, confined `reader` in code strictly to its handed source paths while hiding unreachable `into` and nested `question` fields, hashed long tool-call cache filenames so large raw-JSON reads never hit OS filename limits, unlocked `reader` and doored/rescued query reads for ensemble and cast sessions without leaking `cache/given/` into lasting cast folders, pretty-printed structured JSON answers from `cast_query` and `story_query` so `reader` and `file_read` read bounded line ranges cleanly, and taught `file_find` (`grep`) to scan across lines longer than `grepLineChars`.
- **Where things live, `turn:start`, context views and precision:** added an explicit store-and-window routing guide across `ALL-AGENTS.md`, `LORE-INDEX.md`, `world_query`, `gap_check`, `window` and lane prompts (plus character-voice tool descriptions for `ensemble`), fixed `turn:start` so post-history preset injections never replace your message, capped ended-job report previews with `job_read` pointers, surfaced `cast.line` and `chat_read`/`chat_search` pointers on `turn:start`, wired live `briefing:lore-map` for `co-writer` (`for: lore`) and `reply:part` for delegated `editor`, placed `sandbox` at hand for table referees and `turn:owed(director)` on off-stage owed wakes, added `WORLD` to `co-gm` and `author/notebook/course` to `clerk`, supported `who` lists across `cast_query`, filtered stopwords and ranked top matches on `story_record` `near`, woke `co-writer` on `cast.objections: "revise"`, gated post-reply Clerk wakes on actual world movement, kept targeted `dream` fades from dimming unrelated weak memories, fixed `summary.usage` double-counting and compaction-save piece states, and updated Agents-page tool-right inspection for `reply_edit` and `session`.
- **Main-thread folds and turn-start responsiveness:** offloaded `sceneOpenedCarried`, `scenesOf`, `stagesAt`, `dreamDue`, `castClock`, `worldAt`, `build-further`, `promises` and `roll` off RPE's main thread (preserving untouched historical worker folds across concurrent tip writes without main-thread stalls), and cached watched definition and guidance reads across RPE and RPH (`FOLD_VERSION` unchanged at 8).

## 3.2.2.4.02 (patch of "Drogo", alpha), 11 Dec 2026

Carries RPH 1.2.2.4.11, a patch of "Michel Delving". Supersedes `3.2.2.4.01` with its source tag aligned across both repositories (if you are updating from `3.2.2.4.00` or earlier, read **To know before you update** under `3.2.2.4.01` below).

**Mended**

- **Organization links on promised entities** now check `acts_for` (the organization pack's representation relation) alongside `member_of`, `employed_by`, `leads` and `owns` when judging whether a promised person's organization ties are already recorded.
- **Publishing a cut** pushes the source repository before the install repository so a refused source check leaves both repositories unpushed.

## 3.2.2.4.01 (patch of "Drogo", alpha), 11 Dec 2026

Carries RPH 1.2.2.4.11, a patch of "Michel Delving".

**Added**

- **Each agent is a folder of small files, and its own files are the one home of its settings.** Every shipped agent under `guidance/.agents/` (and yours under `files/.agents/`, a character's `agents/` or a chat's `agents/`) splits into six YAML files (`agent.yml`, `config.yml`, `context.yml`, `tools.yml`, `permissions.yml`, `skills.yml`) and plain markdown parts (`identity.md`, `system-prompt.md`, scenario parts, and your own additive `<name>.md`), with shared defaults in `_all`, `_tier.head`, `_tier.cast`, `_lane.gm` and `_lane.build`, and multi-agent profiles in `.profiles/<slug>/`. Changing one key on the **Agents** or **Settings** page writes only that key, leaving our prose and future updates untouched. Scenario sections (`as.<way>`, `for.<purpose>`, `playing.user`, `session.<key>`) let one agent run with different models, tools, rights or context views by how and why it was started.
- **The Author now stands across turns, joined by the Co-writer and the Clerk.** The Author (`author`) is a standing session of the chat that keeps its plans in `author/notebook` and `author/scene` and wakes from a compact `turn:start` rather than re-reading the full prompt and briefing every turn. Two new standing lane heads join the GM, the director, the keeper and the narrator: the **Co-writer** (`co-writer`, formerly `author-assistant`), keeping story shape, lore, told beats (`plot` and `told`), raised improvisations and objections; and the **Clerk** (`clerk`), settling the world's record after a reply, delivering Promises, checking the books and building places further (`clerk/desk`). The GM's helper is now **Co-GM** (`co-gm`).
- **Played tables (`play/<name>`) and `look`.** The director and its referee helpers run played beats in turn windows `play/<name>` (with nested `play/<name>/<name>` windows for private knots and asides, using the skill `table`, which replaces `campfire`). Each character's session reads its spot through `look`, filtered in code by visibility rules and grid line-of-sight, and can reopen what reached it moment by moment after take-in with `self_read` `lived` (by scene, day or turn). `perceive` with `table` records an entire table's beats in one call while keeping asides private, and `perceive` with `landed` tells a window's members alone how a changed or dropped line landed.
- **Post-reply owed work, `turn.onNextMessage`, and the structured Turn page.** Once `reply_release` sends the reply, your chat is free while the keeper, Clerk and director settle what the turn owes in the background (`turn:owed`, `turn:staged`). Sending a new message while they are still working follows **When you write before the last turn is recorded** (`turn.onNextMessage`: `ask` as shipped, `wait`, or `go on`, which pauses owed work at its next call, keeps what it recorded, and finishes the rest after the new reply — nothing owed is ever dropped). The **Turn** page is now backed by a structured turn ledger (**Waiting on**, **The message**, **The outline**, **Work**, **The reply**, **Improvised**, **Trials**, **Promises**, **Owed**, **What landed otherwise**, **Said to each person**, **Written over a later turn** and **The engine's faults**), with **Go on**, **Record now** and **Stop what is owed**.
- **Look before making, six `improvise.*` boxes, trials, spots, Promises and building places further.** Agents check `near: true` before making new people, places or things (searching world records, place-bound lore, lore search and story records without writing anything) and mark what they make up as `improvised`, governed by `improvise.detail`, `improvise.things`, `improvise.past`, `improvise.lore`, `improvise.commitments` and `improvise.facts` (with **Accept**, **Mend** and **Strike** on the Turn page and under the reply when set to `asked`). Named `trial` sandboxes let the GM and referees run table beats or time spans without touching settled state (`keep` with `until` replays up to a beat with the same dice draws; `drop` leaves settled state untouched). `world:spot` and `stage` inspect and lay out a beat's spot (including spots along a route and interior grids on vehicles), marking unfinished detail as a **Promise** (`promise` / `deliver`) rather than guessing. **World → Overview** lists **Promised, and not yet built** (**Deliver now**), **Could be built further** (`worldState.buildFurther`, **Build further** and **Leave it**), and **Check the books**, and agents can log engine rough edges with `friction`.
- **Your character's understudy (`cast.understudy`), objections, and Cast upkeep presses.** `cast.understudy` (`spirit` as shipped; also `off`, `mind`, `free`) governs how far your own character is played when your message leaves room, carrying any earlier `cast.playerMind` choice and marking anything played for you on the reply and Turn page. `cast.objections` (`kept`, `ask`, `revise`) handles a character's objection to a told beat. The **Cast** page adds **Weigh what is carried** (each thing on a mind now keeps its `because` reason), **Go over what is known**, and **Prepare the understudy**.
- **Keeping played outcomes across a swipe (`play_carry`) and bounding off-stage tables (`offscreen.atOnce`).** On an `another-telling` swipe, `play_carry` carries the earlier attempt's pre-reply staged world state, dice draws, turn windows, table perceptions and cast play up to release without carrying the earlier prose or post-reply recording. `offscreen.atOnce` (1 as shipped) bounds concurrent off-stage tables while **Jobs at once** (`jobs.atOnce`) rises to 4.
- **Sessions page controls and Housekeeping now.** **Sessions** names every standing session by whom it plays or its lane (linking to Cast sheets), shows its held tokens against `sizes.tellTokens` and its largest items, offers **Speak to it**, **Ask it to put itself in order**, **Let go…**, **Hand off…**, **Pause**, **Resume** and **Stop**, and adds **Housekeeping now** for the whole chat: **By hand** folds earlier pieces (including pre-update pieces after an upgrade) down to named retrievable lines with zero model calls, and **By each session** asks each session to tidy itself in order (people first, heads next, the Author last).
- **One database per chat, full provider catalogue, money tracking, drawn pictures, deferred calls, code mode and MCP sign-in.** Built on Pi 1.8.0:
  - Every chat now keeps its sessions, standing sessions, jobs, talks and durable approvals in one SQLite database (`chats/<character>-<id>/<chat>-<id>/rph.sqlite`), carrying earlier per-session databases automatically on first open without modifying them; **Storage** adds **Compact database** and **Prune carried earlier databases**.
  - **Connections** offers every provider in the harness's catalogue dynamically with provider sign-in flows, per-connection price overrides and provenance, and a **Pictures** section (`pictures.*`) so agents granted the `draw` right can draw pictures for replies and the Turn page.
  - **Money in USD** (split into **Cached** and **Uncached**, **billed** vs **reckoned**, with **Pre-build** and **Unpriced** marked plainly) appears beside weighted tokens on **Turns**, **Usage**, **Live** and **Jobs**.
  - Background jobs and post-reply owed work can opt into lower-price deferred provider calls (`calls.deferred*`), external HTTP MCP servers support OAuth 2.1 browser and pasted-URL sign-in under **Server and service**, sandboxed **code mode** (`code-mode`, `codemode.*`) can be allowed via `rpe allow`, and `history.windowTokens` can bound prompt history in tokens alongside `history.window`.

**Changed**

- **Explicit rights on every writing tool** (`permissions.yml`): closing a right (`records.world`, `records.story`, `records.cast`, `reply.mend`, `reply.release`, `sessions.*`, `speak`, `start`, `windows`, `draw`) removes its tools from the agent's list and from `tool_search`, enforced in code.
- **The door on large answers and attachments** (`results.doorTokens`, 6,000 tokens as shipped): oversized reads enter context as one line and a short outline while the whole text stays in `cache/results/` for `file_read`, `question` (the reader now holds `file_read` and `file_find` to read large files in parts), `into` (writing straight into a shared window) or `whole: true`.
- **Part-by-part reply writing and streaming hold:** `write_reply` takes `beats`, `reply.partsAtOnce` (1 as shipped) bounds concurrent part writers, `reply.releaseParts` can stream finished parts out early, and when streaming is off `reply.wholeHoldSeconds` (540 seconds as shipped, replacing `lumiverse.reply.holdSeconds`) releases the chat connection cleanly with a notice while the turn keeps running (**Go on** on the Turn page brings the reply). `secrets.narrator.knowledge` and `secrets.narrator.secrets` now bind every writer of the telling — the narrator, the Author or a character.
- **Agents at once in a chat** (`limits.chat.agentsAtOnce`) is 16 as shipped (was 8), and an agent waiting on another holds no place meanwhile.
- **Weather, money and vehicles:** `weather_set` holds multi-stage weather patterns (`temp`, `until`, `stages`) and `weather_read` reads current and upcoming weather; `pay` reports the exact account and owner on line 1 and flags cross-party charges (`money_move`, `money_journal`, `order`, `calc`); vehicle reads support `tier`, tires, fluids, service history and `item_merge`.
- **Agents page inspector and Skills press:** opening an agent inspects all six folder parts by scenario, lists runs that fell back to general keys, offers **Add your own words** (`<name>.md`) ahead of **Replace ours**, and adds a one-press button on **Skills** (**Lay it before everyone who plays, leads, settles, tells or reads people**).

**Mended**

- **Interrupted turns, post-reply owed work, jobs and owner approvals survive restarts** in the chat's `rph.sqlite` database: open turns (standing-lead turns included) wait for **Go on** / **Resume** without replaying finished work or losing their Resume chip, post-reply owed work and resumable jobs continue automatically (deferring job startup until recovery completes so views calling `jobs.list()` never block recovery, and cleaning up pre-aborted job tasks), stopping or ending a resumed standing job after a restart aborts it cleanly, standing context windows reconcile across parallel tool-call restarts and multi-entry window edits without message mismatches, and approvals can be answered after a restart from the drawer, web app or CLI.
- **Live and Turn pages read directly from durable harness watches**, so opening a page after a restart shows active runs, parked waits and traces without writing duplicate `trace.jsonl` files.
- **Displaced off-stage jobs on a swipe or delete** are stopped as off-path rather than marked cancelled by you.
- **Standing window reads and `Housekeeping now` by hand** work immediately after an update or restart on carried earlier-build standing sessions before any new turn runs, and starting the next turn preserves the handoff instead of re-expanding pre-update views.
- **Standing failure notices, batched inbox turns, swipe answers, parked `listen`, stop controls, single-delivery `turn:start`, pure `ruling` turns, whole-range `file_read` slices, and off-thread folds:** `say` calls that fork a standing session onto a new conversation on a swipe or branch return the session's full answer, concurrent Pi Durable `listen` calls track resting state without mutual waits, a standing stretch that fails while handling a failure notice never wakes the notifying session back in a loop (and account-wide `402`/`401` errors or stopped helpers and stretches record their notice passively without waking resting sessions), post-reply closing lines to the resting Author wait passively for your next message while `turn:start` is delivered at most once per turn run, out-of-character `ruling` turns with no world, story or cast changes open no owed items and settle immediately on release, older unplaced inbox items batched with a new turn's words never cause the live turn or waited `say` calls to be dropped as off-path, **Turn → Stop** and **Sessions → Stop** halt turn-spawned jobs and disarm queued inbox waves cleanly without follow-up stretches, `take-in` items (carried-forward ones on the path included) close cleanly when a character has nothing new to write, promised rooms count built-in drawn fixtures, `file_read` with `how: "whole"` honors `start` and `end` line ranges, and `world:since`, `world:spot`, `offscreen:due` and `world_query` fold long historical fact chains off RPE's main thread without cache thrashing.

**To know before you update**

- Three forward database migrations (files, world trials and turn ledger / call pricing), with RPE's database backed up automatically first. **No chat is folded again** (`FOLD_VERSION` is unchanged), and no world pack version moved.
- **Per-agent settings are carried automatically on install** from `RPE-global.yml` and each character's or chat's `RPE.yml` into `.agents/<name>/` (or `agents/<name>/`) YAML files and `.profiles/<slug>/`. If any agent and scenario resolved differently, RPE shows a carry report with **Open the Agents page**. Your `cast.playerMind` choice is carried to `cast.understudy` (`spirit` when on, `off` when set off).
- **Whole-file agent definitions (`<name>.md` with a YAML header) you copied in an earlier build are never overwritten or deleted automatically.** Until you split them, they run on their earlier single-file text without the new company's standing Author, Co-writer, Clerk or `look`. At your first message in a chat that holds one, RPE names each such file and offers **Bring the files up to date** or **Play as they are**; on the **Files** and **Agents** pages you can press **Split into its own files** on one definition or **Bring all up to date**. If you added your own section to `ALL-AGENTS.md`, move your section into your own `files/ALL-AGENTS.md` and list `ALL-AGENTS` under `stack.layered` in `files/RPE-global.yml` so your words layer after the updated shipped file on every future update.
- **Shipped files and names that moved** (`author-assistant` → `co-writer`, `gm-assistant` → `co-gm`, `skills/campfire` → `skills/table`, `rules/consent` → `rules/improvising`, `invented` → `improvised`, `near` naming someone → `beside`) keep working through `guidance/moves/rpe.yml` until you carry your copies under **Updates under your own files** on the **Files** page.
- **Chats played on build 4 carry large standing session windows.** Each chat's earlier per-session databases are carried into its single `rph.sqlite` automatically when the chat opens (leaving the earlier files untouched until you press **Prune carried earlier databases** on **Storage**). Before sending your first message in a long build-4 chat, open **Sessions** and press **Housekeeping now → By hand**: it folds every pre-update piece (the open scene's among them) down to named retrievable lines with zero model calls so every person and head starts light on the new build.

## 3.2.2.4.00 "Drogo" (alpha), 6 Dec 2026

Carries RPH 1.2.2.4.03, a patch of "Michel Delving".

**Added**

- **A turn is played by a company.** The Author leads. The GM (the world), the director (the story's shape), the keeper (the record) and the narrator (the telling) each keep a session of the chat that goes on from its own work across turns. Assistants and an editor are started for one piece of work.
- **Five ways to run a turn**, which the composer's **Depth** offers: `line` (one character you trust answers in its own words), `scene` (something in the reply must be right, and nobody who matters makes a choice), `production` (the story turns: an outline, the characters playing what is theirs to decide, the narrator's telling, an editor's read), `skip` (time passes) and `ruling` (a question out of character).
- **The Cast page is a character's sheet**: who they are, how they look, how they speak, what they want, whom they know, what they remember, their casting, the notes kept on them, and the session that plays them, with its state, its own profile, your trust for `line`, and how their life off stage is kept.
- **Groups.** Supporting characters are played together by their group's session. One who comes to matter moves up to a session of their own, and a principal the story has left can be parked.
- **Off-screen life.** People out of the scene spend the same time: played with their own sessions, told in a few lines, left to the world's own step, or not kept. The settings under `offscreen` say which, and each character's sheet can say otherwise.
- **Realities linked.** A reality can be linked to another world or revision. The HUD and the Map name the reality you are in, and the World and GM pages mark a person who is away.
- **Revising a past turn** through the Assistant: the Author writes that turn again with your change, and its reply is added as a new swipe. Nothing is edited or deleted, and flipping the swipe back undoes it. The setting `turn.revise.reply` says where the text goes.
- **A character's mind is what is on it now.** Each thing on a character's mind has an id, and the character changes it or takes it off when it is no longer so; what happened to it is kept as a memory and nowhere else. It is shown the newest of its mind whole and a line for each of the rest (the setting `cast.mindTokens`), and reads the rest back when it needs it.
- **Put in order**, on the Cast page and through the Assistant: one job in which the agent that plays a character brings its whole record in order. It takes in what the character has perceived and not taken in, files what an earlier build left with it and marks each file filed, and goes through everything on its mind, keeping what is live, keeping what happened as memories and taking the rest off. One character, or every character with something waiting; the members of a group together, by their group's session. The Cast page says what waits for each. It runs as a job on your account, and only on your press.
- **One record for each character.** What a character knows is one list, the same for the Author, for the character itself and on the Cast page. What an earlier build recorded that it knows is in that list, marked carried until its record is put in order, when each such statement becomes an entry of its own and the plans that build still held open are closed. A character's history in the story is written when a scene closes, for each principal it changed something for, and the keeper is reminded of it in the turn that closes the scene. A character on stage whose base lacks a part (how they look, a few lines of their own) is named to the keeper, which draws it. A memory can say when it happened, so one filed from the past stands in the past.
- **Things at hand.** A definition can give its agent a thing as one line (what it is, its size, how to bring it whole) in place of laying it whole: `at-hand:` before its name in `given:`. The shipped character and ensemble are given your preset's style parts so, and read the parts on speech before their first words.
- **A Test press for the web search provider** on the Connections page, which says whether it answers and, where it does not, why.
- `cast_query` reads what was written in one turn (`turn`), for one character or for the whole cast in one call.
- The Assistant can free RPE's memory and start a chat's lore indexing, on your word.

**Changed**

- The depths `direct`, `assisted` and `full` are withdrawn; the five workflows stand in their place. A copy of your own of one of them stays yours, and the Files page lists it under **Updates under your own files**.
- The reminders of the record (perceptions, memory work, dreams, messages about to leave the prompt) go to the keeper, and the engine's to the GM.
- A take-in is refused only while a job is already taking in for that character or putting its record in order. On the Cast page the take-in press is for a character a session of its own plays (a principal, or a supporting character in no group); a member of a group is taken in by its group's session, never by a session of its own. In a turn the keeper is told which session plays each character that has something to take in, and the memory work of a group's members goes to their group's session when the scene closes.
- GM → Edits follows changes without Refresh, and the drawer's row of pages wraps.
- **A character is handed only what changed.** Each time a character is called on within its session it is handed what has reached it since, which stays with it from then on, and who is with it, what is on its mind, how it feels about them and what it has only where one of them changed; a thing that changed takes the place of the one before it. The GM, the director and the keeper are handed what is new since they last worked in the same way. Before, all of it was laid again at every call, and a session filled in a turn.
- Your preset's style parts no longer stand whole in a character's or an ensemble's opening on every call; a job in which a character takes in, settles its mind or dreams is not sent them at all.
- The Author holds `file_read` among its own tools. The mark on an agent's tool list (`tools.fixedTokens`) is 10,000 tokens as shipped, where it was 9,500; a value you set yourself stands.
- A reader's request is no longer written to the provider's cache, which nothing read.
- The Live page's caption for the Author, its assistants and the readers is "The Author and its staff".
- Play → Story no longer has the tab **What you know**: it showed the record of the build before this series, which nothing has written since.
- Every shipped text an agent reads says "the user" and "they" of you.

**Mended**

- Build's job view said Running after its job had ended.
- A stretch of a session's work that failed now says why on the Live page and on the sheet.
- **A character named by its name is one session.** Saying a name to a character's session, or naming it a member of a window, reached a second session keyed by the name, with none of its memory. A name now reaches the session of the character it names, and a name of nobody is answered with the nearest names.
- **Web search against a SearXNG provider** failed on every call: RPE now asks it for JSON and reads its results' excerpts, and a search that fails tells the agent and the log why.
- **Searching by meaning** failed on a chat that held one text longer than the embedding model takes: such a text is embedded from its start (the setting `embedding.inputTokens`), and where the model still refuses it, it is cut again and sent again.
- The narrator's second part of a reply found the provider's cache lapsed and sent its whole prompt again; the narrator is kept warm between parts. Its records name its tier and lane.
- A job's report was its answer to a reminder that reached it as it ended; an agent now ends again on its report.
- **A session grew by one more copy of anything its agent brought back into its window**, at every later call. It is there once.
- Taking in for a member of a group, from the Cast page or through the Assistant, started a session of that member's own beside its group's.
- An agent that spoke into a shared window with nobody else in it, and waited for an answer, waited until you spoke there or stopped the turn. It is told at once that its words woke nobody.
- The reminder of a write that names no source reached every agent of a turn for one agent's write, and each then worked again for nothing. An agent is told of its own writes alone.

**To know before you update**

- Two migrations (the cast's records and the turns'), with the database copied first. No chat is folded again.
- Copies of your own of shipped definitions keep the wording they were made from: the company reaches a chat only once the Files page's update of each copy is taken.
- **A chat played on earlier builds has records to put in order, and they stay as they are until you press Put in order.** Each character still carries the mind files and notes of the build before this series, never filed, and everything its agent ever set down as on its mind. From this build a character keeps its mind true as it plays; the Cast page says what waits for each and has the press. Until you press it, nothing of theirs is changed. A record is put in order by the session that plays the character: a principal's own, a supporting character's group's, or, for a supporting character in no group, the session of its own that has played it.
- **A supporting character in no group goes on being played by a session of its own**, the one earlier builds gave it: its reminders and its presses go to that session. Give it a group on the Cast page and its group's session plays it from then on. Known, and for the next build: once such a character has a group, an agent may still speak to its old session out of habit, and nothing yet sends those words to its group's session.
- **A session that began on an earlier build keeps what that build laid in it**, each view again at every call, until it is compacted or opened afresh. From this build on nothing is laid twice.
- **The Assistant no longer edits a character's mind through the GM page's tools** (`gm_mind_edit` is gone, from the command line and the MCP server too). That tool wrote a record of the build before this series, which no character has read since. On the Cast page, or by asking the Assistant, a thing on a character's mind, a memory, a knowledge entry or a feeling for someone is struck, and brought back the same way. The words of a thing on a mind or of a memory are the character's own, and nothing else rewrites them.
- **A SearXNG provider** answers at `/search`, with the JSON format switched on in its own settings. The Connections page's Test says whether yours does.

## 3.2.2.3.02 (patch, alpha), 3 Dec 2026

**Mended**

- RPE's pages in Lumiverse's drawer, and the way to update RPE on the **Runtime** page, work while RPE on the server still runs an older build than the extension. Runtime names both builds at its top; a page that needs the newer build says so in its place, and the other pages keep working.

## 3.2.2.3.01 (patch, alpha), 3 Dec 2026

**Mended**

- Someone who travels back to a reality comes back as the same person, never as a second one.

## 3.2.2.3.00 "Camellia" (alpha), 3 Dec 2026

Carries RPH 1.2.2.3.00 "Bucklebury".

**Added**

- **Each character has a session of its own.** A character the Author calls goes on from its own work, remembers the last time, and is given what is new. Its work follows the chat's path: a swipe or a delete takes back what it lived in that attempt. A restart loses nothing of it.
- **Agents speak to each other** and share named windows; the reply's draft is one of them.
- **Realities.** A chat can hold more than one reality, each with the world's whole state and its own clock. People travel between them, and the World, GM and Map pages look into any of them.
- Passing time can run the world's full step: routines, the world's processes, rules and tracks.
- **The Live page by session and lane**, with Pause, Let go, Stop and "Say to it" for a session.
- The Storage and Sessions pages list a chat's standing sessions and shared windows.
- The setting `limits.chat.agentsAtOnce`: how many agents work at once across a chat.

**Changed**

- The Author holds `agent_message` from its first call.
- The mark on an agent's own tools is 9,500 tokens, and the reply's tools do not count against it.

**Mended**

- A depth's workflow is loaded before it is followed, and each of its phases is marked.
- A turn's working files are named by their whole path.
- An open job's page reads the job again when its run ends.
- Files the operating system drops into folders are left out of every listing.

**To know before you update**

- Two migrations (the store's and the files'), with the database copied first; every chat's files are measured again once. No chat is folded again.

## 3.2.2.2.00 "Balbo" (alpha), 3 Dec 2026

Carries RPH 1.2.2.2.00 "Tuckborough".

**Added**

- **How a turn is run is a workflow**, a file of its own that you can read and change. The composer's **Depth** names one, and a turn that is not an ordinary one (a swipe, an edit, a deletion) has its own.
- **The Agents page by tier and lane**: what each agent is handed, a definition's whole form, one chat's own parts, and a grid of skills. A profile's rows pick agents by tier and lane.
- **The Rules and Files pages** say what each thing is for and where it is used, and a rule can name several agents.
- **Skills in brief.** A skill can stand before an agent as a short brief and be loaded whole when the work needs it.
- **Shipped files that moved are carried.** A copy of your own of a file an update moved is offered carried to its new name, at your press.

**Changed**

- Tool descriptions are short, and each tool's guide is read when it is needed.
- A long answer comes back as a receipt and a file.
- Work that can be done apart is given to parts, the mapper's and Build's jobs among it.
- A definition's header is written whole when you save it.

**Mended**

- What build 3.2.2.1.00's play found on the Agents, Turn and Play views.

## 3.2.2.1.00 "Adalgrim" (alpha), 3 Dec 2026

Carries RPH 1.2.2.1.00 "Bywater".

**Added**

- **Going on with a stopped turn.** A turn that a failure, a stop or a restart cut short is kept, and can be gone on with from where it stopped.
- **Profiles**: a named set of connection, model and effort that agents run on, with a Profiles page and a bulk edit of agents.
- **The Update checks first.** The Runtime page says how much room an update needs and how much the disk has; the new build is tried on a copy of your data before RPE restarts onto it; and the Files page lists your own files that stand behind a shipped file an update changed.

**Changed**

- The spoiler gates are gone from the pages.
- A lead is told when its guidance changed since its session opened.

**Mended**

- The heaviest folds no longer run on RPE's own thread.
- The Turn page's list of a turn's files failed while the turn was writing.
- Messages hidden inside the open scene were handed to agents.
- A Timelapse press carries its own stops and routine, and finds a stop anywhere in what falls due.
- A chat's prune of closed sessions keeps as many as the setting says, and says so.
- A character's agent can read its own answers that were cut short.
- A job whose agent's start is larger than its model has room for says so.
- The chat's reply box on a phone, and a crash of the browser tab.

**To know before you update**

- One migration (the files'), with the database copied first.
