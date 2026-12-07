/** What an automation clip moves, in words: "Kick volume", "Insert 2 pan", "Insert 1 EQ high cut". */
import { parseAutoTarget } from "../../shared/automation";
import { deviceSpec, paramSpec } from "../../shared/devices";
import type { ProjectSnapshot } from "../../shared/doc";

export function automationLabel(target: string, p: Pick<ProjectSnapshot, "channels" | "mixer">): string {
  const t = parseAutoTarget(target);
  if (!t) return "Automation";
  const field = (f: "vol" | "pan") => (f === "vol" ? "volume" : "pan");
  if (t.kind === "channel") return `${p.channels.find((c) => c.ch === t.ch)?.name ?? "Channel"} ${field(t.field)}`;
  const track = p.mixer[t.n];
  const name = track?.name ?? `Insert ${t.n}`;
  if (t.kind === "mixer") return `${name} ${field(t.field)}`;
  const device = track?.effects[t.slot]?.device;
  const fx = device ? deviceSpec(device)?.name : null;
  const param = device ? paramSpec(device, t.param)?.name.toLowerCase() : t.param;
  return fx ? `${name} ${fx} ${param}` : `${name} slot ${t.slot + 1} (empty)`;
}
