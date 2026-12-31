import { defineState } from "@minimax/mcode-plugin-extension";

// Session-local and transient. No prompt, answer or tool content is stored.
export const state = defineState({
  reminder: { default: { language: "", pending: "", visible: false } },
});

declare module "@minimax/mcode-plugin-extension" {
  interface ExtensionStateRegistry {
    readonly spec: typeof state.spec;
  }
}
