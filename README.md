# CallSaathi

CallSaathi is a voice-first prototype for checking medicine availability and local service quotes in India. Speak your request with Wispr Flow and answer any follow-up questions. CallSaathi finds listings, asks before dialing, and shows call progress, transcripts, and confirmed results. A pharmacy search can also deliver the result by phone.

## Round 2 demo

[![CallSaathi demo thumbnail showing the confirmed Om Sai Medical result](docs/images/callsaathi-youtube-thumbnail.png)](https://youtu.be/eII0fnSfVoU)

[**Watch on YouTube**](https://youtu.be/eII0fnSfVoU) · [**Download the MP4**](https://github.com/codeterrayt/CallSaathi/releases/download/round-2-demo/CallSaathi-Round-2-Demo.mp4)

Team Code Geass built CallSaathi for the **Healthcare** track. The video includes real recordings of the Om Sai Medical stock check, the result callback, and an AC repair call. Small businesses can use the same workflow to call suppliers, check stock, and compare quotes.

## Round 2 quick start

Install Docker with the Compose plugin, clone the repository, and run this command from the repository root.

```sh
docker compose up --build
```

Open [CallSaathi on port 3000](http://localhost:3000). The main screen and both samples run without a `.env` file, API keys, or Wispr Flow. The Compose configuration disables outbound calls. [`.env.example`](.env.example) lists the settings for optional local integrations.

1. In **Pharmacy** mode, click **Run sample**. The sample chat and three masked numbers appear alongside the stock check. Open the answered call to see its transcript, price, and pickup time.
2. Switch to **General** and click **Run sample** to see a sample chat and masked numbers for a local-service quote comparison.
3. Open **History** to revisit the finished searches.

The keyless Docker samples use fictional contacts, transcripts, and quotes. They work without call audio.

## Screenshots

**Home**

![CallSaathi’s pharmacy and general modes with the voice request box](docs/images/callsaathi-home.png)

**Sample call**

![The completed pharmacy sample showing call activity, a result, and the transcript](docs/images/callsaathi-sample.png)

## Voice workflow

In a configured local instance, install Wispr Flow and focus the request box. Hold **Ctrl + Win** on Windows with Flow's default shortcut, speak, then release. CallSaathi automatically sends the completed dictation. This uses Flow's standard text insertion and requires no Wispr API key.

- **Pharmacy** — say “Find five Dolo 650 mg tablets near Andheri, Mumbai.” CallSaathi asks for any missing medicine or location details. Ask for a callback and provide your number if you want the result by phone.
- **General** — say “Find AC repair near Thane. The AC stopped cooling. My budget and timing are flexible.” CallSaathi asks about any missing details it needs for a comparable quote.
- Review the proposed businesses and say **start calls** when ready. Follow the activity in the call panel. You can also say **show transcript**, **stop calls**, or **new search**.

The configured assistant can take follow-ups in English, Hindi, or Hinglish. It uses the recent conversation to interpret requests and confirmations. Its spoken replies use Sarvam Bulbul v4 Flash with browser speech available as a fallback.

[Wispr Flow setup](https://docs.wisprflow.ai/articles/3152211871)

## Local development

Use Python 3.11+, uv, and Node.js 24. Start the backend from the repository root.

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

Open [the Vite development server](http://localhost:5173). On macOS and Linux, use `npm` in place of `npm.cmd`. The React frontend opens a WebSocket to the FastAPI backend for activity updates. Jobs are stored in SQLite, with recent workspace state also stored in the browser.

Run backend tests and build the frontend from the repository root.

```powershell
uv run python -m unittest discover -q
npm.cmd --prefix frontend run build
```

### Optional local configuration

Copy `.env.example` to a local `.env` and start the backend with `uv run --env-file .env uvicorn backend.main:app --host 127.0.0.1 --port 8000`. Keep credentials, databases, and recordings outside the public repository.

| Feature | Configuration |
| --- | --- |
| Spoken intake and follow-ups | `OPENAI_API_KEY` enables GPT‑5 Nano for intent recognition, clarification, and results. |
| Spoken assistant replies | `SARVAM_API_KEY` enables Sarvam TTS. `SARVAM_TTS_SPEAKER` optionally selects a voice. |
| Business discovery | `SERPAPI_API_KEY` enables Google Maps listings through SerpAPI. OpenAI web search can provide additional results. |
| Pharmacy discovery | OpenStreetMap is the default. `GOOGLE_PLACES_API_KEY` enables Google Places. |
| Phone calls and callbacks | Configure Sarvam Voice Agents using the steps below. |
| Saved calls in a controlled rehearsal | Set `CALLSAATHI_FEATURED_JOBS` to completed job IDs from the local database. The small dot beside **History** enables a spoken intake and replays the matching saved calls after confirmation. Featured calls are accessible to anyone who can open that app instance. |

For a private build with synthetic sample audio, place `sai-medical.wav` in `data/replay-audio` or your configured `CALLSAATHI_REPLAY_AUDIO_DIR`. The public repository contains no recordings.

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
