/**
 * POST JSON and read the reply without throwing.
 *
 * - network failure (offline, server down)  -> { networkError: true }
 * - a reply that is not JSON (e.g. an HTML "502 Bad Gateway" page from a proxy)
 *   -> { ok: false, data: { error: "Server error (502). Please try again." } }
 * Before, both cases ended in the same `catch` and the user always saw
 * "Network error", even when the network was fine and the server failed.
 */
export type JsonResult = {
  ok: boolean;
  status: number;
  data: { error?: string; message?: string; [key: string]: any };
  networkError: boolean;
};

export async function postJson(url: string, body: unknown): Promise<JsonResult> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify(body),
    });
  } catch {
    return { ok: false, status: 0, data: { error: "Could not reach the server. Check your connection." }, networkError: true };
  }

  let data: JsonResult["data"] = {};
  try {
    data = await response.json();
  } catch {
    data = response.ok ? {} : { error: `Server error (${response.status}). Please try again.` };
  }
  if (!response.ok && !data.error) data.error = `Server error (${response.status}). Please try again.`;
  return { ok: response.ok, status: response.status, data, networkError: false };
}
