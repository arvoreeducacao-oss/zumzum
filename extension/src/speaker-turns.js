(function (root) {
  const GAP_MS = 1500;
  const SHORTEST_MS = 250;
  const HELD_MAX = 2000;
  const BUFFER_MS = 2 * 60 * 1000;

  function createTurns({ now = Date.now, session = "" } = {}) {
    let count = 0;
    let turns = [];
    const open = new Map();

    function observe(speakers) {
      const at = now();
      const talking = new Set();
      for (const one of speakers || []) {
        if (!one || one.self || !one.speaking || !one.name || !one.id) continue;
        talking.add(one.id);
        const held = open.get(one.id);
        if (held && held.speaker === one.name && at - held.to <= GAP_MS) { held.to = at; continue; }
        if (held) { held.closed = true; open.delete(one.id); }
        const turn = { key: `${session}-${++count}`, speaker: one.name, participant: one.id, from: at, to: at, closed: false };
        turns.push(turn);
        open.set(one.id, turn);
      }
      for (const [id, turn] of open) {
        if (talking.has(id) || at - turn.to <= GAP_MS) continue;
        turn.closed = true;
        open.delete(id);
      }
      turns = turns.filter((turn) => !turn.closed || turn.to - turn.from >= SHORTEST_MS);
      if (turns.length > HELD_MAX) turns.splice(0, turns.length - HELD_MAX);
    }

    function pending() {
      return turns.filter((turn) => turn.to - turn.from >= SHORTEST_MS).map(({ key, speaker, participant, from, to }) => ({ key, speaker, participant, from, to }));
    }

    function settle(sent) {
      const done = new Map((sent || []).map((turn) => [turn.key, turn.to]));
      turns = turns.filter((turn) => !turn.closed || done.get(turn.key) !== turn.to);
    }

    function forget() {
      const edge = now() - BUFFER_MS;
      turns = turns.filter((turn) => !turn.closed || turn.to >= edge);
    }

    function closeAll() {
      for (const turn of open.values()) turn.closed = true;
      open.clear();
    }

    return { observe, pending, settle, forget, closeAll, get size() { return turns.length; } };
  }

  const api = { GAP_MS, SHORTEST_MS, BUFFER_MS, HELD_MAX, createTurns };
  root.AveiaSpeakerTurns = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
