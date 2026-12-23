import { useEffect, useRef, useState } from "react";
import {
  bookingAttemptHeader, bookingRecoveryPaths, type BookingOutcome, type BookingPolicy,
  type BookingResult, type BookingSelection,
} from "@shared/public-booking-recovery";
import { apiFetch } from "@/lib/api";

type SavedAttempt = {
  token: string;
  selection: BookingSelection;
  admitUntil: string;
  submitted: boolean;
};

type BookingInput = {
  barberId: number;
  serviceId: number;
  startTime: Date;
  customerName: string;
  customerPhone: string;
  customerEmail?: string;
  whatsappOptIn: boolean;
  smsOptIn: boolean;
};

const storageKey = (locationId: number) => `booking-attempt-v1:${locationId}`;
const selectionKey = (selection: BookingSelection) => `${selection.serviceId}:${selection.barberId}:${selection.startTime}`;
const unavailableMessage = "Não foi possível iniciar a marcação. Verifique a ligação e tente novamente.";

function readAttempt(locationId: number): SavedAttempt | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey(locationId)) || "null") as SavedAttempt | null;
    return saved && /^[A-Za-z0-9_-]{43}$/.test(saved.token) && saved.selection ? saved : null;
  } catch {
    return null;
  }
}

function persistAttempt(locationId: number, attempt: SavedAttempt) {
  // A browser that cannot persist the reference must not send a protected write.
  sessionStorage.setItem(storageKey(locationId), JSON.stringify(attempt));
}

async function getPolicy(locationId: number) {
  const response = await apiFetch(bookingRecoveryPaths.status, {
    headers: { "X-Location-Id": String(locationId) },
    cache: "no-store",
  });
  if (!response.ok) throw new Error(unavailableMessage);
  return await response.json() as BookingPolicy;
}

export function useBookingRecovery(locationId: number | null, selection: BookingSelection | null) {
  const [policyState, setPolicyState] = useState<{ locationId: number; policy: BookingPolicy } | null>(null);
  const [outcomeState, setOutcomeState] = useState<{ locationId: number; outcome: BookingResult } | null>(null);
  const [busy, setBusy] = useState(false);
  const [checkMessage, setCheckMessage] = useState("");
  const requestInProgress = useRef(false);
  const issuance = useRef<{ key: string; promise: Promise<SavedAttempt> }>();
  const original = useRef<{ token: string; input: BookingInput }>();
  const currentLocation = useRef(locationId);
  currentLocation.current = locationId;
  const policy = policyState?.locationId === locationId ? policyState?.policy : undefined;
  const saved = locationId === null ? null : readAttempt(locationId);
  const outcome = outcomeState?.locationId === locationId ? outcomeState?.outcome : undefined;
  const unresolved = saved?.submitted === true && (!outcome || outcome.state === "pending");
  const readyAttempt = Boolean(saved && selection && !saved.submitted
    && selectionKey(saved.selection) === selectionKey(selection) && Date.parse(saved.admitUntil) > Date.now());

  useEffect(() => {
    if (locationId === null) return;
    let active = true;
    const refresh = () => {
      void getPolicy(locationId).then((value) => {
        if (active) setPolicyState({ locationId, policy: value });
      }).catch(() => undefined);
    };
    refresh();
    const timer = window.setInterval(refresh, 15_000);
    window.addEventListener("online", refresh);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("online", refresh);
    };
  }, [locationId]);

  function publishResult(id: number, token: string, result: BookingResult, message = "") {
    if (currentLocation.current !== id || readAttempt(id)?.token !== token) return;
    setOutcomeState((previous) => previous?.locationId === id && previous.outcome.state !== "pending"
      ? previous : { locationId: id, outcome: result });
    setCheckMessage(message);
  }

  async function check(id: number, attempt: SavedAttempt) {
    try {
      const response = await apiFetch(bookingRecoveryPaths.result, {
        headers: { [bookingAttemptHeader]: attempt.token, "X-Location-Id": String(id) },
        cache: "no-store",
        signal: AbortSignal.timeout(8_000),
      });
      if (!response.ok) throw new Error("Result unavailable");
      const result = await response.json() as BookingResult;
      publishResult(id, attempt.token, result);
    } catch {
      publishResult(id, attempt.token, { state: "pending" }, "Ainda não foi possível verificar. Volte a consultar quando tiver ligação.");
    }
  }

  const unresolvedToken = unresolved ? saved?.token : undefined;
  useEffect(() => {
    if (locationId === null || !unresolvedToken) return;
    const attempt = readAttempt(locationId);
    if (!attempt) return;
    const checkNow = () => { void check(locationId, attempt); };
    const initial = window.setTimeout(checkNow, 400);
    const followUp = window.setTimeout(checkNow, 4_000);
    window.addEventListener("online", checkNow);
    return () => {
      window.clearTimeout(initial);
      window.clearTimeout(followUp);
      window.removeEventListener("online", checkNow);
    };
  }, [locationId, unresolvedToken]);

  async function admit(id: number, current: BookingSelection) {
    const stored = readAttempt(id);
    if (stored?.submitted) throw new Error("Verifique primeiro a tentativa anterior.");
    if (stored && selectionKey(stored.selection) === selectionKey(current) && Date.parse(stored.admitUntil) > Date.now()) {
      return stored;
    }
    const key = `${id}:${selectionKey(current)}`;
    if (issuance.current?.key === key) return issuance.current.promise;
    const promise = (async () => {
      const response = await apiFetch(bookingRecoveryPaths.attempt, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Location-Id": String(id) },
        body: JSON.stringify(current),
        signal: AbortSignal.timeout(8_000),
      });
      if (!response.ok) {
        const problem = await response.json().catch(() => null);
        throw new Error(problem?.message || unavailableMessage);
      }
      const { token, admitUntil } = await response.json() as { token: string; admitUntil: string };
      const attempt = { token, selection: current, admitUntil, submitted: false };
      if (currentLocation.current === id && !readAttempt(id)?.submitted) persistAttempt(id, attempt);
      return attempt;
    })();
    issuance.current = { key, promise };
    try {
      return await promise;
    } finally {
      if (issuance.current?.key === key) issuance.current = undefined;
    }
  }

  // Reserve admission when the contact form opens. No contact data leaves the
  // browser until the customer explicitly confirms.
  const selectedKey = selection && selectionKey(selection);
  useEffect(() => {
    if (locationId === null || !selection || !policy || policy.mode === "off"
      || policy.phase === "closed" || policy.phase === "draining" || saved?.submitted) return;
    void admit(locationId, selection).then(() => setCheckMessage("")).catch((error: Error) => setCheckMessage(error.message));
  }, [locationId, selectedKey, policy?.mode, policy?.phase]);

  async function send(id: number, attempt: SavedAttempt, input: BookingInput) {
    try {
      const response = await apiFetch(bookingRecoveryPaths.confirm, {
        method: "POST",
        headers: {
          [bookingAttemptHeader]: attempt.token, "Content-Type": "application/json", "X-Location-Id": String(id),
        },
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(12_000),
      });
      const result = await response.json() as BookingOutcome;
      if ((response.status === 201 && result.state === "confirmed")
        || ([400, 403, 409].includes(response.status) && result.state === "rejected")) {
        publishResult(id, attempt.token, result);
        return;
      }
    } catch {
      // The write may have committed even if the request was aborted locally.
    }
    await check(id, attempt);
  }

  async function submit(input: BookingInput, legacySubmit: () => Promise<unknown>) {
    if (locationId === null || requestInProgress.current || unresolved) return;
    const id = locationId;
    requestInProgress.current = true;
    setBusy(true);
    try {
      const latest = await getPolicy(id);
      setPolicyState({ locationId: id, policy: latest });
      if (latest.mode === "off") {
        // A protected flow never falls back to the old non-idempotent endpoint.
        if (readAttempt(id)) throw new Error("A recuperação está temporariamente indisponível. Volte a tentar em breve.");
        await legacySubmit();
        return;
      }
      const attempt = await admit(id, { barberId: input.barberId, serviceId: input.serviceId, startTime: input.startTime.toISOString() });
      const submitted = { ...attempt, submitted: true };
      persistAttempt(id, submitted);
      original.current = { token: submitted.token, input };
      publishResult(id, submitted.token, { state: "pending" });
      await send(id, submitted, input);
    } finally {
      requestInProgress.current = false;
      setBusy(false);
    }
  }

  async function retry() {
    if (!saved || locationId === null || requestInProgress.current) return;
    requestInProgress.current = true;
    setBusy(true);
    try {
      const previous = original.current;
      if (previous?.token === saved.token && Date.parse(saved.admitUntil) > Date.now()) {
        await send(locationId, saved, previous.input);
      } else {
        await check(locationId, saved);
      }
    } finally {
      requestInProgress.current = false;
      setBusy(false);
    }
  }

  const confirmedInput = outcome?.state === "confirmed" && saved?.token === original.current?.token
    ? original.current?.input : undefined;

  function reset() {
    if (locationId === null || (outcome?.state !== "rejected" && outcome?.state !== "expired" && outcome?.state !== "confirmed")) return;
    sessionStorage.removeItem(storageKey(locationId));
    original.current = undefined;
    setOutcomeState(null);
    setCheckMessage("");
  }

  return { policy, outcome, unresolved, readyAttempt, busy, checkMessage, submit, retry, reset, confirmedInput,
    canRetry: Boolean(saved && original.current?.token === saved.token && Date.parse(saved.admitUntil) > Date.now()) };
}
