import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { type Ctx, defineTool, READ_ONLY } from "./helpers.js";

/**
 * The skills in skills/ as plain MCP: a zoodex_guide tool and one prompt per skill.
 * Clients with native Agent Skills (Claude Code, Codex) load SKILL.md directly; clients without
 * them (ChatGPT, Claude Desktop, other MCP clients) get the same workflows through this tool.
 */

const SKILLS_DIR = fileURLToPath(new URL("../../skills/", import.meta.url));

export const GUIDE_TOPICS = {
  what_to_eat: "zoodex-what-to-eat",
  shopping_list_photo: "zoodex-shopping-list-photo",
  grocery_shopping: "zoodex-grocery-shopping",
  food_scoring: "zoodex-food-scoring",
  taste_profile: "zoodex-taste-profile",
} as const;
type Topic = keyof typeof GUIDE_TOPICS;

export function readSkill(topic: Topic): { description: string; body: string } {
  const raw = fs.readFileSync(`${SKILLS_DIR}${GUIDE_TOPICS[topic]}/SKILL.md`, "utf8");
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(raw);
  const front = m?.[1] ?? "";
  const body = (m?.[2] ?? raw).trim();
  const desc = /description:\s*>?\s*\n?([\s\S]*?)(?:\n\w+:|$)/.exec(front)?.[1]?.replace(/\s+/g, " ").trim() ?? "";
  return { description: desc, body };
}

export function registerGuideTools(ctx: Ctx) {
  const topics = Object.keys(GUIDE_TOPICS) as [Topic, ...Topic[]];

  defineTool(
    ctx,
    "zoodex_guide",
    {
      title: "Workflow guide",
      description:
        "Step-by-step instructions for a Zoodex task. Call this first when starting one of these, and follow it: " +
        "what_to_eat (personal meal recommendations -> order), shopping_list_photo (photo of a grocery list -> pick brands -> nearest store), " +
        "grocery_shopping (cheapest groceries per kg/litre), food_scoring (fair 0-100 food scores), taste_profile (learn/edit the user's taste).",
      input: { topic: z.enum(topics) },
      annotations: READ_ONLY,
    },
    async ({ topic }) => readSkill(topic).body,
  );

  for (const topic of topics) {
    let description = "";
    try {
      description = readSkill(topic).description;
    } catch {
      continue; // skills folder not shipped
    }
    ctx.server.registerPrompt(
      `zoodex_${topic}`,
      { title: `Zoodex: ${topic.replace(/_/g, " ")}`, description: description.slice(0, 500), argsSchema: { request: z.string().optional().describe("What the user asked for.") } },
      ({ request }) => ({
        messages: [
          {
            role: "user",
            content: { type: "text", text: `${readSkill(topic).body}\n\n---\nFollow the workflow above for this request: ${request ?? "(ask me what I need)"}` },
          },
        ],
      }),
    );
  }
}
