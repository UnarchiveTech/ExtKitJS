export async function loadNote(): Promise<string> {
  const { note } = await chrome.storage.local.get("note");
  return typeof note === "string" ? note : "";
}

export async function saveNote(value: string): Promise<void> {
  await chrome.storage.local.set({ note: value });
}
