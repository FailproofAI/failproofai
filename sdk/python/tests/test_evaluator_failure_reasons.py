"""Why an evaluation did not run, said precisely (AgentEye #2220, #2221, #2222).

- A result not named after its eval key fails with its own code and an
  SDK-authored message, not "evaluation raised ValueError".
- A condition the LEASE cut off, or that waited for a sandbox slot, is
  `lease_exhausted`: the worker's, never the condition author's.
- A condition that only compares `session.agent_id` is settled in-process.
- A condition phase that runs low on lease asks the server to extend it.
- Every skip carries a short reason, never customer text.
"""

from __future__ import annotations

import asyncio
import time
from dataclasses import replace

import pytest

from failproofai_sdk.evaluator import (
    AssignmentDefinition,
    DefinitionsResponse,
    EvalResult,
    Evaluator,
    EvaluatorAPIError,
    ExecutionMode,
    LeaseExtendResponse,
    PlanRequest,
    ResultKind,
    Score,
    SkippedEval,
    UnsafeEvaluatorSource,
)
from failproofai_sdk.evaluator import runtime as runtime_module
from failproofai_sdk.evaluator import source as source_module
from failproofai_sdk.evaluator.source import (
    EvaluationTimeout,
    SandboxSlotTimeout,
    _raw_eval,
    agent_id_condition,
)

from tests.test_evaluator_runtime import FakeClient, _runtime


# --- #2220: the result is not named after the eval key ------------------------


def test_a_result_named_otherwise_fails_with_its_own_code_and_says_what_it_got():
    evaluator = Evaluator(name="test", version="1")

    @evaluator.eval("turns", version="1", result_kind=ResultKind.METRIC)
    def turns(session):
        return EvalResult(metrics={"tool_calls": 3, "errors": 0})

    client = FakeClient()
    asyncio.run(_runtime(evaluator, client).process_assignment(client.assignment))

    [(_, result)] = client.submissions
    assert result.status.value == "failed"
    assert result.error_code == "result_misnamed"
    assert result.error_message == (
        "result must be named `turns` (metric); got `errors` (metric), `tool_calls` (metric)"
    )


def test_the_right_name_of_the_wrong_kind_is_named_too():
    evaluator = Evaluator(name="test", version="1")

    @evaluator.eval("quality", version="1", result_kind=ResultKind.ASSERTION)
    def quality(session):
        return EvalResult(score=Score(1.0))

    client = FakeClient()
    asyncio.run(_runtime(evaluator, client).process_assignment(client.assignment))

    [(_, result)] = client.submissions
    assert result.error_code == "result_misnamed"
    assert result.error_message == (
        "result must be named `quality` (assertion); got `quality` (score)"
    )


def test_a_long_list_of_results_is_cut_short():
    evaluator = Evaluator(name="test", version="1")

    @evaluator.eval("k", version="1", result_kind=ResultKind.METRIC)
    def many(session):
        return EvalResult(metrics={f"m{i}": i for i in range(9)})

    client = FakeClient()
    asyncio.run(_runtime(evaluator, client).process_assignment(client.assignment))
    [(_, result)] = client.submissions
    assert result.error_message.endswith("and 4 more")


# --- #2221: who a condition failure belongs to ---------------------------------


@pytest.mark.parametrize(
    ("error", "lease_bound", "expected"),
    [
        (SandboxSlotTimeout("busy"), False, ("lease_exhausted", "no_sandbox_slot")),
        (asyncio.TimeoutError(), True, ("lease_exhausted", "lease_deadline")),
        (EvaluationTimeout("killed"), True, ("lease_exhausted", "lease_deadline")),
        (asyncio.TimeoutError(), False, ("condition_error", "timed_out")),
        (EvaluationTimeout("killed"), False, ("condition_error", "timed_out")),
        (UnsafeEvaluatorSource("nope"), False, ("condition_error", "rejected")),
        (KeyError("secret transcript text"), False, ("condition_error", "KeyError")),
    ],
)
def test_condition_failures_are_classified(error, lease_bound, expected):
    assert runtime_module._condition_failure(error, lease_bound) == expected


def test_the_managed_evaluators_slot_wait_is_the_workers_too():
    class SandboxBusy(Exception):
        pass

    assert runtime_module._condition_failure(SandboxBusy(), False) == (
        "lease_exhausted",
        "no_sandbox_slot",
    )


def test_a_condition_the_lease_cut_off_is_lease_exhausted_not_the_authors_error():
    evaluator = Evaluator(name="test", version="1")

    def slow(session):
        time.sleep(1.0)
        return True

    @evaluator.eval("slow", version="1", when=slow)
    def never(session):
        raise AssertionError("must not run")

    client = FakeClient()
    runtime = _runtime(evaluator, client)
    # 0.3 s of budget after the plan margin: the lease, not the condition, ends it.
    runtime._condition_phase_deadline = lambda assignment: (
        time.monotonic() + runtime_module._CONDITION_PHASE_SAFETY_MARGIN_SECONDS + 0.3
    )
    asyncio.run(runtime.process_assignment(client.assignment))

    [skip] = client.plans[-1].skipped
    assert (skip.reason_code, skip.error_type) == ("lease_exhausted", "lease_deadline")
    assert runtime.metrics().get("conditions_lease_exhausted") == 1


@pytest.mark.parametrize(
    ("lease_left", "expected"),
    [
        # Plenty of lease: the sandbox's own cap ended it, so it is the author's.
        (100.0, ("condition_error", "timed_out")),
        # Two seconds of lease: the lease set the budget, so it is ours.
        (2.0, ("lease_exhausted", "lease_deadline")),
    ],
)
def test_a_hosted_condition_timeout_belongs_to_whatever_set_its_budget(
    monkeypatch, lease_left, expected
):
    def times_out(source, *, timeout_seconds):
        def condition(session):
            raise EvaluationTimeout("evaluation exceeded its wall-clock budget")

        return condition

    monkeypatch.setattr(runtime_module, "compile_condition", times_out)
    client = _HostedConditions([("busy", "session.event_count > 0")])
    runtime = _runtime(Evaluator(name="managed", version="1"), client)
    runtime._condition_phase_deadline = lambda assignment: (
        time.monotonic() + runtime_module._CONDITION_PHASE_SAFETY_MARGIN_SECONDS + lease_left
    )
    with pytest.raises(_Planned):
        asyncio.run(runtime.process_assignment(client.assignment))
    [skip] = client.plans[-1].skipped
    assert (skip.reason_code, skip.error_type) == expected


def test_a_raising_condition_reports_its_type_and_logs_its_key(caplog):
    evaluator = Evaluator(name="test", version="1")

    def broken(session):
        raise KeyError("text from the transcript")

    @evaluator.eval("broken", version="1", when=broken)
    def never(session):
        raise AssertionError("must not run")

    client = FakeClient()
    with caplog.at_level("WARNING", logger="failproofai_sdk.evaluator"):
        asyncio.run(_runtime(evaluator, client).process_assignment(client.assignment))

    [skip] = client.plans[-1].skipped
    assert (skip.reason_code, skip.error_type) == ("condition_error", "KeyError")
    [record] = [r for r in caplog.records if r.getMessage().startswith("evaluator condition failed")]
    assert record.eval_key == "broken"
    assert record.reason == "KeyError"
    assert "text from the transcript" not in record.getMessage()


# --- #2221: conditions that only compare agent_id ------------------------------


AGENT = "support-agent"  # the transcript sample's agent_id


@pytest.mark.parametrize(
    ("source", "expected"),
    [
        ('session.agent_id == "support-agent"', True),
        ('"support-agent" == session.agent_id', True),
        ("session.agent_id == 'billing'", False),
        ('session.agent_id != "billing"', True),
        ('session.agent_id in ("a", "support-agent")', True),
        ('session.agent_id in ["a", "b"]', False),
        ('session.agent_id in {"support-agent"}', True),
        ('session.agent_id not in ("support-agent",)', False),
        ('session.agent_id == "a" or session.agent_id == "support-agent"', True),
        ('session.agent_id != "a" and session.agent_id != "b"', True),
        ('not session.agent_id == "support-agent"', False),
    ],
)
def test_agent_id_conditions_settle_in_process_exactly_as_the_sandbox_would(source, expected):
    session = FakeClient().session
    assert session.agent_id == AGENT
    condition = agent_id_condition(source)
    assert condition is not None, source
    assert condition(session) is expected
    # Same answer as evaluating the source itself (in this process, for the test).
    assert _raw_eval(source, "condition")(session) is expected


@pytest.mark.parametrize(
    "source",
    [
        "session.event_count > 0",
        'session.agent_id.startswith("support")',
        "session.agent_id == 1",
        'session.agent_id == session.session_id',
        'session.agent_id in ("a", 1)',
        'session.agent_id in ("a", "b") and session.event_count > 0',
        'session.agent_id == "a" == "a"',
        'other.agent_id == "a"',
        "this is not python",
    ],
)
def test_anything_else_goes_to_the_sandbox(source):
    assert agent_id_condition(source) is None


def test_an_oversized_agent_id_condition_is_still_rejected():
    names = ", ".join(f'"agent-{i:06d}"' for i in range(4000))
    with pytest.raises(UnsafeEvaluatorSource):
        agent_id_condition(f"session.agent_id in ({names})")


class _HostedConditions(FakeClient):
    def __init__(self, conditions):
        super().__init__()
        self.assignment = replace(
            self.assignment,
            definitions_url=f"/v1/evaluator/assignments/{self.assignment.assignment_id}/definitions",
        )
        self.conditions = conditions

    def definitions(self, assignment, *, worker_id):
        return DefinitionsResponse(
            assignment_id=assignment.assignment_id,
            catalog_revision="sha256:hosted",
            definitions=tuple(
                AssignmentDefinition(
                    eval_key=key,
                    display_name=key,
                    eval_version="1",
                    result_kind=ResultKind.SCORE,
                    execution_mode=ExecutionMode.PYTHON,
                    condition_source=condition,
                    source_checksum="sha256:unused",
                )
                for key, condition in self.conditions
            ),
        )

    def plan(self, assignment_id, request):
        self.plans.append(request)
        raise _Planned()


class _Planned(Exception):
    """Stop after the plan: these tests are about the condition phase only."""


def test_hosted_agent_id_conditions_take_no_sandbox(monkeypatch):
    def no_sandbox(*args, **kwargs):
        raise AssertionError("an agent_id condition must not start a sandbox")

    monkeypatch.setattr(source_module, "_run_sandboxed", no_sandbox)
    client = _HostedConditions(
        [
            ("mine", 'session.agent_id == "support-agent"'),
            ("theirs", 'session.agent_id in ("billing", "sales")'),
        ]
    )
    runtime = _runtime(Evaluator(name="managed", version="1"), client)
    # No lease left at all: these still settle, because they need none.
    runtime._condition_phase_deadline = lambda assignment: time.monotonic()
    with pytest.raises(_Planned):
        asyncio.run(runtime.process_assignment(client.assignment))

    plan = client.plans[-1]
    assert [s.eval_key for s in plan.selected] == ["mine"]
    assert [(s.eval_key, s.reason_code) for s in plan.skipped] == [("theirs", "condition_false")]
    assert runtime.metrics().get("conditions_in_process") == 2


# --- #2221: extending the lease during the condition phase ---------------------


class _Extending(FakeClient):
    def __init__(self, respond):
        super().__init__()
        self.respond = respond
        self.extends = []

    def extend(self, assignment_id, request):
        self.extends.append((assignment_id, request))
        return self.respond()


def _gated_evaluator(seen):
    evaluator = Evaluator(name="test", version="1")

    def gate(session):
        seen.append(True)
        return True

    @evaluator.eval("gated", version="1", when=gate)
    def gated(session):
        return EvalResult(score=Score(1.0))

    return evaluator


def test_a_condition_phase_low_on_lease_extends_it_first():
    later = time.strftime("%Y-%m-%dT%H:%M:%S.000000Z", time.gmtime(time.time() + 120))
    client = _Extending(lambda: LeaseExtendResponse(lease_expires_at=later, extensions_left=3))
    seen = []
    runtime = _runtime(_gated_evaluator(seen), client)
    # Less than the plan margin left: without the extension it would be skipped.
    runtime._condition_phase_deadline = lambda assignment: time.monotonic() + 1
    asyncio.run(runtime.process_assignment(client.assignment))

    [(assignment_id, request)] = client.extends
    assert assignment_id == client.assignment.assignment_id
    assert request.worker_id == "worker-test"
    assert request.lease_generation == client.assignment.lease_generation
    assert seen == [True], "the condition ran on the extended lease"
    assert [s.eval_key for s in client.plans[-1].selected] == ["gated"]
    assert runtime.metrics().get("lease_extensions") == 1


def test_a_server_without_the_route_is_not_asked_again():
    def missing():
        raise EvaluatorAPIError(status=404, code="http_error", message="not found", retryable=False)

    client = _Extending(missing)
    runtime = _runtime(_gated_evaluator([]), client)
    runtime._condition_phase_deadline = lambda assignment: time.monotonic() + 1
    asyncio.run(runtime.process_assignment(client.assignment))
    asyncio.run(runtime.process_assignment(client.assignment))

    assert len(client.extends) == 1
    assert runtime._lease_extension_supported is False
    # It went on with the lease it had: skipped as the worker's, not the author's.
    [skip] = client.plans[-1].skipped
    assert (skip.reason_code, skip.error_type) == ("lease_exhausted", "lease_deadline")


def test_the_extension_cap_ends_extending_for_that_assignment_only():
    def refused():
        raise EvaluatorAPIError(status=409, code="extension_limit", message="cap", retryable=False)

    client = _Extending(refused)
    runtime = _runtime(_gated_evaluator([]), client)
    runtime._condition_phase_deadline = lambda assignment: time.monotonic() + 1
    asyncio.run(runtime.process_assignment(client.assignment))

    assert runtime._lease_extension_supported is True
    assert runtime.metrics().get("lease_extension_limit") == 1


def test_plenty_of_lease_left_asks_for_nothing():
    client = _Extending(lambda: pytest.fail("must not extend"))
    seen = []
    runtime = _runtime(_gated_evaluator(seen), client)
    runtime._condition_phase_deadline = lambda assignment: time.monotonic() + 110
    asyncio.run(runtime.process_assignment(client.assignment))
    assert client.extends == [] and seen == [True]


# --- the wire: additive, and absent when unset ---------------------------------


def test_a_skip_reason_is_sent_only_when_there_is_one():
    plain = SkippedEval("a", "1", "condition_false")
    detailed = SkippedEval("b", "1", "lease_exhausted", "lease_deadline")
    wire = PlanRequest(worker_id="w", lease_generation=1, skipped=(plain, detailed)).to_wire()
    assert wire["skipped"] == [
        {"eval_key": "a", "eval_version": "1", "reason_code": "condition_false"},
        {
            "eval_key": "b",
            "eval_version": "1",
            "reason_code": "lease_exhausted",
            "error_type": "lease_deadline",
        },
    ]
    assert SkippedEval.from_wire(wire["skipped"][0]) == plain
    assert SkippedEval.from_wire(wire["skipped"][1]) == detailed
