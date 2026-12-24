import { extensionApi } from "./runtime.js";

// A user can rebind or remove the manifest shortcut.
export async function showShortcut(element) {
  try {
    const commands = await extensionApi.commands.getAll();
    const binding = commands.find(({ name }) => name === "group-tabs")?.shortcut;
    element.hidden = !binding;
    if (binding) element.textContent = binding;
  } catch {
    // Keep the manifest default when the commands API is unavailable.
  }
}
