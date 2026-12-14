const previewStreamType = "application/x-ndjson";

export type PreviewProgress =
  | { phase: "library" | "inventory" }
  | { phase: "audio" | "books"; processed: number; total: number };

export async function requestIntakePreview<T>(url: string, signal: AbortSignal, label: string,
  onProgress: (progress: PreviewProgress) => void, archive?: { token: string }) {
  const response = await fetch(url, {
    signal, headers: { Accept: previewStreamType, ...(archive && { "Content-Type": "application/json" }) },
    ...(archive && { method: "POST", body: JSON.stringify(archive) }),
  });
  if (response.ok && response.headers.get("content-type")?.startsWith(previewStreamType) && response.body) {
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buffer += chunk.value;
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          const message = JSON.parse(line) as { progress?: PreviewProgress; data?: T; error?: string };
          if (message.error) throw new Error(message.error);
          if (message.data !== undefined) return message.data;
          if (message.progress) onProgress(message.progress);
        }
      }
    } finally {
      reader.releaseLock();
    }
    throw new Error("The " + label + " was interrupted. Try again.");
  }

  const payload = await response.json().catch(() => null) as { data?: T; error?: string } | null;
  if (response.ok && payload?.data !== undefined) return payload.data;
  if (payload?.error) throw new Error(payload.error);
  if (response.status === 504) throw new Error("The " + label + " timed out. Try again.");
  throw new Error("The " + label + " could not be loaded. Try again.");
}
