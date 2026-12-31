import { describe, expect, it } from "vitest";
import { AUDIO_OVERHEAD_BYTES, channelFingerprint, ENVELOPE_BYTES, openChannelAudio, sealChannelAudio } from "@/lib/channel-seal";

const COLMEIA_VECTOR = {
  publicKey: "u1D_noKldM-_gg6X9g-5wUPsdBXPUU-M_Zjv9Z4FlhQ",
  fingerprint: "5272-4592-5fb1-29f3-3a0b",
  keyId: "0b6f2d5e-8f0c-4c0e-9d36-5a4d4a7f0c11",
  audioId: "7d3c1e8a-2b4f-4a6d-9c1e-5f2a8b3d4c6e",
  audio: "UklGRiB0ZXN0IGF1ZGlvIGZvciB0aGUgY2hhbm5lbCB2YXVsdA==",
  ciphertext: "zw5DNo_Y3HJdinQrBLCjoL3Wn_tsoR1L5vleC4sI5WlmS4LSt5RjwtOWXZYmfhBpaMqu-yHLhqWjASqqyRcXMe8",
  envelope: "FVgDyUu9HwIkzUzFcyvK11Gtx0b4pRhfHsAYf4TpWFqpnE6OAmFjTXHCvW2Vvelgm68TR3JdeBIDxnsp4i861IM3JBlTwgD1g2kMHDkmg80",
};

const secret = Buffer.from(Array.from({ length: 32 }, (_, index) => (index * 7 + 3) & 255));
const channel = { keyId: COLMEIA_VECTOR.keyId, publicKey: Buffer.from(COLMEIA_VECTOR.publicKey, "base64url") };

describe("audio sealed to the Colmeia channel key", () => {
  it("opens an audio that the Colmeia code sealed", () => {
    const opened = openChannelAudio(Buffer.from(COLMEIA_VECTOR.ciphertext, "base64url"), COLMEIA_VECTOR.envelope, COLMEIA_VECTOR.audioId, COLMEIA_VECTOR.keyId, secret);
    expect(opened.toString("base64")).toBe(COLMEIA_VECTOR.audio);
  });

  it("computes the same fingerprint as Colmeia", () => {
    expect(channelFingerprint(channel.publicKey)).toBe(COLMEIA_VECTOR.fingerprint);
  });

  it("seals with the layout of the contract and opens with the channel secret", () => {
    const audio = Buffer.from("two tracks of one meeting");
    const sealed = sealChannelAudio(audio, COLMEIA_VECTOR.audioId, channel);
    expect(sealed.ciphertext.length).toBe(audio.length + AUDIO_OVERHEAD_BYTES);
    expect(Buffer.from(sealed.envelope, "base64url").length).toBe(ENVELOPE_BYTES);
    expect(sealed.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(sealed.ciphertext.includes(audio)).toBe(false);
    expect(openChannelAudio(sealed.ciphertext, sealed.envelope, COLMEIA_VECTOR.audioId, COLMEIA_VECTOR.keyId, secret)).toEqual(audio);
  });

  it("binds the audio to its audioId and to the channel keyId", () => {
    const sealed = sealChannelAudio(Buffer.from("audio"), COLMEIA_VECTOR.audioId, channel);
    const other = "11111111-2222-4333-8444-555555555555";
    expect(() => openChannelAudio(sealed.ciphertext, sealed.envelope, other, COLMEIA_VECTOR.keyId, secret)).toThrow();
    expect(() => openChannelAudio(sealed.ciphertext, sealed.envelope, COLMEIA_VECTOR.audioId, other, secret)).toThrow();
  });

  it("refuses ids that are not lowercase UUIDs, an empty audio and a low order key", () => {
    expect(() => sealChannelAudio(Buffer.from("audio"), COLMEIA_VECTOR.audioId.toUpperCase(), channel)).toThrow();
    expect(() => sealChannelAudio(Buffer.alloc(0), COLMEIA_VECTOR.audioId, channel)).toThrow();
    expect(() => sealChannelAudio(Buffer.from("audio"), COLMEIA_VECTOR.audioId, { keyId: channel.keyId, publicKey: new Uint8Array(32) })).toThrow();
  });
});
