import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";

export default tseslint.config(
  {
    ignores: [
      "dist/**",
      "node_modules/**",
      "research_notes/**",
      "reports/**",
      "docs/**",
      "test-results/**",
      ".wrangler/**",
      // Local working folders next to the code (not in git).
      "public-release-prep/**",
      "portfolio-screenshots/**",
      "portfolio-demo-song/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // partyserver's sql`...` tagged templates are statements, not unused expressions.
    rules: { "@typescript-eslint/no-unused-expressions": ["error", { allowTaggedTemplates: true }] },
  },
  {
    // Node scripts; the page code inside page.evaluate runs in the browser.
    files: ["scripts/**/*.mjs"],
    languageOptions: { globals: { console: "readonly", process: "readonly", location: "readonly", localStorage: "readonly" } },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    plugins: { "react-hooks": reactHooks },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
      // Browser edits go through shared/commands.ts: one transaction, one labelled undo step.
      "no-restricted-syntax": [
        "error",
        {
          selector: "CallExpression[callee.property.name='transact']",
          message: "Edit the project through a command in shared/commands/, not doc.transact.",
        },
      ],
    },
  },
);
