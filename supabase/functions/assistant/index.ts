// The `assistant` Edge Function: the only place that holds the Anthropic API key.
//
// The app's assistant (app/src/assistant) sends its Claude API requests here instead of to
// api.anthropic.com. For each request this function:
//   1. checks the caller's Supabase session and that they are a household member
//   2. refuses when this month's spending has reached the cap (assistant_settings)
//   3. allows only the assistant's model and caps max_tokens
//   4. adds the API key and forwards the request, streaming the answer back
//   5. records the tokens used and their estimated cost (assistant_usage), as the caller
//
// It reads and writes the database only with the caller's own session (row level security
// applies); it never uses the service role key. Refusals use the Claude API's error shape so
// the SDK in the app reports them like any API error.
//
// Secret to set in Supabase (Edge Functions > Secrets): ANTHROPIC_API_KEY.
// Deploy without gateway JWT verification (the function verifies the session itself, and the
// browser's CORS preflight carries no token): `supabase functions deploy assistant --no-verify-jwt`.
import { createClient } from "npm:@supabase/supabase-js@2"
import { ALLOWED_MODELS, costUsd, MAX_TOKENS, type Usage, usageFromJson, usageFromSse } from "./meter.ts"

declare const EdgeRuntime: { waitUntil(promise: Promise<unknown>): void } | undefined

const ANTHROPIC_MESSAGES = "https://api.anthropic.com/v1/messages"

const cors = (req: Request): Record<string, string> => ({
  "Access-Control-Allow-Origin": req.headers.get("Origin") ?? "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  // The SDK sends its own bookkeeping headers; allow exactly what the browser asks for.
  "Access-Control-Allow-Headers": req.headers.get("Access-Control-Request-Headers") ?? "authorization, apikey, content-type",
  "Access-Control-Max-Age": "86400",
  "Vary": "Origin, Access-Control-Request-Headers"
})

const refuse = (req: Request, status: number, type: string, message: string) =>
  new Response(JSON.stringify({ type: "error", error: { type, message } }), {
    status,
    headers: { ...cors(req), "Content-Type": "application/json" }
  })

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(req) })
  const url = new URL(req.url)
  if (req.method !== "POST" || !url.pathname.endsWith("/v1/messages")) {
    return refuse(req, 404, "not_found_error", "Only POST /v1/messages is served here.")
  }

  // 1. Who is asking.
  const authorization = req.headers.get("Authorization") ?? ""
  const token = authorization.replace(/^Bearer\s+/i, "")
  const supabaseKey = req.headers.get("apikey") ?? Deno.env.get("SUPABASE_ANON_KEY") ?? ""
  if (token === "" || supabaseKey === "") return refuse(req, 401, "authentication_error", "Sign in first.")
  const supabase = createClient(Deno.env.get("SUPABASE_URL") ?? "", supabaseKey, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false }
  })
  const { data: who, error: whoError } = await supabase.auth.getUser(token)
  if (whoError !== null || who.user === null) return refuse(req, 401, "authentication_error", "The session is not valid.")

  // 2. Household members only (anyone else reads no row), and under the monthly cap.
  const { data: status, error: statusError } = await supabase.from("assistant_status").select("*").maybeSingle()
  if (statusError !== null) return refuse(req, 500, "api_error", "Could not read the assistant's settings.")
  if (status === null) return refuse(req, 403, "permission_error", "This account is not part of the household.")
  if (Number(status.spent_usd) >= Number(status.monthly_cap_usd)) {
    return refuse(req, 429, "assistant_cap_reached", "The assistant's monthly spending cap was reached.")
  }

  const apiKey = Deno.env.get("ANTHROPIC_API_KEY") ?? ""
  if (apiKey === "") return refuse(req, 503, "assistant_not_configured", "ANTHROPIC_API_KEY is not set for this function.")

  // 3. Only the assistant's own kind of request.
  let body: Record<string, unknown>
  try {
    body = await req.json()
  } catch {
    return refuse(req, 400, "invalid_request_error", "The body must be JSON.")
  }
  const model = typeof body.model === "string" ? body.model : ""
  if (!ALLOWED_MODELS.includes(model)) return refuse(req, 400, "invalid_request_error", `Model not allowed here: ${model}`)
  const maxTokens = typeof body.max_tokens === "number" ? Math.min(body.max_tokens, MAX_TOKENS) : MAX_TOKENS

  // 4. Forward with the key.
  const headers = new Headers({
    "Content-Type": "application/json",
    "x-api-key": apiKey,
    "anthropic-version": req.headers.get("anthropic-version") ?? "2023-06-01"
  })
  const beta = req.headers.get("anthropic-beta")
  if (beta !== null) headers.set("anthropic-beta", beta)
  const upstream = await fetch(`${ANTHROPIC_MESSAGES}${url.search}`, {
    method: "POST",
    headers,
    body: JSON.stringify({ ...body, max_tokens: maxTokens })
  })

  // 5. Record what it cost, as the caller.
  const record = async (used: { readonly model: string; readonly usage: Usage }) => {
    const { error } = await supabase.from("assistant_usage").insert({
      model: used.model,
      input_tokens: used.usage.input_tokens,
      output_tokens: used.usage.output_tokens,
      cache_read_tokens: used.usage.cache_read_input_tokens,
      cache_write_tokens: used.usage.cache_creation_input_tokens,
      cost_usd: costUsd(used.model, used.usage)
    })
    if (error !== null) console.error("assistant_usage insert failed:", error.message)
  }

  const contentType = upstream.headers.get("Content-Type") ?? "application/json"
  const responseHeaders = { ...cors(req), "Content-Type": contentType, "Cache-Control": "no-store" }
  const requestId = upstream.headers.get("request-id")
  if (requestId !== null) Object.assign(responseHeaders, { "request-id": requestId })

  if (!upstream.ok || upstream.body === null) {
    return new Response(await upstream.text(), { status: upstream.status, headers: responseHeaders })
  }
  if (contentType.includes("text/event-stream")) {
    const [toApp, toMeter] = upstream.body.tee()
    const metering = new Response(toMeter).text().then((text) => record(usageFromSse(text, model)))
      .catch((cause) => console.error("metering failed:", cause))
    if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(metering)
    return new Response(toApp, { status: upstream.status, headers: responseHeaders })
  }
  const text = await upstream.text()
  try {
    await record(usageFromJson(JSON.parse(text), model))
  } catch (cause) {
    console.error("metering failed:", cause)
  }
  return new Response(text, { status: upstream.status, headers: responseHeaders })
})
