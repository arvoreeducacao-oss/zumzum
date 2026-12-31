(function () {
  const ext = globalThis.browser || globalThis.chrome;
  const { fill, hostOf, showAccount } = globalThis.AveiaTexts;
  const at = (id) => document.getElementById(id);
  let server = "";

  function draw(state) {
    const aveia = (state && state.aveia) || {};
    server = aveia.baseUrl || "";
    at("aveia-host").textContent = hostOf(server);
    at("aveia-host").hidden = !server;
    showAccount({ aveia, line: at("aveia-say"), connect: at("aveia-connect"), out: at("aveia-out"), allow: at("aveia-allow") });
    at("aveia-choose").hidden = !!server;
    at("aveia-change").hidden = !server;
  }

  const look = (refresh) => ext.runtime.sendMessage({ type: "aveia-state", refresh }).then(draw, () => draw(null));
  const openOptions = async () => { await ext.runtime.openOptionsPage(); window.close(); };

  fill(document);
  at("aveia-choose").addEventListener("click", openOptions);
  at("aveia-change").addEventListener("click", openOptions);
  at("aveia-out").addEventListener("click", async () => draw(await ext.runtime.sendMessage({ type: "aveia-sign-out" })));
  at("aveia-allow").addEventListener("click", async () => {
    try { await ext.permissions.request({ origins: [globalThis.AveiaOrigin.patternOf(server)] }); } catch {}
    look(true);
  });
  look(true);
})();
