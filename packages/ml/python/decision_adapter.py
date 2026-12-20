# Archimancy, 2026. Low-rank adapter fine-tuning for the bundled Torchcast decision engine,
# after the method of taxonomagic's local-decision body-adapter pilot: the base weights and
# the option-letter head stay frozen; rank-r adapters on the MLP down projections of the
# last few decoder blocks are trained on the same rendered prompts the server reads. See
# torchcast_decision/LICENSE and torchcast_decision/NOTICE for the engine.
"""Trains or installs a decision adapter.

    python decision_adapter.py --model-root DIR --artifact-digest sha256:... --rows rows.jsonl --out DIR [options]

Each line of rows.jsonl is {"state": ..., "question": {"type": "choice", "instructions", "criteria"}, "label": id},
exactly one SystemOne question as the local provider sends it. The output holds adapter.safetensors and
adapter.json; the adapter's digest covers both. Prints one JSON line with the result.
"""
import argparse
import hashlib
import json
import os
import random
import sys
import time

os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1",
                  HF_HUB_DISABLE_IMPLICIT_TOKEN="1", PYTORCH_ENABLE_MPS_FALLBACK="0")
ADAPTER_FORMAT = "archimancy.decisionAdapter/v1alpha1"


def file_digest(*paths):
    h = hashlib.sha256()
    for path in paths:
        with open(path, "rb") as f:
            data = f.read()
        h.update(os.path.basename(path).encode() + b"\0" + str(len(data)).encode() + b"\0" + data)
    return "sha256:" + h.hexdigest()


def adapter_digest(directory):
    return file_digest(os.path.join(directory, "adapter.json"), os.path.join(directory, "adapter.safetensors"))


def low_rank(torch, base, rank, alpha, generator=None):
    """Wraps a frozen Linear: y = W x + (B A x) * alpha / r, with A and B float32 and B starting at zero."""

    class LowRank(torch.nn.Module):
        def __init__(self):
            super().__init__()
            self.base, self.scale = base, alpha / rank
            self.a = torch.nn.Parameter(torch.randn(rank, base.in_features, generator=generator).mul_(1 / base.in_features ** 0.5).to(base.weight.device))
            self.b = torch.nn.Parameter(torch.zeros(base.out_features, rank, device=base.weight.device))

        def forward(self, x):
            low = (x.to(self.a.dtype) @ self.a.T) @ self.b.T
            return self.base(x) + (low * self.scale).to(x.dtype)

    return LowRank()


def targets(engine, layers):
    blocks = list(engine.body.layers)
    if not 1 <= layers <= len(blocks):
        raise ValueError(f"layers must be from 1 to {len(blocks)}")
    return [(len(blocks) - layers + i, block.mlp) for i, block in enumerate(blocks[-layers:])]


def install(torch, engine, rank, alpha, layers, state=None, seed=0):
    """Replaces the target down projections with adapters; returns {name: adapter module}."""
    generator = torch.Generator().manual_seed(seed)
    adapters = {}
    for index, mlp in targets(engine, layers):
        wrapped = low_rank(torch, mlp.down_proj, rank, alpha, generator)
        name = f"layers.{index}.mlp.down_proj"
        if state is not None:
            wrapped.a.data.copy_(state[name + ".a"].to(wrapped.a.device))
            wrapped.b.data.copy_(state[name + ".b"].to(wrapped.b.device))
        mlp.down_proj = wrapped
        adapters[name] = wrapped
    return adapters


def load(torch, engine, directory, expected_digest):
    """Installs a trained adapter for serving after checking its digest and its base."""
    from safetensors.torch import load_file
    actual = adapter_digest(directory)
    if actual != expected_digest:
        raise ValueError(f"adapter digest {actual} is not the pinned {expected_digest}")
    with open(os.path.join(directory, "adapter.json")) as f:
        meta = json.load(f)
    if meta.get("format") != ADAPTER_FORMAT:
        raise ValueError("unknown adapter format")
    state = load_file(os.path.join(directory, "adapter.safetensors"))
    install(torch, engine, meta["rank"], meta["alpha"], meta["layers"], state)
    return meta


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--model-root", required=True)
    ap.add_argument("--artifact-digest", required=True)
    ap.add_argument("--rows", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--device", default="mps")
    ap.add_argument("--rank", type=int, default=8)
    ap.add_argument("--alpha", type=float, default=16.0)
    ap.add_argument("--layers", type=int, default=4)
    ap.add_argument("--steps", type=int, default=128)
    ap.add_argument("--learning-rate", type=float, default=1e-4)
    ap.add_argument("--seed", type=int, default=0)
    ap.add_argument("--state-dir", default="")
    a = ap.parse_args()
    here = os.path.dirname(os.path.abspath(__file__))
    sys.path.insert(0, here)
    from decision_server import artifact_digest, verify_weights
    root = os.path.realpath(a.model_root)
    if artifact_digest(root) != a.artifact_digest:
        raise SystemExit(json.dumps({"error": "artifact-digest-mismatch"}))
    verify_weights(root, a.state_dir)
    import torch
    from safetensors.torch import save_file
    from torchcast_decision.model import TorchcastDecision

    random.seed(a.seed)
    torch.manual_seed(a.seed)
    with open(a.rows) as f:
        rows = [json.loads(line) for line in f if line.strip()]
    if not rows:
        raise SystemExit(json.dumps({"error": "no-training-rows"}))
    engine = TorchcastDecision(root, device=a.device, max_length=16384, images=False)
    for parameter in engine.body.parameters():
        parameter.requires_grad_(False)
    prepared = []
    for row in rows:
        rendered = engine.J.from_systemone(row["state"], row["question"])
        order = [option["id"] for option in rendered["options"]]
        if row["label"] not in order:
            raise SystemExit(json.dumps({"error": "label-not-offered"}))
        prepared.append((engine._render(rendered, order), order.index(row["label"]), len(order),
                         engine.temperature.get(rendered["type"], 1.0)))
    adapters = install(torch, engine, a.rank, a.alpha, a.layers, seed=a.seed)
    parameters = [p for adapter in adapters.values() for p in (adapter.a, adapter.b)]
    optimizer = torch.optim.Adam(parameters, lr=a.learning_rate)
    losses, started = [], time.time()
    for step in range(a.steps):
        tokens, target, count, temperature = prepared[random.randrange(len(prepared))]
        ids = torch.tensor([tokens], dtype=torch.long, device=engine.device)
        mask = torch.ones_like(ids)
        with torch.autocast(engine.device.type, dtype=torch.bfloat16):
            hidden = engine._forward(ids, [tokens], attention_mask=mask, use_cache=False, return_dict=True).last_hidden_state
        logits = (hidden[0, -1].float() @ engine.letter_rows.T)[:count] / temperature
        loss = torch.nn.functional.cross_entropy(logits[None], torch.tensor([target], device=engine.device))
        optimizer.zero_grad()
        loss.backward()
        optimizer.step()
        losses.append(float(loss.detach().cpu()))
    os.makedirs(a.out, exist_ok=True)
    save_file({f"{name}.{part}": getattr(adapter, part).detach().float().cpu().contiguous()
               for name, adapter in adapters.items() for part in ("a", "b")}, os.path.join(a.out, "adapter.safetensors"))
    window = max(1, len(losses) // 8)
    meta = {"format": ADAPTER_FORMAT, "baseArtifactDigest": a.artifact_digest, "rank": a.rank, "alpha": a.alpha,
            "layers": a.layers, "target": "mlp.down_proj", "steps": a.steps, "learningRate": a.learning_rate,
            "seed": a.seed, "rowsDigest": file_digest(a.rows), "rows": len(rows)}
    with open(os.path.join(a.out, "adapter.json"), "w") as f:
        json.dump(meta, f, indent=2, sort_keys=True)
    print(json.dumps({"adapterDigest": adapter_digest(a.out), "seconds": round(time.time() - started, 2),
                      "firstLoss": sum(losses[:window]) / window, "lastLoss": sum(losses[-window:]) / window}), flush=True)


if __name__ == "__main__":
    main()
