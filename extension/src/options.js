(function () {
  const ext = globalThis.browser || globalThis.chrome;
  const { say, fill, hostOf, showAccount } = globalThis.AveiaTexts;
  const { originOf, patternOf } = globalThis.AveiaOrigin;
  const at = (id) => document.getElementById(id);
  const WRONG = { offline: "server_offline", stranger: "server_stranger", "no-access": "server_no_access" };
  let server = "";
  let busy = false;

  const typed = () => at("server").value.trim();

  function speak(text, tone = "") {
    at("server-said").textContent = text;
    at("server-said").dataset.tone = tone;
    at("server").setAttribute("aria-invalid", String(tone === "bad"));
  }

  function drawButton() {
    at("server-use").disabled = busy || !typed() || (!!server && originOf(typed()) === server);
  }

  function draw(state) {
    const aveia = (state && state.aveia) || {};
    server = aveia.baseUrl || "";
    at("account").hidden = !server;
    at("server-none").hidden = !!server;
    showAccount({ aveia, line: at("account-say"), connect: at("account-connect"), out: at("account-out"), allow: at("account-allow") });
    drawButton();
  }

  const look = async () => {
    const state = await ext.runtime.sendMessage({ type: "aveia-state", refresh: true }).catch(() => null);
    draw(state);
  };

  const request = async (origin) => {
    try { return await ext.permissions.request({ origins: [patternOf(origin)] }); } catch { return false; }
  };

  async function choose(origin) {
    if (!(await request(origin))) return { ok: false, error: "no-access" };
    speak(say("server_checking"));
    return ext.runtime.sendMessage({ type: "aveia-use-server", address: origin });
  }

  async function submit(event) {
    event.preventDefault();
    if (busy || !typed()) return;
    const origin = originOf(typed());
    if (!origin) { speak(say("server_invalid"), "bad"); return; }
    busy = true;
    drawButton();
    speak("");
    const used = await choose(origin).catch(() => null);
    busy = false;
    if (used && used.state) draw(used.state);
    else drawButton();
    if (used && used.ok) {
      at("server").value = hostOf(origin);
      speak(say("server_changed", hostOf(origin)), "ok");
      drawButton();
      at("account-connect").focus();
      return;
    }
    speak(used && WRONG[used.error] ? say(WRONG[used.error], hostOf(origin)) : say("server_failed"), "bad");
    at("server").focus();
  }

  fill(document);
  document.title = say("options_title");
  at("server").addEventListener("input", () => { speak(""); drawButton(); });
  at("server-form").addEventListener("submit", submit);
  at("account-out").addEventListener("click", async () => draw(await ext.runtime.sendMessage({ type: "aveia-sign-out" })));
  at("account-allow").addEventListener("click", async () => { await request(server); look(); });
  ext.storage.onChanged.addListener((changes, name) => { if (name === "local" && changes.aveia && !busy) look(); });
  look().then(() => {
    at("server").value = hostOf(server);
    drawButton();
    if (!server) at("server").focus();
  });
})();
