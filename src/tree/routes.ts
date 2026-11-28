// The Files and Storage pages' routes (plan §5, §14), in three groups: the files (`routes-files.ts`), the
// agents' suggestions (`routes-suggestions.ts`) and storage (`routes-storage.ts`). Every route is a page's:
// an agent has no way to them, and reaches the tree only through the file port, held to where it may
// write. Every path is a path of the chat's view, normalized and held inside the tree by the view
// (`locate`), links refused. Each route is declared in the route form with the shapes of `./shapes.ts`.

import { routeKit, type RouteKit, type TreeRoutesDeps } from "./route-kit";
import { fileRoutes } from "./routes-files";
import { storageRoutes } from "./routes-storage";
import { suggestionRoutes } from "./routes-suggestions";
import { yourFiles } from "./service";
import { storageService } from "./storage-service";

export type { TreeRoutesDeps };

/** The tree's routes; `kit` is what they work through (made from `deps` where none is given), which the area holds to give the same service to the Assistant's tools. */
export function treeRoutes(deps: TreeRoutesDeps, kit: RouteKit = routeKit(deps)) {
  const files = yourFiles(kit);
  return [...storageRoutes(kit, storageService(kit)), ...fileRoutes(kit, files), ...suggestionRoutes(kit, files)] as const;
}
