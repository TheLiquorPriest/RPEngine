// CORE §§1.3 and 4.1. Constant-time unlink and recency updates, one unlink per eviction.
export interface LruOptions<K, V> {
  maxEntries: number;
  maxBytes: number;
  sizeOf?: (value: V, key: K) => number;
}

interface Entry<K, V> {
  key: K;
  value: V;
  size: number;
  older?: Entry<K, V>;
  newer?: Entry<K, V>;
}

export class BoundedLru<K, V> implements Disposable {
  private readonly entries = new Map<K, Entry<K, V>>();
  private readonly options: LruOptions<K, V>;
  private newest?: Entry<K, V>;
  private oldest?: Entry<K, V>;
  private bytes = 0;
  private evictions = 0;
  private hits = 0;
  private misses = 0;

  constructor(options: LruOptions<K, V>) {
    if (![options.maxEntries, options.maxBytes].every(n => Number.isSafeInteger(n) && n >= 0)) {
      throw new RangeError("Invalid cache capacity");
    }
    this.options = { ...options };
  }

  private unlink(entry: Entry<K, V>) {
    if (entry.older) entry.older.newer = entry.newer;
    else this.oldest = entry.newer;
    if (entry.newer) entry.newer.older = entry.older;
    else this.newest = entry.older;
    entry.older = entry.newer = undefined;
  }

  private append(entry: Entry<K, V>) {
    entry.older = this.newest;
    if (this.newest) this.newest.newer = entry;
    else this.oldest = entry;
    this.newest = entry;
  }

  get(key: K) {
    const entry = this.entries.get(key);
    if (!entry) {
      this.misses++;
      return undefined;
    }
    this.hits++;
    this.unlink(entry);
    this.append(entry);
    return entry.value;
  }

  has(key: K) { return this.entries.has(key); }

  set(key: K, value: V) {
    const { maxEntries, maxBytes, sizeOf } = this.options;
    const size = sizeOf ? sizeOf(value, key)
      : value instanceof ArrayBuffer || ArrayBuffer.isView(value) ? value.byteLength
      : new TextEncoder().encode(typeof value === "string" ? value : JSON.stringify(value)).length;
    if (!Number.isSafeInteger(size) || size < 0) throw new RangeError("Invalid entry size");
    this.delete(key);
    if (size > maxBytes || !maxEntries) return false;
    while (this.oldest && (this.entries.size >= maxEntries || size > maxBytes - this.bytes)) {
      this.delete(this.oldest.key);
      this.evictions++;
    }
    const entry = { key, value, size };
    this.entries.set(key, entry);
    this.bytes += size;
    this.append(entry);
    return true;
  }

  delete(key: K) {
    const entry = this.entries.get(key);
    if (!entry) return false;
    this.unlink(entry);
    this.bytes -= entry.size;
    return this.entries.delete(key);
  }

  stats() {
    return { entries: this.entries.size, bytes: this.bytes, hits: this.hits, misses: this.misses, evictions: this.evictions };
  }

  clear() {
    this.entries.clear();
    this.newest = this.oldest = undefined;
    this.bytes = 0;
  }

  [Symbol.dispose]() { this.clear(); }
}
