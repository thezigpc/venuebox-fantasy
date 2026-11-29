// Log lines never carry an API key or a provider URL that carries one. Anything that looks
// like a key in a query string or a header is masked before a line is written.

const PATTERNS: [RegExp, string][] = [
  [/([?&](?:key|api_?key|apikey|token|access_token|subscription-key)=)[^&\s"']+/gi, "$1***"],
  [/((?:authorization|ocp-apim-subscription-key|x-api-key)["']?\s*[:=]\s*["']?)(?:bearer\s+|basic\s+)?[^\s"',}]+/gi, "$1***"],
];

export function redact(s: string): string {
  let out = s;
  for (const [re, to] of PATTERNS) out = out.replace(re, to);
  return out;
}

/** A URL safe to show staff or log: the host and path, never the query. */
export function safeUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname}`;
  } catch {
    return "(a URL)";
  }
}
