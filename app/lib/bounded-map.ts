/** Evict the oldest write first, including between scheduled TTL sweeps. */
export class BoundedMap<K, V> extends Map<K, V> {
  constructor(private readonly capacity: number) {
    super();
    if (!Number.isSafeInteger(capacity) || capacity < 1) throw new RangeError("Invalid cache capacity");
  }

  override set(key: K, value: V): this {
    this.delete(key);
    if (this.size >= this.capacity) {
      const oldest = this.keys().next();
      if (!oldest.done) this.delete(oldest.value);
    }
    return super.set(key, value);
  }
}
