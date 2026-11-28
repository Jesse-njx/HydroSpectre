/**
 * Serving the app under a path prefix, e.g. https://host/~user/app/ behind a reverse proxy.
 *
 * Build with VITE_BASE_PATH=/~user/app/ and Vite prefixes the bundled assets. This module does the same for
 * the URLs written in the code and returned by the API, which are all root-relative ("/api/v1/...", "/img/...").
 * With the default base "/" it does nothing.
 */
export const BASE: string = import.meta.env.BASE_URL.replace(/\/$/, "");

/** Prefix a root-relative URL with the base path. Absolute URLs, and URLs that already carry it, are returned as is. */
export function withBase(url: string): string {
  if (!BASE || !url.startsWith("/") || url.startsWith("//")) return url;
  return url === BASE || url.startsWith(BASE + "/") ? url : BASE + url;
}

if (BASE && typeof window !== "undefined") {
  const fetch0 = window.fetch.bind(window);
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => fetch0(typeof input === "string" ? withBase(input) : input, init);

  const open0 = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
    return (open0 as (...a: unknown[]) => void).call(this, method, typeof url === "string" ? withBase(url) : url, ...rest);
  } as typeof XMLHttpRequest.prototype.open;

  const EventSource0 = window.EventSource;
  if (EventSource0) {
    window.EventSource = class extends EventSource0 {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(typeof url === "string" ? withBase(url) : url, init);
      }
    };
  }

  const windowOpen0 = window.open.bind(window);
  window.open = (url?: string | URL, ...rest: [string?, string?]) => windowOpen0(typeof url === "string" ? withBase(url) : url, ...rest);

  // Links, images, frames and downloads whose URL comes from the API. React writes these with setAttribute.
  const URL_ATTRS = new Set(["src", "href", "poster", "action"]);
  const setAttribute0 = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (this: Element, name: string, value: string) {
    const v = typeof value === "string" && URL_ATTRS.has(name.toLowerCase()) && this.namespaceURI === "http://www.w3.org/1999/xhtml" ? withBase(value) : value;
    return setAttribute0.call(this, name, v);
  };
  // ...and some of them (an image's src, for one) by assigning the property.
  const props: [{ prototype: object }, string][] = [
    [HTMLImageElement, "src"],
    [HTMLAnchorElement, "href"],
    [HTMLIFrameElement, "src"],
    [HTMLSourceElement, "src"],
    [HTMLMediaElement, "src"],
    [HTMLVideoElement, "poster"],
    [HTMLLinkElement, "href"],
  ];
  for (const [ctor, prop] of props) {
    const d = Object.getOwnPropertyDescriptor(ctor.prototype, prop);
    if (!d?.set || !d.get) continue;
    const set0 = d.set;
    Object.defineProperty(ctor.prototype, prop, {
      ...d,
      set(this: Element, value: unknown) {
        set0.call(this, typeof value === "string" ? withBase(value) : value);
      },
    });
  }
}
