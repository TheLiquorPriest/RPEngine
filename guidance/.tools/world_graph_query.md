---
name: world_graph_query
description: "Inspect identities, relationships, positions and rule state at a chosen turn."
doing: "following connections"
arguments:
  rootEntityIds: "Starting identities for this inquiry."
  kinds: "Kinds of entities to include."
  hops: "How far to follow relationships."
  placeSubtreeId: "Restrict the view to one place and its descendants."
  blueprintFilter: "Limit components to the relevant Blueprints."
  asOfTurnSeq: "Read at this historical turn."
  facet: "Choose graph, spatial or, where authorized, tension_search."
---
Begin with the smallest useful set of roots. Follow custody separately from title and use the right era for an alias. For a journey, inspect the intervening portals as well as the endpoints. The tension_search facet is reserved to Author, GM and Co-Writer. A pressure found there is a possibility. It tells you nothing about what a person has heard.
