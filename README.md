# CallSaathi

CallSaathi calls selected pharmacies to check for an exact medicine, shows conversations as updates arrive, and calls the requester with the best confirmed option. The MVP uses FastAPI, SQLite, WebSockets, and React with Vite. All state stays in a local database.

## Run the demo

For Round 2 evaluation, start the app with Docker Compose. This setup runs in demo mode and does not load an environment file into the container.

```sh
docker compose up --build
```

Open `http://localhost:3000`, focus the dictation box, and dictate **run sample** with Wispr Flow. Pharmacy mode shows a synthetic stock-check transcript and sample quote. General mode has a simulated vendor quote. Browser voices read the results if available. The Docker demo places no calls.

To attach audio to the pharmacy sample in a private build, place a matching synthetic recording named `sai-medical.wav` in `data/replay-audio` (or `CALLSAATHI_REPLAY_AUDIO_DIR`). Say **play recording** after the sample completes. The transcript works without the WAV.

### Run locally without Docker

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

Open `http://localhost:5173`, focus the dictation box, and say **run sample** using Wispr Flow. For a live search, dictate the medicine and any details you already know. CallSaathi asks for missing details and shows up to three pharmacy numbers. You can supply your own pharmacy numbers by voice. Say **start calls** once the plan is ready. Keep the Python process running for calls to continue when you close the browser tab. Reopen the app in the same browser to restore the most recent search.

Results appear on screen. Ask for a callback and give your number if you also want the result by phone.

Wispr Flow inserts the dictated text into the page, including on the local HTTP demo. English is the default reply and callback language. Say **switch to Hindi** to change the preferred language. The intake uses GPT‑5 Nano to route between Pharmacy and General and stream a short follow-up. Sarvam Bulbul v4 Flash reads the finished reply, with a browser-voice fallback. Say **show transcript**, **hide calls**, **stop calls**, or **new search** as needed. General mode uses OpenAI web search and checks that the cited source publishes the number and describes a relevant business before offering to call. This uses the existing `OPENAI_API_KEY` and incurs OpenAI web search charges. Pharmacy lookup uses OpenStreetMap by default or Google Places with `GOOGLE_PLACES_API_KEY`.

History opens prior searches in the same workspace, including their chat, call transcript and recording when available. Set `CALLSAATHI_FEATURED_JOBS` to the comma-separated IDs of completed calls you want to show to everyone who can open this app instance. Older searches can recover chat from the browser where it was saved.

Set `SERPAPI_API_KEY` to look up local business listings and their published phone numbers on Google Maps. General searches check listing relevance before offering to call. The existing discovery providers handle nationwide searches and serve as fallbacks.

GPT‑5 Nano interprets each spoken turn using the recent conversation and app state. It chooses the reply language, understands confirmations in English, Hindi, or Hinglish, and writes follow-ups and spoken updates from actual app events. When a call offer is pending, a clear confirmation starts that plan. The default web voice is Ritu’s warm Hindi support voice, `ritu_hi_customer_warm`. Set `SARVAM_TTS_SPEAKER` to a Bulbul v4 Flash persona ID to choose another voice. The keyless demo opens through the Run sample button.

Select **General** or say **general mode** to compare quotes for a local service. Give the area, budget, and timing by voice. If the directory has no matches, dictate the business numbers. Say **run sample** for the full simulated vendor-quote flow.

## Use Wispr Flow

On Windows, focus the request field and hold **Ctrl + Win** in the installed Wispr Flow app's default configuration. Speak, then release. CallSaathi receives each completed dictation automatically. This uses Flow's normal text insertion and needs no Wispr API key.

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

4. Configure the supplier agent's HTTPS tools at `POST /api/sarvam/progress` and `POST /api/sarvam/offer`, relative to that origin. Both use `Authorization: Bearer <SARVAM_TOOL_SECRET>`. Map `call_id` from the existing agent variable and `transcript` from the built-in **Call Transcript** context value. Use the same mapping in the offer tool, alongside `product_name`, `strength`, `form`, `quantity`, `price`, `pickup_minutes`, and optional `summary`. If your plan supports an on-start API, point it at `POST /api/sarvam/connected` with the same bearer and a JSON body containing `call_id`. The on-start hook reports **Connected**, and the first live transcript update reports **Talking**. The final webhook supplies completed results and recordings.
5. Enable `CALLSAATHI_LIVE_ENABLED=1` and start `uv run --env-file .env uvicorn backend.main:app --host 127.0.0.1 --port 8000 --no-access-log`. Refresh the UI. Start with teammate numbers from the allowlist.

Supplier input variables are `call_id`, `pharmacy_name`, `product_name`, `strength`, `form`, `quantity`, and `locality`. Callback variables are `product_name`, `strength`, `form`, `quantity`, `locality`, `result_found`, `pharmacy_name`, `pharmacy_phone`, `price`, and `pickup_minutes`.

### Agent instructions

Use these as starting instructions in Samvaad. Insert each named variable and tool through the agent editor's `@` menu.

Edit both the **Greeting** and **Instructions**, including the greeting translation for each enabled language. Start with the request or result in every language. In the conversation, identify CallSaathi truthfully if asked. Commit the changes and use the new version in the app configuration.

**Supplier agent**

Set the actual **Greeting** in each enabled language. Use the Sarvam variable picker to insert the names shown below. The Greeting is separate from the Instructions.

- Hindi greeting — क्या आपके पास [product_name] [strength] की [quantity] [form] उपलब्ध हैं?
- English greeting — Do you have [quantity] [product_name] [strength] [form] in stock?

> Ask “Do you have [quantity] [product_name] [strength] [form] available for pickup?” Speak in the language of the call. Use short, natural sentences. Ask only for missing details. Accept “now” as zero minutes. If a price may be per unit, ask once which it is. When stock, total price, and pickup are clear, use the offer tool once, say “Thanks for checking,” and end the call. A clear answer counts as confirmation. If asked who is calling, say you’re CallSaathi, an automated assistant. Do not place an order or share the requester's information.
>
> Invoke the existing `report_progress` API tool immediately after each pharmacy reply, including the first, before your spoken response. Keep these calls silent. The tool's `transcript` body field uses the built-in **Call Transcript** context. Do not retype or summarize the conversation into tool arguments.

**Callback agent**

> Lead with the result in the configured language. If `result_found` is true, give the pharmacy, medicine, quantity, total price, and pickup time. Otherwise say that no complete exact offer was confirmed. Skip confirmation questions and repetition. End the call after delivering the result.

**General vendor agent**

Add a text input variable named `opening_line`. Use the Sarvam variable picker to make `opening_line` the entire **Greeting** in each enabled language. Commit the agent and set `SARVAM_GENERAL_GREETING_VARIABLE=opening_line` alongside the newly committed version in the local configuration. In the Instructions, treat shopping as a stock and price inquiry. Mention timing only when supplied. The Greeting should contain no fixed introduction or timing template.

Set `SARVAM_GENERAL_APP_ID` and `SARVAM_GENERAL_APP_VERSION` to the ID and committed version of a separate agent. Define `call_id`, `business_name`, `service`, `locality`, `budget`, `timing`, and `requirements` as input variables. Attach the same progress tool as the supplier agent. CallSaathi extracts the vendor quote from the final transcript and reads the result on the web app.

> Open with one short question about [service] in [locality]. Use [requirements] and [timing] when relevant. For repairs, describe the stated symptom or ask for the diagnostic visit price if the fault is unknown. Listen to the answer. If the vendor can help, ask only for a price or condition they have yet to answer. Ask about pickup or delivery only when the customer requested it. Keep the customer's budget private. If the vendor gives a price whose scope is unclear, ask once what it covers. If they ask for details you do not have or need to inspect it first, capture that limitation and end. If availability and price are clear, thank them and end. If they’re unavailable, reach an automated menu, or there’s no response after one retry, end the call. If asked who is calling, identify yourself as CallSaathi, an automated assistant. Never book anything or share the requester’s contact details. Send the existing progress tool silently after each vendor reply with the actual Call Transcript context.

Both supplier agents open in Hindi by default and in English for recognized South Indian states or cities. Turn on **Switch language during call** and **Auto-detected language switch** in the committed Sarvam agent, and add the languages it should be able to use. Add this instruction to the supplier prompt:

> Follow the recipient’s language whenever it is clear or they ask for it. If the recipient says they cannot understand and their preference is unclear, use the region in [locality] to offer a likely language. For example, offer Kannada in Karnataka, Tamil in Tamil Nadu, Telugu in Andhra Pradesh or Telangana, and Malayalam in Kerala. Follow the recipient’s answer if they prefer another language.

Sarvam's **Test Agent → Phone** can test an individual agent on a verified number if your workspace offers it. Test calls use credits. Running the entire CallSaathi flow with real numbers requires the configured number and API above. A local timeout ends the app's wait for an outcome, so set a short call-duration limit in each Sarvam agent as well.

[Sarvam number setup](https://docs.sarvam.ai/voice-agents/deploy/telephony/rent-from-sarvam) · [Instant outbound](https://docs.sarvam.ai/voice-agents/api/instant-outbound/create) · [In-call tools](https://docs.sarvam.ai/voice-agents/build/tools/https-tool)
