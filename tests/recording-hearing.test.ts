import { describe, expect, it } from "vitest";
import {
  HEARING_MESSAGES,
  MICROPHONE_STOPPED_AFTER_MS,
  MicrophoneReopening,
  NOTHING_AT_START_AFTER_MS,
  NOTHING_LATER_AFTER_MS,
  QUIET_MICROPHONE_AFTER_MS,
  RecordingHearing,
  WarningsSent,
} from "@/lib/recording-hearing";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;

type Levels = { mic?: boolean; tab?: boolean; deaf?: boolean; paused?: boolean };

function recording() {
  const hearing = new RecordingHearing();
  let now = 1_000_000;
  hearing.tick(now, false, false);
  return {
    hearing,
    clock: () => now,
    click: () => {
      for (const loud of [true, true, true, false]) {
        now += 250;
        hearing.sample("mic", loud, now);
      }
      hearing.tick(now, false, false);
    },
    run: (ms: number, { mic, tab, deaf = false, paused = false }: Levels) => {
      const end = now + ms;
      while (now < end) {
        for (let sample = 0; sample < 4; sample += 1) {
          now += 250;
          if (mic !== undefined) hearing.sample("mic", mic, now);
          if (tab !== undefined) hearing.sample("tab", tab, now);
        }
        hearing.tick(now, paused, deaf);
      }
      return hearing.problem();
    },
  };
}

describe("a recording that hears nothing", () => {
  it("warns after one minute without any sound since the start, and clears when sound comes", () => {
    const { run } = recording();
    expect(run(NOTHING_AT_START_AFTER_MS - SECOND, { mic: false, tab: false })).toBeNull();
    expect(run(SECOND, { mic: false, tab: false })).toBe("nothing-heard");
    expect(run(2 * SECOND, { mic: false, tab: true })).toBeNull();
  });

  it("leaves a pause in the talk alone for five minutes", () => {
    const { run } = recording();
    run(MINUTE, { mic: true });
    expect(run(NOTHING_LATER_AFTER_MS - 2 * SECOND, { mic: false })).toBeNull();
    expect(run(2 * SECOND, { mic: false })).toBe("nothing-heard");
  });

  it("does not take a click for sound", () => {
    const { run, click } = recording();
    for (let minute = 0; minute < 4; minute += 1) {
      click();
      run(14 * SECOND, { mic: false });
    }
    expect(run(MINUTE, { mic: false })).toBe("nothing-heard");
  });

  it("does not count paused time or time without a working meter", () => {
    const paused = recording();
    expect(paused.run(10 * MINUTE, { mic: false, paused: true })).toBeNull();
    const meterless = recording();
    expect(meterless.run(10 * MINUTE, {})).toBeNull();
  });

  it("hears a voice when the browser slows the meter down in a hidden tab", () => {
    const hearing = new RecordingHearing();
    hearing.tick(0, false, false);
    for (let minute = 1; minute <= 10; minute += 1) {
      hearing.sample("mic", true, minute * MINUTE);
      hearing.tick(minute * MINUTE, false, false);
    }
    expect(hearing.problem()).toBeNull();
  });
});

describe("a microphone with a problem", () => {
  it("warns when it stops and clears when it returns", () => {
    const { run } = recording();
    run(MINUTE, { mic: true, tab: true });
    expect(run(MICROPHONE_STOPPED_AFTER_MS, { tab: true, deaf: true })).toBeNull();
    expect(run(SECOND, { tab: true, deaf: true })).toBe("microphone-stopped");
    expect(run(SECOND, { mic: true, tab: true })).toBeNull();
  });

  it("warns after five minutes of tab sound with nothing from the microphone", () => {
    const { run } = recording();
    expect(run(QUIET_MICROPHONE_AFTER_MS - SECOND, { mic: false, tab: true })).toBeNull();
    expect(run(2 * SECOND, { mic: false, tab: true })).toBe("quiet-microphone");
    expect(run(2 * SECOND, { mic: true, tab: true })).toBeNull();
  });

  it("is not blamed when the recording has no microphone", () => {
    expect(recording().run(2 * QUIET_MICROPHONE_AFTER_MS, { tab: true })).toBeNull();
  });
});

describe("sound that never becomes words", () => {
  it("warns after three minutes and clears with the first words", () => {
    const { run, hearing, clock } = recording();
    for (let part = 0; part < 7; part += 1) {
      run(30 * SECOND, { mic: true });
      hearing.transcribed("mic", false, 30 * SECOND, clock());
    }
    expect(hearing.problem()).toBe("no-words");
    hearing.transcribed("mic", true, 30 * SECOND, clock());
    expect(hearing.problem()).toBeNull();
  });

  it("does not take words of a late part for sound heard now", () => {
    const { run, hearing, clock } = recording();
    run(MINUTE, { mic: true });
    const spokenAt = clock();
    expect(run(NOTHING_LATER_AFTER_MS, { mic: false })).toBe("nothing-heard");
    hearing.transcribed("mic", true, 30 * SECOND, spokenAt);
    expect(hearing.problem()).toBe("nothing-heard");
  });

  it("does not count a pause in the age of a late part", () => {
    const { run, hearing, clock } = recording();
    run(MINUTE, { mic: false });
    const spokenAt = clock();
    run(10 * MINUTE, { mic: false, paused: true });
    run(SECOND, { mic: false });
    hearing.transcribed("mic", true, 30 * SECOND, spokenAt);
    expect(run(4 * MINUTE, { mic: false })).toBeNull();
    expect(run(MINUTE, { mic: false })).toBe("nothing-heard");
  });

  it("never warns when the recording is only transcribed at the end", () => {
    expect(recording().run(30 * MINUTE, { mic: true, tab: true })).toBeNull();
  });
});

describe("opening the microphone again", () => {
  it("tries at once when the track ended, and after ten seconds when it went mute", () => {
    expect(new MicrophoneReopening().shouldTry({ ended: true, muted: false }, 0)).toBe(true);
    const muted = new MicrophoneReopening();
    expect(muted.shouldTry({ ended: false, muted: true }, 0)).toBe(false);
    expect(muted.shouldTry({ ended: false, muted: true }, 9 * SECOND)).toBe(false);
    expect(muted.shouldTry({ ended: false, muted: true }, 10 * SECOND)).toBe(true);
    expect(muted.shouldTry({ ended: false, muted: true }, 11 * SECOND)).toBe(false);
  });

  it("slows down after three tries and starts over when the sound returns", () => {
    const reopening = new MicrophoneReopening();
    const tries: number[] = [];
    for (let second = 0; second <= 150; second += 1) if (reopening.shouldTry({ ended: true, muted: false }, second * SECOND)) tries.push(second);
    expect(tries).toEqual([0, 10, 20, 80, 140]);
    expect(reopening.shouldTry({ ended: false, muted: false }, 151 * SECOND)).toBe(false);
    expect(reopening.shouldTry({ ended: true, muted: false }, 152 * SECOND)).toBe(true);
  });
});

describe("the warnings", () => {
  it("send the same one again only after ten minutes", () => {
    const sent = new WarningsSent();
    expect(sent.isNew("no-words", 0)).toBe(true);
    expect(sent.isNew("no-words", MINUTE)).toBe(false);
    expect(sent.isNew("nothing-heard", MINUTE)).toBe(true);
    expect(sent.isNew("no-words", 10 * MINUTE)).toBe(true);
  });

  it("all say what to check", () => {
    for (const message of Object.values(HEARING_MESSAGES)) expect(message.detail.toLowerCase()).toContain("confira");
  });
});
