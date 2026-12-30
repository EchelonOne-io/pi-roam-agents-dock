// What other plugins' server code adds to Agents Dock. A plugin in another repository names the registry the same way
// (`plugin("brandon.agents-dock").registry("kept-sessions", { version: 1 })`): it is found by its name.

import type { Ctx, PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { agentsDockPlugin } from "./plugin.ts";

/** Whether `session` must never be settled on Agents Dock's own account: not offered as settled, not auto-archived. */
export type KeepsSession = (session: string, ctx: Ctx<PiRoamPrincipal>) => Promise<boolean>;

/** Each plugin's say on which sessions stay. A person's own Archive, Delete and Settle still work on them. */
export const KeptSessions = agentsDockPlugin.registry<KeepsSession, readonly KeepsSession[]>("kept-sessions", {
	version: 1,
});
