interface AssetBinding {
  fetch(request: Request): Promise<Response>;
}

interface Env {
  ASSETS: AssetBinding;
}

const ORIGIN_PLACEHOLDER = "__SITE_ORIGIN__";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const response = await env.ASSETS.fetch(request);
    const contentType = response.headers.get("content-type") ?? "";

    if (!contentType.includes("text/html")) return response;

    const origin = new URL(request.url).origin;
    const html = (await response.text()).replaceAll(ORIGIN_PLACEHOLDER, origin);
    const headers = new Headers(response.headers);
    headers.delete("content-length");

    return new Response(html, {
      headers,
      status: response.status,
      statusText: response.statusText,
    });
  },
};
