// Allow only typed, non-secret parameters whose names match the broad redaction rule.
export function isPublicWorkParameter(key, value) {
  if (key === 'max_tokens') return Number.isSafeInteger(value) && value >= 0;
  return key === 'authorization_id' && typeof value === 'string' &&
    /^[a-z0-9][a-z0-9_.:-]{0,199}$/i.test(value);
}
