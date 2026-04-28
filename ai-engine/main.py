import os
import json
import logging
import asyncio
import ssl
import random
import re
import math
import shutil
import subprocess
from fastapi import FastAPI, Header
from pydantic import BaseModel
from typing import Optional, Dict, Any, List, Literal
from urllib.parse import urlparse
from dotenv import load_dotenv

load_dotenv()

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("AI-Engine")

app = FastAPI(title="AI Multi-Model Analysis Engine")

OLLAMA_BASE_URL = os.getenv("OLLAMA_HOST", "http://127.0.0.1:11434").rstrip("/")
OLLAMA_REQUEST_TIMEOUT_SEC = float(os.getenv("OLLAMA_REQUEST_TIMEOUT_SEC", "120"))
OLLAMA_MAX_CONCURRENT_REQUESTS = max(1, int(os.getenv("OLLAMA_MAX_CONCURRENT_REQUESTS", "2")))
AI_ENGINE_MAX_CONCURRENT_ANALYSES = max(1, int(os.getenv("AI_ENGINE_MAX_CONCURRENT_ANALYSES", "2")))
OLLAMA_MAX_RETRIES = max(0, int(os.getenv("OLLAMA_MAX_RETRIES", "3")))
OLLAMA_RETRY_BASE_DELAY_MS = max(100, int(os.getenv("OLLAMA_RETRY_BASE_DELAY_MS", "1200")))
SNIPING_MAX_MODELS = max(1, int(os.getenv("SNIPING_MAX_MODELS", "2")))
OLLAMA_CLI_PATH = os.getenv("OLLAMA_CLI_PATH", "").strip()

AiMode = Literal["old", "new", "hybrid", "validator", "deepseek"]
TaskType = Literal["token", "momentum", "sniping"]
AI_MODES = {"old", "new", "hybrid", "validator", "deepseek"}

MODEL_CATALOG: Dict[str, Dict[str, Any]] = {
    "qwen2.5:14b": {"weight": 1.0, "role": "Legacy Lead", "family": "old"},
    "qwen2.5:7b": {"weight": 1.0, "role": "Modern Lead", "family": "new"},
    "qwen3:8b": {"weight": 1.1, "role": "NextGen Lead", "family": "new"},
    "deepseek-r1:7b": {"weight": 1.2, "role": "Reasoning Specialist", "family": "new"},
    "gemma2:9b": {"weight": 1.0, "role": "Validator", "family": "validator"},
    "gemma4:e2b": {"weight": 1.0, "role": "Elite Validator", "family": "validator"},
    "phi4:latest": {"weight": 1.0, "role": "Fallback", "family": "new"},
}
OLD_DEFAULT_MODELS = ["qwen2.5:14b", "deepseek-r1:7b", "phi4:latest"]
NEW_DEFAULT_MODELS = ["deepseek-r1:7b", "qwen3:8b", "qwen2.5:7b"]
HYBRID_DEFAULT_MODELS = ["deepseek-r1:7b", "qwen3:8b", "qwen2.5:7b"]
VALIDATOR_DEFAULT_MODELS = ["deepseek-r1:7b", "gemma4:e2b", "phi4:latest"]
DEEPSEEK_DEFAULT_MODELS = ["deepseek-r1:7b"]
VALIDATOR_PRIMARY_MODEL = os.getenv("VALIDATOR_PRIMARY_MODEL", "qwen3:8b").strip()
if VALIDATOR_PRIMARY_MODEL not in MODEL_CATALOG:
    VALIDATOR_PRIMARY_MODEL = "qwen2.5:7b"


def normalize_ai_mode(value: Optional[str]) -> AiMode:
    normalized = (value or "hybrid").strip().lower()
    if normalized in AI_MODES:
        return normalized  # type: ignore[return-value]
    return "hybrid"


def parse_model_names(env_name: str, defaults: List[str]) -> List[str]:
    configured = [
        model_name.strip()
        for model_name in os.getenv(env_name, ",".join(defaults)).split(",")
        if model_name.strip() in MODEL_CATALOG
    ]
    return configured or defaults


AI_MODE_PROFILES: Dict[AiMode, Dict[TaskType, List[str]]] = {
    "old": {
        "token": parse_model_names("OLD_TOKEN_MODELS", OLD_DEFAULT_MODELS),
        "momentum": parse_model_names("OLD_MOMENTUM_MODELS", OLD_DEFAULT_MODELS),
        "sniping": parse_model_names("OLD_SNIPING_MODELS", OLD_DEFAULT_MODELS),
    },
    "new": {
        "token": parse_model_names("NEW_TOKEN_MODELS", NEW_DEFAULT_MODELS),
        "momentum": parse_model_names("NEW_MOMENTUM_MODELS", NEW_DEFAULT_MODELS),
        "sniping": parse_model_names("NEW_SNIPING_MODELS", NEW_DEFAULT_MODELS),
    },
    "hybrid": {
        "token": parse_model_names("HYBRID_TOKEN_MODELS", HYBRID_DEFAULT_MODELS),
        "momentum": parse_model_names("HYBRID_MOMENTUM_MODELS", HYBRID_DEFAULT_MODELS),
        "sniping": parse_model_names("HYBRID_SNIPING_MODELS", HYBRID_DEFAULT_MODELS),
    },
    "validator": {
        "token": parse_model_names("VALIDATOR_TOKEN_MODELS", VALIDATOR_DEFAULT_MODELS),
        "momentum": parse_model_names("VALIDATOR_MOMENTUM_MODELS", ["qwen3:8b", "gemma4:e2b"]),
        "sniping": parse_model_names("VALIDATOR_SNIPING_MODELS", ["qwen3:8b", "gemma4:e2b"]),
    },
    "deepseek": {
        "token": ["deepseek-r1:7b"],
        "momentum": ["deepseek-r1:7b"],
        "sniping": ["deepseek-r1:7b"],
    },
}

current_ai_mode: AiMode = normalize_ai_mode(os.getenv("AI_MODE", "hybrid"))
analysis_semaphore = asyncio.Semaphore(AI_ENGINE_MAX_CONCURRENT_ANALYSES)
ollama_request_semaphore = asyncio.Semaphore(OLLAMA_MAX_CONCURRENT_REQUESTS)


class TokenData(BaseModel):
    address: str
    symbol: str
    name: str
    decimals: int
    initial_liquidity: float
    total_supply: float
    is_mint_revoked: bool
    is_freeze_revoked: bool
    is_lp_burned: bool
    top_holders: List[Dict[str, Any]]
    source: Optional[str] = "Unknown"
    social_links: Optional[Dict[str, str]] = {}
    description: Optional[str] = ""
    volume_24h: Optional[float] = 0
    volume_5m: Optional[float] = 0
    txns_24h: Optional[int] = 0
    txns_5m: Optional[int] = 0
    buy_sell_ratio_5m: Optional[float] = 0
    momentum_score: Optional[float] = 0
    price_change_5m: Optional[float] = 0
    holder_count: Optional[int] = 0
    age_hours: Optional[float] = None
    price_change_24h: Optional[float] = 0
    market_cap_usd: Optional[float] = 0
    fdv_usd: Optional[float] = 0
    security_validation_status: Optional[str] = "unverified"
    community_score: Optional[float] = 0
    social_presence_score: Optional[float] = 0
    boosts_active: Optional[int] = 0
    gecko_data: Optional[Dict[str, Any]] = None


class AnalysisResult(BaseModel):

    score: float
    decision: str
    risk_level: str
    summary: Dict[str, Any]
    reasoning: str
    model_details: Optional[List[Dict[str, Any]]] = []


class ModeConfig(BaseModel):
    ai_mode: str


def get_profile_for_mode(ai_mode: Optional[str]) -> Dict[TaskType, List[str]]:
    return AI_MODE_PROFILES[normalize_ai_mode(ai_mode)]


def get_models_for_task(task_type: TaskType, ai_mode: Optional[str]) -> List[str]:
    profile = get_profile_for_mode(ai_mode)
    selected_models = profile.get(task_type) or profile["token"]
    if task_type == "sniping":
        return selected_models[:SNIPING_MAX_MODELS]
    return selected_models


def serialize_profiles() -> Dict[str, Dict[str, List[str]]]:
    return {
        mode: {task: list(model_names) for task, model_names in task_map.items()}
        for mode, task_map in AI_MODE_PROFILES.items()
    }


def serialize_model_catalog() -> Dict[str, Dict[str, Any]]:
    return {
        model_name: {
            "role": meta["role"],
            "weight": meta["weight"],
            "family": meta["family"],
        }
        for model_name, meta in MODEL_CATALOG.items()
    }


def resolve_ollama_cli_path() -> Optional[str]:
    candidates: List[str] = []
    if OLLAMA_CLI_PATH:
        candidates.append(OLLAMA_CLI_PATH)

    which_path = shutil.which("ollama")
    if which_path:
        candidates.append(which_path)

    if os.name == "nt":
        local_appdata = os.getenv("LOCALAPPDATA")
        if local_appdata:
            candidates.append(os.path.join(local_appdata, "Programs", "Ollama", "ollama.exe"))
        candidates.append(r"C:\Program Files\Ollama\ollama.exe")

    for candidate in candidates:
        if candidate and os.path.exists(candidate):
            return candidate
    return None


def get_ollama_runtime_status() -> Dict[str, Any]:
    payload: Dict[str, Any] = {
        "available": False,
        "detected": False,
        "cli_path": None,
        "processor": "unknown",
        "active_models": 0,
        "gpu_active": False,
        "cpu_fallback": False,
        "models": [],
    }

    cli_path = resolve_ollama_cli_path()
    if not cli_path:
        payload["error"] = "ollama_cli_not_found"
        return payload

    payload["available"] = True
    payload["cli_path"] = cli_path

    try:
        completed = subprocess.run(
            [cli_path, "ps"],
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
    except Exception as exc:
        payload["error"] = f"{type(exc).__name__}: {exc}"
        return payload

    raw_output = (completed.stdout or "").strip()
    if completed.returncode != 0:
        payload["error"] = (completed.stderr or raw_output or "ollama_ps_failed").strip()
        return payload

    lines = [line.strip() for line in raw_output.splitlines() if line.strip()]
    payload["detected"] = True

    if len(lines) <= 1:
        payload["processor"] = "idle"
        return payload

    models: List[Dict[str, str]] = []
    processors: List[str] = []

    for line in lines[1:]:
        columns = re.split(r"\s{2,}", line)
        if len(columns) < 4:
            continue

        model_name = columns[0].strip()
        processor = columns[3].strip()
        models.append({
            "model": model_name,
            "processor": processor,
        })
        if processor:
            processors.append(processor)

    processor_text = ", ".join(sorted(set(processors))) if processors else "unknown"
    lower_processor_text = processor_text.lower()
    gpu_active = any(keyword in lower_processor_text for keyword in ("gpu", "cuda", "rocm", "metal", "vulkan"))
    cpu_fallback = "cpu" in lower_processor_text and not gpu_active

    payload.update({
        "processor": processor_text,
        "active_models": len(models),
        "gpu_active": gpu_active,
        "cpu_fallback": cpu_fallback,
        "models": models,
    })
    return payload


def decode_chunked_body(body: bytes) -> bytes:
    output = bytearray()
    cursor = 0

    while cursor < len(body):
        line_end = body.find(b"\r\n", cursor)
        if line_end == -1:
            break

        chunk_size_raw = body[cursor:line_end].split(b";", 1)[0]
        chunk_size = int(chunk_size_raw.decode("ascii"), 16)
        cursor = line_end + 2

        if chunk_size == 0:
            break

        output.extend(body[cursor:cursor + chunk_size])
        cursor += chunk_size + 2

    return bytes(output)


def parse_model_json(raw_text: str) -> Dict[str, Any]:
    """Extracts and parses JSON from a model's response, handling preambles and markdown blocks."""
    if not raw_text:
        return {}

    # Try direct parse first
    try:
        return json.loads(raw_text.strip())
    except json.JSONDecodeError:
        pass

    # Try to find JSON block in markdown ```json ... ```
    markdown_match = re.search(r'```(?:json)?\s*(\{.*?\})\s*```', raw_text, re.DOTALL | re.IGNORECASE)
    if markdown_match:
        try:
            return json.loads(markdown_match.group(1).strip())
        except json.JSONDecodeError:
            pass

    # Try to find anything between the first { and last }
    bracket_match = re.search(r'(\{.*\})', raw_text, re.DOTALL)
    if bracket_match:
        try:
            return json.loads(bracket_match.group(1).strip())
        except json.JSONDecodeError:
            pass

    # If all fails, try a very aggressive approach to clean non-JSON characters
    # (Last resort: sometimes LLMs include trailing commas or weird characters)
    try:
        # Simple cleanup for common LLM mistakes
        cleaned = raw_text.strip()
        if cleaned.startswith('{') and cleaned.endswith('}'):
            return json.loads(cleaned)
    except json.JSONDecodeError:
        pass

    logger.warning("Failed to parse AI response as JSON: %s", raw_text[:200])
    return {}


def is_busy_ollama_error(message: str) -> bool:
    normalized = message.lower()
    return (
        "ollama http 503" in normalized
        or "server busy" in normalized
        or "maximum pending requests exceeded" in normalized
    )


async def ollama_generate(model_name: str, prompt: str) -> Dict[str, Any]:
    parsed = urlparse(OLLAMA_BASE_URL)
    host = parsed.hostname or "127.0.0.1"
    port = parsed.port or (443 if parsed.scheme == "https" else 80)
    path = parsed.path.rstrip("/") + "/api/generate"
    ssl_context = ssl.create_default_context() if parsed.scheme == "https" else None

    payload = json.dumps({
        "model": model_name,
        "prompt": prompt,
        "format": "json",
        "stream": False,
        "options": {"temperature": 0.2}
    }).encode("utf-8")

    reader = None
    writer = None

    try:
        reader, writer = await asyncio.wait_for(
            asyncio.open_connection(host, port, ssl=ssl_context),
            timeout=OLLAMA_REQUEST_TIMEOUT_SEC
        )

        request = (
            f"POST {path} HTTP/1.1\r\n"
            f"Host: {host}:{port}\r\n"
            "Content-Type: application/json\r\n"
            f"Content-Length: {len(payload)}\r\n"
            "Connection: close\r\n"
            "\r\n"
        ).encode("utf-8") + payload

        writer.write(request)
        await writer.drain()
        raw_response = await asyncio.wait_for(reader.read(), timeout=OLLAMA_REQUEST_TIMEOUT_SEC)
    finally:
        if writer is not None:
            writer.close()
            try:
                await writer.wait_closed()
            except Exception:
                pass

    header_blob, _, body = raw_response.partition(b"\r\n\r\n")
    header_lines = header_blob.decode("iso-8859-1").split("\r\n")
    status_line = header_lines[0] if header_lines else "HTTP/1.1 500"

    try:
        status_code = int(status_line.split(" ")[1])
    except (IndexError, ValueError) as exc:
        raise RuntimeError(f"Invalid response from Ollama: {status_line}") from exc

    headers: Dict[str, str] = {}
    for line in header_lines[1:]:
        if ":" in line:
            key, value = line.split(":", 1)
            headers[key.strip().lower()] = value.strip()

    if headers.get("transfer-encoding", "").lower() == "chunked":
        body = decode_chunked_body(body)

    if status_code >= 400:
        raise RuntimeError(f"Ollama HTTP {status_code}: {body.decode('utf-8', errors='ignore')}")

    return json.loads(body.decode("utf-8"))


async def ollama_generate_with_retry(model_name: str, prompt: str) -> Dict[str, Any]:
    for attempt in range(OLLAMA_MAX_RETRIES + 1):
        try:
            async with ollama_request_semaphore:
                return await ollama_generate(model_name, prompt)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            message = str(exc)
            is_last_attempt = attempt >= OLLAMA_MAX_RETRIES
            if not is_busy_ollama_error(message) or is_last_attempt:
                raise

            delay_ms = int((OLLAMA_RETRY_BASE_DELAY_MS * (2 ** attempt)) + random.randint(0, 300))
            logger.warning(
                "Ollama busy for %s, retrying in %sms (attempt %s/%s).",
                model_name,
                delay_ms,
                attempt + 1,
                OLLAMA_MAX_RETRIES + 1
            )
            await asyncio.sleep(delay_ms / 1000)


async def call_model(model_name: str, prompt: str) -> Optional[Dict[str, Any]]:
    try:
        response = await ollama_generate_with_retry(model_name, prompt)
        raw_response = response.get("response", "")
        return parse_model_json(raw_response)
    except asyncio.CancelledError:
        raise
    except Exception as exc:
        preview = ""
        if "raw_response" in locals() and raw_response:
            preview = f" | preview={raw_response[:160]!r}"
        logger.error(f"Error calling model {model_name}: {type(exc).__name__}: {str(exc)}{preview}")
        return None


async def orchestrate_multi_model(prompt: str, task_type: TaskType, ai_mode: Optional[str] = None) -> AnalysisResult:
    effective_mode = normalize_ai_mode(ai_mode or current_ai_mode)
    selected_models = get_models_for_task(task_type, effective_mode)

    try:
        async with analysis_semaphore:
            results = await asyncio.gather(*[call_model(model_name, prompt) for model_name in selected_models])
    except asyncio.CancelledError:
        logger.info("Analysis request was cancelled, likely because the server is shutting down.")
        fallback_decision = "IGNORE" if task_type == "wallet" else "SKIP"
        return AnalysisResult(
            score=0,
            decision=fallback_decision,
            risk_level="HIGH",
            summary={
                "ai_mode": effective_mode,
                "task_type": task_type,
                "selected_models": selected_models,
                "total_models": 0,
                "failed_models": len(selected_models),
            },
            reasoning="Analysis cancelled during shutdown."
        )

    valid_results = []
    weighted_score = 0.0
    total_weight = 0.0
    decisions: List[str] = []
    risks: List[str] = []
    model_decision_map: Dict[str, str] = {}
    details = []
    failed_models = 0

    for i, result in enumerate(results):
        model_name = selected_models[i]
        meta = MODEL_CATALOG[model_name]
        if result:
            score = float(result.get("score", 0))
            decision = result.get("decision", "SKIP" if task_type != "wallet" else "IGNORE")
            risk = result.get("risk_level", "HIGH")
            valid_results.append(result)
            weighted_score += score * meta["weight"]
            total_weight += meta["weight"]
            decisions.append(decision)
            model_decision_map[model_name] = decision
            risks.append(risk)
            details.append({
                "model": model_name,
                "role": meta["role"],
                "family": meta["family"],
                "decision": decision,
                "score": score,
                "reasoning": result.get("reasoning", "")
            })
        else:
            failed_models += 1
            model_decision_map[model_name] = "FAILED"
            details.append({
                "model": model_name,
                "role": meta["role"],
                "family": meta["family"],
                "decision": "FAILED",
                "score": 0,
                "reasoning": "Model did not return a usable response."
            })

    if not valid_results:
        fallback_decision = "IGNORE" if task_type == "wallet" else "SKIP"
        return AnalysisResult(
            score=0,
            decision=fallback_decision,
            risk_level="HIGH",
            summary={
                "ai_mode": effective_mode,
                "task_type": task_type,
                "selected_models": selected_models,
                "votes_buy": 0,
                "required_buy_votes": 0,
                "total_models": 0,
                "failed_models": failed_models,
            },
            reasoning="All models failed to respond.",
            model_details=details
        )

    final_score = weighted_score / total_weight if total_weight > 0 else 0
    buy_votes = sum(1 for decision in decisions if decision in ["BUY", "FOLLOW"])
    required_buy_votes = len(valid_results) / 2
    if task_type == "sniping":
        required_buy_votes = max(1, math.ceil(len(valid_results) * 0.6))

    is_buy_task = task_type in ["token", "momentum", "sniping"]
    if effective_mode == "validator" and is_buy_task:
        primary_model = VALIDATOR_PRIMARY_MODEL if VALIDATOR_PRIMARY_MODEL in selected_models else selected_models[0]
        validator_models = [model for model in selected_models if model != primary_model]
        primary_ok = model_decision_map.get(primary_model) in ["BUY", "FOLLOW"]
        validator_votes = sum(
            1 for model_name in validator_models
            if model_decision_map.get(model_name) in ["BUY", "FOLLOW"]
        )
        validator_ok = validator_votes >= 1 if validator_models else buy_votes >= required_buy_votes
        final_decision = "BUY" if (primary_ok and validator_ok) else "SKIP"
        required_buy_votes = 2 if validator_models else required_buy_votes
    else:
        final_decision = ("BUY" if is_buy_task else "FOLLOW") if buy_votes >= required_buy_votes else ("SKIP" if is_buy_task else "IGNORE")
    risk_rank_map = {"LOW": 1, "MEDIUM": 2, "HIGH": 3}
    avg_risk_rank = (
        sum(risk_rank_map.get(risk, 3) for risk in risks) / len(risks)
        if risks
        else 3
    )
    if avg_risk_rank >= 2.5:
        final_risk = "HIGH"
    elif avg_risk_rank >= 1.5:
        final_risk = "MEDIUM"
    else:
        final_risk = "LOW"

    return AnalysisResult(
        score=round(final_score, 2),
        decision=final_decision,
        risk_level=final_risk,
        summary={
            "ai_mode": effective_mode,
            "task_type": task_type,
            "selected_models": selected_models,
            "votes_buy": buy_votes,
            "required_buy_votes": required_buy_votes,
            "total_models": len(valid_results),
            "failed_models": failed_models,
            "validator_mode": effective_mode == "validator",
        },
        reasoning=(
            f"Consensus by {len(valid_results)} models ({effective_mode}). "
            f"Buy votes {buy_votes}/{len(valid_results)}; weighted score {round(final_score, 2)}; risk {final_risk}."
        ),
        model_details=details
    )


def build_health_payload() -> Dict[str, Any]:
    current_profile = get_profile_for_mode(current_ai_mode)
    active_models = sorted({model_name for task_models in current_profile.values() for model_name in task_models})
    return {
        "status": "ok",
        "current_mode": current_ai_mode,
        "available_modes": sorted(AI_MODES),
        "profiles": serialize_profiles(),
        "current_profile": {task: list(model_names) for task, model_names in current_profile.items()},
        "active_models": active_models,
        "model_catalog": serialize_model_catalog(),
        "ollama_runtime": get_ollama_runtime_status(),
    }


@app.get("/health")
async def health():
    return build_health_payload()


@app.get("/config")
async def get_config():
    return build_health_payload()


import httpx

async def unload_model(model_name: str):
    """Force unloads a specific model from Ollama's memory."""
    try:
        async with httpx.AsyncClient() as client:
            # Setting keep_alive to 0 forces an immediate unload
            await client.post(
                f"{OLLAMA_BASE_URL}/api/generate",
                json={"model": model_name, "prompt": "", "keep_alive": 0},
                timeout=5.0
            )
            logger.info("Unloaded model: %s", model_name)
    except Exception as e:
        logger.debug("Optional unload for %s skipped: %s", model_name, e)

async def cleanup_memory_for_mode(new_mode: str):
    """Unloads all models that are NOT part of the new mode's profile."""
    new_profile = AI_MODE_PROFILES.get(new_mode, {})
    keep_models = set()
    for task_models in new_profile.values():
        for m in task_models:
            keep_models.add(m)
    
    # Unload everything in the catalog that we don't need for the new mode
    for model_to_check in MODEL_CATALOG.keys():
        if model_to_check not in keep_models:
            await unload_model(model_to_check)

@app.post("/config")
async def update_config(data: ModeConfig):
    global current_ai_mode
    new_mode = normalize_ai_mode(data.ai_mode)
    if new_mode != current_ai_mode:
        current_ai_mode = new_mode
        logger.info("AI mode switched to %s. Triggering memory cleanup...", current_ai_mode)
        # Run cleanup in the background to not block the response
        asyncio.create_task(cleanup_memory_for_mode(current_ai_mode))
    
    return build_health_payload()


@app.post("/analyze", response_model=AnalysisResult)
async def analyze_token(data: TokenData, x_ai_mode: Optional[str] = Header(default=None)):
    gecko_data = data.gecko_data or {}
    gecko_security = gecko_data.get("security") or {}
    prompt = f"""Analyze this Solana token and respond with one minified JSON object only.
Use exactly these keys: decision, score, risk_level, reasoning.
Stricter Risk Rules:
- decision must be BUY or SKIP
- score must be 0-100
- risk_level: LOW, MEDIUM, HIGH, or SCAM
- REJECT (SKIP) if GT Score < 40 or Honeypot risk is HIGH (from gecko_data)
- REJECT if liquidity is extremely thin (< $1000) or looks fake relative to volume
- BE STRICT with holder distribution: if top 10 holders own > 30% (excluding burn/LP), set risk to HIGH
- reasoning must be under 160 characters

Token Data:
- source: {data.source}
- symbol: {data.symbol}
- address: {data.address}
- lp_burned: {data.is_lp_burned}
- mint_revoked: {data.is_mint_revoked}
- liquidity_usd: {data.initial_liquidity}
- volume_24h_usd: {data.volume_24h}
- holder_count: {data.holder_count}
- age_hours: {data.age_hours}
- gecko_gt_score: {gecko_security.get("gtScore", "N/A")}
- gecko_honeypot: {gecko_security.get("isHoneypot", "N/A")}
- top_holders: {json.dumps(data.top_holders[:10], ensure_ascii=False)}
- market_cap_usd: {data.market_cap_usd}
- fdv_usd: {data.fdv_usd}
- social_presence_score: {data.social_presence_score}
- community_score: {data.community_score}
- boosts_active: {data.boosts_active}
- notes: {data.description}
"""

    return await orchestrate_multi_model(prompt, "token", x_ai_mode)


@app.post("/analyze-momentum", response_model=AnalysisResult)
async def analyze_momentum(data: TokenData, x_ai_mode: Optional[str] = Header(default=None)):
    gecko_data = data.gecko_data or {}
    gecko_pools = gecko_data.get("pools") or []
    gecko_security = gecko_data.get("security") or {}
    prompt = f"""Analyze this token for momentum trading and respond with one minified JSON object only.
Use exactly these keys: decision, score, risk_level, reasoning.
Rules:
- decision must be BUY or SKIP
- score must be 0-100
- risk_level: LOW, MEDIUM, HIGH, or SCAM
- REJECT if GT Score < 50 or Honeypot risk detected
- prioritize volume_5m_usd, txns_5m, buy_sell_ratio_5m, and momentum_score
- verify gecko_data: pools={json.dumps(gecko_pools[:1], ensure_ascii=False)}
- BE STRICT: momentum must be backed by real liquidity and healthy holder distribution.
- reasoning must be under 160 characters

Token:
- source: Momentum Scanner
- symbol: {data.symbol}
- address: {data.address}
- liquidity_usd: {data.initial_liquidity}
- volume_5m_usd: {data.volume_5m}
- txns_5m: {data.txns_5m}
- buy_sell_ratio_5m: {data.buy_sell_ratio_5m}
- momentum_score: {data.momentum_score}
- price_change_5m_pct: {data.price_change_5m}
- holder_count: {data.holder_count}
- volume_24h_usd: {data.volume_24h}
- gecko_gt_score: {gecko_security.get("gtScore", "N/A")}
- gecko_honeypot: {gecko_security.get("isHoneypot", "N/A")}
- notes: {data.description}
"""

    return await orchestrate_multi_model(prompt, "momentum", x_ai_mode)


@app.post("/analyze-sniping", response_model=AnalysisResult)
async def analyze_sniping(data: TokenData, x_ai_mode: Optional[str] = Header(default=None)):
    gecko_data = data.gecko_data or {}
    gecko_security = gecko_data.get("security") or {}
    prompt = f"""Analyze this just-launched Solana memecoin for ultra-fast sniping and respond with one minified JSON object only.
Use exactly these keys: decision, score, risk_level, reasoning.
Strict Sniping Rules:
- decision must be BUY or SKIP
- score must be 0-100
- risk_level: LOW, MEDIUM, HIGH, or SCAM
- REJECT if GT Score < 30 or obvious honeypot in gecko_data
- strongly prioritize 5-minute momentum (volume, txns, buy_pressure)
- entry focus: age < 0.1h
- REJECT if LP is not burned or mint is not revoked (unless momentum is insane)
- BE STRICT with holder distribution immediately: top 10 holders > 25% is an auto-SKIP for sniping
- reasoning must be under 160 characters

Token:
- source: {data.source}
- symbol: {data.symbol}
- lp_burned: {data.is_lp_burned}
- mint_revoked: {data.is_mint_revoked}
- liquidity_usd: {data.initial_liquidity}
- volume_5m_usd: {data.volume_5m}
- txns_5m: {data.txns_5m}
- buy_sell_ratio_5m: {data.buy_sell_ratio_5m}
- momentum_score: {data.momentum_score}
- age_hours: {data.age_hours}
- gecko_gt_score: {gecko_security.get("gtScore", "N/A")}
- gecko_honeypot: {gecko_security.get("isHoneypot", "N/A")}
- top_holders: {json.dumps(data.top_holders[:10], ensure_ascii=False)}
- market_cap_usd: {data.market_cap_usd}
- notes: {data.description}
"""

    return await orchestrate_multi_model(prompt, "sniping", x_ai_mode)


if __name__ == "__main__":

    import uvicorn
    try:
        runtime = get_ollama_runtime_status()
        logger.info(
            "Ollama runtime detected: processor=%s active_models=%s gpu_active=%s cpu_fallback=%s",
            runtime.get("processor"),
            runtime.get("active_models"),
            runtime.get("gpu_active"),
            runtime.get("cpu_fallback"),
        )
        uvicorn.run(app, host="0.0.0.0", port=8000)
    except KeyboardInterrupt:
        logger.info("AI engine stopped.")
