import React, { useEffect, useState } from "react";
import { OrganizationAction } from "@audioshelf/shared";
import { errorMessage } from "@audioshelf/shared";

interface HistoryBatch {
  id: string;
  timestamp: string;
  actions: OrganizationAction[];
}

export const OrganizationHistory: React.FC = () => {
  const [history, setHistory] = useState<HistoryBatch[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const fetchHistory = async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/librarian/scan/history");
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.error || "Could not load import history.");
      setHistory(data.data);
      setError("");
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchHistory();
    // Refresh history every 10 seconds just in case
    const interval = setInterval(fetchHistory, 10000);
    return () => clearInterval(interval);
  }, []);

  const undoBatch = async (batch: HistoryBatch) => {
    const batchId = batch.id;
    const titles = batch.actions.map(action => action.book.title || action.target_path).join("\n");
    if (!window.confirm(`Undo all file moves in this batch?\n\n${titles}\n\nDownloads and Audiobookshelf edits will not be reversed.`)) return;
    setLoading(true);
    try {
      const res = await fetch("/api/librarian/scan/history/" + encodeURIComponent(batchId) + "/undo", { method: "POST" });
      const data = await res.json();
      if (!res.ok) {
        alert(`Rollback Error: ${data.error}`);
      } else if (data.success === false) {
        // 207: some moves could not be undone and the entry was kept for a retry.
        alert(`Rollback incomplete: ${data.message}`);
        fetchHistory();
      } else {
        alert(`Rollback Success: ${data.message}`);
        fetchHistory(); // Refresh after successful rollback
      }
    } catch (e) {
      alert(`Rollback Error: ${errorMessage(e)}`);
    } finally {
      setLoading(false);
    }
  };

  if (error) return <p role="alert">{error}</p>;
  if (history.length === 0) return <p role="status">{loading ? "Loading import history…" : "No import history is available yet."}</p>;

  return (
    <div className="v2-card" style={{ marginTop: '24px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
        <h3 style={{ margin: 0 }}>Organization History</h3>
        <button className="v2-button v2-button-secondary" onClick={fetchHistory} disabled={loading} style={{ padding: '4px 12px', fontSize: '0.8rem' }}>
          Refresh
        </button>
      </div>

      <div style={{ maxHeight: '400px', overflowY: 'auto' }}>
        {history.map(batch => (
          <div key={batch.id} style={{ marginBottom: '16px', borderBottom: '1px solid rgba(255,255,255,0.05)', paddingBottom: '16px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
              <div style={{ color: 'var(--text-secondary)', fontSize: '0.85rem' }}>
                <strong>Batch:</strong> {new Date(batch.timestamp).toLocaleString()}
              </div>
              <button 
                className="v2-button v2-button-secondary" 
                onClick={() => undoBatch(batch)}
                disabled={loading}
                style={{ padding: '4px 12px', fontSize: '0.75rem' }}
                title="Undo this specific batch of changes"
              >
                {batch.actions.some(action => action.executed && action.success) ? "Undo" : "Recover interrupted import"}
              </button>
            </div>
            <table style={{ width: '100%', textAlign: 'left', borderCollapse: 'collapse', fontSize: '0.9rem' }}>
              <tbody>
                {batch.actions.map((action, i) => (
                  <tr key={i}>
                    <td style={{ padding: '4px 0' }}>{action.book.title}</td>
                    <td style={{ padding: '4px 0', color: 'var(--primary-accent)' }}>{action.action_type}</td>
                    <td style={{ padding: '4px 0', color: 'var(--text-secondary)', fontSize: '0.8rem' }}>{action.target_path}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </div>
    </div>
  );
};
