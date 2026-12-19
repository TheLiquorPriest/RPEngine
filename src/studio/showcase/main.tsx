// Milestone A browser entry for /ui/ and #/showcase. UX-SPEC §§2–4.
import { render } from "preact";
import { ShowcaseApp } from "./ShowcaseApp";

render(<ShowcaseApp />, document.getElementById("studio")!);
