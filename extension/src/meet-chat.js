(function (root) {
  const CHAT_BUTTON = /(chat|conversa|mensagens|messages)/i;
  const CHAT_BOX = /(mensagem|message|mensaje)/i;
  const SEND_BUTTON = /(enviar|send)/i;
  const OPEN_WAIT_MS = 5000;
  const STEP_MS = 200;

  const visible = (el) => !!el && (el.offsetParent !== null || el.getClientRects().length > 0);
  const labelOf = (el) => `${el.getAttribute("aria-label") || ""} ${el.getAttribute("placeholder") || ""} ${el.getAttribute("data-tooltip") || ""}`;
  const pause = (ms) => new Promise((done) => setTimeout(done, ms));

  function chatBox(doc) {
    return [...doc.querySelectorAll("textarea")].find((box) => visible(box) && !box.disabled && CHAT_BOX.test(labelOf(box))) || null;
  }

  function chatButton(doc) {
    return [...doc.querySelectorAll("button[aria-label], [role='button'][aria-label]")].find((button) => visible(button) && CHAT_BUTTON.test(button.getAttribute("aria-label") || "")) || null;
  }

  function sendButton(doc, box) {
    let scope = box.parentElement;
    for (let depth = 0; scope && depth < 6; depth++, scope = scope.parentElement) {
      const found = [...scope.querySelectorAll("button[aria-label], [role='button'][aria-label]")].find((button) => visible(button) && SEND_BUTTON.test(button.getAttribute("aria-label") || ""));
      if (found) return found;
    }
    return null;
  }

  function typeInto(box, text) {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), "value");
    box.focus();
    if (setter && setter.set) setter.set.call(box, text); else box.value = text;
    box.dispatchEvent(new Event("input", { bubbles: true }));
    box.dispatchEvent(new Event("change", { bubbles: true }));
  }

  async function postToChat(doc, text, { wait = pause } = {}) {
    const message = String(text || "").trim();
    if (!message) return false;
    let box = chatBox(doc);
    let opened = null;
    if (!box) {
      opened = chatButton(doc);
      if (!opened) return false;
      opened.click();
      for (let waited = 0; !box && waited < OPEN_WAIT_MS; waited += STEP_MS) {
        await wait(STEP_MS);
        box = chatBox(doc);
      }
      if (!box) return false;
    }
    typeInto(box, message);
    await wait(STEP_MS);
    const send = sendButton(doc, box);
    if (send && !send.disabled && send.getAttribute("aria-disabled") !== "true") send.click();
    else box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true }));
    await wait(STEP_MS * 3);
    const sent = !box.value || !box.value.trim();
    if (opened && sent) opened.click();
    return sent;
  }

  const api = { postToChat, chatBox, chatButton, sendButton };
  root.AveiaMeetChat = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
