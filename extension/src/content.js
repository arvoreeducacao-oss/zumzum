(function () {
  const ext = globalThis.browser || globalThis.chrome;
  const page = globalThis.AveiaMeetPage;
  const meetChat = globalThis.AveiaMeetChat;
  const LOOK_MS = 400;
  const BEAT_MS = 4000;
  const BATCH = 300;
  const session = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const turns = globalThis.AveiaSpeakerTurns.createTurns({ session });
  const chatFeed = globalThis.AveiaMeetChatFeed;
  const chat = chatFeed ? chatFeed.createChatFeed() : null;
  const CHAT_BATCH = 200;
  const CAPTION_BATCH = 100;
  const captionReader = globalThis.AveiaMeetCaptions;
  const captions = captionReader ? captionReader.createShadow({ doc: document, session, remember: captionReader.pageMemory(() => localStorage) }) : null;
  let readingCaptions = false;
  let recording = false;

  let sending = false;
  let consentBusy = false;
  let chatSending = false;

  const onCall = () => page.onCallPage(location.pathname);
  const left = () => onCall() && page.leftCall(document);
  const inCall = () => onCall() && !left() && page.inCall(document);

  function look() {
    const calling = inCall();
    if (captions) captions.tick({ wanted: readingCaptions, inCall: calling });
    if (!calling) { turns.closeAll(); return; }
    turns.observe(page.readSpeakers(document));
    if (chat) chat.observe(chatFeed.readChat(document, chat.knows));
  }

  async function sendChat(live) {
    if (!chat || live === null) return;
    if (!live) { chat.forget(); return; }
    const sent = chat.pending().slice(0, CHAT_BATCH);
    if (chatSending || sent.length === 0) return;
    chatSending = true;
    try {
      const said = await ext.runtime.sendMessage({ type: "aveia-chat", room: page.roomOf(location.pathname), messages: sent });
      if (said && said.recording) chat.settle(sent);
      else if (said && said.recording === false && !said.error) chat.forget();
    } catch {}
    chatSending = false;
  }

  function consentSeen(meetingId) {
    try { return sessionStorage.getItem(`aveia-consent-${meetingId}`) === "1"; } catch { return false; }
  }

  async function postConsent(offer) {
    const meetingId = String(offer.meetingId || "");
    if (consentBusy || !meetingId || !meetChat) return;
    consentBusy = true;
    try {
      if (!consentSeen(meetingId)) {
        try { sessionStorage.setItem(`aveia-consent-${meetingId}`, "1"); } catch {}
        await meetChat.postToChat(document, offer.message).catch(() => false);
      }
      await ext.runtime.sendMessage({ type: "aveia-consent-posted", meetingId }).catch(() => {});
    } finally { consentBusy = false; }
  }

  async function beat(gone) {
    if (sending && !gone) return;
    sending = true;
    const sent = recording ? turns.pending().slice(-BATCH) : [];
    const heard = captions ? captions.pending().slice(0, CAPTION_BATCH) : [];
    try {
      const said = await ext.runtime.sendMessage({ type: "aveia-speakers", room: page.roomOf(location.pathname), inCall: inCall(), left: left(), gone: gone === true, turns: sent, captions: heard });
      if (said && !said.unknown) recording = said.recording === true;
      if (said && said.recording) turns.settle(sent);
      else turns.forget();
      if (captions && said && !said.unknown) {
        readingCaptions = said.recording === true && said.readCaptions === true;
        if (said.recording) captions.settle(heard);
        else captions.forget();
      }
      if (said && said.consent) postConsent(said.consent);
      sendChat(said && said.unknown ? null : !!(said && said.recording));
    } catch {}
    sending = false;
  }

  setInterval(look, LOOK_MS);
  setInterval(() => { if (onCall()) beat(false); }, BEAT_MS);
  addEventListener("pagehide", () => {
    turns.closeAll();
    if (captions) captions.tick({ wanted: readingCaptions, inCall: true, flush: true });
    try { beat(true); } catch {}
  });
})();
