// Handing work to the agent in the app's Agent panel.
import { host } from "../host";
import { CommandError, register } from "../registry";
import { WRITING_RULES } from "../../agent/instructions";

register({
  name: "agent.instructions",
  summary: `Send instructions to the user's local agent instead of drawing yourself (--live only, and only when the user wants that). The user checks them in the Agent panel and starts the run. ${WRITING_RULES}`,
  mutates: false,
  args: {
    type: "object",
    properties: { task: { type: "string", description: "What to draw, in a sentence or two." }, instructions: { type: "string", description: "The numbered steps, as plain text." } },
    required: ["task", "instructions"],
    additionalProperties: false,
  },
  run(_s, a) {
    const offer = host().offerInstructions;
    if (!offer) throw new CommandError("no_app", "This needs the open TemariCad window: use --live.");
    try {
      return offer(a.task, a.instructions);
    } catch (e) {
      throw new CommandError("no_result", (e as Error).message);
    }
  },
});
