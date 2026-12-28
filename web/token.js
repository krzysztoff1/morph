// Every request to Morph's API carries this start's token, read from the page's own HTML. A request that
// changes something is sent as JSON unless it is a file upload.
const token = document.querySelector('meta[name="morph-token"]')?.content || "";
const original = window.fetch.bind(window);
export const apiHeaders = (init = {}) => {
  const headers = new Headers(init.headers || {});
  headers.set("x-morph-token", token);
  const method = String(init.method || "GET").toUpperCase();
  if (method !== "GET" && !(init.body instanceof FormData) && !headers.has("content-type")) headers.set("content-type", "application/json");
  return headers;
};
window.fetch = (input, init = {}) => {
  const url = typeof input === "string" ? input : input.url;
  if (!url.startsWith("/api/") && !url.startsWith(`${location.origin}/api/`)) return original(input, init);
  return original(input, { ...init, headers: apiHeaders(init) });
};
