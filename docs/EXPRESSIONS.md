# Macros and audience previews

A macro fills in a name, value or passage when Studio renders a template. The result depends on the world, branch, turn and reader. Open **Workshop → Macro Lab → Edit Template** to try an example. Use **Preview As** to inspect it before putting it into a story.

## Start with a sentence

```text
{{pov.name}} returns to {{scene.place.name | "the landing"}}.
It is {{clock()}} in {{world.title}}.
```

Try it on a branch with a viewpoint character. Change the perspective and compare the results. Select a source chip to see where a value came from. The quoted fallback gives the sentence something to say when there is no visible place name.

| Expression | Purpose |
|---|---|
| `{{world.title}}` | The title of this world |
| `{{pov.name}}` | The current viewpoint character |
| `{{world.clock.weekday}}` | The story’s weekday |
| `{{scene.place.name \| trim \| title}}` | Trim whitespace, then apply title case |
| `{{known_name(entity=pilot)}}` | The name the reader knows for the entity `pilot` |
| `{{pronoun(pilot, "obj")}}` | That character’s object pronoun |
| `[[Signal Tower#Roof\|Upstairs]]` | A link with a shorter label |
| `{{wiki::Signal Tower#Roof}}` | Include the named Wiki section |
| `{{// editorial note}}` | A comment omitted from the result |

Replace the example names with ones in your world. Use the suggestions in the editor to find available symbols and Blueprint fields. Put a backslash before the opening braces to display a literal expression, as in `\{{pov.name}}`.

## Show a detail conditionally

```text
{{#if exists(pov.name)}}A note for {{pov.name}}.{{#else}}An unsigned note.{{/if}}
```

Pipes run from left to right. A fallback such as `{{value | "unknown"}}` lets you handle an absent value while preserving a real zero. The editor points out unknown symbols and malformed conditions. Use **Jump to token** to find the expression that needs attention.

## Protect a discovery

To limit a passage to characters who know it, use a secret block and choose names that resolve unambiguously in this world.

```text
The chart has a folded corner.
{{#secret known="Mira"}}The fold marks the second landing.{{/secret}}
```

1. Replace `Mira` with the intended character. Check the opening and closing marks. A comment does not establish a secret.
2. Preview the passage as that character and as someone outside the secret. Check **Spoiler-Safe** too. An owner with the curtain lifted can compare **Omniscient**.
3. Read the surrounding text, title and link labels for clues that give the answer away. Review any **Hidden in this preview** marks. Check the earlier turn as well if a character learned the fact later.

Keep the template descriptive. For a change to a counter, possession or rule, use a [Blueprint](world.md#keep-facts-and-rules-separate). If an imported expression tries to set a value, review the suggested field on the Drafting Table before deciding what the world should track.
