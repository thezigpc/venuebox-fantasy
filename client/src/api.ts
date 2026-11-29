// HTTP helpers. The client is always served by the server (Vite proxies in dev).

import { bgUrl } from "@bargames/sdk/client";
import { useEffect, useRef, useState } from "react";

const TOKEN_KEY = "fantasy.adminToken";

export function getToken(): string {
  try {
    return localStorage.getItem(TOKEN_KEY) ?? "";
  } catch {
    return "";
  }
}

export function setToken(token: string): void {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* storage blocked: signed in until reload */
  }
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export async function request<T>(method: string, path: string, body?: unknown, admin = false): Promise<T> {
  const headers: Record<string, string> = {};
  const token = admin ? getToken() : "";
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  let res: Response;
  try {
    res = await fetch(bgUrl(path), { method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: "no-store", credentials: "same-origin" });
  } catch {
    throw new ApiError("Can't reach the app. Check the connection and try again.", 0);
  }
  const json = (await res.json().catch(() => null)) as { error?: string } | null;
  if (!res.ok) throw new ApiError(json?.error ?? `The app answered ${res.status}.`, res.status);
  return json as T;
}

export const get = <T>(path: string) => request<T>("GET", path);
/** A staff GET by its full path (for usePoll). */
export const adminGet = <T>(path: string) => request<T>("GET", path, undefined, true);
export const adminApi = {
  get: <T>(path: string) => request<T>("GET", `/api/admin${path}`, undefined, true),
  post: <T>(path: string, body: unknown = {}) => request<T>("POST", `/api/admin${path}`, body, true),
  put: <T>(path: string, body: unknown = {}) => request<T>("PUT", `/api/admin${path}`, body, true),
  del: <T>(path: string) => request<T>("DELETE", `/api/admin${path}`, undefined, true),
};

/** Polls a GET every `ms` while the page is visible; `reload()` fetches now. */
export function usePoll<T>(path: string | null, ms: number, fetcher: (p: string) => Promise<T> = get): { data: T | null; error: string; reload: () => void } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    if (!path) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = async () => {
      try {
        const d = await fetcher(path);
        if (!live.current) return;
        setData(d);
        setError("");
      } catch (err) {
        if (live.current) setError(err instanceof Error ? err.message : "Couldn't load.");
      }
      if (live.current) timer = setTimeout(run, document.hidden ? ms * 4 : ms);
    };
    void run();
    return () => {
      live.current = false;
      if (timer) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, ms, tick]);
  return { data, error, reload: () => setTick((t) => t + 1) };
}
