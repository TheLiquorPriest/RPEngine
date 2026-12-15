import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { priorRuntime } from "../../src/app/commands/swap-up";
import { driver } from "../../src/app/recovery/unit-install";
import { expect, test } from "bun:test";
import { configOf } from "../../src/app/config";

test("a config.json holding one connection id reads as a list of one, and the list as the list", () => {
  expect(configOf({ v: 1, lumiverse: { connection: "conn-a" } }, {}, "the old config").lumiverse.connections).toEqual(["conn-a"]);
  expect(configOf({ v: 1, lumiverse: { connection: null } }, {}, "the old config").lumiverse.connections).toEqual([]);
  expect(configOf({ v: 1, lumiverse: { connections: ["conn-a", "conn-b"] } }, {}, "the new config").lumiverse.connections).toEqual(["conn-a", "conn-b"]);
  expect(configOf({ v: 1 }, {}, "no config").lumiverse.connections).toEqual([]);
});

test("the previous runtime is bound to its config, installed script, selected unit and every effective command", async () => {
  const root = await mkdtemp(join(tmpdir(), "rpe-prior-"));
  try {
    const unit = "lumiah-reader.service";
    const script = join(root, "lumi_rp_engine", "lumiah.js");
    const file = join(root, unit);
    const config = join(root, "reader.json");
    const bun = process.execPath;
    const command = [bun, script, "serve", "--config", config].join(" ");
    await mkdir(join(root, "lumi_rp_engine"));
    await writeFile(script, "// disposable");
    await writeFile(config, "{}");
    await writeFile(file, "[Service]\nExecStart=" + command + "\n");
    const runtime = { service: { unit, script, file }, name: "reader", extension: "lumi_rp_engine" };
    const actions: string[] = [];
    let active = true, enabled = true, unexpected = false;
    const d = driver(async args => {
      if (args[0] === "stop") active = false;
      if (args[0] === "disable") enabled = false;
      if (args[0] !== "show") actions.push(args.join(" "));
      const fields = [
        "Id=" + unit, "FragmentPath=" + file, "LoadState=loaded", "Type=simple", "NeedDaemonReload=no", "DropInPaths=", "Job=", "Result=success",
        "UnitFileState=" + (enabled ? "enabled" : "disabled"), "ActiveState=" + (active ? "active" : "inactive"),
        "SubState=" + (active ? "running" : "dead"), "MainPID=" + (active ? 200 : 0), "InvocationID=" + (active ? "a".repeat(32) : ""),
        "ExecStart={ path=" + bun + " ; argv[]=" + command + " ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }",
      ];
      if (unexpected) fields.push("ExecStopPost=extra");
      return { code: 0, out: fields.join("\n"), err: "" };
    });
    d.process = async get => ({ pid: Number(get("MainPID")), invocation: get("InvocationID") });
    const bind = () => priorRuntime(d, runtime, bun, root, root, root, runtime.extension);
    runtime.service.unit = "lumiah-neighbour.service";
    await expect(bind()).rejects.toThrow();
    runtime.service.unit = unit;
    const prior = await bind();
    unexpected = true;
    await expect(prior.stop()).rejects.toThrow();
    expect(actions).toEqual([]);
    unexpected = false;
    await prior.stop();
    await prior.disable();
    expect(actions).toEqual(["stop lumiah-reader.service", "disable lumiah-reader.service"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
