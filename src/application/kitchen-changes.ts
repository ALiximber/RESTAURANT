import type { LanEventKind, LanRealtimeEvent } from '../shared/lan';

// A change is only an invalidation emitted strictly after SQLite COMMIT.
// Subscribers reload their authorized SQLite projection.
export class KitchenChanges {
  private seq = 0;
  private listeners = new Set<(orderId?: string, event?: LanRealtimeEvent) => void>();

  get currentSeq(): number {
    return this.seq;
  }

  subscribe(listener: (orderId?: string, event?: LanRealtimeEvent) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  publish(orderId?: string, kind: LanEventKind = 'kds.updated') {
    const event: LanRealtimeEvent = {
      seq: ++this.seq,
      kind,
      at: new Date().toISOString(),
      ...(orderId ? { orderId } : {}),
    };
    for (const listener of this.listeners) {
      try {
        listener(orderId, event);
      } catch (error) {
        console.error('[kitchen] Falló la notificación local', error);
      }
    }
  }
}
