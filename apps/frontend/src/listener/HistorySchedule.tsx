import { useState } from 'react';

export type SyncSchedule = {
  available: boolean;
  state: 'off' | 'enabled' | 'retry' | 'review' | 'reconnect';
  hours: 6 | 24 | 168 | null;
  nextRunAt: number | null;
  lastAttemptAt: number | null;
};

const cadence = { 6: 'Every 6 hours', 24: 'Daily', 168: 'Weekly' };

export function HistorySchedule({ schedule, imported, save }: {
  schedule: SyncSchedule; imported: boolean; save: (body: object) => void;
}) {
  const [open, setOpen] = useState(false);
  const { available, state, hours, nextRunAt, lastAttemptAt } = schedule;
  const configured = state !== 'off';
  const label = !configured ? 'Off' : !available || state === 'review' ? 'Paused'
    : state === 'reconnect' ? 'Disconnected' : state === 'retry' ? 'Retry pending' : hours && cadence[hours];
  return <div className="ls-schedule">
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
      Scheduled sync · {label}
    </button>
    {!available && configured && <p role="status">Scheduled sync is paused until the server key is restored.</p>}
    {state === 'retry' && available && <p role="status">Sync failed. Your saved history is unchanged. AudioShelf will retry in an hour.</p>}
    {state === 'review' && <p role="status">Progress would be removed. Use Sync to review the changes and resume.</p>}
    {state === 'reconnect' && <p role="status">Background access ended. Turn off this schedule and enable it again to reconnect.</p>}
    {available && nextRunAt !== null && <small>Next sync · {new Date(nextRunAt).toLocaleString()}</small>}
    {open && <div className="ls-panel">
      {configured ? <>
        <p>{hours && cadence[hours]} · Separate from browser sign-in</p>
        {lastAttemptAt !== null && <small>Last attempt · {new Date(lastAttemptAt).toLocaleString()}</small>}
        <p>Turning off sync keeps imported history and removes background access. To change frequency, turn it off and set it up again.</p>
        <button type="button" onClick={() => save({ enabled: false })}>Turn off scheduled sync</button>
      </> : !available ? <p>Ask your administrator to configure the listener sync key. Manual imports are available.</p>
        : !imported ? <p>Choose Review history and confirm your first import before scheduling updates.</p>
        : <form className="ls-form" onSubmit={event => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          event.currentTarget.reset();
          save({ enabled: true, hours: Number(data.get('hours')), password: data.get('password') });
        }}>
          <p>Import your progress and new listening sessions automatically, even after signing out.
            If a sync would remove progress, it pauses for your review.</p>
          <label>Sync frequency
            <select name="hours" defaultValue="24">
              <option value="6">Every 6 hours</option><option value="24">Daily</option><option value="168">Weekly</option>
            </select>
          </label>
          <label>Audiobookshelf password
            <input name="password" type="password" required maxLength={2048} autoComplete="current-password" />
          </label>
          <small>AudioShelf saves an encrypted refresh token for this schedule. Your password is used once and discarded.</small>
          <button type="submit" className="ls-primary">Enable scheduled sync</button>
        </form>}
    </div>}
  </div>;
}
