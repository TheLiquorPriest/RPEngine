// API §12.4. Embeddable entry points share the same streams and exit codes
// as the two independently packaged command-line programs.
export { runRpeCli, type RpeCliDeps } from "./rpe-cli";
export { runLumirpengineCli, type CliIo } from "./lumirpengine-cli";
