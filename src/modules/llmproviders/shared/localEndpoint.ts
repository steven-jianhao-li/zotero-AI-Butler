/**
 * Whether an API URL points at this machine or a private network.
 *
 * Self-hosted OpenAI-compatible servers (llama.cpp server, vLLM, Rapid-MLX,
 * ...) usually run without authentication, so an API key is optional there.
 * Hosted APIs keep requiring one.
 */
export function isLocalApiUrl(apiUrl: string | undefined): boolean {
  let host: string;
  try {
    host = new URL(String(apiUrl || "").trim()).hostname.toLowerCase();
  } catch {
    return false;
  }
  host = host.replace(/^\[|\]$/g, "");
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
