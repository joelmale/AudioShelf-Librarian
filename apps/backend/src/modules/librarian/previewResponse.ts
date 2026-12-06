import type { Request, Response } from "express";

interface PreviewProgress {
  phase: "library" | "inventory" | "audio" | "books";
  processed?: number;
  total?: number;
}

const mediaType = "application/x-ndjson";

export async function sendIntakePreview(
  req: Request,
  res: Response,
  initial: PreviewProgress,
  prepare: (signal: AbortSignal, update: (progress: PreviewProgress) => void) => Promise<unknown>,
  describeError: (error: unknown) => { status: number; message: string },
) {
  const controller = new AbortController();
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  const abort = () => {
    clearInterval(heartbeat);
    controller.abort();
  };
  res.once("close", abort);

  const streamed = req.get("accept") === mediaType;
  let progress = initial;
  const update = (next: PreviewProgress) => { progress = next; };
  const report = () => {
    if (!controller.signal.aborted && !res.writableNeedDrain) {
      res.write(JSON.stringify({ progress }) + "\n");
    }
  };

  res.vary("Accept");
  try {
    if (streamed) {
      res.set({ "Content-Type": mediaType, "Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no" });
      report();
      heartbeat = setInterval(report, 5_000);
    }

    const data = await prepare(controller.signal, update);
    if (controller.signal.aborted) return;
    if (streamed) res.end(JSON.stringify({ data }) + "\n");
    else res.json({ data });
  } catch (error) {
    if (!controller.signal.aborted) {
      const { status, message } = describeError(error);
      const result = { error: message };
      if (streamed) res.end(JSON.stringify(result) + "\n");
      else res.status(status).json(result);
    }
  } finally {
    clearInterval(heartbeat);
    res.off("close", abort);
  }
}
