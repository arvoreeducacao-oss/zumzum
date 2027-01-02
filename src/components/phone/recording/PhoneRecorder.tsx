"use client";

import { usePathname, useRouter } from "next/navigation";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { appRecorder, type AppRecording, appRecorderView, followAppRecorder, followStartProblem, isInsideToolsApp, type StartProblem } from "@/lib/app-recorder";
import { listQueuedChunks } from "@/lib/chunk-queue";
import { haptic } from "@/lib/haptics";
import { isHappening, type NearbyMeeting, writeRecordingHere } from "@/lib/live-recording";
import { type PendingStop, readPendingStops, rememberStop, settlePendingStops } from "@/lib/pending-stops";
import { clockFrom, pauseClock, type RecordingClock, resumeClock } from "@/lib/recording-clock";
import { listSealedParts } from "@/lib/sealed-part-queue";
import { sealedTitle } from "@/lib/sealed-view";
import { type NewRecording, useRecorder } from "../../RecorderProvider";
import { useOfflineSince } from "../use-offline";
import { closeStage, isStageOpen, openStage } from "./stage-history";
import { StartProblemSheet } from "./StartProblemSheet";

const SETTLE_EVERY_MS = 10_000;
const never = () => () => undefined;
const NO_RECORDINGS: AppRecording[] = [];
const NO_MEETINGS: ReadonlySet<string> = new Set();

export type LiveRecording = {
  through: "app" | "browser";
  meetingId: string | null;
  title: string;
  clock: RecordingClock;
  paused: boolean;
  muted: boolean;
  refused: string | null;
};

type PhoneRecorder = {
  inApp: boolean;
  appIsQuiet: boolean;
  live: LiveRecording | null;
  asking: boolean;
  offline: boolean;
  waiting: AppRecording[];
  closing: ReadonlySet<string>;
  closed: ReadonlySet<string>;
  justStarted: boolean;
  start: (recording?: NewRecording) => void;
  pause: () => void;
  resume: () => void;
  finish: () => void;
  close: (meetingId: string, endedAt?: number) => void;
  retry: (id: string) => void;
  discard: (id: string) => void;
  stopArriving: () => void;
  offerNearby: (meeting: NearbyMeeting | null) => void;
  nearby: () => NearbyMeeting | null;
};

const PhoneRecorderContext = createContext<PhoneRecorder | null>(null);

export function usePhoneRecorder(): PhoneRecorder {
  const value = useContext(PhoneRecorderContext);
  if (!value) throw new Error("usePhoneRecorder needs PhoneRecorderProvider.");
  return value;
}

async function waitingParts(meetingId: string): Promise<number> {
  const [chunks, parts] = await Promise.all([listQueuedChunks(), listSealedParts()]);
  return [...chunks, ...parts].filter((part) => part.meetingId === meetingId).length;
}

async function stopOnServer({ meetingId, endedAt }: PendingStop): Promise<number | null> {
  const answer = await fetch(`/api/meetings/${meetingId}/stop`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ endedAt }),
    credentials: "same-origin",
  }).catch(() => null);
  return answer?.status ?? null;
}

export function meetingPath(meetingId: string): string {
  return `/n/${meetingId}`;
}

export function PhoneRecorderProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const browser = useRecorder();
  const app = useSyncExternalStore(followAppRecorder, appRecorderView, () => null);
  const insideApp = useSyncExternalStore(never, isInsideToolsApp, () => true);
  const offlineSince = useOfflineSince();
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<StartProblem | null>(null);
  const [givenTitle, setGivenTitle] = useState<string | null>(null);
  const [pausedClock, setPausedClock] = useState<RecordingClock | null>(null);
  const [closing, setClosing] = useState<ReadonlySet<string>>(NO_MEETINGS);
  const [closed, setClosed] = useState<ReadonlySet<string>>(NO_MEETINGS);
  const [justStarted, setJustStarted] = useState(false);
  const nearbyRef = useRef<NearbyMeeting | null>(null);
  const flushingRef = useRef(false);
  const settlingRef = useRef(false);
  const leavingRef = useRef<string | null>(null);
  const staleHomeRef = useRef(false);
  const pathRef = useRef(pathname);
  const { activeMeetingId, startedAt, stopAndFlush, openNewRecording } = browser;

  const live = useMemo<LiveRecording | null>(() => {
    if (app?.current) {
      const { current, runningSince, state, muted } = app;
      return {
        through: "app",
        meetingId: current.meetingId,
        title: current.title?.trim() || sealedTitle(new Date(current.startedAt).toISOString()),
        clock: { startedAt: current.startedAt, recordedMs: current.recordedMs, runningSince },
        paused: state === "paused",
        muted,
        refused: current.refused,
      };
    }
    if (activeMeetingId === null || startedAt === null) return null;
    return {
      through: "browser",
      meetingId: activeMeetingId,
      title: givenTitle ?? sealedTitle(new Date(startedAt).toISOString()),
      clock: pausedClock?.startedAt === startedAt ? pausedClock : clockFrom(startedAt),
      paused: browser.paused,
      muted: false,
      refused: null,
    };
  }, [app, activeMeetingId, startedAt, givenTitle, pausedClock, browser.paused]);

  if (justStarted && live?.meetingId && pathname === meetingPath(live.meetingId)) setJustStarted(false);

  const freshen = useCallback(() => {
    staleHomeRef.current = pathRef.current !== "/" || !navigator.onLine;
    if (navigator.onLine) router.refresh();
  }, [router]);

  useEffect(() => {
    pathRef.current = pathname;
    if (pathname !== "/" || !staleHomeRef.current || !navigator.onLine) return;
    staleHomeRef.current = false;
    router.refresh();
  }, [pathname, router]);

  const settle = useCallback(async () => {
    if (settlingRef.current || flushingRef.current) return;
    settlingRef.current = true;
    try {
      const settled = navigator.onLine ? await settlePendingStops({ now: Date.now(), waitingParts, stop: stopOnServer }) : [];
      const left = readPendingStops();
      setClosing((current) => (left.length === 0 && current.size === 0 ? current : new Set(left.map((stop) => stop.meetingId))));
      if (settled.length === 0) return;
      setClosed((current) => new Set([...current, ...settled]));
      freshen();
    } finally {
      settlingRef.current = false;
    }
  }, [freshen]);

  useEffect(() => {
    const first = setTimeout(() => void settle(), 0);
    const timer = setInterval(() => {
      if (readPendingStops().length > 0) void settle();
    }, SETTLE_EVERY_MS);
    const online = () => void settle();
    window.addEventListener("online", online);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
      window.removeEventListener("online", online);
    };
  }, [settle]);

  const leaveStage = useCallback(
    (meetingId: string | null) => {
      if (!isStageOpen()) return;
      if (meetingId !== null && navigator.onLine) router.replace(meetingPath(meetingId));
      else closeStage();
    },
    [router],
  );

  useEffect(() => {
    const leaving = leavingRef.current;
    if (leaving !== null && activeMeetingId !== leaving) {
      leavingRef.current = null;
      leaveStage(leaving);
    }
    if (activeMeetingId === null) return;
    writeRecordingHere(activeMeetingId);
    staleHomeRef.current = true;
  }, [activeMeetingId, leaveStage]);

  const deliveredId = app?.delivered?.meetingId ?? null;
  useEffect(() => {
    if (deliveredId !== null) freshen();
  }, [deliveredId, freshen]);

  useEffect(
    () =>
      followStartProblem((found) => {
        haptic("wrong");
        setProblem(found);
      }),
    [],
  );

  const start = useCallback(
    (recording: NewRecording = {}, again = false) => {
      const recorder = appRecorder();
      if (!recorder?.taken) {
        setGivenTitle(recording.title?.trim() || null);
        setJustStarted(true);
        openNewRecording(recording);
        return;
      }
      setAsking(true);
      setProblem(null);
      void recorder
        .start({ again })
        .catch(() => "failed" as const)
        .then((outcome) => {
          setAsking(false);
          if (outcome === "canceled") return;
          haptic(outcome === "started" ? "hold" : "wrong");
          if (outcome === "started") openStage();
          else setProblem(outcome);
        });
    },
    [openNewRecording],
  );

  const pauseBrowser = browser.pause;
  const resumeBrowser = browser.resume;
  const pause = useCallback(() => {
    haptic("tap");
    if (live?.through === "app") appRecorder()?.pause();
    else if (live) {
      pauseBrowser();
      setPausedClock(pauseClock(live.clock, Date.now()));
    }
  }, [live, pauseBrowser]);

  const resume = useCallback(() => {
    haptic("tap");
    if (live?.through === "app") appRecorder()?.resume();
    else if (live) {
      resumeBrowser();
      setPausedClock(resumeClock(live.clock, Date.now()));
    }
  }, [live, resumeBrowser]);

  const close = useCallback(
    (meetingId: string, endedAt?: number) => {
      rememberStop({ meetingId, at: Date.now(), endedAt });
      setClosing((current) => new Set([...current, meetingId]));
      void settle();
    },
    [settle],
  );

  const finish = useCallback(() => {
    if (!live) return;
    haptic("done");
    if (live.through === "app") {
      appRecorder()?.stop();
      staleHomeRef.current = true;
      leaveStage(live.meetingId);
      return;
    }
    const meetingId = live.meetingId;
    if (!meetingId) return;
    rememberStop({ meetingId, at: Date.now() });
    setClosing((current) => new Set([...current, meetingId]));
    flushingRef.current = true;
    leavingRef.current = meetingId;
    void stopAndFlush()
      .catch((error: unknown) => console.error("[zumzum] could not flush the recording before closing it", error))
      .finally(() => {
        flushingRef.current = false;
        void settle();
      });
  }, [leaveStage, live, settle, stopAndFlush]);

  const stopArriving = useCallback(() => setJustStarted(false), []);
  const offerNearby = useCallback((meeting: NearbyMeeting | null) => {
    nearbyRef.current = meeting;
  }, []);
  const nearby = useCallback(() => (nearbyRef.current && isHappening(nearbyRef.current, Date.now()) ? nearbyRef.current : null), []);
  const retry = useCallback((id: string) => appRecorder()?.retry(id), []);
  const discard = useCallback((id: string) => appRecorder()?.discard(id), []);

  const value = useMemo<PhoneRecorder>(
    () => ({
      inApp: app !== null,
      appIsQuiet: insideApp && app === null,
      live,
      asking: (asking && live === null) || browser.starting,
      offline: offlineSince !== null || app?.offline === true,
      waiting: app?.waiting ?? NO_RECORDINGS,
      closing,
      closed: deliveredId === null ? closed : new Set([...closed, deliveredId]),
      justStarted,
      start: (recording) => start(recording),
      pause,
      resume,
      finish,
      close,
      retry,
      discard,
      stopArriving,
      offerNearby,
      nearby,
    }),
    [app, insideApp, live, asking, browser.starting, offlineSince, closing, closed, deliveredId, justStarted, start, pause, resume, finish, close, retry, discard, stopArriving, offerNearby, nearby],
  );

  return (
    <PhoneRecorderContext value={value}>
      {children}
      {problem ? <StartProblemSheet problem={problem} onRetry={() => start({}, true)} onClose={() => setProblem(null)} /> : null}
    </PhoneRecorderContext>
  );
}
