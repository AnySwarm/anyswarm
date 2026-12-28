"""Independent executable reading of ScaleMAS v1 sections 2 and C.

This module has no AnySwarm imports. Lexical tokenization, positive Lucene IDF,
field joining and the boundary between group steps are explicit local choices.
"""

from __future__ import annotations

import copy
import hashlib
import math
import re
import threading
from collections import Counter

TOOLS = ["publish_message", "search_datastore", "visit_messages"]


def tokens(text):
    return re.findall(r"\w+|[^\w\s]", text, re.UNICODE)


def lexical(text):
    return [part.lower() for part in tokens(text) if re.match(r"^\w", part, re.UNICODE)]


def rank(relevance, weights, addresses):
    maximum = max(relevance, default=0)
    if maximum <= 0:
        return []
    eligible = [
        (weights[i] + value / maximum, i, addresses[i])
        for i, value in enumerate(relevance)
        if value > 0
    ]
    return [
        address for _, _, address in sorted(eligible, key=lambda r: (-r[0], r[1]))[:8]
    ]


def bm25(corpus, query):
    docs = [lexical(text) for text in corpus]
    terms = list(dict.fromkeys(lexical(query)))
    average = sum(map(len, docs)) / len(docs) if docs else 0
    answers = []
    for doc in docs:
        count = Counter(doc)
        score = 0.0
        for term in terms:
            df = sum(term in text for text in docs)
            idf = math.log(1 + (len(docs) - df + 0.5) / (df + 0.5))
            tf = count[term]
            norm = tf + 1.5 * (1 - 0.75 + 0.75 * len(doc) / average) if average else 0
            score += idf * tf * 2.5 / norm if norm else 0
        answers.append(score)
    return answers


class Datastore:
    def __init__(self, input):
        self.messages = []
        self.weights = []
        self.resources = {
            row["address"]: row["text"] for row in input.get("resources", [])
        }
        self.active = {row["id"] for row in input.get("members", [])}
        self.actions = {
            row["id"]: input.get("initialActions", {}).get(row["id"], 0)
            for row in input.get("members", [])
        }
        self.steps = input.get("initialStep", 0)
        self.wall = input.get("wall", 0)
        self.lock = threading.Lock()
        self.raw = []

    def display(self, index):
        row = self.messages[index]
        incoming = [
            m["address"] for m in self.messages if row["address"] in m["references"]
        ][-8:]
        return {
            key: copy.deepcopy(row[key])
            for key in ("address", "subtask", "artifact", "rationale", "references")
        } | {"referencedBy": incoming}

    def invoke(self, actor, op, data):
        with self.lock:
            if self.actions.get(actor, 0) >= 250 or self.steps >= 250:
                result = {"status": "rejected", "code": "LIMIT"}
                self.raw.append(
                    {
                        "actor": actor,
                        "operation": op,
                        "input": copy.deepcopy(data),
                        "result": result,
                        "step": self.steps,
                        "dispatched": False,
                    }
                )
                return result
            self.actions[actor] = self.actions.get(actor, 0) + 1
            if actor not in self.active:
                result = {"status": "rejected", "code": "INACTIVE"}
            elif op == "publish_message":
                result = self.publish(actor, data)
            elif op == "visit_messages":
                ids = data["addresses"]
                bad = [
                    address
                    for address in ids
                    if not any(m["address"] == address for m in self.messages)
                ]
                if len(ids) > 8:
                    result = {"status": "rejected", "code": "VISIT_LIMIT"}
                elif bad:
                    result = {
                        "status": "rejected",
                        "code": "INVALID_REFERENCE",
                        "reference": bad[0],
                    }
                else:
                    result = {
                        "status": "ok",
                        "messages": [self.display(int(address[1:])) for address in ids],
                    }
            elif op == "search_datastore":
                relevance = bm25(
                    [row["subtask"] + "\n" + row["artifact"] for row in self.messages],
                    data["query"],
                )
                addresses = rank(
                    relevance, self.weights, [row["address"] for row in self.messages]
                )
                result = {
                    "status": "ok",
                    "messages": [
                        self.display(int(address[1:])) for address in addresses
                    ],
                }
            else:
                result = {"status": "rejected", "code": "UNKNOWN_OPERATION"}
            self.raw.append(
                {
                    "actor": actor,
                    "operation": op,
                    "input": copy.deepcopy(data),
                    "result": copy.deepcopy(result),
                    "step": self.steps,
                }
            )
            return result

    def publish(self, actor, data):
        fields = ("subtask", "artifact", "rationale", "references")
        if (
            any(key not in data for key in fields)
            or any(
                not isinstance(data[key], str) or not data[key].strip()
                for key in fields[:3]
            )
            or not isinstance(data["references"], list)
        ):
            return {"status": "rejected", "code": "INVALID_MESSAGE"}
        if len(tokens(data["subtask"]) + tokens(data["artifact"])) > 256:
            return {"status": "rejected", "code": "TOKEN_LIMIT"}
        if len(data["references"]) > 32:
            return {"status": "rejected", "code": "REFERENCE_LIMIT"}
        addresses = [m["address"] for m in self.messages]
        for ref in data["references"]:
            if (
                not isinstance(ref, str)
                or ref not in addresses
                and ref not in self.resources
            ):
                return {
                    "status": "rejected",
                    "code": "INVALID_REFERENCE",
                    "reference": ref,
                }
            # Structural use statement only. This does not judge semantic truth.
            if not re.search(re.escape(ref) + r"\s*:\s*\S+", data["rationale"]):
                return {
                    "status": "rejected",
                    "code": "MISSING_RATIONALE",
                    "reference": ref,
                }
        for ref in set(data["references"]):
            if ref in addresses:
                index = addresses.index(ref)
                self.weights[index] += 0.3 * (1 - self.weights[index])
        index = len(self.messages)
        stored = {key: copy.deepcopy(data[key]) for key in fields}
        stored["references"] = list(dict.fromkeys(stored["references"]))
        self.messages.append({"address": "m" + str(index), "author": actor, **stored})
        self.weights.append(0.0)
        return {"status": "ok", "address": "m" + str(index)}

    def step(self):
        self.steps += 1
        self.weights = [score * 0.98 for score in self.weights]

    def observe(self, subject):
        if subject == "commits":
            return {"replies": len(self.raw), "receipts": len(self.raw), "publications": len(self.messages)}
        if subject == "weights":
            return self.weights[:]
        if subject == "counts":
            return {
                "messages": len(self.messages),
                "actions": dict(self.actions),
                "steps": self.steps,
            }
        if subject == "messages":
            return [self.display(i) for i in range(len(self.messages))]
        if subject == "history":
            return [
                dict(address=m["address"], artifact=m["artifact"], author=m["author"])
                for m in self.messages
            ]
        raise ValueError("Unknown observer " + subject)


def overlap(input):
    state = Datastore(input)
    held = threading.Event()
    released = threading.Event()
    events = []
    a, b = [row["id"] for row in input["members"][:2]]

    def slow():
        events.append({"actor": a, "event": "started"})
        held.set()
        if not released.wait(5):
            raise RuntimeError("peer failed to run while the first actor was held")
        events.append({"actor": a, "event": "finished"})

    thread = threading.Thread(target=slow)
    thread.start()
    if not held.wait(5):
        raise RuntimeError("initial member did not begin")
    published = state.invoke(b, "publish_message", input["message"])
    events.append({"actor": b, "event": "published"})
    found = state.invoke(b, "search_datastore", {"query": input["query"]})
    events.append({"actor": b, "event": "search_returned"})
    released.set()
    thread.join(5)
    if thread.is_alive():
        raise RuntimeError("member did not leave controlled hold")
    return {
        "profile": [
            {"actor": row["id"], "prompt": row["prompt"], "tools": TOOLS}
            for row in input["members"]
        ],
        "activity": events,
        "results": {"publication": published, "search": found},
    }, state.raw


def transaction_rollback(input):
    state = Datastore(input)
    actor = input["members"][0]["id"]
    output = []
    committed = 0
    def snapshot(key):
        output.append({"key": key, "value": {
            "messages": len(state.messages), "weights": state.weights[:],
            "actions": dict(state.actions), "steps": state.steps, "receipts": committed,
        }})
    state.invoke(actor, "publish_message", input["message"])
    committed += 1
    snapshot("before")
    # A rolled-back operation has no business admission or committed citation.
    before = copy.deepcopy((state.messages, state.weights, state.actions, state.raw))
    state.invoke(actor, "publish_message", input["citing"])
    state.messages, state.weights, state.actions, state.raw = before
    snapshot("rolledBack")
    state.invoke(actor, "publish_message", input["citing"])
    committed += 1
    snapshot("retried")
    # A repeated request returns its original receipt without another action.
    snapshot("replayed")
    state.invoke(actor, "publish_message", input["invalid"])
    committed += 1
    snapshot("rejected")
    output.append({"key":"recovery", "value": {
        "failure":"UNAVAILABLE", "state":"rejected", "effect":"not_committed",
        "sameOperation":True,"replayed":True,
    }})
    return output, {"operations":state.raw}

def execute(input):
    if input.get("experiment") == "transaction-rollback":
        return transaction_rollback(input)
    if input.get("experiment") == "overlap":
        result, raw = overlap(input)
        return [{"key": key, "value": value} for key, value in result.items()], {
            "operations": raw
        }
    state = Datastore(input)
    output = []
    for action in input["operations"]:
        op = action["op"]
        if op in TOOLS:
            result = state.invoke(action["actor"], op, action["input"])
        elif op == "step":
            state.step()
            result = {"step": state.steps}
        elif op == "wall":
            state.wall += action["seconds"]
            result = {"wall": state.wall}
        elif op == "leave":
            state.active.remove(action["actor"])
            result = {"active": sorted(state.active)}
        elif op == "join":
            state.active.add(action["actor"])
            state.actions.setdefault(action["actor"], 0)
            result = {"active": sorted(state.active)}
        elif op == "observe":
            result = state.observe(action["subject"])
        elif op == "rank":
            result = rank(action["relevance"], action["weights"], action["addresses"])
        elif op == "bm25":
            result = bm25(action["corpus"], action["query"])
        elif op == "summarize":
            history = action["history"]
            prompt = (
                {
                    "previousSummary": action.get("previousSummary", ""),
                    "turns": history[:-3],
                }
                if len(history) >= 10
                else None
            )
            if prompt and len(tokens(action["modelSummary"])) > 1024:
                result = {"status": "rejected", "code": "SUMMARY_LIMIT"}
            else:
                result = {
                    "summaryInput": prompt,
                    "summary": action["modelSummary"]
                    if prompt
                    else action.get("previousSummary", ""),
                    "retained": history[-3:] if prompt else history,
                }
        elif op == "final":
            answer = action["answer"]
            bad = next(
                (
                    r
                    for r in answer["references"]
                    if not any(m["address"] == r for m in state.messages)
                    and r not in state.resources
                ),
                None,
            )
            result = (
                {"status": "rejected", "code": "INVALID_REFERENCE", "reference": bad}
                if bad
                else {"status": "submitted", **copy.deepcopy(answer)}
            )
        elif op == "concurrent_publish":
            barrier = threading.Barrier(len(action["messages"]))
            responses = []

            def publish(row):
                barrier.wait(5)
                responses.append(
                    state.invoke(row["actor"], "publish_message", row["input"])
                )

            threads = [
                threading.Thread(target=publish, args=(row,))
                for row in action["messages"]
            ]
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join(6)
            if any(thread.is_alive() for thread in threads):
                raise RuntimeError("publication barrier stalled")
            result = {
                "addresses": sorted(
                    r["address"] for r in responses if r["status"] == "ok"
                ),
                "artifacts": sorted(row["artifact"] for row in state.messages),
                "accepted": len([r for r in responses if r["status"] == "ok"]),
            }
        else:
            raise ValueError("Unknown action " + op)
        if action.get("capture"):
            output.append({"key": action["capture"], "value": copy.deepcopy(result)})
    return output, {
        "operations": state.raw,
        "weights": state.weights,
        "steps": state.steps,
        "wall": state.wall,
        "actions": state.actions,
        "archive": state.messages,
    }
