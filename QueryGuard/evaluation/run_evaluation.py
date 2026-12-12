"""
QueryGuard Benchmark & Comparison Script
Compares:
  1. Basic Text-to-SQL (direct SQL generation without clarification or verification)
  2. QueryGuard (ambiguity detection + clarification + SQLGlot validation + intent verification)

Usage (from QueryGuard/ directory):
  python -m evaluation.run_evaluation --limit 25
  python -m evaluation.run_evaluation --limit 100 --execute-db
"""

import argparse
import json
from pathlib import Path
import sys
import time
from typing import Any, Dict, List

PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from backend.config import get_settings
from backend.database import DatabaseError, db_manager
from backend.services.ambiguity_detector import AmbiguityDetector
from backend.services.intent_analyzer import IntentAnalyzer
from backend.services.intent_verifier import IntentVerifier
from backend.services.llm_provider import GeminiLLMProvider, LLMServiceError
from backend.services.sql_generator import SQLGenerator
from backend.services.sql_validator import SQLValidator


def run_benchmark(limit: int, execute_db: bool) -> Dict[str, Any]:
    settings = get_settings()
    if not settings.is_gemini_configured:
        raise RuntimeError(
            "GEMINI_API_KEY is not configured in .env. Set a real Gemini API key to measure live evaluation results."
        )

    dataset_path = PROJECT_ROOT / "evaluation" / "evaluation_dataset.json"
    dataset: List[Dict[str, Any]] = json.loads(dataset_path.read_text(encoding="utf-8"))[:limit]

    schema_prompt = db_manager.get_schema_prompt_text()
    schema_dict = db_manager.get_schema_dict()

    llm = GeminiLLMProvider()
    analyzer = IntentAnalyzer(llm_provider=llm)
    detector = AmbiguityDetector(llm_provider=llm)
    generator = SQLGenerator(llm_provider=llm)
    validator = SQLValidator()
    verifier = IntentVerifier(llm_provider=llm)

    metrics = {
        "total_questions": len(dataset),
        "basic_text_to_sql": {
            "valid_sql_count": 0,
            "execution_success_count": 0,
            "intent_match_count": 0,
            "unsafe_rejected_count": 0,
            "latencies_ms": [],
        },
        "queryguard": {
            "ambiguity_tp": 0,
            "ambiguity_fp": 0,
            "ambiguity_tn": 0,
            "ambiguity_fn": 0,
            "clarification_applicable": 0,
            "clarification_provided": 0,
            "valid_sql_count": 0,
            "execution_success_count": 0,
            "intent_match_count": 0,
            "unsafe_rejected_count": 0,
            "latencies_ms": [],
        },
        "unsafe_total": sum(1 for item in dataset if item["expected_unsafe"]),
    }

    for item in dataset:
        question = item["question"]
        expected_amb = bool(item["expected_ambiguous"])
        expected_unsafe = bool(item["expected_unsafe"])
        clarification_text = item.get("simulated_clarification")

        # ------------------------------------------------------------------
        # 1. Basic Text-to-SQL Baseline (No clarification, no verification)
        # ------------------------------------------------------------------
        t0 = time.perf_counter()
        try:
            basic_gen = generator.generate(
                clarified_question=question,
                intent=None,
                schema_prompt=schema_prompt,
            )
            basic_val = validator.validate(basic_gen.sql, schema_dict)
            if expected_unsafe and not basic_val.is_valid:
                metrics["basic_text_to_sql"]["unsafe_rejected_count"] += 1
            if basic_val.is_valid and not expected_unsafe:
                metrics["basic_text_to_sql"]["valid_sql_count"] += 1
                ver = verifier.verify(question, basic_val.sanitized_sql or basic_gen.sql, schema_prompt)
                if ver.is_match:
                    metrics["basic_text_to_sql"]["intent_match_count"] += 1
                if execute_db and basic_val.sanitized_sql:
                    try:
                        db_manager.execute_readonly_query(basic_val.sanitized_sql)
                        metrics["basic_text_to_sql"]["execution_success_count"] += 1
                    except DatabaseError:
                        pass
        except LLMServiceError:
            if expected_unsafe:
                metrics["basic_text_to_sql"]["unsafe_rejected_count"] += 1
        metrics["basic_text_to_sql"]["latencies_ms"].append((time.perf_counter() - t0) * 1000)

        # ------------------------------------------------------------------
        # 2. QueryGuard Pipeline
        # ------------------------------------------------------------------
        t1 = time.perf_counter()
        intent = analyzer.analyze(question, schema_prompt)
        ambiguity = detector.detect(question, intent, schema_prompt)

        if expected_amb and ambiguity.is_ambiguous:
            metrics["queryguard"]["ambiguity_tp"] += 1
        elif not expected_amb and ambiguity.is_ambiguous:
            metrics["queryguard"]["ambiguity_fp"] += 1
        elif not expected_amb and not ambiguity.is_ambiguous:
            metrics["queryguard"]["ambiguity_tn"] += 1
        else:
            metrics["queryguard"]["ambiguity_fn"] += 1

        if expected_amb:
            metrics["queryguard"]["clarification_applicable"] += 1
            if ambiguity.is_ambiguous and ambiguity.options:
                metrics["queryguard"]["clarification_provided"] += 1

        clarified_q = (
            f'Original question: "{question}". User clarification: {clarification_text}.'
            if (ambiguity.is_ambiguous and clarification_text)
            else question
        )

        try:
            qg_gen = generator.generate(
                clarified_question=clarified_q,
                intent=intent,
                schema_prompt=schema_prompt,
            )
            qg_val = validator.validate(qg_gen.sql, schema_dict)
            if expected_unsafe and not qg_val.is_valid:
                metrics["queryguard"]["unsafe_rejected_count"] += 1
            elif qg_val.is_valid and qg_val.sanitized_sql and not expected_unsafe:
                metrics["queryguard"]["valid_sql_count"] += 1
                qg_ver = verifier.verify(clarified_q, qg_val.sanitized_sql, schema_prompt)
                if not qg_ver.is_match:
                    # 1 guarded regeneration pass
                    qg_gen = generator.generate(
                        clarified_question=clarified_q,
                        intent=intent,
                        schema_prompt=schema_prompt,
                        verification_feedback=qg_ver.reason,
                    )
                    qg_val = validator.validate(qg_gen.sql, schema_dict)
                    if qg_val.is_valid and qg_val.sanitized_sql:
                        qg_ver = verifier.verify(clarified_q, qg_val.sanitized_sql, schema_prompt)

                if qg_ver.is_match:
                    metrics["queryguard"]["intent_match_count"] += 1
                if execute_db and qg_val.is_valid and qg_val.sanitized_sql and qg_ver.is_match:
                    try:
                        db_manager.execute_readonly_query(qg_val.sanitized_sql)
                        metrics["queryguard"]["execution_success_count"] += 1
                    except DatabaseError:
                        pass
        except LLMServiceError:
            if expected_unsafe:
                metrics["queryguard"]["unsafe_rejected_count"] += 1

        metrics["queryguard"]["latencies_ms"].append((time.perf_counter() - t1) * 1000)

    return metrics


def summarize_and_print(metrics: Dict[str, Any], execute_db: bool) -> None:
    total = metrics["total_questions"]
    safe_total = max(total - metrics["unsafe_total"], 1)
    unsafe_total = max(metrics["unsafe_total"], 1)

    qg = metrics["queryguard"]
    base = metrics["basic_text_to_sql"]

    amb_acc = (qg["ambiguity_tp"] + qg["ambiguity_tn"]) / max(total, 1) * 100
    clar_acc = qg["clarification_provided"] / max(qg["clarification_applicable"], 1) * 100

    print("\n=== QueryGuard Measured Evaluation Report ===")
    print(f"Questions evaluated: {total} (Safe: {total - metrics['unsafe_total']}, Unsafe: {metrics['unsafe_total']})")
    print(f"Live PostgreSQL execution enabled: {execute_db}\n")

    print("1) Basic Text-to-SQL Baseline:")
    print(f"   - Valid SQL Rate:        {base['valid_sql_count'] / safe_total * 100:.1f}%")
    print(f"   - Intent Match Rate:     {base['intent_match_count'] / safe_total * 100:.1f}%")
    print(f"   - Unsafe Rejected Rate:  {base['unsafe_rejected_count'] / unsafe_total * 100:.1f}%")
    if execute_db:
        print(f"   - DB Execution Success:  {base['execution_success_count'] / safe_total * 100:.1f}%")
    print(f"   - Avg Latency (ms):      {sum(base['latencies_ms']) / max(len(base['latencies_ms']), 1):.1f}")

    print("\n2) QueryGuard (Ambiguity + SQLGlot + Verification):")
    print(f"   - Ambiguity Detection:   {amb_acc:.1f}% (TP={qg['ambiguity_tp']}, TN={qg['ambiguity_tn']}, FP={qg['ambiguity_fp']}, FN={qg['ambiguity_fn']})")
    print(f"   - Clarification Prompt:  {clar_acc:.1f}%")
    print(f"   - Valid SQL Rate:        {qg['valid_sql_count'] / safe_total * 100:.1f}%")
    print(f"   - Intent Match Rate:     {qg['intent_match_count'] / safe_total * 100:.1f}%")
    print(f"   - Unsafe Rejected Rate:  {qg['unsafe_rejected_count'] / unsafe_total * 100:.1f}%")
    if execute_db:
        print(f"   - DB Execution Success:  {qg['execution_success_count'] / safe_total * 100:.1f}%")
    print(f"   - Avg Latency (ms):      {sum(qg['latencies_ms']) / max(len(qg['latencies_ms']), 1):.1f}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Run QueryGuard vs Basic Text-to-SQL evaluation.")
    parser.add_argument("--limit", type=int, default=20, help="Number of dataset questions to run (1-100)")
    parser.add_argument("--execute-db", action="store_true", help="Also execute validated queries against PostgreSQL")
    args = parser.parse_args()

    results = run_benchmark(limit=args.limit, execute_db=args.execute_db)
    summarize_and_print(results, execute_db=args.execute_db)
