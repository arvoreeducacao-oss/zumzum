import { describe, expect, it } from "vitest";
import { acceptKey, decodeFrames, encodeFrame, OPCODE } from "../scripts/lib/websocket.mjs";

function masked(opcode: number, payload: Buffer, fin = true): Buffer {
  const mask = Buffer.from([1, 2, 3, 4]);
  const body = Buffer.from(payload.map((byte, index) => byte ^ (mask[index % 4] ?? 0)));
  const length = body.length < 126 ? Buffer.from([0x80 | body.length]) : Buffer.concat([Buffer.from([0x80 | 126]), Buffer.from([body.length >> 8, body.length & 0xff])]);
  return Buffer.concat([Buffer.from([(fin ? 0x80 : 0) | opcode]), length, mask, body]);
}

describe("WebSocket do ditado ao vivo", () => {
  it("responde o aperto de mão como manda a RFC 6455", () => {
    expect(acceptKey("dGhlIHNhbXBsZSBub25jZQ==")).toBe("s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
  });

  it("lê quadros mascarados, inclusive divididos e de 16 bits de tamanho", () => {
    const audio = Buffer.alloc(3200, 7);
    const stream = Buffer.concat([masked(OPCODE.text, Buffer.from('{"type":"start"}')), masked(OPCODE.binary, audio)]);
    const first = decodeFrames(stream.subarray(0, 30));
    expect(first.frames).toHaveLength(1);
    expect(first.frames[0]!.payload.toString()).toBe('{"type":"start"}');
    const second = decodeFrames(Buffer.concat([first.rest, stream.subarray(30)]));
    expect(second.frames[0]!.opcode).toBe(OPCODE.binary);
    expect(second.frames[0]!.payload.equals(audio)).toBe(true);
    expect(second.rest.length).toBe(0);
  });

  it("escreve quadros sem máscara, com o tamanho certo", () => {
    const frame = encodeFrame(OPCODE.text, "oi");
    expect([...frame]).toEqual([0x81, 2, 0x6f, 0x69]);
    expect(encodeFrame(OPCODE.binary, Buffer.alloc(300))[1]).toBe(126);
  });
});

describe("WebSocket do ditado ao vivo com um cliente de verdade", () => {
  it("troca texto e áudio com o WebSocket do Node e fecha limpo", async () => {
    const http = await import("node:http");
    const { upgradeToWebSocket } = await import("../scripts/lib/websocket.mjs");
    const server = http.createServer();
    server.on("upgrade", (request, socket) => {
      const connection = upgradeToWebSocket(request, socket);
      connection?.on("message", (data: string | Buffer, binary: boolean) => {
        if (binary) connection.send(Buffer.from([(data as Buffer).length & 0xff, (data as Buffer).length >> 8]));
        else connection.send(JSON.stringify({ echo: JSON.parse(data as string) }));
        if (!binary && JSON.parse(data as string).type === "finish") connection.close(1000);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    const received: unknown[] = [];
    const closed = await new Promise<number>((resolve, reject) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/api/app/dictation/live`);
      socket.binaryType = "arraybuffer";
      socket.onopen = () => {
        socket.send(JSON.stringify({ type: "start" }));
        socket.send(new Uint8Array(70_000));
      };
      socket.onmessage = (event) => {
        if (typeof event.data === "string") received.push(JSON.parse(event.data));
        else {
          const bytes = new Uint8Array(event.data as ArrayBuffer);
          received.push((bytes[0] ?? 0) + (bytes[1] ?? 0) * 256);
          socket.send(JSON.stringify({ type: "finish" }));
        }
      };
      socket.onclose = (event) => resolve(event.code);
      socket.onerror = () => reject(new Error("erro no WebSocket"));
    });
    server.close();
    expect(received).toEqual([{ echo: { type: "start" } }, 70_000 & 0xffff, { echo: { type: "finish" } }]);
    expect(closed).toBe(1000);
  });
});
