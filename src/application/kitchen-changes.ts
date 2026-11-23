// A change is only an invalidation. Subscribers reload their authorized SQLite projection.
export class KitchenChanges {
  private listeners = new Set<(orderId?: string) => void>();
  subscribe(listener: (orderId?: string) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  publish(orderId?: string) {
    for (const listener of this.listeners) {
      try {
        listener(orderId);
      } catch (error) {
        console.error('[kitchen] Falló la notificación local', error);
      }
    }
  }
}
