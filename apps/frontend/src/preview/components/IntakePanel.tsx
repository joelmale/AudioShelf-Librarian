import React, { useEffect, useState, type FormEvent } from "react";
import { errorMessage } from "@audioshelf/shared";
import { loadSettings, updateSettings } from "../settingsClient.js";
import { useWsEvent } from "../../contexts/WebSocketProvider.js";
import { useToast } from "../../features/curator/toast";
import { ScannerControl } from "../../features/librarian/components/ScannerControl.js";
import { OrganizationHistory } from "../../features/librarian/components/OrganizationHistory.js";
import { ScanResultsReview } from "../../features/librarian/components/ScanResultsReview.js";

import { CollectionReviewPanel } from "./CollectionReviewPanel.js";
import { useLocation, useNavigate } from "react-router-dom";
import { useQuery, useMutation } from "@tanstack/react-query";
import { api, useInvalidate } from "../../features/curator/api.js";

function ItemReview({ id }: { id: string }) {
  const navigate = useNavigate();
  const location = useLocation();
  const invalidate = useInvalidate();
  const review = useQuery({
    queryKey: ["intake-review", id], queryFn: () => api.reviewIntakeItem(id), retry: false, gcTime: 0,
  });
  const item = review.data?.data;
  const back = () => location.state?.fromActivity ? navigate(-1) : navigate("/activity", { replace: true });
  const request = useMutation({
    mutationFn: () => api.importIntakeItem(id),
    onSuccess: () => invalidate(["activity-feed", "candidate-acquisition"]),
  });
  if (review.isLoading) return <p role="status">Checking the held item…</p>;
  return <section className="glass-panel" style={{ overflowWrap: "anywhere" }}>
    {review.isError || !item || item.id !== id
      ? <p role="alert">This review is unavailable. Check Activity for its current status.</p>
      : item.collection
        ? <CollectionReviewPanel initialCollectionId={item.id} />
        : <>
          <h2>{item.title}</h2>
          <p>{item.reason}</p>
          <dl><dt>Source</dt><dd>{item.source}</dd><dt>Destination</dt><dd>{item.target || "Undetermined"}</dd></dl>
          {request.isSuccess ? <p role="status">{request.data.warning ?? "Imported"}</p>
            : request.isError ? <p role="alert">{request.error.message}</p>
            : item.canImport ? <button type="button" className="v2-button-secondary" disabled={request.isPending || review.isFetching}
              onClick={() => {
                if (window.confirm(`Import "${item.title}" to ${item.target}?`)) request.mutate();
              }}>{item.duplicate ? "Import anyway" : "Retry import"}</button>
            : <p>Automatic retry is unavailable. Verify the source and destination before rescanning.</p>}
        </>}
    <button type="button" className="v2-button-secondary" disabled={request.isPending} onClick={back}>
      {request.isSuccess ? "Return to Activity" : "Cancel review"}
    </button>
  </section>;
}

const IntakeProgressStrip: React.FC = () => {
  const toast = useToast();
  const [started, setStarted] = useState(false);
  const [progress, setProgress] = useState(0);
  const [statusText, setStatusText] = useState("Idle");
  const [currentFile, setCurrentFile] = useState("");
  const [scanned, setScanned] = useState<number | null>(null);

  useWsEvent("librarian:scan_progress", (payload) => {
    setStarted(true);
    if (payload.total > 0) {
      setProgress((payload.scanned / payload.total) * 100);
    }
    setStatusText(payload.status.charAt(0).toUpperCase() + payload.status.slice(1));
    setCurrentFile(payload.currentFile);
    setScanned(payload.status === "completed" ? payload.scanned : null);
  });

  useWsEvent("librarian:scan_warning", (payload) => {
    toast(payload.message, "warning");
  });

  if (!started && statusText === "Idle") return null;

  return (
    <div className="v2-intake-progress">
      <div className="v2-intake-progress-head"><span>Status: {statusText}</span><span>{statusText === 'Discovering' ? '...' : `${Math.round(progress)}%`}</span></div>
      <div className="v2-intake-progress-bar"><div className={statusText === 'Discovering' ? 'sweep' : ''} style={{ width: statusText === 'Discovering' ? '50%' : `${progress}%` }}/></div>
      <div className="v2-intake-progress-foot">
        <span>{currentFile ? (statusText === 'Discovering' ? `Discovering: ${currentFile}` : `Scanning: ${currentFile}`) : scanned === 0 ? 'No standalone scan actions. Tracked collections are listed in Inbox overview.' : 'Ready…'}</span>
        {(statusText === 'Scanning' || statusText === 'Discovering') && <button className="v2-button-secondary" onClick={async () => { try { await fetch('/api/librarian/scan/cancel', { method: 'POST' }); } catch (e) { console.error("Failed to cancel scan", e); } }}>Cancel</button>}
      </div>
    </div>
  );
};

function IntakePolicy() {
  const [saved, setSaved] = useState<"review" | "automatic" | null>(null);
  const [mode, setMode] = useState<"review" | "automatic">("review");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => {
    let cancelled = false;
    void loadSettings().then(settings => {
      if (cancelled) return;
      const current = settings.collectionImportMode ?? "review";
      setSaved(current);
      setMode(current);
    }).catch(error => {
      if (!cancelled) setMessage(errorMessage(error));
    });
    return () => { cancelled = true; };
  }, []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!saved || saved === mode || busy) return;
    setMessage("");
    setBusy(true);
    try {
      const settings = await updateSettings({ collectionImportMode: mode });
      setSaved(settings.collectionImportMode);
      setMode(settings.collectionImportMode);
      setMessage("Collection import policy saved.");
    } catch (error) {
      setMessage(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  return <section className="intake-policy" aria-labelledby="intake-policy-heading">
    <h2 id="intake-policy-heading">Collection import policy</h2>
    <p>Applies to new collections. Possible duplicates and unclear matches stay in review.</p>
    <form onSubmit={save}>
      <label>When a collection arrives
        <select className="glass-input" value={mode} disabled={busy || !saved} onChange={event => setMode(event.target.value === "automatic" ? "automatic" : "review")}>
          <option value="review">Review first</option>
          <option value="automatic">Auto-import clear matches</option>
        </select>
      </label>
      <button type="submit" className="v2-button-secondary" disabled={busy || !saved || saved === mode}>Save policy</button>
    </form>
    {message && <p role="status">{message}</p>}
  </section>;
}

export function IntakePanel() {
  const [planOnlySession, setPlanOnlySession] = useState<boolean | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const params = new URLSearchParams(useLocation().search);
  const collectionId = params.get("collection") ?? undefined;
  const id = params.get("item");
  if (id !== null) return <ItemReview key={id} id={id} />;

  return <>
    <CollectionReviewPanel initialCollectionId={collectionId} />
    <IntakePolicy/>
    <details className="v2-manual-scan" onToggle={event => setShowHistory(event.currentTarget.open)}>
      <summary>Import history and undo<small>Review completed moves and restore a book or batch when needed.</small></summary>
      {showHistory && <OrganizationHistory/>}
    </details>
    <details className="v2-manual-scan">
      <summary>Advanced · Scan a directory<small>Preview or scan a folder outside the automatic intake flow. Tracked collections stay in Inbox overview.</small></summary>
      <ScannerControl onScanStarted={setPlanOnlySession}/>
    </details>
    <IntakeProgressStrip/>
    <ScanResultsReview planOnly={planOnlySession} onPlanOnlyDetected={setPlanOnlySession}/>
  </>;
}
