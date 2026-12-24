import { loadNote, saveNote } from "./storage";

const field = document.getElementById("note") as HTMLTextAreaElement;
loadNote().then((value) => (field.value = value));
field.addEventListener("input", () => saveNote(field.value));
