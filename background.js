"use strict";

async function start(tabId) {
  try {
    await browser.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
    await browser.action.setBadgeText({ tabId, text: "" });
  } catch (err) {
    // Firefox blocks extensions on about: pages, addons.mozilla.org, the PDF viewer, etc.
    console.warn("Area Fullscreen can't run on this page:", err);
    await browser.action.setBadgeText({ tabId, text: "✕" });
  }
}

browser.commands.onCommand.addListener(async (command, tab) => {
  if (command !== "select-area") return;
  if (!tab) [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  start(tab.id);
});

browser.runtime.onMessage.addListener((msg, sender) => {
  if (msg.type === "start") return start(msg.tabId);

  // Full-screen the whole window (like F11). The previous state goes back to the
  // page, so it survives this background script being suspended.
  if (msg.type === "enter") {
    const id = sender.tab.windowId;
    return browser.windows.get(id).then(async (win) => {
      if (win.state !== "fullscreen") await browser.windows.update(id, { state: "fullscreen" });
      return win.state;
    });
  }
  if (msg.type === "exit" && msg.state !== "fullscreen") {
    return browser.windows.update(sender.tab.windowId, { state: msg.state });
  }
});
