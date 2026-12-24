import { saveNote } from "./storage";

chrome.runtime.onInstalled.addListener(() => {
  void saveNote("");
  console.log("installed on", process.env.VENDOR);
});
