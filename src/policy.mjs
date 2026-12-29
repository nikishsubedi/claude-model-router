// Policy helpers with no I/O, shared by the Node command hook and the hooks module,
// which runs without Node.

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

/** Deep merge for plain objects; arrays and other values from `b` replace those in `a`. */
export const merge = (a, b) => {
  const o = { ...a };
  for (const k in b) o[k] = isObj(a[k]) && isObj(b[k]) ? merge(a[k], b[k]) : b[k];
  return o;
};

const MODES = ['on', 'shadow', 'off'];

/**
 * The main session's mode: `mainSession.mode`, but never looser than the plugin's
 * own mode, so `MODEL_ROUTER_MODE=off` (or `shadow`) also covers the main session.
 * Anything unrecognised counts as off.
 */
export function mainMode(policy) {
  const all = policy?.mode;
  const main = policy?.mainSession?.mode ?? 'shadow';
  if (!MODES.includes(all) || !MODES.includes(main)) return 'off';
  return MODES[Math.max(MODES.indexOf(all), MODES.indexOf(main))];
}
