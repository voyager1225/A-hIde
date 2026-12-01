const textInput = document.getElementById("inputText");
const speedInput = document.getElementById("typingSpeed");
const humanizeInput = document.getElementById("humanizeTyping");
const levelInput = document.getElementById("humanizationLevel");
const startButton = document.getElementById("startWriting");
const status = document.getElementById("status");
const progressBar = document.getElementById("progressBar");
const progressText = document.getElementById("progressText");
const humanizationLevels = {
  light: { mistakeChance: 0.025, pauseScale: 0.5, delayVariation: 0.4 },
  medium: { mistakeChance: 0.057, pauseScale: 1, delayVariation: 0.7 },
  heavy: { mistakeChance: 0.1, pauseScale: 1.8, delayVariation: 1 }
};

const formatDuration = (milliseconds) => {
  const totalSeconds = Math.max(0, Math.round(milliseconds / 1000));
  if (totalSeconds < 60) {
    return `${totalSeconds}s`;
  }

  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}m ${seconds}s`;
};

const formatClockTime = (milliseconds) => {
  return new Date(Date.now() + milliseconds).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit"
  });
};

const estimateTypingTime = (text, wpm, humanize, level) => {
  const baseDelay = 60000 / wpm / 5;
  let total = text.length * baseDelay;

  if (humanize) {
    const { mistakeChance, pauseScale, delayVariation } = level;
    total *= 0.9 + delayVariation / 2;
    const estimatedMistakes = (text.match(/[A-Za-z]/g)?.length || 0) * mistakeChance;
    total += estimatedMistakes * 1200;

    for (const character of text) {
      if (character === " ") {
        const wordPauseChance = Math.min(1, 0.1 * pauseScale);
        const thinkingPauseChance = Math.min(1, 0.012 * pauseScale);
        total += 800 * wordPauseChance;
        total += 2750 * (1 - wordPauseChance) * thinkingPauseChance;
      } else if ([",", ";", ":"].includes(character)) {
        total += 500 * Math.min(1, 0.7 * pauseScale);
      } else if ([".", "!", "?"].includes(character)) {
        total += 750 * Math.min(1, 0.8 * pauseScale);
      }
    }
  }

  return total;
};

const updateHumanizationLevelState = () => {
  levelInput.disabled = !humanizeInput.checked;
};

humanizeInput.addEventListener("change", updateHumanizationLevelState);
updateHumanizationLevelState();

let startedAt = 0;
let estimatedDuration = 0;

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type !== "a-hide-progress") {
    return;
  }

  const percentage = Math.max(0, Math.min(100, message.percentage));
  progressBar.value = percentage;

  if (percentage > 0) {
    const elapsed = Date.now() - startedAt;
    const remaining = percentage >= 100
      ? 0
      : Math.max(0, elapsed * (100 / percentage - 1));
    progressText.textContent = `${percentage}% — about ${formatDuration(remaining)} remaining`;
  } else {
    progressText.textContent = "Starting...";
  }

  if (percentage >= 100) {
    status.textContent = "Finished typing.";
  }
});

startButton.addEventListener("click", async () => {
  const text = textInput.value;
  const wpm = Number(speedInput.value);
  const humanize = humanizeInput.checked;
  const humanization = humanizationLevels[levelInput.value] || humanizationLevels.medium;

  if (!text) {
    status.textContent = "Enter some text first.";
    textInput.focus();
    return;
  }

  if (!Number.isFinite(wpm) || wpm < 1 || wpm > 300) {
    status.textContent = "Use a typing speed from 1 to 300 WPM.";
    speedInput.focus();
    return;
  }

  estimatedDuration = estimateTypingTime(text, wpm, humanize, humanization);
  startedAt = Date.now();
  startButton.disabled = true;
  progressBar.hidden = false;
  progressBar.value = 0;
  progressText.textContent = "Starting...";
  status.textContent =
    `Estimated finish: ${formatClockTime(estimatedDuration)} ` +
    `(about ${formatDuration(estimatedDuration)})`;

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) {
      throw new Error("No active tab found.");
    }

    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      args: [text, wpm, humanize, humanization],
      func: async (content, wordsPerMinute, addHumanVariation, humanizationSettings) => {
        const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
        const target = document.activeElement;
        const isEditable =
          target &&
          (target.isContentEditable ||
            target instanceof HTMLTextAreaElement ||
            (target instanceof HTMLInputElement &&
              ["text", "search", "email", "url", "tel", "password"].includes(target.type)));

        if (!isEditable) {
          throw new Error("Click inside a text field in the page before starting.");
        }

        target.focus();

        const insertCharacter = (character) => {
          if (target instanceof HTMLTextAreaElement ||
              (target instanceof HTMLInputElement && ["text", "search", "email", "url", "tel", "password"].includes(target.type))) {
            const start = target.selectionStart ?? target.value.length;
            const end = target.selectionEnd ?? start;
            target.setRangeText(character, start, end, "end");
            target.dispatchEvent(new InputEvent("input", {
              bubbles: true,
              inputType: "insertText",
              data: character
            }));
            return { kind: "text-control", start, end: start + character.length };
          } else if (target.isContentEditable) {
            document.execCommand("insertText", false, character);
            const selection = window.getSelection();
            if (!selection?.rangeCount) {
              return null;
            }

            const caret = selection.getRangeAt(0);
            if (caret.collapsed && caret.startContainer.nodeType === Node.TEXT_NODE) {
              const offset = caret.startOffset;
              if (offset > 0) {
                const range = document.createRange();
                range.setStart(caret.startContainer, offset - 1);
                range.setEnd(caret.startContainer, offset);
                return { kind: "contenteditable", range };
              }
            }

            const beforeCaret = caret.cloneRange();
            beforeCaret.selectNodeContents(target);
            beforeCaret.setEnd(caret.startContainer, caret.startOffset);
            return {
              kind: "contenteditable",
              textOffset: Math.max(0, beforeCaret.toString().length - character.length)
            };
          }

          return null;
        };

        const correctCharacter = async (insertion, character) => {
          if (insertion?.kind === "text-control") {
            target.setRangeText("", insertion.start, insertion.end, "end");
            target.dispatchEvent(new InputEvent("input", {
              bubbles: true,
              inputType: "deleteContentBackward",
              data: null
            }));

            await sleep(200 + Math.random() * 300);
            target.setRangeText(character, insertion.start, insertion.start, "end");
            target.dispatchEvent(new InputEvent("input", {
              bubbles: true,
              inputType: "insertText",
              data: character
            }));
            return;
          }

          if (insertion?.kind !== "contenteditable") {
            return;
          }

          let range = insertion.range;
          if (!range || !target.contains(range.startContainer)) {
            const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
            let offsetRemaining = insertion.textOffset ?? 0;

            while (walker.nextNode()) {
              const node = walker.currentNode;
              if (offsetRemaining < node.textContent.length) {
                range = document.createRange();
                range.setStart(node, offsetRemaining);
                range.setEnd(node, Math.min(offsetRemaining + 1, node.textContent.length));
                break;
              }
              offsetRemaining -= node.textContent.length;
            }
          }

          if (!range || !target.contains(range.startContainer)) {
            return;
          }

          const selection = window.getSelection();
          selection.removeAllRanges();
          selection.addRange(range);

          if (!document.execCommand("delete")) {
            range.deleteContents();
            target.dispatchEvent(new InputEvent("input", {
              bubbles: true,
              inputType: "deleteContentBackward",
              data: null
            }));
          }

          await sleep(200 + Math.random() * 300);
          if (!document.execCommand("insertText", false, character)) {
            const caret = window.getSelection();
            const insertionRange = caret?.rangeCount
              ? caret.getRangeAt(0)
              : range;
            const replacement = document.createTextNode(character);
            insertionRange.insertNode(replacement);
            insertionRange.setStartAfter(replacement);
            insertionRange.collapse(true);
            caret?.removeAllRanges();
            caret?.addRange(insertionRange);
            target.dispatchEvent(new InputEvent("input", {
              bubbles: true,
              inputType: "insertText",
              data: character
            }));
          }
        };

        const keyboardNeighbors = {
          q: "wsa", w: "qeasd", e: "wrds", r: "etdf", t: "rygf",
          y: "tuhj", u: "yihk", i: "uojl", o: "ipkl", p: "ol",
          a: "qwsz", s: "awedxz", d: "serfcx", f: "drtgvc",
          g: "ftyhbv", h: "gyujnb", j: "huikmn", k: "jiolm",
          l: "kop", z: "asx", x: "zsdc", c: "xdfv", v: "cfgb",
          b: "vghn", n: "bhjm", m: "njk"
        };

        const mistype = (character) => {
          if (/[a-z]/.test(character)) {
            const neighbors = keyboardNeighbors[character] || "abcdefghijklmnopqrstuvwxyz";
            return neighbors[Math.floor(Math.random() * neighbors.length)];
          }
          if (/[A-Z]/.test(character)) {
            const lowercase = character.toLowerCase();
            const neighbors = keyboardNeighbors[lowercase] || "abcdefghijklmnopqrstuvwxyz";
            return neighbors[Math.floor(Math.random() * neighbors.length)].toUpperCase();
          }
          return null;
        };

        const baseDelay = 60000 / wordsPerMinute / 5;

        for (let index = 0; index < content.length; index += 1) {
          const character = content[index];

          if (
            addHumanVariation &&
            /[A-Za-z]/.test(character) &&
            Math.random() < humanizationSettings.mistakeChance
          ) {
            const wrongCharacter = Math.random() < 0.44
              ? (character === character.toUpperCase()
                ? character.toLowerCase()
                : character.toUpperCase())
              : mistype(character);
            if (wrongCharacter) {
              const insertion = insertCharacter(wrongCharacter);
              await sleep(500 + Math.random() * 700);
              await correctCharacter(insertion, character);
            } else {
              insertCharacter(character);
            }
          } else {
            insertCharacter(character);
          }

          let delay = baseDelay;
          if (addHumanVariation) {
            const pauseScale = humanizationSettings.pauseScale;
            delay *= 0.9 + Math.random() * humanizationSettings.delayVariation;

            if (character === " " && Math.random() < 0.1 * pauseScale) {
              delay += 500 + Math.random() * 600;
            } else if (
              [",", ";", ":"].includes(character) &&
              Math.random() < 0.7 * pauseScale
            ) {
              delay += 350 + Math.random() * 300;
            } else if (
              [".", "!", "?"].includes(character) &&
              Math.random() < 0.8 * pauseScale
            ) {
              delay += 500 + Math.random() * 500;
            } else if (
              character === " " &&
              Math.random() < 0.012 * pauseScale
            ) {
              delay += 1500 + Math.random() * 2500;
            }
          }

          await sleep(Math.max(10, delay));

          const percentage = Math.min(99, Math.round(((index + 1) / content.length) * 100));
          try {
            chrome.runtime.sendMessage({
              type: "a-hide-progress",
              percentage
            });
          } catch {
            // Progress updates are optional if the popup closes.
          }
        }
      }
    });

    progressBar.value = 100;
    progressText.textContent = "100% — complete";
    status.textContent = "Finished typing.";
  } catch (error) {
    status.textContent = error?.message || "Could not start typing.";
  } finally {
    startButton.disabled = false;
  }
});