import unittest

from .transcripts import merge_final_transcript, normalize_transcript, update_transcript


class TranscriptTests(unittest.TestCase):
    def test_inline_hindi_progress_preserves_both_speakers(self):
        call = {"transcript": []}
        update_transcript(call, "नमस्ते, मैं कॉलसाथी हूँ। यूजर: हाँ, बोलिए।")
        self.assertEqual(call["transcript"], [
            {"role": "agent", "text": "नमस्ते, मैं कॉलसाथी हूँ।"},
            {"role": "pharmacy", "text": "हाँ, बोलिए।"},
        ])
        update_transcript(call, (
            "नमस्ते, मैं कॉलसाथी हूँ। यूजर: हाँ, बोलिए। "
            "एजेंट: दवा उपलब्ध है? यूज़र: हाँ।"
        ))
        self.assertEqual(len(call["transcript"]), 4)
        update_transcript(call, "एजेंट: नमस्ते।")
        self.assertEqual(len(call["transcript"]), 4)

    def test_display_prefers_original_and_ranking_can_use_english(self):
        payload = [{"role": "assistant", "content": "नमस्ते।", "en_text": "Hello."}]
        self.assertEqual(normalize_transcript(payload), [{"role": "agent", "text": "नमस्ते।"}])
        self.assertEqual(
            normalize_transcript(payload, prefer_english=True), [{"role": "agent", "text": "Hello."}]
        )

    def test_analytics_messages_parse_and_unlabelled_summary_is_ignored(self):
        payload = {"messages": [{"role": "user", "content": "हाँ, उपलब्ध है।"}]}
        self.assertEqual(normalize_transcript(payload), [{"role": "pharmacy", "text": "हाँ, उपलब्ध है।"}])
        self.assertEqual(normalize_transcript("The pharmacy answered."), [])

    def test_final_translation_appends_only_to_matching_progress(self):
        payload = [
            {"role": "agent", "en_text": "HELLO!"},
            {"role": "user", "en_text": "Yes, there is stock."},
        ]
        native = {"transcript": [{"role": "agent", "text": "नमस्ते।"}]}
        merge_final_transcript(native, payload)
        self.assertEqual(native["transcript"], [{"role": "agent", "text": "नमस्ते।"}])

        aligned = {"transcript": [{"role": "agent", "text": "Hello."}]}
        merge_final_transcript(aligned, payload)
        self.assertEqual(aligned["transcript"], [
            {"role": "agent", "text": "Hello."},
            {"role": "pharmacy", "text": "Yes, there is stock."},
        ])
