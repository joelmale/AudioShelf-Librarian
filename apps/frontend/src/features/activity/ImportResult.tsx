import type { ImportOutcome } from '@audioshelf/shared';
import { Link } from 'react-router-dom';
import { api, useInvalidate, useMutation } from '../curator/api.js';

type Props = {
  outcome: ImportOutcome;
  onChecked?: (result: ImportOutcome) => void;
};

export function ImportResult({ outcome, onChecked }: Props) {
  const invalidate = useInvalidate();
  const check = useMutation({
    mutationFn: api.recheckListing,
    onSuccess: ({ data }) => {
      invalidate(['activity-feed', 'activity-entity', 'candidate-acquisition', 'acquisitionPipeline']);
      onChecked?.(data);
    },
  });
  const result = outcome;
  const itemId = result.recheckItemId;
  return (
    <div className="import-result" aria-live="polite">
      <span>{result.label}</span>{' '}
      {result.warning && <span>{result.warning} </span>}
      {result.listing === 'verified' && result.absUrl && /^https?:\/\//i.test(result.absUrl) &&
        <a href={result.absUrl} target="_blank" rel="noopener noreferrer">Open in Audiobookshelf</a>}
      {result.listing === 'setup_incomplete' && <Link to="/settings">Review settings</Link>}
      {itemId && (result.listing === 'unconfirmed' || result.listing === 'unknown') &&
        <button className="v2-button-secondary" type="button" disabled={check.isPending}
          onClick={() => check.mutate(itemId)}>{check.isPending ? 'Checking…' : 'Check again'}</button>}
      {check.isError && <span role="alert">Could not check the listing. The imported files are unchanged.</span>}
    </div>
  );
}
