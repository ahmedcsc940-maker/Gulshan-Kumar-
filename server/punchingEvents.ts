import { EventEmitter } from 'events';
import { broadcastDataChange } from './dataChangeEvents.ts';

export type PunchUpdateReason =
  | 'biometric_push'
  | 'cloud_sync'
  | 'fast_sync'
  | 'excel_import'
  | 'manual_punch'
  | 'selfie_punch';

export interface LatestPunchSummary {
  person_name: string;
  person_code: string;
  punch_time: string;
  direction: string;
  source: string;
}

export interface PunchUpdateEvent {
  reason: PunchUpdateReason;
  punch_date: string;
  inserted_count: number;
  emitted_at_ist: string;
  latest_punch?: LatestPunchSummary | null;
}

const emitter = new EventEmitter();
emitter.setMaxListeners(250);

function formatIstNowString(): string {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).formatToParts(new Date());
    const get = (t: string) => parts.find((p) => p.type === t)?.value || '00';
    const hh = get('hour') === '24' ? '00' : get('hour');
    return `${get('day')}-${get('month')}-${get('year')} ${hh}:${get('minute')}:${get('second')} IST`;
  } catch {
    return new Date().toISOString();
  }
}

export function broadcastPunchingUpdate(
  event: Omit<PunchUpdateEvent, 'emitted_at_ist'> & { emitted_at_ist?: string }
): void {
  const payload: PunchUpdateEvent = {
    ...event,
    emitted_at_ist: event.emitted_at_ist || formatIstNowString(),
  };
  emitter.emit('punch_update', payload);
  broadcastDataChange(`punch:${event.reason}`, {
    hasFileChange: event.reason === 'selfie_punch',
  });
}

export function subscribePunchingUpdates(listener: (event: PunchUpdateEvent) => void): () => void {
  emitter.on('punch_update', listener);
  return () => {
    emitter.off('punch_update', listener);
  };
}
