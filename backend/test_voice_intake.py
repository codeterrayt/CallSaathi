import unittest

from .voice_intake import stated_numbers


class DictatedNumberTests(unittest.TestCase):
    def test_spoken_digits_keep_their_original_order_and_count(self):
        self.assertEqual(
            stated_numbers("My number is plus one two zero two five five five zero one zero one."),
            ["+12025550101"],
        )

    def test_separates_pharmacy_numbers_from_medicine_details(self):
        self.assertEqual(
            stated_numbers("Find five Dolo 650 mg tablets. Call +1 202-555-0102 or +1 202-555-0103."),
            ["+12025550102", "+12025550103"],
        )

    def test_hindi_spoken_digits(self):
        self.assertEqual(
            stated_numbers("मेरा नंबर नौ आठ सात छह पाँच चार तीन दो एक शून्य है।"),
            ["+919876543210"],
        )
