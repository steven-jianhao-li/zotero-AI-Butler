/** Parse supported API URLs without exposing credentials in URL errors. */
export function parseHttpApiUrl(apiUrl: string | undefined): URL | undefined {
  if (!apiUrl) return undefined;
  try {
    const url = new URL(apiUrl.trim());
    return url.protocol === "http:" || url.protocol === "https:"
      ? url
      : undefined;
  } catch {
    return undefined;
  }
}

/** Only local HTTP(S) endpoints qualify for a keyless OpenAI-compatible request. */
export function isLocalApiUrl(apiUrl: string | undefined): boolean {
  const url = parseHttpApiUrl(apiUrl);
  if (!url) return false;
  const host = url.hostname.toLowerCase().replace(/^\[|\]$|\.$/g, "");
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host === "::1" ||
    host === "0.0.0.0"
  ) {
    return true;
  }
  const octets = host.split(".").map(Number);
  if (
    octets.length !== 4 ||
    octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)
  ) {
    return false;
  }
  const [a, b] = octets;
  return (
    a === 127 ||
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}
