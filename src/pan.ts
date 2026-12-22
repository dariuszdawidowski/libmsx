/** Per-channel attenuation in dB for a centered mono source. */
export type PanLaw = 0 | -3 | -4.5 | -6

/** Rejects unsupported attenuation settings and identifies the offending field. */
export function checkPanLaw(value: unknown, key: string): PanLaw {
  if (value === 0 || value === -3 || value === -4.5 || value === -6) return value
  throw RangeError(key + ' must be 0, -3, -4.5 or -6 dB')
}

/** Computes one output gain for signed pan from −1 (opposite side) to +1 (this side). */
export function monoGain(pan: number, law: PanLaw) {
  if (law === 0) return 1 + Math.min(0, pan)
  const position = (1 + pan) / 2
  if (law === -3) return Math.sqrt(position)
  // Fit the requested dB attenuation at center and unity at full pan.
  return position ** (-law / (20 * Math.log10(2)))
}
