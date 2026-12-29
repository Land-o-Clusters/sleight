// Closed-select receipts carry a bounded AX value and the count of confirmed
// key-downs. The value is display data and never determines recovery.
export function macSelectDelivery(source) {
  const count = source?.keysDelivered, value = source?.lastValueRead;
  if (!Number.isSafeInteger(count) || count < 0 || count > 11) return {};
  return { keysDelivered: count,
    ...typeof value === 'string' && value.length <= 256 && !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(value)
      ? { lastValueRead: value } : {},
  };
}
