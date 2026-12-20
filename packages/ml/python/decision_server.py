# Derived from the Torchcast Decision server (torchcast_decision/server.py, Apache-2.0,
# Copyright 2026 StartLux Labs, modifications copyright 2026 Torchcast AI) and the bounded
# serving loop of taxonomagic's local-decision native_server.py. Modified for Archimancy, 2026:
# loopback only, one request at a time, a pinned local model root verified before load, no
# downloads, no images, a JSON ready line, and exit when the launching process goes away.
# See torchcast_decision/LICENSE and torchcast_decision/NOTICE.
"""Serves a local Torchcast decision model on the SystemOne wire.

    python decision_server.py --model-root DIR --artifact-digest sha256:... --port 0 --parent-pid PID
        [--adapter DIR --adapter-digest sha256:...]

POST /v1/systemone  {"state": ..., "questions": {key: {"type", "instructions", "criteria"}}}
  -> {"answers": {key: answer}, "usage": {"input_tokens", "output_tokens"}, "model", "latency_ms"}
GET  /health        {"status": "ok", "model", "artifactDigest", "device", "max_length"}

Prints one JSON line {"ready": true, "port", "model", "artifactDigest"} on stdout once the model
is loaded and warmed up. Errors are {"error": message}: 400 for a malformed body, 422 for a
request the model cannot answer.
"""
import argparse
import hashlib
import json
import os
import sys
import time

# No network: the model root is complete and pinned.
os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1",
                  HF_HUB_DISABLE_IMPLICIT_TOKEN="1", PYTORCH_ENABLE_MPS_FALLBACK="0")

MAX_REQUEST_BYTES = 262144
# The files whose bytes name the artifact: weight checksums, serving settings, tokenizer.
IDENTITY_FILES = ("SHA256SUMS", "decision_config.json", "config.json", "tokenizer.json", "tokenizer_config.json")


def artifact_digest(root):
    h = hashlib.sha256()
    for name in IDENTITY_FILES:
        with open(os.path.join(root, name), "rb") as f:
            data = f.read()
        h.update(name.encode() + b"\0" + str(len(data)).encode() + b"\0" + data)
    return "sha256:" + h.hexdigest()


def served_digest(base, adapter):
    """The identity of a base model root served with one adapter."""
    return "sha256:" + hashlib.sha256(f"{base}+{adapter}".encode()).hexdigest()


def verify_weights(root, stamp_dir):
    """Checks every weight file against SHA256SUMS. A stamp keyed by file identity skips re-hashing unchanged files."""
    stamps = {}
    stamp_path = os.path.join(stamp_dir, "weights-verified.json") if stamp_dir else None
    if stamp_path and os.path.exists(stamp_path):
        with open(stamp_path) as f:
            stamps = json.load(f)
    verified = {}
    with open(os.path.join(root, "SHA256SUMS")) as f:
        entries = [line.split() for line in f if line.strip()]
    if not entries:
        raise ValueError("SHA256SUMS lists no weights")
    for expected, name in entries:
        path = os.path.join(root, name)
        st = os.stat(path)
        identity = f"{st.st_dev}:{st.st_ino}:{st.st_size}:{st.st_mtime_ns}:{expected}"
        if stamps.get(name) != identity:
            h = hashlib.sha256()
            with open(path, "rb") as w:
                for block in iter(lambda: w.read(8 << 20), b""):
                    h.update(block)
            if h.hexdigest() != expected:
                raise ValueError(f"weight {name} does not match SHA256SUMS")
        verified[name] = identity
    if stamp_path:
        os.makedirs(stamp_dir, exist_ok=True)
        with open(stamp_path + ".tmp", "w") as f:
            json.dump(verified, f)
        os.replace(stamp_path + ".tmp", stamp_path)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--model-root", required=True)
    ap.add_argument("--artifact-digest", required=True)
    ap.add_argument("--port", type=int, default=0)
    ap.add_argument("--device", default="mps")
    ap.add_argument("--max-length", type=int, default=16384)
    ap.add_argument("--parent-pid", type=int, required=True)
    ap.add_argument("--state-dir", default="")
    ap.add_argument("--adapter", default="")
    ap.add_argument("--adapter-digest", default="")
    a = ap.parse_args()
    root = os.path.realpath(a.model_root)
    actual = artifact_digest(root)
    if actual != a.artifact_digest:
        raise SystemExit(json.dumps({"error": "artifact-digest-mismatch", "expected": a.artifact_digest, "actual": actual}))
    verify_weights(root, a.state_dir)

    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from torchcast_decision.model import TorchcastDecision

    engine = TorchcastDecision(root, device=a.device, max_length=a.max_length, images=False)
    if a.adapter:
        import torch
        from decision_adapter import load
        meta = load(torch, engine, a.adapter, a.adapter_digest)
        if meta["baseArtifactDigest"] != actual:
            raise SystemExit(json.dumps({"error": "adapter-base-mismatch"}))
        actual = served_digest(actual, a.adapter_digest)
    with open(os.path.join(root, "decision_config.json")) as f:
        name = json.load(f).get("model_name") or os.path.basename(root)
    # One warm-up request, as the published server runs at start-up.
    engine.decide({"text": "warm-up"}, {"q": {"type": "choice", "instructions": "Pick one.", "criteria": {"a": "A.", "b": "B."}}})

    from http.server import BaseHTTPRequestHandler, HTTPServer

    class Handler(BaseHTTPRequestHandler):
        def _send(self, code, obj):
            data = json.dumps(obj).encode()
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):
            if self.path.rstrip("/") in ("/health", "/v1/health"):
                return self._send(200, {"status": "ok", "model": name, "artifactDigest": actual, "device": a.device,
                                        "max_length": min(a.max_length, int(getattr(engine.J, "CUT_LEN", a.max_length)))})
            self._send(404, {"error": "not found"})

        def do_POST(self):
            if self.path.rstrip("/") != "/v1/systemone":
                return self._send(404, {"error": "not found"})
            try:
                length = self.headers.get("Content-Length")
                if not length or not length.isdigit() or not 1 <= int(length) <= MAX_REQUEST_BYTES or self.headers.get("Transfer-Encoding"):
                    raise ValueError(f"the body must have a Content-Length of 1 to {MAX_REQUEST_BYTES} bytes")
                self.connection.settimeout(5)
                raw = self.rfile.read(int(length))
                if len(raw) != int(length):
                    raise ValueError("the body was truncated")
                body = json.loads(raw, parse_constant=lambda value: (_ for _ in ()).throw(ValueError("non-finite JSON number")))
                if not isinstance(body, dict):
                    raise ValueError("the request body must be a JSON object")
                if body.get("images"):
                    raise ValueError("images are not served")
                questions = body.get("questions")
                if not isinstance(questions, dict) or not questions or not all(isinstance(q, dict) for q in questions.values()):
                    raise ValueError("questions must be a non-empty object of objects")
            except (ValueError, TypeError) as e:
                return self._send(400, {"error": str(e)[:2048]})
            started = time.perf_counter()
            try:
                answers, usage = engine.decide(body.get("state"), questions)
            except (ValueError, TypeError, KeyError, AttributeError) as e:
                return self._send(422, {"error": (str(e) if isinstance(e, ValueError) else f"{type(e).__name__}: {e}")[:2048]})
            self._send(200, {"answers": answers, "usage": usage, "model": name,
                             "latency_ms": round(1000 * (time.perf_counter() - started), 2)})

        def log_message(self, *args):
            pass

    server = HTTPServer(("127.0.0.1", a.port), Handler)
    server.timeout = 1
    print(json.dumps({"ready": True, "port": server.server_address[1], "model": name, "artifactDigest": actual}), flush=True)
    with server:
        # Requests are served one at a time; the loop ends when the launching process is gone.
        while os.getppid() == a.parent_pid:
            server.handle_request()


if __name__ == "__main__":
    main()
