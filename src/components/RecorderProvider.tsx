"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { browserRecording, desktopSystemName, microphoneCutMessage, microphoneErrorMessage, sourcesWithoutEnded, TAB_CUT_MESSAGE, type BrowserRecording, type BrowserTraits } from "@/lib/audio-capture";
import { enqueueChunk, flushChunkQueue, listQueuedChunks } from "@/lib/chunk-queue";
import { flushSealedParts, listSealedParts } from "@/lib/sealed-part-queue";
import { NO_KEY_MESSAGE, newSealedSession, prepareSealedOwner, recordingStartBody, startSealedTake, transcribeSealedSession, writePin, type SealedOwner, type SealedSession } from "@/lib/sealed-recording";
import { meetingStartWraps, safetyCode, type PinnedKey } from "@/lib/web-seal";
import { api, ApiError, errorMessage } from "@/lib/client-api";
import {
  CALL_AUDIO_RETRY_DELAYS_MS,
  flushUntilEmpty,
  lateSummaryOutcome,
  readLateSummaries,
  sendWithRetry,
  STOP_QUEUE_RETRY_MS,
  STOP_QUEUE_TIMEOUT_MS,
  writeLateSummaries,
} from "@/lib/stop-delivery";
import { askDesktopApp, DESKTOP_LINKS } from "@/lib/desktop-links";
import { inactivityState, secondsUntilStop } from "@/lib/inactivity";
import { publishedInactivity, resolveInactivity, subscribeInactivity } from "@/lib/live-capture-preferences";
import { asksNotificationPermission, silenceWarningTitle } from "@/lib/away-warning";
import { HEARING_MESSAGES, MicrophoneReopening, RecordingHearing, WarningsSent, type HearingProblem } from "@/lib/recording-hearing";
import { blockPeakRms, isSilentSegment, SILENCE_PEAK_RMS } from "@/lib/silence";
import { elapsedClock } from "@/lib/format";
import { ChevronRightIcon, DownloadIcon, LockIcon, MicIcon, StopSquare } from "./icons";
import { Modal } from "./Modal";

type AudioSource = "mic" | "tab";

const SEGMENT_MILLISECONDS = 30_000;
const FLUSH_RETRY_MILLISECONDS = 5_000;
const LEVEL_SAMPLE_MILLISECONDS = 250;
const LEVEL_WINDOW_SAMPLES = 32_768;
const CALL_AUDIO_BITS_PER_SECOND = 32_000;
const CALL_AUDIO_SLICE_MILLISECONDS = 10_000;
const HEARING_WINDOW_MILLISECONDS = 1_500;
const HEARING_CHECK_MILLISECONDS = 400;
const MIC_CONSTRAINTS: MediaStreamConstraints = { audio: { echoCancellation: true, noiseSuppression: true } };
const MIC_UNSUPPORTED = "Este navegador não deixa gravar o microfone.";
const APP_DOWNLOAD_HREF = "/configuracoes/app";

type CallRecording = { recorder: MediaRecorder; tracks: MediaStreamTrack[]; parts: Blob[]; startedAt: number; meetingId: string };

type LevelMeter = { reset: () => void; read: () => { peakRms: number; coveredMs: number }; close: () => void };

function startLevelMeter(stream: MediaStream, onSample: (loud: boolean) => void): LevelMeter | null {
  if (typeof window === "undefined" || !window.AudioContext) return null;
  let context: AudioContext;
  let source: MediaStreamAudioSourceNode;
  let analyser: AnalyserNode;
  try {
    context = new window.AudioContext();
    analyser = context.createAnalyser();
    analyser.fftSize = LEVEL_WINDOW_SAMPLES;
    source = context.createMediaStreamSource(stream);
    source.connect(analyser);
  } catch {
    return null;
  }
  void context.resume().catch(() => {});
  const data = new Float32Array(analyser.fftSize);
  const windowMs = (analyser.fftSize / context.sampleRate) * 1000;
  let peakRms = 0;
  let coveredMs = 0;
  let lastSampleAt = 0;
  const timer = setInterval(() => {
    if (context.state !== "running") return;
    analyser.getFloatTimeDomainData(data);
    const now = Date.now();
    coveredMs += lastSampleAt === 0 ? windowMs : Math.min(windowMs, now - lastSampleAt);
    lastSampleAt = now;
    const level = blockPeakRms(data);
    onSample(level >= SILENCE_PEAK_RMS);
    peakRms = Math.max(peakRms, level);
  }, LEVEL_SAMPLE_MILLISECONDS);
  return {
    reset: () => {
      peakRms = 0;
      coveredMs = 0;
      lastSampleAt = 0;
    },
    read: () => ({ peakRms, coveredMs }),
    close: () => {
      clearInterval(timer);
      source.disconnect();
      void context.close().catch(() => {});
    },
  };
}

function pickMimeType(): string | undefined {
  if (typeof MediaRecorder === "undefined") return undefined;
  for (const candidate of ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4"]) {
    if (MediaRecorder.isTypeSupported(candidate)) return candidate;
  }
  return undefined;
}

type SegmentLoop = { metered: boolean; pause: () => void; resume: () => void; stop: () => Promise<void> };

function startSegmentLoop(stream: MediaStream, onSegment: (blob: Blob, startedAt: number, durationMs: number) => void, onSample: (loud: boolean) => void): SegmentLoop {
  const audioOnly = new MediaStream(stream.getAudioTracks());
  const meter = startLevelMeter(audioOnly, onSample);
  const mimeType = pickMimeType();
  let recorder: MediaRecorder | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let finished = false;
  let paused = false;
  let whenStopped: (() => void) | null = null;

  const begin = () => {
    if (finished || paused || audioOnly.getAudioTracks().every((track) => track.readyState === "ended")) return;
    const startedAt = Date.now();
    meter?.reset();
    const parts: Blob[] = [];
    const current = new MediaRecorder(audioOnly, mimeType ? { mimeType } : undefined);
    recorder = current;
    current.ondataavailable = (event) => {
      if (event.data.size > 0) parts.push(event.data);
    };
    current.onstop = () => {
      if (timer) clearTimeout(timer);
      const durationMs = Date.now() - startedAt;
      const silent = meter ? isSilentSegment({ ...meter.read(), durationMs }) : false;
      if (parts.length > 0 && !silent) onSegment(new Blob(parts, { type: current.mimeType || mimeType || "audio/webm" }), startedAt, durationMs);
      recorder = null;
      if (whenStopped) {
        whenStopped();
        whenStopped = null;
        return;
      }
      begin();
    };
    current.start();
    timer = setTimeout(() => {
      if (current.state !== "inactive") current.stop();
    }, SEGMENT_MILLISECONDS);
  };

  const halt = (): Promise<void> =>
    new Promise((resolve) => {
      if (!recorder || recorder.state === "inactive") {
        resolve();
        return;
      }
      whenStopped = resolve;
      recorder.stop();
    });

  begin();

  return {
    metered: meter !== null,
    pause: () => {
      if (paused || finished) return;
      paused = true;
      void halt();
    },
    resume: () => {
      if (!paused || finished) return;
      paused = false;
      begin();
    },
    stop: async () => {
      finished = true;
      await halt();
      meter?.close();
    },
  };
}

type OpenMicrophone = { meetingId: string; stream: MediaStream; loop: SegmentLoop };

type RecordingKind = BrowserRecording["kind"];

export type MicrophoneProblem = { meetingId: string; message: string; cutAt: number | null };

export type HearingNotice = { meetingId: string; problem: HearingProblem };

export type TabProblem = { meetingId: string; message: string };

export const GROW_FROM_RECORD_BUTTON = "aveia-grow-from-record";

export type NewRecording = { title?: string; calendarEventId?: string; onEndFolderId?: string | null };

const KEY_CHECK_FAILED = "Não consegui confirmar a chave da sua conta. Recarregue a página e tente de novo.";

type KeyAlert = { owner: SealedOwner; pin: PinnedKey; safety: string; asksForTab: boolean; recording: NewRecording };

type RecorderContextValue = {
  activeMeetingId: string | null;
  sealedMeetingId: string | null;
  sealsRecordings: boolean;
  activeSources: AudioSource[];
  paused: boolean;
  hearing: boolean;
  queuedChunks: number;
  offline: boolean;
  starting: boolean;
  startedAt: number | null;
  screenAwake: boolean;
  recordingKind: RecordingKind;
  openNewRecording: (recording?: NewRecording) => void;
  desktop: boolean;
  tabDialogFor: string | null;
  openTabDialog: (meetingId: string) => void;
  closeTabDialog: () => void;
  microphoneProblem: MicrophoneProblem | null;
  tabProblem: TabProblem | null;
  hearingNotice: HearingNotice | null;
  retryMicrophone: (meetingId: string) => Promise<void>;
  addSource: (meetingId: string, source: AudioSource, stream: MediaStream) => void;
  pause: () => void;
  resume: () => void;
  stopAndFlush: () => Promise<number>;
  autoStoppingMeetingId: string | null;
  consentMessage: string;
};

const RecorderContext = createContext<RecorderContextValue | null>(null);

export function useRecorder(): RecorderContextValue {
  const value = useContext(RecorderContext);
  if (!value) throw new Error("useRecorder precisa do RecorderProvider.");
  return value;
}

function currentBrowserTraits(): BrowserTraits {
  const withUserAgentData = navigator as Navigator & { userAgentData?: unknown };
  return { userAgent: navigator.userAgent, chromium: withUserAgentData.userAgentData !== undefined, touchPoints: navigator.maxTouchPoints ?? 0 };
}

const subscribeNever = () => () => {};

function stopStream(stream: MediaStream) {
  stream.getTracks().forEach((track) => track.stop());
}

async function openMicrophone(): Promise<{ stream: MediaStream } | { problem: string }> {
  if (!navigator.mediaDevices?.getUserMedia) return { problem: MIC_UNSUPPORTED };
  try {
    return { stream: await navigator.mediaDevices.getUserMedia(MIC_CONSTRAINTS) };
  } catch (error) {
    return { problem: microphoneErrorMessage(error, navigator.userAgent) };
  }
}

async function microphoneOpensWithoutAsking(): Promise<boolean> {
  try {
    const permission = await navigator.permissions.query({ name: "microphone" as PermissionName });
    return permission.state === "granted";
  } catch {
    return false;
  }
}

function notifyHearing(meetingId: string, problem: HearingProblem): Notification | null {
  if (typeof Notification === "undefined" || Notification.permission !== "granted") return null;
  const { title, detail } = HEARING_MESSAGES[problem];
  try {
    const notice = new Notification(title, { body: detail, tag: `aveia-escuta-${meetingId}` });
    notice.onclick = () => {
      window.focus();
      notice.close();
    };
    return notice;
  } catch {
    return null;
  }
}

export function RecorderProvider({
  children,
  defaultFolderId,
  desktop,
  separatesSpeakers,
  inactivityStopMinutes: loadedStopMinutes,
  inactivityWarningSeconds: loadedWarningSeconds,
  consentMessage,
  endToEnd = false,
  showsPill = true,
}: {
  children: React.ReactNode;
  defaultFolderId: string | null;
  desktop: boolean;
  endToEnd?: boolean;
  showsPill?: boolean;
  separatesSpeakers: boolean;
  inactivityStopMinutes: number;
  inactivityWarningSeconds: number;
  consentMessage: string;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const published = useSyncExternalStore(subscribeInactivity, publishedInactivity, () => null);
  const { stopMinutes: inactivityStopMinutes, warningSeconds: inactivityWarningSeconds } = resolveInactivity({ stopMinutes: loadedStopMinutes, warningSeconds: loadedWarningSeconds }, published);
  const [activeMeetingId, setActiveMeetingId] = useState<string | null>(null);
  const [sealedMeetingId, setSealedMeetingId] = useState<string | null>(null);
  const [keyAlert, setKeyAlert] = useState<KeyAlert | null>(null);
  const [activeSources, setActiveSources] = useState<AudioSource[]>([]);
  const [paused, setPaused] = useState(false);
  const [hearing, setHearing] = useState(false);
  const [queuedChunks, setQueuedChunks] = useState(0);
  const [offline, setOffline] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startProblem, setStartProblem] = useState<string | null>(null);
  const [browserNotice, setBrowserNotice] = useState<string | null>(null);
  const [tabDialogFor, setTabDialogFor] = useState<string | null>(null);
  const [microphoneProblem, setMicrophoneProblem] = useState<MicrophoneProblem | null>(null);
  const [tabProblem, setTabProblem] = useState<TabProblem | null>(null);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [screenAwake, setScreenAwake] = useState(false);
  const recordingKind = useSyncExternalStore<RecordingKind>(subscribeNever, () => browserRecording(currentBrowserTraits()).kind, () => "mic-only");
  const loopsRef = useRef<SegmentLoop[]>([]);
  const streamsRef = useRef<MediaStream[]>([]);
  const callRef = useRef<CallRecording | null>(null);
  const sealedRef = useRef<SealedSession | null>(null);
  const recordingMeetingRef = useRef<string | null>(null);
  const startingRef = useRef(false);
  const lastRecordingRef = useRef<NewRecording>({});
  const pausedRef = useRef(false);
  const reopeningRef = useRef(false);
  const settlingLateSummariesRef = useRef(false);
  const lastSoundAtRef = useRef(0);
  const lastHeardAtRef = useRef(0);
  const recordingHearingRef = useRef(new RecordingHearing());
  const microphoneRef = useRef<OpenMicrophone | null>(null);
  const [hearingNotice, setHearingNotice] = useState<HearingNotice | null>(null);
  const [stopWarningSeconds, setStopWarningSeconds] = useState<number | null>(null);
  const [autoStoppingMeetingId, setAutoStoppingMeetingId] = useState<string | null>(null);

  const settleLateSummaries = useCallback(async (): Promise<void> => {
    if (settlingLateSummariesRef.current) return;
    const late = readLateSummaries();
    if (late.length === 0) return;
    settlingLateSummariesRef.current = true;
    try {
      const queued = await listQueuedChunks();
      const stillWaiting: string[] = [];
      for (const meetingId of late) {
        if (queued.some((chunk) => chunk.meetingId === meetingId)) {
          stillWaiting.push(meetingId);
          continue;
        }
        const response = await fetch(`/api/meetings/${meetingId}/regenerate`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
          credentials: "same-origin",
        }).catch(() => null);
        const body = response ? await response.json().catch(() => null) : null;
        if (!response || lateSummaryOutcome(response.status, body) === "wait") stillWaiting.push(meetingId);
      }
      writeLateSummaries([...readLateSummaries().filter((meetingId) => !late.includes(meetingId)), ...stillWaiting]);
    } finally {
      settlingLateSummariesRef.current = false;
    }
  }, []);

  const flush = useCallback(async (): Promise<number> => {
    const [remaining, sealedRemaining] = await Promise.all([
      flushChunkQueue((chunk, heard) => {
        if (chunk.meetingId !== recordingMeetingRef.current) return;
        const audioMs = chunk.durationMs ?? 0;
        recordingHearingRef.current.transcribed(chunk.source, heard, audioMs, chunk.at + audioMs);
      }),
      flushSealedParts(),
    ]);
    setQueuedChunks(remaining + sealedRemaining);
    void settleLateSummaries();
    return remaining + sealedRemaining;
  }, [settleLateSummaries]);

  useEffect(() => {
    const initial = setTimeout(() => void flush(), 0);
    const goOnline = () => {
      setOffline(false);
      void flush();
    };
    const goOffline = () => setOffline(true);
    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);
    const timer = setInterval(() => void flush(), FLUSH_RETRY_MILLISECONDS);
    return () => {
      clearTimeout(initial);
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
      clearInterval(timer);
    };
  }, [flush]);

  useEffect(() => {
    if (!activeMeetingId || activeSources.length === 0) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [activeMeetingId, activeSources]);

  useEffect(() => {
    if (!activeMeetingId || activeSources.length === 0) return;
    const timer = setInterval(() => setHearing(!pausedRef.current && Date.now() - lastHeardAtRef.current < HEARING_WINDOW_MILLISECONDS), HEARING_CHECK_MILLISECONDS);
    return () => {
      clearInterval(timer);
      setHearing(false);
    };
  }, [activeMeetingId, activeSources]);

  const startLoop = useCallback(
    (meetingId: string, source: AudioSource, stream: MediaStream): SegmentLoop => {
      streamsRef.current.push(stream);
      if (source === "mic") {
        for (const track of stream.getAudioTracks()) {
          track.addEventListener("ended", () => {
            if (recordingMeetingRef.current !== meetingId) return;
            setMicrophoneProblem({ meetingId, message: microphoneCutMessage(currentBrowserTraits()), cutAt: Date.now() });
          });
        }
      }
      if (source === "tab") {
        const tracks = stream.getAudioTracks();
        for (const track of tracks) {
          track.addEventListener("ended", () => {
            if (recordingMeetingRef.current !== meetingId || !tracks.every((each) => each.readyState === "ended")) return;
            setActiveSources((current) => sourcesWithoutEnded(current, "tab"));
            setTabProblem({ meetingId, message: TAB_CUT_MESSAGE });
          });
        }
      }
      const hear = (loud: boolean) => {
        const now = Date.now();
        if (!pausedRef.current) recordingHearingRef.current.sample(source, loud, now);
        if (!loud) return;
        lastSoundAtRef.current = now;
        lastHeardAtRef.current = now;
      };
      const kept = (loop: SegmentLoop): SegmentLoop => {
        if (source === "mic") microphoneRef.current = { meetingId, stream, loop };
        return loop;
      };
      const sealed = sealedRef.current;
      if (sealed?.meetingId === meetingId) {
        const meter = startLevelMeter(new MediaStream(stream.getAudioTracks()), hear);
        return kept(startSealedTake({ session: sealed, source, stream, mimeType: pickMimeType(), meter, onQueued: () => void flush() }));
      }
      return kept(startSegmentLoop(
        stream,
        (blob, startedAt, durationMs) => {
          setQueuedChunks((count) => count + 1);
          void enqueueChunk({ meetingId, source, at: startedAt, durationMs, mime: blob.type, blob }).then(() => flush());
        },
        hear,
      ));
    },
    [flush],
  );

  const startCallRecording = useCallback(
    (meetingId: string, tab: MediaStream) => {
      if (!separatesSpeakers || callRef.current || typeof MediaRecorder === "undefined" || sealedRef.current?.meetingId === meetingId) return;
      const mimeType = pickMimeType();
      const tracks = tab.getAudioTracks().map((track) => track.clone());
      tracks.forEach((track) => (track.enabled = !pausedRef.current));
      const recorder = new MediaRecorder(new MediaStream(tracks), { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: CALL_AUDIO_BITS_PER_SECOND });
      const parts: Blob[] = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) parts.push(event.data);
      };
      recorder.start(CALL_AUDIO_SLICE_MILLISECONDS);
      callRef.current = { recorder, tracks, parts, startedAt: Date.now(), meetingId };
    },
    [separatesSpeakers],
  );

  const addSource = useCallback(
    (meetingId: string, source: AudioSource, stream: MediaStream) => {
      if (recordingMeetingRef.current !== meetingId) {
        stopStream(stream);
        return;
      }
      const loop = startLoop(meetingId, source, stream);
      if (pausedRef.current) loop.pause();
      loopsRef.current.push(loop);
      if (source === "tab") startCallRecording(meetingId, stream);
      lastSoundAtRef.current = Date.now();
      setActiveSources((current) => (current.includes(source) ? current : [...current, source]));
      setMicrophoneProblem((current) => (current?.meetingId === meetingId ? null : current));
      if (source === "tab") setTabProblem((current) => (current?.meetingId === meetingId ? null : current));
      void api(`/api/meetings/${meetingId}`, { method: "PATCH", body: { addSource: source } }).catch(() => {});
    },
    [startLoop, startCallRecording],
  );

  const beginRecording = useCallback(
    async (asksForTab: boolean, recording: NewRecording, trustedOwner?: SealedOwner) => {
      if (startingRef.current || recordingMeetingRef.current) return;
      startingRef.current = true;
      setStarting(true);
      setStartProblem(null);
      const [microphone, sealing] = await Promise.all([
        openMicrophone(),
        trustedOwner ? Promise.resolve({ kind: "sealed" as const, owner: trustedOwner }) : endToEnd ? prepareSealedOwner() : Promise.resolve({ kind: "plain" as const }),
      ]);
      if (sealing.kind === "refused" || sealing.kind === "changed") {
        if ("stream" in microphone) stopStream(microphone.stream);
        if (sealing.kind === "refused") setStartProblem(sealing.message);
        else {
          const safety = await safetyCode(sealing.owner.sodium, sealing.owner.key.publicIdentity).catch(() => null);
          if (safety) setKeyAlert({ owner: sealing.owner, pin: sealing.pin, safety, asksForTab, recording });
          else setStartProblem(KEY_CHECK_FAILED);
        }
        startingRef.current = false;
        setStarting(false);
        return;
      }
      const owner = sealing.kind === "sealed" ? sealing.owner : null;
      const onEndFolderId = recording.onEndFolderId === undefined ? defaultFolderId : recording.onEndFolderId;
      const sources = "stream" in microphone ? ["mic"] : [];
      try {
        const start = { sources, onEndFolderId, title: recording.title, calendarEventId: recording.calendarEventId };
        const created = await api<{ id: string }>("/api/meetings", {
          body: recordingStartBody(start, owner ? meetingStartWraps(owner.sodium, owner.key, owner.boxPublicKey) : undefined),
        });
        if (owner) {
          sealedRef.current = newSealedSession(created.id, owner, recording.title);
          setSealedMeetingId(created.id);
        }
        recordingMeetingRef.current = created.id;
        recordingHearingRef.current = new RecordingHearing();
        microphoneRef.current = null;
        setHearingNotice(null);
        pausedRef.current = false;
        loopsRef.current = "stream" in microphone ? [startLoop(created.id, "mic", microphone.stream)] : [];
        lastSoundAtRef.current = Date.now();
        setActiveMeetingId(created.id);
        setStartedAt(Date.now());
        setActiveSources("stream" in microphone ? ["mic"] : []);
        setPaused(false);
        if ("problem" in microphone) setMicrophoneProblem({ meetingId: created.id, message: microphone.problem, cutAt: null });
        else if (asksForTab) setTabDialogFor(created.id);
        router.push(`/n/${created.id}`);
      } catch (caught) {
        if ("stream" in microphone) stopStream(microphone.stream);
        setStartProblem(caught instanceof ApiError && caught.code === "e2e-required" ? NO_KEY_MESSAGE : errorMessage(caught));
      } finally {
        startingRef.current = false;
        setStarting(false);
      }
    },
    [defaultFolderId, endToEnd, router, startLoop],
  );

  const recordWithNewKey = useCallback(() => {
    const alert = keyAlert;
    if (!alert) return;
    setKeyAlert(null);
    writePin(alert.owner.key.email, alert.pin);
    void beginRecording(alert.asksForTab, alert.recording, alert.owner);
  }, [beginRecording, keyAlert]);

  const openNewRecording = useCallback((recording: NewRecording = {}) => {
    lastRecordingRef.current = recording;
    if (desktop) {
      askDesktopApp(DESKTOP_LINKS.record);
      return;
    }
    const browser = browserRecording(currentBrowserTraits());
    if (browser.kind === "app-only") {
      setBrowserNotice(browser.browserSubject);
      return;
    }
    if (typeof Notification !== "undefined" && asksNotificationPermission(Notification.permission)) void Notification.requestPermission().catch(() => {});
    void beginRecording(browser.kind === "mic-and-tab", recording);
  }, [beginRecording, desktop]);

  const retryMicrophone = useCallback(
    async (meetingId: string) => {
      const microphone = await openMicrophone();
      if ("problem" in microphone) {
        setMicrophoneProblem({ meetingId, message: microphone.problem, cutAt: null });
        return;
      }
      addSource(meetingId, "mic", microphone.stream);
    },
    [addSource],
  );

  const pause = useCallback(() => {
    pausedRef.current = true;
    loopsRef.current.forEach((loop) => loop.pause());
    callRef.current?.tracks.forEach((track) => (track.enabled = false));
    setPaused(true);
  }, []);

  const resume = useCallback(() => {
    pausedRef.current = false;
    loopsRef.current.forEach((loop) => loop.resume());
    callRef.current?.tracks.forEach((track) => (track.enabled = true));
    lastSoundAtRef.current = Date.now();
    setPaused(false);
  }, []);

  const keepRecording = useCallback(() => {
    lastSoundAtRef.current = Date.now();
    setStopWarningSeconds(null);
  }, []);

  const stopAndFlush = useCallback(async (): Promise<number> => {
    await Promise.all(loopsRef.current.map((loop) => loop.stop()));
    loopsRef.current = [];
    const meetingId = recordingMeetingRef.current;
    recordingMeetingRef.current = null;
    pausedRef.current = false;
    const sealedSession = sealedRef.current?.meetingId === meetingId ? sealedRef.current : null;
    sealedRef.current = null;
    const call = callRef.current;
    callRef.current = null;
    if (call) {
      await new Promise<void>((resolve) => {
        if (call.recorder.state === "inactive") {
          resolve();
          return;
        }
        call.recorder.onstop = () => resolve();
        call.recorder.stop();
      });
      call.tracks.forEach((track) => track.stop());
    }
    streamsRef.current.forEach(stopStream);
    streamsRef.current = [];
    setActiveMeetingId(null);
    setStartedAt(null);
    setActiveSources([]);
    setPaused(false);
    setStopWarningSeconds(null);
    setTabDialogFor(null);
    setMicrophoneProblem(null);
    setTabProblem(null);
    microphoneRef.current = null;
    setHearingNotice(null);
    await new Promise((resolve) => setTimeout(resolve, 150));
    const remainingForMeeting = async (): Promise<number> => {
      const remaining = await flush();
      if (!meetingId) return remaining;
      const [chunks, sealedParts] = await Promise.all([listQueuedChunks(), listSealedParts()]);
      return chunks.filter((chunk) => chunk.meetingId === meetingId).length + sealedParts.filter((part) => part.meetingId === meetingId).length;
    };
    const remaining = await flushUntilEmpty(remainingForMeeting, { timeoutMs: STOP_QUEUE_TIMEOUT_MS, retryMs: STOP_QUEUE_RETRY_MS });
    if (sealedSession) void transcribeSealedSession(sealedSession, () => void flush());
    else if (remaining > 0 && meetingId) writeLateSummaries([...readLateSummaries(), meetingId]);
    if (call) {
      const audio = new Blob(call.parts, { type: call.recorder.mimeType || "audio/webm" });
      if (audio.size > 0) {
        await sendWithRetry(
          () =>
            fetch(`/api/meetings/${call.meetingId}/call-audio?at=${call.startedAt}`, {
              method: "POST",
              headers: { "content-type": audio.type },
              body: audio,
              credentials: "same-origin",
            }),
          CALL_AUDIO_RETRY_DELAYS_MS,
        );
      }
    }
    return remaining;
  }, [flush]);

  const stopForInactivity = useCallback(
    async (meetingId: string) => {
      setAutoStoppingMeetingId(meetingId);
      try {
        await stopAndFlush();
        await fetch(`/api/meetings/${meetingId}/stop`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ reason: "inactivity" }),
          credentials: "same-origin",
        }).catch(() => {});
        router.refresh();
      } finally {
        setAutoStoppingMeetingId(null);
      }
    },
    [router, stopAndFlush],
  );

  useEffect(() => {
    if (!activeMeetingId || autoStoppingMeetingId) return;
    if (!loopsRef.current.some((loop) => loop.metered)) return;
    let notified = false;
    const timer = setInterval(() => {
      const now = Date.now();
      if (paused) {
        lastSoundAtRef.current = now;
        return;
      }
      const state = inactivityState({ lastSoundAt: lastSoundAtRef.current, now, stopMinutes: inactivityStopMinutes, warningSeconds: inactivityWarningSeconds });
      if (state === "stop") {
        clearInterval(timer);
        void stopForInactivity(activeMeetingId);
        return;
      }
      if (state !== "warning") {
        notified = false;
        setStopWarningSeconds(null);
        return;
      }
      setStopWarningSeconds(secondsUntilStop({ lastSoundAt: lastSoundAtRef.current, now, stopMinutes: inactivityStopMinutes }));
      if (!notified && document.hidden && typeof Notification !== "undefined" && Notification.permission === "granted") {
        notified = true;
        const notice = new Notification("Ainda está aí?", { body: "Não ouço som na gravação. Ela para sozinha em instantes.", tag: `aveia-inatividade-${activeMeetingId}` });
        notice.onclick = () => {
          window.focus();
          notice.close();
        };
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [activeMeetingId, activeSources, autoStoppingMeetingId, paused, inactivityStopMinutes, inactivityWarningSeconds, stopForInactivity]);

  const abandonSilentRecording = useCallback((meetingId: string) => {
    recordingMeetingRef.current = null;
    setActiveMeetingId(null);
    setStartedAt(null);
    setActiveSources([]);
    setTabDialogFor(null);
    setMicrophoneProblem(null);
    setTabProblem(null);
    microphoneRef.current = null;
    setHearingNotice(null);
    void fetch(`/api/meetings/${meetingId}/stop`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
      credentials: "same-origin",
      keepalive: true,
    }).catch(() => {});
  }, []);

  useEffect(() => {
    const meetingId = recordingMeetingRef.current;
    if (!meetingId || loopsRef.current.length > 0 || pathname === `/n/${meetingId}`) return;
    abandonSilentRecording(meetingId);
  }, [pathname, abandonSilentRecording]);

  useEffect(() => {
    const abandonOnLeave = () => {
      const meetingId = recordingMeetingRef.current;
      if (!meetingId || loopsRef.current.length > 0) return;
      abandonSilentRecording(meetingId);
    };
    window.addEventListener("pagehide", abandonOnLeave);
    return () => window.removeEventListener("pagehide", abandonOnLeave);
  }, [abandonSilentRecording]);

  const keepsScreenAwake = activeMeetingId !== null && activeSources.length > 0 && !paused;

  useEffect(() => {
    if (!keepsScreenAwake || !("wakeLock" in navigator)) return;
    const wakeLock = navigator.wakeLock;
    let handle: WakeLockSentinel | null = null;
    let cancelled = false;
    const acquire = async () => {
      if (document.visibilityState !== "visible" || handle) return;
      try {
        const next = await wakeLock.request("screen");
        if (cancelled) {
          void next.release().catch(() => {});
          return;
        }
        handle = next;
        setScreenAwake(true);
        next.addEventListener("release", () => {
          if (handle === next) handle = null;
          setScreenAwake(false);
        });
      } catch {
        setScreenAwake(false);
      }
    };
    const onVisibility = () => void acquire();
    void acquire();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisibility);
      const current = handle;
      handle = null;
      setScreenAwake(false);
      if (current) void current.release().catch(() => {});
    };
  }, [keepsScreenAwake]);

  useEffect(() => {
    if (stopWarningSeconds === null || !activeMeetingId) return;
    const pageTitle = document.title;
    document.title = silenceWarningTitle(stopWarningSeconds, pageTitle);
    return () => {
      document.title = pageTitle;
    };
  }, [stopWarningSeconds, activeMeetingId]);

  const recordsHere = activeSources.length > 0;

  const reopenMicrophone = useCallback(
    async (meetingId: string) => {
      if (reopeningRef.current || !(await microphoneOpensWithoutAsking())) return;
      reopeningRef.current = true;
      try {
        const opened = await openMicrophone();
        if ("problem" in opened) return;
        if (recordingMeetingRef.current !== meetingId) {
          stopStream(opened.stream);
          return;
        }
        const old = microphoneRef.current;
        addSource(meetingId, "mic", opened.stream);
        if (!old) return;
        loopsRef.current = loopsRef.current.filter((loop) => loop !== old.loop);
        streamsRef.current = streamsRef.current.filter((stream) => stream !== old.stream);
        await old.loop.stop().finally(() => stopStream(old.stream));
      } finally {
        reopeningRef.current = false;
      }
    },
    [addSource],
  );

  useEffect(() => {
    if (!activeMeetingId || !recordsHere) return;
    const reopening = new MicrophoneReopening();
    const sent = new WarningsSent();
    let shown: HearingProblem | null = null;
    let notice: Notification | null = null;
    const timer = setInterval(() => {
      const now = Date.now();
      const stopped = pausedRef.current;
      const track = microphoneRef.current?.meetingId === activeMeetingId ? (microphoneRef.current.stream.getAudioTracks()[0] ?? null) : null;
      const state = { ended: track?.readyState === "ended", muted: track?.muted === true };
      if (track && !stopped && reopening.shouldTry(state, now)) void reopenMicrophone(activeMeetingId);
      recordingHearingRef.current.tick(now, stopped, state.ended || state.muted);
      const problem = stopped ? null : recordingHearingRef.current.problem();
      if (problem === shown) return;
      shown = problem;
      notice?.close();
      notice = problem && sent.isNew(problem, now) ? notifyHearing(activeMeetingId, problem) : null;
      setHearingNotice(problem ? { meetingId: activeMeetingId, problem } : null);
    }, 1_000);
    return () => {
      clearInterval(timer);
      notice?.close();
    };
  }, [activeMeetingId, recordsHere, reopenMicrophone]);

  const openTabDialog = useCallback((meetingId: string) => setTabDialogFor(meetingId), []);
  const closeTabDialog = useCallback(() => setTabDialogFor(null), []);

  const value = useMemo<RecorderContextValue>(
    () => ({
      activeMeetingId,
      sealedMeetingId,
      sealsRecordings: endToEnd,
      activeSources,
      paused,
      hearing,
      queuedChunks,
      offline,
      starting,
      startedAt,
      screenAwake,
      recordingKind,
      openNewRecording,
      desktop,
      tabDialogFor,
      openTabDialog,
      closeTabDialog,
      microphoneProblem,
      tabProblem,
      hearingNotice,
      retryMicrophone,
      addSource,
      pause,
      resume,
      stopAndFlush,
      autoStoppingMeetingId,
      consentMessage,
    }),
    [
      activeMeetingId,
      sealedMeetingId,
      endToEnd,
      activeSources,
      paused,
      hearing,
      queuedChunks,
      offline,
      starting,
      startedAt,
      screenAwake,
      recordingKind,
      openNewRecording,
      desktop,
      tabDialogFor,
      openTabDialog,
      closeTabDialog,
      microphoneProblem,
      tabProblem,
      hearingNotice,
      retryMicrophone,
      addSource,
      pause,
      resume,
      stopAndFlush,
      autoStoppingMeetingId,
      consentMessage,
    ],
  );

  const systemName = browserNotice ? desktopSystemName(navigator.userAgent, navigator.platform || "") : null;

  return (
    <RecorderContext.Provider value={value}>
      {children}
      {showsPill && activeMeetingId && pathname !== `/n/${activeMeetingId}` && !autoStoppingMeetingId ? <RecordingPill meetingId={activeMeetingId} /> : null}
      {stopWarningSeconds !== null && activeMeetingId && !autoStoppingMeetingId ? (
        <Modal title="Ainda está aí?" description={`Não ouço som há um tempo. A gravação para sozinha em ${stopWarningSeconds} segundos.`} dataEl="aviso-inatividade" onClose={keepRecording} width={420}>
          <div className="row" style={{ justifyContent: "flex-end", gap: 8, marginTop: 18 }}>
            <button type="button" className="btn" data-el="parar-agora" onClick={() => void stopForInactivity(activeMeetingId)}>
              Parar agora
            </button>
            <button type="button" className="btn primary" data-el="continuar-gravando" data-autofocus onClick={keepRecording}>
              Continuar gravando
            </button>
          </div>
        </Modal>
      ) : null}
      {browserNotice ? (
        <Modal
          title={`${browserNotice} não grava a chamada`}
          description={`${browserNotice} não deixa o ZumZum ouvir o som de outra aba. Para gravar reuniões, use o app do ZumZum no computador ou abra o ZumZum no Chrome.`}
          dataEl="dialogo-navegador-sem-gravacao"
          onClose={() => setBrowserNotice(null)}
          width={520}
        >
          <div className="row" style={{ justifyContent: "flex-end", gap: 8, marginTop: 18 }}>
            <button type="button" className="btn ghost" data-el="agora-nao" onClick={() => setBrowserNotice(null)}>
              Agora não
            </button>
            <Link href={APP_DOWNLOAD_HREF} className="btn primary" data-el="baixar-app" onClick={() => setBrowserNotice(null)}>
              <DownloadIcon size={14} />
              {systemName ? `Baixar o app para ${systemName}` : "Baixar o app"}
            </Link>
          </div>
        </Modal>
      ) : null}
      {keyAlert ? (
        <Modal
          title="A chave da sua conta mudou"
          description="O ZumZum tranca a gravação com a chave da sua conta. A chave que chegou agora é diferente da que este aparelho conhecia. Confira se o código abaixo é igual ao seu código de segurança na página de um time no app do computador. Se for diferente, não grave por aqui e avise o time."
          dataEl="aviso-chave-mudou"
          onClose={() => setKeyAlert(null)}
          width={480}
        >
          <p className="key-safety" data-el="codigo-de-seguranca" aria-label={`Código de segurança: ${keyAlert.safety}`}>
            {keyAlert.safety}
          </p>
          <div className="row" style={{ justifyContent: "flex-end", gap: 8, marginTop: 18 }}>
            <button type="button" className="btn ghost" data-el="agora-nao-chave" data-autofocus onClick={() => setKeyAlert(null)}>
              Agora não
            </button>
            <button type="button" className="btn primary" data-el="gravar-com-chave-nova" onClick={recordWithNewKey}>
              Gravar mesmo assim
            </button>
          </div>
        </Modal>
      ) : null}
      {startProblem ? (
        <Modal title="Não consegui começar a gravação" description={startProblem} dataEl="erro-comecar-gravacao" onClose={() => setStartProblem(null)} width={440}>
          <div className="row" style={{ justifyContent: "flex-end", gap: 8, marginTop: 18 }}>
            <button type="button" className="btn ghost" data-el="fechar-erro-gravacao" onClick={() => setStartProblem(null)}>
              Fechar
            </button>
            <button type="button" className="btn primary" data-el="tentar-gravar-de-novo" onClick={() => openNewRecording(lastRecordingRef.current)}>
              Tentar de novo
            </button>
          </div>
        </Modal>
      ) : null}
    </RecorderContext.Provider>
  );
}

export function NewRecordingButton({ label = "Nova gravação", dataEl = "nova-gravacao", primary = true }: { label?: string; dataEl?: string; primary?: boolean }) {
  const recorder = useRecorder();
  return (
    <button type="button" className={primary ? "btn primary" : "btn"} data-el={dataEl} onClick={() => recorder.openNewRecording()} disabled={recorder.activeMeetingId !== null || recorder.starting}>
      {primary ? <MicIcon size={14} /> : null}
      {label}
    </button>
  );
}

export const LOCKED_SCREEN_SETTINGS = "/configuracoes/celular";

export function RecordFab() {
  const recorder = useRecorder();
  const [choosing, setChoosing] = useState(false);
  const firstOption = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!choosing) return;
    firstOption.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setChoosing(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [choosing]);

  return (
    <>
      <button
        type="button"
        className="rec-fab"
        data-el="gravar"
        aria-label="Nova gravação"
        aria-haspopup="dialog"
        aria-expanded={choosing}
        onClick={() => setChoosing(true)}
        disabled={recorder.activeMeetingId !== null || recorder.starting}
      >
        <MicIcon size={24} />
      </button>
      {choosing ? (
        <>
          <button type="button" className="m-scrim" aria-label="Fechar" tabIndex={-1} onClick={() => setChoosing(false)} />
          <section className="m-sheet" role="dialog" aria-modal="true" aria-labelledby="como-gravar-titulo" data-el="escolher-como-gravar">
            <span className="m-sheet-grab" aria-hidden="true" />
            <h2 id="como-gravar-titulo" className="m-sheet-title">
              Como você quer gravar?
            </h2>
            <div className="m-options">
              <button
                ref={firstOption}
                type="button"
                className="m-option on"
                data-el="gravar-aqui"
                onClick={() => {
                  setChoosing(false);
                  try {
                    sessionStorage.setItem(GROW_FROM_RECORD_BUTTON, "1");
                  } catch {}
                  recorder.openNewRecording();
                }}
              >
                <span className="m-option-icon" aria-hidden="true">
                  <MicIcon size={22} />
                </span>
                <span className="m-option-text">
                  <b>Gravar aqui</b>
                  <span>{recorder.sealsRecordings ? "As notas ficam prontas no app do computador. A tela fica acesa até você parar." : "A transcrição aparece ao vivo. A tela fica acesa até você parar."}</span>
                </span>
              </button>
              <Link href={LOCKED_SCREEN_SETTINGS} className="m-option" data-el="gravar-com-a-tela-bloqueada" onClick={() => setChoosing(false)}>
                <span className="m-option-icon" aria-hidden="true">
                  <LockIcon size={22} />
                </span>
                <span className="m-option-text">
                  <b>
                    Com a tela bloqueada<span className="m-new">Novo</span>
                  </b>
                  <span>Pelo gravador do celular. A nota chega quando você mandar o áudio.</span>
                </span>
                <ChevronRightIcon />
              </Link>
            </div>
          </section>
        </>
      ) : null}
    </>
  );
}

function useClockSeconds(since: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (since === null) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [since]);
  return since === null ? 0 : Math.max(0, Math.floor((now - since) / 1000));
}

function RecordingPill({ meetingId }: { meetingId: string }) {
  const recorder = useRecorder();
  const router = useRouter();
  const [stopping, setStopping] = useState(false);
  const seconds = useClockSeconds(recorder.startedAt);

  async function stop() {
    setStopping(true);
    try {
      await recorder.stopAndFlush();
      await api(`/api/meetings/${meetingId}/stop`, { body: {} });
      router.push(`/n/${meetingId}`);
      router.refresh();
    } catch {
      router.push(`/n/${meetingId}`);
    } finally {
      setStopping(false);
    }
  }

  return (
    <div className="rec-pill" data-el="gravacao-ao-fundo">
      <Link href={`/n/${meetingId}`} className="rec-pill-open" data-el="abrir-gravacao">
        <span className="rec-pill-text">
          <b>{recorder.paused ? "Gravação pausada" : "Gravando agora"}</b>
          <span className="rec-pill-time">
            <span className={recorder.paused ? "rec-dot still" : "rec-dot"} aria-hidden="true" />
            {elapsedClock(seconds)}
          </span>
        </span>
        <span className={recorder.hearing && !recorder.paused ? "rec-wave moving" : "rec-wave"} aria-hidden="true">
          {[8, 16, 22, 12, 18, 24, 10, 14].map((height, index) => (
            <i key={index} style={{ height }} />
          ))}
        </span>
      </Link>
      <button type="button" className="rec-pill-stop" data-el="parar" aria-label="Parar" disabled={stopping} onClick={() => void stop()}>
        <StopSquare />
      </button>
    </div>
  );
}
