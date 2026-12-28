"""Hand-calculated independent reference checks. Run with Python unittest."""

import unittest
from .rules import Datastore, bm25, rank, tokens


class PublicRules(unittest.TestCase):
    def setUp(self):
        self.state = Datastore(
            {
                "members": [{"id": "a"}, {"id": "b"}],
                "resources": [{"address": "resource:one", "text": "primary source"}],
            }
        )

    def message(self, refs=()):
        return {
            "subtask": "Record opening",
            "artifact": "Opened in 1998.",
            "rationale": "; ".join(r + ": supplies primary evidence" for r in refs)
            or "Own source observation.",
            "references": list(refs),
        }

    def test_independent_weight_vector(self):
        self.state.invoke("a", "publish_message", self.message())
        self.assertEqual(self.state.weights, [0])
        self.state.invoke("b", "publish_message", self.message(["m0"]))
        self.assertAlmostEqual(self.state.weights[0], 0.3, delta=1e-12)
        self.state.invoke("b", "publish_message", self.message(["m0"]))
        self.assertAlmostEqual(self.state.weights[0], 0.51, delta=1e-12)
        self.state.step()
        self.assertAlmostEqual(self.state.weights[0], 0.4998, delta=1e-12)

    def test_references_atomic_and_unique(self):
        self.state.invoke("a", "publish_message", self.message())
        before = self.state.observe("history")
        refused = self.state.invoke("b", "publish_message", self.message(["m0", "m1"]))
        self.assertEqual(
            refused,
            {"status": "rejected", "code": "INVALID_REFERENCE", "reference": "m1"},
        )
        self.assertEqual(self.state.observe("history"), before)
        self.assertEqual(self.state.weights, [0])
        self.state.invoke(
            "b", "publish_message", self.message(["m0", "m0", "resource:one"])
        )
        self.assertAlmostEqual(self.state.weights[0], 0.3, delta=1e-12)
        self.assertEqual(self.state.messages[1]["references"], ["m0", "resource:one"])

    def test_addition_positive_filter_and_stable_ties(self):
        self.assertEqual(
            rank([10, 6, 0], [0, 0.51, 0.9], ["m0", "m1", "m2"]), ["m1", "m0"]
        )
        self.assertEqual(rank([2, 2], [0, 0], ["m0", "m1"]), ["m0", "m1"])
        self.assertEqual(rank([0, 0], [0.99, 0.99], ["m0", "m1"]), [])
        self.assertEqual(bm25(["archive archive", "unrelated"], "absent"), [0, 0])

    def test_rejected_action_counts_until_the_limit(self):
        self.state.actions["a"] = 249
        self.state.invoke("a", "visit_messages", {"addresses": ["missing"]})
        self.assertEqual(self.state.actions["a"], 250)
        response = self.state.invoke("a", "search_datastore", {"query": "archive"})
        self.assertEqual(response, {"status": "rejected", "code": "LIMIT"})
        self.assertEqual(self.state.actions["a"], 250)
        self.assertFalse(self.state.raw[-1]["dispatched"])

    def test_explicit_local_tokenizer(self):
        self.assertEqual(
            tokens("Archive, 日期 1998."), ["Archive", ",", "日期", "1998", "."]
        )
        message = self.message()
        message["subtask"] = "opening"
        message["artifact"] = " ".join(["word"] * 255)
        self.assertEqual(
            self.state.invoke("a", "publish_message", message)["status"], "ok"
        )
        message["artifact"] += " word"
        self.assertEqual(
            self.state.invoke("a", "publish_message", message)["code"], "TOKEN_LIMIT"
        )


if __name__ == "__main__":
    unittest.main()
