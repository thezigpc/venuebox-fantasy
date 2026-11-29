export * from "./types.js";
export * from "./time.js";
export * from "./sports.js";
export * from "./scoring.js";
export * from "./salary.js";
export * from "./standings.js";
export * from "./recommend.js";
export * from "./redact.js";

export const DEFAULT_NAME = "Fantasy League";
export const APP_ID = "fantasy";

/** Handles: what a patron is called on the boards. */
export const cleanHandle = (s: string) => s.replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim().slice(0, 32);
