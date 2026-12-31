(function () {
  const ext = globalThis.browser || globalThis.chrome;
  const PT = /^pt/i.test(navigator.language || "");
  const SAY = PT
    ? {
      lead: "Dá nome a quem fala nas reuniões do Google Meet que o ZumZum grava.",
      aveiaAs: (email) => (email ? `Conectada como ${email}` : "Conectada"), aveiaNone: "Ainda não conectada.", aveiaOff: "Esta instalação não tem um endereço do ZumZum configurado.", aveiaExpired: "A conexão expirou.", connect: "Entrar no ZumZum para conectar", out: "Desconectar",
      how: "Como funciona", howSay: "Grave a reunião pelo app do ZumZum no computador ou pela Nova gravação do site. Durante a gravação, a extensão vê no Meet quem está falando e lê a legenda, que fica escondida. Ela manda o nome, o horário e o texto da legenda. Ela não grava áudio, e a legenda desliga quando a gravação para.",
      localTitle: "Desenvolvimento", localOff: "Para conectar a um ZumZum rodando em localhost, permita o acesso e abra /conectar-extensao nele.", localOn: "Acesso a localhost permitido. Abra /conectar-extensao no ZumZum local para conectar.", localAllow: "Permitir localhost"
    }
    : {
      lead: "Names who speaks in the Google Meet calls ZumZum records.",
      aveiaAs: (email) => (email ? `Connected as ${email}` : "Connected"), aveiaNone: "Not connected yet.", aveiaOff: "This install has no ZumZum address configured.", aveiaExpired: "The connection expired.", connect: "Sign in to ZumZum to connect", out: "Disconnect",
      how: "How it works", howSay: "Record the meeting with the ZumZum desktop app or with New recording on the site. While it records, the extension sees in Meet who is speaking and reads the captions, which stay hidden. It sends the name, the time and the caption text. It does not record audio, and the captions turn off when the recording stops.",
      localTitle: "Development", localOff: "To connect to a ZumZum running on localhost, allow the access and open /conectar-extensao on it.", localOn: "Access to localhost allowed. Open /conectar-extensao on the local ZumZum to connect.", localAllow: "Allow localhost"
    };
  const at = (id) => document.getElementById(id);
  const LOCAL = globalThis.AveiaOrigin ? globalThis.AveiaOrigin.LOCAL_PATTERNS : ["http://localhost/*", "http://127.0.0.1/*"];
  const wanted = () => (ext.scripting || !ext.contentScripts ? { origins: LOCAL, permissions: ["scripting"] } : { origins: LOCAL });

  function draw(state) {
    const aveia = (state && state.aveia) || {};
    at("aveia-say").textContent = aveia.available ? SAY.aveiaAs(aveia.email) : aveia.configured === false ? SAY.aveiaOff : aveia.expired ? SAY.aveiaExpired : SAY.aveiaNone;
    at("aveia-connect").hidden = !!aveia.available || !/^https?:\/\//.test(aveia.connectUrl || "");
    if (!at("aveia-connect").hidden) at("aveia-connect").href = aveia.connectUrl;
    at("aveia-out").hidden = !aveia.available;
  }

  async function drawLocal() {
    let allowed = false;
    try { allowed = await ext.permissions.contains(wanted()); } catch {}
    at("local-say").textContent = allowed ? SAY.localOn : SAY.localOff;
    at("local-allow").hidden = allowed;
  }

  at("lead").textContent = SAY.lead;
  at("how-title").textContent = SAY.how;
  at("how-say").textContent = SAY.howSay;
  at("aveia-connect").textContent = SAY.connect;
  at("aveia-out").textContent = SAY.out;
  at("local-title").textContent = SAY.localTitle;
  at("local-allow").textContent = SAY.localAllow;
  at("aveia-out").addEventListener("click", async () => draw(await ext.runtime.sendMessage({ type: "aveia-sign-out" })));
  at("local-allow").addEventListener("click", async () => {
    try { await ext.permissions.request(wanted()); } catch {}
    try { await ext.runtime.sendMessage({ type: "aveia-local" }); } catch {}
    drawLocal();
  });
  ext.runtime.sendMessage({ type: "aveia-state", refresh: true }).then(draw, () => draw(null));
  drawLocal();
})();
