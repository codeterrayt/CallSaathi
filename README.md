# CallSaathi

CallSaathi calls selected pharmacies to check for an exact medicine, shows conversations as updates arrive, and calls the requester with the best confirmed option. The MVP uses FastAPI, SQLite, WebSockets, and React with Vite. All state stays in a local database.

## Run the demo

From the project directory, install dependencies and run the backend with one worker.

```powershell
uv sync
uv run uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

In a second terminal:

```powershell
cd frontend
npm.cmd ci
npm.cmd run dev
```

Open `http://localhost:5173` and choose **Load sample** for simulated calls and a simulated callback. For a new search, type or dictate a request and answer any follow-up questions. Review up to three pharmacy numbers before starting the calls. You can edit the list, add numbers manually, and save contacts for future searches. Keep the Python process running for calls to continue when you close the browser tab. Reopen the app in the same browser to restore the most recent search.

The browser microphone uses Chrome's speech recognition over localhost or HTTPS. Select English or Hindi before speaking. Pharmacy discovery uses OpenStreetMap data by default, so it can only find businesses with listed numbers. Set `GOOGLE_PLACES_API_KEY` to use Google Places Text Search instead.

## Use Wispr Flow

On Windows, focus the request field, hold **Ctrl + Win** in the installed Wispr Flow app's default configuration, dictate, then release. Review the dictated brief and the structured details before starting calls. This uses Flow's normal text insertion and needs no Wispr API key. The hackathon advertises one free month of Flow Pro for Round 1 builders. Use the same setup to dictate build prompts and demo requests.

[Wispr setup](https://docs.wisprflow.ai/articles/3152211871) · [Hackathon offer](https://hackos.scaler.com/wispr/)

## Configure live Sarvam calls

The Sarvam Model APIs smoke test and the Samvaad calling API may use different credentials. Samvaad's instant outbound endpoint expects a Voice Agents workspace API key. The app reads `SARVAM_VOICE_API_KEY` for that endpoint when present, with `SARVAM_API_KEY` as a fallback. The smoke test uses only `SARVAM_API_KEY`.

```powershell
uv run --env-file .env python sarvam_smoke.py
```

1. In Sarvam Voice Agents, provision a phone number and commit two agent versions. The supplier agent asks about the exact medicine and reads back availability, quantity, total price in INR, and time until pickup in minutes. The callback agent reads out CallSaathi's saved result in the requested language. It reports when no exact match was found.
2. Use `.env.example` as the settings reference for workspace, agent, and telephony IDs. Generate fresh, separate values for the tool bearer secret and webhook URL signing secret. To limit a rehearsal to teammates, set `CALLSAATHI_LIVE_ALLOWLIST` to their comma-separated numbers, including the callback recipient. Keep live mode disabled until the setup is ready.
3. Run the webhook relay in a separate terminal. It forwards only Sarvam webhook routes to the local backend. Point a temporary HTTPS tunnel at port `8001` and set `CALLSAATHI_PUBLIC_URL` to its origin.

   ```powershell
   uv run uvicorn webhook_proxy:app --host 127.0.0.1 --port 8001 --no-access-log
   cloudflared tunnel --url http://127.0.0.1:8001
   ```

4. Configure the supplier agent's HTTPS tools at `POST /api/sarvam/progress` and `POST /api/sarvam/offer`, relative to that origin. Both use `Authorization: Bearer <SARVAM_TOOL_SECRET>`. Map `call_id` from the existing agent variable and `transcript` from the built-in **Call Transcript** context value. Use the same mapping in the offer tool, alongside `product_name`, `strength`, `form`, `quantity`, `price`, `pickup_minutes`, and optional `summary`. CallSaathi also receives the final transcript and retrieves completed recordings for dashboard playback.
5. Enable `CALLSAATHI_LIVE_ENABLED=1` and start `uv run --env-file .env uvicorn backend.main:app --host 127.0.0.1 --port 8000 --no-access-log`. Refresh the UI. Start with teammate numbers from the allowlist.

Supplier input variables are `call_id`, `pharmacy_name`, `product_name`, `strength`, `form`, `quantity`, and `locality`. Callback variables are `product_name`, `strength`, `form`, `quantity`, `locality`, `result_found`, `pharmacy_name`, `pharmacy_phone`, `price`, and `pickup_minutes`.

### Agent instructions

Use these as starting instructions in Samvaad. Insert each named variable and tool through the agent editor's `@` menu.

**Supplier agent**

> Open with one sentence: “Hi, I’m CallSaathi, an AI assistant. Do you have [quantity] [product_name] [strength] [form] available for pickup?” Speak in the language of the call. Ask only for details the pharmacy has not given: the total price for the requested quantity and when it is ready. Accept “now” as zero minutes. If a price may be per unit, ask once which it is. Clarify only a specific ambiguity, and only once. When the requested stock, total price, and pickup are clear, use the offer tool once, say “Thanks for checking,” and end the call. A clear answer counts as confirmation. Skip the read-back unless needed to resolve an ambiguity. If the pharmacy cannot help, thank them and end the call. Do not place an order or share the requester's information.
>
> Invoke the existing `report_progress` API tool immediately after each pharmacy reply, including the first, before your spoken response. Keep these calls silent. The tool's `transcript` body field uses the built-in **Call Transcript** context. Do not retype or summarize the conversation into tool arguments.

**Callback agent**

> Introduce yourself as CallSaathi and deliver the result once in the configured language. If `result_found` is true, give the pharmacy, medicine, quantity, total price, and pickup time. Otherwise say that no complete exact offer was confirmed. Skip confirmation questions and repetition. End the call after delivering the result.

Sarvam's **Test Agent → Phone** can test an individual agent on a verified number if your workspace offers it. Test calls use credits. Running the entire CallSaathi flow with real numbers requires the configured number and API above. A local timeout ends the app's wait for an outcome, so set a short call-duration limit in each Sarvam agent as well.

[Sarvam number setup](https://docs.sarvam.ai/voice-agents/deploy/telephony/rent-from-sarvam) · [Instant outbound](https://docs.sarvam.ai/voice-agents/api/instant-outbound/create) · [In-call tools](https://docs.sarvam.ai/voice-agents/build/tools/https-tool)
