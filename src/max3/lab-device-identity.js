// Reserve the entire namespace in the ordinary Companion API, regardless of
// casing or surrounding whitespace. A laboratory identity is accepted only
// by the independently configured pairing/transport runtime.
export const LAB_DEVICE_ID = /^max3-lab-[a-z0-9-]{1,71}$/;
export function isReservedLabComputerId(id) {
  return typeof id==='string' && /^max3-lab-/i.test(id.trim());
}
