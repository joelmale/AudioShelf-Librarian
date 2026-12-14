import { SUCCESSFUL_BESTSELLERS_RESPONSE } from "../fixtures/ui-simplification/bestsellers.mjs";

export const sampleTitle = SUCCESSFUL_BESTSELLERS_RESPONSE.results.apple[0].title;
export const sampleCandidateId = "sample-signal";
export const sampleChartTitle = SUCCESSFUL_BESTSELLERS_RESPONSE.results.audible[0].title;
export const sampleReleasePath = "/__sample/release/signal";
export const sampleListingPath = "/__sample/audiobookshelf/signal";
export const sampleScenarios = {
  baseline: "Original sample library",
  standalone: "Audiobookshelf disabled",
  "listing-delayed": "Audiobookshelf listing delayed",
  "listing-available": "Audiobookshelf listing available",
  "partial-pack": "Partially imported pack",
};

const attentionItem = (id, entityType, title, detail, actionRequired) => ({
  id,
  rawId: id,
  entityType,
  title,
  subtitle: detail,
  status: entityType === "acquisition" ? "error" : "requires_input",
  category: "needs_attention",
  actionRequired,
  updatedAt: Date.now(),
});

const review = id => ({ type: "review_intake", label: "Review in Intake", targetRoute: `/scout/intake?item=${encodeURIComponent(id)}` });

export const sampleAttention = [
  attentionItem("sample-failed", "acquisition", "The Lantern Atlas", "Sample transfer failed", {
    type: "search_again", label: "Search again", targetRoute: "/discover/search?q=The%20Lantern%20Atlas&candidateId=sample-lantern",
  }),
  attentionItem("sample-uncertain", "acquisition", "The Cloud Cartographer", "Transfer receipt unavailable", {
    type: "check_transfer", label: "Check transfer", targetRoute: "/activity/sample-uncertain",
  }),
  attentionItem("sample-hold-1", "ingest_item", "The River Observatory", "Possible duplicate edition", review("sample-hold-1")),
  attentionItem("sample-hold-2", "ingest_item", "The Quiet Meridian", "Book boundaries require review", review("sample-hold-2")),
];

export function sampleImportOutcome(verified, origin) {
  return verified
    ? { listing: "verified", label: "Listed in Audiobookshelf", absUrl: new URL(sampleListingPath, origin).href }
    : { listing: "unconfirmed", label: "Imported · listing unconfirmed", recheckItemId: "sample-listing" };
}

export function sampleListing(verified, origin) {
  return {
    id: "sample-listing",
    rawId: "sample-listing",
    entityType: "ingest_item",
    title: sampleTitle,
    subtitle: verified ? "Sample Audiobookshelf item found" : "Files moved · sample Audiobookshelf lookup unavailable",
    status: "completed",
    category: "completed",
    progress: { percent: 100 },
    importOutcome: sampleImportOutcome(verified, origin),
    updatedAt: Date.now(),
  };
}
