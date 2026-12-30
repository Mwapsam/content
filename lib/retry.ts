/** Tries again when the connection itself fails. Any reply from the server, even an error, is returned as is. */
export async function fetchRetry(url: string, init: RequestInit & { signal: AbortSignal }, attempts = 3): Promise<Response> {
  for (let n = 1; ; n++) {
    try {
      return await fetch(url, init);
    } catch (e) {
      init.signal.throwIfAborted();
      const cause = (e as { cause?: { code?: string } }).cause?.code ?? "unknown";
      console.warn(`[network] ${new URL(url).hostname}: ${cause}, attempt ${n} of ${attempts}`);
      if (n === attempts) throw e;
      await new Promise((r) => setTimeout(r, n * 500));
    }
  }
}
