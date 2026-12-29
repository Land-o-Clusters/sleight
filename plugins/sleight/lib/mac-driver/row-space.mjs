// Each call creates a distinct private brand. Even two zeros in the same
// read must go through the correct accessor. Never index an array with a ref.
function rowSpace() {
  return class Ref {
    #value;
    constructor(value) {
      if (!Number.isSafeInteger(value) || value < 0) throw new TypeError('Invalid row');
      this.#value = value;
      Object.freeze(this);
    }
    static number(ref) { return ref.#value; }
    equals(other) { return this.#value === other.#value; }
    [Symbol.toPrimitive]() { throw new TypeError('Row coercion forbidden'); }
  };
}

export const PublicRow = rowSpace();
export const NativeIndex = rowSpace();

export class NativeTree {
  #lookup;
  constructor(snapshot, lookup) {
    this.snapshot = snapshot;
    this.text = snapshot.text;
    this.#lookup = lookup;
    Object.freeze(this);
  }
  get(ref) { return this.#lookup(NativeIndex.number(ref)); }
}
