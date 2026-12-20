// UX §§1.3, 7.5 and 9.15. Mount the signed-in Studio using the same public entry and landmarks.
import { render } from "preact";
import { Studio } from "./index";
document.title="RPE Studio";
render(<Studio />,document.getElementById("studio")!);
