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
import threading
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
        (runtime_module._ConditionBudgetExpired(True), True, ("lease_exhausted", "lease_deadline")),
        (EvaluationTimeout("killed"), True, ("lease_exhausted", "lease_deadline")),
        (runtime_module._ConditionBudgetExpired(True), False, ("condition_error", "timed_out")),
        # A TimeoutError the condition raised itself is its own error.
        (asyncio.TimeoutError(), True, ("condition_error", "TimeoutError")),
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
                    condition_source=entry[1],
                    source_checksum="sha256:unused",
                    timeout_seconds=entry[2] if len(entry) > 2 else None,
                )
                for entry in self.conditions
                for key in (entry[0],)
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

    def extend(self, assignment_id, request, *, timeout_seconds=None):
        self.extends.append((assignment_id, request))
        self.timeouts = getattr(self, "timeouts", []) + [timeout_seconds]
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
    # Under the extension threshold, with a little time past the plan margin.
    runtime._condition_phase_deadline = lambda assignment: (
        time.monotonic() + runtime_module._CONDITION_PHASE_SAFETY_MARGIN_SECONDS + 2
    )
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
    seen = []
    runtime = _runtime(_gated_evaluator(seen), client)
    runtime._condition_phase_deadline = lambda assignment: (
        time.monotonic() + runtime_module._CONDITION_PHASE_SAFETY_MARGIN_SECONDS + 2
    )
    asyncio.run(runtime.process_assignment(client.assignment))
    asyncio.run(runtime.process_assignment(client.assignment))

    assert len(client.extends) == 1
    assert runtime._lease_extension_supported is False
    # It went on with the lease it had.
    assert seen == [True, True]


def test_the_extension_cap_ends_extending_for_that_assignment_only():
    def refused():
        raise EvaluatorAPIError(status=409, code="extension_limit", message="cap", retryable=False)

    client = _Extending(refused)
    runtime = _runtime(_gated_evaluator([]), client)
    runtime._condition_phase_deadline = lambda assignment: (
        time.monotonic() + runtime_module._CONDITION_PHASE_SAFETY_MARGIN_SECONDS + 2
    )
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


# --- review fixes: whose timeout it was ----------------------------------------


@pytest.mark.parametrize("timeout_seconds", [None, 30])
def test_a_timeout_the_condition_raises_itself_is_its_own_error(timeout_seconds):
    # A local async condition whose own HTTP call timed out, with most of the
    # lease left: the condition's error, never the lease's.
    evaluator = Evaluator(name="test", version="1")

    async def calls_out(session):
        raise TimeoutError("upstream timed out")

    @evaluator.eval("calls_out", version="1", when=calls_out, timeout_seconds=timeout_seconds)
    def never(session):
        raise AssertionError("must not run")

    client = FakeClient()
    runtime = _runtime(evaluator, client)
    runtime._condition_phase_deadline = lambda assignment: time.monotonic() + 100
    asyncio.run(runtime.process_assignment(client.assignment))

    [skip] = client.plans[-1].skipped
    assert (skip.reason_code, skip.error_type) == ("condition_error", "TimeoutError")


def test_a_hosted_condition_waiting_for_a_slot_is_the_workers_whoever_set_the_budget(monkeypatch):
    # Every sandbox slot is busy. The sandbox's own wait ends just inside the
    # runtime's timer, so it is reported as the slot wait it was.
    import threading

    slots = threading.Semaphore(1)
    slots.acquire()
    monkeypatch.setattr(source_module, "_SANDBOX_SLOTS", slots)
    client = _HostedConditions([("busy", "session.event_count > 0", 1)])
    runtime = _runtime(Evaluator(name="managed", version="1"), client)
    runtime._condition_phase_deadline = lambda assignment: time.monotonic() + 100
    with pytest.raises(_Planned):
        asyncio.run(runtime.process_assignment(client.assignment))
    [skip] = client.plans[-1].skipped
    assert (skip.reason_code, skip.error_type) == ("lease_exhausted", "no_sandbox_slot")


def _timers(monkeypatch, conditions, lease_seconds):
    """The sandbox budget and the runtime timer each condition was given."""
    seen = []

    def capture(source, *, timeout_seconds):
        seen.append(["sandbox", timeout_seconds])
        return lambda session: True

    monkeypatch.setattr(runtime_module, "compile_condition", capture)
    client = _HostedConditions(conditions)
    runtime = _runtime(Evaluator(name="managed", version="1"), client)
    margin = runtime_module._CONDITION_PHASE_SAFETY_MARGIN_SECONDS
    runtime._condition_phase_deadline = lambda assignment: time.monotonic() + margin + lease_seconds
    run_condition = runtime._run_condition

    async def timed(function, session, budget, **options):
        seen[-1].append(budget)
        return await run_condition(function, session, budget, **options)

    runtime._run_condition = timed
    with pytest.raises(_Planned):
        asyncio.run(runtime.process_assignment(client.assignment))
    return [(sandbox, timer) for _, sandbox, timer in seen]


def test_a_declared_timeout_is_the_sandboxes_whole_and_our_timer_waits_past_it(monkeypatch):
    # Plenty of lease: the condition's own timeout set the budget, so the
    # sandbox gets all of it and the head start is added to our timer instead.
    [(sandbox_a, timer_a), (sandbox_b, timer_b)] = _timers(
        monkeypatch,
        [("a", "session.event_count > 0", 10), ("b", "session.event_count > 0", 0.4)],
        lease_seconds=100,
    )
    assert (sandbox_a, timer_a) == (10, pytest.approx(10.5))
    assert (sandbox_b, timer_b) == (0.4, pytest.approx(0.6))


def test_the_lease_pays_for_the_head_start_when_it_set_the_budget(monkeypatch):
    [(sandbox, timer)] = _timers(monkeypatch, [("a", "session.event_count > 0", 10)], lease_seconds=3)
    assert timer == pytest.approx(3, abs=0.05)
    assert sandbox == pytest.approx(timer - 0.5, abs=0.01)
    # A small lease budget keeps at least half of it.
    [(sandbox, timer)] = _timers(monkeypatch, [("a", "session.event_count > 0", 10)], lease_seconds=0.6)
    assert sandbox == pytest.approx(timer / 2, abs=0.01)


def test_our_timer_never_waits_past_the_lease(monkeypatch):
    # The declared timeout just fits: no room for the whole head start.
    [(sandbox, timer)] = _timers(monkeypatch, [("a", "session.event_count > 0", 2)], lease_seconds=2.2)
    assert sandbox == 2
    assert 2 <= timer <= 2.2


def test_a_condition_needing_most_of_its_own_timeout_still_passes(monkeypatch):
    # CodeRabbit on #1131: with timeout_seconds=0.4 and lease to spare the
    # sandbox was given 0.2 s, so a condition needing 0.3 s timed out. The
    # stand-in sandbox below takes 0.3 s and enforces the budget it was given.
    from failproofai_sdk.evaluator.source import EvaluationTimeout

    def sandbox(source, *, timeout_seconds):
        def condition(session):
            if timeout_seconds < 0.3:
                time.sleep(timeout_seconds)
                raise EvaluationTimeout("evaluation exceeded its wall-clock budget")
            time.sleep(0.3)
            return True

        return condition

    monkeypatch.setattr(runtime_module, "compile_condition", sandbox)
    client = _HostedConditions([("quality", "session.event_count > 0", 0.4)])
    runtime = _runtime(Evaluator(name="managed", version="1"), client)
    runtime._condition_phase_deadline = lambda assignment: time.monotonic() + 100
    with pytest.raises(_Planned):
        asyncio.run(runtime.process_assignment(client.assignment))
    plan = client.plans[-1]
    assert plan.skipped == ()
    assert [selection.eval_key for selection in plan.selected] == ["quality"]


def test_a_condition_that_never_got_a_worker_thread_is_the_workers():
    import concurrent.futures

    client = FakeClient()
    runtime = _runtime(Evaluator(name="test", version="1"), client)
    runtime._eval_executor = concurrent.futures.ThreadPoolExecutor(max_workers=1)
    runtime._eval_executor.submit(time.sleep, 1.0)

    async def run():
        await runtime._run_condition(lambda session: True, client.session, 0.2)

    with pytest.raises(runtime_module._ConditionBudgetExpired) as expired:
        asyncio.run(run())
    assert expired.value.started is False
    assert runtime_module._condition_failure(expired.value, False) == ("lease_exhausted", "worker_busy")
    runtime._eval_executor.shutdown(wait=True)


def test_the_runtimes_timer_on_a_started_condition_splits_by_what_set_the_budget():
    started = runtime_module._ConditionBudgetExpired(True)
    assert runtime_module._condition_failure(started, True) == ("lease_exhausted", "lease_deadline")
    assert runtime_module._condition_failure(started, False) == ("condition_error", "timed_out")


# --- review fixes: the extension waits no longer than the lease allows ---------


def test_a_slow_extension_is_abandoned_before_the_plan_margin():
    def slow():
        time.sleep(2)
        raise AssertionError("too late to matter")

    class Timed(_Extending):
        def plan(self, assignment_id, request):
            self.planned_at = time.monotonic()
            return super().plan(assignment_id, request)

    client = Timed(slow)
    runtime = _runtime(_gated_evaluator([]), client)
    margin = runtime_module._CONDITION_PHASE_SAFETY_MARGIN_SECONDS
    runtime._condition_phase_deadline = lambda assignment: time.monotonic() + margin + 0.5
    started = time.monotonic()
    asyncio.run(runtime.process_assignment(client.assignment))

    # The plan went out on the lease it had, without waiting out the call.
    assert client.planned_at - started < 1.5, "waited past the plan margin"
    [timeout] = client.timeouts
    assert 0 < timeout <= 0.5
    assert runtime.metrics().get("lease_extensions") is None


def test_the_client_bounds_one_call_by_the_timeout_it_is_given():
    from failproofai_sdk.evaluator import EvaluatorClient, LeaseExtendRequest

    seen = []

    class Response:
        headers = {}

        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

        def read(self, limit):
            return b'{"protocol_version":"2","lease_expires_at":"2026-08-28T12:04:00Z","extensions_left":3}'

    def opener(request, *, timeout):
        seen.append(timeout)
        return Response()

    client = EvaluatorClient(base_url="http://127.0.0.1:1", credential="c", opener=opener)
    request = LeaseExtendRequest(worker_id="w", lease_generation=1)
    assert client.extend("a", request, timeout_seconds=2.5).extensions_left == 3
    client.extend("a", request, timeout_seconds=90)
    client.extend("a", request)
    assert seen == [2.5, 30, 30]


# --- review fix: an empty result is a missing primary result too ---------------


@pytest.mark.parametrize("kind", [ResultKind.SCORE, ResultKind.METRIC])
def test_an_empty_result_is_result_misnamed_with_nothing_got(kind):
    evaluator = Evaluator(name="test", version="1")

    @evaluator.eval("empty", version="1", result_kind=kind)
    def empty(session):
        return EvalResult()

    client = FakeClient()
    asyncio.run(_runtime(evaluator, client).process_assignment(client.assignment))

    [(_, result)] = client.submissions
    assert result.status.value == "failed"
    assert result.error_code == "result_misnamed"
    assert result.error_message == f"result must be named `empty` ({kind.value}); got no results"


def test_the_sandbox_sends_an_empty_result_back_instead_of_raising():
    # Through the real sandbox child (Linux): validation there skips an empty
    # result, which then reaches the runtime's own check above.
    from failproofai_sdk.evaluator import compile_evaluator

    result = compile_evaluator("EvalResult()", timeout_seconds=10, eval_key="empty")(
        FakeClient().session
    )
    assert isinstance(result, EvalResult)
    assert result.score is None and not result.metrics and not result.assertions


def test_a_hosted_empty_result_is_result_misnamed_end_to_end():
    from failproofai_sdk.evaluator import PlannedRun, PlanResponse, source_checksum

    source = "EvalResult()"

    class Hosted(_HostedConditions):
        def __init__(self):
            super().__init__([])

        def definitions(self, assignment, *, worker_id):
            return DefinitionsResponse(
                assignment_id=assignment.assignment_id,
                catalog_revision="sha256:hosted",
                definitions=(
                    AssignmentDefinition(
                        eval_key="empty",
                        display_name="Empty",
                        eval_version="1",
                        result_kind=ResultKind.METRIC,
                        execution_mode=ExecutionMode.PYTHON,
                        source_checksum=source_checksum(None, source),
                    ),
                ),
            )

        def plan(self, assignment_id, request):
            self.plans.append(request)
            return PlanResponse(
                assignment_id=assignment_id,
                assignment_status="planned",
                runs=(
                    PlannedRun(
                        "run-empty",
                        "empty",
                        "1",
                        execution_mode=ExecutionMode.PYTHON,
                        evaluator_source=source,
                        source_checksum=source_checksum(None, source),
                        timeout_seconds=10,
                    ),
                ),
            )

    client = Hosted()
    asyncio.run(
        _runtime(Evaluator(name="managed", version="1"), client).process_assignment(
            client.assignment
        )
    )
    [(_, result)] = client.submissions
    assert result.error_code == "result_misnamed"
    assert result.error_message == "result must be named `empty` (metric); got no results"


# --- review round 3: whether a sandboxed condition ran is a state, not a timing ---


def test_a_sandboxed_condition_that_never_launched_is_waiting_for_a_slot():
    # It got a thread, but its sandbox never launched: nothing of it ran.
    client = FakeClient()
    runtime = _runtime(Evaluator(name="test", version="1"), client)
    release = threading.Event()

    async def run():
        await runtime._run_condition(
            lambda session: release.wait(5), client.session, 0.2, sandboxed=True
        )

    try:
        with pytest.raises(runtime_module._ConditionBudgetExpired) as expired:
            asyncio.run(run())
    finally:
        release.set()
    assert expired.value.started is True and expired.value.launched is False
    for lease_bound in (True, False):
        assert runtime_module._condition_failure(expired.value, lease_bound) == (
            "lease_exhausted",
            "no_sandbox_slot",
        )


def test_a_sandboxed_condition_that_launched_and_overran_is_timed_out():
    client = FakeClient()
    runtime = _runtime(Evaluator(name="test", version="1"), client)
    release = threading.Event()

    def runs_long(session):
        source_module.mark_sandbox_launched()
        return release.wait(5)

    async def run():
        await runtime._run_condition(runs_long, client.session, 0.2, sandboxed=True)

    try:
        with pytest.raises(runtime_module._ConditionBudgetExpired) as expired:
            asyncio.run(run())
    finally:
        release.set()
    assert expired.value.launched is True
    assert runtime_module._condition_failure(expired.value, False) == ("condition_error", "timed_out")
    assert runtime_module._condition_failure(expired.value, True) == ("lease_exhausted", "lease_deadline")
    # The marker belongs to that one call: nothing is left set on this thread.
    assert source_module._SANDBOX_LAUNCHED.get() is None


def test_a_late_thread_still_waiting_for_a_slot_when_our_timer_fires_is_no_sandbox_slot(monkeypatch):
    # Round 3 of review on #1131: the executor starts the condition's thread
    # late, so the sandbox's own slot wait (its whole 1 s budget, from when the
    # thread starts) outlasts the runtime's timer (1.5 s, from submission).
    # The timer fires first, on a condition whose sandbox never launched.
    import concurrent.futures

    slots = threading.Semaphore(1)
    slots.acquire()
    monkeypatch.setattr(source_module, "_SANDBOX_SLOTS", slots)
    client = _HostedConditions([("busy", "session.event_count > 0", 1)])
    runtime = _runtime(Evaluator(name="managed", version="1"), client)
    runtime._condition_phase_deadline = lambda assignment: time.monotonic() + 100
    runtime._eval_executor = concurrent.futures.ThreadPoolExecutor(max_workers=1)
    runtime._eval_executor.submit(time.sleep, 0.9)
    try:
        with pytest.raises(_Planned):
            asyncio.run(runtime.process_assignment(client.assignment))
    finally:
        runtime._eval_executor.shutdown(wait=True)
    [skip] = client.plans[-1].skipped
    assert (skip.reason_code, skip.error_type) == ("lease_exhausted", "no_sandbox_slot")
