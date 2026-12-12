import { portraitStyles } from "../src/shared/portrait";
import { composePortraitPrompt } from "../src/server/prompts/registry";
import registry from "../src/server/prompts/prompts.private.json";

export const privatePortraitPrompts = portraitStyles.map(({ slug }) => composePortraitPrompt(registry, slug));

export const portraitPromptFixture = {
  "portrait.ai": "Portrait template: {{style}}",
  "brand.ai": "Shared signature.",
  portraitStyles: {
    "doodle-you": "Doodle including café and 星.",
    "paper-cut-collage": "Layered paper.",
    crayon: "Crayon drawing.",
  },
};
