const textInput = document.getElementById("inputText");
const speedInput = document.getElementById("typingSpeed");
const humanizeInput = document.getElementById("humanizeTyping");
const startButton = document.getElementById("startWriting");
const status = document.getElementById("status");
const progressBar = document.getElementById("progressBar");
const progressText = document.getElementById("progressText");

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

const estimateTypingTime = (text, wpm, humanize) => {
  const baseDelay = 60000 / wpm / 5;
  let total = text.length * baseDelay;

  if (humanize) {
    total *= 1.025;
    const estimatedMistakes = (text.match(/[A-Za-z]/g)?.length || 0) * 0.057;
    total += estimatedMistakes * 650;
    total += estimatedMistakes * (90 + 130) + estimatedMistakes * baseDelay;

    for (const character of text) {
      if (character === " ") {
        total += 215 * 0.06;
      } else if ([",", ";", ":"].includes(character)) {
        total += 215 * 0.7;
      } else if ([".", "!", "?"].includes(character)) {
        total += 360 * 0.8;
      }
    }
  }

  return total;
};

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

  estimatedDuration = estimateTypingTime(text, wpm, humanize);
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
      args: [text, wpm, humanize],
      func: async (content, wordsPerMinute, addHumanVariation) => {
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
          } else if (target.isContentEditable) {
            document.execCommand("insertText", false, character);
          }
        };

        const backspace = () => {
          if (target instanceof HTMLTextAreaElement ||
              (target instanceof HTMLInputElement && ["text", "search", "email", "url", "tel", "password"].includes(target.type))) {
            const end = target.selectionEnd ?? target.value.length;
            const start = target.selectionStart ?? end;

            if (start !== end) {
              target.setRangeText("", start, end, "end");
            } else if (end > 0) {
              target.setRangeText("", end - 1, end, "end");
            }

            target.dispatchEvent(new InputEvent("input", {
              bubbles: true,
              inputType: "deleteContentBackward"
            }));
          } else if (target.isContentEditable) {
            document.execCommand("deleteContentBackward", false);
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
        const mistakes = [];
        let editableStartOffset =
          target.selectionStart ??
          target.selectionEnd ??
          0;

        if (target.isContentEditable) {
          const selection = window.getSelection();
          const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
          if (range) {
            const beforeCaret = range.cloneRange();
            beforeCaret.selectNodeContents(target);
            beforeCaret.setEnd(range.startContainer, range.startOffset);
            editableStartOffset = beforeCaret.toString().length;
          } else {
            editableStartOffset = target.textContent?.length || 0;
          }
        }

        for (let index = 0; index < content.length; index += 1) {
          const character = content[index];

          if (addHumanVariation && /[A-Za-z]/.test(character) && Math.random() < 0.025) {
            const wrongCharacter = character === character.toUpperCase()
              ? character.toLowerCase()
              : character.toUpperCase();

            insertCharacter(wrongCharacter);
            mistakes.push({
              index,
              wrongCharacter,
              intendedCharacter: character
            });
          } else if (
            addHumanVariation &&
            /[a-zA-Z]/.test(character) &&
            Math.random() < 0.032
          ) {
            const wrongCharacter = mistype(character);
            if (wrongCharacter) {
              insertCharacter(wrongCharacter);
              mistakes.push({
                index,
                wrongCharacter,
                intendedCharacter: character
              });
            } else {
              insertCharacter(character);
            }
          } else {
            insertCharacter(character);
          }

          let delay = baseDelay;
          if (addHumanVariation) {
            delay *= 0.65 + Math.random() * 0.7;

            if (character === " " && Math.random() < 0.06) {
              delay += 150 + Math.random() * 280;
            } else if ([",", ";", ":"].includes(character) && Math.random() < 0.7) {
              delay += 130 + Math.random() * 170;
            } else if ([".", "!", "?"].includes(character) && Math.random() < 0.8) {
              delay += 220 + Math.random() * 350;
            }
          }

          await sleep(Math.max(10, delay));

          const percentage = Math.round(((index + 1) / content.length) * 100);
          try {
            chrome.runtime.sendMessage({
              type: "a-hide-progress",
              percentage
            });
          } catch {
            // Progress updates are optional if the popup closes.
          }
        }

        if (addHumanVariation && mistakes.length > 0) {
          await sleep(350 + Math.random() * 700);

          const sortedMistakes = [...mistakes].sort((a, b) => b.index - a.index);

          for (let mistakeIndex = 0; mistakeIndex < sortedMistakes.length; mistakeIndex += 1) {
            const mistake = sortedMistakes[mistakeIndex];
            const absoluteIndex = editableStartOffset + mistake.index;

            if (target instanceof HTMLTextAreaElement ||
                (target instanceof HTMLInputElement &&
                  ["text", "search", "email", "url", "tel", "password"].includes(target.type))) {
              target.setSelectionRange(absoluteIndex, absoluteIndex + 1);
              target.setRangeText(
                mistake.intendedCharacter,
                absoluteIndex,
                absoluteIndex + 1,
                "end"
              );
              target.dispatchEvent(new InputEvent("input", {
                bubbles: true,
                inputType: "insertReplacementText",
                data: mistake.intendedCharacter
              }));
            } else if (target.isContentEditable) {
              const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
              let offsetRemaining = absoluteIndex;
              let textNode = null;
              let localOffset = 0;

              while (walker.nextNode()) {
                const currentNode = walker.currentNode;
                if (offsetRemaining <= currentNode.textContent.length) {
                  textNode = currentNode;
                  localOffset = offsetRemaining;
                  break;
                }
                offsetRemaining -= currentNode.textContent.length;
              }

              if (textNode) {
                const range = document.createRange();
                range.setStart(textNode, localOffset);
                range.setEnd(textNode, Math.min(localOffset + 1, textNode.textContent.length));
                range.deleteContents();
                const replacementNode = document.createTextNode(mistake.intendedCharacter);
                range.insertNode(replacementNode);

                const caret = document.createRange();
                caret.setStartAfter(replacementNode);
                caret.collapse(true);
                const selection = window.getSelection();
                selection.removeAllRanges();
                selection.addRange(caret);
                target.dispatchEvent(new InputEvent("input", {
                  bubbles: true,
                  inputType: "insertReplacementText",
                  data: mistake.intendedCharacter
                }));
              }
            }

            await sleep(90 + Math.random() * 260);

            const correctionProgress = 100 - (
              (((sortedMistakes.length - mistakeIndex - 1) / sortedMistakes.length) * 100) * 0.08
            );
            try {
              chrome.runtime.sendMessage({
                type: "a-hide-progress",
                percentage: Math.min(100, Math.round(correctionProgress))
              });
            } catch {
              // Progress updates are optional if the popup closes.
            }
          }

          chrome.runtime.sendMessage({
            type: "a-hide-progress",
            percentage: 100
          }).catch(() => {});
        }
      }
    });

    status.textContent = "Finished typing.";
  } catch (error) {
    status.textContent = error?.message || "Could not start typing.";
  } finally {
    startButton.disabled = false;
  }
});