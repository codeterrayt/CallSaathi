import os

from sarvamai import SarvamAI


def main() -> None:
    key = os.environ.get("SARVAM_API_KEY")
    if not key:
        raise SystemExit("Set SARVAM_API_KEY in .env before running this check.")

    client = SarvamAI(api_subscription_key=key)
    try:
        result = client.chat.completions(
            model="sarvam-105b-conversations",
            messages=[{"role": "user", "content": "Say hello in one short sentence."}],
        )
    except Exception as error:
        raise SystemExit(f"Sarvam request failed ({type(error).__name__}).") from None

    print(result.choices[0].message.content)


if __name__ == "__main__":
    main()
