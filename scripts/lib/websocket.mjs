import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";

const HANDSHAKE_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_MESSAGE_BYTES = 1024 * 1024;

export const OPCODE = { continuation: 0x0, text: 0x1, binary: 0x2, close: 0x8, ping: 0x9, pong: 0xa };

export function acceptKey(key) {
  return createHash("sha1").update(`${key}${HANDSHAKE_GUID}`).digest("base64");
}

export function encodeFrame(opcode, payload) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload ?? "");
  const length = body.length;
  const header = length < 126 ? Buffer.alloc(2) : length < 65536 ? Buffer.alloc(4) : Buffer.alloc(10);
  header[0] = 0x80 | opcode;
  if (length < 126) {
    header[1] = length;
  } else if (length < 65536) {
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  return Buffer.concat([header, body]);
}

export function decodeFrames(buffer) {
  const frames = [];
  let offset = 0;
  while (buffer.length - offset >= 2) {
    const first = buffer[offset];
    const second = buffer[offset + 1];
    const masked = (second & 0x80) !== 0;
    let length = second & 0x7f;
    let cursor = offset + 2;
    if (length === 126) {
      if (buffer.length - cursor < 2) break;
      length = buffer.readUInt16BE(cursor);
      cursor += 2;
    } else if (length === 127) {
      if (buffer.length - cursor < 8) break;
      const long = buffer.readBigUInt64BE(cursor);
      if (long > BigInt(MAX_MESSAGE_BYTES)) throw new Error("frame too large");
      length = Number(long);
      cursor += 8;
    }
    if (length > MAX_MESSAGE_BYTES) throw new Error("frame too large");
    const maskBytes = masked ? 4 : 0;
    if (buffer.length - cursor < maskBytes + length) break;
    const mask = masked ? buffer.subarray(cursor, cursor + 4) : null;
    cursor += maskBytes;
    const payload = Buffer.from(buffer.subarray(cursor, cursor + length));
    if (mask) for (let index = 0; index < payload.length; index += 1) payload[index] ^= mask[index % 4];
    frames.push({ fin: (first & 0x80) !== 0, opcode: first & 0x0f, masked, payload });
    offset = cursor + length;
  }
  return { frames, rest: buffer.subarray(offset) };
}

export class WebSocketConnection extends EventEmitter {
  constructor(socket) {
    super();
    this.socket = socket;
    this.pending = Buffer.alloc(0);
    this.fragments = null;
    this.closed = false;
    socket.on("data", (chunk) => this.receive(chunk));
    socket.on("close", () => this.finish(1006));
    socket.on("error", () => this.finish(1006));
  }

  receive(chunk) {
    this.pending = Buffer.concat([this.pending, chunk]);
    let decoded;
    try {
      decoded = decodeFrames(this.pending);
    } catch {
      this.close(1009, "too large");
      return;
    }
    this.pending = Buffer.from(decoded.rest);
    for (const frame of decoded.frames) this.handle(frame);
  }

  handle(frame) {
    if (!frame.masked) {
      this.close(1002, "unmasked");
      return;
    }
    if (frame.opcode === OPCODE.ping) {
      this.write(OPCODE.pong, frame.payload);
      return;
    }
    if (frame.opcode === OPCODE.pong) return;
    if (frame.opcode === OPCODE.close) {
      this.close(frame.payload.length >= 2 ? frame.payload.readUInt16BE(0) : 1000);
      return;
    }
    if (frame.opcode === OPCODE.text || frame.opcode === OPCODE.binary) {
      this.fragments = { opcode: frame.opcode, parts: [frame.payload] };
    } else if (frame.opcode === OPCODE.continuation && this.fragments) {
      this.fragments.parts.push(frame.payload);
    } else {
      return;
    }
    if (!frame.fin) return;
    const message = Buffer.concat(this.fragments.parts);
    const binary = this.fragments.opcode === OPCODE.binary;
    this.fragments = null;
    this.emit("message", binary ? message : message.toString("utf8"), binary);
  }

  write(opcode, payload) {
    if (this.closed || this.socket.destroyed) return;
    this.socket.write(encodeFrame(opcode, payload));
  }

  send(data) {
    if (typeof data === "string") this.write(OPCODE.text, data);
    else this.write(OPCODE.binary, data);
  }

  ping() {
    this.write(OPCODE.ping, Buffer.alloc(0));
  }

  close(code = 1000, reason = "") {
    if (this.closed) return;
    const payload = Buffer.alloc(2 + Buffer.byteLength(reason));
    payload.writeUInt16BE(code, 0);
    payload.write(reason, 2);
    this.write(OPCODE.close, payload);
    this.socket.end();
    this.finish(code);
  }

  finish(code) {
    if (this.closed) return;
    this.closed = true;
    this.emit("close", code);
  }
}

export function upgradeToWebSocket(request, socket) {
  const key = request.headers["sec-websocket-key"];
  const upgrade = String(request.headers.upgrade ?? "").toLowerCase();
  if (typeof key !== "string" || upgrade !== "websocket") {
    socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
    return null;
  }
  socket.setNoDelay(true);
  socket.write(["HTTP/1.1 101 Switching Protocols", "Upgrade: websocket", "Connection: Upgrade", `Sec-WebSocket-Accept: ${acceptKey(key)}`, "", ""].join("\r\n"));
  return new WebSocketConnection(socket);
}
