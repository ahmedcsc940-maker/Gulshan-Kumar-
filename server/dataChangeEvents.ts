import { EventEmitter } from 'events';

export interface DataChangeEvent {
  seq: number;
  reason: string;
  has_file_change: boolean;
  emitted_at: string;
}

const emitter = new EventEmitter();
emitter.setMaxListeners(100);

let changeSeq = 1;
let lastChangedAt = new Date().toISOString();
let lastReason = 'startup';
let lastHasFileChange = false;

export function getCurrentDataChangeState(): DataChangeEvent {
  return {
    seq: changeSeq,
    reason: lastReason,
    has_file_change: lastHasFileChange,
    emitted_at: lastChangedAt,
  };
}

export function broadcastDataChange(
  reason: string,
  options?: { hasFileChange?: boolean }
): DataChangeEvent {
  changeSeq += 1;
  lastChangedAt = new Date().toISOString();
  lastReason = String(reason || 'mutation').slice(0, 140);
  lastHasFileChange = Boolean(options?.hasFileChange);

  const payload: DataChangeEvent = {
    seq: changeSeq,
    reason: lastReason,
    has_file_change: lastHasFileChange,
    emitted_at: lastChangedAt,
  };
  emitter.emit('db_change', payload);
  return payload;
}

export function subscribeDataChanges(listener: (event: DataChangeEvent) => void): () => void {
  emitter.on('db_change', listener);
  return () => {
    emitter.off('db_change', listener);
  };
}
