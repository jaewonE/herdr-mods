// Chainable element stub: every builder method returns the element; ids and click handlers are recorded.
export const byId = new Map();
export function el() {
  const node = { clicks: null, kids: [] };
  const proxy = new Proxy(node, {
    get(target, prop) {
      if (prop in target) return target[prop];
      return (...args) => {
        if (prop === "id") { target.idv = args[0]; byId.set(args[0], proxy); }
        else if (prop === "on_click") target.clicks = args[0];
        else if (prop === "when") { if (args[0]) args[1](proxy); }
        else if (prop === "child") target.kids.push(args[0]);
        else if (prop === "children") target.kids.push(...args[0]);
        return proxy;
      };
    },
  });
  return proxy;
}
