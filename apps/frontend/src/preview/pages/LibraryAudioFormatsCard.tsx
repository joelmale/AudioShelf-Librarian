import { Link } from "react-router-dom";
import { useLibraryAudioFormats } from "../../features/curator/api.js";

export function LibraryAudioFormatsCard() {
  const query = useLibraryAudioFormats();
  const inventory = query.data;
  const count = (value: number) => value.toLocaleString();
  const rows = inventory?.status === "ready" ? [
    ...[...new Set(["m4b", "mp3", ...inventory.formats.map(({ extension }) => extension)])].map((extension) => ({
      label: extension.toUpperCase() + " only",
      books: inventory.formats.find((format) => format.extension === extension)?.books ?? 0,
    })),
    { label: "Mixed formats", books: inventory.mixed },
    { label: "No audio files", books: inventory.noAudio },
  ] : [];

  return (
    <section className="v2-card" aria-labelledby="library-audio-formats">
      <div className="v2-card-head">
        <h2 id="library-audio-formats" className="v2-kicker cyan">Audio formats</h2>
      </div>
      {query.isError || inventory?.status === "failed" ? (
        <p role="alert">Could not check audio formats. Try reopening the report in a minute.</p>
      ) : query.isPending || inventory?.status === "checking" ? (
        <p role="status" className="v2-muted">
          {inventory?.status === "checking" && inventory.total != null
            ? `Checking audio formats… ${count(inventory.checked)} of ${count(inventory.total)} books processed.`
            : "Checking audio formats…"}
        </p>
      ) : inventory?.status === "ready" && (
        <>
          <p className="v2-muted">
            {inventory.total === 0 ? "No books in the library." :
              `Indexed audio file details available for ${count(inventory.total - inventory.unavailable)} of ${count(inventory.total)} books.`}
          </p>
          {inventory.total > 0 && (
            <dl style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: "0.4rem 1rem" }}>
              {inventory.total > inventory.unavailable && rows.map(({ label, books }) => (
                <div key={label} style={{ display: "contents" }}>
                  <dt>{label}</dt>
                  <dd style={{ margin: 0, textAlign: "right" }}>{count(books)}</dd>
                </div>
              ))}
              {inventory.unavailable > 0 && <>
                <dt>Format unavailable</dt>
                <dd style={{ margin: 0, textAlign: "right" }}>{count(inventory.unavailable)}</dd>
              </>}
            </dl>
          )}
        </>
      )}
      <Link to="/library/manage/audio" className="v2-button v2-button-secondary">Open Encoder</Link>
    </section>
  );
}
