# Change how a story is told

Start with the narrowest change that fits your intention. A direction for tonight’s scene can stay on the branch. A preference you want in every world can live in your own global files.

## Choose where to make the change

| You want to change… | Go to |
|---|---|
| The emphasis of one scene, chapter or branch | **System → Prompt Studio → Director’s Note** |
| A role’s provider, model, effort or skills | **System → Agents & Profiles** |
| What a particular role reads | **System → Files** and the role’s guidance |
| A fact about the story | **Wiki** |
| A rule that changes the world | **Workshop → Blueprints** |
| How a value reads from different perspectives | **Workshop → Macro Lab** |

The Director’s Note goes to the Author, Narrator and GM. Select **This Scene**, **This Chapter** or **Whole Branch**, then save. For a scene about an argument at dinner, you might ask for more attention to where people sit and who can see the letter. Keep a character’s private knowledge in that character’s records.

## Work with guidance files

**System → Files** separates **Shipped [Read-Only]**, **User Global**, **World** and **Story Branch**. Check which story you have selected. Open the file you want to change and use **Load full file** if you are looking at only part of it.

Choose the destination under **Save override in**. **Copy to override** creates a local version and can replace an existing override at that level. Review the destination before confirming. Edit that version and choose **Save changes**. Check the result on a branch where you can try a turn safely.

For people reading the source, the defaults live in `guidance/`. Markdown carries the words a role reads. YAML holds structured settings.

| Location under `guidance/` | What lives there |
|---|---|
| `ALL-AGENTS.md` and `RPE-global.yml` | Shared guidance and global settings |
| `.agents/` | Role definitions and role-specific directions |
| `.prompts/` and `.rules/` | Reusable text and rules |
| `.skills/` and `.tools/` | Craft guidance and descriptions of available operations |
| `workflows/` | Directions for different situations during a turn |
| `probes/` | Text used when checking a connection or model’s behavior |

A role’s access still depends on its seat and the rules of the world. Giving it directions to look something up does not grant it access to a private fact.

## Understand a prompt preview

The inspector in **Prompt Studio** groups material by how often it changes. **Static** holds standing guidance and tool definitions. **Session-Stable** covers identity and enduring facts. **Scene-Stable** holds the place and relevant memories. **Volatile** carries the latest beat, clock and perceptions.

If you see a break in the cached prefix, check which block changed and whether a [macro](EXPRESSIONS.md) in it reads a changing value. Preview the result for the intended audience before saving. Keep the words needed for the story, even when they change every turn.

## Review an update

Open **Review shipped updates** in **Files**. Compare the updated default with your version. **Keep Mine** preserves the override. **Take Shipped** replaces it after confirmation. **Auto-Merge Clean** combines compatible edits. For a manual edit, read the combined file before choosing **Apply Merged**. Try the affected role again after merging.
