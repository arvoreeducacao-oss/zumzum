(function (root) {
  const ext = root.browser || root.chrome;
  const say = (name, ...parts) => ext.i18n.getMessage(name, parts) || name;

  function fill(doc) {
    doc.documentElement.lang = ext.i18n.getUILanguage();
    for (const el of doc.querySelectorAll("[data-text]")) el.textContent = say(el.dataset.text);
    for (const el of doc.querySelectorAll("[data-placeholder]")) el.placeholder = say(el.dataset.placeholder);
  }

  function hostOf(address) {
    try { return new URL(address).host; } catch { return ""; }
  }

  function accountLine(aveia) {
    if (!aveia.configured) return { text: say("account_no_server"), tone: "" };
    if (!aveia.access) return { text: say("account_no_access", hostOf(aveia.baseUrl)), tone: "warn" };
    if (aveia.available) return { text: aveia.email ? say("account_as", aveia.email) : say("account_on"), tone: "ok" };
    return aveia.expired ? { text: say("account_expired"), tone: "warn" } : { text: say("account_off"), tone: "" };
  }

  function showAccount({ aveia, line, connect, out, allow }) {
    const { text, tone } = accountLine(aveia);
    line.textContent = text;
    line.dataset.tone = tone;
    connect.hidden = !aveia.configured || !aveia.access || aveia.available;
    if (!connect.hidden) connect.href = aveia.connectUrl;
    out.hidden = !aveia.available;
    allow.hidden = !aveia.configured || !!aveia.access;
  }

  root.AveiaTexts = { say, fill, hostOf, showAccount };
})(globalThis);
