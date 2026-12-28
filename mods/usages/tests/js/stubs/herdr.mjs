// Herdr API stand-in. `exec` calls stay pending until the test settles them.
export const state = { shared: {}, calls: [] };
export function exec(_cmd, argv) {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  const call = { args: argv.slice(1), resolve: (obj) => resolve({ stdout: JSON.stringify(obj) }), reject };
  state.calls.push(call);
  return promise;
}
export const appHome = () => "/stub";
export const checking = () => false;
export const shared = (k) => state.shared[k];
export const setShared = (k, v) => { state.shared[k] = v; };
export const theme = () => new Proxy({}, { get: (_t, p) => String(p) });
