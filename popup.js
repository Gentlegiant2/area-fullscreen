"use strict";

const COMMAND = "select-area";
const keyBox = document.getElementById("key");
const msg = document.getElementById("msg");
let recording = false;

async function show() {
  const command = (await browser.commands.getAll()).find((c) => c.name === COMMAND);
  recording = false;
  keyBox.classList.remove("recording");
  keyBox.textContent = command.shortcut || "Not set";
}

// Turn a key press into the format Firefox expects, e.g. "Ctrl+Shift+F".
function keyName(e) {
  const code = e.code;
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^F([1-9]|1[0-2])$/.test(code)) return code;
  if (/^Arrow/.test(code)) return code.slice(5);
  const others = ["Comma", "Period", "Home", "End", "PageUp", "PageDown", "Space", "Insert", "Delete"];
  return others.includes(code) ? code : null;
}

document.getElementById("change").addEventListener("click", (e) => {
  e.target.blur();
  recording = true;
  msg.textContent = "";
  keyBox.classList.add("recording");
  keyBox.textContent = "Press the keys…";
});

document.addEventListener("keydown", async (e) => {
  if (!recording) return;
  e.preventDefault();
  if (e.key === "Escape") return show();

  const key = keyName(e);
  if (!key) return; // only a modifier so far, or an unsupported key

  const mac = navigator.platform.startsWith("Mac");
  const mods = [];
  if (e.ctrlKey) mods.push(mac ? "MacCtrl" : "Ctrl");
  if (e.altKey) mods.push("Alt");
  if (e.metaKey && mac) mods.push("Command");
  if (e.shiftKey) mods.push("Shift");

  const isFunctionKey = /^F\d+$/.test(key);
  if (!isFunctionKey && !mods.some((m) => m !== "Shift")) {
    msg.textContent = "Include Ctrl or Alt, or use an F-key.";
    return;
  }

  try {
    await browser.commands.update({ name: COMMAND, shortcut: [...mods, key].join("+") });
    msg.textContent = "Saved.";
  } catch (err) {
    msg.textContent = "Firefox won't accept that combination.";
  }
  show();
});

document.getElementById("reset").addEventListener("click", async () => {
  await browser.commands.reset(COMMAND);
  msg.textContent = "";
  show();
});

document.getElementById("start").addEventListener("click", async () => {
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  await browser.runtime.sendMessage({ type: "start", tabId: tab.id });
  window.close();
});

const slider = document.getElementById("zoomStep");
const zoomValue = document.getElementById("zoomValue");
const showZoom = () => (zoomValue.textContent = slider.value + "%");

browser.storage.local.get({ zoomStep: 15 }).then((v) => {
  slider.value = v.zoomStep;
  showZoom();
});
slider.addEventListener("input", () => {
  showZoom();
  browser.storage.local.set({ zoomStep: Number(slider.value) });
});

show();
